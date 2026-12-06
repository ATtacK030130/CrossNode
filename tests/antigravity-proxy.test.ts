import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import {
  parseRegQuery, parseWindowsProxyServer, resolveAntigravityProxy, speaksSocks5,
} from '../packages/agent-host/src/antigravity-proxy.ts';

test('Windows proxy server strings resolve to loopback endpoints only', () => {
  assert.deepEqual(parseWindowsProxyServer('127.0.0.1:16410'), { host: '127.0.0.1', port: 16410, scheme: null });
  assert.deepEqual(parseWindowsProxyServer('http=127.0.0.1:7899;https=127.0.0.1:7890'), { host: '127.0.0.1', port: 7890, scheme: null });
  assert.deepEqual(parseWindowsProxyServer('socks=localhost:7898'), { host: 'localhost', port: 7898, scheme: 'socks5' });
  assert.deepEqual(parseWindowsProxyServer('[::1]:1080'), { host: '[::1]', port: 1080, scheme: null });
  for (const remote of ['10.0.0.2:8080', 'proxy.corp.example:3128', '127.0.0.1', '127.0.0.1:0', '127.0.0.1:99999', '', null])
    assert.equal(parseWindowsProxyServer(remote), null, String(remote));
});

test('reg query output is parsed for ProxyEnable and ProxyServer', () => {
  const output = '\r\nHKEY_CURRENT_USER\\...\\Internet Settings\r\n    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:16410\r\n';
  assert.deepEqual(parseRegQuery(output), { enabled: true, server: '127.0.0.1:16410' });
  assert.deepEqual(parseRegQuery(output.replace('0x1', '0x0')), { enabled: false, server: '127.0.0.1:16410' });
  assert.deepEqual(parseRegQuery(''), { enabled: false, server: null });
});

const system = (server: string, enabled = true, socks = true) => ({ platform: 'win32' as const,
  readSystemProxy: async () => ({ enabled, server }), socks5: async () => socks });

test('an enabled local system proxy is handed to agy; explicit variables win', async () => {
  assert.deepEqual(await resolveAntigravityProxy({}, system('127.0.0.1:16410')),
    { env: { HTTPS_PROXY: 'socks5://127.0.0.1:16410', NO_PROXY: 'localhost,127.0.0.1,::1' }, source: 'system', proxy: 'socks5://127.0.0.1:16410' });
  assert.equal((await resolveAntigravityProxy({}, system('127.0.0.1:8080', true, false))).env.HTTPS_PROXY, 'http://127.0.0.1:8080');
  assert.deepEqual((await resolveAntigravityProxy({ NO_PROXY: 'corp.local' }, system('127.0.0.1:16410'))).env,
    { HTTPS_PROXY: 'socks5://127.0.0.1:16410' }, 'owner NO_PROXY is kept');
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'HTTP_PROXY'])
    assert.deepEqual(await resolveAntigravityProxy({ [key]: 'http://127.0.0.1:1' }, system('127.0.0.1:16410')), { env: {}, source: 'explicit' });
  assert.equal((await resolveAntigravityProxy({}, system('127.0.0.1:16410', false))).source, 'none', 'system proxy switched off');
  assert.equal((await resolveAntigravityProxy({}, system('10.1.1.1:3128'))).source, 'none', 'non-loopback proxies are not adopted');
  assert.equal((await resolveAntigravityProxy({}, { ...system('127.0.0.1:16410'), platform: 'linux' })).source, 'none');
});

test('SOCKS5 detection completes the no-auth greeting and rejects plain HTTP ports', async t => {
  const socks = net.createServer(socket => socket.once('data', () => socket.end(Buffer.from([0x05, 0x00]))));
  const http = net.createServer(socket => socket.once('data', () => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')));
  await Promise.all([socks, http].map(server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))));
  t.after(() => { socks.close(); http.close(); });
  const port = (server: net.Server) => (server.address() as net.AddressInfo).port;
  assert.equal(await speaksSocks5('127.0.0.1', port(socks)), true);
  assert.equal(await speaksSocks5('127.0.0.1', port(http)), false);
  const closed = net.createServer();
  await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
  const unused = port(closed);
  await new Promise<void>(resolve => closed.close(() => resolve()));
  assert.equal(await speaksSocks5('127.0.0.1', unused), false);
});
