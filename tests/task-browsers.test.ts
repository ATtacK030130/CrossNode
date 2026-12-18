import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { CrossnodeError, type ToolName } from '../packages/contracts/src/index.ts';
import { PUBLIC_WEB_SERVICE_ID } from '../packages/contracts/src/browser-target.ts';

type Target = { kind: 'conversation' | 'team_conversation'; id: string };

async function freePort() {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function eventually<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const value = await read();
    if (ready(value)) return value;
    await delay(50);
  }
  assert.fail('Timed out waiting for ' + label);
}

/** Uses the actual authenticated Owner HTTP API and Agent Host transport. No model is launched. */
async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-task-browsers-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const options = { connectionServiceDirectory: path.join(directory, 'unused-connection-service') };
  let server = new WorkbenchServer(host, options);
  let cookie = '';
  const startOwner = async () => {
    // Metadata fixtures intentionally never let the team scheduler launch a CLI.
    server.backend.teamService.scheduler.ports.availableSlots = () => 0;
    server.backend.teamService.scheduler.tick = async () => {};
    const { launch_url } = await server.listen();
    const response = await fetch(launch_url, { redirect: 'manual' });
    assert.equal(response.status, 303);
    cookie = response.headers.get('set-cookie')!.split(';', 1)[0];
    await response.body?.cancel();
  };
  t.after(async () => {
    await server.close();
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(real, path.resolve(directory));
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-task-browsers-'));
    await fs.rm(real, { recursive: true });
  });
  await startOwner();
  const call = async (
    method: string,
    params: Record<string, unknown>,
    requestId = randomUUID(),
  ) => {
    const response = await fetch(server.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: server.endpoint,
        'Content-Type': 'application/json',
        'X-Crossnode-Control': '1',
      },
      body: JSON.stringify({ api_version: '1', request_id: requestId, method, params }),
    });
    const body = (await response.json()) as {
      ok: boolean;
      data?: any;
      error?: { code: string; message: string };
    };
    if (!body.ok)
      throw Object.assign(new Error(body.error?.message ?? 'Owner API failed'), {
        code: body.error?.code,
        status: response.status,
      });
    return body.data;
  };
  const project = fixture.config.workspace.id;
  const noModel = path.join(fixture.root, 'never-launch-agent.mjs');
  await fs.writeFile(noModel, 'throw new Error("This test must not launch an Agent or model");\n');
  await call('agent_profiles.create', {
    id: 'browser-fixture-agent',
    name: 'Browser metadata fixture',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [noModel],
    web_search: 'disabled',
  });
  const createChat = async (id: string): Promise<Target> => {
    await call('conversations.create', {
      id,
      project_id: project,
      agent_profile_id: 'browser-fixture-agent',
      expected_profile_revision: 1,
    });
    return { kind: 'conversation', id };
  };
  const issueAgent = async (
    sessionId: string,
    commandProfiles: string[] = [],
    browserIds: string[] = [],
  ) => {
    const grant = await call('grants.issue', {
      project_id: project,
      session_id: sessionId,
      modes: ['read', 'execute'],
      permission_mode: 'auto',
      command_profiles: commandProfiles,
      browser_ids: browserIds,
      approval_tools: [],
    });
    const bridge = new BridgeClient(
      JSON.parse(await fs.readFile(grant.bridge_config_file, 'utf8')),
    );
    return {
      grant,
      call: async (tool: ToolName, args: Record<string, unknown> = {}) =>
        ((await bridge.call(tool, args)) as { data: any }).data,
    };
  };
  const linkTurn = (target: Target, sessionId: string, grantId: string) => {
    assert.equal(target.kind, 'conversation');
    const now = new Date().toISOString();
    // Only the trusted execution association is seeded; all browser calls use the real Host.
    server.backend.db
      .prepare(
        `INSERT INTO conversation_turns
      (id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
      VALUES(?,?,?,?,?,'succeeded',?,?,?)`,
      )
      .run(
        sessionId,
        target.id,
        sessionId,
        'metadata-fixture',
        'No model request',
        grantId,
        now,
        now,
      );
  };
  const createService = async (id = 'task-preview') => {
    const port = await freePort();
    const filename = id + '.mjs';
    const html = `<!doctype html><meta charset="utf-8"><title>Task browser fixture</title><style>body{margin:20px;font:16px sans-serif}input{display:block;box-sizing:border-box;width:300px;height:40px;margin-bottom:12px}button{height:40px}p{white-space:pre-wrap}</style><input id="input" aria-label="Shared input" oninput="document.querySelector('#echo').textContent=this.value"><button id="increment" onclick="document.querySelector('#count').textContent=String(Number(document.querySelector('#count').textContent)+1)">Increment</button><p id="count">0</p><p id="echo">Empty input</p>`;
    await fs.writeFile(
      path.join(fixture.root, filename),
      `import {createServer} from 'node:http';
const html = ${JSON.stringify(html)};
createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html)}).listen(${port},'127.0.0.1');
`,
    );
    await call('commands.register', {
      project_id: project,
      profile: {
        id,
        executable: process.execPath,
        args: [filename],
        timeout_ms: 120000,
        max_output_bytes: 65536,
      },
    });
    const service = await call('services.register', {
      project_id: project,
      id,
      profile_id: id,
      url: 'http://127.0.0.1:' + port,
      max_duration_ms: 120000,
    });
    const operation = await call('services.start', {
      project_id: project,
      service_id: id,
      idempotency_key: 'start-' + id,
    });
    assert.equal(operation.status, 'running');
    await eventually(
      () => call('services.health', { project_id: project, service_id: id }),
      (value) => value.reachable,
      'managed local preview service',
    );
    return service;
  };
  return {
    fixture,
    host,
    project,
    directory,
    call,
    createChat,
    issueAgent,
    linkTurn,
    createService,
    get server() {
      return server;
    },
    scope: (target: Target) => ({ project_id: project, target }),
    async reopen() {
      await server.close();
      server = new WorkbenchServer(host, options);
      await startOwner();
    },
    assertNoModel() {
      assert.equal(server.backend.sessions.live.size, 0);
      assert.equal(server.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
    },
  };
}

test(
  'Task browser RPC resolves ordinary and team targets from trusted execution records, without starting models',
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    const ordinary = await f.createChat('ordinary-chat');
    const agent = await f.issueAgent('ordinary-turn');
    f.linkTurn(ordinary, agent.grant.session_id, agent.grant.id);
    assert.deepEqual((await agent.call('browser_tabs')).target, ordinary);
    assert.deepEqual((await f.call('task_browsers.list', f.scope(ordinary))).tabs, []);
    const unbound = await f.issueAgent('unbound-turn');
    const unboundTabs = await unbound.call('browser_tabs');
    assert.equal(unboundTabs.target, null);
    assert.deepEqual(unboundTabs.tabs, []);
    assert.deepEqual(unboundTabs.services, []);
    assert.equal(unboundTabs.auto_open, false);
    assert.equal(unboundTabs.public_web.can_open, false);
    const denied = await unbound.call('browser_open', {
      service_id: 'not-granted',
      idempotency_key: 'unbound-open',
    });
    assert.equal(denied.status, 'failed');
    assert.equal(denied.result.error.code, 'SCOPE_DENIED');
    await assert.rejects(
      f.call('task_browsers.list', f.scope({ kind: 'conversation', id: 'missing' })),
      { code: 'NOT_FOUND' },
    );

    // A minimal historical team execution projection exercises the same JOIN as real jobs.
    const now = new Date().toISOString();
    const target: Target = { kind: 'team_conversation', id: 'team-chat' };
    const team = await f.issueAgent('team-job-session');
    const db = f.server.backend.db;
    db.prepare('INSERT INTO squad_runs VALUES(?,?,?,?,?,?,?)').run(
      'browser-run',
      'squad-fixture',
      f.project,
      'task-fixture',
      'browser-team',
      'metadata-fixture',
      '{}',
    );
    const payload = { id: target.id, run_id: 'browser-run', archived_at: null, deleted_at: null };
    db.prepare('INSERT INTO team_conversations VALUES(?,?,?,?,?,?)').run(
      target.id,
      f.project,
      'metadata-fixture',
      JSON.stringify(payload),
      now,
      now,
    );
    db.prepare(
      `INSERT INTO team_jobs(id,team_id,member_id,kind,access,input_json,session_id,grant_id,status,
    cancel_requested,created_by_supervisor_term,owner_reviewed,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,0,1,0,?,?)`,
    ).run(
      'browser-job',
      'browser-team',
      'lead',
      'implementation',
      'execute',
      '{}',
      team.grant.session_id,
      team.grant.id,
      'succeeded',
      now,
      now,
    );
    assert.deepEqual((await team.call('browser_tabs')).target, target);
    assert.deepEqual((await f.call('task_browsers.list', f.scope(target))).tabs, []);
    await assert.rejects(
      f.call('task_browsers.list', f.scope({ kind: 'conversation', id: target.id })),
      { code: 'NOT_FOUND' },
    );
    db.prepare('UPDATE team_conversations SET project_id=? WHERE id=?').run(
      'foreign-project',
      target.id,
    );
    assert.equal((await team.call('browser_tabs')).target, null);
    await assert.rejects(f.call('task_browsers.list', f.scope(target)), { code: 'NOT_FOUND' });
    db.prepare('UPDATE team_conversations SET project_id=?,payload_json=? WHERE id=?').run(
      f.project,
      JSON.stringify({ ...payload, archived_at: now }),
      target.id,
    );
    assert.equal((await team.call('browser_tabs')).target, null);
    await assert.rejects(f.call('task_browsers.list', f.scope(target)), { code: 'SCOPE_DENIED' });
    f.assertNoModel();
  },
);

test(
  'Real task browser uses one page across Owner input and Agent tools, fences revisions and keeps task scope',
  { skip: process.platform !== 'win32', timeout: 90000 },
  async (t) => {
    const f = await setup(t);
    const target = await f.createChat('shared-chat');
    const otherTarget = await f.createChat('other-chat');
    const service = await f.createService();
    const agent = await f.issueAgent('shared-turn', [service.profile_id]);
    f.linkTurn(target, agent.grant.session_id, agent.grant.id);
    const scope = f.scope(target);
    const openArgs = { service_id: service.id, idempotency_key: 'agent-open-once' };
    const before = await agent.call('browser_tabs');
    assert.equal(before.services.filter((item: any) => item.kind !== 'public_web').length, 1);
    assert.ok(before.services.some((item: any) => item.id === PUBLIC_WEB_SERVICE_ID));
    assert.equal(before.auto_open, true);

    const opened = await agent.call('browser_open', openArgs);
    assert.equal(opened.status, 'succeeded');
    const tab = opened.result;
    assert.equal(tab.active, true);
    assert.deepEqual(tab.target, target);
    const browserId = tab.browser_id;
    const page = f.server.backend.browsers.live.get(browserId)!.page;
    const again = await agent.call('browser_open', openArgs);
    assert.equal(again.id, opened.id, 'Agent retry uses the same durable operation');
    assert.equal(again.result.browser_id, browserId);
    assert.equal(f.server.backend.browsers.live.size, 1, 'retry cannot start another browser');
    assert.equal((await agent.call('workspace_info')).browser_resources[0].browser_id, browserId);
    const listed = await f.call('task_browsers.list', scope);
    assert.equal(listed.tabs.length, 1);
    assert.equal(listed.tabs[0].browser_id, browserId);

    const noScope = await f.issueAgent('same-chat-no-service');
    f.linkTurn(target, noScope.grant.session_id, noScope.grant.id);
    assert.deepEqual(
      (await noScope.call('browser_tabs')).services.map((item: any) => item.id),
      [PUBLIC_WEB_SERVICE_ID],
    );
    await assert.rejects(noScope.call('browser_snapshot', { browser_id: browserId }), {
      code: 'SCOPE_DENIED',
    });
    const deniedOpen = await noScope.call('browser_open', {
      service_id: service.id,
      idempotency_key: 'no-service-open',
    });
    assert.equal(deniedOpen.result.error.code, 'SCOPE_DENIED');
    const other = await f.issueAgent('other-turn', [service.profile_id], [browserId]);
    f.linkTurn(otherTarget, other.grant.session_id, other.grant.id);
    await assert.rejects(other.call('browser_snapshot', { browser_id: browserId }), {
      code: 'SCOPE_DENIED',
    });
    await assert.rejects(
      f.call('task_browsers.state', { ...f.scope(otherTarget), browser_id: browserId }),
      { code: 'SCOPE_DENIED' },
    );

    const first = await agent.call('browser_snapshot', { browser_id: browserId });
    const missingRevision = await agent.call('browser_action', {
      browser_id: browserId,
      action: 'click',
      selector: '#increment',
      idempotency_key: 'missing-revision',
    });
    assert.equal(missingRevision.status, 'failed');
    assert.equal(missingRevision.result.error.code, 'BROWSER_SNAPSHOT_REQUIRED');
    const changed = await agent.call('browser_action', {
      browser_id: browserId,
      action: 'click',
      selector: '#increment',
      expected_revision: first.page_revision,
      idempotency_key: 'current-revision',
    });
    assert.equal(changed.status, 'succeeded');
    assert.equal(await page.locator('#count').innerText(), '1');
    const stale = await agent.call('browser_action', {
      browser_id: browserId,
      action: 'click',
      selector: '#increment',
      expected_revision: first.page_revision,
      idempotency_key: 'stale-revision',
    });
    assert.equal(stale.status, 'failed');
    assert.equal(stale.result.error.code, 'BROWSER_PAGE_CHANGED');
    assert.equal(await page.locator('#count').innerText(), '1', 'stale action must not click');

    let state = await f.call('task_browsers.control', {
      ...scope,
      browser_id: browserId,
      owner_id: 'human-viewer',
      action: 'take',
    });
    assert.equal(state.mode, 'owner');
    const held = await agent.call('browser_action', {
      browser_id: browserId,
      action: 'click',
      selector: '#increment',
      expected_revision: state.page_revision,
      idempotency_key: 'owner-fence',
    });
    assert.equal(held.status, 'failed');
    assert.equal(held.result.error.code, 'BROWSER_OWNER_CONTROLLED');
    let sequence = 0;
    const input = async (value: Record<string, unknown>) => {
      state = await f.call('task_browsers.input', {
        ...scope,
        browser_id: browserId,
        owner_id: 'human-viewer',
        control_epoch: state.control_epoch,
        viewport_epoch: state.viewport_epoch,
        sequence: ++sequence,
        input: value,
      });
      return state;
    };
    await input({ type: 'down', x: 40, y: 40, button: 'left' });
    await input({ type: 'up', x: 40, y: 40, button: 'left' });
    const textInput = {
      ...scope,
      browser_id: browserId,
      owner_id: 'human-viewer',
      control_epoch: state.control_epoch,
      viewport_epoch: state.viewport_epoch,
      sequence: ++sequence,
      input: { type: 'text', text: '用户接管：same page' },
    };
    state = await f.call('task_browsers.input', textInput);
    await f.call('task_browsers.input', textInput);
    assert.equal(
      await page.locator('#input').inputValue(),
      '用户接管：same page',
      'same input sequence cannot type twice',
    );
    assert.strictEqual(
      f.server.backend.browsers.live.get(browserId)!.page,
      page,
      'Owner input must use the Agent page instance',
    );
    assert.match(
      (await agent.call('browser_snapshot', { browser_id: browserId })).text,
      /用户接管：same page/,
    );
    await assert.rejects(
      f.call('task_browsers.input', {
        ...textInput,
        input: { type: 'text', text: 'different payload' },
      }),
      { code: 'VERSION_CONFLICT' },
    );

    const oldViewport = state.viewport_epoch;
    await input({ type: 'resize', width: 900, height: 600 });
    await assert.rejects(
      f.call('task_browsers.input', {
        ...scope,
        browser_id: browserId,
        owner_id: 'human-viewer',
        control_epoch: state.control_epoch,
        viewport_epoch: oldViewport,
        sequence: ++sequence,
        input: { type: 'down', x: 40, y: 40, button: 'left' },
      }),
      { code: 'BROWSER_VIEWPORT_CHANGED' },
    );
    await input({ type: 'key_down', key: 'Shift' });
    const disconnected = await f.call('task_browsers.control', {
      ...scope,
      browser_id: browserId,
      owner_id: 'human-viewer',
      action: 'disconnect',
    });
    assert.equal(
      disconnected.mode,
      'owner',
      'disconnect must not silently hand control back to an Agent',
    );
    assert.equal(disconnected.owner_id, null);
    state = await f.call('task_browsers.control', {
      ...scope,
      browser_id: browserId,
      owner_id: 'human-viewer',
      action: 'take',
    });
    sequence = 0;
    const returned = await f.call('task_browsers.control', {
      ...scope,
      browser_id: browserId,
      owner_id: 'human-viewer',
      action: 'return',
      control_epoch: state.control_epoch,
    });
    assert.equal(returned.mode, 'agent');
    const current = await agent.call('browser_snapshot', { browser_id: browserId });
    const resumed = await agent.call('browser_action', {
      browser_id: browserId,
      action: 'fill',
      selector: '#input',
      value: 'Agent resumed',
      expected_revision: current.page_revision,
      idempotency_key: 'after-takeover',
    });
    assert.equal(resumed.status, 'succeeded');
    assert.equal(await page.locator('#input').inputValue(), 'Agent resumed');

    await f.call('task_browsers.configure', {
      ...scope,
      enabled: false,
      service_ids: [service.id],
    });
    assert.equal((await agent.call('browser_tabs')).auto_open, false);
    const disabled = await agent.call('browser_open', {
      service_id: service.id,
      idempotency_key: 'disabled-open',
    });
    assert.equal(disabled.result.error.code, 'SCOPE_DENIED');
    await f.call('task_browsers.configure', { ...scope, enabled: true, service_ids: [service.id] });
    const outOfOrigin = await agent.call('browser_open', {
      service_id: service.id,
      url: 'https://example.invalid',
      idempotency_key: 'outside-origin',
    });
    assert.equal(outOfOrigin.result.error.code, 'SCOPE_DENIED');
    assert.equal(f.server.backend.browsers.live.size, 1);
    f.assertNoModel();

    await f.call('task_browsers.close', { ...scope, browser_id: browserId });
    assert.equal(page.isClosed(), true);
    const closed = (await f.call('task_browsers.list', scope)).tabs[0];
    assert.equal(closed.active, false);
    assert.equal(closed.status, 'closed');
    await f.reopen();
    const historical = (await f.call('task_browsers.list', scope)).tabs[0];
    assert.equal(historical.browser_id, browserId);
    assert.equal(historical.active, false);
    assert.equal(historical.status, 'closed');
    assert.equal(
      f.server.backend.browsers.live.size,
      0,
      'restart must not silently reopen history',
    );
    f.assertNoModel();
  },
);

test(
  'Owner task-browser open rejects an existing legacy browser identity without attaching it to the task',
  { skip: process.platform !== 'win32', timeout: 40000 },
  async (t) => {
    const f = await setup(t);
    const target = await f.createChat('identity-chat');
    const service = await f.createService('identity-preview');
    await f.call('browsers.create', {
      project_id: f.project,
      id: 'legacy-browser',
      service_id: service.id,
      width: 800,
      height: 600,
    });
    await assert.rejects(
      f.call('task_browsers.open', {
        ...f.scope(target),
        id: 'legacy-browser',
        service_id: service.id,
      }),
      { code: 'VERSION_CONFLICT' },
    );
    const after = await f.call('task_browsers.list', f.scope(target));
    assert.deepEqual(
      after.tabs,
      [],
      'a rejected creation cannot grant the existing browser to a new task',
    );
    assert.equal(
      f.server.backend.browsers.live.has('legacy-browser'),
      true,
      'the unrelated browser remains running',
    );
    f.assertNoModel();
  },
);

test(
  'A browser preflight failure becomes terminal history and does not consume the task tab quota',
  { skip: process.platform !== 'win32', timeout: 40000 },
  async (t) => {
    const f = await setup(t);
    const target = await f.createChat('capacity-chat');
    const service = await f.createService('capacity-preview');
    const mock = t.mock.method(f.server.backend.browsers, 'create', () => {
      throw new CrossnodeError('BUSY', 'Synthetic global browser capacity rejection');
    });
    await assert.rejects(
      f.call('task_browsers.open', {
        ...f.scope(target),
        id: 'preflight-failure',
        service_id: service.id,
      }),
      { code: 'BUSY' },
    );
    mock.mock.restore();
    const failed = (await f.call('task_browsers.list', f.scope(target))).tabs;
    assert.equal(failed.length, 1);
    assert.equal(failed[0].active, false);
    assert.equal(
      failed[0].status,
      'failed',
      'preflight rejection must not remain creating forever',
    );
    assert.equal(
      f.server.backend.db
        .prepare('SELECT COUNT(*) n FROM browser_instances WHERE id=?')
        .get('preflight-failure')!.n,
      0,
      'failure occurred before a browser instance existed',
    );
    const retry = await f.call('task_browsers.open', {
      ...f.scope(target),
      id: 'new-explicit-open',
      service_id: service.id,
    });
    assert.equal(retry.active, true);
    assert.equal(f.server.backend.browsers.live.size, 1);
    f.assertNoModel();
  },
);

test(
  'Task browser listing keeps active tabs ahead of more than one hundred newer historical tabs',
  { skip: process.platform !== 'win32', timeout: 40000 },
  async (t) => {
    const f = await setup(t);
    const target = await f.createChat('history-chat');
    const service = await f.createService('history-preview');
    const scope = f.scope(target);
    const active = await f.call('task_browsers.open', {
      ...scope,
      id: 'old-active-tab',
      service_id: service.id,
    });
    assert.equal(active.active, true);
    const db = f.server.backend.db;
    const instances = db.prepare(`INSERT INTO browser_instances
    (id,project_id,origin,status,created_at,last_url,updated_at,closed_at) VALUES(?,?,?,'closed',?,?,?,?)`);
    const bindings = db.prepare('INSERT INTO task_browser_tabs(browser_id,project_id,kind,target_id,service_id,request_hash,created_at) VALUES(?,?,?,?,?,?,?)');
    // Seed historical metadata only; never start 110 browser processes to test pagination.
    for (let index = 0; index < 110; index++) {
      const id = 'historical-tab-' + String(index).padStart(3, '0');
      const at = new Date(Date.parse('2035-01-01T00:00:00.000Z') + index * 1000).toISOString();
      instances.run(id, f.project, new URL(service.url).origin, at, service.url, at, at);
      bindings.run(
        id,
        f.project,
        target.kind,
        target.id,
        service.id,
        'historical-fixture-' + index,
        at,
      );
    }
    const listed = (await f.call('task_browsers.list', scope)).tabs;
    assert.equal(listed.length, 100);
    assert.equal(
      listed[0].browser_id,
      active.browser_id,
      'active tabs cannot disappear behind the history limit',
    );
    assert.equal(listed.filter((tab: any) => tab.active).length, 1);
    const another = await f.call('task_browsers.open', {
      ...scope,
      id: 'second-active-tab',
      service_id: service.id,
    });
    assert.equal(another.active, true, 'closed history does not consume active task slots');
    const latest = (await f.call('task_browsers.list', scope)).tabs;
    assert.equal(latest.filter((tab: any) => tab.active).length, 2);
    f.assertNoModel();
  },
);

test(
  'L2/L3/L4/L6/L8: Project file preview reuse, initial_snapshot=false, single-RPC open_file, and standby prewarm lifecycle',
  { skip: process.platform !== 'win32', timeout: 90000 },
  async (t) => {
    const f = await setup(t);
    const chatA = await f.createChat('preview-chat-a');
    const chatB = await f.createChat('preview-chat-b');
    const scopeA = f.scope(chatA);
    const scopeB = f.scope(chatB);
    await fs.mkdir(path.join(f.fixture.root, 'demo'), { recursive: true });
    const htmlOne = path.join(f.fixture.root, 'demo', 'one.html');
    const htmlTwo = path.join(f.fixture.root, 'demo', 'two.html');
    const tsFile = path.join(f.fixture.root, 'demo', 'code.ts');
    await fs.writeFile(
      htmlOne,
      '<!doctype html><title>Page One</title><button id="inc" onclick="this.textContent=Number(this.textContent)+1">0</button>',
    );
    await fs.writeFile(htmlTwo, '<!doctype html><title>Page Two</title><h1>Two</h1>');
    await fs.writeFile(tsFile, 'export const x = 1;\n');

    // L2: Prewarm creates a standby excluded from task_browsers.list and user 4-tab quota.
    const pre = await f.call('task_browsers.prewarm', { ...scopeA, width: 900, height: 700, device_scale_factor: 1.5 });
    assert.equal(pre.status, 'ready');
    assert.ok(pre.origin);
    assert.equal((await f.call('task_browsers.list', scopeA)).tabs.length, 0, 'standby must not appear in list');
    assert.equal(f.server.backend.browsers.live.size, 0, 'standby must not appear in live browsers');
    // Unclaimed standby's preview port rejects HTTP requests while no active project_file tab exists.
    assert.equal((await fetch(pre.origin + '/demo/one.html')).status, 403);

    // L2 + L4 + P1.3: open_file with initial_snapshot=false hits prewarm, skips snapshot, and renders interactive page.
    const first = await f.call('task_browsers.open_file', {
      ...scopeA,
      id: 'file-one',
      path: 'demo/one.html',
      width: 900,
      height: 700,
      device_scale_factor: 1.5,
      initial_snapshot: false,
    });
    assert.equal(first.status, 'opened');
    assert.equal(first.timing.prewarm, 'hit');
    assert.equal('snapshot' in first.timing.stages, false, 'Owner initial_snapshot=false must omit snapshot stage');
    assert.equal(first.tab.local_preview.origin, pre.origin);
    const pageOne = f.server.backend.browsers.live.get('file-one')!.page;
    await pageOne.locator('#inc').click();
    assert.equal(await pageOne.locator('#inc').innerText(), '1');

    // Repeat open_file with absolute path reuses active tab without opening a second browser.
    const reused = await f.call('task_browsers.open_file', {
      ...scopeA,
      id: 'file-one-again',
      path: htmlOne,
      initial_snapshot: false,
    });
    assert.equal(reused.status, 'reused');
    assert.equal(reused.tab.browser_id, 'file-one');
    assert.equal(await pageOne.locator('#inc').innerText(), '1');

    // Non-web file returns status='non_web'.
    const nonWeb = await f.call('task_browsers.open_file', { ...scopeA, id: 'code-open', path: 'demo/code.ts' });
    assert.equal(nonWeb.status, 'non_web');
    assert.equal(nonWeb.preview.kind, 'text');

    // L6: Second HTML file in same task shares the exact same preview origin/port.
    const second = await f.call('task_browsers.open_file', {
      ...scopeA,
      id: 'file-two',
      path: 'demo/two.html',
      initial_snapshot: false,
    });
    assert.equal(second.status, 'opened');
    assert.equal(second.tab.local_preview.origin, first.tab.local_preview.origin);

    // Discard any replenished standby so we test exact last-tab port release.
    await f.server.backend.browsers.discardStandby();
    await f.call('task_browsers.close', { ...scopeA, browser_id: 'file-one' });
    assert.equal((await fetch(second.tab.url)).status, 200, 'closing first tab keeps shared task preview port open');
    await f.call('task_browsers.close', { ...scopeA, browser_id: 'file-two' });
    await f.server.backend.browsers.discardStandby();
    await assert.rejects(fetch(second.tab.url), 'closing last tab in task releases the preview port');

    // L4 (Agent path): Agent browser_open keeps initial snapshot (snapshot stage present).
    const agent = await f.issueAgent('agent-html-turn');
    f.linkTurn(chatA, agent.grant.session_id, agent.grant.id);
    const agentReceipt = await agent.call('browser_open', {
      url: pathToFileURL(htmlOne).href,
      idempotency_key: 'agent-html-open-1',
    });
    const agentOpened = agentReceipt.result ?? agentReceipt;
    assert.equal(agentOpened.active, true);
    assert.equal('snapshot' in agentOpened.timing.stages, true, 'Agent browser_open must keep initial snapshot');
    await f.call('task_browsers.close', { ...scopeA, browser_id: agentOpened.browser_id });

    // L3 (cross-task stale): Prewarm for chatA, then open in chatB -> standby discarded as stale, different origin.
    const preA = await f.call('task_browsers.prewarm', { ...scopeA, width: 800, height: 600 });
    assert.equal(preA.status, 'ready');
    const openedB = await f.call('task_browsers.open_file', {
      ...scopeB,
      id: 'chat-b-file',
      path: 'demo/one.html',
      initial_snapshot: false,
    });
    assert.equal(openedB.status, 'opened');
    assert.equal(openedB.timing.prewarm, 'stale', 'standby from chatA must be discarded as stale for chatB');
    assert.notEqual(openedB.tab.local_preview.origin, preA.origin);
    await assert.rejects(fetch(preA.origin + '/demo/one.html'), 'discarded chatA standby port must close');
    await f.call('task_browsers.close', { ...scopeB, browser_id: 'chat-b-file' });

    // L3 (disabled switch): Disabling task browser discards standby immediately.
    const preDisable = await f.call('task_browsers.prewarm', { ...scopeA, width: 800, height: 600 });
    assert.equal(preDisable.status, 'ready');
    await f.call('task_browsers.configure', { ...scopeA, enabled: false, service_ids: [] });
    await eventually(
      async () => f.server.backend.browsers.prewarmStatus().state,
      (state) => state === 'empty',
      'standby discard after disabling task browser',
    );
    await assert.rejects(
      f.call('task_browsers.open_file', { ...scopeA, id: 'disabled-open', path: 'demo/one.html', initial_snapshot: false }),
      { code: 'SCOPE_DENIED' },
    );
    await f.call('task_browsers.configure', { ...scopeA, enabled: true, service_ids: [] });

    // L8 (idle TTL + CROSSNODE_BROWSER_PREWARM=0): Short idle TTL reclaims standby and its preview port.
    f.server.backend.browsers.prewarmIdleMs = 120;
    const preIdle = await f.call('task_browsers.prewarm', { ...scopeA, width: 800, height: 600 });
    assert.equal(preIdle.status, 'ready');
    await eventually(
      async () => {
        if (f.server.backend.browsers.prewarmStatus().state !== 'empty') return false;
        return fetch(preIdle.origin + '/demo/one.html').then(() => false, () => true);
      },
      Boolean,
      'standby idle TTL reclamation and preview port release',
    );

    const previousEnv = process.env.CROSSNODE_BROWSER_PREWARM;
    process.env.CROSSNODE_BROWSER_PREWARM = '0';
    try {
      const disabled = await f.call('task_browsers.prewarm', { ...scopeA, width: 800, height: 600 });
      assert.equal(disabled.status, 'disabled');
      assert.equal(f.server.backend.browsers.prewarmStatus().state, 'empty');
    } finally {
      if (previousEnv === undefined) delete process.env.CROSSNODE_BROWSER_PREWARM;
      else process.env.CROSSNODE_BROWSER_PREWARM = previousEnv;
    }
    f.assertNoModel();
  },
);
