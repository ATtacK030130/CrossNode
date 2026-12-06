import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { Socket } from 'node:net';
import { CrossnodeError } from '../../contracts/src/index.ts';

const localRoutes = new URL('../../../.crossnode/ssh-http-proxies.json', import.meta.url);

function authority(host: string, port: number) {
  return `${host.includes(':') ? `[${host}]` : host}:${port}`;
}

/** Owner-local transport overrides are not part of the node's identity or credentials. */
export async function sshHttpProxyFor(host: string, port: number, file = localRoutes) {
  let routes: unknown;
  try {
    routes = JSON.parse(await readFile(file, 'utf8'));
    if (!routes || typeof routes !== 'object' || Array.isArray(routes)) throw new Error();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new CrossnodeError('SSH_CONNECT_FAILED', 'The local SSH proxy configuration could not be read.');
  }
  const key = authority(host.toLowerCase(), port);
  if (!Object.hasOwn(routes, key)) return undefined;
  try {
    const value = (routes as Record<string, unknown>)[key];
    if (typeof value !== 'string') throw new Error();
    const proxy = new URL(value);
    if (proxy.protocol !== 'http:' || !proxy.hostname || proxy.username || proxy.password ||
      proxy.pathname !== '/' || proxy.search || proxy.hash || proxy.port === '0') throw new Error();
    return proxy;
  } catch {
    throw new CrossnodeError('SSH_CONNECT_FAILED', 'This SSH destination requires a valid HTTP proxy URL without credentials.');
  }
}

/** The proxy sees the destination only; SSH still performs its own host verification and authentication. */
export async function openSshHttpTunnel(proxy: URL, host: string, port: number, signal: AbortSignal, timeoutMs = 10000) {
  signal.throwIfAborted();
  const target = authority(host, port);
  return new Promise<Socket>((resolve, reject) => {
    const req = request(proxy, { method: 'CONNECT', path: target, headers: { Host: target }, agent: false });
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    };
    const fail = (error: unknown) => {
      cleanup();
      req.destroy();
      reject(error);
    };
    const abort = () => fail(signal.reason);
    const timer = setTimeout(() => fail(new CrossnodeError('SSH_TIMEOUT', 'The HTTP proxy did not open the SSH tunnel in time.')), timeoutMs);
    signal.addEventListener('abort', abort, { once: true });
    req.on('error', () => fail(new CrossnodeError('SSH_CONNECT_FAILED', 'Could not connect to the configured SSH proxy.')));
    req.once('connect', (response, socket, head) => {
      cleanup();
      if (response.statusCode !== 200 || signal.aborted) {
        socket.destroy();
        reject(signal.aborted ? signal.reason : new CrossnodeError('SSH_CONNECT_FAILED', 'The HTTP proxy refused the SSH tunnel.'));
        return;
      }
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.end();
  });
}

export async function openConfiguredSshTunnel(host: string, port: number, signal: AbortSignal) {
  const proxy = await sshHttpProxyFor(host, port);
  signal.throwIfAborted();
  return proxy ? openSshHttpTunnel(proxy, host, port, signal) : undefined;
}
