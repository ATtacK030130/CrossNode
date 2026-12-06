import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Store, type ApprovalEnvelope } from '../packages/p0-host/src/store.ts';
import { hash } from '../packages/p0-host/src/hash.ts';

function setup(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  let order = 0;
  const pending = (tool: string, request: Record<string, unknown>, origin?: ApprovalEnvelope['origin']) => {
    const n = ++order;
    const grant = 'grant-' + n;
    const { operation } = store.create(grant, tool, 'key-' + n, request);
    const envelope: ApprovalEnvelope | undefined = origin ? {
      version: 1, request_hash: operation.request_hash,
      project: { workspace_id: 'project', node_id: 'local', root: '/fixture', root_identity: 'fixture' },
      grant: { id: grant, session_id: 'session-' + n },
      policy: { command_profile_hash: null, resource_policy_hash: null },
      created_at: '2026-11-01', origin,
    } : undefined;
    store.requestApproval(operation.id, 'policy-' + n, envelope);
    store.db.prepare('UPDATE approvals SET created_at=? WHERE operation_id=?').run(String(n).padStart(4, '0'), operation.id);
    return { operation, grant };
  };
  return { store, pending };
}

test('pending approval listing uses one query and exposes current results without rewriting state', t => {
  const { store, pending } = setup(t);
  const ids = Array.from({ length: 100 }, (_, index) => pending('commands_exec', { executable: 'fixture', args: [String(index)] }, 'agent_request').operation.id);
  const changes = store.db.prepare('SELECT total_changes() n').get()!.n;
  const prepare = t.mock.method(store.db, 'prepare');
  const first = store.pendingApprovals();
  const queries = prepare.mock.callCount();
  t.diagnostic(`100 approvals: ${queries} SQL preparations`);
  assert.equal(queries, 1);
  assert.deepEqual(first.map(row => row.operation_id), ids);
  assert.equal(store.db.prepare('SELECT total_changes() n').get()!.n, changes);
  first[0].request.args = ['caller mutation'];
  assert.deepEqual(store.pendingApprovals()[0].request.args, ['0']);
  store.db.prepare("UPDATE approvals SET state='denied' WHERE operation_id=?").run(ids[0]);
  assert.deepEqual(store.pendingApprovals().map(row => row.operation_id), ids.slice(1));
});

test('approval projection retains legacy revocation, revalidation and approved-unstarted semantics', t => {
  const { store, pending } = setup(t);
  const normal = pending('commands_exec', {}, 'agent_request');
  const legacy = pending('commands_exec', {});
  const revoked = pending('commands_exec', {}, 'agent_request');
  const revalidated = pending('commands_exec', {}, 'owner_revalidated');
  const closed = pending('commands_exec', {}, 'agent_request');
  const approved = pending('commands_exec', {}, 'agent_request');
  for (const item of [revoked, revalidated]) store.db.prepare('INSERT INTO revoked VALUES(?)').run(item.grant);
  store.revoke(closed.grant, 'host_closed');
  store.db.prepare("UPDATE approvals SET state='approved' WHERE operation_id=?").run(approved.operation.id);
  store.db.prepare("UPDATE approval_intents SET execution_state='not_started' WHERE operation_id=?").run(approved.operation.id);
  store.db.prepare("UPDATE operations SET status='accepted' WHERE id=?").run(approved.operation.id);
  const rows = store.pendingApprovals();
  assert.deepEqual(rows.map(row => row.operation_id), [normal, legacy, revoked, revalidated, closed, approved].map(item => item.operation.id));
  assert.deepEqual(rows.map(row => row.revalidation_required), [false, true, true, false, false, false]);
  assert.deepEqual(rows.map(row => row.revocation_reason), [null, null, 'legacy_unknown', 'legacy_unknown', 'host_closed', null]);
  assert.deepEqual(rows.map(row => row.source_session_id), ['session-1', null, 'session-3', 'session-4', 'session-5', 'session-6']);
  assert.deepEqual(rows.map(row => row.operation_status), ['awaiting_approval', 'awaiting_approval', 'awaiting_approval', 'awaiting_approval', 'awaiting_approval', 'accepted']);
  assert.equal(rows[5].approval_state, 'approved');
  assert.equal(rows[5].execution_state, 'not_started');
  assert.equal(rows[5].request_hash, approved.operation.request_hash);
  assert.equal(store.claimApprovedOperation(approved.operation.id), true);
  assert.equal(store.pendingApprovals().some(row => row.operation_id === approved.operation.id), false);
});

test('approval previews retain content redaction and useful review metadata', t => {
  const { store, pending } = setup(t);
  pending('browser_action', { action: 'fill', selector: '#field', value: 'PRIVATE_BROWSER_INPUT' }, 'agent_request');
  pending('agent_native_approval', { provider: 'claude', native_tool: 'Write', input: { content: 'PRIVATE_NATIVE_INPUT' } }, 'agent_request');
  pending('changes_apply', { files: [{ path: 'a.txt', expected_hash: null, content: 'PRIVATE_FILE_CONTENT' }] }, 'agent_request');
  pending('changes_apply', { files: [{ path: 'b.txt', expected_hash: 'previous', replacements: [{ old_text: 'PRIVATE_OLD', new_text: 'PRIVATE_NEW' }] }] }, 'agent_request');
  const rows = store.pendingApprovals();
  assert.deepEqual(rows[0].request, { action: 'fill', selector: '#field', value_redacted: true, value_length: 21 });
  assert.deepEqual(rows[1].request, { provider: 'claude', native_tool: 'Write', input_redacted: true });
  assert.deepEqual(rows[2].request.files, [{ path: 'a.txt', expected_hash: null, content_redacted: true, content_bytes: 20, content_hash: hash('PRIVATE_FILE_CONTENT') }]);
  assert.deepEqual(rows[3].request.files, [{ path: 'b.txt', expected_hash: 'previous', content_redacted: true, replacement_count: 1, replacements: [{ old_text_bytes: 11, old_text_hash: hash('PRIVATE_OLD'), new_text_bytes: 11, new_text_hash: hash('PRIVATE_NEW') }] }]);
  assert.ok(rows.every(row => row.content_redacted));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_BROWSER_INPUT|PRIVATE_NATIVE_INPUT|PRIVATE_FILE_CONTENT|PRIVATE_OLD|PRIVATE_NEW/);
});

test('invalid persisted approval input or envelope is still reported as an error', t => {
  const { store, pending } = setup(t);
  const { operation } = pending('commands_exec', {}, 'agent_request');
  store.db.prepare("UPDATE approval_intents SET envelope_json='{invalid' WHERE operation_id=?").run(operation.id);
  assert.throws(() => store.pendingApprovals(), SyntaxError);
  store.db.prepare("UPDATE approval_intents SET envelope_json='null' WHERE operation_id=?").run(operation.id);
  store.db.prepare("UPDATE operation_requests SET payload_json='{invalid' WHERE operation_id=?").run(operation.id);
  assert.throws(() => store.pendingApprovals(), SyntaxError);
});
