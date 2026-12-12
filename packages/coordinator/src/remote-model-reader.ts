import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import type { ClientChannel } from 'ssh2';
import { emptyModelCatalog, modelCatalogSchema } from '../../agent-host/src/model-catalog.ts';
import { readRemoteBundleText } from '../../platform/src/protected-runtime.ts';
import type { CatalogProfile, ModelCatalog } from '../../agent-host/src/model-catalog.ts';
import type { Nodes } from './nodes.ts';
import { execRemoteNodeChannel, WINDOWS_LOGON_EXEC_FAILED_EXIT } from './windows-logon-exec.ts';

const missing = 'CROSSNODE_MODEL_READER_MISSING';
const unavailable = 'CROSSNODE_MODEL_CACHE_UNAVAILABLE';
const logonFallback = 'CROSSNODE_WINDOWS_LOGON_FALLBACK';
type Reply = ModelCatalog | { cache_status: typeof missing | typeof unavailable | typeof logonFallback };

/** The executable cache contains only the reviewed reader bundle, never credentials or profiles. */
function bootstrap(digest: string, bundle?: string) {
  const compressed = bundle === undefined ? undefined : brotliCompressSync(Buffer.from(bundle), {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
  }).toString('base64');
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
    bundle === undefined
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

/** Reuses a content-addressed reader on the actual execution user's server home. */
export async function readRemoteModelCatalog(
  profile: CatalogProfile,
  nodes: Nodes,
  signal?: AbortSignal,
  options: { configOnly?: boolean } = {},
): Promise<ModelCatalog> {
  const started = performance.now();
  const deadline = started + 32000;
  const node = nodes.config(profile.node_id);
  const executable =
    profile.executable ??
    (profile.provider === 'codex'
      ? node.remote_codex
      : profile.provider === 'dsh'
        ? node.remote_dsh
        : profile.provider === 'claude'
          ? node.remote_claude
          : profile.provider === 'minimax'
            ? node.remote_minimax
            : profile.provider === 'zcode'
              ? node.remote_zcode
              : profile.provider === 'grok'
                ? node.remote_grok
                : undefined);
  if (!executable) return emptyModelCatalog(profile.provider, 'EXECUTABLE_REQUIRED');
  const bundle = await readRemoteBundleText(
    'crossnode-agent-models.mjs',
    new URL('../../../dist/remote/crossnode-agent-models.mjs', import.meta.url),
  ).catch(() => null);
  if (!bundle || Buffer.byteLength(bundle) > 4 * 1024 * 1024)
    return emptyModelCatalog(profile.provider, 'MODEL_READER_UNAVAILABLE');
  const digest = createHash('sha256').update(bundle).digest('hex');
  const nodeArgs = [
    '--input-type=module',
    '-',
    '--profile-base64',
    Buffer.from(JSON.stringify({ ...profile, executable })).toString('base64'),
    ...(options.configOnly ? ['--config-only'] : []),
  ];
  const useLogon = profile.provider === 'antigravity' && node.remote_platform === 'windows';

  const execute = async (source: string, allowLogon = useLogon): Promise<Reply> => {
    if (signal?.aborted) return emptyModelCatalog(profile.provider, 'CANCELLED');
    const remaining = deadline - performance.now();
    if (remaining <= 0) return emptyModelCatalog(profile.provider, 'MODEL_CATALOG_TIMEOUT');
    return new Promise<Reply>((resolve) => {
      let channel: ClientChannel | undefined;
      let settled = false;
      let bytes = 0;
      let output = '';
      const owned = new AbortController();
      const decoder = new StringDecoder('utf8');
      const finish = (reply: Reply) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        owned.abort();
        channel?.close();
        resolve(reply);
      };
      const abort = () => finish(emptyModelCatalog(profile.provider, 'CANCELLED'));
      const timer = setTimeout(
        () => finish(emptyModelCatalog(profile.provider, 'MODEL_CATALOG_TIMEOUT')),
        remaining,
      );
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) {
        abort();
        return;
      }
      void execRemoteNodeChannel(nodes, node.id, nodeArgs, {
        useWindowsLogon: allowLogon,
        signal: owned.signal,
      }).then(
        ({ channel: stream, usedWindowsLogon }) => {
          channel = stream;
          if (settled) {
            stream.close();
            return;
          }
          stream.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 1024 * 1024)
              finish(emptyModelCatalog(profile.provider, 'MODEL_CATALOG_LIMIT'));
            else output += decoder.write(chunk);
          });
          stream.stderr.resume();
          stream.once('error', () =>
            finish(emptyModelCatalog(profile.provider, 'MODEL_CATALOG_UNAVAILABLE')),
          );
          stream.once('close', (code: number | null) => {
            if (usedWindowsLogon && code === WINDOWS_LOGON_EXEC_FAILED_EXIT && !output.trim()) {
              finish({ cache_status: logonFallback });
              return;
            }
            try {
              const parsed = JSON.parse((output + decoder.end()).trim());
              if (parsed?.cache_status === missing || parsed?.cache_status === unavailable) {
                finish({ cache_status: parsed.cache_status });
                return;
              }
              const value = modelCatalogSchema.parse(parsed);
              if (value.provider !== profile.provider) throw new Error();
              finish(value);
            } catch {
              finish(emptyModelCatalog(profile.provider, 'MODEL_CATALOG_INVALID'));
            }
          });
          try {
            stream.end(source);
          } catch {
            finish(emptyModelCatalog(profile.provider, 'MODEL_CATALOG_UNAVAILABLE'));
          }
        },
        () =>
          finish(
            emptyModelCatalog(
              profile.provider,
              signal?.aborted ? 'CANCELLED' : 'MODEL_CATALOG_UNAVAILABLE',
            ),
          ),
      );
    });
  };

  let logonAllowed = useLogon;
  const run = async (source: string): Promise<Reply> => {
    const first = await execute(source, logonAllowed);
    if ('cache_status' in first && first.cache_status === logonFallback) {
      logonAllowed = false;
      return await execute(source, false);
    }
    return first;
  };
  let transport: 'cached_runner' | 'uploaded_runner' | 'stdin' = 'cached_runner';
  let result = await run(bootstrap(digest));
  if ('cache_status' in result && result.cache_status === missing) {
    transport = 'uploaded_runner';
    result = await run(bootstrap(digest, bundle));
  }
  if ('cache_status' in result) {
    transport = 'stdin';
    result = await run(bundle);
  }
  if ('cache_status' in result) return emptyModelCatalog(profile.provider, 'MODEL_CATALOG_INVALID');
  const elapsed = Math.max(0, Math.round(performance.now() - started));
  return {
    ...result,
    timings: { connection_ms: 0, runner_ms: elapsed, total_ms: elapsed, transport },
  } as ModelCatalog;
}
