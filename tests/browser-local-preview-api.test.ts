import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { normalizeToolResult } from '../packages/mcp-bridge/src/content.ts';
import type { ToolName } from '../packages/contracts/src/index.ts';

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await read();
    if (ready(value)) return value;
    await delay(50);
  }
  assert.fail('Timed out waiting for ' + label);
}

async function port() {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const value = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return value;
}

/** Actual authenticated Owner RPC, Host tool calls, and browser process; no Agent/model starts. */
async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-local-preview-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  const address = await host.listen();
  const owner = new WorkbenchServer(host, { connectionServiceDirectory: path.join(directory, 'no-connections'), allowQuotaReads: false });
  owner.backend.teamService.scheduler.ports.availableSlots = () => 0;
  owner.backend.teamService.scheduler.tick = async () => {};
  t.after(async () => {
    await owner.close();
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-local-preview-api-'));
    await fs.rm(real, { recursive: true });
  });
  const { launch_url } = await owner.listen();
  const login = await fetch(launch_url, { redirect: 'manual' });
  assert.equal(login.status, 303);
  const cookie = login.headers.get('set-cookie')!.split(';', 1)[0];
  await login.body?.cancel();
  const call = async (method: string, params: Record<string, unknown>) => {
    const response = await fetch(owner.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: owner.endpoint, 'Content-Type': 'application/json', 'X-Crossnode-Control': '1' },
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
    });
    const body = await response.json() as any;
    if (!body.ok) throw Object.assign(new Error(body.error?.message), { code: body.error?.code });
    return body.data;
  };
  const project = host.config.workspace.id;
  await call('agent_profiles.create', { id: 'metadata-only', name: 'Never launched fixture', provider: 'claude',
    node_id: 'local', executable: process.execPath, web_search: 'disabled' });
  const chat = async (id: string, projectId = project) => {
    await call('conversations.create', { id, project_id: projectId, agent_profile_id: 'metadata-only', expected_profile_revision: 1 });
    return { project_id: projectId, target: { kind: 'conversation' as const, id } };
  };
  const agent = async (scope: Awaited<ReturnType<typeof chat>>, mode = 'full_access', commandProfiles: string[] = []) => {
    const session = randomUUID();
    const grant = await call('grants.issue', { project_id: scope.project_id, session_id: session,
      permission_mode: mode, full_access_confirmed: mode === 'full_access',
      modes: mode === 'read_only' ? ['read'] : ['read', 'execute'], command_profiles: commandProfiles,
      visual_origins: [], approval_tools: [] });
    const now = new Date().toISOString();
    owner.backend.db.prepare(`INSERT INTO conversation_turns
      (id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
      VALUES(?,?,?,?,?,'succeeded',?,?,?)`).run(session, scope.target.id, session, 'metadata-fixture', 'No model request', grant.id, now, now);
    const client = new BridgeClient(JSON.parse(await fs.readFile(grant.bridge_config_file, 'utf8')));
    return { grant, client, call: async (tool: ToolName, args: Record<string, unknown> = {}) =>
      ((await client.call(tool, args)) as { data: any }).data };
  };
  return { directory, fixture, host, hostEndpoint: address, owner, project, call, chat, agent, assertNoModel() {
    assert.equal(owner.backend.sessions.live.size, 0);
    assert.equal(owner.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
  } };
}

async function deny(action: () => Promise<any>, code = 'SCOPE_DENIED') {
  let result: any;
  try { result = await action(); }
  catch (error) { assert.equal((error as any).code, code); return; }
  assert.equal(result.status, 'failed');
  assert.equal(result.result.error.code, code);
}

async function serverScript(root: string, name: string, listenPort: number) {
  const file = path.join(root, name + '.mjs');
  const html = `<!doctype html><meta charset="utf-8"><title>Local preview fixture</title><h1>Local preview fixture</h1><p id="asset">asset-waiting</p><p id="socket">socket-waiting</p><p id="count">0</p><button id="increment" onclick="document.querySelector('#count').textContent='1'">Increment</button><script src="/asset.js"></script>`;
  await fs.writeFile(file, `import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
const server = createServer((req,res) => {
  if(req.url === '/asset.js') { res.setHeader('Content-Type','text/javascript'); res.end("document.querySelector('#asset').textContent='asset-ready'; const socket=new WebSocket(location.origin.replace('http','ws')+'/ws'); socket.onmessage=e=>document.querySelector('#socket').textContent=e.data;"); return; }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(${JSON.stringify(html)});
});
server.on('upgrade',(request,socket)=>{
  const accept=createHash('sha1').update(request.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: '+accept+'\\r\\n\\r\\n');
  const text=Buffer.from('socket-ready');socket.write(Buffer.concat([Buffer.from([0x81,text.length]),text]));
  socket.on('error',()=>{});socket.on('data',()=>{});
});
server.listen(${listenPort},'127.0.0.1',()=>console.log('preview-ready'));
`);
  return file;
}

async function reachable(url: string) {
  return until(async () => {
    try { const response = await fetch(url, { signal: AbortSignal.timeout(1000) }); await response.body?.cancel(); return response.ok; }
    catch { return false; }
  }, Boolean, 'fixture HTTP server');
}

test('browser preflight recovery returns a bounded current snapshot without clicking or navigating',
  { skip: process.platform !== 'win32', timeout: 90000 }, async t => {
    const f = await setup(t), scope = await f.chat('recovery-chat'), agent = await f.agent(scope);
    const file = path.join(f.fixture.root, 'recovery.html');
    await fs.writeFile(file, '<h1>Recovery fixture</h1><button id="count" onclick="this.textContent=Number(this.textContent)+1">0</button>');
    const opened = await agent.call('browser_open', { url: pathToFileURL(file).href, idempotency_key: 'open-recovery' });
    assert.equal(opened.status, 'succeeded');
    const browserId = opened.result.browser_id;
    const page = f.owner.backend.browsers.live.get(browserId)!.page;
    const originalUrl = page.url();
    const missing = await agent.call('browser_navigate', {
      browser_id: browserId, url: originalUrl + '?next=1', idempotency_key: 'missing-revision-recovery',
    });
    assert.equal(missing.status, 'failed');
    assert.equal(missing.result.error.code, 'BROWSER_SNAPSHOT_REQUIRED');
    const observed = missing.result.error.browser_recovery;
    assert.equal(observed.action_executed, false);
    assert.equal(observed.expected_revision, null);
    assert.equal(observed.current_revision, observed.snapshot.page_revision);
    assert.equal(observed.next_action, 'review_snapshot');
    assert.equal(observed.snapshot.detail, 'compact');
    assert.equal(observed.snapshot.control.controller_session_id, null, 'recovery does not acquire an Agent lease');
    assert.ok(observed.snapshot.text.length <= 6000);
    assert.ok(observed.snapshot.elements.length <= 30);
    assert.equal(page.url(), originalUrl, 'missing revision did not navigate');

    await f.call('task_browsers.viewport', { ...scope, browser_id: browserId,
      viewer_id: 'resize-observer', width: 720, height: 600, device_scale_factor: 1 });
    const args = { browser_id: browserId, action: 'click', selector: '#count',
      expected_revision: observed.current_revision, idempotency_key: 'stale-revision-recovery' };
    const stale = await agent.call('browser_action', args);
    assert.equal(stale.status, 'failed');
    assert.equal(stale.result.error.code, 'BROWSER_PAGE_CHANGED');
    const recovery = stale.result.error.browser_recovery;
    assert.equal(recovery.action_executed, false);
    assert.equal(recovery.expected_revision, observed.current_revision);
    assert.ok(recovery.current_revision > observed.current_revision);
    assert.equal(recovery.current_revision, recovery.snapshot.page_revision);
    assert.equal(recovery.next_action, 'review_snapshot');
    assert.equal(await page.locator('#count').innerText(), '0', 'stale click was not executed');
    const repeat = await agent.call('browser_action', args);
    assert.equal(repeat.id, stale.id, 'old key preserves the failed operation rather than retrying it');
    assert.equal(await page.locator('#count').innerText(), '0');
    const clicked = await agent.call('browser_action', {
      ...args, expected_revision: recovery.snapshot.page_revision, idempotency_key: 'reviewed-fresh-click',
    });
    assert.equal(clicked.status, 'succeeded');
    assert.equal(await page.locator('#count').innerText(), '1');

    await f.call('task_browsers.control', { ...scope, browser_id: browserId, owner_id: 'human', action: 'take' });
    const held = await agent.call('browser_navigate', {
      browser_id: browserId, url: originalUrl + '?owner=1', idempotency_key: 'missing-during-owner',
    });
    assert.equal(held.result.error.browser_recovery.next_action, 'wait_for_owner');
    assert.equal(held.result.error.browser_recovery.snapshot, undefined);
    assert.equal(f.owner.backend.browsers.liveState(f.host, browserId).mode, 'owner');
    assert.equal(page.url(), originalUrl);
    f.assertNoModel();
  });

test('project file URLs preview HTML, sibling assets and interactions without a manually started service',
  { skip: process.platform !== 'win32', timeout: 90000 }, async t => {
    const f = await setup(t), scope = await f.chat('file-preview-chat'), agent = await f.agent(scope);
    const directory = path.join(f.fixture.root, '网页 preview');
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Project file preview</title><link rel="stylesheet" href="style.css"><h1>Project file preview</h1><p id="asset">waiting</p><img id="picture" src="picture.svg"><button id="increment" onclick="this.textContent=\'clicked\'">Increment</button><script src="asset.js"></script>');
    await fs.writeFile(path.join(directory, 'asset.js'), 'document.querySelector("#asset").textContent="file-script-ready";');
    await fs.writeFile(path.join(directory, 'style.css'), 'h1{color:rgb(17, 34, 51)}');
    await fs.writeFile(path.join(directory, 'picture.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="16"><rect width="24" height="16" fill="red"/></svg>');
    await f.call('task_browsers.configure', { ...scope, enabled: true, service_ids: [], web_enabled: false });
    const args = { url: pathToFileURL(path.join(directory, 'index.html')).href, idempotency_key: 'open-project-file' };
    const opened = await agent.call('browser_open', args);
    assert.equal(opened.status, 'succeeded', JSON.stringify(opened.result));
    const tab = opened.result, browserId = tab.browser_id;
    assert.ok(tab.timing?.total_ms > 0, 'browser_open reports stage timing');
    assert.equal(tab.source, 'local');
    assert.equal(tab.local_preview.authorization, 'project_file');
    assert.equal(new URL(tab.url).hostname, '127.0.0.1');
    assert.equal((await agent.call('browser_open', args)).id, opened.id, 'retry preserves operation and tab');
    assert.equal(f.owner.backend.browsers.live.size, 1);
    const page = f.owner.backend.browsers.live.get(browserId)!.page;
    const snapshot = await until(() => agent.call('browser_snapshot', { browser_id: browserId }), value => /file-script-ready/.test(value.text), 'file sibling script');
    const timingEvents = await agent.call('browser_snapshot', { browser_id: browserId, events_after: 0, event_limit: 50 });
    assert.ok(timingEvents.browser_events.some((event: { kind: string }) => event.kind === 'browser.open_timing'),
      'the open timing is kept in the browser event ring');
    assert.equal(await page.locator('h1').evaluate(element => getComputedStyle(element).color), 'rgb(17, 34, 51)');
    assert.equal(await page.locator('#picture').evaluate(element => (element as HTMLImageElement).naturalWidth), 24);
    const clicked = await agent.call('browser_action', { browser_id: browserId, action: 'click', selector: '#increment', expected_revision: snapshot.page_revision, idempotency_key: 'click-file-preview' });
    assert.equal(clicked.status, 'succeeded');
    assert.equal(await page.locator('#increment').innerText(), 'clicked');
    await fs.writeFile(path.join(directory, 'next.html'), '<h1>Second project file</h1>');
    const current = await agent.call('browser_snapshot', { browser_id: browserId });
    const navigated = await agent.call('browser_navigate', { browser_id: browserId,
      url: pathToFileURL(path.join(directory, 'next.html')).href,
      expected_revision: current.page_revision, idempotency_key: 'navigate-project-file' });
    assert.equal(navigated.status, 'succeeded', JSON.stringify(navigated.result));
    assert.match((await agent.call('browser_snapshot', { browser_id: browserId })).text, /Second project file/);
    const other = await f.agent(await f.chat('other-file-task'));
    await deny(() => other.call('browser_snapshot', { browser_id: browserId }));
    await f.call('task_browsers.close', { ...scope, browser_id: browserId });
    await assert.rejects(fetch(tab.url, { signal: AbortSignal.timeout(2000) }), 'closing the tab closes its managed preview server');
    const owner = await f.call('task_browsers.open', { ...scope, id: 'owner-file-preview', url: args.url });
    assert.equal(owner.active, true);
    assert.equal(owner.local_preview.authorization, 'project_file');
    const stages: Record<string, number> = owner.timing.stages;
    for (const stage of ['file_server', 'tab_record', 'instance_record', 'proxy', 'route_setup', 'nav_probe', 'goto', 'commit', 'snapshot', 'db_running'])
      assert.ok(typeof stages[stage] === 'number' && stages[stage] >= 0, 'Owner open measures ' + stage);
    assert.ok('stream_launch' in stages || 'native_surface' in stages, 'browser creation is measured');
    const accounted = Object.values(stages).reduce((sum, value) => sum + value, 0);
    assert.ok(Math.abs(accounted - owner.timing.total_ms) <= 3, 'stages account for the reported total');
    assert.doesNotMatch(JSON.stringify(owner.timing), /127\.0\.0\.1|index\.html|file:|preview/, 'timing carries no URL or path');
    await f.call('task_browsers.close', { ...scope, browser_id: owner.browser_id });
    f.assertNoModel();
  });

test('file preview respects disabled tasks, missing files and project boundaries before opening a browser',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const f = await setup(t), scope = await f.chat('file-preview-denials'), agent = await f.agent(scope);
    const file = path.join(f.fixture.root, 'preview.html');
    await fs.writeFile(file, '<h1>Allowed project file</h1>');
    const outside = path.join(f.directory, 'outside.html');
    await fs.writeFile(outside, '<h1>Outside project</h1>');
    await deny(() => agent.call('browser_open', { url: pathToFileURL(outside).href, idempotency_key: 'outside-file' }));
    await deny(() => agent.call('browser_open', { url: pathToFileURL(path.join(f.fixture.root, 'missing.html')).href, idempotency_key: 'missing-file' }), 'NOT_FOUND');
    await f.call('task_browsers.configure', { ...scope, enabled: false, service_ids: [], web_enabled: true });
    await deny(() => agent.call('browser_open', { url: pathToFileURL(file).href, idempotency_key: 'disabled-file' }));
    assert.equal(f.owner.backend.browsers.live.size, 0);
    assert.equal(f.owner.backend.db.prepare('SELECT COUNT(*) n FROM browser_instances').get()!.n, 0);
    f.assertNoModel();
  });

test('URL-only local previews match registered services even when public browsing is disabled',
  { skip: process.platform !== 'win32', timeout: 90000 }, async t => {
    const f = await setup(t), scope = await f.chat('service-chat');
    const listenPort = await port(), url = 'http://127.0.0.1:' + listenPort;
    const file = await serverScript(f.fixture.root, 'registered-preview', listenPort);
    await f.call('commands.register', { project_id: f.project, profile: { id: 'preview', executable: process.execPath,
      args: [file], timeout_ms: 60000, max_output_bytes: 65536 } });
    await f.call('services.register', { project_id: f.project, id: 'preview-service', profile_id: 'preview', url, max_duration_ms: 60000 });
    assert.equal((await f.call('services.start', { project_id: f.project, service_id: 'preview-service', idempotency_key: 'start-service' })).status, 'running');
    await reachable(url);
    await f.call('task_browsers.configure', { ...scope, enabled: true, service_ids: ['preview-service'], web_enabled: false });
    const agent = await f.agent(scope, 'full_access', ['preview']);
    const opened = await agent.call('browser_open', { url: url + '/preview', idempotency_key: 'url-only-service' });
    assert.equal(opened.status, 'succeeded');
    const listed = await f.call('task_browsers.list', scope);
    assert.equal(listed.tabs.length, 1);
    assert.equal(listed.tabs[0].source, 'service');
    assert.equal(listed.tabs[0].service_id, 'preview-service');
    const snapshot = await agent.call('browser_snapshot', { browser_id: opened.result.browser_id });
    assert.match(snapshot.text, /Local preview fixture/);
    f.assertNoModel();
  });

test('a live project command authorizes URL-only preview with assets, WebSocket, interaction and screenshot, then closes on exit',
  { skip: process.platform !== 'win32', timeout: 90000 }, async t => {
    const f = await setup(t), scope = await f.chat('command-chat'), agent = await f.agent(scope);
    const listenPort = await port(), url = 'http://localhost:' + listenPort;
    const file = await serverScript(f.fixture.root, 'command-preview', listenPort);
    const command = await agent.call('commands_exec', { executable: process.execPath, args: [file],
      timeout_ms: 60000, idempotency_key: 'start-command' });
    assert.equal(command.status, 'running');
    await reachable('http://127.0.0.1:' + listenPort);
    await f.call('task_browsers.configure', { ...scope, enabled: true, service_ids: [], web_enabled: false });
    const args = { url: url + '/preview', idempotency_key: 'url-only-command' };
    const opened = await agent.call('browser_open', args);
    assert.equal(opened.status, 'succeeded', JSON.stringify(opened.result));
    assert.equal((await agent.call('browser_open', args)).id, opened.id);
    const browserId = opened.result.browser_id;
    const list = await f.call('task_browsers.list', scope);
    assert.equal(list.tabs.length, 1);
    assert.equal(list.tabs[0].source, 'local');
    assert.deepEqual(list.tabs[0].local_preview, { origin: url, authorization: 'project_command', operation_id: command.id });
    const snapshot = await until(() => agent.call('browser_snapshot', { browser_id: browserId }),
      value => /asset-ready/.test(value.text) && /socket-ready/.test(value.text), 'same-origin script and WebSocket');
    const changed = await agent.call('browser_action', { browser_id: browserId, action: 'click', selector: '#increment',
      expected_revision: snapshot.page_revision, idempotency_key: 'click-preview-button' });
    assert.equal(changed.status, 'succeeded');
    assert.equal(await f.owner.backend.browsers.live.get(browserId)!.page.locator('#count').innerText(), '1');
    const screenshot = normalizeToolResult('browser_screenshot', await agent.client.call('browser_screenshot', { browser_id: browserId }));
    assert.equal(screenshot.images.length, 1);
    assert.equal(screenshot.images[0].mimeType, 'image/png');
    const foreignRoot = path.join(f.directory, 'foreign-project'); await fs.mkdir(foreignRoot);
    await f.call('projects.register', { id: 'foreign-project', name: 'Foreign fixture', root: foreignRoot });
    const foreign = await f.agent(await f.chat('foreign-chat', 'foreign-project'));
    await deny(() => foreign.call('browser_open', { url, idempotency_key: 'foreign-command' }), 'LOCAL_PREVIEW_UNAVAILABLE');
    await deny(() => foreign.call('browser_snapshot', { browser_id: browserId }));
    const readOnly = await f.agent(scope, 'read_only');
    await deny(() => readOnly.call('browser_open', { url, idempotency_key: 'read-only-command' }));
    await agent.call('commands_cancel', { operation_id: command.id });
    await until(() => f.call('task_browsers.list', scope), value => value.tabs[0].active === false, 'command exit to close preview');
    assert.equal(f.owner.backend.browsers.live.has(browserId), false);
    f.assertNoModel();
  });

test('Owner local URL grants only its task and exact origin while control endpoints stay blocked',
  { skip: process.platform !== 'win32', timeout: 90000 }, async t => {
    const f = await setup(t), scope = await f.chat('owner-preview-chat'), agent = await f.agent(scope);
    const server = createServer((_request, response) => response.end('<h1>Owner authorized local preview</h1>'));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + (server.address() as net.AddressInfo).port;
    t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
    await deny(() => agent.call('browser_open', { url, idempotency_key: 'unowned-before-owner' }), 'LOCAL_PREVIEW_UNAVAILABLE');
    await f.call('task_browsers.configure', { ...scope, enabled: true, service_ids: [], web_enabled: false });
    const owned = await f.call('task_browsers.open', { ...scope, id: 'owner-local-tab', url });
    assert.equal(owned.active, true);
    assert.equal(owned.source, 'local');
    assert.deepEqual(owned.local_preview, { origin: url, authorization: 'owner' });
    const reused = await agent.call('browser_open', { url: url + '/another-path', idempotency_key: 'same-origin-owner-grant' });
    assert.equal(reused.status, 'succeeded');
    assert.match((await agent.call('browser_snapshot', { browser_id: reused.result.browser_id })).text, /Owner authorized local preview/);
    const other = await f.agent(await f.chat('other-task'));
    await deny(() => other.call('browser_open', { url, idempotency_key: 'other-task-no-owner-grant' }), 'LOCAL_PREVIEW_UNAVAILABLE');
    await deny(() => other.call('browser_snapshot', { browser_id: owned.browser_id }));
    const differentOrigin = 'http://127.0.0.1:' + await port();
    await deny(() => agent.call('browser_open', { url: differentOrigin, idempotency_key: 'different-origin' }), 'LOCAL_PREVIEW_UNAVAILABLE');
    for (const [index, endpoint] of [f.hostEndpoint, f.owner.endpoint].entries()) {
      await deny(() => f.call('task_browsers.open', { ...scope, id: 'control-' + index, url: endpoint }));
      await deny(() => agent.call('browser_open', { url: endpoint.replace('127.0.0.1', 'localhost'), idempotency_key: 'control-alias-' + index }));
    }
    assert.equal(f.owner.backend.browsers.live.size, 2, 'denied destinations never start an extra browser');
    f.assertNoModel();
  });
