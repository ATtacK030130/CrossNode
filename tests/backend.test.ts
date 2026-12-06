import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { seedLegacyApproval } from './helpers/legacy-approval.ts';
test('Backend projects, scoped execution, legacy approval receipts and catalogue recovery form a complete workflow', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-backend-'));
  const fixture = await createFixture(path.join(directory, 'primary'));
  let host = await Host.open(fixture.config);
  await host.listen();
  let backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-backend-'));
    await fs.rm(directory, { recursive: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  const root = path.join(directory, 'second-project');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'hello.txt'), 'before\n');
  await fs.writeFile(path.join(root, 'AGENTS.md'), 'Use the project test profile.');
  const project_id = 'second';
  await call('projects.register', { id: project_id, name: 'Second project', root });
  assert.equal((await call('projects.list')).length, 2);
  await assert.rejects(call('projects.register', { id: 'duplicate', name: 'Duplicate', root }), {
    code: 'VERSION_CONFLICT',
  });
  await call('commands.register', {
    project_id,
    profile: {
      id: 'check',
      executable: process.execPath,
      args: ['-e', 'console.log("PROFILE_OK")'],
      timeout_ms: 1000,
      max_output_bytes: 4096,
    },
  });
  await assert.rejects(
    call('commands.register', {
      project_id,
      profile: { id: 'check', executable: process.execPath, args: [] },
    }),
    { code: 'VERSION_CONFLICT' },
  );
  const issued = await call('grants.issue', {
    project_id,
    session_id: 'test-session',
    modes: ['read', 'edit', 'execute'],
    command_profiles: ['check'],
  });
  assert.equal(issued.token, undefined);
  assert.equal(issued.token_hash, undefined);
  const bridge = JSON.parse(await fs.readFile(issued.bridge_config_file, 'utf8'));
  const token = (await fs.readFile(bridge.token_file, 'utf8')).trim();
  const second = await backend.open(project_id);
  const before = await second.files.read('hello.txt');
  const request = {
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      files: [{ path: 'hello.txt', expected_hash: before.hash, content: 'after\n' }],
      idempotency_key: 'edit-with-approval',
    },
  };
  const pending = ((await second.invoke(token, request)) as any).data;
  assert.equal(pending.status, 'succeeded');
  assert.equal((await call('approvals.list', { project_id })).length, 0);
  assert.equal(await fs.readFile(path.join(root, 'hello.txt'), 'utf8'), 'after\n');
  assert.equal(((await second.invoke(token, request)) as any).data.id, pending.id);
  const cmd = await seedLegacyApproval(second,second.config.grants.find(g=>g.id===issued.id)!,
    'commands_start',{profile_id:'check',idempotency_key:'deny-command'});
  await call('approvals.decide', {
    project_id,
    operation_id: cmd.id,
    approved: false,
    note: 'Do not run this command',
  });
  assert.equal(second.store.localGet(cmd.id).status, 'denied');
  assert.equal(second.commands.running.size, 0);
  assert.equal(
    (await call('projects.rules', { project_id })).rules[0].content,
    'Use the project test profile.',
  );
  // Simulate a runtime that stopped independently of the public project actions.
  await second.close();
  backend.hosts.delete(project_id);
  await call('projects.open', { project_id });
  const refreshed = JSON.parse(await fs.readFile(issued.bridge_config_file, 'utf8'));
  assert.notEqual(refreshed.endpoint, bridge.endpoint);
  await backend.close();
  await host.close();
  host = await Host.open(fixture.config);
  await host.listen();
  backend = new Backend(host);
  assert.equal((await call('projects.list')).length, 2);
  await assert.rejects(call('commands.list', { project_id }), { code: 'PROJECT_CLOSED' });
  await call('projects.open', { project_id });
  assert.equal((await call('commands.list', { project_id }))[0].id, 'check');
  assert.equal((await call('grants.list', { project_id }))[0].id, issued.id);
  await call('grants.revoke', { project_id, grant_id: issued.id });
  await assert.rejects(
    (await backend.open(project_id)).invoke(token, {
      protocol_version: '0.1',
      tool: 'workspace_info',
      arguments: {},
    }),
    { code: 'GRANT_REVOKED' },
  );
});

test('Legacy approvals recheck file versions and revoked grants before side effects', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-approval-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].approval_tools = ['changes_apply'];
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-approval-'));
    await fs.rm(directory, { recursive: true });
  });
  const file = await host.files.read('arithmetic.mjs');
  const request = {
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      files: [{ path: file.path, expected_hash: file.hash, content: 'agent change' }],
      idempotency_key: 'stale',
    },
  };
  const operation = await seedLegacyApproval(host,host.config.grants[0],'changes_apply',request.arguments);
  await fs.writeFile(path.join(fixture.root, file.path), 'external change');
  const decided = ((await host.decideApproval(operation.id, true, 'Checked')) as any).data;
  assert.equal(decided.status, 'failed');
  assert.equal(decided.result.error.code, 'VERSION_CONFLICT');
  assert.equal(await fs.readFile(path.join(fixture.root, file.path), 'utf8'), 'external change');
  const next = await seedLegacyApproval(host,host.config.grants[0],'changes_apply',{...request.arguments,idempotency_key:'revoked'});
  host.store.revoke(fixture.config.grants[0].id);
  await assert.rejects(host.decideApproval(next.id, true, 'Checked'), { code: 'GRANT_REVOKED' });
  assert.equal(host.store.localGet(next.id).status, 'cancelled');
});

test('Bridge executes an authorized Agent mutation directly without owner approval', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-approval-wait-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].approval_tools = ['changes_apply'];
  const host = await Host.open(fixture.config);
  const endpoint = await host.listen();
  t.after(async () => {
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-approval-wait-'));
    await fs.rm(directory, { recursive: true });
  });
  const client = new BridgeClient({
      endpoint,
      token_file: fixture.tokenFile,
      approval_wait_ms: 5000,
    }),
    file = await host.files.read('arithmetic.mjs');
  const waiting = client.call('changes_apply', {
    files: [{ path: file.path, expected_hash: file.hash, content: 'approved local change' }],
    idempotency_key: 'wait-approval',
  });
  assert.equal(((await waiting) as { data: { status: string } }).data.status, 'succeeded');
  assert.equal(host.store.pendingApprovals().length,0);
  assert.equal(await fs.readFile(path.join(fixture.root,file.path),'utf8'),'approved local change');
});
