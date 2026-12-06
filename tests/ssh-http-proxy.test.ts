import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { openSshHttpTunnel, sshHttpProxyFor } from '../packages/coordinator/src/ssh-http-proxy.ts';

async function proxyFixture(t: TestContext, reply: string | undefined) {
  const server = createServer();
  const sockets = new Set<Socket>();
  const requests: { target?: string; host?: string }[] = [];
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('connect', (req, socket) => {
    requests.push({ target: req.url, host: req.headers.host });
    if (reply) socket.write(reply);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { requests, url: new URL(`http://127.0.0.1:${address.port}`) };
}

const signal = () => new AbortController().signal;

test('SSH proxy configuration matches only the configured host and port', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'crossnode-ssh-proxy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = pathToFileURL(path.join(dir, 'routes.json'));
  assert.equal(await sshHttpProxyFor('test.example', 22, file), undefined);
  await writeFile(file, '{"test.example:22":"http://127.0.0.1:16410"}');
  assert.equal((await sshHttpProxyFor('TEST.example', 22, file))?.origin, 'http://127.0.0.1:16410');
  assert.equal(await sshHttpProxyFor('test.example', 23, file), undefined);
  assert.equal(await sshHttpProxyFor('other.example', 22, file), undefined);
  await writeFile(file, '{"test.example:22":"http://user:password@proxy.example"}');
  await assert.rejects(sshHttpProxyFor('test.example', 22, file), { code: 'SSH_CONNECT_FAILED' });
});

test('SSH CONNECT preserves the destination and any SSH data that follows the headers', async t => {
  const { url, requests } = await proxyFixture(t, 'HTTP/1.1 200 Connection Established\r\n\r\nSSH-2.0-test\r\n');
  const socket = await openSshHttpTunnel(url, '2001:db8::1', 22, signal());
  try {
    const [data] = await once(socket, 'data');
    assert.equal(String(data), 'SSH-2.0-test\r\n');
    assert.deepEqual(requests, [{ target: '[2001:db8::1]:22', host: '[2001:db8::1]:22' }]);
  } finally {
    socket.destroy();
  }
});

test('SSH CONNECT reports proxy rejection, timeouts and cancellation', async t => {
  const denied = await proxyFixture(t, 'HTTP/1.1 403 Forbidden\r\n\r\n');
  const stalled = await proxyFixture(t, undefined);
  await assert.rejects(openSshHttpTunnel(denied.url, 'test.example', 22, signal()), { code: 'SSH_CONNECT_FAILED' });
  await assert.rejects(openSshHttpTunnel(stalled.url, 'test.example', 22, signal(), 100), { code: 'SSH_TIMEOUT' });
  const controller = new AbortController();
  const dialing = openSshHttpTunnel(stalled.url, 'test.example', 22, controller.signal);
  controller.abort();
  await assert.rejects(dialing, { name: 'AbortError' });
});
