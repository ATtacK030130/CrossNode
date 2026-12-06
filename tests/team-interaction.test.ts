import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JobStatus, TeamEvent } from '../packages/teams/src/contracts.ts';
import { handoffComplete, interactionForEvent } from '../packages/workbench/src/lib-team-interaction.ts';

const members = [
  { member_id: 'dragon', provider: 'codex' },
  { member_id: 'whale', provider: 'dsh' },
  { member_id: 'claude', provider: 'claude' },
];
const assignment = (from = 'dragon', to = 'whale'): TeamEvent => ({
  sequence: 10,
  team_id: 'team',
  kind: 'job.queued',
  created_at: '2026-11-01T00:00:00.000Z',
  payload: { kind: 'work', job_id: 'work', member_id: to, assigned_by: { member_id: from, job_id: 'lead-job' } },
});

test('leader assignment supports both Codex and DSH directions at a 60 percent boundary', () => {
  for (const [from, to, direction] of [
    ['dragon', 'whale', 'codex-to-dsh'],
    ['whale', 'dragon', 'dsh-to-codex'],
  ]) {
    const event = assignment(from, to);
    for (const roll of [0, 0.2, 0.599999]) {
      let draws = 0;
      const found = interactionForEvent(event, from, members, () => { draws++; return roll; });
      assert.deepEqual(found, { id: 'team:10', eventSequence: 10, teamId: 'team', jobId: 'work', from, to, direction });
      assert.equal(draws, 1);
    }
    for (const roll of [0.6, 0.8, 0.999999]) {
      let draws = 0;
      assert.equal(interactionForEvent(event, from, members, () => { draws++; return roll; }), null);
      assert.equal(draws, 1);
    }
  }
});

test('only actual leader-to-other-provider work assignments draw an interaction', () => {
  const queued = assignment();
  const invalid: TeamEvent[] = [
    { ...queued, kind: 'message.sent' },
    { ...queued, payload: { kind: 'work', job_id: 'work', member_id: 'whale' } }, // Owner/scheduler/older event.
    { ...queued, payload: { ...(queued.payload as object), kind: 'supervisor' } },
    assignment('whale', 'dragon'), // Sender is not the current lead.
    assignment('dragon', 'dragon'),
    assignment('dragon', 'claude'),
    assignment('dragon', 'missing-member'),
    { ...queued, payload: null },
    { ...queued, payload: { kind: 'work', member_id: 'whale', assigned_by: { member_id: 'dragon', job_id: 'lead-job' } } },
    { ...queued, payload: { kind: 'work', job_id: 'work', member_id: 'whale', assigned_by: { member_id: 'dragon' } } },
  ];
  for (const event of invalid) {
    assert.equal(interactionForEvent(event, 'dragon', members, () => { assert.fail('ineligible events must not draw'); }), null);
  }
  assert.equal(interactionForEvent(assignment(), 'dragon', [{ member_id: 'dragon' }, members[1]], () => { assert.fail('unknown provider'); }), null);
});

test('event identity stays distinct between assignments and teams', () => {
  const first = interactionForEvent(assignment(), 'dragon', members, () => 0)!;
  const next = interactionForEvent({ ...assignment(), sequence: 11 }, 'dragon', members, () => 0)!;
  const other = interactionForEvent({ ...assignment(), team_id: 'other' }, 'dragon', members, () => 0)!;
  assert.notEqual(first.id, next.id);
  assert.notEqual(first.id, other.id);
});

test('queued, starting and missing jobs keep the handoff pending, running and terminal jobs end it', () => {
  const interaction = interactionForEvent(assignment(), 'dragon', members, () => 0)!;
  assert.equal(handoffComplete(interaction, [], []), false);
  assert.equal(handoffComplete(interaction, [{ id: 'other-job', status: 'running' }], []), false);
  for (const status of ['queued', 'starting'] as JobStatus[]) {
    assert.equal(handoffComplete(interaction, [{ id: 'work', status }], []), false, status);
  }
  for (const status of ['running', 'succeeded', 'failed', 'cancelled', 'unknown'] as JobStatus[]) {
    assert.equal(handoffComplete(interaction, [{ id: 'work', status }], []), true, status);
  }
});

test('fresh job events finish a handoff before the slower jobs snapshot arrives', () => {
  const interaction = interactionForEvent(assignment(), 'dragon', members, () => 0)!;
  const queued = [{ id: 'work', status: 'queued' as const }];
  for (const kind of ['job.running', 'job.succeeded', 'job.failed', 'job.cancelled', 'job.unknown']) {
    const event = { ...assignment(), sequence: 11, kind, payload: { job_id: 'work' } };
    assert.equal(handoffComplete(interaction, queued, [event]), true, kind);
    assert.equal(handoffComplete(interaction, queued, [{ ...event, sequence: 9 }]), false);
    assert.equal(handoffComplete(interaction, queued, [{ ...event, team_id: 'other' }]), false);
    assert.equal(handoffComplete(interaction, queued, [{ ...event, payload: { job_id: 'other-job' } }]), false);
  }
  for (const kind of ['job.queued', 'job.starting', 'job.claim_released', 'message.sent']) {
    assert.equal(handoffComplete(interaction, queued, [{ ...assignment(), sequence: 11, kind }]), false, kind);
  }
});

test('queued cancellation ends handoff, while an unconfirmed runtime cancellation does not', () => {
  const interaction = interactionForEvent(assignment(), 'dragon', members, () => 0)!;
  const cancellation = { ...assignment(), sequence: 11, kind: 'job.cancellation_requested', payload: { job_id: 'work', runtime_confirmation_required: false } };
  assert.equal(handoffComplete(interaction, [], [cancellation]), true);
  assert.equal(handoffComplete(interaction, [], [{ ...cancellation, payload: { job_id: 'work', runtime_confirmation_required: true } }]), false);
});
