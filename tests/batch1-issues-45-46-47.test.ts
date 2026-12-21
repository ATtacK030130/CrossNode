import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countWorkstreamProgress,
  deriveSwarmIdleUnfinished,
  isCoordinatorCalmStandby,
  isSwarmRoundStandby,
  summarizeSwarmWorkstreams,
} from '../packages/workbench/src/lib-swarm-core.ts';

test('#47 countWorkstreamProgress and summarizeSwarmWorkstreams separate cancelled from done', () => {
  const workstreams = [
    { id: 'w1', title: 'A', status: 'verified' as const, owner: 'w1' },
    { id: 'w2', title: 'B', status: 'cancelled' as const, owner: 'w2' },
    { id: 'w3', title: 'C', status: 'pending' as const, owner: 'w3' },
  ];
  const progress = countWorkstreamProgress(workstreams);
  assert.equal(progress.total, 3);
  assert.equal(progress.done, 1);
  assert.equal(progress.cancelled, 1);
  assert.equal(progress.unfinished, 1);

  const summary = summarizeSwarmWorkstreams(workstreams, []);
  assert.equal(summary.total, 3);
  assert.equal(summary.done, 1);
  assert.equal(summary.cancelled, 1);
  assert.equal(summary.unfinished, 1);
});

test('#47 isSwarmRoundStandby rejects unfinished workstreams, attention blockers, and undelivered wakes', () => {
  const baseMembers = [
    { name: 'coordinator', role: 'coordinator', member_state: 'waiting_for_user', runtime_state: 'warm', pending_wake_seq: 5, delivered_seq: 5 },
    { name: 'w1', role: 'worker', member_state: 'waiting', runtime_state: 'warm', pending_wake_seq: 5, delivered_seq: 5 },
  ];

  // Unfinished workstream must NOT report round standby even if coordinator is waiting_for_user.
  assert.equal(
    isSwarmRoundStandby({
      swarm: { status: 'active', overview: { workstreams: [{ status: 'pending', owner: 'w1' }] } },
      members: baseMembers,
    }),
    false,
  );

  // Undelivered wake must NOT report round standby or calm standby.
  assert.equal(
    isSwarmRoundStandby({
      swarm: { status: 'active', overview: { workstreams: [{ status: 'verified', owner: 'w1' }] } },
      members: [
        baseMembers[0],
        { ...baseMembers[1], pending_wake_seq: 6, delivered_seq: 5 },
      ],
    }),
    false,
  );
  assert.equal(
    isCoordinatorCalmStandby(baseMembers[0], {
      swarm: { status: 'active', overview: { workstreams: [{ status: 'verified', owner: 'w1' }] } },
      members: [
        baseMembers[0],
        { ...baseMembers[1], pending_wake_seq: 6, delivered_seq: 5 },
      ],
    }),
    false,
  );

  // Budget exhaustion blocks standby.
  assert.equal(
    isSwarmRoundStandby({
      swarm: { status: 'active', overview: { workstreams: [{ status: 'verified', owner: 'w1' }] } },
      members: baseMembers,
      budget: { exhausted: true },
    }),
    false,
  );

  // All terminal (verified + cancelled) with settled members IS standby.
  assert.equal(
    isSwarmRoundStandby({
      swarm: {
        status: 'active',
        overview: { workstreams: [{ status: 'verified' }, { status: 'cancelled' }] },
      },
      members: baseMembers,
    }),
    true,
  );
});

test('#47 deriveSwarmIdleUnfinished reports settled active swarm with unfinished workstreams and stays null when busy/waking/blocked', () => {
  const settledMembers = [
    { name: 'coordinator', role: 'coordinator', member_state: 'waiting', runtime_state: 'warm', pending_wake_seq: 4, delivered_seq: 4 },
    { name: 'w1', role: 'worker', member_state: 'waiting', runtime_state: 'warm', pending_wake_seq: 4, delivered_seq: 4 },
  ];

  assert.deepEqual(
    deriveSwarmIdleUnfinished({
      swarm: {
        status: 'active',
        overview: {
          workstreams: [
            { status: 'verified', owner: 'w1' },
            { status: 'pending', owner: 'w1' },
            { status: 'blocked', owner: 'w1' },
          ],
        },
      },
      members: settledMembers,
    }),
    { count: 2, blocked: 1, review: 0, pending: 1 },
  );

  const swarm = { status: 'active', overview: { workstreams: [
    { status: 'review', owner: 'w1' }, { status: 'in_progress', owner: 'former' },
    { status: 'cancelled' }, { status: 'pending' },
  ] } };
  assert.deepEqual(deriveSwarmIdleUnfinished({ swarm, members: [
    ...settledMembers, { name: 'former', member_state: 'killed' },
  ] }), { count: 3, blocked: 1, review: 1, pending: 1 });
  assert.equal(deriveSwarmIdleUnfinished({ swarm, members: [] }), null);
  for (const runtime_state of ['active', 'reconnecting']) {
    assert.equal(deriveSwarmIdleUnfinished({ swarm, members: [{ ...settledMembers[0], runtime_state }] }), null);
  }
  for (const member_state of ['queued', 'spawning', 'killing', 'unknown', 'failed']) {
    assert.equal(deriveSwarmIdleUnfinished({ swarm, members: [{ ...settledMembers[0], member_state }] }), null);
  }
  for (const status of ['paused', 'completed', 'needs_attention']) {
    assert.equal(deriveSwarmIdleUnfinished({ swarm: { ...swarm, status }, members: settledMembers }), null);
  }

  // Active worker -> null
  assert.equal(
    deriveSwarmIdleUnfinished({
      swarm: { status: 'active', overview: { workstreams: [{ status: 'pending', owner: 'w1' }] } },
      members: [settledMembers[0], { ...settledMembers[1], member_state: 'working' }],
    }),
    null,
  );

  // Pending wake -> null
  assert.equal(
    deriveSwarmIdleUnfinished({
      swarm: { status: 'active', overview: { workstreams: [{ status: 'pending', owner: 'w1' }] } },
      members: [settledMembers[0], { ...settledMembers[1], pending_wake_seq: 5, delivered_seq: 4 }],
    }),
    null,
  );

  // Budget exhausted -> null (higher-priority attention state takes precedence)
  assert.equal(
    deriveSwarmIdleUnfinished({
      swarm: { status: 'active', overview: { workstreams: [{ status: 'pending', owner: 'w1' }] } },
      members: settledMembers,
      budget: { exhausted: true },
    }),
    null,
  );
});
