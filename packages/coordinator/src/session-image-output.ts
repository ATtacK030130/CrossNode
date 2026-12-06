import * as fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { SFTPWrapper } from 'ssh2';
import type { Host } from '../../p0-host/src/host.ts';
import type { Nodes } from './nodes.ts';
import type { Artifacts } from './artifacts.ts';
import type { AssistantOutputImage, AssistantImageAsset } from '../../contracts/src/assistant-output.ts';
import { outputImageEventSchema, outputImageType, MAX_OUTPUT_IMAGES, MAX_OUTPUT_IMAGE_TOTAL_BYTES } from '../../contracts/src/output-image.ts';
import type { OutputImageSource } from '../../contracts/src/output-image.ts';

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

interface Options {
  host: Pick<Host,'config'>;
  artifacts: Artifacts;
  nodes: Nodes;
  nodeId: string;
  directory: string;
  signal: AbortSignal;
  publish: (image: AssistantOutputImage) => void;
  timeoutMs?: number;
  initialImages?:AssistantOutputImage[];
  /** A Host/observer shutdown is not a user image cancellation. */
  preserveOnAbort?:boolean;
  retryTransportErrors?:boolean;
}

/** Image transfers have a bounded serial bulk lane, independent of text/event processing. */
export class SessionImageOutputs {
  private readonly options: Options;
  private readonly images = new Map<string, AssistantOutputImage>();
  private readonly sources = new Map<string, string>();
  private pending = Promise.resolve();
  private reservedBytes = 0;
  private transfers = 0;
  private settled = false;
  private finishingStatus?: 'completed' | 'failed' | 'cancelled' | 'unknown';
  private pendingTransportError?:unknown;
  private readonly drainAbort = new AbortController();
  constructor(options: Options) { this.options = options;for(const image of options.initialImages??[])this.images.set(image.id,image); }

  accept(value: unknown) {
    if (this.settled) return;
    const parsed = outputImageEventSchema.safeParse(value);
    if (!parsed.success) return;
    const event = parsed.data, previous = this.images.get(event.id);
    if (!previous && this.images.size >= MAX_OUTPUT_IMAGES) return;
    if (previous && previous.status !== 'generating') return;
    if(event.preview&&event.source&&previous?.preview){
      const stored=this.options.artifacts.db.prepare('SELECT hash,bytes FROM artifacts WHERE id=? AND project_id=?')
        .get(previous.preview.artifact_id,this.options.host.config.workspace.id);
      if(stored?.hash===event.source.sha256&&Number(stored.bytes)===event.source.bytes)return;
    }
    const now = new Date().toISOString();
    const next: AssistantOutputImage = {
      ...previous, id: event.id, started_at: previous?.started_at ?? now, updated_at: now,
      status: event.source ? 'generating' : event.status,
      ...(!previous?.agent_source && event.agent_source ? {agent_source: event.agent_source} : {}),
      ...(event.error ? {error:event.error} : {}),
    };
    // A successful native call without bytes is not a successfully displayed image.
    if (!event.source && next.status === 'completed' && !next.asset) next.status = 'unavailable';
    this.publish(next);
    if (!event.source) return;
    const source = event.source;
    const signature = source.sha256 + ':' + !!event.preview;
    if (this.sources.get(event.id) === signature) return;
    this.sources.set(event.id, signature);
    this.reservedBytes += source.bytes;
    if (++this.transfers > MAX_OUTPUT_IMAGES * 4 || this.reservedBytes > MAX_OUTPUT_IMAGE_TOTAL_BYTES) {
      this.publish({...next, status:'unavailable', error:{code:'OUTPUT_LIMIT',message:'本轮图片总量超过可接收范围。'}});
      return;
    }
    this.pending = this.pending.then(async () => {
      if (this.images.get(event.id)?.status !== 'generating') return;
      try {
        const signal = AbortSignal.any([this.options.signal, this.drainAbort.signal, AbortSignal.timeout(this.options.timeoutMs ?? 30_000)]);
        await this.receive(source, signal,asset=>{
          const current = this.images.get(event.id)!;
          if (current.status !== 'generating') throw new Error('Image transfer no longer owns this result.');
          this.publish({...current, status:event.preview ? 'generating' : 'completed',
            updated_at:new Date().toISOString(), ...(event.preview ? {preview:asset} : {asset})});
        });
      } catch(error) {
        if(this.options.preserveOnAbort&&this.options.signal.aborted)return;
        // An older preview failure must not suppress a newer final image that
        // is already queued for this same native output item.
        if(this.sources.get(event.id)!==signature)return;
        if(this.options.retryTransportErrors&&(error as {level?:unknown})?.level!=='client-authentication'&&['DISCONNECTED','NODE_DISCONNECTED','ECONNRESET','ECONNREFUSED','EPIPE','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','ENOTFOUND','EAI_AGAIN','POOL_TIMEOUT',
          'SSH_TIMEOUT','SSH_CONNECTION_REFUSED','SSH_NETWORK_UNREACHABLE','SSH_CONNECTION_RESET'].includes(String((error as {code?:unknown})?.code))){
          this.pendingTransportError=error;return;
        }
        const current = this.images.get(event.id)!;
        if (current.status !== 'generating') return;
        this.publish({...current, status:this.options.signal.aborted || this.finishingStatus === 'cancelled' ? 'cancelled' : this.finishingStatus === 'failed' ? 'failed' : 'unavailable',
          updated_at:new Date().toISOString(), error:{code:'IMAGE_TRANSFER_FAILED',message:'图片未能接收，可查看 Agent 原始输出。'}});
      }
    });
  }

  private publish(image: AssistantOutputImage) {
    const previous=this.images.get(image.id);
    this.images.set(image.id, image);
    try{this.options.publish(image);}catch(error){if(previous)this.images.set(image.id,previous);else this.images.delete(image.id);throw error;}
  }

  async finish(status: 'completed' | 'failed' | 'cancelled' | 'unknown') {
    if (this.settled) return;
    this.finishingStatus = status;
    if (status !== 'completed') this.drainAbort.abort();
    // Bound the whole queue, not 30 seconds multiplied by every queued image.
    const timer = setTimeout(() => this.drainAbort.abort(), this.options.timeoutMs ?? 30_000);
    try { await this.pending; } finally { clearTimeout(timer); }
    if(this.options.preserveOnAbort&&this.options.signal.aborted)return;
    if(this.pendingTransportError)throw this.pendingTransportError;
    this.settled = true;
    for (const image of this.images.values()) if (image.status === 'generating') {
      this.publish({...image, updated_at:new Date().toISOString(),
        status:status === 'cancelled' ? 'cancelled' : status === 'failed' ? 'failed' : 'unavailable',
        error:{code:'IMAGE_INCOMPLETE',message:'本轮未收到完整图片。'}});
    }
  }

  private async receive(source: OutputImageSource, signal: AbortSignal,publish:(asset:AssistantImageAsset)=>void): Promise<AssistantImageAsset> {
    signal.throwIfAborted();
    const {host, directory, nodeId, nodes} = this.options;
    const artifactDirectory = path.join(host.config.state_dir, 'artifacts');
    await fs.mkdir(artifactDirectory, {recursive:true, mode:0o700});
    signal.throwIfAborted();
    let stream: Readable | undefined, sftp: SFTPWrapper | undefined;
    let remoteHandle: Buffer | undefined;
    let handle: fs.FileHandle | undefined;
    let removeSidecar: (() => Promise<void>) | undefined;
    const endSftp = () => sftp?.end();
    try {
      if (nodeId === 'local') {
        const root = await fs.realpath(directory);
        const normalize = (value:string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
        if (normalize(root) !== normalize(directory)) throw new Error('Redirected runtime directory');
        const filename = path.join(root, source.filename);
        const st = await fs.lstat(filename);
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size !== source.bytes ||
          path.dirname(await fs.realpath(filename)) !== root) throw new Error('Invalid image sidecar');
        handle = await fs.open(filename, 'r');
        const opened = await handle.stat();
        if (opened.ino !== st.ino || opened.dev !== st.dev || opened.size !== st.size) throw new Error('Changed image sidecar');
        stream = handle.createReadStream({autoClose:false,highWaterMark:64*1024});
        removeSidecar = () => fs.unlink(filename);
      } else {
        sftp = await abortable(nodes.sftp(nodeId, {project_id:host.config.workspace.id,signal}).then((client) => {
          if (signal.aborted) { client.end(); throw signal.reason; }
          return client;
        }), signal);
        signal.addEventListener('abort', endSftp, {once:true});
        const client = sftp!;
        const realpath = (name:string) => abortable(new Promise<string>((resolve,reject)=>client.realpath(name,(e,p)=>e?reject(e):resolve(p))),signal);
        const windowsRemote = nodes.config(nodeId).remote_platform === 'windows';
        const normalize = (value: string) => windowsRemote
          ? path.win32.resolve(value.replace(/^\/([A-Za-z]:[\\/])/, '$1')).toLowerCase()
          : path.posix.resolve(value);
        const root = await realpath(directory), filename = root.replace(/[\\/]$/, '') + '/' + source.filename;
        if (normalize(root) !== normalize(directory)) throw new Error('Redirected remote runtime directory');
        const st = await abortable(new Promise<import('ssh2').Stats>((resolve,reject)=>client.lstat(filename,(e,s)=>e?reject(e):resolve(s))),signal);
        const parent = (value: string) => windowsRemote ? path.win32.dirname(normalize(value)) : path.posix.dirname(value);
        if (!st.isFile() || st.isSymbolicLink() || st.size !== source.bytes || parent(await realpath(filename)) !== normalize(root))
          throw new Error('Invalid remote image sidecar');
        remoteHandle = await abortable(new Promise<Buffer>((resolve,reject)=>client.open(filename,'r',(e,h)=>e?reject(e):resolve(h))),signal);
        const opened = await abortable(new Promise<import('ssh2').Stats>((resolve,reject)=>client.fstat(remoteHandle!, (e,s)=>e?reject(e):resolve(s))),signal);
        const again = await abortable(new Promise<import('ssh2').Stats>((resolve,reject)=>client.lstat(filename,(e,s)=>e?reject(e):resolve(s))),signal);
        if (!opened.isFile() || opened.size !== st.size || opened.mtime !== st.mtime || opened.uid !== st.uid ||
          again.isSymbolicLink() || parent(await realpath(filename)) !== normalize(root))
          throw new Error('Changed remote image sidecar');
        stream = client.createReadStream(filename,{handle:remoteHandle,autoClose:false,highWaterMark:64*1024});
        removeSidecar = () => abortable(new Promise<void>((resolve,reject)=>client.unlink(filename,e=>e?reject(e):resolve())),signal);
      }
      const asset = await this.store(source, stream, artifactDirectory, signal, publish);
      stream.destroy();
      await handle?.close(); handle = undefined;
      // Only the generated transfer copy is removed; the Agent's original image is retained.
      await removeSidecar?.().catch(()=>{});
      return asset;
    } finally {
      stream?.destroy();
      await handle?.close().catch(()=>{});
      if (remoteHandle && sftp && !signal.aborted) {
        const client=sftp, file=remoteHandle;
        await abortable(new Promise<void>((resolve,reject)=>client.close(file,e=>e?reject(e):resolve())),signal).catch(()=>{});
      }
      signal.removeEventListener('abort', endSftp);
      sftp?.end();
    }
  }

  private async store(source: OutputImageSource, stream: Readable, directory: string, signal: AbortSignal, publish: (asset: AssistantImageAsset) => void): Promise<AssistantImageAsset> {
    const {host,artifacts} = this.options;
    const artifactId = 'artifact_' + randomUUID();
    const filename = path.join(directory, artifactId);
    let size=0, head=Buffer.alloc(0);
    const digest=createHash('sha256');
    const guard=new Transform({transform(chunk:Buffer,_encoding,done){
      size+=chunk.length;
      if(size>source.bytes){done(new Error('Image exceeds declared size'));return;}
      digest.update(chunk);
      if(head.length<32) head=Buffer.concat([head,chunk.subarray(0,32-head.length)]);
      done(null,chunk);
    }});
    try {
      await pipeline(stream,guard,createWriteStream(filename,{flags:'wx',mode:0o600}),{signal});
      if(size!==source.bytes || 'sha256:'+digest.digest('hex')!==source.sha256 || outputImageType(head)!==source.mime_type)
        throw new Error('Image integrity mismatch');
      signal.throwIfAborted();
      const extension = source.mime_type === 'image/jpeg' ? 'jpg' : source.mime_type.slice(6);
      const name='generated-'+artifactId.slice(9,17)+'.'+extension;
      const asset:AssistantImageAsset={artifact_id:artifactId,asset_url:'/api/v1/attachments/'+artifactId+'?project_id='+encodeURIComponent(host.config.workspace.id),
        mime_type:source.mime_type,bytes:size,...(source.width ? {width:source.width}:{}),...(source.height?{height:source.height}:{})};
      // The public image and its artifact become durable together, before the
      // generated transfer sidecar is removed. A crash can safely replay the
      // persisted image source when materialization has not committed yet.
      artifacts.db.exec('SAVEPOINT output_image_materialize');
      try{
        artifacts.db.prepare('INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at,metadata_json) VALUES(?,?,?,?,?,?,?)')
          .run(artifactId,host.config.workspace.id,'attachment/'+name,source.sha256,size,new Date().toISOString(),
            JSON.stringify({name,mime_type:source.mime_type,kind:'image'}));
        publish(asset);artifacts.db.exec('RELEASE output_image_materialize');
      }catch(error){artifacts.db.exec('ROLLBACK TO output_image_materialize');artifacts.db.exec('RELEASE output_image_materialize');throw error;}
      return asset;
    } catch(error) { await fs.unlink(filename).catch(()=>{}); throw error; }
  }
}
