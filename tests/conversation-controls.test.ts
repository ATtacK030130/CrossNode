import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-controls-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const log = path.join(directory, 'requests.jsonl'),
    fake = path.join(directory, 'fake.mjs');
  await fs.writeFile(
    fake,
    `import fs from 'node:fs';import{createInterface}from'node:readline';
const send=v=>console.log(JSON.stringify(v));let n=0;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(m)+'\\n');
 if(m.type==='control_request'){send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:m.request.subtype==='initialize'?{commands:[{name:'compact',builtin:true}]}:{mode:m.request.mode}}});return;}
 if(m.type!=='user')return;const seq=++n;
 send({type:'system',subtype:'init',session_id:'synthetic-control'});send({...m,session_id:'synthetic-control'});
 const text=m.message.content[0].text;
 if(text==='/compact')send({type:'system',subtype:'compact_boundary',uuid:'compact-'+seq,session_id:'synthetic-control',compact_metadata:{trigger:'manual',pre_tokens:1000,post_tokens:300}});
 else send({type:'assistant',message:{content:[{type:'text',text:'Synthetic reply'}]}});
 send({type:'result',subtype:'success',is_error:false,session_id:'synthetic-control',uuid:'result-'+seq});
});`,
  );
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    allowQuotaReads: false,
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  // These tests exercise the real native control protocol with a tiny synthetic
  // CLI, not machine-pressure admission. Keep that independent input stable;
  // scheduler policy/pressure itself has dedicated regression coverage.
  const scheduler = backend.sessions.scheduler, sample = scheduler.sample.bind(scheduler);
  t.mock.method(scheduler, 'sample', (nodeId: string, value: Parameters<typeof scheduler.sample>[1]) => sample(nodeId, {
    ...value, cpu_percent: 0, available_bytes: 8 * 1024 * 1024 * 1024,
  }));
  scheduler.sample('local', { received_at: new Date().toISOString(), cpu_percent: 0, available_bytes: 8 * 1024 * 1024 * 1024 });
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-controls-'));
    await fs.rm(resolved, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any)
      .data;
  await call('agent_profiles.create', {
    id: 'control-agent',
    name: 'Synthetic',
    node_id: 'local',
    provider: 'claude',
    executable: process.execPath,
    executable_args: [fake],
    model: 'fixture',
    web_search: 'disabled',
  });
  const create = async (id: string) =>
    call('conversations.create', {
      id,
      project_id: fixture.config.workspace.id,
      agent_profile_id: 'control-agent',
      expected_profile_revision: 1,
    });
  const get = (id: string) => call('conversations.get', { conversation_id: id });
  const send = async (id: string, turn: string, settings?: unknown) =>
    call('conversations.send', {
      conversation_id: id,
      id: turn,
      expected_revision: (await get(id)).revision,
      text: 'Synthetic test',
      idempotency_key: turn,
      ...(settings ? { settings } : {}),
    });
  const finished = async (id: string) => {
    for (let i = 0; i < 400; i++) {
      const view = backend.sessions.get(id);
      if (
        !backend.sessions.live.has(id) &&
        !['preparing', 'accepted', 'running', 'cancelling'].includes(view.status)
      ) {
        if (view.status !== 'succeeded') t.diagnostic('Synthetic control terminal state: ' + JSON.stringify({ id, status: view.status, result: view.result }));
        return view;
      }
      await delay(25);
    }
    const view = backend.sessions.get(id);
    throw new Error('Synthetic control did not complete: ' + JSON.stringify({ id, status: view.status,
      live: backend.sessions.live.has(id), result: view.result }));
  };
  return {
    backend,
    host,
    call,
    create,
    get,
    send,
    finished,
    log: async () =>
      (await fs.readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s)),
  };
}

test(
  'compact ignores historical unknown, partial, and approval operations while still waiting for active operations',
  { timeout: 40000, skip: process.platform !== 'win32' },
  async (t) => {
    const f = await setup(t);
    const chat = await f.create('chat-scoped-browser');
    await f.send(chat.id, 'before-scoped-compact');
    assert.equal((await f.finished('before-scoped-compact')).status, 'succeeded');
    const grant = f.host.config.grants.find((g) => g.session_id === 'before-scoped-compact')!;
    assert.ok(grant);
    const store = f.host.store;
    const publicArgs = { url: 'https://example.org/failed', idempotency_key: 'old-browser' };
    const old = store.create(grant.id, 'browser_open', publicArgs.idempotency_key, publicArgs).operation;
    store.finish(old.id, 'unknown', { error: { code: 'BROWSER_EFFECT_UNKNOWN',
      message: 'The browser may have loaded the page before startup failed. Inspect the page before retrying.' }, files: [] });

    const historicalCases = [
      { name: 'unknown-command', tool: 'commands_exec', status: 'unknown', args: {}, error: 'TRANSPORT_UNKNOWN', message: 'Unknown command effect.' },
      { name: 'unknown-local', tool: 'browser_open', status: 'unknown', args: { url: 'http://127.0.0.1:3000/' }, error: 'BROWSER_EFFECT_UNKNOWN', message: 'Unknown effect.' },
      { name: 'cleanup', tool: 'browser_open', status: 'unknown', args: { url: 'https://example.com/' }, error: 'BROWSER_EFFECT_UNKNOWN', message: 'Unknown effect. Browser cleanup could not be confirmed.' },
      { name: 'partial', tool: 'browser_open', status: 'partial', args: { url: 'https://example.com/' }, error: 'BROWSER_EFFECT_UNKNOWN', message: 'Unknown effect.' },
      { name: 'approval', tool: 'browser_open', status: 'awaiting_approval', args: { url: 'https://example.com/' }, error: 'BROWSER_EFFECT_UNKNOWN', message: 'Awaiting approval.' },
    ];
    for (const item of historicalCases) {
      const op = store.create(grant.id, item.tool, item.name, { ...item.args, idempotency_key: item.name }).operation;
      store.finish(op.id, item.status, { error: { code: item.error, message: item.message }, files: [] });
    }
    assert.equal(store.hasBlockingOperationsForCompact(grant.id), false);

    const compact = async (id: string) => f.call('conversations.compact', {
      conversation_id: chat.id, id, expected_revision: (await f.get(chat.id)).revision, idempotency_key: id,
    });
    const activeCases = [
      { name: 'accepted', tool: 'browser_open', status: 'accepted', args: { url: 'https://example.com/' } },
      { name: 'running', tool: 'browser_open', status: 'running', args: { url: 'https://example.com/' } },
    ] as const;
    for (const item of activeCases) {
      const op = store.create(grant.id, item.tool, item.name, { ...item.args, idempotency_key: item.name }).operation;
      if (item.status === 'running') {
        store.finish(op.id, 'running', { error: { code: 'BROWSER_EFFECT_UNKNOWN', message: 'Running.' }, files: [] });
      }
      assert.equal(store.hasBlockingOperationsForCompact(grant.id), true, item.name);
      await assert.rejects(compact('blocked-' + item.name), { code: 'CONVERSATION_BUSY' }, item.name);
      store.finish(op.id, 'succeeded', { files: [] });
    }
    assert.equal(store.hasBlockingOperationsForCompact(grant.id), false);
    const result = await compact('scoped-compact');
    assert.equal(result.turn.kind, 'compact');
    assert.equal((await f.finished('scoped-compact')).status, 'succeeded');
    assert.equal(store.localGet(old.id).status, 'unknown');
    assert.equal(store.reconciliation(old.id), null);
    const rows = await f.log();
    assert.equal(rows.filter(row => row.type === 'user' && row.message.content[0].text === '/compact').length, 1);
    const trashed = await f.call('conversations.delete', { conversation_id: chat.id,
      expected_revision: (await f.get(chat.id)).revision });
    assert.deepEqual(
      await f.call('conversations.purge', { conversation_id: chat.id, expected_revision: trashed.revision }),
      { id: chat.id, purged: true },
    );
  },
);

test(
  'conversation compact is durable, native, idempotent and preserves the native context',
  { timeout: 25000, skip: process.platform !== 'win32' },
  async (t) => {
    const f = await setup(t);
    await f.create('chat-control');
    await assert.rejects(
      f.call('conversations.compact', {
        conversation_id: 'chat-control',
        id: 'empty-compact',
        expected_revision: 1,
        idempotency_key: 'empty-compact',
      }),
      { code: 'CONVERSATION_CONTEXT_UNAVAILABLE' },
    );
    await f.send('chat-control', 'before-compact');
    assert.equal((await f.finished('before-compact')).status, 'succeeded');
    const args = {
      conversation_id: 'chat-control',
      id: 'compact-1',
      expected_revision: (await f.get('chat-control')).revision,
      idempotency_key: 'compact-1',
    };
    const compact = await f.call('conversations.compact', args);
    assert.equal(compact.turn.kind, 'compact');
    assert.equal((await f.finished('compact-1')).status, 'succeeded');
    assert.equal((await f.call('conversations.compact', args)).turn.id, 'compact-1');
    await f.send('chat-control', 'after-compact');
    assert.equal((await f.finished('after-compact')).status, 'succeeded');
    const rows = await f.log();
    assert.equal(
      rows.filter((row) => row.type === 'user' && row.message.content[0].text === '/compact')
        .length,
      1,
    );
    assert.equal(f.backend.sessions.get('after-compact').native_session_id, 'synthetic-control');
    const grant = f.host.config.grants.find((g) => g.session_id === 'compact-1')!;
    assert.equal(grant.permission_mode, 'read_only');
    assert.deepEqual(grant.modes, ['read']);
    const editing = await f.call('conversations.edit_preview', {
      conversation_id: 'chat-control',
      turn_id: 'compact-1',
    });
    assert.equal(editing.allowed, false);
    assert.equal(editing.reason, 'UNSUPPORTED');
  },
);

test(
  'conversation compact keeps native full-access mode without granting project tools',
  { timeout: 25000, skip: process.platform !== 'win32' },
  async (t) => {
    const f = await setup(t),
      chat = await f.create('chat-compact-full-access');
    const settings = {
      ...chat.settings,
      native_controls: { provider: 'claude', permission_mode: 'bypassPermissions' },
      authorization: {
        ...chat.settings.authorization,
        permission_mode: 'full_access',
        full_access_confirmed: true,
      },
    };
    await f.call('conversations.update', {
      conversation_id: chat.id,
      expected_revision: chat.revision,
      settings,
    });
    await f.send(chat.id, 'before-compact');
    assert.equal((await f.finished('before-compact')).status, 'succeeded');
    const compact = await f.call('conversations.compact', {
      conversation_id: chat.id,
      id: 'compact-full-access',
      expected_revision: (await f.get(chat.id)).revision,
      idempotency_key: 'compact-full-access',
    });
    assert.equal((await f.finished('compact-full-access')).status, 'succeeded');
    const grant = f.host.config.grants.find((g) => g.session_id === 'compact-full-access')!;
    assert.equal(grant.permission_mode, 'read_only');
    assert.deepEqual(grant.modes, ['read']);
    assert.equal(compact.turn.kind, 'compact');
  },
);

test(
  'conversation compact can retry after a recorded pre-launch failure',
  { timeout: 25000, skip: process.platform !== 'win32' },
  async (t) => {
    const f = await setup(t),
      chat = await f.create('chat-compact-retry');
    await f.send(chat.id, 'before-compact');
    assert.equal((await f.finished('before-compact')).status, 'succeeded');
    const first = await f.call('conversations.compact', {
      conversation_id: chat.id,
      id: 'compact-first',
      expected_revision: (await f.get(chat.id)).revision,
      idempotency_key: 'compact-first',
    });
    assert.equal((await f.finished('compact-first')).status, 'succeeded');
    const failed = JSON.stringify({
      error: { code: 'SCOPE_DENIED', message: 'simulated pre-launch failure' },
      model_started: false,
    });
    f.backend.db
      .prepare(
        "UPDATE agent_sessions SET status='failed',native_session_id=NULL,result_json=? WHERE id=?",
      )
      .run(failed, first.turn.id);
    f.backend.db
      .prepare("UPDATE conversation_turns SET status='failed',error_json=? WHERE id=?")
      .run(
        JSON.stringify({ code: 'SCOPE_DENIED', message: 'simulated pre-launch failure' }),
        first.turn.id,
      );
    const retry = await f.call('conversations.compact', {
      conversation_id: chat.id,
      id: 'compact-retry',
      expected_revision: (await f.get(chat.id)).revision,
      idempotency_key: 'compact-retry',
    });
    assert.equal((await f.finished('compact-retry')).status, 'succeeded');
    assert.equal(retry.turn.kind, 'compact');
    assert.equal(f.backend.sessions.get('compact-retry').native_session_id, 'synthetic-control');
  },
);

test(
  'plan mode changes only turn authority and restores the saved execution permissions afterwards',
  { timeout: 25000, skip: process.platform !== 'win32' },
  async (t) => {
    const f = await setup(t),
      chat = await f.create('chat-plan');
    const settings = {
      ...chat.settings,
      work_mode: 'plan',
      native_controls: { provider: 'claude', permission_mode: 'bypassPermissions' },
      authorization: {
        ...chat.settings.authorization,
        permission_mode: 'full_access',
        full_access_confirmed: true,
      },
    };
    await f.send(chat.id, 'plan-turn', settings);
    assert.equal((await f.finished('plan-turn')).status, 'succeeded');
    const planGrant = f.host.config.grants.find((g) => g.session_id === 'plan-turn')!;
    assert.deepEqual(planGrant.modes, ['read']);
    assert.equal(planGrant.permission_mode, 'read_only');
    const saved = await f.get(chat.id);
    assert.equal(saved.settings.authorization.permission_mode, 'full_access');
    await f.send(chat.id, 'execute-turn', { ...saved.settings, work_mode: 'default' });
    assert.equal((await f.finished('execute-turn')).status, 'succeeded');
    assert.equal(
      f.host.config.grants.find((g) => g.session_id === 'execute-turn')!.permission_mode,
      'full_access',
    );
    assert.deepEqual(
      (await f.log())
        .filter((row) => row.request?.subtype === 'set_permission_mode')
        .map((row) => row.request.mode),
      ['plan', 'bypassPermissions'],
    );
  },
);
