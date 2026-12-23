import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import net from 'node:net';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { isBrowserUrlAllowed, PublicBrowserProxy, serviceBrowserTarget } from '../packages/coordinator/src/browser-network.ts';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';

async function listen(server: http.Server | net.Server, host = '127.0.0.1') {
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, host, () => { server.off('error', reject); resolve(); }); });
  return (server.address() as net.AddressInfo).port;
}
async function close(server: http.Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}
const authorization = (proxy: PublicBrowserProxy) => {
  const { username, password } = proxy.settings();
  return 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
};
async function request(proxy: PublicBrowserProxy, url: string) {
  const endpoint = new URL(proxy.settings().server);
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const outgoing = http.request({ host: endpoint.hostname, port: endpoint.port, path: url,
      headers: { 'Proxy-Authorization': authorization(proxy) } }, response => {
      let text = ''; response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode!, text }));
    });
    outgoing.on('error', reject); outgoing.end();
  });
}

test('each selected loopback alias has its own exact HTTP/WS or HTTPS/WSS origin', () => {
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    for (const scheme of ['http', 'https']) {
      const origin = `${scheme}://${host}:5173`;
      assert.equal(serviceBrowserTarget(origin + '/page', origin).origin, origin);
      assert.equal(serviceBrowserTarget(`${scheme === 'http' ? 'ws' : 'wss'}://${host}:5173/hmr`, origin, true).host, host + ':5173');
      for (const outside of [origin.replace(':5173', ':5174'), `${scheme}://example.com:5173`,
        `${scheme}://${host === 'localhost' ? '127.0.0.1' : 'localhost'}:5173`, 'file:///private', `${scheme}://user@${host}:5173`]) {
        assert.throws(() => serviceBrowserTarget(outside, origin, true), { code: 'SCOPE_DENIED' });
        assert.equal(isBrowserUrlAllowed(outside, 'service', origin, true), false);
      }
      assert.equal(isBrowserUrlAllowed(origin + '/page', 'service', origin), true);
      assert.equal(isBrowserUrlAllowed(`${scheme === 'http' ? 'ws' : 'wss'}://${host}:5173/hmr`, 'service', origin, true), true);
      assert.equal(serviceBrowserTarget('/relative/path', origin, false, origin).href, origin + '/relative/path');
    }
  }
});

test('service proxy permits only selected localhost DNS and exact HTTPS/WSS tunnel authority', async t => {
  const sockets = new Set<net.Socket>();
  const echo = net.createServer(socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.pipe(socket); });
  const port = await listen(echo);
  const proxy = await PublicBrowserProxy.openService('https://localhost:' + port);
  t.after(async () => { await proxy.close(); for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => echo.close(() => resolve())); });
  const endpoint = new URL(proxy.settings().server);
  const tunnel = (target: string) => new Promise<{ status: number; socket: net.Socket }>((resolve, reject) => {
    const outgoing = http.request({ host: endpoint.hostname, port: endpoint.port, method: 'CONNECT', path: target,
      headers: { 'Proxy-Authorization': authorization(proxy) } });
    outgoing.on('connect', (response, socket) => resolve({ status: response.statusCode!, socket }));
    outgoing.on('error', reject); outgoing.end();
  });
  const allowed = await tunnel('localhost:' + port);
  assert.equal(allowed.status, 200);
  const received = new Promise<string>(resolve => allowed.socket.once('data', chunk => resolve(chunk.toString())));
  allowed.socket.write('opaque TLS/WSS bytes');
  assert.equal(await received, 'opaque TLS/WSS bytes');
  allowed.socket.destroy();
  for (const target of ['localhost:' + (port === 65535 ? port - 1 : port + 1), '127.0.0.1:' + port]) {
    const blocked = await tunnel(target); assert.equal(blocked.status, 502); blocked.socket.destroy();
  }
  const invalid = await PublicBrowserProxy.openService('http://localhost:5173', { resolver: async () => [{ address: '192.168.0.1', family: 4 }] });
  t.after(() => invalid.close());
  await assert.rejects(invalid.resolve('localhost'), { code: 'SCOPE_DENIED' });
});

test('an IPv6 loopback service remains reachable through its selected bracketed origin', async t => {
  const server = http.createServer((_request, response) => response.end('IPv6 preview'));
  let port: number;
  try { port = await listen(server, '::1'); }
  catch (error) {
    if (['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('This execution host has no IPv6 loopback.'); return;
    }
    throw error;
  }
  const proxy = await PublicBrowserProxy.openService('http://[::1]:' + port);
  t.after(async () => { await proxy.close(); await close(server); });
  assert.deepEqual(await request(proxy, 'http://[::1]:' + port), { status: 200, text: 'IPv6 preview' });
  assert.equal((await request(proxy, 'http://localhost:' + port)).status, 502);
});

test('an asynchronous final ownership check is awaited before the real browser contacts its service',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    let hits = 0;
    const service = http.createServer((_request, response) => { hits++; response.end('Must not navigate'); });
    const port = await listen(service), db = new DatabaseSync(':memory:');
    const browsers = new Browsers(new Artifacts(db), db);
    const host = { closed: false, config: { workspace: { id: 'guard-fixture' }, node_id: 'local' },
      shutdownHooks: new Set<() => Promise<void>>() } as unknown as Host;
    let entered!: () => void, release!: () => void;
    const checking = new Promise<void>(resolve => { entered = resolve; });
    const result = new Promise<void>(resolve => { release = resolve; });
    t.after(async () => { release(); await browsers.closeAll(); db.close(); await close(service); });
    const creating = browsers.create(host, { id: 'guarded', url: 'http://127.0.0.1:' + port,
      navigation_mode: 'service', channel: 'msedge', width: 800, height: 600 }, undefined, async () => {
      entered();
      await result;
      throw Object.assign(new Error('The listener no longer belongs to this project.'), { code: 'SCOPE_DENIED' });
    });
    const rejected = assert.rejects(creating, { code: 'SCOPE_DENIED' });
    await checking;
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(hits, 0, 'a pending ownership check must not permit navigation');
    assert.equal(browsers.live.get('guarded')!.page.url(), 'about:blank');
    release();
    await rejected;
    assert.equal(hits, 0, 'a rejected ownership check never reaches the HTTP service');
    assert.equal(browsers.live.has('guarded'), false);
  });

test('real service browser permits local HTML/assets/HMR but redirects and subresources never reach another loopback port',
  { skip: process.platform !== 'win32', timeout: 45000 }, async t => {
    let outsideHits = 0, websocketHits = 0;
    const outside = http.createServer((_request, response) => { outsideHits++; response.end('Owner endpoint must not be reached'); });
    const outsidePort = await listen(outside), outsideOrigin = 'http://127.0.0.1:' + outsidePort;
    const dev = http.createServer((request, response) => {
      if (request.url === '/same') { response.writeHead(302, { Location: '/ok' }); response.end(); return; }
      if (request.url === '/escape' || request.url === '/asset-escape') {
        response.writeHead(302, { Location: outsideOrigin + '/private' }); response.end(); return;
      }
      if (request.url === '/assets.js') {
        response.setHeader('Content-Type', 'application/javascript');
        response.end(`document.querySelector('#asset').textContent='Asset loaded';
          fetch('/asset-escape').catch(()=>{});fetch('${outsideOrigin}/direct').catch(()=>{});
          const ws=new WebSocket(location.origin.replace('http:','ws:')+'/hmr');
          ws.onmessage=event=>document.querySelector('#socket').textContent=event.data;
          ws.onerror=()=>document.querySelector('#socket').textContent='HMR failed';`); return;
      }
      response.setHeader('Content-Type', 'text/html');
      response.end(request.url === '/ok' ? '<title>Same origin</title>Same-origin redirect works' :
        '<title>Local preview</title><p id="asset">Pending</p><p id="socket">Pending</p><script src="/assets.js"></script>');
    });
    const wss = new WebSocketServer({ server: dev });
    wss.on('connection', socket => { websocketHits++; socket.send('HMR connected'); });
    const devPort = await listen(dev), origin = 'http://127.0.0.1:' + devPort;
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-service-network-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config), db = new DatabaseSync(':memory:');
    const browsers = new Browsers(new Artifacts(db), db);
    t.after(async () => {
      await browsers.closeAll(); await host.close(); db.close();
      for (const socket of wss.clients) socket.terminate();
      await new Promise<void>(resolve => wss.close(() => resolve()));
      await close(dev); await close(outside);
      const real = await fs.realpath(directory);
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-service-network-'));
      await fs.rm(real, { recursive: true });
    });
    const initial = await browsers.create(host, { id: 'service', url: origin, navigation_mode: 'service', channel: 'msedge', width: 800, height: 600 });
    assert.equal(initial.navigation_mode, 'service');
    const surface = browsers.live.get('service')!;
    await surface.page.waitForFunction(() => document.querySelector('#asset')?.textContent === 'Asset loaded' && document.querySelector('#socket')?.textContent !== 'Pending');
    assert.equal(await surface.page.locator('#socket').innerText(), 'HMR connected', JSON.stringify(surface.events));
    assert.equal(websocketHits, 1);
    assert.equal(outsideHits, 0);
    await browsers.navigate(host, 'service', origin + '/same');
    assert.equal(await surface.page.title(), 'Same origin');
    await surface.page.goto(origin + '/escape', { waitUntil: 'domcontentloaded' }).catch(() => {});
    assert.equal(outsideHits, 0, 'a 302 redirect bypassing Playwright route still cannot reach the Owner port');
    const unguarded = await surface.browser.newContext();
    const raw = await unguarded.newPage();
    await raw.goto(outsideOrigin + '/raw', { timeout: 5000 }).catch(() => {});
    assert.equal(outsideHits, 0, 'network isolation remains active without Playwright route interception');
    await unguarded.close();
    const localhost = await PublicBrowserProxy.openService('http://localhost:' + devPort);
    t.after(() => localhost.close());
    assert.equal((await request(localhost, 'http://localhost:' + devPort + '/ok')).status, 200);
    assert.equal((await request(localhost, origin + '/ok')).status, 502, 'aliases do not expand the selected origin');
  });
