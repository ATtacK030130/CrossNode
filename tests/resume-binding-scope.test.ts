import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { ConversationGoals } from '../packages/coordinator/src/conversation-goals.ts';
import { Nodes, nodeRuntimeHash, nodeRuntimeMatches, publicNodeConfig } from '../packages/coordinator/src/nodes.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import { buildResumeCompatibility, compareRuntimeCompatibility } from '../packages/coordinator/src/runtime-compatibility.ts';
import { dshResumeSnapshotHash } from '../packages/agent-host/src/dsh-resume-compatibility.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function conversationFixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,provider TEXT,
    updated_at TEXT,native_session_id TEXT,runtime_directory TEXT,request_json TEXT,result_json TEXT,
    agent_profile_json TEXT,inference_options_json TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT,tool TEXT,result_json TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);`);
  const profiles = new AgentProfiles(db);
  const input = { id: 'profile', name: 'Original name', provider: 'claude', node_id: 'local', executable: process.execPath };
  profiles.create(input);
  const update = (patch: Record<string, unknown>) => profiles.update('profile', profiles.get('profile').revision, { ...input, ...patch });
  const launches: any[] = [], grants: any[] = [], deliveries: string[] = [];
  let capable = true;
  const sessions = {
    live: new Map(),
    get: (id: string) => {
      const row = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!;
      return { ...row, result: JSON.parse(String(row.result_json ?? '{}')) };
    },
    conversationRuntimes: {
      closeConversation: async () => {},
      interjectionCapability: () => ({ supported: capable }),
      interject: async (_chat: string, _session: string, input: { id: string }) => {
        deliveries.push(input.id);
        return { status: 'accepted', delivery: 'current_turn' };
      },
    },
    forkEligibility: () => ({ allowed: true, reason: null, message: null }),
  };
  const host = { closed: false, maintenance: false, config: { grants, command_profiles: [] },
    store: { db, hasUnresolvedMutations: () => false, revocationReason: () => null, pendingApprovals: () => [] } };
  const ports = {
    assertProject: () => {}, host: () => host, validate: async () => {},
    issueGrant: async (request: any) => {
      const grant = { ...request, id: 'grant-' + request.session_id };
      grants.push(grant); return grant;
    },
    abandonGrant: async () => {},
    launch: (request: any) => {
      launches.push(request);
      db.prepare(`INSERT INTO agent_sessions(id,key,status,grant_id,provider,updated_at,native_session_id,
        runtime_directory,request_json,result_json) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
        request.id, request.idempotency_key, 'failed', request.grant_id, 'claude', new Date().toISOString(),
        null, '/runtime', JSON.stringify(request), JSON.stringify({ model_started: false }));
      return sessions.get(request.id);
    },
  };
  const chat = new Conversations(db, sessions as any, profiles, ports as any);
  chat.create({ id: 'chat', project_id: 'project', agent_profile_id: 'profile', expected_profile_revision: 1 });
  const history = (id: string, status = 'succeeded') => {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at,settings_json)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, 'chat', id, 'fixture', id, 'retained answer', status, now, now, JSON.stringify(chat.get('chat').settings));
    db.prepare(`INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, id, status, null, 'claude', now,
      'native-session', '/runtime', '{}', JSON.stringify({ model_started: true }),
      JSON.stringify({ profile_id: 'profile', profile_revision: profiles.get('profile').revision }), '{}');
    chat.branchStore.append('chat', id);
  };
  const send = (id: string) => chat.send({ conversation_id: 'chat', id, text: 'Continue', idempotency_key: id,
    expected_revision: chat.get('chat').revision });
  return { db, profiles, input, update, chat, ports, host, history, send, launches, deliveries, capable: (value: boolean) => { capable = value; } };
}

function backgroundSource(f: ReturnType<typeof conversationFixture>) {
  f.history('task');
  f.db.prepare('UPDATE conversation_turns SET grant_id=? WHERE id=?').run('background-grant', 'task');
  f.db.prepare('UPDATE agent_sessions SET grant_id=?,request_json=?,result_json=? WHERE id=?').run(
    'background-grant', JSON.stringify({ agent_profile_id: 'profile', expected_profile_revision: 1 }),
    JSON.stringify({ model_started: true, project_operations: [{ id: 'command', tool: 'commands_start', status: 'running' }] }), 'task');
  f.db.prepare('INSERT INTO operations VALUES(?,?,?,?,?)').run('command', 'background-grant', 'running', 'commands_start', '{}');
}

test('waiting background continuation survives display-only edits without rewriting its saved binding', async t => {
  const f = conversationFixture(t); backgroundSource(f);
  (f.chat as any).background.capture('task');
  const original = f.db.prepare('SELECT binding_hash FROM conversation_background_continuations').get()?.binding_hash;
  f.update({ name: 'Renamed while waiting' });
  f.db.prepare("UPDATE operations SET status='succeeded' WHERE id='command'").run();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].resume_from, 'task');
  const row = f.db.prepare('SELECT binding_hash,state FROM conversation_background_continuations').get();
  assert.equal(row?.binding_hash, original);
  assert.equal(row?.state, 'recorded');
});

test('terminal background capture accepts a source request from before a display-only rename', async t => {
  const f = conversationFixture(t); backgroundSource(f);
  f.update({ name: 'Renamed before capture' });
  (f.chat as any).background.capture('task');
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'waiting');
});

test('active goals accept old display-only binding revisions but retain stopped/paused state', async t => {
  const f = conversationFixture(t);
  const goals = new ConversationGoals(f.db, f.chat, { host: () => f.host as any, canRun: () => true });
  try {
  goals.set({ conversation_id: 'chat', id: 'goal', expected_revision: 1, objective: 'Continue task', max_rounds: null });
  const original = f.db.prepare('SELECT binding_hash FROM conversation_goals').get()?.binding_hash;
  f.update({ name: 'Renamed after goal creation' });
  await goals.tick();
  assert.equal(f.launches.length, 1);
  assert.equal(f.db.prepare('SELECT binding_hash FROM conversation_goals').get()?.binding_hash, original);
  assert.notEqual(goals.get('chat')?.reason, 'configuration_changed');
  goals.update({ conversation_id: 'chat', goal_id: 'goal', expected_revision: goals.get('chat')!.revision,
    action: 'pause', interrupt: false });
  f.update({ name: 'Renamed while paused' });
  await goals.tick();
  assert.equal(goals.get('chat')?.status, 'paused');
  assert.equal(f.launches.length, 1);
  } finally { await goals.close(); }
});

test('legacy hashes with different expected and actual display revisions remain readable', async t => {
  const f = conversationFixture(t);
  f.update({ name: 'Second name' });
  const goals = new ConversationGoals(f.db, f.chat, { host: () => f.host as any, canRun: () => true });
  try {
    goals.set({ conversation_id: 'chat', id: 'goal', expected_revision: 1, objective: 'Continue task', max_rounds: null });
    // Older applications exposed stored expected revision 1 beside renamed actual revision 2.
    const oldHash = (goals as any).binding({ ...f.chat.get('chat'), expected_profile_revision: 1 });
    f.db.prepare('UPDATE conversation_goals SET binding_hash=? WHERE id=?').run(oldHash, 'goal');
    f.update({ name: 'Third name' });
    await goals.tick();
    assert.equal(f.launches.length, 1);
    assert.equal(f.db.prepare('SELECT binding_hash FROM conversation_goals').get()?.binding_hash, oldHash);
  } finally { await goals.close(); }
});

test('display compatibility never revives an explicitly cancelled background continuation', async t => {
  const f = conversationFixture(t); backgroundSource(f);
  (f.chat as any).background.capture('task');
  (f.chat as any).background.cancel('chat', 'owner_stopped');
  f.update({ name: 'New name' });
  f.db.prepare("UPDATE operations SET status='succeeded' WHERE id='command'").run();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 0);
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'cancelled');
  assert.equal(f.chat.get('chat').background_resume_state?.reason, 'owner_stopped');
});

test('continuation binding compatibility retains execution, authority and history checks', async t => {
  for (const change of ['execution', 'settings', 'runtime', 'missing-history', 'archived'] as const) {
    await t.test(change, async child => {
      const f = conversationFixture(child); backgroundSource(f);
      (f.chat as any).background.capture('task');
      const goals = new ConversationGoals(f.db, f.chat, { host: () => f.host as any, canRun: () => true });
      try {
        goals.set({ conversation_id: 'chat', id: 'goal', expected_revision: 1, objective: 'Continue task', max_rounds: null });
        f.update({ name: 'Renamed' });
        if (change === 'execution') f.update({ name: 'Renamed', web_search: 'live' });
        if (change === 'settings') f.db.prepare('UPDATE conversations SET settings_json=?').run(JSON.stringify({ ...f.chat.get('chat').settings, timeout_ms: 120000 }));
        if (change === 'runtime') f.db.prepare('UPDATE conversations SET runtime_options_json=?').run(JSON.stringify({ model: 'different-model' }));
        if (change === 'missing-history') f.db.prepare('DELETE FROM agent_profile_revisions WHERE revision=1').run();
        if (change === 'archived') f.profiles.archive('profile', 2);
        f.db.prepare("UPDATE operations SET status='succeeded' WHERE id='command'").run();
        await f.chat.reconcileBackgroundCommands();
        await goals.tick();
        assert.equal(f.launches.length, 0);
        assert.equal(f.chat.get('chat').background_resume_state?.state, 'cancelled');
        assert.equal(goals.get('chat')?.reason, 'configuration_changed');
      } finally { await goals.close(); }
    });
  }
});

test('display-name revisions leave send, resume, edit preview and resend usable without rewriting history', async t => {
  const f = conversationFixture(t);
  f.history('first'); f.history('second');
  f.update({ name: 'Renamed' });
  assert.equal(f.chat.get('chat').expected_profile_revision, 2, 'UI receives the compatible effective revision');
  assert.equal(f.db.prepare('SELECT expected_profile_revision FROM conversations').get()?.expected_profile_revision, 1);
  assert.equal(f.chat.editPreview({ conversation_id: 'chat', turn_id: 'second' }).strategy, 'fork');
  await f.send('continued');
  assert.equal(f.launches[0].resume_from, 'second');
  assert.equal(f.launches[0].expected_profile_revision, 2);
  await f.chat.resend({ conversation_id: 'chat', turn_id: 'second', id: 'edited', text: 'Edited question',
    expected_revision: f.chat.get('chat').revision, idempotency_key: 'edited' });
  assert.deepEqual(f.launches[1].fork_from, { session_id: 'second' });
  assert.equal(f.db.prepare('SELECT text FROM conversation_turns WHERE id=?').get('second')?.text, 'second');
  assert.equal(f.profiles.history('profile').length, 2);
});

test('rename during preparation uses the current revision but execution changes and archive still reject', async t => {
  const f = conversationFixture(t);
  f.ports.validate = async () => { f.update({ name: 'During preparation' }); };
  await f.send('renamed');
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].expected_profile_revision, 2);
  f.ports.validate = async () => { f.update({ name: 'During preparation', web_search: 'live' }); };
  const rejected = await f.send('execution-changed');
  assert.equal(rejected.turn.error?.code, 'AGENT_PROFILE_CHANGED');
  assert.equal(f.launches.length, 1);
  assert.equal(f.chat.get('chat').expected_profile_revision, 1);
  await assert.rejects(f.send('needs-review'), { code: 'AGENT_PROFILE_CHANGED' });
  assert.equal(f.chat.editPreview({ conversation_id: 'chat', turn_id: 'renamed' }).reason, 'AGENT_PROFILE_CHANGED');
  f.profiles.archive('profile', 3);
  await assert.rejects(f.send('archived'), { code: 'AGENT_PROFILE_ARCHIVED' });
});

test('renames preserve both current-turn steering and previously queued input', async t => {
  const f = conversationFixture(t);
  f.history('active', 'running');
  f.update({ name: 'Renamed while running' });
  const request = (id: string) => ({ conversation_id: 'chat', id, text: 'Additional input', idempotency_key: id,
    expected_revision: f.chat.get('chat').revision });
  assert.equal(f.chat.interjections.submit(request('steer')).status, 'dispatching');
  await tick();
  assert.deepEqual(f.deliveries, ['steer']);
  f.capable(false);
  assert.equal(f.chat.interjections.submit(request('queue')).status, 'queued');
  f.update({ name: 'Renamed again' });
  f.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id='active'").run();
  f.db.prepare("UPDATE conversation_turns SET status='succeeded' WHERE id='active'").run();
  await f.chat.interjections.reconcile();
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].expected_profile_revision, 3);
  assert.equal(f.chat.interjections.get({ conversation_id: 'chat', id: 'queue' }).status, 'accepted');
});

const nodeInput = {
  id: 'remote', name: 'Remote', host: 'example.invalid', port: 22, username: 'dev',
  host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/crossnode', remote_node: '/usr/bin/node',
  remote_codex: '/usr/bin/codex', remote_claude: '/usr/bin/claude', remote_dsh: '/usr/bin/dsh',
};
function nodeFixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db), profiles = new AgentProfiles(db);
  nodes.register(nodeInput);
  const profile = profiles.create({ id: 'remote-codex', name: 'Codex', node_id: 'remote', provider: 'codex', executable: '/usr/bin/codex' });
  const sessions = new Sessions(db, nodes, profiles);
  t.after(async () => { await sessions.close(); await nodes.close(); db.close(); });
  const original = previewAgentProfile(profile, nodes);
  const before = JSON.stringify(original), config = nodes.config('remote'), at = new Date().toISOString();
  const retain = (id: string, provider = 'codex', snapshot: unknown = original) => db.prepare(`INSERT INTO agent_sessions(
    id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,
    runtime_directory,node_runtime_hash,node_snapshot_json,agent_profile_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, 'project', 'remote', 'grant-' + id, provider, id, 'fixture', '{}', 'succeeded', 'native-' + id, at, at,
    '/crossnode/' + id, nodeRuntimeHash(config), JSON.stringify(publicNodeConfig(config)), snapshot ? JSON.stringify(snapshot) : null);
  retain('old');
  const change = (patch: Partial<typeof nodeInput>) => {
    const { id, ...fields } = nodes.config('remote');
    return nodes.update({ ...fields, ...patch, node_id: id, expected_revision: nodes.get(id).revision, confirm_identity_change: true });
  };
  return { db, nodes, profiles, profile, sessions, original, before, config, retain, change };
}

test('unrelated executable edits revoke only affected provider grants and retain verified legacy snapshots', t => {
  const f = nodeFixture(t);
  f.retain('claude', 'claude', null); f.retain('dsh', 'dsh', null);
  f.change({ remote_claude: '/new/claude' });
  assert.deepEqual(f.db.prepare('SELECT grant_id FROM node_grant_revocations ORDER BY grant_id').all().map(r => r.grant_id), ['grant-claude']);
  const current = previewAgentProfile(f.profile, f.nodes);
  const options = { nodes: { previous: publicNodeConfig(f.config), current: f.nodes.config('remote') } };
  assert.equal(compareRuntimeCompatibility(f.original, current, options).compatible, true);
  assert.equal(compareRuntimeCompatibility(f.original, current).compatible, false, 'missing evidence does not waive a changed node hash');
  assert.equal(compareRuntimeCompatibility(f.original, current, { nodes: { ...options.nodes, previous: { ...f.config, host: 'forged.invalid' } } }).compatible, false);
  assert.equal(f.db.prepare('SELECT agent_profile_json FROM agent_sessions WHERE id=?').get('old')?.agent_profile_json, f.before);
  assert.equal(nodeRuntimeMatches(f.original, publicNodeConfig(f.config), f.nodes.config('remote'), 'codex'), true);
  f.change({ remote_codex: '/new/codex' });
  assert.equal(nodeRuntimeMatches(f.original, f.config, f.nodes.config('remote'), 'codex'), false);
  assert.ok(f.db.prepare('SELECT 1 FROM node_grant_revocations WHERE grant_id=?').get('grant-old'));
});

test('same-provider paths and shared identity/runtime fields still invalidate compatibility', t => {
  const f = nodeFixture(t);
  for (const patch of [
    { host: 'changed.invalid' }, { port: 2222 }, { username: 'other' }, { execution_user: 'other' },
    { host_key_sha256: 'SHA256:' + 'b'.repeat(43) }, { remote_root: '/changed' },
    { remote_node: '/new/node' }, { remote_codex: '/new/codex' },
  ]) {
    const config = { ...f.config, ...patch };
    const current = previewAgentProfile(f.profile, { config: () => config } as unknown as Nodes);
    assert.equal(compareRuntimeCompatibility(f.original, current, { nodes: { previous: f.config, current: config } }).compatible, false, JSON.stringify(patch));
  }
  assert.equal(nodeRuntimeMatches({ ...f.original, node_runtime_hash: 'invalid' }, f.config, f.config, 'codex'), false);
});

test('Sessions.create passes both legacy resume checks after an unrelated path edit, without launching a model', async t => {
  const f = nodeFixture(t);
  f.change({ remote_claude: '/new/claude' });
  const admitted: string[] = [];
  t.mock.method(f.sessions as any, 'launch', async (args: any) => { admitted.push(args.id); });
  const host = { config: { workspace: { id: 'project' }, state_dir: 'C:/synthetic', grants: [] as any[] },
    closed: false, maintenance: false, store: { revoked: () => false, subscribeActivity: () => () => {} }, shutdownHooks: new Set(),
    grantLifetime: () => ({ expires_at: '2099-01-01T00:00:00Z' }) };
  const request = (id: string) => {
    host.config.grants = [{ id: 'grant-' + id, session_id: id, expires_at: '2099-01-01T00:00:00Z', modes: ['read'] }];
    return { id, project_id: 'project', grant_id: 'grant-' + id, agent_profile_id: f.profile.id,
      expected_profile_revision: 1, prompt: 'Synthetic request', resume_from: 'old', idempotency_key: id };
  };
  f.profiles.update(f.profile.id, 1, { id: f.profile.id, name: 'Renamed', node_id: 'remote', provider: 'codex', executable: '/usr/bin/codex' });
  f.sessions.create(request('resumed'), host as any);
  await tick();
  assert.deepEqual(admitted, ['resumed']);
  f.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id='resumed'").run();
  f.change({ remote_node: '/new/node' });
  assert.throws(() => f.sessions.create(request('blocked'), host as any), { code: 'AGENT_PROFILE_CHANGED' });
  assert.deepEqual(admitted, ['resumed']);
});

test('DSH semantic evidence remains required alongside provider-scoped node compatibility', t => {
  const f = nodeFixture(t);
  const profile = f.profiles.create({ id: 'dsh', name: 'DSH', provider: 'dsh', node_id: 'remote', executable: '/usr/bin/dsh',
    model: 'model', model_provider: 'route', environment_keys: ['ROUTE_KEY'],
    native_config: { kind: 'dsh', home: '/native', profile: 'web', provider: 'route', provider_sha256: 'sha256:' + 'a'.repeat(64) },
    dsh: { home: '/controlled', profile: 'crossnode', provider: 'route' } });
  const previous = previewAgentProfile(profile, f.nodes);
  f.change({ remote_claude: '/new/claude' });
  const current = previewAgentProfile(profile, f.nodes);
  const evidence = (snapshot: typeof previous) => ({ version: 1 as const, route: 'route', model: 'model',
    connection_hash: 'sha256:' + 'c'.repeat(64), model_hash: 'sha256:' + 'd'.repeat(64),
    effective_environment_keys: ['ROUTE_KEY'], reasoning_effort: null,
    snapshot_hash: dshResumeSnapshotHash(snapshot), source: 'current_pin' as const });
  const old = evidence(previous), next = evidence(current);
  const options = { nodes: { previous: f.config, current: f.nodes.config('remote') }, dshEvidence: { previous: old, current: next } };
  assert.equal(compareRuntimeCompatibility({ ...previous, resume_compatibility: buildResumeCompatibility(previous, old) }, current, options).compatible, true);
  assert.equal(compareRuntimeCompatibility(previous, current, { ...options, dshEvidence: { previous: old, current: { ...next, connection_hash: 'sha256:' + 'e'.repeat(64) } } }).compatible, false);
});
