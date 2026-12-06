import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamMemberModes } from '../packages/workbench/src/lib-team-policy.ts';
import { teamInterjectionForDisplay, teamInterjectionLabel } from '../packages/workbench/src/lib-team-chat-controls.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';

test('assignment choices follow live member authorization without overwriting distinct legacy members', () => {
  const definition = {members: [
    {id: 'lead', scope: {modes: ['read']}},
    {id: 'builder', scope: {modes: ['read', 'edit']}},
  ]};
  assert.deepEqual(teamMemberModes({definition, permissions: null}, 'builder'), ['read', 'edit']);
  const current = {definition, permissions: {members: [
    {member_id: 'lead', modes: ['read', 'execute']},
    {member_id: 'builder', modes: ['read']},
  ]}};
  assert.deepEqual(teamMemberModes(current, 'lead'), ['read', 'execute']);
  assert.deepEqual(teamMemberModes(current, 'builder'), ['read']);
  assert.deepEqual(teamMemberModes(current, 'missing'), []);
});

test('follow-up labels distinguish saved, native delivery, queueing and uncertainty', () => {
  setLocale('en');
  try {
    assert.equal(teamInterjectionLabel({status: 'pending'}), 'Follow-up saved; waiting to be read');
    assert.equal(teamInterjectionLabel({status: 'pending', delivery: {status: 'accepted', delivery: 'current_turn'}}), 'Follow-up delivered to current turn');
    assert.equal(teamInterjectionLabel({status: 'confirmed', delivery: {status: 'accepted', delivery: 'current_turn'}}), 'Follow-up delivered to current turn');
    assert.equal(teamInterjectionLabel({status: 'confirmed', delivery: {status: 'accepted', delivery: 'native_queue'}}), 'Follow-up queued by Agent');
    assert.equal(teamInterjectionLabel({status: 'confirmed', delivery: {status: 'accepted', delivery: 'current_turn', reason: 'MEMBER_CONFIRMED'}}), 'Follow-up acknowledged');
    assert.equal(teamInterjectionLabel({status: 'pending', delivery: {status: 'accepted', delivery: 'native_queue'}}), 'Follow-up queued by Agent');
    assert.equal(teamInterjectionLabel({status: 'pending', delivery: {status: 'pending', delivery: 'next_turn'}}), 'Follow-up queued for a later turn');
    assert.equal(teamInterjectionLabel({status: 'pending', delivery: {status: 'accepted', delivery: 'next_turn'}}), 'Follow-up delivered to follow-up turn');
    assert.equal(teamInterjectionLabel({status: 'pending', delivery: {status: 'unknown', delivery: 'current_turn'}}), 'Follow-up receipt needs checking');
    assert.equal(teamInterjectionLabel({status: 'cancelled', delivery: {status: 'accepted', delivery: 'current_turn'}}), 'Follow-up cancelled');
  } finally { setLocale('zh-CN'); }
});

test('stale chat polling does not hide a live receipt, but later cancellation wins', () => {
  const stored = {status: 'pending' as const};
  const receipt = {status: 'pending' as const, delivery: {status: 'accepted' as const, delivery: 'current_turn' as const}};
  assert.equal(teamInterjectionForDisplay(stored, receipt), receipt);
  const projected = {...receipt};
  assert.equal(teamInterjectionForDisplay(projected, receipt), projected);
  const cancelled = {status: 'cancelled' as const};
  assert.equal(teamInterjectionForDisplay(cancelled, receipt), cancelled);
  const uncertain = {status: 'pending' as const, delivery: {status: 'unknown' as const, delivery: 'current_turn' as const}};
  assert.equal(teamInterjectionForDisplay(uncertain, receipt), uncertain);
});
