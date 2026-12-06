import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Dashboard } from '../packages/coordinator/src/dashboard.ts';
import { DshDashboardCollector } from '../packages/agent-host/src/dashboard-dsh.ts';

const origin = Date.parse('2026-11-01T10:00:00Z');
const time = (seconds = 0) => new Date(origin + seconds * 1000).toISOString();
const context = (tokens = 500, window: number | null = 2000) => ({
  used_tokens: tokens,
  window_tokens: window,
  used_percent: window === null ? null : (tokens / window) * 100,
  quality: 'reported',
});
const speed = (value = 20) => ({
  tokens_per_second: value,
  output_tokens: value * 2,
  duration_ms: 2000,
  quality: 'estimated',
  phase: 'complete',
  basis: 'generation',
});
const missingContext = (reason = 'not_reported') => ({
  used_tokens: null,
  window_tokens: null,
  used_percent: null,
  quality: 'unavailable',
  reason,
});
const missingSpeed = (phase = 'complete') => ({
  tokens_per_second: null,
  output_tokens: null,
  duration_ms: null,
  quality: 'unavailable',
  phase,
  basis: 'generation',
});

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,node_id TEXT,provider TEXT,status TEXT,native_session_id TEXT,agent_profile_json TEXT,request_json TEXT);
    CREATE TABLE conversation_branch_heads(conversation_id TEXT,branch_id TEXT);
    CREATE TABLE conversation_branches(id TEXT,conversation_id TEXT,path_json TEXT);
    CREATE TABLE conversation_turns(id TEXT,conversation_id TEXT,sequence INTEGER,parent_session_id TEXT,context_reset INTEGER,context_json TEXT,kind TEXT);`);
  const profile: any = { id: 'profile', provider: 'dsh', model: 'model-a' };
  const chat: any = {
    project_id: 'p',
    active_session_id: 's1',
    last_session_id: 's1',
    agent_profile_id: 'profile',
    runtime_options: {},
    agent_profile: profile,
  };
  const ports = {
    project: () => {},
    profile: () => profile,
    conversation: () => chat,
    teamConversation: () => null as any,
  };
  const dashboard = new Dashboard(db, ports);
  let sequence = 0;
  const add = (id: string, parent?: string, kind = 'message') => {
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)').run(
      id,
      'p',
      'local',
      'dsh',
      'running',
      'native',
      JSON.stringify({ profile_id: 'profile', model: 'model-a' }),
      JSON.stringify({ model: 'model-a' }),
    );
    db.prepare('INSERT INTO conversation_turns VALUES(?,?,?,?,?,?,?)').run(
      id,
      'chat',
      ++sequence,
      parent ?? null,
      0,
      JSON.stringify(parent ? { resume_from: parent } : {}),
      kind,
    );
    chat.active_session_id = id;
  };
  add('s1');
  const update = (fields: object, seconds = 0, id = chat.active_session_id) =>
    dashboard.observe(
      id,
      {
        version: 1,
        provider: 'dsh',
        native_session_id: 'native',
        model: 'model-a',
        observed_at: time(seconds),
        ...fields,
      },
      time(seconds),
    );
  const get = (id = chat.active_session_id) =>
    dashboard.get({ project_id: 'p', session_id: id }, origin + 10000);
  const conversation = () =>
    dashboard.get({ project_id: 'p', conversation_id: 'chat' }, origin + 10000);
  return { db, dashboard, ports, chat, add, update, get, conversation };
}


test('Codex recovers weighted averages and recent samples on the active resume path', t => {
  const f = fixture(t);
  const original = speed(93);
  f.db.exec('CREATE TABLE session_events(seq INTEGER PRIMARY KEY,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT)');
  const addHistory = (id: string, root: string, calls: [number, number][], seconds: number) => {
    f.db.prepare("UPDATE agent_sessions SET provider='codex',status='succeeded',native_session_id=? WHERE id=?").run(root, id);
    f.dashboard.observe(id, { version: 1, provider: 'codex', native_session_id: root, model: 'model-a',
      observed_at: time(seconds), speed: original }, time(seconds));
    const event = (method: string, params: object, kind = 'native.event') =>
      f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
        .run(id, kind, JSON.stringify({ native: { method, params: { threadId: root, turnId: id, ...params } } }), time(seconds));
    event('turn/started', { turn: { id } });
    let start = origin + seconds * 1000;
    let outputTokens = 0;
    for (const [index, [tokens, duration]] of calls.entries()) {
      const item = { type: 'agentMessage', id: id + '-item-' + index, startedAtMs: start };
      event('item/started', { item });
      event('item/completed', { item: { ...item, text: 'private body', completedAtMs: start + duration } });
      outputTokens += tokens;
      event('thread/tokenUsage/updated', { tokenUsage: {
        last: { outputTokens: tokens, reasoningOutputTokens: 0 }, total: { outputTokens },
      } });
      start += duration;
    }
    event('turn/completed', { turn: { id, status: 'completed', items: [] } }, 'turn.finished');
  };
  f.chat.agent_profile.provider = 'codex';
  addHistory('s1', 'native', [[200, 1000]], 1);
  f.add('s2', 's1');
  addHistory('s2', 'native', [[100, 1000], [120, 2000]], 2);
  f.add('s3', 's2');
  f.db.prepare("UPDATE agent_sessions SET provider='codex' WHERE id='s3'").run();
  let result = f.conversation();
  assert.equal(result.speed.stale, true);
  assert.equal(result.speed.tokens_per_second, 220000 / 3000);
  assert.equal(result.speed.output_tokens, 220);
  assert.deepEqual(result.speed.samples?.map(call => call.tokens_per_second), [200, 100, 60]);
  assert.doesNotMatch(JSON.stringify(result), /private body/);

  // A newer live result owns the turn aggregate. Earlier samples still provide the peak.
  f.dashboard.observe('s3', { version: 1, provider: 'codex', native_session_id: 'native', model: 'model-a',
    observed_at: time(8), speed: { ...speed(50), samples: [{ at: origin + 8000, tokens_per_second: 50, output_tokens: 100 }] } }, time(8));
  result = f.conversation();
  assert.equal(result.speed.tokens_per_second, 50);
  assert.equal(result.speed.stale, false);
  assert.deepEqual(result.speed.samples?.map(call => call.tokens_per_second), [200, 100, 60, 50]);

  // The recovery is a read projection. The old saved reading remains intact.
  const saved = f.db.prepare("SELECT payload_json FROM dashboard_sessions WHERE session_id='s2'").get();
  assert.equal(JSON.parse(String(saved?.payload_json)).speed.value.tokens_per_second, 93);
  f.add('changed', 's3');
  f.db.prepare("UPDATE agent_sessions SET provider='codex',request_json=? WHERE id='changed'")
    .run(JSON.stringify({ model: 'model-b' }));
  assert.equal(f.conversation().speed.tokens_per_second, null, 'a different model cannot inherit throughput');
  f.add('fork', 's3');
  f.db.prepare("UPDATE agent_sessions SET provider='codex',native_session_id='forked' WHERE id='fork'").run();
  f.db.prepare("UPDATE conversation_turns SET context_json=? WHERE id='fork'").run(JSON.stringify({ fork_from: 's3' }));
  assert.equal(f.conversation().speed.tokens_per_second, null, 'a fork starts a separate speed history');
});

test('Partial context retains capacity and unavailable completed speed retains the last reading as stale', (t) => {
  const f = fixture(t);
  f.update({ context: context(), speed: speed() });
  f.update({ context: context(600, null), speed: missingSpeed('streaming') }, 1);
  let result = f.get();
  assert.equal(result.context.used_tokens, 600);
  assert.equal(result.context.window_tokens, 2000);
  assert.equal(result.context.used_percent, 30);
  assert.equal(result.context.stale, true);
  assert.equal(result.context.observed_at, time(1));
  assert.equal(result.speed.tokens_per_second, 20);
  assert.equal(result.speed.stale, true);
  assert.equal(result.speed.observed_at, time());
  f.update({ context: missingContext(), speed: missingSpeed() }, 2);
  result = f.get();
  assert.equal(result.context.used_tokens, 600);
  assert.equal(result.context.observed_at, time(1));
  assert.equal(result.speed.tokens_per_second, 20);
  assert.equal(result.speed.observed_at, time());
  const reopened = new Dashboard(f.db, f.ports).get({ project_id: 'p', session_id: 's1' });
  assert.equal(reopened.speed.tokens_per_second, 20);
  assert.equal(reopened.speed.stale, true);
  // A delayed old sample cannot replace the newer missing-reading state.
  f.update({ context: context(900), speed: speed(90) }, 1);
  assert.equal(f.get().speed.tokens_per_second, 20);
  f.update({ context: context(0), speed: speed(0) }, 3);
  assert.equal(f.get().context.used_tokens, 0);
  assert.equal(f.get().context.stale, false);
  assert.equal(f.get().speed.tokens_per_second, 0);
  assert.equal(f.get().speed.stale, false);
});

test('Compaction invalidates the prior count, retains capacity and accepts a lower post-compaction sample', (t) => {
  const f = fixture(t);
  f.update({ context: context(), speed: speed() });
  f.update({ context: missingContext('compacting') }, 1);
  assert.equal(f.get().context.used_tokens, null);
  assert.equal(f.get().context.reason, 'compacting');
  assert.equal(f.get().context.window_tokens, 2000);
  assert.equal(f.get().context.observed_at, time(1));
  f.update({ context: context(100) }, 2);
  assert.equal(f.get().context.used_tokens, 100);
  assert.equal(f.get().context.used_percent, 5);
  assert.equal(f.get().context.reason, undefined);
  assert.equal(f.get().context.stale, false);
});

test('No prior measurement remains unavailable and real source changes cannot inherit old readings', (t) => {
  const f = fixture(t);
  f.update({ context: missingContext(), speed: missingSpeed() });
  assert.equal(f.get().context.used_tokens, null);
  assert.equal(f.get().speed.tokens_per_second, null);
  f.update({ context: context(), speed: speed() }, 1);
  assert.equal(f.update({ provider: 'codex', context: context(999) }, 2), false);
  assert.equal(f.get().context.used_tokens, 500);
  f.update(
    { model: 'model-b', context: missingContext('model_changed'), speed: missingSpeed() },
    2,
  );
  assert.equal(f.get().context.used_tokens, null);
  assert.equal(f.get().speed.tokens_per_second, null);
  f.update({ model: 'model-b', context: context(700), speed: speed(30) }, 3);
  f.db.prepare("UPDATE agent_sessions SET native_session_id='replacement' WHERE id='s1'").run();
  f.update(
    {
      native_session_id: 'replacement',
      model: 'model-b',
      context: missingContext(),
      speed: missingSpeed(),
    },
    4,
  );
  assert.equal(f.get().context.used_tokens, null);
  assert.equal(f.get().speed.tokens_per_second, null);
});

test('Explicit model-change notice without a replacement model also invalidates old speed', (t) => {
  const f = fixture(t);
  f.update({ context: context(), speed: speed() });
  f.add('s2', 's1');
  f.update({ context: missingContext('model_changed') }, 1);
  assert.equal(f.conversation().context.used_tokens, null);
  assert.equal(f.conversation().speed.tokens_per_second, null);
});

test('Resume continuity carries capacity and speed but not the pre-compaction count', (t) => {
  const f = fixture(t);
  f.update({ context: context(), speed: speed() });
  f.add('compact', 's1', 'compact');
  f.update({ context: missingContext('compacting'), speed: missingSpeed() }, 1);
  assert.equal(f.conversation().context.used_tokens, null);
  assert.equal(f.conversation().context.window_tokens, 2000);
  assert.equal(f.conversation().context.stale, true);
  assert.equal(f.conversation().speed.tokens_per_second, 20);
  f.add('continued', 'compact');
  f.update({ context: context(600, null), speed: missingSpeed() }, 2);
  assert.equal(f.conversation().context.used_tokens, 600);
  assert.equal(f.conversation().context.window_tokens, 2000);
  assert.equal(f.conversation().context.used_percent, 30);
  assert.equal(f.conversation().context.stale, true);
  assert.equal(f.conversation().context.observed_at, time(2));
  assert.equal(f.conversation().speed.tokens_per_second, 20);
});

test('legacy successful compact without telemetry prevents an older count resurfacing after reload or resume', (t) => {
  const f = fixture(t);
  f.update({ context: context(), speed: speed() });
  f.add('compact', 's1', 'compact');
  f.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id='compact'").run();
  let result = f.conversation();
  assert.equal(result.context.used_tokens, null);
  assert.equal(result.context.window_tokens, 2000);
  assert.equal(result.context.reason, 'compacted');
  assert.equal(result.speed.tokens_per_second, 20);
  f.add('next', 'compact');
  result = f.conversation();
  assert.equal(result.context.used_tokens, null);
  assert.equal(result.context.reason, 'compacted');
  assert.equal(result.context.window_tokens, 2000);
  f.update({ context: context(0) }, 2);
  assert.equal(f.conversation().context.used_tokens, 0);
  assert.equal(f.conversation().context.used_percent, 0);
  assert.equal(f.conversation().context.reason, undefined);
  assert.equal(f.conversation().context.stale, false);
});

test('ordinary missing telemetry after confirmed compaction does not restore its invalidated count', (t) => {
  const f = fixture(t);
  f.update({ context: context() });
  f.update({ context: missingContext('compacted') }, 1);
  f.update({ context: missingContext() }, 2);
  assert.equal(f.get().context.used_tokens, null);
  assert.equal(f.get().context.reason, 'compacted');
  assert.equal(f.get().context.window_tokens, 2000);
});

test('Repeated partial context updates across consecutive turns retain the last known capacity', (t) => {
  const f = fixture(t);
  f.update({ context: context() });
  f.add('s2', 's1');
  f.update({ context: context(600, null) }, 1);
  assert.equal(f.conversation().context.used_percent, 30);
  f.add('s3', 's2');
  f.update({ context: context(700, null) }, 2);
  const result = f.conversation();
  assert.equal(result.context.used_tokens, 700);
  assert.equal(result.context.window_tokens, 2000);
  assert.equal(result.context.used_percent, 35);
  assert.equal(result.context.observed_at, time(2));
  assert.equal(result.context.stale, true);
});

for (const boundary of ['reset', 'fork', 'model', 'provider', 'native'] as const) {
  test(`Readings do not cross a ${boundary} continuity boundary`, (t) => {
    const f = fixture(t);
    f.update({ context: context(), speed: speed() });
    f.add('s2', 's1');
    if (boundary === 'reset')
      f.db.prepare("UPDATE conversation_turns SET context_reset=1 WHERE id='s2'").run();
    if (boundary === 'fork')
      f.db
        .prepare("UPDATE conversation_turns SET context_json=? WHERE id='s2'")
        .run(JSON.stringify({ resume_from: 's1', fork_from: { session_id: 's1' } }));
    if (boundary === 'model')
      f.db
        .prepare("UPDATE agent_sessions SET request_json=? WHERE id='s2'")
        .run(JSON.stringify({ model: 'model-b' }));
    if (boundary === 'provider')
      f.db.prepare("UPDATE agent_sessions SET provider='codex' WHERE id='s2'").run();
    if (boundary === 'native')
      f.db.prepare("UPDATE agent_sessions SET native_session_id='different' WHERE id='s2'").run();
    assert.equal(f.conversation().context.used_tokens, null);
    assert.equal(f.conversation().speed.tokens_per_second, null);
  });
}

test('DSH lifecycle telemetry reaches the backend without clearing retained context or completed speed', (t) => {
  const f = fixture(t);
  f.update({ context: context(), speed: speed() });
  let second = 1;
  const collector = new DshDashboardCollector((update) => {
    f.dashboard.observe('s1', update, time(second++));
  }, 'model-a');
  collector.beginTurn('native');
  collector.observe({
    method: 'session.event',
    params: { sessionId: 'native', event: { seq: 0, type: 'turn/start', data: { turn: 0 } } },
  });
  collector.observe({
    method: 'session.event',
    params: {
      sessionId: 'native',
      event: { seq: 1, type: 'assistant/attempt', data: { turn: 0, stream: [] } },
    },
  });
  collector.finishTurn();
  assert.equal(f.get().speed.tokens_per_second, 20);
  assert.equal(f.get().speed.stale, true);
  collector.observe({
    method: 'crossnode/dashboardContext',
    params: {
      sessionId: 'native',
      context: { used_tokens: 600, window_tokens: null, quality: 'estimated' },
    },
  });
  assert.equal(f.get().context.used_tokens, 600);
  assert.equal(f.get().context.window_tokens, 2000);
  assert.equal(f.get().context.used_percent, 30);
  assert.equal(f.get().context.stale, true);
  collector.close();
});
