import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  partitionSwarmMembers,
  type SwarmMemberTierLike,
  type SwarmWorkstreamTierRef,
} from '../packages/workbench/src/lib-swarm-core.ts';

function member(
  name: string,
  overrides: Partial<SwarmMemberTierLike> = {},
): SwarmMemberTierLike {
  return {
    name,
    role: 'worker',
    depth: 1,
    spawned_by: 'coordinator',
    member_state: 'waiting',
    checkout_id: 'primary',
    ...overrides,
  };
}

const names = (list: readonly SwarmMemberTierLike[]) => list.map((m) => m.name);

test('partitionSwarmMembers: empty workstreams treats all non-killed members as current and killed as retired', () => {
  const members = [
    member('coordinator', { role: 'coordinator', depth: 0, spawned_by: null, member_state: 'waiting_for_user' }),
    member('w1', { member_state: 'waiting' }),
    member('w2', { member_state: 'stopped' }),
    member('w-old', { member_state: 'killed' }),
  ];

  const result = partitionSwarmMembers(members, []);
  assert.deepEqual(names(result.current), ['coordinator', 'w1', 'w2']);
  assert.deepEqual(names(result.standby), []);
  assert.deepEqual(names(result.retired), ['w-old']);
});

test('partitionSwarmMembers: multi-round 3->4 splits current round, standby reusable, and retired while preserving order', () => {
  const members = [
    member('coordinator', { role: 'coordinator', depth: 0, spawned_by: null, member_state: 'waiting' }),
    member('r1-a', { member_state: 'waiting', checkout_id: 'wt-r1-a' }),
    member('r1-b', { member_state: 'stopped', checkout_id: 'wt-r1-b' }),
    member('r1-c', { member_state: 'killed', checkout_id: 'wt-r1-c' }),
    member('r2-1', { member_state: 'waiting', checkout_id: 'wt-r2-1' }),
    member('r2-2', { member_state: 'working', checkout_id: 'wt-r2-2' }),
    member('r2-3', { member_state: 'waiting', checkout_id: 'wt-r2-3' }),
    member('r2-4', { member_state: 'stopped', checkout_id: 'wt-r2-4' }),
    member('r1-d', { member_state: 'killed', checkout_id: 'primary' }),
  ];

  const workstreams: SwarmWorkstreamTierRef[] = [
    { owner: 'r2-1', checkout_id: 'wt-r2-1' },
    { owner: 'r2-2', checkout_id: 'wt-r2-2' },
    { owner: 'r2-3', checkout_id: 'primary' },
    { owner: null, checkout_id: 'wt-r2-4' },
  ];

  const result = partitionSwarmMembers(members, workstreams);
  assert.deepEqual(names(result.current), ['coordinator', 'r2-1', 'r2-2', 'r2-3', 'r2-4']);
  assert.deepEqual(names(result.standby), ['r1-a', 'r1-b']);
  assert.deepEqual(names(result.retired), ['r1-c', 'r1-d']);
});

test('partitionSwarmMembers: depth-2 helper follows its spawned_by parent regardless of array order', () => {
  const members = [
    // Helper appears BEFORE its depth-1 parent to verify two-pass resolution.
    member('helper-for-current', { depth: 2, spawned_by: 'cur-worker', member_state: 'waiting' }),
    member('helper-for-standby', { depth: 2, spawned_by: 'idle-worker', member_state: 'waiting' }),
    member('helper-for-killed', { depth: 2, spawned_by: 'dead-worker', member_state: 'waiting' }),
    member('coordinator', { role: 'coordinator', depth: 0, spawned_by: null }),
    member('cur-worker', { depth: 1, member_state: 'waiting' }),
    member('idle-worker', { depth: 1, member_state: 'waiting' }),
    member('dead-worker', { depth: 1, member_state: 'killed' }),
  ];

  const workstreams: SwarmWorkstreamTierRef[] = [{ owner: 'cur-worker', checkout_id: 'primary' }];

  const result = partitionSwarmMembers(members, workstreams);
  assert.deepEqual(names(result.current), ['helper-for-current', 'coordinator', 'cur-worker']);
  assert.deepEqual(names(result.standby), ['helper-for-standby', 'helper-for-killed', 'idle-worker']);
  assert.deepEqual(names(result.retired), ['dead-worker']);
});

test('partitionSwarmMembers: busy and issue states force unreferenced members into current', () => {
  const forcedStates = ['working', 'queued', 'spawning', 'killing', 'failed', 'unknown'] as const;
  const members = [
    member('coordinator', { role: 'coordinator', depth: 0, spawned_by: null }),
    member('ws-owner', { member_state: 'waiting' }),
    ...forcedStates.map((state) => member(`m-${state}`, { member_state: state })),
    member('m-waiting', { member_state: 'waiting' }),
    member('m-stopped', { member_state: 'stopped' }),
  ];

  const workstreams: SwarmWorkstreamTierRef[] = [{ owner: 'ws-owner' }];
  const result = partitionSwarmMembers(members, workstreams);

  assert.deepEqual(names(result.current), [
    'coordinator',
    'ws-owner',
    ...forcedStates.map((state) => `m-${state}`),
  ]);
  assert.deepEqual(names(result.standby), ['m-waiting', 'm-stopped']);
  assert.deepEqual(names(result.retired), []);
});

test('partitionSwarmMembers: primary checkout_id does not falsely match unreferenced primary workers', () => {
  const members = [
    member('coordinator', { role: 'coordinator', depth: 0, spawned_by: null, checkout_id: 'primary' }),
    member('w-active', { checkout_id: 'primary', member_state: 'waiting' }),
    member('w-old-primary', { checkout_id: 'primary', member_state: 'waiting' }),
    member('w-wt-match', { checkout_id: 'chk_wt_feature', member_state: 'waiting' }),
    member('w-wt-other', { checkout_id: 'chk_wt_old', member_state: 'waiting' }),
  ];

  const workstreams: SwarmWorkstreamTierRef[] = [
    { owner: 'w-active', checkout_id: 'primary' },
    { owner: null, checkout_id: 'chk_wt_feature' },
  ];

  const result = partitionSwarmMembers(members, workstreams);
  assert.deepEqual(names(result.current), ['coordinator', 'w-active', 'w-wt-match']);
  assert.deepEqual(names(result.standby), ['w-old-primary', 'w-wt-other']);
  assert.deepEqual(names(result.retired), []);
});

test('partitionSwarmMembers: killed members always go to retired even if referenced by workstreams', () => {
  const members = [
    member('coordinator', { role: 'coordinator', depth: 0, spawned_by: null }),
    member('killed-owner', { member_state: 'killed', checkout_id: 'chk_wt_1' }),
    member('killed-helper', { depth: 2, spawned_by: 'coordinator', member_state: 'killed' }),
    member('live-worker', { member_state: 'waiting', checkout_id: 'chk_wt_2' }),
  ];

  const workstreams: SwarmWorkstreamTierRef[] = [
    { owner: 'killed-owner', checkout_id: 'chk_wt_1' },
    { owner: 'live-worker', checkout_id: 'chk_wt_2' },
  ];

  const result = partitionSwarmMembers(members, workstreams);
  assert.deepEqual(names(result.current), ['coordinator', 'live-worker']);
  assert.deepEqual(names(result.standby), []);
  assert.deepEqual(names(result.retired), ['killed-owner', 'killed-helper']);
});
