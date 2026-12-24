import { test } from 'node:test';
import assert from 'node:assert/strict';
import { swarmSubagentFixture } from './helpers/swarm-subagents.ts';

const running = { provider: 'claude' as const, status: 'running' as const, can_stop: true };

test('a Swarm lists its workers\' subagents by member and turn, without the coordinator\'s or another Swarm\'s', t => {
  const f = swarmSubagentFixture(t);
  f.turn('a1', 'worker-a');
  f.turn('a2', 'worker-a');
  f.turn('b1', 'worker-b');
  f.turn('c1', 'coordinator', { conversation: 'host-chat' });
  f.turn('x1', 'worker-a', { swarm: 'sw_2' });
  f.service.update('a1', { provider: 'claude', native_id: 'done', status: 'completed' });
  f.service.update('a1', { provider: 'claude', native_id: 'bad', status: 'failed' });
  f.service.update('a2', { ...running, native_id: 'live' });
  f.service.update('a2', { provider: 'claude', native_id: 'ask', status: 'waiting_input' });
  f.service.update('b1', { ...running, native_id: 'live' });
  f.service.update('c1', { ...running, native_id: 'lead' });
  f.service.update('x1', { ...running, native_id: 'other' });

  const overview = f.service.swarmOverview({ project_id: 'p1', swarm_id: 'sw_1' });
  assert.deepEqual(overview.turns, [
    { member_name: 'worker-a', session_id: 'a1', total: 2, running: 0, failed: 1, unknown: 0, issue: 1 },
    { member_name: 'worker-a', session_id: 'a2', total: 2, running: 2, failed: 0, unknown: 0, issue: 1 },
    { member_name: 'worker-b', session_id: 'b1', total: 1, running: 1, failed: 0, unknown: 0, issue: 0 },
  ]);
  assert.deepEqual(overview.members.map(item => [item.member_name, item.running, item.recent.map(record => record.native_id)]),
    [['worker-a', 2, ['ask', 'live']], ['worker-b', 1, ['live']]]);
  assert.deepEqual(f.service.swarmOverview({ project_id: 'p2', swarm_id: 'sw_1' }), { turns: [], members: [] });
  assert.deepEqual(f.service.swarmMember('a2'), { swarm_id: 'sw_1', member_id: 'mem_worker-a', member_name: 'worker-a' });
});

test('a turn with very many subagents sends counts for all and rows only for the first few', t => {
  const f = swarmSubagentFixture(t);
  f.turn('a1', 'worker-a');
  for (let index = 0; index < 1200; index++)
    f.service.update('a1', { ...running, native_id: 'n' + index, started_at: new Date(1e12 + index * 1000).toISOString() });
  f.service.update('a1', { provider: 'claude', native_id: 'n700', status: 'failed' });
  f.service.update('a1', { provider: 'claude', native_id: 'n800', status: 'completed' });

  const overview = f.service.swarmOverview({ project_id: 'p1', swarm_id: 'sw_1' });
  assert.equal(overview.members[0]!.running, 1198);
  assert.deepEqual(overview.members[0]!.recent.map(item => item.native_id), ['n1199', 'n1198', 'n1197', 'n1196', 'n1195']);

  const read = (filter?: 'all' | 'running' | 'issue', limit?: number) =>
    f.service.turn({ project_id: 'p1', session_id: 'a1', ...(filter ? { filter } : {}), ...(limit ? { limit } : {}) });
  const first = read();
  assert.deepEqual(first.counts, { total: 1200, running: 1198, failed: 1, unknown: 0, issue: 1 });
  assert.deepEqual(first.records.map(item => item.native_id), ['n700', 'n0', 'n1', 'n2', 'n3'], 'trouble first, then running');
  assert.equal(read('running', 50).records.length, 50);
  assert.equal(read('running', 50).matching, 1198);
  assert.deepEqual(read('issue').records.map(item => item.native_id), ['n700']);
  assert.equal(f.service.turn({ project_id: 'p2', session_id: 'a1' }).counts.total, 0, 'another project sees nothing');

  f.turn('a2', 'worker-a');
  for (let index = 0; index < 6; index++) f.service.update('a2', { ...running, native_id: 'm' + index });
  assert.equal(f.service.turn({ project_id: 'p1', session_id: 'a2' }).records.length, 6, 'one leftover is shown instead of offered');
});

test('a subagent a worker continues in a later turn stays one record, and never joins another member\'s', t => {
  const f = swarmSubagentFixture(t);
  f.turn('a1', 'worker-a');
  f.turn('a2', 'worker-a');
  f.turn('b1', 'worker-b');
  const update = { provider: 'claude' as const, native_id: 'child', root_native_id: 'root', aliases: ['toolu_1'], title: '查找调用' };
  f.service.update('a1', { ...update, attempt_id: 't1', status: 'completed' });
  f.service.update('a2', { ...update, attempt_id: 't2', status: 'running', can_stop: true });
  f.service.update('b1', { ...update, attempt_id: 't3', status: 'running' });

  const [own, others] = ['worker-a', 'worker-b'].map(name =>
    f.service.swarmOverview({ project_id: 'p1', swarm_id: 'sw_1' }).turns.filter(turn => turn.member_name === name));
  assert.deepEqual(own!.map(turn => [turn.session_id, turn.total]), [['a2', 1]], 'counted only in its latest turn');
  assert.deepEqual(others!.map(turn => [turn.session_id, turn.total]), [['b1', 1]]);
  const now = f.service.turn({ project_id: 'p1', session_id: 'a2' });
  assert.equal(now.records[0]!.attempt_seq, 2);
  assert.deepEqual(now.launched, [{ subagent_id: now.records[0]!.id, launch_ids: ['child', 'toolu_1'], here: true }]);
  const before = f.service.turn({ project_id: 'p1', session_id: 'a1' });
  assert.equal(before.counts.total, 0);
  assert.deepEqual(before.launched, [{ ...now.launched[0], here: false }], 'the launching operation still leads to it');
  assert.equal(f.service.get({ project_id: 'p1', subagent_id: now.records[0]!.id }).attempts.length, 2);

  // A resumed worker is told which subagents it already has; another member resuming is not.
  assert.deepEqual(f.service.listForNativeRoot('p1', 'root', { conversation_id: 'conv_worker-a' }).map(item => item.attempt_id), ['t2']);
  assert.deepEqual(f.service.listForNativeRoot('p1', 'root', { conversation_id: 'conv_worker-b' }).map(item => item.attempt_id), ['t3']);
  assert.deepEqual(f.service.listForNativeRoot('p1', 'other-root', { conversation_id: 'conv_worker-a' }), []);
});

test('one subagent is read with everything above and below it', t => {
  const f = swarmSubagentFixture(t);
  f.turn('a1', 'worker-a');
  const add = (native_id: string, parent_native_id: string | null, aliases: string[] = []) =>
    f.service.update('a1', { ...running, native_id, parent_native_id, aliases });
  add('top', 'root', ['call-top']);
  add('middle', 'call-top');
  add('leaf', 'middle');
  add('leaf-2', 'middle');
  add('apart', 'root');
  const id = f.service.list({ project_id: 'p1' }).find(item => item.native_id === 'middle')!.id;
  assert.deepEqual(f.service.family({ project_id: 'p1', subagent_id: id }).map(item => item.native_id), ['middle', 'top', 'leaf', 'leaf-2']);
  assert.throws(() => f.service.family({ project_id: 'p2', subagent_id: id }), { code: 'NOT_FOUND' });
});

test('stopping one worker subagent addresses its own turn only', async t => {
  const f = swarmSubagentFixture(t);
  f.turn('a1', 'worker-a');
  f.turn('b1', 'worker-b');
  f.service.update('a1', { ...running, native_id: 'one' });
  f.service.update('a1', { ...running, native_id: 'two' });
  f.service.update('b1', { ...running, native_id: 'one' });
  const target = f.service.turn({ project_id: 'p1', session_id: 'a1' }).records.find(item => item.native_id === 'one')!;
  assert.equal((await f.service.stop({ project_id: 'p1', subagent_id: target.id, attempt_seq: 1 }, 'request')).status, 'accepted');
  assert.deepEqual(f.stops, ['a1/one']);
});
