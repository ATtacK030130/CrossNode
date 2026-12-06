import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamPermissions } from '../packages/coordinator/src/team-permissions.ts';
import type { TeamService } from '../packages/coordinator/src/team-service.ts';
import { seedLegacyApproval } from './helpers/legacy-approval.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-team-policy-repair-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const grant = f.config.grants[0];
  grant.permission_mode = 'auto';
  grant.modes = ['read', 'edit', 'execute'];
  grant.approval_tools = ['changes_apply'];
  const host = await Host.open(f.config);
  const db = new DatabaseSync(':memory:');
  const store = new TeamStore(db, { recover: false });
  const permissions = new TeamPermissions(db, { store } as unknown as TeamService, () => host);
  db.exec(
    'CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,grant_id TEXT NOT NULL,project_id TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL)',
  );
  t.after(async () => {
    await host.close();
    db.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-team-policy-repair-'));
    await fs.rm(resolved, { recursive: true });
  });
  store.create({
    id: 'team',
    project_id: f.config.workspace.id,
    task_id: 'task',
    name: 'Synthetic repair team',
    goal: 'Permission repair regression',
    supervisor_member_id: 'worker',
    members: [
      {
        id: 'worker',
        agent_profile_id: 'not-launched',
        expected_profile_revision: 1,
        role: 'tester',
        scope: {
          modes: ['read', 'execute'],
          permission_mode: 'auto',
          command_profiles: ['test'],
        },
      },
    ],
  });
  store.start('team', store.get('team').revision);
  store.enqueue(
    'team',
    store.get('team').revision,
    {
      id: 'work',
      member_id: 'worker',
      title: 'Independent check',
      prompt: 'Synthetic only',
      kind: 'work',
      access: 'execute',
    },
    { type: 'owner' },
    'enqueue-work',
  );
  store.claim('team', 'work', grant.session_id);
  store.bindSession('work', grant.session_id, grant.id);
  store.finishJob('work', 'succeeded');
  const created = '2026-10-27T15:00:00.000Z';
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?)').run(
    grant.session_id,
    grant.id,
    f.config.workspace.id,
    'succeeded',
    created,
  );
  db.prepare('INSERT INTO team_permissions VALUES(?,?,1,?)').run(
    'team',
    'full_access',
    '2026-10-27T05:00:00.000Z',
  );
  const pending = async () => {
    const value = await seedLegacyApproval(host, grant, 'commands_exec', {
        executable: process.execPath,
        args: ['--version'],
        idempotency_key: 'pending-version',
    });
    assert.equal(value.status, 'awaiting_approval');
    return value.id;
  };
  return { f, db, store, permissions, host, grant, pending };
}

test('Legacy full-access execute approvals are cancelled without approval or replay, including weak revocation, exactly once', async (t) => {
  for (const weakReason of [
    undefined,
    'session_finished',
    'session_lost',
    'host_closed',
  ] as const) {
    const f = await setup(t);
    const operationId = await f.pending();
    if (weakReason) f.host.store.revoke(f.grant.id, weakReason);
    assert.equal(f.host.store.pendingApprovals().length, 1);
    const operationCount = f.host.store.operationCount();
    let starts = 0;
    t.mock.method(f.host.commands, 'start', () => {
      starts++;
      throw new Error('Repair must never execute a command');
    });
    const repaired = await f.permissions.reconcileLegacyExecuteApprovals(f.host);
    assert.deepEqual(repaired, [
      { team_id: 'team', job_id: 'work', grant_id: f.grant.id, operation_ids: [operationId] },
    ]);
    assert.equal(f.host.store.approval(operationId)?.state, 'cancelled');
    assert.equal(f.host.store.localGet(operationId).status, 'cancelled');
    assert.equal(f.host.store.revocationReason(f.grant.id), 'permission_changed');
    assert.deepEqual(f.host.store.pendingApprovals(), []);
    assert.equal(starts, 0);
    assert.equal(f.host.store.operationCount(), operationCount);
    assert.equal(f.store.jobs('team').length, 1, 'Repair cannot requeue or resume a model task');
    assert.deepEqual(await f.permissions.reconcileLegacyExecuteApprovals(f.host), []);
  }
});

test('Auto teams and full-access policies adopted after session creation do not retire earlier requests', async (t) => {
  for (const scenario of ['auto-policy', 'later-full-policy'] as const) {
    const f = await setup(t);
    const operationId = await f.pending();
    if (scenario === 'auto-policy') f.db.prepare('UPDATE team_permissions SET mode=?').run('auto');
    else f.db.prepare('UPDATE team_permissions SET updated_at=?').run('2026-10-27T16:00:00.000Z');
    assert.deepEqual(await f.permissions.reconcileLegacyExecuteApprovals(f.host), []);
    assert.equal(f.host.store.approval(operationId)?.state, 'pending');
    assert.equal(f.host.store.revoked(f.grant.id), false);
  }
});

test('Running or unknown sessions and running or unknown jobs remain untouched by legacy cleanup', async (t) => {
  for (const [table, status] of [
    ['agent_sessions', 'running'],
    ['agent_sessions', 'unknown'],
    ['team_jobs', 'running'],
    ['team_jobs', 'unknown'],
  ] as const) {
    const f = await setup(t);
    const operationId = await f.pending();
    if (table === 'agent_sessions') f.db.prepare('UPDATE agent_sessions SET status=?').run(status);
    else f.db.prepare('UPDATE team_jobs SET status=?').run(status);
    assert.deepEqual(await f.permissions.reconcileLegacyExecuteApprovals(f.host), []);
    assert.equal(f.host.store.approval(operationId)?.state, 'pending');
    assert.equal(f.host.store.revoked(f.grant.id), false);
  }
});

test('An explicitly owner-revalidated pending command is preserved', async (t) => {
  const f = await setup(t);
  const operationId = await f.pending();
  await f.host.revalidateApproval(
    operationId,
    f.host.store.localGet(operationId).request_hash,
    f.grant.session_id,
  );
  assert.equal(f.host.store.approvalEnvelope(operationId)?.origin, 'owner_revalidated');
  assert.deepEqual(await f.permissions.reconcileLegacyExecuteApprovals(f.host), []);
  assert.equal(f.host.store.approval(operationId)?.state, 'pending');
  assert.equal(f.host.store.revoked(f.grant.id), false);
});

test('A grant with any other pending tool is preserved rather than selectively revoked', async (t) => {
  const f = await setup(t);
  const commandId = await f.pending();
  // Build a historical mixed-tool queue, then restore its original auto policy.
  // Both actions remain unexecuted; repair must leave the whole grant alone.
  f.grant.permission_mode = 'ask';
  f.host.config.grants.find((grant) => grant.id === f.grant.id)!.permission_mode = 'ask';
  const changed = await seedLegacyApproval(f.host, f.grant, 'changes_apply', {
      files: [
        {
          path: 'not-executed.txt',
          expected_hash: null,
          content: 'Never apply this during repair',
        },
      ],
      idempotency_key: 'pending-change',
  });
  f.host.config.grants.find((grant) => grant.id === f.grant.id)!.permission_mode = 'auto';
  assert.equal(changed.status, 'awaiting_approval');
  assert.deepEqual(await f.permissions.reconcileLegacyExecuteApprovals(f.host), []);
  assert.equal(f.host.store.approval(commandId)?.state, 'pending');
  assert.equal(f.host.store.approval(changed.id)?.state, 'pending');
  await assert.rejects(fs.access(path.join(f.f.root, 'not-executed.txt')), { code: 'ENOENT' });
  assert.equal(f.host.store.revoked(f.grant.id), false);
});

test('Pending approval metadata cannot cause unknown or partial operation evidence to be cancelled', async (t) => {
  for (const status of ['unknown', 'partial'] as const) {
    const f = await setup(t);
    const operationId = await f.pending();
    const evidence = { uncertain_effect: true, marker: 'PRESERVE-' + status };
    f.host.store.db
      .prepare('UPDATE operations SET status=?,result_json=? WHERE id=?')
      .run(status, JSON.stringify(evidence), operationId);
    const before = f.host.store.localGet(operationId);
    assert.equal(f.host.store.approval(operationId)?.state, 'pending');
    assert.deepEqual(await f.permissions.reconcileLegacyExecuteApprovals(f.host), []);
    assert.deepEqual(f.host.store.localGet(operationId), before);
    assert.deepEqual(f.host.store.localGet(operationId).result, evidence);
    assert.equal(f.host.store.approval(operationId)?.state, 'pending');
    assert.equal(f.host.store.revoked(f.grant.id), false);
    assert.equal(f.host.store.reconciliation(operationId), null);
    const info = (await f.host.invoke(f.f.token, {
      protocol_version: '0.1',
      tool: 'workspace_info',
      arguments: {},
    })) as { data: { recovery: { blocked: boolean } } };
    assert.equal(info.data.recovery.blocked, false);
  }
});

test('Missing approval snapshots and started or settled intent evidence are preserved for explicit reconciliation', async (t) => {
  for (const scenario of ['missing-envelope', 'intent-running', 'intent-settled'] as const) {
    const f = await setup(t);
    const operationId = await f.pending();
    if (scenario === 'missing-envelope')
      f.host.store.db.prepare('DELETE FROM approval_intents WHERE operation_id=?').run(operationId);
    else
      f.host.store.db
        .prepare('UPDATE approval_intents SET execution_state=? WHERE operation_id=?')
        .run(scenario === 'intent-running' ? 'running' : 'settled', operationId);
    const before = f.host.store.approval(operationId);
    assert.deepEqual(await f.permissions.reconcileLegacyExecuteApprovals(f.host), []);
    assert.deepEqual(f.host.store.approval(operationId), before);
    assert.equal(f.host.store.localGet(operationId).status, 'awaiting_approval');
    assert.equal(f.host.store.revoked(f.grant.id), false);
  }
});

test('Approval snapshots with a different grant, session, project or original policy cannot be treated as this bug', async (t) => {
  for (const [field, value] of [
    ['id', 'other-grant'],
    ['session_id', 'other-session'],
    ['workspace_id', 'other-project'],
    ['permission_mode', 'ask'],
  ] as const) {
    const f = await setup(t);
    const operationId = await f.pending();
    const envelope = structuredClone(f.host.store.approvalEnvelope(operationId)!);
    envelope.grant[field] = value;
    // Represents persisted inconsistent evidence, without normalizing or replacing it.
    f.host.store.db
      .prepare('UPDATE approval_intents SET envelope_json=? WHERE operation_id=?')
      .run(JSON.stringify(envelope), operationId);
    assert.deepEqual(await f.permissions.reconcileLegacyExecuteApprovals(f.host), []);
    assert.deepEqual(f.host.store.approvalEnvelope(operationId), envelope);
    assert.equal(f.host.store.approval(operationId)?.state, 'pending');
    assert.equal(f.host.store.localGet(operationId).status, 'awaiting_approval');
    assert.equal(f.host.store.revoked(f.grant.id), false);
  }
});
