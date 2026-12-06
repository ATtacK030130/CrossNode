import { createHash, randomUUID } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import { Nodes, shellQuote, nodeRuntimeHash, windowsFramedNodeStdinCommand } from './nodes.ts';
import { onboardingCommand, sftpCall, asUser } from './onboarding-remote.ts';
import { uploadRemoteBuffer } from './onboarding-upload.ts';
import { WINDOWS_ACL_BATCH_PROBE } from './windows-acl.ts';
import { linuxBundleDirectoriesScript, linuxBundleStagingCleanupScript } from './remote-bundle-directories.ts';
import {ensureFixedAdminDirectory} from './fixed-admin-directory.ts';
import type { SFTPWrapper } from 'ssh2';
import { LEGACY_RUNTIME_BUNDLE_FILES, PRE_METADATA_RUNTIME_BUNDLE_FILES, RUNTIME_BUNDLE_FILES } from './runtime-bundle-files.ts';

export { RUNTIME_BUNDLE_FILES } from './runtime-bundle-files.ts';
const singleRunners = ['crossnode-session.mjs', 'crossnode-codex-session.mjs', 'crossnode-dsh-session.mjs', 'crossnode-compact-job.mjs'];
export type RuntimeBundleProgress = {
  stage: 'checking' | 'uploading' | 'verifying';
  transferred_bytes?: number;
  total_bytes?: number;
  reused_files?: number;
  total_files?: number;
};
export type RuntimeBundleVerification = {
  roots: string[];
  hashes: Record<string, string>;
  sizes: Record<string, number>;
};
type Options = {
  nodes: Nodes; nodeId: string; projectId: string; files: Record<string, Buffer>; signal: AbortSignal;
  /** Optional precomputed SHA-256 digests from a trusted RuntimeBundleSnapshot. */
  hashes?: Readonly<Record<string, string>>;
  onProgress?: (progress: RuntimeBundleProgress) => void;
  /** An already authenticated controller may verify immutable components.
   * Undefined means unavailable; null directory is a definitive cache miss. */
  verifyAvailable?: (request: RuntimeBundleVerification, signal: AbortSignal) => Promise<{ directory: string | null } | undefined>;
};
type Result = { directory: string; reused: boolean };
type Flight = {
  abort: AbortController; promise: Promise<Result>; users: number;
  listeners: Set<NonNullable<Options['onProgress']>>;
  latest?: RuntimeBundleProgress; emitted?: RuntimeBundleProgress; emittedAt: number;
};
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
// All scripts run as the execution user. Sources must be private regular files;
// hashing is bounded by the local manifest size, not an untrusted remote file.
const remoteHelpers = `const fs=require('fs'),crypto=require('crypto');
const safeDir=p=>{try{const s=fs.lstatSync(p);return s.isDirectory()&&!(s.mode&0o022)}catch{return false}};
const valid=(p,h,size)=>{try{const s=fs.lstatSync(p);return s.isFile()&&!(s.mode&0o022)&&s.size===size&&crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')===h}catch{return false}};
const privateFile=p=>{try{const s=fs.lstatSync(p);return s.isFile()&&!(s.mode&0o022)}catch{return false}};
const setPrivate=p=>fs.chmodSync(p,0o600);
`;
const remoteWindowsHelpers = `const fs=require('fs'),crypto=require('crypto'),cp=require('child_process'),wp=require('path').win32;
const aclBatch=${JSON.stringify(WINDOWS_ACL_BATCH_PROBE)};
const aclCache=new Map();
const privateAclMany=(paths,force=false)=>{try{
 if(process.platform!=='win32'||!process.env.SystemRoot)return;
 const seen=new Map();
 for(const p of paths){if(!p)continue;const r=wp.resolve(p),k=r.toLowerCase();if((force||!aclCache.has(k))&&!seen.has(k))seen.set(k,r);}
 if(!seen.size)return;
 const keys=[...seen.keys()],vals=[...seen.values()];
 const code=aclBatch.replace('__PATHS_BASE64__',Buffer.from(JSON.stringify(vals),'utf8').toString('base64'));
 const ps=wp.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const r=cp.spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,timeout:15000,encoding:'utf8'});
 if(r.error||r.status!==0)return;
 const parts=r.stdout.trim().split(',');
 if(parts.length!==keys.length)return;
 for(let i=0;i<keys.length;i++)aclCache.set(keys[i],parts[i]==='1');
}catch{}};
const privateAcl=p=>{const k=wp.resolve(p).toLowerCase();if(!aclCache.has(k))privateAclMany([p]);return aclCache.get(k)===true;};
const safeDir=p=>{try{const s=fs.lstatSync(p);return s.isDirectory()&&!s.isSymbolicLink()&&privateAcl(p)}catch{return false}};
const privateFile=p=>{try{const s=fs.lstatSync(p);return s.isFile()&&!s.isSymbolicLink()&&privateAcl(p)}catch{return false}};
const valid=(p,h,size)=>{try{const s=fs.lstatSync(p);return privateFile(p)&&s.size===size&&crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')===h}catch{return false}};
const setPrivate=p=>{if(!privateFile(p))throw Error('Unsafe Windows runtime file ACL')};
`;

/** Immutable code only: content-addressed files survive bundle changes and restarts. */
export class RemoteRuntimeBundles {
  private flights = new Map<string, Flight>();
  private locations = new Map<string, string>();

  /** Return bundle versions currently being prepared/uploaded so cleanup never removes in-flight targets. */
  activeVersions(nodeId?: string): string[] {
    const versions = new Set<string>();
    for (const key of this.flights.keys()) {
      const first = key.indexOf(':'), last = key.lastIndexOf(':');
      if (first <= 0 || last <= first) continue;
      const keyNode = key.slice(0, first), version = key.slice(last + 1);
      if ((nodeId === undefined || keyNode === nodeId) && /^[a-f0-9]{64}$/.test(version)) versions.add(version);
    }
    return [...versions];
  }

  /** Forget cached remote directory hints after explicit retirement/cleanup. */
  forgetLocation(directory: string): void {
    for (const [key, value] of this.locations) {
      if (value === directory) this.locations.delete(key);
    }
  }

  async ensure(options: Options): Promise<Result> {
    options.signal.throwIfAborted();
    const names = Object.keys(options.files).sort();
    const persistent = names.length === RUNTIME_BUNDLE_FILES.length && names.every(n => RUNTIME_BUNDLE_FILES.includes(n as any));
    // Retained workers and older clients may still request their original set.
    // A partial new set is not an implicit downgrade to that legacy protocol.
    const legacyPersistent = names.length === LEGACY_RUNTIME_BUNDLE_FILES.length && names.every(n => LEGACY_RUNTIME_BUNDLE_FILES.includes(n as any));
    const preMetadata = names.length === PRE_METADATA_RUNTIME_BUNDLE_FILES.length && names.every(n => PRE_METADATA_RUNTIME_BUNDLE_FILES.includes(n as any));
    const single = names.length === 2 && names.includes('crossnode-mcp.mjs') && names.some(n => singleRunners.includes(n));
    if (!persistent && !legacyPersistent && !preMetadata && !single) throw Error('Unexpected runtime bundle files');
    if (names.some(n => options.files[n].length > 32 * 1024 * 1024)) throw Error('Runtime bundle file exceeds size limit');
    const precomputed = options.hashes &&
      Object.keys(options.hashes).length === names.length &&
      names.every(n => typeof options.hashes![n] === 'string' && /^[a-f0-9]{64}$/.test(options.hashes![n]!));
    const hashes = precomputed
      ? Object.fromEntries(names.map(n => [n, options.hashes![n]!]))
      : Object.fromEntries(names.map(n => [n, digest(options.files[n])]));
    const version = digest(Buffer.from(JSON.stringify(hashes)));
    const config = options.nodes.config(options.nodeId);
    const key = options.nodeId + ':' + nodeRuntimeHash(config) + ':' + version;
    let flight = this.flights.get(key);
    if (!flight) {
      const task: Flight = { abort: new AbortController(), users: 0, promise: undefined as any, listeners: new Set(), emittedAt: 0 };
      const progress = (value: RuntimeBundleProgress) => {
        task.latest = value;
        const now = performance.now();
        if (task.emitted?.stage === value.stage && value.stage === 'uploading' &&
            value.transferred_bytes !== value.total_bytes && now - task.emittedAt < 500) return;
        task.emitted = value; task.emittedAt = now;
        for (const listener of task.listeners) { try { listener(value); } catch { /* UI observers do not own shared transfer. */ } }
      };
      // Start after subscribers are installed, including callers joining this flight.
      task.promise = Promise.resolve().then(() => this.prepare({ ...options, signal: task.abort.signal }, hashes, version, key, progress));
      this.flights.set(key, task); flight = task;
      const release = () => { if (this.flights.get(key) === task) this.flights.delete(key); };
      void task.promise.then(release, release);
    }
    const task = flight; task.users++;
    return new Promise((resolve, reject) => {
      let done = false;
      const listener = options.onProgress ? (value: RuntimeBundleProgress) => options.onProgress!(value) : undefined;
      const finish = (error?: unknown, value?: Result) => {
        if (done) return; done = true;
        options.signal.removeEventListener('abort', cancel);
        if (listener) task.listeners.delete(listener);
        if (--task.users === 0) { task.abort.abort(); if (this.flights.get(key) === task) this.flights.delete(key); }
        error ? reject(error) : resolve(value!);
      };
      const cancel = () => finish(options.signal.reason ?? new Error('Cancelled'));
      options.signal.addEventListener('abort', cancel, { once: true });
      if (options.signal.aborted) cancel();
      if (!done && listener) {
        task.listeners.add(listener);
        if (task.latest) { try { listener(task.latest); } catch { /* Observer only. */ } }
      }
      void task.promise.then(r => finish(undefined, r), e => finish(e));
    });
  }

  private async prepare(o: Options, hashes: Record<string, string>, version: string, key: string,
    progress: (value: RuntimeBundleProgress) => void): Promise<Result> {
    o.signal.throwIfAborted();
    const c = o.nodes.config(o.nodeId), names = Object.keys(hashes);
    const windows = c.remote_platform === 'windows';
    if (windows && c.execution_user && c.execution_user.toLowerCase() !== c.username.toLowerCase())
      throw Error('Windows runtime must use the SSH login user');
    const helpers = windows ? remoteWindowsHelpers : remoteHelpers;
    const sizes = Object.fromEntries(names.map(n => [n, o.files[n].length]));
    const run = (script: string, stdin?: string | Buffer) => onboardingCommand(o.nodes, o.nodeId, script, o.signal, 30000, 16384, stdin);
    const node = async (js: string, prepare?: string) => {
      if (!windows) {
        if(prepare)await ensureFixedAdminDirectory({nodes:o.nodes,nodeId:o.nodeId,configuration:c,child:'runtime-bundles',signal:o.signal});
        return run((prepare ? asUser(c.username,c.execution_user,shellQuote(c.remote_node)+' -e '+shellQuote(prepare))+' && ' : '') +
        asUser(c.username, c.execution_user, shellQuote(c.remote_node) + ' -e ' + shellQuote(js)));
      }
      // Frame stdin by explicit byte length + SHA-256 so Windows cmd.exe's
      // 8191-char limit is avoided and Win32-OpenSSH cannot hang on dropped EOF.
      const framed = windowsFramedNodeStdinCommand(c, ['-'], js, 30000);
      return run(framed.command, framed.payload);
    };
    const manifest = `const expected=${JSON.stringify(hashes)},sizes=${JSON.stringify(sizes)};`;
    const parent = c.remote_root + '/runtime-bundles', assets = parent + '/.files';
    const destination = parent + '/' + version;
    progress({ stage: 'checking', total_files: names.length });
    const roots = [...new Set([this.locations.get(key), c.remote_root, destination].filter((v): v is string => !!v))];
    const available = await o.verifyAvailable?.({roots, hashes, sizes}, o.signal);
    o.signal.throwIfAborted();
    const locate = available === undefined ? await node(helpers + manifest + `const roots=${JSON.stringify(roots)};
${windows ? `privateAclMany([${JSON.stringify(c.remote_root)},${JSON.stringify(parent)},...roots,...roots.flatMap(r=>Object.keys(expected).map(n=>r+'/'+n))]);if(!safeDir(${JSON.stringify(c.remote_root)}))throw Error('Unsafe Windows runtime root ACL');` : ''}
let directory=null;for(const root of roots){${windows ? `if(root!==${JSON.stringify(c.remote_root)}&&!safeDir(${JSON.stringify(parent)}))continue;` : ''}if(safeDir(root)&&Object.entries(expected).every(([n,h])=>valid(root+'/'+n,h,sizes[n]))){directory=root;break}}
console.log(JSON.stringify({directory}));`) : undefined;
    let cached: { directory?: unknown };
    try { cached = available === undefined ? JSON.parse(locate!.trim()) : available; } catch { throw Error('Invalid remote runtime verification response'); }
    if (typeof cached.directory === 'string' && roots.includes(cached.directory)) {
      this.locations.set(key, cached.directory); return { directory: cached.directory, reused: true };
    }
    if (cached.directory !== null) throw Error('Invalid remote runtime verification directory');

    let sftp: SFTPWrapper | undefined;
    const openSftp = async () => {
      const opened = await o.nodes.sftp(o.nodeId, { project_id: o.projectId, signal: o.signal });
      opened.on('error', () => {});
      return opened;
    };
    const nonce = randomUUID(), staging = parent + '/.staging-' + nonce, archive = 'components.br';
    let published = false, seeded = false;
    try {
      if (windows) {
        sftp = await openSftp();
        // The onboarding-owned root must already exist. SFTP mode bits do not
        // describe Windows ACLs, so verify every directory after creation.
        for (const directory of [parent, assets]) {
          let failure: unknown;
          try { await sftpCall<void>(cb => sftp!.mkdir(directory, { mode: 0o700 }, cb), o.signal); }
          catch (error) { o.signal.throwIfAborted(); failure = error; }
          try { await node(helpers + `if(!safeDir(${JSON.stringify(directory)}))throw Error('Unsafe Windows runtime directory ACL');`); }
          catch (error) { throw failure ?? error; }
        }
        await sftpCall<void>(cb => sftp!.mkdir(staging, { mode: 0o700 }, cb), o.signal);
      }
      // At most two sources per file: the content cache and the original onboarding
      // bundle. No directory walk over historical releases is necessary.
      const seedCommand = helpers + manifest + `const stage=${JSON.stringify(staging)},assets=${JSON.stringify(assets)},root=${JSON.stringify(c.remote_root)};
${windows ? `privateAclMany([stage,assets,root,...Object.entries(expected).flatMap(([n,h])=>[assets+'/'+h,root+'/'+n])]);` : ''}
if(!safeDir(stage)||!safeDir(assets))throw Error('Unsafe runtime cache directory');
const missing=[],copied=[];for(const [name,hash] of Object.entries(expected)){
 const source=[assets+'/'+hash,safeDir(root)?root+'/'+name:''].find(p=>p&&valid(p,hash,sizes[name]));
 if(source){fs.copyFileSync(source,stage+'/'+name,fs.constants.COPYFILE_EXCL);copied.push(stage+'/'+name)}else missing.push(name);
}
${windows ? `if(copied.length)privateAclMany(copied,true);` : ''}
for(const p of copied)setPrivate(p);
console.log(JSON.stringify({missing}));`;
      let seed: string;
      if (windows) seed = await node(seedCommand);
      else {
        // The metadata operation does not use SFTP. Acquire its upload channel
        // concurrently, then account for both results before releasing either.
        const prepared = await Promise.allSettled([
          node(seedCommand, linuxBundleDirectoriesScript(assets, staging,
            c.execution_user && c.execution_user !== c.username ? c.execution_user : undefined)),
          openSftp(),
        ]);
        if (prepared[1].status === 'fulfilled') sftp = prepared[1].value;
        if (prepared[0].status === 'rejected') throw prepared[0].reason;
        seeded = true;
        if (prepared[1].status === 'rejected') throw prepared[1].reason;
        seed = prepared[0].value;
      }
      let missing: string[];
      try {
        const result = JSON.parse(seed.trim());
        if (!Array.isArray(result.missing) || result.missing.some((n: unknown) => typeof n !== 'string' || !names.includes(n)) ||
            new Set(result.missing).size !== result.missing.length) throw Error();
        missing = result.missing;
      } catch { throw Error('Invalid remote runtime cache response'); }
      const reused = names.length - missing.length;
      let compressed: Buffer | undefined;
      if (missing.length) {
        // Manifest-sized concatenation needs no tar executable or path-bearing
        // archive metadata. The receiver slices only the expected fixed filenames.
        compressed = brotliCompressSync(Buffer.concat(missing.map(n => o.files[n])), {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
        });
        progress({ stage: 'uploading', transferred_bytes: 0, total_bytes: compressed.length, reused_files: reused, total_files: names.length });
        // This archive contains immutable code only. Its enclosing directory
        // is execution-user private; readable upload permissions avoid a
        // privileged path-based chown after a lower-privilege user can rename it.
        const archiveMode=!windows&&c.execution_user&&c.execution_user!==c.username?0o644:0o600;
        await uploadRemoteBuffer(sftp!, staging + '/' + archive, compressed, archiveMode, o.signal,
          (transferred_bytes, total_bytes) => progress({ stage: 'uploading', transferred_bytes, total_bytes, reused_files: reused, total_files: names.length }));
      }
      o.signal.throwIfAborted();
      progress({ stage: 'verifying', transferred_bytes: compressed?.length ?? 0, total_bytes: compressed?.length ?? 0, reused_files: reused, total_files: names.length });
      // The stronger controller may have rejected ownership or an ancestor,
      // even when the old verifier would accept the same bytes and mode.
      const controllerRejected = available?.directory === null;
      const repair = destination + '-repair-' + nonce;
      const finalized = await node(helpers + manifest + `const stage=${JSON.stringify(staging)},assets=${JSON.stringify(assets)},missing=${JSON.stringify(missing)},archive=${JSON.stringify(archive)},target=${JSON.stringify(destination)},repair=${JSON.stringify(repair)},nonce=${JSON.stringify(nonce)};
${windows ? `privateAclMany([stage,assets,...(missing.length?[stage+'/'+archive]:[])]);` : ''}
if(!safeDir(stage)||!safeDir(assets))throw Error('Unsafe runtime cache directory');
if(missing.length){
 const zip=stage+'/'+archive,stat=fs.lstatSync(zip);if(!privateFile(zip)||stat.size!==${compressed?.length ?? 0})throw Error('Invalid runtime archive');
 const total=missing.reduce((n,name)=>n+sizes[name],0),bytes=require('zlib').brotliDecompressSync(fs.readFileSync(zip),{maxOutputLength:Math.max(1,total)});
 if(bytes.length!==total)throw Error('Runtime archive length mismatch');let offset=0;
 for(const name of missing){const bytesForFile=bytes.subarray(offset,offset+sizes[name]);offset+=sizes[name];
  if(crypto.createHash('sha256').update(bytesForFile).digest('hex')!==expected[name])throw Error('Remote runtime bundle checksum mismatch');
  fs.writeFileSync(stage+'/'+name,bytesForFile,{flag:'wx',mode:0o600});
 }fs.unlinkSync(zip);
}
${windows ? `privateAclMany([...Object.keys(expected).map(n=>stage+'/'+n),...Object.values(expected).map(h=>assets+'/'+h),...(fs.existsSync(target)?[target,...Object.keys(expected).map(n=>target+'/'+n)]:[])],true);` : ''}
const verified=root=>safeDir(root)&&Object.entries(expected).every(([n,h])=>valid(root+'/'+n,h,sizes[n]));
if(!verified(stage))throw Error('Remote runtime bundle checksum mismatch');
const temps=[];
for(const [name,hash] of Object.entries(expected)){
 const blob=assets+'/'+hash;if(valid(blob,hash,sizes[name]))continue;
 const temp=assets+'/.tmp-'+nonce+'-'+hash;
 try{fs.copyFileSync(stage+'/'+name,temp,fs.constants.COPYFILE_EXCL);temps.push([temp,blob])}catch{try{fs.unlinkSync(temp)}catch{}}
}
${windows ? `if(temps.length)privateAclMany(temps.map(([t])=>t),true);` : ''}
for(const [temp,blob] of temps){
 try{setPrivate(temp);fs.renameSync(temp,blob)}catch{}finally{try{fs.unlinkSync(temp)}catch{}}
}
let directory=target,reused=false;
if(fs.existsSync(target)){if(${!controllerRejected}&&verified(target))reused=true;else directory=repair;}
if(!reused){try{fs.renameSync(stage,directory)}catch(error){${windows ? `privateAclMany([directory,...Object.keys(expected).map(n=>directory+'/'+n)],true);` : ''}if(verified(directory))reused=true;else throw error}}
if(reused){for(const name of Object.keys(expected))fs.unlinkSync(stage+'/'+name);fs.rmdirSync(stage)}
console.log(JSON.stringify({directory,reused}));`);
      let result: Result;
      try {
        result = JSON.parse(finalized.trim());
        if (![destination, repair].includes(result.directory) || typeof result.reused !== 'boolean') throw Error();
      } catch { throw Error('Invalid remote runtime publication response'); }
      published = true; this.locations.set(key, result.directory);
      if(controllerRejected){
        // Keep the published location only as a hint if the controller drops.
        // Never downgrade a definitive refusal to the legacy check's success.
        const verified=await o.verifyAvailable!({roots:[result.directory],hashes,sizes},o.signal);
        o.signal.throwIfAborted();
        if(verified?.directory!==result.directory)
          throw Error('Repaired runtime components could not be confirmed by the authenticated controller.');
      }
      return result;
    } finally {
      // Only our exact staging filenames; never remove published or shared code.
      if (sftp && !published && !o.signal.aborted) {
        for (const name of [...names, archive]) await sftpCall<void>(cb => sftp!.unlink(staging + '/' + name, cb), o.signal).catch(() => {});
        await sftpCall<void>(cb => sftp!.rmdir(staging, cb), o.signal).catch(() => {});
      } else if (!sftp && !windows && seeded && !published && !o.signal.aborted) {
        // The preparation command completed, so this exact staging directory
        // has no writer left. Do not reopen SFTP or obscure its original error.
        await node(linuxBundleStagingCleanupScript(staging, names)).catch(() => {});
      }
      sftp?.end();
    }
  }
}
