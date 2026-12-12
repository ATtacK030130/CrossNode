import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';

const execFileAsync = promisify(execFile);

function runGit(cwd: string, args: string[]) {
  return execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    windowsHide: true,
  });
}

async function initCommitRepo(root: string) {
  await runGit(root, ['init', '-b', 'main']);
  await runGit(root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(root, ['config', 'user.email', 'test@example.invalid']);
  await runGit(root, ['add', '.']);
  await runGit(root, ['commit', '-m', 'init']);
}

async function callHostTool(
  host: Host,
  bridgeConfigFile: string,
  tool: string,
  args: Record<string, unknown>,
) {
  const cfg = JSON.parse(await fs.readFile(bridgeConfigFile, 'utf8')) as {
    endpoint: string;
    token_file: string;
  };
  const token = (await fs.readFile(cfg.token_file, 'utf8')).trim();
  const res = await fetch(`${cfg.endpoint}/v1/invoke`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ protocol_version: '0.1', tool, arguments: args }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

test('bindSessionCheckoutLeaseEpoch preserves session authority, enforces LEASE_FENCED, and leaves config.grants immutable across restart', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-lease-auth-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await initCommitRepo(f.root);
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  let reopened: Host | undefined;
  t.after(async () => {
    await reopened?.close();
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const invoke = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  const wt = await invoke('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-worker-1',
    root: path.join(directory, 'wt-worker-1'),
  });

  const issued = await invoke('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-wt-1',
    checkout_id: 'wt-worker-1',
    modes: ['read', 'edit'],
    approval_tools: [],
  });

  const grant = host.config.grants.find((g) => g.id === issued.id);
  assert.ok(grant?.checkout);
  assert.equal(grant.checkout.lease_epoch, undefined);

  host.startSessionAuthority(grant.id, 'sess-wt-1');
  host.bindSessionCheckoutLeaseEpoch(grant.id, 'sess-wt-1', 1);

  // Idempotent re-bind with the same epoch succeeds; changing epoch is denied.
  host.bindSessionCheckoutLeaseEpoch(grant.id, 'sess-wt-1', 1);
  assert.throws(() => host.bindSessionCheckoutLeaseEpoch(grant.id, 'sess-wt-1', 2), {
    code: 'SCOPE_DENIED',
  });

  // Authority check and worktree tool execution succeed without SCOPE_DENIED.
  host.assertSessionAuthority(grant.id, 'sess-wt-1');
  assert.equal(grant.checkout.lease_epoch, undefined);

  const listOk = await callHostTool(host, issued.bridge_config_file, 'files_list', {});
  assert.equal(listOk.status, 200, JSON.stringify(listOk.body));

  const writeOk = await callHostTool(host, issued.bridge_config_file, 'changes_apply', {
    idempotency_key: 'wt-lease-write-1',
    files: [{ path: 'lease-check.txt', expected_hash: null, content: 'ok\n' }],
  });
  assert.equal(writeOk.status, 200, JSON.stringify(writeOk.body));

  // Advancing checkout lease epoch fences the session bound to epoch 1.
  host.checkouts.recordLeaseEpoch(wt.physical_key, 2);
  const fenced = await callHostTool(host, issued.bridge_config_file, 'files_list', {});
  assert.notEqual(fenced.status, 200);
  assert.equal(fenced.body.error.code, 'LEASE_FENCED');

  // Closing and reopening Host must succeed cleanly with zero grant-v2 hash mismatch.
  await backend.close();
  await host.close();
  reopened = await Host.open(host.config);
  assert.equal(reopened.store.revoked(grant.id), true);
});

test('Host.open skips legacy revoked or crash-marked grants with drifted lease_epoch while still rejecting tampered active grants', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-revoked-grant-open-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await initCommitRepo(f.root);
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  let reopened: Host | undefined;
  t.after(async () => {
    await reopened?.close();
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const invoke = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  await invoke('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-legacy',
    root: path.join(directory, 'wt-legacy'),
  });

  const revokedIssued = await invoke('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-legacy-revoked',
    checkout_id: 'wt-legacy',
    modes: ['read', 'edit'],
    approval_tools: [],
  });
  const activeIssued = await invoke('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-active-check',
    checkout_id: 'wt-legacy',
    modes: ['read', 'edit'],
    approval_tools: [],
  });

  // Simulate legacy pre-fix grant: bound without lease_epoch, revoked, then persisted with lease_epoch.
  host.store.revoke(revokedIssued.id, 'session_finished');
  const legacyConfig = structuredClone(host.config);
  const legacyGrant = legacyConfig.grants.find((g) => g.id === revokedIssued.id);
  assert.ok(legacyGrant?.checkout);
  legacyGrant.checkout.lease_epoch = 1;

  await backend.close();
  await host.close();

  // Reopening with the drifted revoked grant succeeds.
  reopened = await Host.open(legacyConfig);
  assert.equal(reopened.store.revoked(revokedIssued.id), true);
  await reopened.close();
  reopened = undefined;

  // Tampering with a still-active (non-revoked) grant MUST still fail with SCOPE_DENIED.
  const tamperedConfig = structuredClone(legacyConfig);
  const activeGrant = tamperedConfig.grants.find((g) => g.id === activeIssued.id);
  assert.ok(activeGrant?.checkout);
  activeGrant.checkout.lease_epoch = 99;
  await assert.rejects(() => Host.open(tamperedConfig), { code: 'SCOPE_DENIED' });
});

test('Backend.open registers host before invoking swarmService.recoverProject', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-open-recover-'));
  const f1 = await createFixture(path.join(directory, 'fixture-main'));
  const f2 = await createFixture(path.join(directory, 'fixture-second'));
  f2.config.workspace.id = 'project-second-recover';
  for (const grant of f2.config.grants) grant.workspace_id = f2.config.workspace.id;
  const host1 = await Host.open(f1.config);
  await host1.listen();
  const backend = new Backend(host1);
  t.after(async () => {
    await backend.close();
    await host1.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  // Register a second project in coordinator DB without keeping it open yet.
  backend.db
    .prepare(
      `INSERT INTO projects(id,name,config_json,created_at)
       VALUES(?,?,?,?)`,
    )
    .run(
      f2.config.workspace.id,
      'Second Project',
      JSON.stringify(f2.config),
      new Date().toISOString(),
    );

  let hostRegisteredWhenRecoverCalled = false;
  let recoveredProjectId: string | null = null;
  t.mock.method(backend.swarmService, 'recoverProject', async (projectId: string) => {
    recoveredProjectId = projectId;
    hostRegisteredWhenRecoverCalled = (backend as any).hosts.has(projectId);
    return { recovered: 0 };
  });

  const opened = await backend.open(f2.config.workspace.id);
  assert.ok(opened);
  // Allow microtask/void call to run.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(recoveredProjectId, f2.config.workspace.id);
  assert.equal(hostRegisteredWhenRecoverCalled, true);
});

test('approval-gated worktree tool succeeds after bindSessionCheckoutLeaseEpoch and fences superseded epochs', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wt-approval-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await initCommitRepo(f.root);
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const invoke = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  const wt = await invoke('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-approval',
    root: path.join(directory, 'wt-approval'),
  });

  const issued = await invoke('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-wt-approval',
    checkout_id: 'wt-approval',
    modes: ['read', 'edit'],
    permission_mode: 'ask',
    approval_tools: [],
  });

  host.startSessionAuthority(issued.id, 'sess-wt-approval');
  host.bindSessionCheckoutLeaseEpoch(issued.id, 'sess-wt-approval', 1);

  const outsidePath1 = path.join(directory, 'outside-approved-1.txt');
  const pending = await callHostTool(host, issued.bridge_config_file, 'changes_apply', {
    idempotency_key: 'wt-approved-ext-1',
    files: [{ path: outsidePath1, expected_hash: null, content: 'approved content\n' }],
  });
  assert.equal(pending.status, 200, JSON.stringify(pending.body));
  const opId = pending.body.result.data.id as string;
  assert.equal(pending.body.result.data.status, 'awaiting_approval');

  // Approving while session holds runtime-bound lease_epoch=1 must NOT fail with VERSION_CONFLICT.
  const approved = (await host.decideApproval(opId, true, 'Approve external write on worktree')) as {
    data: { status: string };
  };
  assert.equal(approved.data.status, 'succeeded');
  assert.equal(await fs.readFile(outsidePath1, 'utf8'), 'approved content\n');

  // A second pending op whose epoch is superseded before approval must still be fenced with LEASE_FENCED.
  const outsidePath2 = path.join(directory, 'outside-fenced-2.txt');
  const pending2 = await callHostTool(host, issued.bridge_config_file, 'changes_apply', {
    idempotency_key: 'wt-approved-ext-2',
    files: [{ path: outsidePath2, expected_hash: null, content: 'never\n' }],
  });
  assert.equal(pending2.body.result.data.status, 'awaiting_approval');
  const opId2 = pending2.body.result.data.id as string;
  host.endSessionAuthority(issued.id, 'sess-wt-approval');
  host.checkouts.recordLeaseEpoch(wt.physical_key, 2);
  await assert.rejects(() => host.decideApproval(opId2, true, 'Should fence'), {
    code: 'LEASE_FENCED',
  });
});

