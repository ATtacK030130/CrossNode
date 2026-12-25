import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { MobileGateway } from '../packages/workbench/mobile-gateway.ts';
import { MobileAccess, idleSeconds } from '../packages/coordinator/src/mobile-access.ts';
import { mobileQr } from '../packages/workbench/src/lib-mobile-qr.ts';
import type { RpcData } from '../packages/client/src/types.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';

async function temp(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'crossnode-mobile-gateway-'));
  return {
    dir,
    cleanup: async () => {
      assert.equal(await realpath(dir), path.resolve(dir));
      assert.equal(path.dirname(dir), await realpath(os.tmpdir()));
      assert.ok(path.basename(dir).startsWith('crossnode-mobile-gateway-'));
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    },
  };
}
const input = { name: 'iPhone', scope: 'operate' } as const;
const token = (url: string) => url.split('#pair=')[1];
test('pair codes expire, share a single redemption with QR, and count failures per live code', async (t) => {
  const folder = await temp(t);
  const access = new MobileAccess(folder.dir);
  t.after(async () => {
    access.close();
    await folder.cleanup();
  });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const issue = () => access.pair('http://localhost/mobile/', input);
  const first = issue(),
    second = issue(),
    third = issue(),
    fourth = issue();
  assert.throws(() => access.redeem(token(first.url), ''), /重新生成/);
  const miss = second.code.slice(0, 7) + ((Number(second.code.at(-1)) + 1) % 10);
  for (let i = 0; i < 9; i++) assert.throws(() => access.redeem(miss, ''), /核对/);
  assert.throws(() => access.redeem(miss, ''), /已失效/);
  assert.throws(() => access.redeem(second.code, ''), /重新生成/);
  assert.throws(() => access.redeem(token(second.url), ''), /重新生成/);
  const { session } = access.redeem(third.code.slice(0, 4) + ' ' + third.code.slice(4), '');
  assert.throws(() => access.redeem(token(third.url), ''), /重新生成/);
  assert.equal(Buffer.from(session, 'base64url').length, 32);
  now += 600000;
  assert.throws(() => access.redeem(fourth.code, ''), /重新生成/);
  const day = 86400000;
  now += 29 * day;
  assert.ok(access.authenticate(session));
  now += 29 * day;
  assert.ok(access.authenticate(session));
  now += idleSeconds * 1000;
  assert.equal(access.authenticate(session), undefined);
});

test('stored settings merge defaults, expiry does not consume another code, activity writes are coalesced', async (t) => {
  const folder = await temp(t);
  const initial = new MobileAccess(folder.dir);
  initial.close();
  const db = new DatabaseSync(path.join(folder.dir, 'mobile', 'mobile-access.sqlite'));
  db.prepare('UPDATE config SET json=?').run(JSON.stringify({ mode: 'local_only', prefix: 'kept' }));
  const access = new MobileAccess(folder.dir);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  try {
    assert.equal(access.config.prefix, 'kept');
    assert.equal(access.config.mode, 'local_only');
    assert.ok(access.config.listen_port >= 20000 && access.config.listen_port <= 60000);
    const expired = access.pair('http://localhost/kept/', input);
    now += 10000;
    const live = access.pair('http://localhost/kept/', input);
    now = expired.expires_at;
    assert.throws(() => access.redeem(expired.code, ''), /重新生成/);
    const miss = live.code.slice(0, 7) + ((Number(live.code.at(-1)) + 1) % 10);
    for (let i = 0; i < 9; i++) assert.throws(() => access.redeem(miss, ''), /核对/);
    const { session, device } = access.redeem(live.code.slice(0, 4) + '-' + live.code.slice(4), '');
    const stored = () =>
      db.prepare('SELECT last_seen_at FROM devices WHERE id=?').get(device.id)!.last_seen_at;
    now += 1000;
    assert.equal(access.authenticate(session)?.last_seen_at, now);
    assert.equal(stored(), now - 1000);
    now += 59000;
    assert.equal(access.authenticate(session)?.last_seen_at, now);
    assert.equal(stored(), now);
  } finally {
    access.close();
    db.close();
    await folder.cleanup();
  }
});

test('QR matrix matches independent byte-mode Model 2 examples, including uneven RS blocks', () => {
  for (const [length, hash] of [
    [43, 'c7a09a48d155'],
    [98, '92e0a2753477'],
    [440, '791ada281bdb'],
  ] as const) {
    const { size, path } = mobileQr('http://127.0.0.1:33021/abcdefg123456789/#pair=' + 'a'.repeat(length))!;
    const n = size - 8,
      bits = Array(n * n).fill('0');
    for (const [, x, y] of path.matchAll(/M(\d+) (\d+)/g)) bits[(Number(y) - 4) * n + Number(x) - 4] = '1';
    assert.equal(createHash('sha256').update(bits.join('')).digest('hex').slice(0, 12), hash);
  }
});

async function setup(t: TestContext) {
  const folder = await temp(t);
  const fixture = await createFixture(path.join(folder.dir, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    connectionServiceDirectory: path.join(folder.dir, 'service'),
    allowQuotaReads: false,
  });
  const launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    await folder.cleanup();
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const owner = login.headers.get('set-cookie')!.split(';')[0];
  async function desktop<M extends Procedure>(
    method: M,
    params: Record<string, unknown> = {},
  ): Promise<RpcData<M>> {
    const r = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-crossnode-control': '1',
        origin: launch.endpoint,
        cookie: owner,
      },
      body: JSON.stringify({ api_version: '1', method, params, request_id: randomUUID() }),
    });
    const data = await r.json();
    assert.equal(r.status, 200, JSON.stringify(data));
    assert.equal(data.ok, true, JSON.stringify(data));
    return data.data;
  }
  assert.equal((await desktop('mobile.status')).state, 'disabled');
  await desktop('mobile.configure', { mode: 'local_only' });
  const { url } = await desktop('mobile.enable');
  const redirect = await fetch(url.slice(0, -1) + '?open=1', { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), new URL(url).pathname + '?open=1');
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[a-z2-7]{16}\/$/);
  const post = (method: string, params: unknown = {}, cookie = '', headers: Record<string, string> = {}) =>
    fetch(url + 'api/' + method, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-crossnode-mobile': '1',
        origin: new URL(url).origin,
        cookie,
        ...headers,
      },
      body: JSON.stringify(params),
    });
  const pair = async (scope = 'operate', proto = 'http') => {
    const code = await desktop('mobile.pair.create', { scope });
    assert.match(code.code, /^\d{8}$/);
    assert.equal(Buffer.from(token(code.url), 'base64url').length, 32);
    const r = await post('pair/redeem', { token: token(code.url) }, '', {
      'x-forwarded-proto': proto,
      'user-agent': 'iPhone',
    });
    assert.equal(r.status, 200);
    const header = r.headers.get('set-cookie')!;
    assert.ok(header.includes('Path=' + new URL(url).pathname + '; HttpOnly; SameSite=Strict'));
    assert.equal(header.includes('; Secure'), proto === 'https');
    assert.equal((await post('pair/redeem', { code: code.code })).status, 401);
    const device = await r.json();
    assert.equal(device.id, code.device_id);
    assert.equal(device.scope, scope);
    assert.equal(device.name, 'iPhone');
    assert.equal(device.token_hash, undefined);
    return { cookie: header.split(';')[0], id: device.id };
  };
  return { server, backend: server.backend, fixture, host, owner, launch, url, desktop, post, pair };
}

test('mobile and desktop sessions and assets are isolated; read-only allows reads but never mutations', async (t) => {
  const f = await setup(t);
  assert.equal((await f.post('projects.list')).status, 401);
  assert.equal((await f.post('projects.list', {}, f.owner)).status, 401);
  for (const route of [
    'index.html',
    'app.js',
    '/api/v1/schema',
    'api/v1/schema',
    '/launch/foo',
    'workbench_chat_storage',
    'ws',
  ]) {
    assert.ok([401, 404].includes((await fetch(new URL(route, f.url))).status), route);
  }
  const { cookie } = await f.pair('read_only', 'https');
  assert.notEqual((await fetch(f.launch.endpoint + '/api/v1/schema', { headers: { cookie } })).status, 200);
  assert.equal((await f.post('projects.list', {}, cookie)).status, 200);
  assert.equal(
    (await f.post('projects.open', { project_id: f.fixture.config.workspace.id }, cookie)).status,
    200,
  );
  for (const method of [
    'conversations.send',
    'conversations.create',
    'conversations.cancel',
    'conversations.mark_read',
    'conversations.interject',
    'questions.answer',
    'questions.respond',
    'tools.invoke',
    'mobile.enable',
  ])
    assert.equal((await f.post(method, {}, cookie)).status, 403, method);
  const selected = { conversation_id: 'chat', session_id: 'session', file_id: 'file' };
  const detail = t.mock.method(f.backend.conversations, 'changesDetail', () => ({
    file: { id: 'file' }, changes: [{ diff: '+new', diff_truncated: false }],
  }));
  const diff = await f.post('conversations.changes_detail', selected, cookie);
  assert.equal(diff.status, 200);
  assert.equal((await diff.json()).changes[0].diff, '+new');
  assert.deepEqual(detail.mock.calls[0].arguments[0], selected);
  assert.equal((await f.post('conversations.changes_detail', { ...selected, path: 'other' }, cookie)).status, 400);
  assert.equal(detail.mock.callCount(), 1);
  const operating = await f.pair();
  const tooLarge = await f.post(
    'conversations.send',
    { text: 'x'.repeat(2 * 1024 * 1024) },
    operating.cookie,
  );
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).outcome, 'rejected');
  for (const headers of [
    { origin: 'https://wrong.invalid' },
    { 'x-crossnode-mobile': '0' },
    { 'content-type': 'text/plain' },
  ] as Record<string, string>[])
    assert.equal((await f.post('projects.list', {}, operating.cookie, headers)).status, 403);
  assert.equal((await f.post('questions.respond', {}, operating.cookie)).status, 403);
  assert.equal(
    (
      await f.post('projects.list', {}, operating.cookie, {
        'user-agent': 'another device',
        origin: 'https://' + new URL(f.url).host,
      })
    ).status,
    200,
  );
  const archive = new MobileGateway(f.backend, {
    stateDir: f.fixture.state,
    assetsRoot: 'unused',
    protectedArchive: {
      readText: async (key) => 'archived ' + key,
      readEntry: async (key) => Buffer.from(key),
    },
    activationGate: { isUnlocked: () => unlocked },
  });
  let unlocked = false;
  try {
    const { url } = await archive.enable();
    assert.match(await (await fetch(url)).text(), /请先在电脑端激活/);
    unlocked = true;
    assert.equal(await (await fetch(url)).text(), 'archived workbench/mobile/mobile.html');
    assert.equal(await (await fetch(url + 'mobile.js')).text(), 'workbench/mobile/mobile.js');
    const manifest = await fetch(url + 'manifest.webmanifest');
    assert.match(manifest.headers.get('content-type')!, /^application\/manifest\+json/);
    assert.equal(await manifest.text(), 'workbench/mobile/manifest.webmanifest');
    const icon = await fetch(url + 'apple-touch-icon.png');
    assert.equal(icon.headers.get('content-type'), 'image/png');
    assert.equal(await icon.text(), 'workbench/mobile/apple-touch-icon.png');
    assert.equal((await fetch(url + 'other.png')).status, 404);
  } finally {
    await archive.close();
  }
});

test('local_only pairing, projects, messages, native questions, create and send use the existing backend', async (t) => {
  const f = await setup(t);
  const { cookie } = await f.pair();
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const r = await f.post(method, params, cookie);
    const result = await r.json();
    assert.equal(r.status, 200, JSON.stringify(result));
    return result;
  };
  // This synthetic Agent uses node.exe as a placeholder. It must never spawn
  // a real CLI or leave prewarm workers holding Windows directory handles.
  t.mock.method(f.backend, 'prepareFreshClaudeConversation', async () => {});
  const project_id = f.fixture.config.workspace.id;
  assert.equal((await call('projects.list'))[0].id, project_id);
  await f.desktop('agent_profiles.create', {
    id: 'mobile-profile',
    name: 'Synthetic agent',
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
    web_search: 'disabled',
  });
  const chat = await f.desktop('conversations.create', {
    id: 'chat',
    project_id,
    agent_profile_id: 'mobile-profile',
    expected_profile_revision: 1,
  });
  const conversation_id = chat.id;
  assert.equal((await call('conversations.list', { project_id }))[0].id, conversation_id);
  assert.equal((await call('conversations.get', { conversation_id })).id, conversation_id);
  assert.deepEqual(await call('conversations.messages', { conversation_id }), []);
  const grant = f.fixture.config.grants[0],
    now = new Date().toISOString();
  f.backend.db
    .prepare(
      'INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    .run(
      grant.session_id,
      conversation_id,
      'question-turn',
      'hash',
      'User task',
      'running',
      grant.id,
      now,
      now,
    );
  await f.host.invoke(f.fixture.token, {
    protocol_version: '0.1',
    tool: 'agent_user_input',
    arguments: {
      idempotency_key: 'question',
      provider: 'codex',
      native_tool: 'request_user_input',
      execution_node: 'local',
      questions: [{ id: 'q', question: 'Which language?' }],
    },
  });
  const [question] = await call('questions.list', { project_id, conversation_id });
  const answer = [{ id: 'q', selected: [], custom: 'TypeScript' }];
  assert.deepEqual(
    (
      await call('questions.answer', {
        project_id,
        question_id: question.id,
        answer,
        idempotency_key: randomUUID(),
      })
    ).answers,
    answer,
  );
  const created = await call('conversations.create', {
    project_id,
    title: 'Mobile chat',
    agent_profile_id: 'wrong',
    work_location: { kind: 'new_worktree' },
  });
  assert.equal(created.title, 'Mobile chat');
  assert.match(created.id, /^chat-[0-9a-f]{16}$/, 'phone chats use the same ID shape as desktop chats');
  assert.equal(created.agent_profile_id, 'mobile-profile');
  assert.equal(created.checkout_id, 'primary');
  let launch: Record<string, unknown> | undefined;
  f.backend.conversations.ports.validate = async () => {};
  f.backend.conversations.ports.launch = (input) => {
    launch = input;
    return { status: 'succeeded' } as ReturnType<typeof f.backend.conversations.ports.launch>;
  };
  const params = {
    conversation_id: created.id,
    id: randomUUID(),
    idempotency_key: randomUUID(),
    text: 'mobile send',
    expected_revision: created.revision,
    settings: { authorization: { permission_mode: 'full_access' } },
    runtime_options: { model: 'bogus' },
    work_location: { kind: 'new_worktree' },
    native_goal: 'goal',
    attachments: [{ artifact_id: 'bad' }],
  };
  const sent = await call('conversations.send', params);
  assert.equal(sent.turn.id, params.id);
  assert.ok(launch, JSON.stringify(sent.turn.error));
  assert.deepEqual(launch.attachments, []);
  assert.equal(launch.native_goal, undefined);
  assert.notEqual((launch.runtime_options as { model?: string }).model, 'bogus');
  assert.deepEqual(sent.conversation.settings, created.settings);
  assert.equal((await call('conversations.send', params)).turn.id, params.id);
  assert.equal(
    (await call('conversations.messages', { conversation_id: created.id, turn_id: params.id }))[0].text,
    params.text,
  );
});

test(
  'revocation closes SSE and lives outside catalogue backups, while other devices survive restart',
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t);
    const a = await f.pair(),
      b = await f.pair();
    assert.equal(
      f.backend.db.prepare("SELECT name FROM sqlite_master WHERE name='devices'").get(),
      undefined,
    );
    const streams = await Promise.all(
      [a, a].map(async (device) => {
        const r = await fetch(f.url + 'api/events', {
          headers: { cookie: device.cookie },
          signal: t.signal,
        });
        const reader = r.body!.getReader();
        await reader.read();
        return reader;
      }),
    );
    f.backend.db
      .prepare('INSERT INTO management_events(kind,payload_json,created_at) VALUES(?,?,?)')
      .run('test', '{"hidden":true}', new Date().toISOString());
    assert.equal(new TextDecoder().decode((await streams[0].read()).value), 'event: changed\ndata: {}\n\n');
    await f.desktop('mobile.devices.revoke', { id: a.id });
    for (const reader of streams) {
      let result = await reader.read();
      if (!result.done) result = await reader.read();
      assert.equal(result.done, true);
      reader.releaseLock();
    }
    assert.equal((await f.post('projects.list', {}, a.cookie)).status, 401);
    assert.equal((await f.post('projects.list', {}, b.cookie)).status, 200);
    await f.backend.mobile!.close();
    const restart = new MobileGateway(f.backend, { stateDir: f.fixture.state, assetsRoot: 'dist/workbench' });
    try {
      await restart.restore();
      assert.equal(restart.status().state, 'running');
      assert.deepEqual(
        restart.devices().map((d) => d.id),
        [b.id],
      );
      const session = restart.status().url + 'api/session';
      assert.equal((await fetch(session, { headers: { cookie: a.cookie } })).status, 401);
      assert.equal((await fetch(session, { headers: { cookie: b.cookie } })).status, 200);
      await restart.disable();
      assert.equal(restart.status().state, 'disabled');
    } finally {
      await restart.close();
    }
  },
);

test('mobile conversations.create honors project default_work_location while falling back cleanly to primary', async (t) => {
  const f = await setup(t);
  const execFileAsync = promisify(execFile);
  const runGit = (cwd: string, args: string[]) =>
    execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, windowsHide: true });
  await writeFile(path.join(f.fixture.root, 'README.md'), 'mobile worktree test\n', 'utf8');
  await runGit(f.fixture.root, ['init', '-b', 'main']);
  await runGit(f.fixture.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.fixture.root, ['config', 'user.email', 'test@example.invalid']);
  await runGit(f.fixture.root, ['add', '.']);
  await runGit(f.fixture.root, ['commit', '-m', 'init']);

  t.mock.method(f.backend, 'prepareFreshClaudeConversation', async () => {});
  const project_id = f.fixture.config.workspace.id;
  await f.desktop('agent_profiles.create', {
    id: 'mobile-wt-profile',
    name: 'Synthetic agent',
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
    web_search: 'disabled',
  });
  await f.desktop('conversations.create', {
    id: 'seed-chat',
    project_id,
    agent_profile_id: 'mobile-wt-profile',
    expected_profile_revision: 1,
  });
  await f.desktop('workspaces.policy.set', {
    project_id,
    default_work_location: 'new_worktree',
  });

  const { cookie } = await f.pair();
  const policyRes = await f.post('workspaces.policy.get', { project_id }, cookie);
  assert.equal(policyRes.status, 200);
  const policy = await policyRes.json();
  assert.equal(policy.default_work_location, 'new_worktree');

  const createdWtRes = await f.post(
    'conversations.create',
    { project_id, work_location: { kind: 'new_worktree' } },
    cookie,
  );
  assert.equal(createdWtRes.status, 200);
  const createdWt = await createdWtRes.json();
  assert.notEqual(createdWt.checkout_id, 'primary');

  // Explicit primary fallback (e.g., if mobile could not read policy) does not block creation.
  const createdPrimaryRes = await f.post(
    'conversations.create',
    { project_id, work_location: { kind: 'primary' } },
    cookie,
  );
  assert.equal(createdPrimaryRes.status, 200);
  const createdPrimary = await createdPrimaryRes.json();
  assert.equal(createdPrimary.checkout_id, 'primary');
});
