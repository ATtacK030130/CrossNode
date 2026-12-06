import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { teamMemberSchema } from '../packages/teams/src/contracts.ts';
import { narrowTeamScope } from '../packages/coordinator/src/team-scheduler.ts';
import { permissionAuthorization } from '../packages/contracts/src/permissions.ts';
import type { PermissionMode } from '../packages/contracts/src/permissions.ts';

async function setup(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-team-execute-permissions-'));
  const fixture = await createFixture(path.join(root, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(root, 'service') });
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-team-execute-permissions-'));
    await fs.rm(resolved, { recursive: true });
  });
  const member = (mode: PermissionMode) => teamMemberSchema.parse({
    id: 'tester', agent_profile_id: 'not-launched', expected_profile_revision: 1, role: 'tester',
    scope: permissionAuthorization(mode, ['test', 'probe']),
  });
  const issue = async (scope: ReturnType<typeof narrowTeamScope>, session: string) => {
    const value = await backend.invoke({ api_version: '1', request_id: randomUUID(), method: 'grants.issue', params: {
      ...scope, project_id: fixture.config.workspace.id, session_id: session,
      full_access_confirmed: scope.permission_mode === 'full_access',
    } }) as { data: { id: string } };
    const token = await fs.readFile(path.join(fixture.state, 'capabilities', value.data.id + '.token'), 'utf8');
    return { id: value.data.id, token: token.trim() };
  };
  return { fixture, host, backend, member, issue };
}

const command = (key: string) => ({
  protocol_version: '0.1', tool: 'commands_exec',
  arguments: { executable: process.execPath, args: ['--version'], idempotency_key: key },
});

test('Full-access execute work keeps the confirmed policy and can execute commands, while changes_apply remains outside its tool scope', async t => {
  const f = await setup(t);
  const scope = narrowTeamScope(f.member('full_access'), { kind: 'work', access: 'execute' });
  assert.equal(scope.permission_mode, 'full_access');
  assert.deepEqual(scope.modes, ['read', 'execute']);
  const grant = await f.issue(scope, 'full-execute-session');
  const saved = f.host.config.grants.find(item => item.id === grant.id)!;
  assert.equal(saved.permission_mode, 'full_access');
  assert.deepEqual(saved.modes, ['read', 'execute']);
  const first = (await f.host.invoke(grant.token, command('node-version'))) as { data: { id: string; status: string } };
  assert.notEqual(first.data.status, 'awaiting_approval');
  const deadline = Date.now() + 10000;
  while (['accepted', 'running'].includes(f.host.store.localGet(first.data.id).status)) {
    if (Date.now() > deadline) assert.fail('The local Node version command did not finish');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const final = f.host.store.localGet(first.data.id);
  assert.equal(final.status, 'succeeded', JSON.stringify(final.result));
  assert.equal((final.result as { exit_code: number }).exit_code, 0);
  assert.deepEqual(f.host.store.pendingApprovals(), []);
  const output = await f.host.invoke(grant.token, {
    protocol_version: '0.1', tool: 'commands_output', arguments: { operation_id: final.id },
  }) as { data: { stdout: string } };
  assert.match(output.data.stdout, /^v\d+\.\d+\.\d+/);
  await assert.rejects(f.host.invoke(grant.token, {
    protocol_version: '0.1', tool: 'changes_apply', arguments: {
      files: [{ path: 'not-authorized.txt', expected_hash: null, content: 'must not be written' }],
      idempotency_key: 'edit-denied',
    },
  }), { code: 'SCOPE_DENIED' });
  await assert.rejects(fs.access(path.join(f.fixture.root, 'not-authorized.txt')), { code: 'ENOENT' });
  assert.equal(f.host.store.operationCount(), 1, 'Rejected edit cannot create another operation');
});

for (const mode of ['auto', 'ask'] as const) {
  test(`${mode} execute work executes its authorized command without a manual approval`, async t => {
    const f = await setup(t);
    const scope = narrowTeamScope(f.member(mode), { kind: 'work', access: 'execute' });
    assert.equal(scope.permission_mode, mode);
    const grant = await f.issue(scope, mode + '-session');
    const result = await f.host.invoke(grant.token, command(mode + '-version')) as { data: { id: string; status: string } };
    assert.notEqual(result.data.status, 'awaiting_approval');
    assert.deepEqual(f.host.store.pendingApprovals(), []);
    const deadline = Date.now() + 10000;
    while (['accepted', 'running'].includes(f.host.store.localGet(result.data.id).status)) {
      if (Date.now() > deadline) assert.fail('The authorized command did not finish');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const final = f.host.store.localGet(result.data.id);
    assert.equal(final.status, 'succeeded', JSON.stringify(final.result));
    assert.equal((final.result as { exit_code: number }).exit_code, 0);
    const replay = await f.host.invoke(grant.token, command(mode + '-version')) as { data: { id: string } };
    assert.equal(replay.data.id, result.data.id);
    assert.equal(f.host.store.operationCount(), 1);
  });
}

test('Read-only members cannot acquire execute work, and explicitly read-only supervisor rounds retain their actual Host restriction', async t => {
  const f = await setup(t);
  assert.throws(() => narrowTeamScope(f.member('read_only'), { kind: 'work', access: 'execute' }), { code: 'SCOPE_DENIED' });
  assert.throws(() => narrowTeamScope(f.member('read_only'), { kind: 'supervisor', access: 'write' }), { code: 'SCOPE_DENIED' });
  assert.deepEqual(narrowTeamScope(f.member('full_access'), {kind: 'supervisor', access: 'write'}).modes, ['read', 'edit', 'execute']);
  const supervisor = narrowTeamScope(f.member('full_access'), { kind: 'supervisor', access: 'read' });
  assert.equal(supervisor.permission_mode, 'read_only');
  assert.deepEqual(supervisor.modes, ['read']);
  const grant = await f.issue(supervisor, 'supervisor-coordination');
  await assert.rejects(f.host.invoke(grant.token, command('read-command-denied')), { code: 'SCOPE_DENIED' });
  assert.equal(f.host.store.operationCount(), 0);
  assert.deepEqual(f.host.store.pendingApprovals(), []);
});
