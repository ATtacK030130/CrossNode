import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamReplyControls, unshownTeamInterjections } from '../packages/workbench/src/lib-team-chat-controls.ts';

test('queued and active team work remain stoppable through paused or needs-attention dispatch', () => {
  for (const status of ['running', 'paused', 'needs_attention', 'changes_requested']) {
    for (const jobStatus of ['queued', 'starting', 'running']) {
      const controls = teamReplyControls([{ status: 'succeeded' }, { status: jobStatus }], status);
      assert.equal(controls.replying, true, `${status}/${jobStatus}`);
      assert.equal(controls.interject, true, `${status}/${jobStatus}`);
    }
  }
});

test('a finished team has ordinary send controls and cancelling work does not reopen as an interjection', () => {
  assert.deepEqual(teamReplyControls([{ status: 'succeeded' }, { status: 'cancelled' }], 'paused'), {
    replying: false, interject: false,
  });
  assert.deepEqual(teamReplyControls([{ status: 'running' }], 'cancelled'), {
    replying: true, interject: false,
  });
  assert.deepEqual(teamReplyControls([], 'needs_attention'), { replying: false, interject: false });
});

test('accepted interjection receipts remain visible until that exact chat item arrives', () => {
  const receipt = { id: 'follow-up', text: 'Additional requirement', status: 'pending' };
  const unrelated = { interjection: { id: 'other-input' } };
  assert.deepEqual(unshownTeamInterjections([receipt], []), [receipt]);
  assert.deepEqual(unshownTeamInterjections([receipt], [unrelated]), [receipt]);
  assert.deepEqual(unshownTeamInterjections([receipt], [unrelated, { interjection: { id: receipt.id } }]), []);
  assert.equal(receipt.status, 'pending', 'showing a receipt cannot claim the Agent read it');
});
