import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { chromium } from 'playwright-core';
import type { CDPSession } from 'playwright-core';
import { NativeDesktopTransport } from '../packages/coordinator/src/native-desktop-transport.ts';
import type { NativeWireEnvelope } from '../packages/coordinator/src/native-desktop-transport.ts';
import { NativeBrowserRuntime } from '../packages/coordinator/src/native-browser-runtime.ts';
import { BrowserLive } from '../packages/coordinator/src/browser-live.ts';

test('Private desktop transport requires ready, matches responses and rejects pending work on disconnect', async () => {
  const sent: NativeWireEnvelope[] = [];
  const bridge = new NativeDesktopTransport({ send: (value) => { sent.push(value); } });
  let ready = false;
  const waiting = bridge.waitReady().then(() => { ready = true; });
  await Promise.resolve(); assert.equal(ready, false);
  assert.equal(bridge.handleLine('shutdown'), false);
  bridge.receive({ native_browser: 1, type: 'event', event: 'ready', params: { protocol: 1 } });
  await waiting; assert.equal(ready, true);
  const response = bridge.request('native.lease', { browser_id: 'one' });
  bridge.receive({ native_browser: 1, type: 'response', id: 'not-pending', result: {} });
  bridge.receive({ native_browser: 1, type: 'response', id: sent[0].id, ok: true, result: { input_epoch: 7 } });
  assert.deepEqual(await response, { input_epoch: 7 });
  const pending = bridge.request('native.lease', { browser_id: 'two' });
  const rejected = assert.rejects(pending, { code: 'NATIVE_BROWSER_UNAVAILABLE' });
  bridge.dispose(); await rejected;
  await assert.rejects(bridge.waitReady(), { code: 'NATIVE_BROWSER_UNAVAILABLE' });
});

test('Native creation failure is explicit and cannot silently fall back to another browser', async () => {
  const methods: string[] = [];
  const bridge = new NativeDesktopTransport({ send: (request) => {
    methods.push(request.method);
    queueMicrotask(() => bridge.receive({ native_browser: 1, type: 'response', id: request.id,
      ...(request.method === 'native.create' ? { ok: false, error: { code: 'NATIVE_BROWSER_ERROR', message: 'fixture failed' } }
        : { ok: true, result: {} }) }));
  } });
  bridge.receive({ native_browser: 1, type: 'event', event: 'ready', params: { protocol: 1 } });
  const runtime = new NativeBrowserRuntime(bridge);
  await assert.rejects(runtime.create({ browser_id: 'failed', project_id: 'project', target: { kind: 'conversation', id: 'chat' },
    width: 640, height: 480, navigation_mode: 'service', origin: 'http://127.0.0.1:19001' }), { code: 'NATIVE_BROWSER_ERROR' });
  assert.deepEqual(methods, ['native.create', 'native.close']);
  bridge.dispose();
});

for (const navigationMode of ['service', 'public_web'] as const) test('Private native adapter keeps proxy authentication and same-page input scoped in ' + navigationMode,
  { skip: process.platform !== 'win32', timeout: 60000 }, async (t) => {
    // Real Chromium pages stand in for the COM endpoints. Protocol transport and
    // the production adapter, BrowserLive and Playwright clients are unchanged.
    const engine = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await engine.newContext({ viewport: { width: 640, height: 480 } });
    const source = await context.newPage();
    await source.setContent('<title>Native same page fixture</title><input id="entry"><button id="count" onclick="this.textContent=Number(this.textContent)+1">0</button>');
    const owner = await context.newPage();
    await owner.setContent('<title>Owner control page must stay private</title>');
    const primary = await context.newCDPSession(source);
    const ownerSession = await context.newCDPSession(owner);
    const targetId = (await primary.send('Target.getTargetInfo')).targetInfo.targetId;
    const ownerTarget = (await ownerSession.send('Target.getTargetInfo')).targetInfo.targetId;
    const protocol = (await fs.readFile('node_modules/playwright-core/types/protocol.d.ts', 'utf8'))
      .split('export type Events = {')[1].split('};')[0];
    const eventNames = [...protocol.matchAll(/"([\w.]+)":/g)].map((entry) => entry[1]);
    const sessions = new Map<string | undefined, CDPSession>([[undefined, primary]]);
    const commands: Array<{ method: string; lane: string; epoch?: number }> = [];
    const authReplies: Array<{ request_id: string; response: Record<string, string>; session_id?: string }> = [];
    let focused = false, epoch = 1, next = 0;
    let markPending!: () => void, sendLateReply!: () => void;
    const pendingCommand = new Promise<void>(resolve => { markPending = resolve; });
    const lateReply = new Promise<void>(resolve => { sendLateReply = resolve; });
    let duringLease: (() => void) | undefined;
    const bridge = new NativeDesktopTransport({ send: (request) => { void serve(request); } });
    const event = (name: string, params: unknown) => bridge.receive({ native_browser: 1, type: 'event',
      browser_id: 'native-fixture', event: name, params });
    const connectEvents = (session: CDPSession, id?: string) => {
      for (const method of eventNames) session.on(method as any,
        (params) => event('cdp', { method, params, session_id: id }));
    };
    connectEvents(primary);
    async function serve(request: NativeWireEnvelope) {
      try {
        const p = request.params as any;
        let result: any;
        if (request.method === 'native.create') result = { target_id: targetId, input_epoch: epoch,
          width: 640, height: 480, device_scale_factor: 1 };
        else if (request.method === 'native.lease') {
          result = { input_epoch: epoch, focused };
          const change = duringLease; duringLease = undefined; change?.();
        }
        else if (request.method === 'native.close') {
          await source.close(); event('closed', {}); result = { closed: true };
        } else if (request.method === 'native.cdp') {
          commands.push({ method: p.method, lane: p.lane, epoch: p.input_epoch });
          if (p.lane === 'agent' && (focused || p.input_epoch !== epoch) && !/^(Network|Fetch)\./.test(p.method))
            throw Object.assign(new Error('Native input epoch changed.'), { code: 'BROWSER_OWNER_CONTROLLED' });
          if (p.method === 'Runtime.evaluate' && p.params.expression === '"pending-at-close"') {
            markPending();
            await lateReply;
            result = { result: { type: 'string', value: 'late' } };
          } else if (p.method === 'Fetch.continueWithAuth' && p.params.requestId.startsWith('fixture-auth-')) {
            authReplies.push({ request_id: p.params.requestId, response: p.params.authChallengeResponse, session_id: p.session_id });
            result = {};
          } else if (p.method === 'Target.attachToTarget') {
            assert.equal(p.params.targetId, targetId);
            const id = 'native-session-' + ++next, session = await context.newCDPSession(source);
            sessions.set(id, session); connectEvents(session, id); result = { sessionId: id };
          } else if (p.method === 'Target.detachFromTarget') {
            const session = sessions.get(p.params.sessionId);
            assert.ok(session); await session.detach(); sessions.delete(p.params.sessionId); result = {};
          } else result = await sessions.get(p.session_id)!.send(p.method, p.params);
        } else throw new Error('Unexpected native fixture command');
        bridge.receive({ native_browser: 1, type: 'response', id: request.id, ok: true, result });
      } catch (error: any) {
        bridge.receive({ native_browser: 1, type: 'response', id: request.id, ok: false,
          error: { code: error.code ?? 'NATIVE_BROWSER_ERROR', message: error.message } });
      }
    }
    bridge.receive({ native_browser: 1, type: 'event', event: 'ready', params: { protocol: 1 } });
    const runtime = new NativeBrowserRuntime(bridge);
    const surface = await runtime.create({ browser_id: 'native-fixture', project_id: 'project', target: { kind: 'conversation', id: 'chat' },
      width: 640, height: 480, navigation_mode: navigationMode, origin: navigationMode === 'service' ? 'http://127.0.0.1:19001' : 'https://example.com',
      proxy: { server: 'http://127.0.0.1:19091', username: 'fixture-proxy-user', password: 'fixture-proxy-secret' } });
    const recorded: Array<{ kind: string; data: unknown }> = [];
    const live = new BrowserLive(surface.page, 'native-fixture', 'http://127.0.0.1:19001',
      (kind, data) => recorded.push({ kind, data }), 'service', undefined, surface.control);
    t.after(async () => { await live.close(); await runtime.dispose(); bridge.dispose(); await engine.close(); });
    assert.equal(surface.browser.contexts().length, 1);
    assert.equal(surface.context.pages().length, 1);
    assert.equal(await surface.page.title(), 'Native same page fixture');
    // Exercise the production event boundary while real Playwright request
    // routing has enabled Fetch interception. Exactly one reply must occur:
    // forwarding these events to Playwright would send a second Default reply.
    await surface.context.route('**/*', (route) => route.continue());
    const challenge = async (request_id: string, value: Record<string, string>) => {
      const before = authReplies.length;
      event('cdp', { method: 'Fetch.authRequired', params: { requestId: request_id,
        request: { url: 'https://example.com/private' },
        authChallenge: { source: 'Proxy', origin: 'http://127.0.0.1:19091', scheme: 'basic', realm: 'Crossnode browser', ...value } } });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(authReplies.length, before + 1, 'authentication event is consumed exactly once');
      return authReplies.at(-1)!.response;
    };
    assert.deepEqual(await challenge('fixture-auth-exact', {}), {
      response: 'ProvideCredentials', username: 'fixture-proxy-user', password: 'fixture-proxy-secret',
    });
    assert.deepEqual(await challenge('fixture-auth-exact', {}), { response: 'CancelAuth' }, 'rejected credentials cannot loop');
    assert.deepEqual(await challenge('fixture-auth-server', { source: 'Server' }), { response: 'CancelAuth' },
      'a website cannot obtain proxy credentials even when its realm and origin are spoofed');
    assert.deepEqual(await challenge('fixture-auth-port', { origin: 'http://127.0.0.1:19092' }), { response: 'CancelAuth' });
    assert.deepEqual(await challenge('fixture-auth-host', { origin: 'http://localhost:19091' }), { response: 'CancelAuth' });
    assert.deepEqual(await challenge('fixture-auth-userinfo', { origin: 'http://site@127.0.0.1:19091' }), { response: 'CancelAuth' });
    assert.deepEqual(await challenge('fixture-auth-path', { origin: 'http://127.0.0.1:19091/other' }), { response: 'CancelAuth' });
    assert.deepEqual(await challenge('fixture-auth-scheme', { scheme: 'digest' }), { response: 'CancelAuth' });
    await surface.context.unroute('**/*');
    const root = await surface.browser.newBrowserCDPSession();
    const targets = await root.send('Target.getTargets');
    assert.deepEqual(targets.targetInfos.map((target) => target.targetId), [targetId]);
    await assert.rejects(root.send('Target.attachToTarget', { targetId: ownerTarget, flatten: true }), /SCOPE_DENIED/);
    const observed = live.state();
    event('request.blocked', { origin: 'https://outside.example' });
    assert.deepEqual(recorded.at(-1), { kind: 'request.blocked', data: { origin: 'https://outside.example' } });
    assert.deepEqual(live.state(), observed, 'network diagnostics do not transfer control or invalidate the page');
    const diagnosticCount = recorded.length;
    bridge.receive({ native_browser: 1, type: 'event', browser_id: 'another-page',
      event: 'request.blocked', params: { origin: 'https://outside.example' } });
    assert.equal(recorded.length, diagnosticCount, 'blocked requests remain scoped to their native page');
    for (let i = 0; i < 3; i++) event('bounds', { width: 640, height: 480, device_scale_factor: 1 });
    assert.equal(live.state().page_revision, observed.page_revision, 'identical native bounds do not stale a snapshot');
    assert.equal(live.state().viewport_epoch, observed.viewport_epoch);
    await live.runAction({ session_id: 'agent', expected_revision: observed.page_revision }, async () => {
      await surface.page.locator('#entry').fill('duplicate bounds accepted');
    });
    assert.equal(await source.locator('#entry').inputValue(), 'duplicate bounds accepted');
    for (const bounds of [
      { width: 727, height: 704, device_scale_factor: 1 },
      { width: 727, height: 704, device_scale_factor: 1.25 },
    ]) {
      const prior = live.state();
      event('bounds', bounds);
      assert.equal(live.state().page_revision, prior.page_revision + 1);
      let executed = false;
      await assert.rejects(live.runAction({ session_id: 'agent', expected_revision: prior.page_revision }, async () => {
        executed = true; await surface.page.locator('#entry').fill('stale resize');
      }), { code: 'BROWSER_PAGE_CHANGED' });
      assert.equal(executed, false);
      await live.runAction({ session_id: 'agent', expected_revision: live.state().page_revision }, async () => {
        await surface.page.locator('#entry').fill('fresh viewport accepted');
      });
    }
    event('bounds', { width: 640, height: 480, device_scale_factor: 1 });
    const inputSession = await surface.context.newCDPSession(surface.page);
    let leaseActionExecuted = false;
    const revision = live.state().page_revision;
    event('title', { title: 'Dynamic page title' });
    assert.equal(live.state().title, 'Dynamic page title');
    assert.equal(live.state().page_revision, revision);
    await live.runAction({ session_id: 'agent' }, async () => {
      await live.runUrgentAction({ session_id: 'agent' }, async () => {
        await inputSession.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
        assert.equal(commands.findLast(command => command.method === 'Page.handleJavaScriptDialog')?.lane, 'agent');
      });
      await inputSession.send('Runtime.evaluate', { expression: '1' });
      assert.equal(commands.findLast(command => command.method === 'Runtime.evaluate')?.lane, 'agent');
    });
    duringLease = () => { focused = true; epoch++; event('focus', { focused, input_epoch: epoch }); };
    await assert.rejects(live.runUrgentAction({ session_id: 'agent' }, async () => {
      leaseActionExecuted = true;
    }), { code: 'BROWSER_OWNER_CONTROLLED' });
    assert.equal(leaseActionExecuted, false);
    focused = false; epoch++; event('focus', { focused, input_epoch: epoch });
    duringLease = () => event('bounds', { width: 642, height: 480, device_scale_factor: 1 });
    await assert.rejects(live.runAction({ session_id: 'agent', expected_revision: live.state().page_revision }, async () => {
      leaseActionExecuted = true;
    }), { code: 'BROWSER_PAGE_CHANGED' });
    assert.equal(leaseActionExecuted, false, 'resize while acquiring the native lease cannot bypass snapshot fencing');
    duringLease = () => { focused = true; epoch++; event('focus', { focused, input_epoch: epoch }); };
    await assert.rejects(live.runAction({ session_id: 'agent', expected_revision: live.state().page_revision }, async () => {
      leaseActionExecuted = true;
    }), { code: 'BROWSER_OWNER_CONTROLLED' });
    assert.equal(leaseActionExecuted, false, 'takeover while acquiring the native lease cannot execute callback');
    focused = false; epoch++; event('focus', { focused, input_epoch: epoch });
    event('bounds', { width: 640, height: 480, device_scale_factor: 1 });
    await live.runAction({ session_id: 'agent' }, async () => { await surface.page.locator('#entry').fill('Agent'); });
    assert.equal(await source.locator('#entry').inputValue(), 'Agent');
    assert.ok(commands.some((command) => command.method === 'Input.insertText' && command.lane === 'agent' && command.epoch === epoch));
    const before = live.state();
    focused = true; epoch++; event('focus', { focused, input_epoch: epoch });
    assert.equal(live.state().native_focused, true);
    assert.equal(live.state().mode, 'owner');
    assert.ok(live.state().control_epoch > before.control_epoch);
    await assert.rejects(live.runAction({ session_id: 'agent' }, async () => { await surface.page.locator('#count').click(); }),
      { code: 'BROWSER_OWNER_CONTROLLED' });
    await source.locator('#entry').fill('Native user');
    assert.equal(await surface.page.locator('#entry').inputValue(), 'Native user');
    const screenshot = await live.screenshot();
    assert.equal(screenshot.readUInt32BE(16), 640);
    assert.equal(screenshot.readUInt32BE(20), 480);
    const ignored = await live.configureViewport({ viewer_id: 'web', width: 1000, height: 900, device_scale_factor: 2 });
    assert.equal(ignored.width, 640); assert.equal(ignored.device_scale_factor, 1);
    assert.equal(commands.some((command) => command.method === 'Emulation.setDeviceMetricsOverride'), false);
    event('bounds', { width: 700, height: 500, device_scale_factor: 1.25 });
    assert.equal(live.state().width, 700); assert.equal(live.state().height, 500);
    assert.equal(live.state().device_scale_factor, 1.25);
    focused = false; epoch++; event('focus', { focused, input_epoch: epoch });
    assert.equal(live.state().mode, 'agent');
    await live.runAction({ session_id: 'agent', expected_revision: live.state().page_revision },
      async () => { await surface.page.locator('#count').click(); });
    assert.equal(await source.locator('#count').innerText(), '1');
    // Focus can change after the Host admitted a long action. The native side
    // must still fence its next CDP command using the already-issued epoch.
    await assert.rejects(live.runAction({ session_id: 'agent' }, async () => {
      focused = true; epoch++; event('focus', { focused, input_epoch: epoch });
      await inputSession.send('Input.insertText', { text: 'must not apply' });
    }), /BROWSER_OWNER_CONTROLLED/);
    assert.equal(await source.locator('#entry').inputValue(), 'Native user');
    // A trusted Owner toolbar action uses its separate lane even while focused.
    const toolbar = await live.takeControl('owner-toolbar', true);
    await live.input({ owner_id: 'owner-toolbar', control_epoch: toolbar.control_epoch,
      viewport_epoch: toolbar.viewport_epoch, sequence: 1, input: { type: 'key_down', key: 'Escape' } });
    assert.ok(commands.some((command) => command.method === 'Input.dispatchKeyEvent' && command.lane === 'owner'));
    // The native close event can arrive before an AX / capture session's last reply.
    const settled = assert.rejects(inputSession.send('Runtime.evaluate', { expression: '"pending-at-close"' }), /closed|detached/i);
    await pendingCommand;
    await surface.browser.close();
    sendLateReply();
    await settled;
    assert.equal(source.isClosed(), true);
    assert.equal(owner.isClosed(), false, 'Closing the native task Page cannot close Owner UI.');
  });
