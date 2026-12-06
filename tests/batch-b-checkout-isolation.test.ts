import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';
import type { ApprovalEnvelope } from '../packages/p0-host/src/store.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';
import { resolveTerminalTargets } from '../packages/coordinator/src/terminal-targets.ts';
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
  await runGit(root, ['config', 'user.name', 'Crossnode BatchB']);
  await runGit(root, ['config', 'user.email', 'batch-b@example.invalid']);
}

async function callHostTool(
  host: Host,
  bridgeConfigFile: string,
  tool: string,
  args: Record<string, unknown>,
) {
  const bridge = JSON.parse(await fs.readFile(bridgeConfigFile, 'utf8')) as {
    endpoint: string;
    token_file: string;
  };
  const token = (await fs.readFile(bridge.token_file, 'utf8')).trim();
  const res = await fetch(`${bridge.endpoint}/v1/invoke`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ protocol_version: '0.1', tool, arguments: args }),
  });
  const body = (await res.json()) as Record<string, any>;
  return { status: res.status, body: body.ok ? (body.result as Record<string, any>) : body };
}

test('Batch B1: Dual-worktree true parallel same-file edits, parallel commands, and checkout-scoped changes_restore', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batchb-parallel-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.mkdir(path.join(f.root, 'src'), { recursive: true });
  await fs.writeFile(path.join(f.root, 'src', 'app.ts'), 'export const version = "primary";\n', 'utf8');
  await initCommitRepo(f.root);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'initial commit']);

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  // Register a node command that sleeps 150ms and prints its cwd to prove true parallel execution
  await call('commands.register', {
    project_id: 'p0-workspace',
    profile: {
      id: 'print-cwd',
      executable: process.execPath,
      args: ['-e', 'setTimeout(() => { console.log("CWD=" + process.cwd()); }, 150);'],
      timeout_ms: 10000,
      max_output_bytes: 65536,
    },
  });

  const wtA = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-a',
    root: path.join(directory, 'wt-a'),
    branch: 'feat/alpha',
  });
  const wtB = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-b',
    root: path.join(directory, 'wt-b'),
    create_branch: true,
  });
  assert.equal(wtA.branch_ref, 'refs/heads/feat/alpha');
  assert.match(wtB.branch_ref, /^refs\/heads\/crossnode\/wt-b-/);

  const grantA = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-a',
    checkout_id: 'wt-a',
    modes: ['read', 'edit', 'execute'],
    command_profiles: ['print-cwd'],
    approval_tools: [],
  });
  const grantB = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-b',
    checkout_id: 'wt-b',
    modes: ['read', 'edit', 'execute'],
    command_profiles: ['print-cwd'],
    approval_tools: [],
  });
  assert.equal(grantA.checkout_id, 'wt-a');
  assert.equal(grantB.checkout_id, 'wt-b');

  // Read hashes in parallel from both worktrees
  const [readA, readB] = await Promise.all([
    callHostTool(host, grantA.bridge_config_file, 'files_read', { paths: ['src/app.ts'] }),
    callHostTool(host, grantB.bridge_config_file, 'files_read', { paths: ['src/app.ts'] }),
  ]);
  assert.equal(readA.status, 200);
  assert.equal(readB.status, 200);
  const hashA = readA.body.data.files[0].hash;
  const hashB = readB.body.data.files[0].hash;

  // Edit the EXACT SAME relative file concurrently in both worktrees
  const [applyA, applyB] = await Promise.all([
    callHostTool(host, grantA.bridge_config_file, 'changes_apply', {
      idempotency_key: 'edit-a-1',
      files: [{ path: 'src/app.ts', expected_hash: hashA, content: 'export const version = "from-A";\n' }],
    }),
    callHostTool(host, grantB.bridge_config_file, 'changes_apply', {
      idempotency_key: 'edit-b-1',
      files: [{ path: 'src/app.ts', expected_hash: hashB, content: 'export const version = "from-B";\n' }],
    }),
  ]);
  assert.equal(applyA.status, 200, JSON.stringify(applyA.body));
  assert.equal(applyB.status, 200, JSON.stringify(applyB.body));

  // Verify isolation on disk
  assert.equal(await fs.readFile(path.join(f.root, 'src', 'app.ts'), 'utf8'), 'export const version = "primary";\n');
  assert.equal(await fs.readFile(path.join(wtA.code_root, 'src', 'app.ts'), 'utf8'), 'export const version = "from-A";\n');
  assert.equal(await fs.readFile(path.join(wtB.code_root, 'src', 'app.ts'), 'utf8'), 'export const version = "from-B";\n');

  // Start commands concurrently on BOTH worktrees without BUSY
  const [cmdA, cmdB] = await Promise.all([
    callHostTool(host, grantA.bridge_config_file, 'commands_start', {
      profile_id: 'print-cwd',
      idempotency_key: 'cmd-a-1',
    }),
    callHostTool(host, grantB.bridge_config_file, 'commands_start', {
      profile_id: 'print-cwd',
      idempotency_key: 'cmd-b-1',
    }),
  ]);
  assert.equal(cmdA.status, 200, JSON.stringify(cmdA.body));
  assert.equal(cmdB.status, 200, JSON.stringify(cmdB.body));
  const opA = cmdA.body.data.id as string;
  const opB = cmdB.body.data.id as string;
  await Promise.all([host.commands.running.get(opA)?.done, host.commands.running.get(opB)?.done]);

  const [outA, outB] = await Promise.all([
    callHostTool(host, grantA.bridge_config_file, 'commands_output', { operation_id: opA }),
    callHostTool(host, grantB.bridge_config_file, 'commands_output', { operation_id: opB }),
  ]);
  assert.ok(outA.body.data.stdout.includes(await fs.realpath(wtA.code_root)), `wtA cwd mismatch: ${outA.body.data.stdout}`);
  assert.ok(outB.body.data.stdout.includes(await fs.realpath(wtB.code_root)), `wtB cwd mismatch: ${outB.body.data.stdout}`);

  // Cross-checkout restore must be rejected
  const crossRestore = await callHostTool(host, grantB.bridge_config_file, 'changes_restore', {
    operation_id: applyA.body.data.id,
    idempotency_key: 'cross-restore-attempt',
  });
  assert.notEqual(crossRestore.status, 200);

  // Same-checkout restore on wt-a restores only wt-a, leaving wt-b and primary untouched
  const restoreA = await callHostTool(host, grantA.bridge_config_file, 'changes_restore', {
    operation_id: applyA.body.data.id,
    idempotency_key: 'restore-a-1',
  });
  assert.equal(restoreA.status, 200, JSON.stringify(restoreA.body));
  assert.equal(await fs.readFile(path.join(wtA.code_root, 'src', 'app.ts'), 'utf8'), 'export const version = "primary";\n');
  assert.equal(await fs.readFile(path.join(wtB.code_root, 'src', 'app.ts'), 'utf8'), 'export const version = "from-B";\n');

  // Verify workspace_info reports each grant's exact bound checkout
  const infoA = await callHostTool(host, grantA.bridge_config_file, 'workspace_info', {});
  assert.equal(infoA.status, 200);
  assert.equal(infoA.body.data.checkout_id, 'wt-a');
  assert.equal(infoA.body.data.checkout_kind, 'managed_worktree');
  assert.equal(infoA.body.data.checkout_generation, 1);
});

test('Batch B2: Cross-checkout approval defense, missing worktree NEVER falls back to primary, and rebind generation fencing', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batchb-defense-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'guarded.txt'), 'primary-safe\n', 'utf8');
  await initCommitRepo(f.root);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'initial']);

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  const wtA = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-gone',
    root: path.join(directory, 'wt-gone'),
  });
  const wtB = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-rebind',
    root: path.join(directory, 'wt-rebind'),
  });

  // Issue grant requiring approval for changes_apply on wt-gone
  const grantGone = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-gone',
    checkout_id: 'wt-gone',
    modes: ['read', 'edit'],
    approval_tools: ['changes_apply'],
  });
  const readRes = await callHostTool(host, grantGone.bridge_config_file, 'files_read', {
    paths: ['guarded.txt'],
  });
  assert.equal(readRes.status, 200);
  const fileHash = readRes.body.data.files[0].hash;

  // Create pending ApprovalEnvelope v2 bound to wt-gone (generation 1)
  const grantObj = host.config.grants.find((g) => g.id === grantGone.id)!;
  const ctxGone = await host.checkouts.resolveContext(grantObj);
  const editArgs = {
    idempotency_key: 'pending-gone-edit',
    files: [{ path: 'guarded.txt', expected_hash: fileHash, content: 'mutated-by-agent\n' }],
  };
  const pendingRec = host.store.create(
    grantObj.id,
    'changes_apply',
    'pending-gone-edit',
    editArgs,
    editArgs,
    undefined,
    { id: ctxGone.checkout_id, generation: ctxGone.checkout_generation },
  );
  const envelope = (
    host as unknown as {
      approvalEnvelope: (
        ctx: typeof ctxGone,
        id: string,
        args: Record<string, unknown>,
        tool: string,
        origin: 'agent_request',
      ) => ApprovalEnvelope;
    }
  ).approvalEnvelope(ctxGone, pendingRec.operation.id, editArgs, 'changes_apply', 'agent_request');
  assert.equal(envelope.version, 2);
  assert.equal(envelope.checkout?.id, 'wt-gone');
  assert.equal(envelope.checkout?.generation, 1);
  host.store.requestApproval(pendingRec.operation.id, hash(canonical(envelope)), envelope);
  const opId = pendingRec.operation.id;
  const opRecord = host.store.localGet(opId);
  assert.equal(opRecord.status, 'awaiting_approval');
  assert.equal(opRecord.checkout_id, 'wt-gone');
  assert.equal(opRecord.checkout_generation, 1);

  // Externally delete wt-gone directory on disk!
  await fs.rm(wtA.code_root, { recursive: true, force: true });

  // Reading via grantGone MUST fail with CHECKOUT_UNAVAILABLE (never fall back to primary!)
  const readAfterDelete = await callHostTool(host, grantGone.bridge_config_file, 'files_read', {
    paths: ['guarded.txt'],
  });
  assert.notEqual(readAfterDelete.status, 200);
  assert.equal(readAfterDelete.body.error.code, 'CHECKOUT_UNAVAILABLE');

  // Approving the pending edit MUST fail and MUST NOT write primary!
  await assert.rejects(
    call('approvals.decide', {
      project_id: 'p0-workspace',
      operation_id: opId,
      approved: true,
      note: 'approve after delete',
    }),
    (err: any) => ['CHECKOUT_UNAVAILABLE', 'CHECKOUT_MOVED', 'VERSION_CONFLICT'].includes(err.code),
  );
  assert.equal(await fs.readFile(path.join(f.root, 'guarded.txt'), 'utf8'), 'primary-safe\n');

  // Rebind generation fencing on wt-rebind
  const grantRebindOld = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-rebind-old',
    checkout_id: 'wt-rebind',
    modes: ['read'],
    approval_tools: [],
  });
  const rebound = await call('workspaces.rebind', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-rebind',
  });
  assert.equal(rebound.generation, 2);
  assert.equal(rebound.id, wtB.id);

  // Stale generation-1 grant is now rejected with CHECKOUT_MOVED
  const staleRead = await callHostTool(host, grantRebindOld.bridge_config_file, 'files_read', {
    paths: ['guarded.txt'],
  });
  assert.notEqual(staleRead.status, 200);
  assert.equal(staleRead.body.error.code, 'CHECKOUT_MOVED');
});

test('Batch B3: CheckoutLeases monotonic epoch fencing, 3-proof draining, AB-BA deadlock-free multi-acquire, and Scheduler Zero Hold-and-Wait', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const leases = new CheckoutLeases(db);
  const scheduler = new ExecutionScheduler(db);
  t.after(() => scheduler.close());

  // 1. Monotonic lease epochs + 3-proof draining release
  const acq1 = leases.tryAcquire({
    physical_checkout_key: 'phys:wt-a',
    project_id: 'proj-1',
    checkout_id: 'wt-a',
    checkout_generation: 1,
    owner_kind: 'session',
    owner_id: 'sess-1',
  });
  assert.equal(acq1.ok, true);
  if (!acq1.ok) throw new Error('expected ok');
  assert.equal(acq1.lease.lease_epoch, 1);

  const blocked = leases.tryAcquire({
    physical_checkout_key: 'phys:wt-a',
    project_id: 'proj-1',
    checkout_id: 'wt-a',
    checkout_generation: 1,
    owner_kind: 'session',
    owner_id: 'sess-2',
  });
  assert.equal(blocked.ok, false);
  if (blocked.ok) throw new Error('expected blocked');
  assert.equal(blocked.reason, 'CHECKOUT_WRITE_LEASE_BUSY');

  // Missing proof keeps lease in draining state and blocks new writers
  const partialRelease = leases.completeRelease('phys:wt-a', 'sess-1', {
    grant_revoked: true,
    host_quiescent: true,
    worker_stopped_or_reconciled: false,
  });
  assert.equal(partialRelease.released, false);
  if (partialRelease.released) throw new Error('expected draining');
  assert.equal(partialRelease.lease?.state, 'draining');
  assert.deepEqual(partialRelease.missing_proofs, ['worker_stopped_or_reconciled']);

  const blockedDraining = leases.tryAcquire({
    physical_checkout_key: 'phys:wt-a',
    project_id: 'proj-1',
    checkout_id: 'wt-a',
    checkout_generation: 1,
    owner_kind: 'session',
    owner_id: 'sess-2',
  });
  assert.equal(blockedDraining.ok, false);
  if (blockedDraining.ok) throw new Error('expected blocked while draining');
  assert.equal(blockedDraining.reason, 'CHECKOUT_LEASE_DRAINING');

  // All 3 proofs satisfied -> releases cleanly; next acquire gets epoch 2
  const fullRelease = leases.completeRelease('phys:wt-a', 'sess-1', {
    grant_revoked: true,
    host_quiescent: true,
    worker_stopped_or_reconciled: true,
  });
  assert.equal(fullRelease.released, true);

  const acq2 = leases.tryAcquire({
    physical_checkout_key: 'phys:wt-a',
    project_id: 'proj-1',
    checkout_id: 'wt-a',
    checkout_generation: 1,
    owner_kind: 'session',
    owner_id: 'sess-2',
  });
  assert.equal(acq2.ok, true);
  if (!acq2.ok) throw new Error('expected ok');
  assert.equal(acq2.lease.lease_epoch, 2);

  // 2. AB-BA deadlock-free tryAcquireMultiple (canonical ascending order + zero partial locks)
  const multiBlocked = leases.tryAcquireMultiple([
    {
      physical_checkout_key: 'phys:wt-b',
      project_id: 'proj-1',
      checkout_id: 'wt-b',
      checkout_generation: 1,
      owner_kind: 'integration',
      owner_id: 'int-1',
    },
    {
      physical_checkout_key: 'phys:wt-a',
      project_id: 'proj-1',
      checkout_id: 'wt-a',
      checkout_generation: 1,
      owner_kind: 'integration',
      owner_id: 'int-1',
    },
  ]);
  assert.equal(multiBlocked.ok, false);
  // Zero partial lock left on phys:wt-b!
  assert.equal(leases.byPhysicalKey('phys:wt-b'), null);

  // Release sess-2, now multiAcquire succeeds in canonical ascending key order
  leases.completeRelease('phys:wt-a', 'sess-2', {
    grant_revoked: true,
    host_quiescent: true,
    worker_stopped_or_reconciled: true,
  });
  const multiOk = leases.tryAcquireMultiple([
    {
      physical_checkout_key: 'phys:wt-b',
      project_id: 'proj-1',
      checkout_id: 'wt-b',
      checkout_generation: 1,
      owner_kind: 'integration',
      owner_id: 'int-1',
    },
    {
      physical_checkout_key: 'phys:wt-a',
      project_id: 'proj-1',
      checkout_id: 'wt-a',
      checkout_generation: 1,
      owner_kind: 'integration',
      owner_id: 'int-1',
    },
  ]);
  assert.equal(multiOk.ok, true);
  if (!multiOk.ok) throw new Error('expected multiOk');
  assert.deepEqual(
    multiOk.leases.map((l) => l.physical_checkout_key),
    ['phys:wt-a', 'phys:wt-b'],
  );
  // Clean up both
  leases.forceReleaseByOwnerReconcile('proj-1', 'wt-a', 'test cleanup');
  leases.forceReleaseByOwnerReconcile('proj-1', 'wt-b', 'test cleanup');

  // 3. ExecutionScheduler Zero Hold-and-Wait:
  // A1 holds write lease on wt-a -> A2 queues on wt-a -> B1 on wt-b MUST admit immediately!
  const abort = new AbortController();
  const releaseA1 = await scheduler.acquire(
    {
      id: 'sess-a1',
      project_id: 'proj-1',
      node_id: 'local',
      provider: 'claude',
      runtime: 'claude:dir-a1',
      checkout_physical_key: 'phys:wt-a',
      checkout_access: 'write',
      tryClaimCheckoutLease: () => {
        const res = leases.tryAcquire({
          physical_checkout_key: 'phys:wt-a',
          project_id: 'proj-1',
          checkout_id: 'wt-a',
          checkout_generation: 1,
          owner_kind: 'session',
          owner_id: 'sess-a1',
        });
        return res.ok
          ? { ok: true, lease_epoch: res.lease.lease_epoch }
          : { ok: false, reason: res.reason, source: 'checkout_write_lease' };
      },
    },
    abort.signal,
  );

  let a2WaitReason = '';
  let a2Admitted = false;
  const a2Promise = scheduler
    .acquire(
      {
        id: 'sess-a2',
        project_id: 'proj-1',
        node_id: 'local',
        provider: 'claude',
        runtime: 'claude:dir-a2',
        checkout_physical_key: 'phys:wt-a',
        checkout_access: 'write',
        tryClaimCheckoutLease: () => {
          const res = leases.tryAcquire({
            physical_checkout_key: 'phys:wt-a',
            project_id: 'proj-1',
            checkout_id: 'wt-a',
            checkout_generation: 1,
            owner_kind: 'session',
            owner_id: 'sess-a2',
          });
          return res.ok
            ? { ok: true, lease_epoch: res.lease.lease_epoch }
            : { ok: false, reason: res.reason, source: 'checkout_write_lease' };
        },
      },
      abort.signal,
      (reason) => {
        a2WaitReason = reason;
      },
    )
    .then((rel) => {
      a2Admitted = true;
      return rel;
    });

  assert.equal(a2Admitted, false);
  assert.equal(a2WaitReason, 'CHECKOUT_WRITE_LEASE_BUSY');
  assert.equal(scheduler.session('sess-a2')?.constraint_source, 'checkout_write_lease');

  // B1 on wt-b MUST be admitted immediately without waiting for A2!
  const releaseB1 = await scheduler.acquire(
    {
      id: 'sess-b1',
      project_id: 'proj-1',
      node_id: 'local',
      provider: 'claude',
      runtime: 'claude:dir-b1',
      checkout_physical_key: 'phys:wt-b',
      checkout_access: 'write',
      tryClaimCheckoutLease: () => {
        const res = leases.tryAcquire({
          physical_checkout_key: 'phys:wt-b',
          project_id: 'proj-1',
          checkout_id: 'wt-b',
          checkout_generation: 1,
          owner_kind: 'session',
          owner_id: 'sess-b1',
        });
        return res.ok
          ? { ok: true, lease_epoch: res.lease.lease_epoch }
          : { ok: false, reason: res.reason, source: 'checkout_write_lease' };
      },
    },
    abort.signal,
  );
  assert.equal(scheduler.activeCount, 2);
  assert.equal(a2Admitted, false);

  // Release A1's lease and scheduler slot -> A2 is admitted immediately!
  leases.completeRelease('phys:wt-a', 'sess-a1', {
    grant_revoked: true,
    host_quiescent: true,
    worker_stopped_or_reconciled: true,
  });
  releaseA1();
  const releaseA2 = await a2Promise;
  assert.equal(a2Admitted, true);
  releaseA2();
  releaseB1();

  // 4. Host-side monotonic LEASE_FENCED enforcement
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batchb-fence-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await initCommitRepo(f.root);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'init']);
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-fence',
    root: path.join(directory, 'wt-fence'),
  });
  const staleGrant = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-epoch-1',
    checkout_id: 'wt-fence',
    lease_epoch: 1,
    modes: ['read', 'edit'],
    approval_tools: [],
  });
  // Advance host observed epoch to 2
  host.checkouts.recordLeaseEpoch(wt.physical_key, 2);
  const fenced = await callHostTool(host, staleGrant.bridge_config_file, 'files_read', {
    paths: ['README.md'],
  });
  assert.notEqual(fenced.status, 200);
  assert.equal(fenced.body.error.code, 'LEASE_FENCED');
});

test('Batch B4: Subdirectory repo dual-mode (sparse needs no repo authorization and excludes sibling folders; full still requires full_repo)', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batchb-subproj-'));
  const repoRoot = path.join(directory, 'mono-repo');
  const workDir = path.join(repoRoot, 'apps', 'work');
  const siblingDir = path.join(repoRoot, 'apps', 'secret-sibling');
  await fs.mkdir(workDir, { recursive: true });
  await fs.mkdir(siblingDir, { recursive: true });
  await fs.writeFile(path.join(workDir, 'index.ts'), 'export const app = "work";\n', 'utf8');
  await fs.writeFile(path.join(siblingDir, 'secret.txt'), 'TOP_SECRET_SIBLING\n', 'utf8');
  await initCommitRepo(repoRoot);
  await runGit(repoRoot, ['add', '.']);
  await runGit(repoRoot, ['commit', '-m', 'monorepo init']);

  const stateDir = path.join(directory, 'state');
  await fs.mkdir(stateDir, { recursive: true });
  const host = await Host.open({
    protocol_version: '0.1',
    node_id: 'local-subproj',
    workspace: { id: 'subproj-ws', root: workDir },
    state_dir: stateDir,
    port: 0,
    acknowledge_p0_limits: true,
    grants: [],
    command_profiles: [],
  });
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  // A full parent-repository checkout puts sibling folders on disk -> needs consent.
  await assert.rejects(
    call('workspaces.create', {
      project_id: 'subproj-ws',
      id: 'sub-wt-denied',
      root: path.join(directory, 'sub-wt-denied'),
      checkout_mode: 'full',
    }),
    { code: 'REPO_SCOPE_REQUIRED' },
  );

  // Authorize sparse_subproject only
  const auth = await call('workspaces.authorize_repo', {
    project_id: 'subproj-ws',
    scope: 'sparse_subproject',
  });
  assert.equal(auth.scope, 'sparse_subproject');

  // Requesting checkout_mode: 'full' must STILL require full_repo authorization
  await assert.rejects(
    call('workspaces.create', {
      project_id: 'subproj-ws',
      id: 'sub-wt-full-denied',
      root: path.join(directory, 'sub-wt-full-denied'),
      checkout_mode: 'full',
    }),
    { code: 'REPO_SCOPE_REQUIRED' },
  );

  // Default sparse_subproject succeeds (it never needed the authorization above)
  // and NEVER materializes sibling directory on disk!
  const wt = await call('workspaces.create', {
    project_id: 'subproj-ws',
    id: 'sub-wt-sparse',
    root: path.join(directory, 'sub-wt-sparse'),
  });
  assert.equal(wt.checkout_mode, 'sparse_subproject');
  assert.equal(wt.subproject_prefix, 'apps/work');
  assert.equal(
    await fs.readFile(path.join(wt.code_root, 'index.ts'), 'utf8'),
    'export const app = "work";\n',
  );
  // Sibling secret folder MUST NOT exist on disk!
  const siblingExists = await fs
    .lstat(path.join(wt.root, 'apps', 'secret-sibling', 'secret.txt'))
    .then(
      () => true,
      () => false,
    );
  assert.equal(siblingExists, false, 'Sparse subproject worktree must not materialize sibling directories');

  // Agent grant bound to sub-wt-sparse can read index.ts and is jailed from ../secret-sibling
  const grant = await call('grants.issue', {
    project_id: 'subproj-ws',
    session_id: 'sess-sparse',
    checkout_id: 'sub-wt-sparse',
    modes: ['read'],
    approval_tools: [],
  });
  const okRead = await callHostTool(host, grant.bridge_config_file, 'files_read', {
    paths: ['index.ts'],
  });
  assert.equal(okRead.status, 200);
  assert.match(okRead.body.data.files[0].content, /work/);

  const escapeRead = await callHostTool(host, grant.bridge_config_file, 'files_read', {
    paths: ['../secret-sibling/secret.txt'],
  });
  assert.notEqual(escapeRead.status, 200);
});

test('Batch B5: Owner Bootstrap Policy (safe ignored file seeding, registered command profile, degrade on failure) and external worktree adopt', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batchb-bootstrap-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, '.gitignore'), '.env.local\nbootstrapped.flag\n', 'utf8');
  await fs.writeFile(path.join(f.root, '.env.local'), 'LOCAL_API=http://127.0.0.1:9999\n', 'utf8');
  await initCommitRepo(f.root);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'init with gitignore']);

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  await call('commands.register', {
    project_id: 'p0-workspace',
    profile: {
      id: 'bootstrap-ok',
      executable: process.execPath,
      args: ['-e', 'require("node:fs").writeFileSync("bootstrapped.flag", process.cwd())'],
      timeout_ms: 10000,
      max_output_bytes: 65536,
    },
  });
  await call('commands.register', {
    project_id: 'p0-workspace',
    profile: {
      id: 'bootstrap-fail',
      executable: process.execPath,
      args: ['-e', 'console.error("deps failed"); process.exit(2)'],
      timeout_ms: 10000,
      max_output_bytes: 65536,
    },
  });

  const policy = await call('workspaces.policy.set', {
    project_id: 'p0-workspace',
    auto_seed_ignored_paths: ['.env.local'],
    bootstrap_command_profile_id: 'bootstrap-ok',
    on_bootstrap_failure: 'degrade',
  });
  assert.deepEqual(policy.auto_seed_ignored_paths, ['.env.local']);
  assert.equal(policy.bootstrap_command_profile_id, 'bootstrap-ok');

  // Create worktree -> seeds .env.local AND runs bootstrap-ok inside the worktree!
  const wtBoot = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-boot',
    root: path.join(directory, 'wt-boot'),
  });
  assert.equal(wtBoot.status, 'ready');
  assert.equal(wtBoot.bootstrap_status, 'ready');
  assert.deepEqual(wtBoot.seeded_files, ['.env.local']);
  assert.equal(
    await fs.readFile(path.join(wtBoot.code_root, '.env.local'), 'utf8'),
    'LOCAL_API=http://127.0.0.1:9999\n',
  );
  assert.equal(
    await fs.readFile(path.join(wtBoot.code_root, 'bootstrapped.flag'), 'utf8'),
    await fs.realpath(wtBoot.code_root),
  );
  // Primary root MUST NOT have bootstrapped.flag!
  const primaryFlag = await fs
    .lstat(path.join(f.root, 'bootstrapped.flag'))
    .then(
      () => true,
      () => false,
    );
  assert.equal(primaryFlag, false);

  // Degrade mode on bootstrap failure
  const wtDegraded = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-degraded',
    root: path.join(directory, 'wt-degraded'),
    bootstrap_profile_id: 'bootstrap-fail',
  });
  assert.equal(wtDegraded.status, 'ready_degraded');
  assert.equal(wtDegraded.bootstrap_status, 'ready_degraded');
  assert.ok(wtDegraded.bootstrap_error);

  // Adopt an externally created git worktree
  const extRoot = path.join(directory, 'ext-wt');
  await runGit(f.root, ['worktree', 'add', '-b', 'ext-branch', extRoot, 'HEAD']);
  const adopted = await call('workspaces.adopt', {
    project_id: 'p0-workspace',
    id: 'wt-ext',
    root: extRoot,
  });
  assert.equal(adopted.id, 'wt-ext');
  assert.equal(adopted.branch_ref, 'refs/heads/ext-branch');
  assert.equal(host.checkouts.get('wt-ext').kind, 'external_worktree');
});

test('Batch B6: Conversations work_location, ThreadShell checkout_summary, peripheral subsystems, and legacy v1 grant compatibility', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batchb-e2e-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'app.txt'), 'primary-v1\n', 'utf8');
  await initCommitRepo(f.root);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'init']);

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  // 1. Capabilities flag flipped
  const caps = await call('system.capabilities', {});
  assert.equal(caps.features.checkout_session_binding, true);
  assert.equal(caps.features.checkout_bootstrap, true);

  // 2. Create agent profile + two conversations (one on new_worktree, one on primary)
  const profile = await call('agent_profiles.create', {
    id: 'profile-b6',
    name: 'Batch B Agent',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [],
  });
  const convWt = await call('conversations.create', {
    id: 'conv-wt',
    project_id: 'p0-workspace',
    agent_profile_id: profile.id,
    expected_profile_revision: profile.revision,
    work_location: {
      kind: 'new_worktree',
      id: 'wt-conv',
      root: path.join(directory, 'wt-conv'),
      branch_name: 'feat/conv-wt',
    },
  });
  assert.equal(convWt.checkout_id, 'wt-conv');
  assert.equal(convWt.checkout_generation, 1);

  const convPrimary = await call('conversations.create', {
    id: 'conv-primary',
    project_id: 'p0-workspace',
    agent_profile_id: profile.id,
    expected_profile_revision: profile.revision,
  });
  assert.equal(convPrimary.checkout_id, 'primary');

  // 3. ThreadShell projection reports each conversation's own checkout_summary
  const shells = backend.projections.projectThreadShells('p0-workspace');
  const shellWt = shells.items.find((i) => i.id === 'conv-wt');
  assert.equal(shellWt?.checkout_summary?.checkout_id, 'wt-conv');
  assert.equal(shellWt?.checkout_summary?.branch_label, 'feat/conv-wt');

  // 4. Terminal targets resolve worktree local_root for conv-wt and primary for conv-primary
  const termWt = resolveTerminalTargets(backend, 'p0-workspace', { kind: 'conversation', id: 'conv-wt' });
  const termPrimary = resolveTerminalTargets(backend, 'p0-workspace', { kind: 'conversation', id: 'conv-primary' });
  assert.equal(termWt.checkout_id, 'wt-conv');
  assert.equal(await fs.realpath(termWt.local_root), await fs.realpath(path.join(directory, 'wt-conv')));
  assert.equal(termPrimary.checkout_id, 'primary');
  assert.equal(await fs.realpath(termPrimary.local_root), await fs.realpath(f.root));

  // 5. Artifacts.register with checkout_id captures worktree-specific content
  await fs.writeFile(path.join(directory, 'wt-conv', 'app.txt'), 'worktree-only-bytes\n', 'utf8');
  const artPrimary = await call('artifacts.register', {
    project_id: 'p0-workspace',
    path: 'app.txt',
  });
  const artWt = await call('artifacts.register', {
    project_id: 'p0-workspace',
    path: 'app.txt',
    checkout_id: 'wt-conv',
  });
  assert.notEqual(artPrimary.hash, artWt.hash);

  // 6. Services.register with checkout_id stores target checkout
  await call('commands.register', {
    project_id: 'p0-workspace',
    profile: {
      id: 'verify-ok',
      executable: process.execPath,
      args: ['-e', 'console.log("VERIFIED_CWD=" + process.cwd())'],
      timeout_ms: 10000,
      max_output_bytes: 65536,
    },
  });
  await call('commands.register', {
    project_id: 'p0-workspace',
    profile: {
      id: 'slow-cmd',
      executable: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 1500)'],
      timeout_ms: 10000,
      max_output_bytes: 65536,
    },
  });
  const svc = await call('services.register', {
    project_id: 'p0-workspace',
    id: 'svc-wt',
    profile_id: 'verify-ok',
    url: 'http://127.0.0.1:43210/',
    checkout_id: 'wt-conv',
  });
  assert.equal(svc.checkout_id, 'wt-conv');

  // 7. Scoped verifications.run on wt-conv SUCCEEDS even while another worktree wt-busy has a running command!
  await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-busy',
    root: path.join(directory, 'wt-busy'),
  });
  const grantBusy = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-busy',
    checkout_id: 'wt-busy',
    modes: ['read', 'execute'],
    command_profiles: ['slow-cmd'],
    approval_tools: [],
  });
  const task = await call('tasks.create', {
    project_id: 'p0-workspace',
    id: 'task-b6',
    title: 'Verify isolated worktree',
    description: 'Scoped quiescence check',
  });
  const team = backend.teamStore.create({
    id: 'team-b6',
    project_id: 'p0-workspace',
    task_id: task.id,
    name: 'Batch B Team',
    goal: 'Verify worktree',
    supervisor_member_id: 'm1',
    members: [
      {
        id: 'm1',
        agent_profile_id: profile.id,
        expected_profile_revision: profile.revision,
        role: 'builder',
        scope: { modes: ['read', 'edit'], checkout_id: 'wt-conv' },
      },
    ],
  });

  // Start slow command on wt-busy
  const busyStart = await callHostTool(host, grantBusy.bridge_config_file, 'commands_start', {
    profile_id: 'slow-cmd',
    idempotency_key: 'busy-on-wt-busy',
  });
  assert.equal(busyStart.status, 200);
  const busyOpId = busyStart.body.data.id as string;
  assert.equal(host.runningCommandsForCheckout('wt-busy'), 1);
  assert.equal(host.runningCommandsForCheckout('wt-conv'), 0);

  // Run independent verification on wt-conv while wt-busy is actively running a command!
  const verif = await backend.verifications.run(host, {
    id: 'verif-wt-conv',
    project_id: 'p0-workspace',
    team_id: team.definition.id,
    expected_team_revision: team.revision,
    profile_id: 'verify-ok',
    paths: ['app.txt'],
    checkout_id: 'wt-conv',
  });
  assert.equal(verif.checkout_id, 'wt-conv');
  assert.ok(verif.operation_id);
  await host.commands.running.get(verif.operation_id)?.done;
  const verifDone = await call('verifications.get', {
    project_id: 'p0-workspace',
    id: 'verif-wt-conv',
  });
  assert.equal(verifDone.command_passed, true);
  assert.equal(verifDone.inputs_unchanged, true);
  assert.equal(verifDone.project_binding_unchanged, true);
  await host.commands.cancel(busyOpId);

  // 8. Legacy v1 grant (without checkout_id) preserves grant:<id> binding and works on primary
  const legacyGrant = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-legacy-v1',
    modes: ['read'],
    approval_tools: [],
  });
  const storedLegacy = host.config.grants.find((g) => g.id === legacyGrant.id);
  assert.equal(storedLegacy?.checkout, undefined);
  const legacyRead = await callHostTool(host, legacyGrant.bridge_config_file, 'files_read', {
    paths: ['app.txt'],
  });
  assert.equal(legacyRead.status, 200);
  assert.equal(legacyRead.body.data.files[0].content, 'primary-v1\n');

  // 9. Tasks.handoff accepts and persists code_anchor bound to wt-conv
  const headOid = (await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim();
  const now = new Date().toISOString();
  backend.db
    .prepare(
      `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at,runtime_directory)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      'sess-handoff-b6',
      'p0-workspace',
      'local',
      legacyGrant.id,
      'claude',
      'key-handoff-b6',
      'hash-handoff-b6',
      '{}',
      'succeeded',
      now,
      now,
      directory,
    );
  await call('tasks.link_session', {
    task_id: task.id,
    session_id: 'sess-handoff-b6',
    role: 'builder',
  });
  const handedOff = await call('tasks.handoff', {
    id: 'handoff-b6',
    project_id: 'p0-workspace',
    task_id: task.id,
    source_session_id: 'sess-handoff-b6',
    summary: 'Completed isolated changes in wt-conv',
    operation_ids: [],
    risks: [],
    code_anchor: {
      checkout_id: 'wt-conv',
      base_oid: headOid,
      candidate_oid: headOid,
      verification_ids: ['verif-wt-conv'],
    },
  });
  assert.equal(handedOff.handoffs.length, 1);
  assert.equal(handedOff.handoffs[0].payload.code_anchor.checkout_id, 'wt-conv');
  assert.equal(handedOff.handoffs[0].payload.code_anchor.base_oid, headOid);
  assert.deepEqual(handedOff.handoffs[0].payload.code_anchor.verification_ids, ['verif-wt-conv']);
});
