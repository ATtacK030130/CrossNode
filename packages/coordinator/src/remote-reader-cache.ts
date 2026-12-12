import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';

export const missing = 'CROSSNODE_MODEL_READER_MISSING';
export const unavailable = 'CROSSNODE_MODEL_CACHE_UNAVAILABLE';
/** The executable cache contains only the reviewed reader bundle, never credentials or profiles. */
export function readerBootstrap(digest: string, compressed?: string) {
  return `
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
const expected = ${JSON.stringify(digest)};
const directory = path.join(os.homedir(), '.crossnode-model-readers');
const filename = path.join(directory, expected + '.mjs');
const uid = process.getuid?.();
const secure = (s, directory) => !s.isSymbolicLink() && (directory ? s.isDirectory() : s.isFile() && s.nlink === 1) && (uid === undefined || s.uid === uid) && (process.platform === 'win32' || (s.mode & 0o077) === 0);
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
const reply = cache_status => process.stdout.write(JSON.stringify({cache_status}) + '\\n');
let ready = false;
try {
  try { await fs.mkdir(directory, {mode:0o700}); } catch (error) { if(error.code !== 'EEXIST') throw error; }
  if(!secure(await fs.lstat(directory), true)) throw new Error('unsafe cache');
  let existing;
  try { existing = await fs.lstat(filename); } catch(error) { if(error.code !== 'ENOENT') throw error; }
  if(existing && !secure(existing, false)) throw new Error('unsafe reader');
  if(existing) ready = checksum(await fs.readFile(filename)) === expected;
  ${
    compressed === undefined
      ? ''
      : `if(!ready) {
    const bytes = brotliDecompressSync(Buffer.from(${JSON.stringify(compressed)}, 'base64'), {maxOutputLength:4*1024*1024});
    if(checksum(bytes) !== expected) throw new Error('invalid bundle');
    const temporary = path.join(directory, expected + '.' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temporary, bytes, {flag:'wx',mode:0o600});
      await fs.rename(temporary, filename);
    } finally { await fs.unlink(temporary).catch(() => {}); }
    const installed = await fs.lstat(filename);
    ready = secure(installed, false) && checksum(await fs.readFile(filename)) === expected;
    if(!ready) throw new Error('invalid installed reader');
  }`
  }
} catch { reply(${JSON.stringify(unavailable)}); process.exit(0); }
if(!ready) { reply(${JSON.stringify(missing)}); process.exit(0); }
await import(pathToFileURL(filename).href);
`;
}


const compress = promisify(brotliCompress);
// A bounded cache of immutable programs only. Node, caller, profile and grant data never enter it.
const encoded = new Map<string,Promise<string>>();
export function compressedReader(bundle: string) {
  const key = createHash('sha256').update(bundle).digest('hex');
  const cached = encoded.get(key);
  if (cached) return cached;
  const work = compress(Buffer.from(bundle),{params:{[constants.BROTLI_PARAM_QUALITY]:5}}).then(b=>b.toString('base64'));
  if (encoded.size >= 4) encoded.delete(encoded.keys().next().value!);
  encoded.set(key,work);
  void work.catch(()=>{ if(encoded.get(key)===work) encoded.delete(key); });
  return work;
}

export class ReaderCacheMiss extends Error {
  constructor(readonlyStatus: typeof missing | typeof unavailable) {
    super(readonlyStatus);
  }
}
export function checkReaderCache(reply: unknown) {
  if (!reply || typeof reply !== 'object' || Object.keys(reply).length !== 1) return;
  const status = (reply as {cache_status?:unknown}).cache_status;
  if (status === missing || status === unavailable) throw new ReaderCacheMiss(status);
}

/** Only the bootstrap may ask for code. A transport or reader failure never re-runs a command. */
export async function runRemoteReader<T>(bundle:string, cache:boolean, signal:AbortSignal|undefined,
  execute:(source:string)=>Promise<T>, inline:()=>Promise<string>) {
  signal?.throwIfAborted();
  if (cache && Buffer.byteLength(bundle)<=4*1024*1024) {
    const digest=createHash('sha256').update(bundle).digest('hex');
    try {
      return await execute(readerBootstrap(digest));
    } catch (e) {
      if (!(e instanceof ReaderCacheMiss)) throw e;
      signal?.throwIfAborted();
      if (e.message === missing) {
        const compressed=await compressedReader(bundle);
        signal?.throwIfAborted();
        try { return await execute(readerBootstrap(digest,compressed)); }
        catch (retry) { if (!(retry instanceof ReaderCacheMiss)) throw retry; }
      }
    }
  }
  signal?.throwIfAborted();
  const fallback=await inline();
  signal?.throwIfAborted();
  return execute(fallback);
}
