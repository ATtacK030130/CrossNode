import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

/**
 * Why an Antigravity ACP read stalled or was rejected. `null` means the cause
 * could not be established, so callers keep their generic reason.
 */
export type AntigravityFailure = 'NETWORK_UNREACHABLE' | 'AUTHENTICATION_REQUIRED' | null;

// Go's net/http phrasing. A token refresh or API call that cannot connect or
// is dropped by a proxy is a network failure, not a missing login, so network
// patterns are checked first.
const NETWORK =
  /dial tcp [^\n]*?(?:i\/o timeout|connectex|connection refused|no route to host|network is unreachable)|lookup [^\s]+[^\n]*?no such host|TLS handshake timeout|proxyconnect tcp|Client\.Timeout exceeded|(?:Get|Post|Head|Put|Delete|Patch)\s+"https?:\/\/[^"\n]+":\s*(?:unexpected )?EOF\b|connection reset by peer|http2: client connection lost|remote error: tls:|wsarecv:[^\n]*?(?:forcibly closed|aborted|reset|timed out)/i;
// agy 1.5.x background startup goroutines log "error getting token source:
// You are not logged into Antigravity." before keyring/OAuth sign-in finishes.
// Once sign-in succeeds in the same log, ignore earlier startup auth noise and
// only inspect text emitted afterward.
const AUTH_ESTABLISHED =
  /(?:ChainedAuth:\s*authenticated via|OAuth:\s*authenticated successfully)\b[^\n]*/gi;
const AUTH =
  /not (?:logged|signed) in|unauthenticated|invalid_grant|silent sign-in failed|\bauth_required\b|(?:login|sign[- ]?in|authentication) (?:is )?required|please (?:log|sign) ?in|no (?:valid )?credentials|token (?:has )?expired|401 Unauthorized/i;

export function classifyAntigravityText(text: string): AntigravityFailure {
  if (NETWORK.test(text)) return 'NETWORK_UNREACHABLE';
  let authWindow = text;
  let lastAuthEnd = -1;
  for (const match of text.matchAll(AUTH_ESTABLISHED)) {
    lastAuthEnd = (match.index ?? 0) + match[0].length;
  }
  if (lastAuthEnd >= 0) authWindow = text.slice(lastAuthEnd);
  if (AUTH.test(authWindow)) return 'AUTHENTICATION_REQUIRED';
  return null;
}

/** ACP reserves -32000 for "authentication required". */
export function classifyAntigravityRpcError(cause: unknown): AntigravityFailure {
  if (!cause || typeof cause !== 'object') return null;
  const { code, message, data } = cause as { code?: unknown; message?: unknown; data?: unknown };
  if (code === -32000) return 'AUTHENTICATION_REQUIRED';
  const text = [message, typeof data === 'string' ? data : data && typeof data === 'object' ? JSON.stringify(data) : '']
    .filter((part): part is string => typeof part === 'string').join('\n').slice(0, 8192);
  return classifyAntigravityText(text);
}

const LOG_TAIL_BYTES = 64 * 1024;

/**
 * Read the tail of the ACP server log written by this process. agy names it
 * `acp-server-<stamp>-<pid>.log`; other sessions share the directory, so the
 * pid match is preferred and only a log started after `sinceMs` is a fallback.
 */
export async function readAntigravityServerLog(logDirectory: string, pid: number | undefined, sinceMs: number) {
  let names: string[];
  try { names = await fs.readdir(logDirectory); } catch { return ''; }
  const candidates = names.filter(name => /^acp-server-[\w.-]{1,80}\.log$/.test(name));
  const own = pid ? candidates.find(name => name.endsWith(`-${pid}.log`)) : undefined;
  let chosen = own;
  if (!chosen) {
    let newest = -1;
    for (const name of candidates.slice(-200)) {
      const stat = await fs.lstat(path.join(logDirectory, name)).catch(() => null);
      if (!stat?.isFile() || stat.birthtimeMs < sinceMs - 2000 || stat.mtimeMs <= newest) continue;
      newest = stat.mtimeMs; chosen = name;
    }
  }
  if (!chosen) return '';
  const file = path.join(logDirectory, chosen);
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return '';
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally { await handle.close(); }
}

/**
 * End stdin and wait briefly for agy to exit cleanly so Go's buffered glog
 * flushes `acp-server-*.log` to disk before `readAntigravityServerLog` reads it.
 */
export async function flushAntigravityChildLog(
  child: Pick<ChildProcessWithoutNullStreams, 'stdin' | 'exitCode' | 'signalCode' | 'once' | 'removeListener'>,
  timeoutMs = 1500,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.removeListener('close', finish);
      child.removeListener('exit', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    child.once('close', finish);
    child.once('exit', finish);
    try {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
    } catch {
      finish();
    }
  });
}

/** Hosts agy contacts before `session/new` can answer (Code Assist + OAuth). */
export const ANTIGRAVITY_SERVICE_HOSTS = ['daily-cloudcode-pa.googleapis.com', 'cloudcode-pa.googleapis.com', 'oauth2.googleapis.com'];

const PROXY_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
/** agy honours proxy variables but a direct TCP probe cannot, so it would misreport. */
export const hasProxyEnvironment = (env: NodeJS.ProcessEnv) => PROXY_KEYS.some(key => !!env[key]);

/**
 * Resolve `true` as soon as any service host accepts a TCP connection, `false`
 * when all fail within `timeoutMs`. No bytes are sent; this only answers
 * whether the machine can reach Google at all (e.g. TUN mode off).
 */
export function probeAntigravityService(
  timeoutMs = 5000,
  hosts = ANTIGRAVITY_SERVICE_HOSTS,
  signal?: AbortSignal,
  port = 443,
): Promise<boolean> {
  return new Promise(resolve => {
    let failures = 0, settled = false;
    const sockets: net.Socket[] = [];
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      for (const socket of sockets) socket.destroy();
      resolve(value);
    };
    const onAbort = () => done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (!hosts.length) { done(false); return; }
    for (const host of hosts) {
      const socket = net.connect({ host, port });
      sockets.push(socket);
      socket.once('connect', () => done(true));
      socket.once('error', () => { if (++failures === hosts.length) done(false); });
    }
  });
}
