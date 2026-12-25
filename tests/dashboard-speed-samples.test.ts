import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { DashboardSnapshot, DashboardUpdate } from '../packages/contracts/src/dashboard.ts';
import { dashboardUpdateSchema } from '../packages/contracts/src/dashboard.ts';
import { ClaudeDashboardCollector } from '../packages/agent-host/src/dashboard-claude.ts';
import { DshDashboardCollector } from '../packages/agent-host/src/dashboard-dsh.ts';
import { Dashboard, joinSpeedSamples } from '../packages/coordinator/src/dashboard.ts';
import { SpeedSamples } from '../packages/agent-host/src/dashboard-speed-samples.ts';
import { mergeDashboardReading } from '../packages/workbench/src/lib-dashboard-reading.ts';
import { clawdMood, clawdRelativeSpeed, clawdStride, speedMascot } from '../packages/workbench/src/lib-clawd.ts';
import { DRAGON_GRID, dragonCycle, dragonPicture } from '../packages/workbench/src/lib-dragon-sprite.ts';

const claude = (type: string, value: Record<string, any> = {}) => ({ type, session_id: 'claude-native', ...value });
const speeds = (update: DashboardUpdate | undefined) => update?.speed?.samples?.map(sample => sample.tokens_per_second);
/** Quota and context updates interleave with speed updates; read the newest speed. */
const lastSpeed = (updates: DashboardUpdate[]) => updates.filter(update => update.speed).at(-1);

test('Claude publishes each completed model call, across tool calls and turns, in a bounded ring', () => {
  const updates: DashboardUpdate[] = [];
  let time = 0;
  const collector = new ClaudeDashboardCollector(u => updates.push(dashboardUpdateSchema.parse(u)), 'sonnet', () => time);
  const stream = (event: Record<string, any>) => collector.observe(claude('stream_event', { event }));
  const call = (id: string, start: number, stop: number, tokens: number, reason: string) => {
    time = start - 50;
    stream({ type: 'message_start', message: { id, model: 'sonnet', usage: { input_tokens: 10 } } });
    time = start;
    stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'private text' } });
    time = stop;
    stream({ type: 'message_delta', usage: { output_tokens: tokens }, delta: { stop_reason: reason } });
    stream({ type: 'message_stop' });
  };
  collector.beginTurn('claude-native');
  assert.equal(lastSpeed(updates)?.speed?.samples, undefined, 'no call has finished yet');
  call('m1', 1000, 2000, 20, 'tool_use');
  assert.deepEqual(speeds(lastSpeed(updates)), [20]);
  const before = updates.length;
  call('m2', 3000, 3500, 30, 'tool_use');
  assert.ok(updates.length > before, 'a repeated idle phase is published when it carries a new call');
  assert.deepEqual(speeds(lastSpeed(updates)), [20, 60]);
  call('m3', 4000, 6000, 40, 'end_turn');
  collector.observe(claude('result', { usage: { input_tokens: 10, output_tokens: 90 } }));
  const complete = lastSpeed(updates)!.speed!;
  assert.equal(complete.phase, 'complete');
  assert.equal(complete.tokens_per_second, 90 / 3.5, 'the turn average is unchanged by the samples');
  assert.deepEqual(complete.samples?.map(sample => sample.output_tokens), [20, 30, 40]);

  collector.beginTurn('claude-native');
  assert.deepEqual(speeds(lastSpeed(updates)), [20, 60, 20], 'the next turn keeps the recent calls');
  for (let index = 0; index < 30; index++) call(`n${index}`, 10000 + index * 1000, 10500 + index * 1000, 50, 'tool_use');
  const ring = lastSpeed(updates)!.speed!.samples!;
  assert.equal(ring.length, 24);
  assert.deepEqual(new Set(ring.map(sample => sample.tokens_per_second)), new Set([100]));
  assert.equal(JSON.stringify(updates).includes('private text'), false);
  collector.close();
});

test('DSH records each settled attempt as a call sample', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new DshDashboardCollector(u => updates.push(dashboardUpdateSchema.parse(u)), 'model-a');
  const event = (seq: number, type: string, data: object = {}) =>
    ({ method: 'session.event', params: { sessionId: 'dsh-native', event: { seq, type, data: { turn: 0, ...data } } } });
  const attempt = (first: number, end: number, output: number) => ({
    usage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: output },
    stream: [{ type: 'text-chunks', time0: first, texts: ['x'], dt: [] }, { type: 'chunk', time: end, chunk: { type: 'finish' } }],
  });
  collector.beginTurn('dsh-native');
  collector.observe(event(0, 'turn/start'));
  collector.observe(event(1, 'assistant/message', attempt(1000, 2000, 20)));
  collector.observe(event(2, 'tool/call'));
  assert.deepEqual(speeds(lastSpeed(updates)), [20]);
  collector.observe(event(3, 'assistant/message', attempt(3000, 3250, 25)));
  collector.observe(event(4, 'turn/end'));
  assert.deepEqual(speeds(lastSpeed(updates)), [20, 100]);
  collector.close();
});

test('the coordinator keeps the last turn reading through a gap while accepting newer call samples', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,node_id TEXT,provider TEXT,status TEXT,native_session_id TEXT,agent_profile_json TEXT,request_json TEXT);
    CREATE TABLE team_jobs(team_id TEXT,member_id TEXT,session_id TEXT,status TEXT,created_at TEXT);
    CREATE TABLE conversation_branch_heads(conversation_id TEXT,branch_id TEXT);
    CREATE TABLE conversation_branches(id TEXT,conversation_id TEXT,path_json TEXT);
    CREATE TABLE conversation_turns(id TEXT,conversation_id TEXT,sequence INTEGER,parent_session_id TEXT,context_reset INTEGER,context_json TEXT,kind TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)')
    .run('s1', 'p', 'local', 'codex', 'running', 'native-s1', JSON.stringify({ profile_id: 'a' }), JSON.stringify({ model: 'model-a' }));
  const service = new Dashboard(db, {
    project: () => undefined, conversation: () => { throw Error('unused'); }, teamConversation: () => { throw Error('unused'); },
    profile: () => ({ id: 'a', name: 'A', provider: 'codex', model: 'model-a' }) as any,
  });
  const at = (second: number) => new Date(Date.parse('2026-11-12T08:00:00Z') + second * 1000).toISOString();
  const observe = (second: number, speed: object) => service.observe('s1',
    { version: 1, provider: 'codex', native_session_id: 'native-s1', model: 'model-a', observed_at: at(second), speed }, at(second));
  const sample = (tokens_per_second: number) => ({ tokens_per_second, output_tokens: 100 });
  observe(0, { tokens_per_second: 50, output_tokens: 500, duration_ms: 10000, quality: 'estimated', phase: 'complete', basis: 'generation', samples: [sample(40), sample(60)] });
  observe(5, { tokens_per_second: null, output_tokens: null, duration_ms: null, quality: 'unavailable', phase: 'idle', basis: 'generation', samples: [sample(40), sample(60), sample(90)] });
  const speed = service.get({ project_id: 'p', session_id: 's1' }, Date.parse(at(6))).speed;
  assert.equal(speed.tokens_per_second, 50);
  assert.equal(speed.stale, true);
  assert.deepEqual(speed.samples?.map(item => item.tokens_per_second), [40, 60, 90]);
  observe(9, { tokens_per_second: null, output_tokens: null, duration_ms: null, quality: 'unavailable', phase: 'streaming', basis: 'generation' });
  assert.deepEqual(service.get({ project_id: 'p', session_id: 's1' }, Date.parse(at(10))).speed.samples?.length, 3,
    'an update without samples does not erase the retained ring');
  observe(11, { tokens_per_second: 55, output_tokens: 220, duration_ms: 4000, quality: 'estimated', phase: 'complete', basis: 'generation' });
  assert.equal(service.get({ project_id: 'p', session_id: 's1' }).speed.samples, undefined,
    'an old Codex worker cannot turn its single response rate into an aggregate by inheriting samples');
});

test('each call sample carries a strictly increasing completion time', () => {
  const ring = new SpeedSamples();
  ring.add(10, 1000, 5000);
  ring.add(20, 1000, 5000);
  ring.add(30, 1000, 4000);
  assert.deepEqual(ring.attach({} as any).samples?.map((sample: any) => sample.at), [5000, 5001, 5002]);
});

test('joined samples keep one history across resent rings and restarted runtimes', () => {
  const call = (at: number, tokens_per_second = at) => ({ tokens_per_second, output_tokens: 1, at });
  assert.deepEqual(joinSpeedSamples([call(1), call(2)], [call(1), call(2), call(3)])?.map(s => s.at), [1, 2, 3], 'a resent ring adds nothing');
  assert.deepEqual(joinSpeedSamples([call(1), call(2)], [call(10)])?.map(s => s.at), [1, 2, 10], 'a restarted runtime continues the curve');
  const many = Array.from({ length: 30 }, (_, index) => call(index));
  assert.deepEqual(joinSpeedSamples(many.slice(0, 20), many.slice(20))?.map(s => s.at), many.slice(6).map(s => s.at));
  assert.deepEqual(joinSpeedSamples([call(1)], undefined)?.map(s => s.at), [1]);
  const legacy = [{ tokens_per_second: 5, output_tokens: 1 }];
  assert.deepEqual(joinSpeedSamples([call(1)], legacy), legacy, 'an older runtime without times replaces as before');
});

test('a conversation keeps its speed curve across turns, runtimes and model switches', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,node_id TEXT,provider TEXT,status TEXT,native_session_id TEXT,agent_profile_json TEXT,request_json TEXT);
    CREATE TABLE team_jobs(team_id TEXT,member_id TEXT,session_id TEXT,status TEXT,created_at TEXT);
    CREATE TABLE conversation_branch_heads(conversation_id TEXT,branch_id TEXT);
    CREATE TABLE conversation_branches(id TEXT,conversation_id TEXT,path_json TEXT);
    CREATE TABLE conversation_turns(id TEXT,conversation_id TEXT,sequence INTEGER,parent_session_id TEXT,context_reset INTEGER,context_json TEXT,kind TEXT);`);
  const turn = (id: string, sequence: number, model: string) => {
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)')
      .run(id, 'p', 'local', 'claude', 'succeeded', null, JSON.stringify({ profile_id: 'a' }), JSON.stringify({ model }));
    db.prepare('INSERT INTO conversation_turns VALUES(?,?,?,?,?,?,?)').run(id, 'chat', sequence, null, 0, null, 'turn');
  };
  const service = new Dashboard(db, {
    project: () => undefined, conversation: () => { throw Error('unused'); }, teamConversation: () => { throw Error('unused'); },
    profile: () => ({ id: 'a', name: 'A', provider: 'claude', model: 'opus' }) as any,
  });
  let second = 0;
  const at = () => new Date(Date.parse('2026-11-12T08:00:00Z') + ++second * 1000).toISOString();
  const call = (time: number) => ({ tokens_per_second: time, output_tokens: 10, at: time });
  const observe = (session: string, model: string, samples?: object[]) => {
    const time = at();
    service.observe(session, { version: 1, provider: 'claude', model, observed_at: time, speed: { tokens_per_second: 50,
      output_tokens: 500, duration_ms: 10000, quality: 'estimated', phase: 'complete', basis: 'generation', ...(samples ? { samples } : {}) } }, time);
  };
  const curve = (session: string) => service.get({ project_id: 'p', session_id: session }).speed.samples?.map(s => s.at);
  turn('t1', 1, 'opus');
  observe('t1', 'opus', [call(1), call(2)]);
  // The app restarts: a new runtime's ring holds only its own calls.
  turn('t2', 2, 'opus');
  observe('t2', 'opus');
  assert.deepEqual(curve('t2'), [1, 2], 'a new turn shows the conversation curve before its first call');
  observe('t2', 'opus', [call(10)]);
  observe('t2', 'opus', [call(10), call(11)]);
  assert.deepEqual(curve('t2'), [1, 2, 10, 11]);
  turn('t3', 3, 'sonnet');
  observe('t3', 'sonnet', [call(20)]);
  assert.deepEqual(curve('t3'), [20], 'another model starts a new curve');
  assert.deepEqual(curve('t2'), [1, 2, 10, 11], 'stored turns are unchanged');
  turn('t4', 4, 'other');
  observe('t4', 'other');
  turn('t5', 5, 'sonnet');
  observe('t5', 'sonnet', [call(30)]);
  assert.deepEqual(curve('t5'), [30], 'an intervening model switch ends the curve even if that model had no samples');
});

test('the workbench merge keeps the retained turn while taking newer samples', () => {
  const base: DashboardSnapshot = {
    schema_version: 1, project_id: 'p', conversation_id: 'chat', team_conversation_id: null, session_id: 's1', agent_profile_id: 'a',
    provider: 'claude', model: 'm', revision: 1, members: [],
    context: { used_tokens: null, window_tokens: null, used_percent: null, quality: 'unavailable', observed_at: null, stale: false },
    speed: { tokens_per_second: 50, output_tokens: 500, duration_ms: 10000, quality: 'estimated', phase: 'complete', basis: 'generation',
      samples: [{ tokens_per_second: 40, output_tokens: 1 }], observed_at: '2026-11-12T08:00:00Z', stale: false },
    quota: { status: 'unavailable', windows: [], observed_at: null, stale: false, shared: false },
  };
  const gap = mergeDashboardReading(base, { ...base, speed: { ...base.speed, tokens_per_second: null, quality: 'unavailable', phase: 'idle',
    samples: [{ tokens_per_second: 40, output_tokens: 1 }, { tokens_per_second: 70, output_tokens: 1 }] } });
  assert.equal(gap.speed.tokens_per_second, 50);
  assert.equal(gap.speed.stale, true);
  assert.deepEqual(gap.speed.samples?.map(item => item.tokens_per_second), [40, 70]);
  const { samples: _ring, ...older } = base.speed;
  const fresh = mergeDashboardReading(gap, { ...base, speed: older });
  assert.deepEqual(fresh.speed.samples?.map(item => item.tokens_per_second), [40, 70], 'an older host omitting samples keeps the ring');
  const none = mergeDashboardReading(undefined, { ...base, speed: older });
  assert.equal('samples' in mergeDashboardReading(none, { ...base, speed: older }).speed, false);
});

test('Clawd paces his stride by the newest call against the recent window', () => {
  assert.equal(clawdRelativeSpeed([]), 1);
  assert.equal(clawdRelativeSpeed([80]), 1, 'one call has nothing to compare with');
  assert.equal(clawdRelativeSpeed([100, 100, 100, 130]), 130 / 107.5);
  assert.equal(clawdStride(1), 0.36);
  assert.ok(clawdStride(1.3) < clawdStride(1.1) && clawdStride(1.1) < clawdStride(1));
  assert.ok(clawdStride(0.7) > clawdStride(1));
  assert.equal(clawdStride(10), 0.14, 'very fast calls cannot blur the legs');
  assert.equal(clawdStride(0.1), 0.7, 'very slow calls still read as walking');
  assert.equal(clawdStride(Number.NaN), 0.36);
  const now = Date.parse('2026-11-12T08:00:00Z');
  assert.equal(clawdMood({ active: true, relative: 1, now }), 'run');
  assert.equal(clawdMood({ active: true, relative: 1.1, now }), 'dash');
  assert.equal(clawdMood({ active: false, relative: 2, observedAt: '2026-11-12T07:50:00Z', now }), 'idle');
  assert.equal(clawdMood({ active: false, relative: 1, observedAt: '2026-11-12T07:00:00Z', now }), 'sleep');
  assert.equal(clawdMood({ active: false, relative: 1, observedAt: null, now }), 'idle', 'no reading is not a long rest');
});

test('DeepSeek swims with the whale, Antigravity walks the prism cat, Codex flies the white dragon, Pi and ZCode run as their marks, everything else keeps Clawd', () => {
  assert.equal(speedMascot('dsh'), 'whale');
  assert.equal(speedMascot('antigravity'), 'cat');
  assert.equal(speedMascot('codex'), 'dragon');
  assert.equal(speedMascot('pi'), 'pi');
  assert.equal(speedMascot('zcode'), 'zcode');
  for (const provider of ['claude', null, undefined]) assert.equal(speedMascot(provider), 'clawd');
});

test('the white dragon redraws only when its picture changes, and flaps at the stride', () => {
  // Within one frame of the 8 s idle cycle (96 frames) and away from a blink, the picture is unchanged.
  assert.equal(dragonPicture('idle', 0.01, 0.36).key, dragonPicture('idle', 0.05, 0.36).key);
  assert.notEqual(dragonPicture('idle', 0.01, 0.36).key, dragonPicture('idle', 0.2, 0.36).key);
  // A shorter stride flaps faster: the same moment lands on a later wingbeat frame.
  assert.equal(dragonCycle('run', 0.36), 0.36 * 2.8);
  assert.ok(dragonCycle('dash', 0.36) < dragonCycle('run', 0.36));
  const grid = dragonPicture('run', 0.3, 0.36).grid();
  assert.equal(grid.length, DRAGON_GRID.height);
  assert.equal(grid[0]!.length, DRAGON_GRID.width);
  // Every mood paints something inside its 32 x 20 box.
  for (const mood of ['idle', 'run', 'dash', 'sleep'] as const) {
    const cells = dragonPicture(mood, 1, 0.36).grid().flat().filter(Boolean).length;
    assert.ok(cells > 300, `${mood} draws the dragon`);
  }
});

test('Claude publishes mid-turn average and output after settled calls and ignores unmeasured attempts', () => {
  const updates: DashboardUpdate[] = [];
  let time = 0;
  const collector = new ClaudeDashboardCollector(u => updates.push(dashboardUpdateSchema.parse(u)), 'claude-opus-5-5', () => time);
  const stream = (event: Record<string, any>) => collector.observe(claude('stream_event', { event }));
  collector.beginTurn('claude-native');
  assert.equal(lastSpeed(updates)?.speed?.tokens_per_second, null);

  // First measured call settles with tool_use: mid-turn average and output are immediately available.
  time = 100;
  stream({ type: 'message_start', message: { id: 'c1', model: 'claude-opus-5-5', usage: { input_tokens: 100 } } });
  time = 200;
  stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'a' } });
  time = 1200;
  stream({ type: 'message_delta', usage: { output_tokens: 200 }, delta: { stop_reason: 'tool_use' } });
  stream({ type: 'message_stop' });
  assert.equal(lastSpeed(updates)?.speed?.phase, 'idle');
  assert.equal(lastSpeed(updates)?.speed?.quality, 'estimated');
  assert.equal(lastSpeed(updates)?.speed?.tokens_per_second, 200);
  assert.equal(lastSpeed(updates)?.speed?.output_tokens, 200);

  // Subsequent tool_progress and next message_start preserve the running turn aggregate instead of resetting to null.
  collector.observe(claude('tool_progress', { tool_use_id: 't1' }));
  assert.equal(lastSpeed(updates)?.speed?.tokens_per_second, 200);
  assert.equal(lastSpeed(updates)?.speed?.output_tokens, 200);

  // An unmeasured call (no content_block_delta) and an unstreamed assistant frame must not wipe measured calls.
  time = 2000;
  stream({ type: 'message_start', message: { id: 'c-nodelta', model: 'claude-opus-5-5', usage: { input_tokens: 120 } } });
  assert.equal(lastSpeed(updates)?.speed?.phase, 'streaming');
  assert.equal(lastSpeed(updates)?.speed?.tokens_per_second, 200);
  assert.equal(lastSpeed(updates)?.speed?.output_tokens, 200);
  time = 2100;
  stream({ type: 'message_delta', usage: { output_tokens: 0 }, delta: { stop_reason: 'tool_use' } });
  stream({ type: 'message_stop' });
  collector.observe(claude('assistant', { message: { id: 'unstreamed', model: 'claude-opus-5-5', usage: { input_tokens: 130, output_tokens: 5 } } }));

  // Second measured call settles with non-tool_use stop_reason (e.g. pause_turn).
  time = 3000;
  stream({ type: 'message_start', message: { id: 'c2', model: 'claude-opus-5-5', usage: { input_tokens: 150 } } });
  time = 3500;
  stream({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'x' } });
  time = 4500;
  stream({ type: 'message_delta', usage: { output_tokens: 400 }, delta: { stop_reason: 'pause_turn' } });
  stream({ type: 'message_stop' });
  assert.equal(lastSpeed(updates)?.speed?.phase, 'streaming');
  assert.equal(lastSpeed(updates)?.speed?.tokens_per_second, 300);
  assert.equal(lastSpeed(updates)?.speed?.output_tokens, 600);

  // Turn completion retains the combined average and output from all measured calls.
  collector.observe(claude('result', { subtype: 'success', usage: { input_tokens: 150, output_tokens: 600 } }));
  assert.equal(lastSpeed(updates)?.speed?.phase, 'complete');
  assert.equal(lastSpeed(updates)?.speed?.tokens_per_second, 300);
  assert.equal(lastSpeed(updates)?.speed?.output_tokens, 600);
  collector.close();
});
