import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContext, Page, ConnectOverCDPTransport } from 'playwright-core';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { NativeBrowserRuntime } from '../packages/coordinator/src/native-browser-runtime.ts';
import type { NativeBrowserCreate, NativeBrowserSurface } from '../packages/coordinator/src/native-browser-runtime.ts';
import { NativeDesktopTransport } from '../packages/coordinator/src/native-desktop-transport.ts';
import type { NativeWireEnvelope } from '../packages/coordinator/src/native-desktop-transport.ts';
import type { Host } from '../packages/p0-host/src/host.ts';

async function listen(server: http.Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

async function close(server: http.Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test('only a failed blank native surface can fall back, never a policy rejection or committed navigation',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    let visits = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/') visits++;
      res.end('<title>one visit</title>');
    });
    const url = await listen(server);
    const db = new DatabaseSync(':memory:');
    const browsers = new Browsers(new Artifacts(db), db);
    t.after(async () => { await browsers.closeAll(); db.close(); await close(server); });
    const host = { closed: false, config: { workspace: { id: 'project' } }, shutdownHooks: new Set() } as unknown as Host;
    const open = (id: string) => browsers.create(host, {
      id, url, channel: 'msedge', navigation_mode: 'service', width: 640, height: 480,
      native_target: { project_id: 'project', target: { kind: 'conversation', id: 'chat' } },
      initial_snapshot: false,
    });
    let code = 'SCOPE_DENIED';
    browsers.setNativeRuntime({ async create() { throw new CrossnodeError(code, 'fixture'); } } as unknown as NativeBrowserRuntime);
    await assert.rejects(open('denied'), { code: 'SCOPE_DENIED' });
    assert.equal(visits, 0);
    code = 'NATIVE_BROWSER_UNAVAILABLE';
    await open('fallback');
    assert.equal(browsers.liveState(host, 'fallback').presentation, 'stream');
    assert.equal(visits, 1);
  });

const cases = [
  { name: 'advertised native policy', native: true, resourcePolicy: 'native-proxy-v1', cached: true },
  { name: 'legacy native policy', native: true, resourcePolicy: undefined, cached: false },
  { name: 'unknown native policy', native: true, resourcePolicy: 'unsupported', cached: false },
  { name: 'streamed browser', native: false, resourcePolicy: undefined, cached: false },
];

for (const scenario of cases) test('HTTP routing and cache: ' + scenario.name,
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    let assetHits = 0, outsideHits = 0, routeInstalls = 0;
    const outside = http.createServer((_request, response) => { outsideHits++; response.end('outside'); });
    const outsideOrigin = await listen(outside);
    const server = http.createServer((request, response) => {
      if (request.url?.startsWith('/asset/')) {
        assetHits++;
        response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'public, max-age=3600' });
        response.end(request.url); return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>HTTP cache fixture</title><p>Isolated browser page</p>');
    });
    const origin = await listen(server);
    const db = new DatabaseSync(':memory:');
    const browsers = new Browsers(new Artifacts(db), db);
    const host = { closed: false, config: { workspace: { id: 'cache-project' }, node_id: 'local' },
      shutdownHooks: new Set<() => Promise<void>>() } as unknown as Host;
    let launched: Browser | undefined;
    t.after(async () => {
      await browsers.closeAll(); await launched?.close(); db.close();
      await close(server); await close(outside);
    });
    if (scenario.native) {
      // Actual Edge exercises the production Host's route/cache branch. The
      // capability and native network stack are fixtures; WebView2 policy and
      // native proxy authentication have separate real-desktop acceptance.
      const runtime = {
        async create(value: NativeBrowserCreate): Promise<NativeBrowserSurface> {
          assert.equal(value.project_id, 'cache-project');
          assert.deepEqual(value.target, { kind: 'conversation', id: 'cache-conversation' });
          assert.ok(value.proxy, 'the per-page authenticated policy proxy remains installed');
          // Supplying Playwright proxy credentials would independently disable
          // HTTP cache. Native WebView2 uses its own cache-preserving auth path.
          launched = await chromium.launch({ channel: 'msedge', headless: true });
          const context = await launched.newContext({ viewport: { width: 640, height: 480 } });
          const route = context.route.bind(context);
          context.route = async (...args) => { routeInstalls++; return route(...args); };
          const page = await context.newPage();
          return { browser: launched, context, page,
            resourcePolicy: scenario.resourcePolicy,
            control: {
              state: () => ({ focused: false, input_epoch: 1, width: 640, height: 480,
                device_scale_factor: 1, closed: page.isClosed() }),
              subscribe: () => () => {}, beginAgent: async () => () => {}, beginOwner: () => () => {},
            },
          } as NativeBrowserSurface;
        },
      } as unknown as NativeBrowserRuntime;
      browsers.setNativeRuntime(runtime);
    }
    await browsers.create(host, { id: 'cached-page', url: origin, channel: 'msedge', width: 640, height: 480,
      navigation_mode: 'service', ...(scenario.native ? { native_target: { project_id: 'cache-project',
        target: { kind: 'conversation' as const, id: 'cache-conversation' } } } : {}) });
    const page = browsers.live.get('cached-page')!.page;
    if (scenario.native) assert.equal(routeInstalls, scenario.cached ? 0 : 1);
    const assets = Array.from({ length: 6 }, (_, i) => '/asset/' + i);
    const fetchAssets = () => page.evaluate(async urls => Promise.all(urls.map(async url => {
      const response = await fetch(url); return response.text();
    })), assets);
    assert.deepEqual(await fetchAssets(), assets);
    assert.equal(assetHits, assets.length);
    assert.deepEqual(await fetchAssets(), assets);
    assert.equal(assetHits, assets.length * (scenario.cached ? 1 : 2),
      'only the explicitly supported native path retains HTTP cache');
    if (!scenario.cached) {
      assert.equal(await page.evaluate(async url => {
        try { await fetch(url); return 'reachable'; } catch { return 'blocked'; }
      }, outsideOrigin + '/private'), 'blocked');
      assert.equal(outsideHits, 0, 'legacy and streamed resource checks remain active');
    }
    await assert.rejects(browsers.snapshot({ ...host, config: { ...host.config,
      workspace: { ...host.config.workspace, id: 'another-project' } } } as Host, 'cached-page'), { code: 'NOT_FOUND' });
    const identity = await page.evaluate(() => location.href);
    assert.equal(identity, origin + '/', 'resource loading retains the same page');
  });

test('Native resource policy capability requires the exact reply and a configured proxy', async t => {
  // Only the create reply projection is under test here, not a COM/Chromium run.
  const page = {} as Page;
  const context = { pages: () => [page] } as unknown as BrowserContext;
  t.mock.method(chromium, 'connectOverCDP', async () => ({
    contexts: () => [context], close: async () => {},
  }) as unknown as Browser);
  for (const [replyPolicy, proxyConfigured, expected] of [
    ['native-proxy-v1', true, 'native-proxy-v1'],
    ['native-proxy-v1', false, undefined],
    [undefined, true, undefined],
    ['native-proxy-v2', true, undefined],
  ] as const) {
    const calls: NativeWireEnvelope[] = [];
    const bridge = new NativeDesktopTransport({ send: request => {
      calls.push(request);
      queueMicrotask(() => bridge.receive({ native_browser: 1, type: 'response', id: request.id, ok: true,
        result: request.method === 'native.create' ? { target_id: 'fixture-target', resource_policy: replyPolicy } : {} }));
    } });
    bridge.receive({ native_browser: 1, type: 'event', event: 'ready', params: { protocol: 1 } });
    const runtime = new NativeBrowserRuntime(bridge);
    try {
      const surface = await runtime.create({ browser_id: 'fixture-page', project_id: 'fixture-project',
        target: { kind: 'conversation', id: 'fixture-chat' }, width: 640, height: 480,
        navigation_mode: 'service', origin: 'http://127.0.0.1:12345',
        ...(proxyConfigured ? { proxy: { server: 'http://127.0.0.1:12346', username: 'fixture', password: 'fixture' } } : {}),
      });
      assert.equal(surface.resourcePolicy, expected);
      assert.deepEqual(calls.filter(call => call.method === 'native.cdp').map(call => call.params.method),
        expected ? ['Fetch.enable'] : [], 'only the new capability initializes managed proxy authentication');
      await surface.browser.close();
    } finally { await runtime.dispose(); bridge.dispose(); }
  }
});

async function nativeAuthenticationFixture(t: TestContext) {
  let transport!: ConnectOverCDPTransport;
  const delivered: Array<Record<string, unknown>> = [], calls: NativeWireEnvelope[] = [];
  const context = { pages: () => [{} as Page] } as unknown as BrowserContext;
  t.mock.method(chromium, 'connectOverCDP', async (value: ConnectOverCDPTransport) => {
    transport = value;
    transport.onmessage = message => delivered.push(message as Record<string, unknown>);
    return { contexts: () => [context], close: async () => {} } as unknown as Browser;
  });
  const bridge = new NativeDesktopTransport({ send: request => {
    calls.push(request);
    queueMicrotask(() => bridge.receive({ native_browser: 1, type: 'response', id: request.id, ok: true,
      result: request.method === 'native.create'
        ? { target_id: 'fixture-target', resource_policy: 'native-proxy-v1' } : {} }));
  } });
  bridge.receive({ native_browser: 1, type: 'event', event: 'ready', params: { protocol: 1 } });
  const runtime = new NativeBrowserRuntime(bridge);
  t.after(async () => { await runtime.dispose(); bridge.dispose(); });
  const surface = await runtime.create({ browser_id: 'auth-page', project_id: 'auth-project',
    target: { kind: 'conversation', id: 'auth-chat' }, width: 640, height: 480,
    navigation_mode: 'service', origin: 'http://127.0.0.1:12345',
    proxy: { server: 'http://127.0.0.1:12346', username: 'fixture-user', password: 'fixture-secret' },
  });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const event = async (method: string, params: Record<string, unknown>, session_id?: string, browser_id = 'auth-page') => {
    bridge.receive({ native_browser: 1, type: 'event', browser_id, event: 'cdp',
      params: { method, params, ...(session_id ? { session_id } : {}) } });
    await flush();
  };
  let next = 0;
  const command = async (method: string, params: Record<string, unknown> = {}, sessionId = 'native-main-auth-page') => {
    const id = ++next;
    transport.send({ id, method, params, sessionId });
    await flush();
    const reply = delivered.find(message => message.id === id);
    assert.ok(reply, 'the explicit CDP command completes');
    assert.equal(reply.error, undefined);
  };
  return { surface, calls, delivered, event, command };
}

test('Native managed proxy authentication preserves cache and handles only scoped proxy challenges once', async t => {
  const fixture = await nativeAuthenticationFixture(t);
  const { surface, calls, delivered, event } = fixture;
  assert.deepEqual(calls.filter(call => call.method === 'native.cdp').map(call => call.params), [{
    browser_id: 'auth-page', method: 'Fetch.enable', lane: 'system',
    params: { handleAuthRequests: true, patterns: [{ urlPattern: '*', requestStage: 'Request' }] },
  }]);
  const state = surface.control.state(), releaseOwner = surface.control.beginOwner();
  await event('Fetch.requestPaused', { requestId: 'image-one', request: { url: 'http://127.0.0.1:12345/image' } });
  const continued = calls.filter(call => call.params.method === 'Fetch.continueRequest');
  assert.equal(continued.length, 1);
  assert.deepEqual(continued[0].params, { browser_id: 'auth-page', method: 'Fetch.continueRequest',
    params: { requestId: 'image-one' }, lane: 'system' });
  assert.equal(delivered.length, 0, 'managed requests are consumed instead of forwarded to a second handler');
  const challenge = (requestId: string, source: string, origin = 'http://127.0.0.1:12346') => event('Fetch.authRequired', {
    requestId, request: { url: 'http://127.0.0.1:12345/' }, authChallenge: { source, origin, scheme: 'basic' },
  });
  await challenge('proxy-once', 'Proxy');
  await challenge('website-401', 'Server');
  await challenge('foreign-proxy', 'Proxy', 'http://127.0.0.1:12347');
  await challenge('proxy-once', 'Proxy');
  const replies = calls.filter(call => call.params.method === 'Fetch.continueWithAuth');
  assert.deepEqual(replies.map(call => (call.params.params as Record<string, unknown>).authChallengeResponse), [
    { response: 'ProvideCredentials', username: 'fixture-user', password: 'fixture-secret' },
    { response: 'CancelAuth' }, { response: 'CancelAuth' }, { response: 'CancelAuth' },
  ]);
  const before = calls.length;
  await event('Fetch.requestPaused', { requestId: 'foreign-browser' }, undefined, 'another-page');
  await event('Fetch.authRequired', { requestId: 'foreign-session' }, 'unattached-session');
  assert.equal(calls.length, before, 'foreign browser and unattached target events never use this page');
  assert.equal(delivered.length, 0);
  assert.deepEqual(surface.control.state(), state, 'network authentication never changes input ownership or viewport');
  assert.ok(calls.every(call => call.params.method !== 'Network.setCacheDisabled'));
  releaseOwner();
});

test('Explicit Fetch interception hands requests back and disabling it restores native proxy authentication', async t => {
  const { surface, calls, delivered, event, command } = await nativeAuthenticationFixture(t);
  const explicit = { handleAuthRequests: true, patterns: [{ urlPattern: '*', requestStage: 'Request' }] };
  await command('Fetch.enable', explicit);
  const before = calls.length;
  await event('Fetch.requestPaused', { requestId: 'explicit-request' });
  assert.equal(calls.length, before, 'the native adapter must not race the explicit route handler');
  assert.deepEqual(delivered.filter(message => message.method === 'Fetch.requestPaused'), [{
    method: 'Fetch.requestPaused', params: { requestId: 'explicit-request' }, sessionId: 'native-main-auth-page',
  }]);
  await command('Fetch.continueRequest', { requestId: 'explicit-request' });
  assert.equal(calls.filter(call => call.params.method === 'Fetch.continueRequest').length, 1);
  await command('Fetch.disable');
  assert.equal(calls.at(-1)!.params.method, 'Fetch.enable', 'removing a route preserves cold proxy authentication');
  await event('Fetch.requestPaused', { requestId: 'managed-again' });
  assert.equal(calls.filter(call => call.params.method === 'Fetch.continueRequest').length, 2);
  assert.equal(delivered.filter(message => message.method === 'Fetch.requestPaused').length, 1);
  assert.ok(calls.every(call => call.params.method !== 'Fetch.disable' && call.params.method !== 'Network.setCacheDisabled'));
  await surface.browser.close();
  const afterClose = calls.length;
  await event('Fetch.requestPaused', { requestId: 'late-after-close' });
  assert.equal(calls.length, afterClose, 'late events cannot revive the closed page');
});
