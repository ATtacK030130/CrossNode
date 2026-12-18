import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  audienceMembers,
  createAudienceWatch,
  finishedAudienceCalls,
  type AudienceCallRun,
  type AudienceSeatRecord,
} from '../packages/workbench/src/lib-call-audience.ts';

const seat = (id: string, profile: string, patch: Partial<AudienceSeatRecord> = {}) =>
  ({ id, agent_profile_id: profile, in_audience: true, succeeded_calls: 1, dismissed: false, ...patch }) as AudienceSeatRecord;
const run = (id: string, seatId: string, status: string, model?: string) =>
  ({ id, seat_id: seatId, status, agent_name: 'Fallback', provider: 'claude', runtime_options: model ? { model } : {} }) as unknown as AudienceCallRun;

test('working and unopened collaborators sit in the audience; dismissed ones stay out', () => {
  const profiles = [{ id: 'agent-a', name: 'A', provider: 'claude' as const }];
  const seats = [
    seat('s-running', 'agent-a', { in_audience: false, succeeded_calls: 0 }),
    seat('s-failed', 'agent-b', { in_audience: false, succeeded_calls: 0 }),
    seat('s-done', 'agent-c'),
    seat('s-dismissed', 'agent-d', { in_audience: false, dismissed: true }),
  ];
  const calls = [
    run('r1', 's-running', 'running'),
    run('r2', 's-failed', 'failed'),
    run('r3', 's-done', 'succeeded'),
    run('r4', 's-done', 'cancelled'),
    run('r5', 's-dismissed', 'succeeded'),
  ];
  const unopened = audienceMembers(seats, calls, profiles, new Set());
  assert.deepEqual(unopened.map((member) => [member.seat.id, member.unread, member.unreadFailed]), [
    ['s-running', 0, false],
    ['s-failed', 1, true],
    ['s-done', 1, false],
  ]);
  const opened = audienceMembers(seats, calls, profiles, new Set(['r2', 'r3']));
  assert.deepEqual(opened.map((member) => member.seat.id), ['s-running', 's-done']);
  assert.deepEqual(audienceMembers(seats, calls, profiles, new Set(['r2', 'r3']), 's-failed').map((member) => member.seat.id), [
    's-running',
    's-failed',
    's-done',
  ]);
  // Until the read state is known nothing is marked unread.
  assert.deepEqual(audienceMembers(seats, calls, profiles, null).map((member) => member.unread), [0, 0]);
});

test('audience lists successfully used or working, undismissed seats with live state', () => {
  const members = audienceMembers(
    [
      seat('s-opus', 'agent-opus'),
      seat('s-new', 'agent-new', { in_audience: false, succeeded_calls: 0 }),
      seat('s-gone', 'agent-gone', { in_audience: false, dismissed: true }),
      seat('s-review', 'agent-review'),
    ],
    [run('c1', 's-opus', 'succeeded', 'opus-a'), run('c2', 's-opus', 'running', 'opus-b'), run('c3', 's-review', 'succeeded')],
    [{ id: 'agent-opus', name: 'Opus', provider: 'claude' }],
  );
  assert.deepEqual(members.map((member) => member.seat.id), ['s-opus', 's-review']);
  assert.equal(members[0].unread, 0);
  assert.equal(members[0].name, 'Opus');
  assert.equal(members[0].model, 'opus-b');
  assert.equal(members[0].activeCall?.id, 'c2');
  assert.equal(members[1].name, 'Fallback');
  assert.equal(members[1].activeCall, null);
  assert.equal(members[1].lastStatus, 'succeeded');
});

test('finished calls are reported once, only when a seen-running call succeeded', () => {
  const seats = [seat('s-a', 'agent-a'), seat('s-b', 'agent-b')];
  const profiles = [
    { id: 'agent-a', name: 'A', provider: 'claude' as const },
    { id: 'agent-b', name: 'B', provider: 'dsh' as const },
  ];
  const watch = createAudienceWatch();
  const look = (calls: AudienceCallRun[]) => finishedAudienceCalls(watch, audienceMembers(seats, calls, profiles), calls);
  // A call that already finished before the first look is not news.
  assert.deepEqual(look([run('c0', 's-a', 'succeeded'), run('c1', 's-b', 'running')]), []);
  assert.deepEqual(look([run('c0', 's-a', 'succeeded'), run('c1', 's-b', 'running'), run('c2', 's-a', 'running')]), []);
  assert.deepEqual(
    look([run('c0', 's-a', 'succeeded'), run('c1', 's-b', 'failed'), run('c2', 's-a', 'succeeded')]),
    [{ seatId: 's-a', callId: 'c2' }],
  );
  assert.deepEqual(look([run('c0', 's-a', 'succeeded'), run('c1', 's-b', 'failed'), run('c2', 's-a', 'succeeded')]), []);
});

test('a seat joining the audience after its first success counts as finished', () => {
  const profiles = [
    { id: 'agent-a', name: 'A', provider: 'claude' as const },
    { id: 'agent-n', name: 'N', provider: 'dsh' as const },
  ];
  const watch = createAudienceWatch();
  const before = [seat('s-a', 'agent-a'), seat('s-n', 'agent-n', { in_audience: false, succeeded_calls: 0 })];
  const runningCalls = [run('c0', 's-a', 'succeeded'), run('c1', 's-n', 'running')];
  assert.deepEqual(finishedAudienceCalls(watch, audienceMembers(before, runningCalls, profiles), runningCalls), []);
  const after = [seat('s-a', 'agent-a'), seat('s-n', 'agent-n')];
  const doneCalls = [run('c0', 's-a', 'succeeded'), run('c1', 's-n', 'succeeded')];
  assert.deepEqual(finishedAudienceCalls(watch, audienceMembers(after, doneCalls, profiles), doneCalls), [
    { seatId: 's-n', callId: 'c1' },
  ]);
});

test('audience surfaces waitingInput and waitingApproval states from attention sets and runtime flags', () => {
  const seats = [
    seat('s-q', 'agent-q', { in_audience: false, succeeded_calls: 0 }),
    seat('s-a', 'agent-a', { in_audience: false, succeeded_calls: 0 }),
    seat('s-r', 'agent-r'),
  ];
  const calls = [
    run('c-q', 's-q', 'running'),
    run('c-a', 's-a', 'running'),
    {
      ...run('c-r', 's-r', 'running'),
      session: { runtime: { waiting_for_input: true, waiting_for_approval: false } },
    } as AudienceCallRun,
  ];
  const profiles = [
    { id: 'agent-q', name: 'Q', provider: 'claude' as const },
    { id: 'agent-a', name: 'A', provider: 'codex' as const },
    { id: 'agent-r', name: 'R', provider: 'dsh' as const },
  ];
  const members = audienceMembers(seats, calls, profiles, new Set(), null, {
    questionCallIds: new Set(['c-q']),
    approvalCallIds: new Set(['c-a']),
  });
  assert.deepEqual(
    members.map((m) => [m.seat.id, m.waitingInput, m.waitingApproval]),
    [
      ['s-q', true, false],
      ['s-a', false, true],
      ['s-r', true, false],
    ],
  );
});
