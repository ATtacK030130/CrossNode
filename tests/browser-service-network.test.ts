import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import net from 'node:net';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import {
  isBrowserSubresourceAllowed,
  isBrowserUrlAllowed,
  PublicBrowserProxy,
  SERVICE_LOCAL_PORT_DENIED_MESSAGE,
  serviceBrowserTarget,
} from '../packages/coordinator/src/browser-network.ts';
import { SharedBrowserProxy } from '../packages/coordinator/src/browser-shared-proxy.ts';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { BrowserLive } from '../packages/coordinator/src/browser-live.ts';
import { Services } from '../packages/coordinator/src/services.ts';
import { TaskBrowsers } from '../packages/coordinator/src/task-browsers.ts';
import type { Grant } from '../packages/contracts/src/index.ts';
import { EventEmitter } from 'node:events';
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

test('real service browser reaches an owned companion API and WebSocket, but documents, iframes and redirected navigations stay on the selected origin',
  { skip: process.platform !== 'win32', timeout: 45000 }, async t => {
    const apiHits: string[] = [];
    const api = http.createServer((request, response) => {
      apiHits.push(request.url!);
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.end('api-ok');
    });
    const wss = new WebSocketServer({ server: api });
    wss.on('connection', socket => socket.send('ws-ok'));
    const apiPort = await listen(api), apiOrigin = 'http://127.0.0.1:' + apiPort;
    const dev = http.createServer((request, response) => {
      if (request.url === '/escape') { response.writeHead(302, { Location: apiOrigin + '/navigated' }); response.end(); return; }
      response.setHeader('Content-Type', 'text/html');
      response.end(`<title>Frontend</title><p id="api"></p><p id="ws"></p><iframe src="${apiOrigin}/framed"></iframe><iframe src="/escape"></iframe>
        <script>fetch('${apiOrigin}/data').then(r=>r.text()).then(v=>{api.textContent=v},()=>{api.textContent='blocked'});
        const s=new WebSocket('ws://127.0.0.1:${apiPort}/ws');const w=document.getElementById('ws');
        s.onmessage=e=>{w.textContent=e.data};s.onerror=()=>{w.textContent='blocked'};</script>`);
    });
    const origin = 'http://127.0.0.1:' + await listen(dev), db = new DatabaseSync(':memory:');
    const browsers = new Browsers(new Artifacts(db), db);
    const host = { closed: false, config: { workspace: { id: 'companion-fixture' }, node_id: 'local' },
      shutdownHooks: new Set<() => Promise<void>>() } as unknown as Host;
    t.after(async () => {
      await browsers.closeAll(); db.close();
      for (const socket of wss.clients) socket.terminate();
      await new Promise<void>(resolve => wss.close(() => resolve()));
      await close(dev); await close(api);
    });
    await browsers.create(host, { id: 'frontend', url: origin, navigation_mode: 'service', channel: 'msedge', width: 800, height: 600,
      authorizeServiceSubresource: async target => Number(target.port) === apiPort });
    const page = browsers.live.get('frontend')!.page;
    await page.waitForFunction(() => document.querySelector('#api')?.textContent && document.querySelector('#ws')?.textContent);
    assert.equal(await page.locator('#api').innerText(), 'api-ok');
    assert.equal(await page.locator('#ws').innerText(), 'ws-ok');
    await page.goto(origin + '/escape', { waitUntil: 'domcontentloaded' }).catch(() => {});
    assert.deepEqual(apiHits.filter(url => url !== '/data'), [], 'no document request reaches the companion port');
  });

test('service mode positive allowlist permits same-project command/service HTTP+WS companion ports and denies unowned, control, cross-project, non-loopback, credentialed, exited, and errored targets', async t => {
  const db = new DatabaseSync(':memory:');
  const browsers = new Browsers(new Artifacts(db), db);
  const services = new Services(db);
  const taskBrowsers = new TaskBrowsers(db, browsers, services);
  const apiServer = http.createServer((req, res) => res.end('api-ok:' + req.url));
  const apiPort = await listen(apiServer);
  const sockets = new Set<net.Socket>();
  const wsServer = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.pipe(socket);
  });
  const wsPort = await listen(wsServer);
  const svcServer = http.createServer((_req, res) => res.end('svc-ok'));
  const svcPort = await listen(svcServer);
  const deniedSvcServer = http.createServer((_req, res) => res.end('denied-svc'));
  const deniedSvcPort = await listen(deniedSvcServer);
  const unownedServer = http.createServer((_req, res) => res.end('unowned'));
  const unownedPort = await listen(unownedServer);
  const controlServer = http.createServer((_req, res) => res.end('control'));
  const controlPort = await listen(controlServer);
  const otherProjectServer = http.createServer((_req, res) => res.end('other-project'));
  const otherProjectPort = await listen(otherProjectServer);

  const projectAHost = {
    closed: false,
    config: { workspace: { id: 'proj-a' }, node_id: 'local', command_profiles: [{ id: 'dev' }, { id: 'secret-svc' }] },
    shutdownHooks: new Set(),
  } as unknown as Host;
  const projectBHost = {
    closed: false,
    config: { workspace: { id: 'proj-b' }, node_id: 'local', command_profiles: [{ id: 'dev' }] },
    shutdownHooks: new Set(),
  } as unknown as Host;
  const target = { kind: 'conversation' as const, id: 'conv-1' };

  // Mock registered running services on project A (including one on controlPort to verify control port wins first).
  t.mock.method(services, 'list', (h: Host) =>
    h === projectAHost
      ? [
          { id: 'svc-api', profile_id: 'dev', url: `http://127.0.0.1:${svcPort}`, operation: { status: 'running' } },
          { id: 'svc-restricted', profile_id: 'secret-svc', url: `http://127.0.0.1:${deniedSvcPort}`, operation: { status: 'running' } },
          { id: 'svc-on-control', profile_id: 'dev', url: `http://127.0.0.1:${controlPort}`, operation: { status: 'running' } },
        ] as any
      : [],
  );
  t.mock.method(services, 'get', (_h: Host, id: string) =>
    id === 'svc-api'
      ? ({ id: 'svc-api', profile_id: 'dev', url: `http://127.0.0.1:${svcPort}` } as any)
      : ({ id: 'svc-restricted', profile_id: 'secret-svc', url: `http://127.0.0.1:${deniedSvcPort}` } as any),
  );
  db.prepare(
    'INSERT INTO task_browser_settings(project_id,kind,target_id,enabled,service_ids_json,web_enabled) VALUES(?,?,?,?,?,?)',
  ).run('proj-a', 'conversation', 'conv-1', 1, JSON.stringify(['svc-api']), 1);

  taskBrowsers.protectedLoopbackPorts.add(controlPort);
  let dynamicControlPort = -1;
  taskBrowsers.isControlPort = (port: number) => port === dynamicControlPort;

  let apiCommandAlive = true;
  let resolveApiExit!: () => void;
  const apiExitPromise = new Promise<void>(resolve => { resolveApiExit = resolve; });
  let shouldThrowOnPort = -1;
  let probeCalls = 0;

  taskBrowsers.findOwnedLocalPreviewImpl = async (h: Host, value: string) => {
    probeCalls++;
    const port = Number(new URL(value).port);
    if (port === shouldThrowOnPort) throw new Error('OS listener query failed');
    // Delay briefly to exercise concurrent query coalescing.
    await new Promise(resolve => setTimeout(resolve, 15));
    if (h === projectAHost && port === apiPort && apiCommandAlive) {
      return {
        operation_id: 'op-api',
        profile_id: 'dev',
        done: apiExitPromise,
        isCurrent: () => apiCommandAlive,
        assertOwned: async () => {},
      };
    }
    if (h === projectAHost && port === wsPort) {
      return {
        operation_id: 'op-ws',
        profile_id: 'dev',
        done: new Promise<void>(() => {}),
        isCurrent: () => true,
        assertOwned: async () => {},
      };
    }
    if (h === projectBHost && port === otherProjectPort) {
      return {
        operation_id: 'op-other-proj',
        profile_id: 'dev',
        done: new Promise<void>(() => {}),
        isCurrent: () => true,
        assertOwned: async () => {},
      };
    }
    return null;
  };

  // Non-loopback service origin never gets a companion loopback authorizer.
  assert.equal(taskBrowsers.createServiceSubresourceAuthorizer(projectAHost, target, 'https://example.test'), undefined);

  const ownerAuth = taskBrowsers.createServiceSubresourceAuthorizer(projectAHost, target, 'http://localhost:5173')!;
  assert.ok(ownerAuth);

  const proxy = await PublicBrowserProxy.openService('http://localhost:5173', {
    authorizeServiceSubresource: ownerAuth,
    resolver: async (host) => (host === 'localhost' ? [{ address: '127.0.0.1', family: 4 }] : []),
  });
  const shared = await SharedBrowserProxy.open({
    resolver: async (host) => (host === 'localhost' ? [{ address: '127.0.0.1', family: 4 }] : []),
  });
  const sharedReg = shared.registerContext({
    mode: 'service',
    serviceOrigin: 'http://localhost:5173',
    authorizeServiceSubresource: ownerAuth,
  });

  t.after(async () => {
    sharedReg.unregister();
    await shared.close();
    await proxy.close();
    await browsers.closeAll();
    db.close();
    for (const s of sockets) s.destroy();
    await new Promise<void>(resolve => wsServer.close(() => resolve()));
    await Promise.all([
      close(apiServer),
      close(svcServer),
      close(deniedSvcServer),
      close(unownedServer),
      close(controlServer),
      close(otherProjectServer),
    ]);
  });

  const sharedRequest = (url: string) => {
    const endpoint = new URL(sharedReg.settings.server);
    const auth = 'Basic ' + Buffer.from(sharedReg.settings.username + ':' + sharedReg.settings.password).toString('base64');
    return new Promise<{ status: number; text: string }>((resolve, reject) => {
      const outgoing = http.request({ host: endpoint.hostname, port: endpoint.port, path: url, headers: { 'Proxy-Authorization': auth } }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode!, text }));
      });
      outgoing.on('error', reject);
      outgoing.end();
    });
  };
  const connectTunnel = (proxySettings: { server: string; username: string; password: string }, authority: string) => {
    const endpoint = new URL(proxySettings.server);
    const auth = 'Basic ' + Buffer.from(proxySettings.username + ':' + proxySettings.password).toString('base64');
    return new Promise<{ status: number; socket: net.Socket }>((resolve, reject) => {
      const outgoing = http.request({ host: endpoint.hostname, port: endpoint.port, method: 'CONNECT', path: authority, headers: { 'Proxy-Authorization': auth } });
      outgoing.on('connect', (response, socket) => resolve({ status: response.statusCode!, socket }));
      outgoing.on('error', reject);
      outgoing.end();
    });
  };

  // 1. Concurrent requests to the same project-owned command port coalesce into a single findOwnedLocalPreview query.
  const callsBefore = probeCalls;
  const concurrent = await Promise.all([
    request(proxy, `http://127.0.0.1:${apiPort}/a`),
    request(proxy, `http://127.0.0.1:${apiPort}/b`),
    sharedRequest(`http://127.0.0.1:${apiPort}/c`),
    sharedRequest(`http://127.0.0.1:${apiPort}/d`),
  ]);
  for (const res of concurrent) assert.equal(res.status, 200);
  assert.equal(probeCalls - callsBefore, 1, 'concurrent lookups for the same host:port must coalesce');

  // 2. Same-project command WebSocket (CONNECT tunnel) succeeds via both PublicBrowserProxy and SharedBrowserProxy.
  for (const settings of [proxy.settings(), sharedReg.settings]) {
    const wsTunnel = await connectTunnel(settings, `localhost:${wsPort}`);
    assert.equal(wsTunnel.status, 200);
    const echo = new Promise<string>(resolve => wsTunnel.socket.once('data', chunk => resolve(chunk.toString())));
    wsTunnel.socket.write('ws-companion-ping');
    assert.equal(await echo, 'ws-companion-ping');
    wsTunnel.socket.destroy();
  }

  // 3. Same-project registered running service is allowed (both 127.0.0.1 and localhost alias).
  assert.equal((await request(proxy, `http://127.0.0.1:${svcPort}/health`)).text, 'svc-ok');
  assert.equal((await sharedRequest(`http://localhost:${svcPort}/health`)).text, 'svc-ok');

  // 4. Agent-opened tab enforces allowedService for registered services.
  const agentGrant = {
    id: 'grant-1',
    session_id: 'sess-1',
    permission_mode: 'auto',
    modes: ['read', 'execute'],
    command_profiles: ['dev'],
  } as unknown as Grant;
  const agentAuth = taskBrowsers.createServiceSubresourceAuthorizer(projectAHost, target, 'http://localhost:5173', agentGrant)!;
  assert.equal(await agentAuth(new URL(`http://127.0.0.1:${svcPort}/api`)), true);
  assert.equal(await agentAuth(new URL(`http://127.0.0.1:${deniedSvcPort}/api`)), false);
  assert.equal(await agentAuth(new URL(`http://localhost:${deniedSvcPort}/api`)), false);

  // 5. Unowned port, other project's command port, non-loopback, and credentialed URLs are rejected.
  const unownedRes = await request(proxy, `http://127.0.0.1:${unownedPort}/api`);
  assert.equal(unownedRes.status, 502);
  assert.equal(proxy.failure()?.code, 'SCOPE_DENIED');
  assert.equal(proxy.failure()?.message, SERVICE_LOCAL_PORT_DENIED_MESSAGE);
  assert.equal((await sharedRequest(`http://127.0.0.1:${unownedPort}/api`)).status, 502);
  assert.equal((await request(proxy, `http://127.0.0.1:${otherProjectPort}/api`)).status, 502);
  assert.equal((await request(proxy, 'http://192.168.1.50:8000/api')).status, 502);
  assert.equal((await request(proxy, 'http://example.com/api')).status, 502);
  assert.equal((await request(proxy, `http://user:pass@127.0.0.1:${apiPort}/api`)).status, 502);

  // 6. Control ports (protectedLoopbackPorts and dynamic isControlPort) are rejected BEFORE service/command checks.
  const ctrlRes = await request(proxy, `http://127.0.0.1:${controlPort}/rpc`);
  assert.equal(ctrlRes.status, 502);
  assert.equal(proxy.failure()?.code, 'SCOPE_DENIED');
  assert.match(proxy.failure()!.message, /Crossnode control endpoints/);
  dynamicControlPort = svcPort;
  assert.equal((await request(proxy, `http://127.0.0.1:${svcPort}/health`)).status, 502);
  assert.match(proxy.failure()!.message, /Crossnode control endpoints/);
  dynamicControlPort = -1;

  // 7. Query throwing an error fails closed.
  // A fresh authorizer has no cached denial, so the lookup really runs and throws.
  shouldThrowOnPort = apiPort;
  const uncachedAuth = taskBrowsers.createServiceSubresourceAuthorizer(projectAHost, target, 'http://localhost:5173')!;
  const callsBeforeThrow = probeCalls;
  assert.equal(await uncachedAuth(new URL(`http://127.0.0.1:${apiPort}/api`)), false);
  assert.equal(probeCalls - callsBeforeThrow, 1);
  shouldThrowOnPort = -1;

  // 8. After the project command exits, new connections are rejected immediately (not waiting out the 5s allow cache).
  apiCommandAlive = false;
  resolveApiExit();
  await new Promise(resolve => setTimeout(resolve, 10));
  const afterExit = await request(proxy, `http://127.0.0.1:${apiPort}/after-exit`);
  assert.equal(afterExit.status, 502);
  assert.equal(proxy.failure()?.message, SERVICE_LOCAL_PORT_DENIED_MESSAGE);
  const afterExitShared = await sharedRequest(`http://127.0.0.1:${apiPort}/after-exit`);
  assert.equal(afterExitShared.status, 502);

  // 9. Top-level navigation and document/iframe checks remain strictly exact-origin even for authorized companion ports.
  assert.equal(isBrowserUrlAllowed(`http://127.0.0.1:${svcPort}/page`, 'service', 'http://localhost:5173'), false);
  assert.equal(
    await isBrowserSubresourceAllowed(`http://127.0.0.1:${svcPort}/api`, 'service', 'http://localhost:5173', false, ownerAuth),
    true,
  );
  const mockPage = Object.assign(new EventEmitter(), {
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
    viewportSize: () => ({ width: 800, height: 600 }),
    isClosed: () => false,
    url: () => 'http://localhost:5173/',
    title: async () => 'Frontend',
    goto: async () => {},
  });
  const live = new BrowserLive(mockPage as any, 'nav-check', 'http://localhost:5173', () => {}, 'service');
  try {
    const taken = await live.takeControl('owner-1');
    await assert.rejects(
      live.input({
        owner_id: 'owner-1',
        control_epoch: taken.control_epoch,
        viewport_epoch: taken.viewport_epoch,
        sequence: 1,
        input: { type: 'navigate', url: `http://127.0.0.1:${svcPort}/other-port` },
      }),
      { code: 'SCOPE_DENIED' },
    );
  } finally {
    await live.close();
  }
});
