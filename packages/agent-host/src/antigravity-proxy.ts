import { execFile } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

/**
 * agy is a Go program: it honours HTTPS_PROXY / ALL_PROXY but never reads the
 * Windows system proxy that Clash and similar tools set. Without TUN it
 * therefore dials Google directly and times out. When the owner has a local
 * system proxy enabled, Crossnode hands that same proxy to agy (and only to
 * agy) through the variables it understands. Explicit proxy variables always
 * win; remote or non-loopback proxies are never adopted automatically.
 */

const PROXY_KEYS = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy'];
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1';

export type SystemProxySetting = { enabled: boolean; server: string | null };
export type ProxyEndpoint = { host: string; port: number; scheme: 'http' | 'socks5' | null };

export const hasExplicitProxy = (env: NodeJS.ProcessEnv) => PROXY_KEYS.some(key => !!env[key]);

/** `127.0.0.1:16410`, or the per-protocol form `http=h:p;https=h:p;socks=h:p`. Loopback only. */
export function parseWindowsProxyServer(server: string | null | undefined): ProxyEndpoint | null {
  if (!server || server.length > 1000) return null;
  const entries = server.split(';').map(part => part.trim()).filter(Boolean);
  const typed = new Map<string, string>();
  let plain: string | undefined;
  for (const entry of entries) {
    const equals = entry.indexOf('=');
    if (equals < 0) plain ??= entry;
    else typed.set(entry.slice(0, equals).trim().toLowerCase(), entry.slice(equals + 1).trim());
  }
  const [value, scheme] = typed.get('https') ? [typed.get('https'), null] as const
    : typed.get('http') ? [typed.get('http'), null] as const
    : typed.get('socks') ? [typed.get('socks'), 'socks5'] as const
    : [plain, null] as const;
  if (!value) return null;
  const match = /^(?:[a-z0-9]+:\/\/)?(\[[^\]]+\]|[^:/\s]+):(\d{1,5})\/?$/i.exec(value);
  if (!match) return null;
  const host = match[1].replace(/^\[|\]$/g, '').toLowerCase();
  const port = Number(match[2]);
  if (!LOOPBACK.has(host) || port < 1 || port > 65535) return null;
  return { host: host === '::1' ? '[::1]' : host, port, scheme };
}

export function parseRegQuery(output: string): SystemProxySetting {
  const value = (name: string) => new RegExp('^\\s*' + name + '\\s+REG_\\w+\\s+(.*?)\\s*$', 'mi').exec(output)?.[1];
  const enable = value('ProxyEnable');
  return { enabled: !!enable && /^(?:0x)?0*1$/i.test(enable), server: value('ProxyServer') ?? null };
}

export function readWindowsSystemProxy(timeoutMs = 3000): Promise<SystemProxySetting> {
  if (process.platform !== 'win32') return Promise.resolve({ enabled: false, server: null });
  const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  return new Promise(resolve => {
    execFile(reg, ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 256 * 1024 },
      (cause, stdout) => resolve(cause ? { enabled: false, server: null } : parseRegQuery(String(stdout))));
  });
}

/** True when the port completes a SOCKS5 no-auth greeting (Clash/mihomo mixed ports do). */
export function speaksSocks5(host: string, port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host: host.replace(/^\[|\]$/g, ''), port });
    let done = false;
    const finish = (value: boolean) => { if (done) return; done = true; socket.destroy(); resolve(value); };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => socket.write(Buffer.from([0x05, 0x01, 0x00])));
    socket.once('data', (chunk: Buffer) => finish(chunk.length >= 2 && chunk[0] === 0x05 && chunk[1] === 0x00));
  });
}

export type ProxyResolution = { env: Record<string, string>; source: 'explicit' | 'system' | 'none'; proxy?: string };
export type ProxyDependencies = {
  platform?: NodeJS.Platform;
  readSystemProxy?: () => Promise<SystemProxySetting>;
  socks5?: (host: string, port: number) => Promise<boolean>;
};

let cached: { at: number; value: Promise<ProxyResolution> } | undefined;
const CACHE_MS = 10_000;

async function resolveSystemProxy(dependencies: ProxyDependencies): Promise<ProxyResolution> {
  const setting = await (dependencies.readSystemProxy ?? readWindowsSystemProxy)();
  const endpoint = setting.enabled ? parseWindowsProxyServer(setting.server) : null;
  if (!endpoint) return { env: {}, source: 'none' };
  // SOCKS5 when the port speaks it (verified with agy against a Clash mixed
  // port); otherwise the HTTP CONNECT form that every system proxy supports.
  const scheme = endpoint.scheme ?? ((await (dependencies.socks5 ?? speaksSocks5)(endpoint.host, endpoint.port)) ? 'socks5' : 'http');
  const proxy = `${scheme}://${endpoint.host}:${endpoint.port}`;
  return { env: { HTTPS_PROXY: proxy, NO_PROXY: DEFAULT_NO_PROXY }, source: 'system', proxy };
}

/**
 * Proxy variables to add to an agy child environment. Never overrides proxy
 * variables already present in `env`; the system lookup is cached briefly so a
 * burst of catalog/quota/runtime starts reads the registry once.
 */
export async function resolveAntigravityProxy(env: NodeJS.ProcessEnv, dependencies: ProxyDependencies = {}): Promise<ProxyResolution> {
  if (hasExplicitProxy(env)) return { env: {}, source: 'explicit' };
  if ((dependencies.platform ?? process.platform) !== 'win32') return { env: {}, source: 'none' };
  let resolution: ProxyResolution;
  if (dependencies.readSystemProxy || dependencies.socks5) resolution = await resolveSystemProxy(dependencies);
  else {
    const now = Date.now();
    if (!cached || now - cached.at > CACHE_MS)
      cached = { at: now, value: resolveSystemProxy({}).catch(() => ({ env: {}, source: 'none' as const })) };
    resolution = await cached.value;
  }
  // An owner-provided NO_PROXY is kept as is.
  if (resolution.source === 'system' && (env.NO_PROXY || env.no_proxy))
    return { ...resolution, env: { HTTPS_PROXY: resolution.env.HTTPS_PROXY } };
  return resolution;
}
