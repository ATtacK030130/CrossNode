import { randomUUID } from 'node:crypto';
import type { SFTPWrapper } from 'ssh2';
import { CrossnodeError } from '../../contracts/src/index.ts';

export type RemoteRuntimeSftp = Pick<SFTPWrapper, 'writeFile' | 'unlink' | 'rename'>;
export type RuntimeFilePhase = 'prepare' | 'publish';

/** A publication error cannot prove whether the worker consumed the new command. */
export class RemoteRuntimeFileError extends CrossnodeError {
  readonly phase: RuntimeFilePhase;
  readonly cause_code: string;
  readonly publication_started: boolean;

  constructor(phase: RuntimeFilePhase, error: unknown) {
    super(
      phase === 'prepare' ? 'RUNTIME_FILE_PREPARATION_FAILED' : 'RUNTIME_FILE_PUBLICATION_UNCONFIRMED',
      phase === 'prepare'
        ? 'The remote runtime file could not be prepared for its execution user.'
        : 'Remote command publication was not confirmed. Do not replay this message automatically.',
    );
    this.phase = phase;
    this.publication_started = phase === 'publish';
    // Native error messages may contain paths, prompt content or credentials.
    // Retain only a small, recognized diagnostic code.
    const code = (error as { code?: unknown } | null)?.code;
    this.cause_code = typeof code === 'string' &&
      ['EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'EIO', 'ENOSPC', 'ECONNRESET', 'ETIMEDOUT',
        'CANCELLED', 'DISCONNECTED', 'NODE_DISCONNECTED'].includes(code)
      ? code
      : typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 31
        ? 'SFTP_' + code
        : 'REMOTE_IO_ERROR';
  }
}

export interface RemoteRuntimeFileOptions {
  sftp: RemoteRuntimeSftp;
  file: string;
  bytes: string | Buffer;
  /** Must finish ownership changes before resolving. Never publish from this callback. */
  prepareOwner: (temporary: string) => Promise<void>;
  atomic: boolean;
  /** Called only after preparation succeeds, immediately before the rename request. */
  beforePublish?: () => void;
}

/** Publish only complete files that the execution user can already read.
 * The caller serializes writes to a worker's single inbox.
 */
export async function writeRemoteRuntimeFile(options: RemoteRuntimeFileOptions): Promise<void> {
  const { sftp, file, bytes, prepareOwner, atomic } = options;
  const temporary = atomic ? file + '.' + randomUUID() + '.tmp' : file;
  let cleanupTemporary = false;
  let phase: RuntimeFilePhase = 'prepare';
  try {
    // A write can create a partial staging file before its callback fails (or
    // its implementation throws). Include that unique path in cleanup too.
    cleanupTemporary = atomic;
    try {
      await new Promise<void>((resolve, reject) =>
        sftp.writeFile(temporary, bytes, { mode: 0o600, flag: atomic ? 'wx' : 'w' }, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      // Exclusive-create collisions belong to somebody else. SFTP v6 uses 11
      // for FILE_ALREADY_EXISTS; adapters may instead retain POSIX EEXIST.
      if (code === 'EEXIST' || code === 11) cleanupTemporary = false;
      throw error;
    }
    // Crucially, the worker's watched path is still absent or contains its
    // previous command while this SSH ownership operation is in flight.
    await prepareOwner(temporary);
    if (!atomic) return;

    // SFTP v3 does not consistently replace an existing destination. Removing
    // the prior inbox is safe here: no new command has been published yet.
    await new Promise<void>((resolve, reject) =>
      sftp.unlink(file, (error) =>
        !error || (error as Error & { code?: number }).code === 2
          ? resolve()
          : reject(error),
      ),
    );
    options.beforePublish?.();
    phase = 'publish';
    await new Promise<void>((resolve, reject) =>
      sftp.rename(temporary, file, (error) => error ? reject(error) : resolve()),
    );
    cleanupTemporary = false;
  } catch (error) {
    throw new RemoteRuntimeFileError(phase, error);
  } finally {
    // Never remove the destination after an uncertain rename: the worker may
    // already have consumed it. Only this uniquely named staging file is ours.
    if (cleanupTemporary)
      await new Promise<void>((resolve) => sftp.unlink(temporary, () => resolve())).catch(() => {});
  }
}

/** Stage an entire turn concurrently, then prepare its owner and publish.
 * Only the final inbox rename admits work; side-file success cannot start a model. */
export async function writeRemoteRuntimeBatch(options: {
  sftp: RemoteRuntimeSftp;
  files: Array<{file:string;bytes:string|Buffer}>;
  command: {file:string;bytes:string|Buffer};
  prepareOwner(files:string[]):Promise<void>;
  /** Optional single remote commit, replacing prepareOwner/unlink/rename.
   * It must make every staged file readable by the execution user before
   * atomically replacing the inbox from its same-directory temporary path.
   * It is called once, after beforePublish; any failure is publication-unknown. */
  commit?(files:string[],temporary:string,destination:string):Promise<void>;
  /** All bytes are staged; a combined commit may still need to set ownership. */
  onPrepared?():void;
  beforePublish?():void;
  /** Only false for a new worker's cryptographically fresh inbox. */
  replaceExisting?:boolean;
}):Promise<void> {
  const temporary=options.command.file+'.'+randomUUID()+'.tmp';
  let cleanup=true,phase:RuntimeFilePhase='prepare';
  const writes=[...options.files,{file:temporary,bytes:options.command.bytes}];
  try {
    const results=await Promise.allSettled(writes.map(async item=>{
      try {
        await new Promise<void>((resolve,reject)=>options.sftp.writeFile(item.file,item.bytes,
          {mode:0o600,flag:item.file===temporary?'wx':'w'},error=>error?reject(error):resolve()));
      } catch(error) {
        const code=(error as {code?:unknown})?.code;
        if(item.file===temporary&&(code==='EEXIST'||code===11))cleanup=false;
        throw error;
      }
    }));
    const failure=results.find(result=>result.status==='rejected');
    if(failure?.status==='rejected')throw failure.reason;
    if(options.commit){
      options.onPrepared?.();
      options.beforePublish?.();
      // The remote operation can publish before its response reaches us, even
      // when it includes ownership preparation. Never retry an uncertain exec.
      phase='publish';
      await options.commit(writes.map(item=>item.file),temporary,options.command.file);
      cleanup=false;
      return;
    }
    await options.prepareOwner(writes.map(item=>item.file));
    if(options.replaceExisting!==false)
      await new Promise<void>((resolve,reject)=>options.sftp.unlink(options.command.file,error=>
        !error||(error as Error&{code?:number}).code===2?resolve():reject(error)));
    options.onPrepared?.();
    options.beforePublish?.();
    phase='publish';
    await new Promise<void>((resolve,reject)=>options.sftp.rename(temporary,options.command.file,error=>error?reject(error):resolve()));
    cleanup=false;
  } catch(error) { throw new RemoteRuntimeFileError(phase,error); }
  finally {if(cleanup)await new Promise<void>(resolve=>options.sftp.unlink(temporary,()=>resolve())).catch(()=>{});}
}
