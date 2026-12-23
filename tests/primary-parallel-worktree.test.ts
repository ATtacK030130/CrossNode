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
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { Sessions, requiresExclusiveCheckoutLease } from '../packages/coordinator/src/sessions.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { dispatchProjectProcedure } from '../packages/coordinator/src/backend-dispatch-project.ts';
import { parseOverwriteFiles } from '../packages/coordinator/src/workspaces.ts';
import { BASE_NODE_WINDOW, ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';
import { requestErrorOutcome } from '../packages/contracts/src/request-outcome.ts';
import { inside } from '../packages/p0-host/src/files.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';

const execFileAsync = promisify(execFile);
const runGit = (cwd: string, args: string[]) =>
  execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, windowsHide: true });

test('only isolated worktrees or an exclusive project hold a turn-long write lease', () => {
  const decide = (writer: boolean, checkout_id: string, policy?: 'parallel' | 'exclusive') =>
    requiresExclusiveCheckoutLease({ writer, checkout_id, primary_write_policy: policy });
  // Primary directory: parallel by default, even when the hook is not wired.
  assert.equal(decide(true, 'primary'), false);
  assert.equal(decide(true, 'primary', 'parallel'), false);
  assert.equal(decide(true, 'primary', 'exclusive'), true);
  // A worktree bound to a conversation keeps its lease.
  assert.equal(decide(true, 'wt-a'), true);
  assert.equal(decide(true, 'wt-a', 'parallel'), true);
  // Readers never take a lease.
  assert.equal(decide(false, 'primary', 'exclusive'), false);
  assert.equal(decide(false, 'wt-a'), false);
});

test('checkout peers list other writers in the same directory only', async (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const sessions = new Sessions(db, nodes);
  t.after(async () => {
    await sessions.close();
    nodes.close();
  });
  const grants = [
    { id: 'g-a', modes: ['read', 'edit', 'execute'] },
    { id: 'g-b', modes: ['read', 'edit'] },
    { id: 'g-reader', modes: ['read'] },
    { id: 'g-wt', modes: ['read', 'edit'], checkout: { id: 'wt-1' } },
  ];
  const host = { config: { workspace: { id: 'proj-1' }, grants } };
  const otherHost = { config: { workspace: { id: 'proj-2' }, grants: [{ id: 'g-other', modes: ['read', 'edit'] }] } };
  const live = (sessions as unknown as { live: Map<string, unknown> }).live;
  live.set('s-a', { host, grant_id: 'g-a' });
  live.set('s-b', { host, grant_id: 'g-b' });
  live.set('s-reader', { host, grant_id: 'g-reader' });
  live.set('s-wt', { host, grant_id: 'g-wt' });
  live.set('s-other', { host: otherHost, grant_id: 'g-other' });
  sessions.conversationForSession = (id) => (id === 's-b' ? 'conv-b' : null);
  sessions.conversationTitle = (id) => (id === 'conv-b' ? 'Refactor parser' : null);

  assert.deepEqual(sessions.checkoutPeers('s-a'), [
    { session_id: 's-b', conversation_id: 'conv-b', conversation_title: 'Refactor parser' },
  ]);
  // Read-only turns, other checkouts and other projects are not peers.
  assert.deepEqual(sessions.checkoutPeers('s-reader'), []);
  assert.deepEqual(sessions.checkoutPeers('s-wt'), []);
  assert.deepEqual(sessions.checkoutPeers('s-other'), []);
  assert.deepEqual(sessions.checkoutPeers('missing'), []);
  live.clear();
});

test('project policy defaults to parallel primary writes and round-trips both settings', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-policy-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  const initial = await call('workspaces.policy.get', { project_id: 'p0-workspace' });
  assert.equal(initial.primary_write_policy, 'parallel');
  assert.equal(initial.default_work_location, 'primary');
  assert.equal(backend.sessions.primaryWritePolicy?.('p0-workspace'), 'parallel');

  const updated = await call('workspaces.policy.set', {
    project_id: 'p0-workspace',
    primary_write_policy: 'exclusive',
    default_work_location: 'new_worktree',
  });
  assert.equal(updated.primary_write_policy, 'exclusive');
  assert.equal(updated.default_work_location, 'new_worktree');
  assert.equal(backend.sessions.primaryWritePolicy?.('p0-workspace'), 'exclusive');

  // Unrelated patches keep both settings.
  const kept = await call('workspaces.policy.set', { project_id: 'p0-workspace', on_bootstrap_failure: 'fail' });
  assert.equal(kept.primary_write_policy, 'exclusive');
  assert.equal(kept.default_work_location, 'new_worktree');
});

test('the project setup command round-trips and can be cleared', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-policy-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const policy = async (method: Procedure, patch: Record<string, unknown> = {}) =>
    ((await backend.invoke({
      api_version: '1',
      request_id: randomUUID(),
      method,
      params: { project_id: 'p0-workspace', ...patch },
    })) as { data: any }).data;

  assert.equal((await policy('workspaces.policy.get')).bootstrap_command, null);
  const set = await policy('workspaces.policy.set', { bootstrap_command: ' npm ci ' });
  assert.equal(set.bootstrap_command, 'npm ci');
  await policy('workspaces.policy.set', { primary_write_policy: 'exclusive' });
  assert.equal((await policy('workspaces.policy.get')).bootstrap_command, 'npm ci');
  assert.equal((await policy('workspaces.policy.set', { bootstrap_command: null })).bootstrap_command, null);
});

test('new worktrees copy .worktreeinclude files and repo-local filters only warn', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wtinclude-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, '.gitignore'), '.env*\nbuild/\nbig.bin\n', 'utf8');
  await fs.writeFile(path.join(f.root, '.worktreeinclude'), '# copy local env files\n.env*\nbig.bin\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
  // A repo-local filter used to make automatic checkout refuse outright.
  await runGit(f.root, ['config', 'filter.noop.clean', 'cat']);
  await runGit(f.root, ['config', 'filter.noop.smudge', 'cat']);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'init']);
  await fs.writeFile(path.join(f.root, '.env.local'), 'TOKEN=local\n', 'utf8');
  await fs.mkdir(path.join(f.root, 'build'), { recursive: true });
  await fs.writeFile(path.join(f.root, 'build', 'out.js'), 'ignored build output\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'big.bin'), Buffer.alloc(4 * 1024 * 1024 + 1));

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-include',
    root: path.join(directory, 'wt-include'),
    create_branch: true,
  });
  assert.equal(wt.status, 'ready');
  assert.deepEqual(wt.seeded_files, ['.env.local']);
  assert.equal(await fs.readFile(path.join(wt.code_root, '.env.local'), 'utf8'), 'TOKEN=local\n');
  // Files not listed in .worktreeinclude, and oversized ones, stay behind.
  assert.equal(await fs.lstat(path.join(wt.code_root, 'build', 'out.js')).then(() => true, () => false), false);
  assert.equal(await fs.lstat(path.join(wt.code_root, 'big.bin')).then(() => true, () => false), false);
  assert.ok(wt.warnings.some((w: string) => /big\.bin/.test(w)));
  assert.ok(wt.warnings.some((w: string) => /filter\.noop/.test(w)));
  assert.match(wt.branch_ref, /^refs\/heads\/crossnode\//);

  // Validation failures before any effect are definite rejections and can be retried.
  await assert.rejects(
    call('workspaces.create', { project_id: 'p0-workspace', id: 'wt-include', root: path.join(directory, 'wt-other') }),
    { code: 'VERSION_CONFLICT' },
  );
});

test('3+ primary conversations on one node start immediately without waiting for NODE_CAPACITY', async (t) => {
  const db = new DatabaseSync(':memory:');
  const scheduler = new ExecutionScheduler(db, { pumpIntervalMs: 60_000 });
  t.after(() => {
    scheduler.close();
    db.close();
  });
  const abort = new AbortController();
  const releases: Array<() => void> = [];
  assert.ok(BASE_NODE_WINDOW >= 8);
  for (let i = 0; i < 6; i++) {
    releases.push(
      await scheduler.acquire(
        {
          id: `sess-${i}`,
          project_id: 'proj-work',
          node_id: 'remote-win',
          provider: 'antigravity',
          runtime: `antigravity:run-${i}`,
          checkout_physical_key: 'phys:primary',
          checkout_access: 'read',
        },
        abort.signal,
      ),
    );
  }
  assert.equal(scheduler.activeCount, 6);
  assert.equal(scheduler.queuedCount, 0);
  for (const r of releases) r();
});

test('unborn Git repository reports a clear retryable rejection and surfaces stderr details', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-unborn-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await runGit(f.root, ['init', '-b', 'master']);
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  await assert.rejects(
    call('workspaces.create', { project_id: 'p0-workspace', id: 'wt-unborn', create_branch: true }),
    (error: any) => {
      assert.equal(error.code, 'GIT_UNAVAILABLE');
      assert.match(error.message, /does not have any commits yet/i);
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  // Creating a commit makes the exact same request succeed immediately on retry.
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'initial']);
  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-unborn',
    root: path.join(directory, 'wt-unborn'),
    create_branch: true,
  });
  assert.equal(wt.status, 'ready');
  // Duplicate branch name is rejected cleanly before creating a worktree.
  const branchName = String(wt.branch_ref).replace(/^refs\/heads\//, '');
  await assert.rejects(
    call('workspaces.create', {
      project_id: 'p0-workspace',
      id: 'wt-dup-branch',
      root: path.join(directory, 'wt-dup-branch'),
      branch: branchName,
    }),
    (error: any) => {
      assert.equal(error.code, 'VERSION_CONFLICT');
      assert.match(error.message, /already exists/i);
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
});

test('subproject default worktree lives outside the parent Git repo, supports git.summary on code_root, and anchors .worktreeinclude', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-subproj-default-'));
  const repoRoot = path.join(directory, 'mono');
  const subRoot = path.join(repoRoot, 'work');
  await fs.mkdir(subRoot, { recursive: true });
  await fs.writeFile(path.join(repoRoot, 'sibling.txt'), 'parent sibling\n', 'utf8');
  await fs.writeFile(path.join(subRoot, 'app.ts'), 'export const ok = true;\n', 'utf8');
  await fs.writeFile(path.join(subRoot, '.gitignore'), '.env*\n', 'utf8');
  await fs.writeFile(path.join(subRoot, '.worktreeinclude'), '/.env.local\n', 'utf8');
  await runGit(repoRoot, ['init', '-b', 'main']);
  await runGit(repoRoot, ['config', 'user.name', 'Crossnode Test']);
  await runGit(repoRoot, ['config', 'user.email', 'test@example.invalid']);
  await runGit(repoRoot, ['add', '.']);
  await runGit(repoRoot, ['commit', '-m', 'init monorepo']);
  await fs.writeFile(path.join(subRoot, '.env.local'), 'SECRET=1\n', 'utf8');

  const f = await createFixture(path.join(directory, 'fixture'));
  f.config.workspace.root = subRoot;
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-auto',
    create_branch: true,
  });
  assert.equal(wt.status, 'ready');
  // Automatic worktree path MUST be outside the parent Git repository root.
  const realRepo = await fs.realpath(repoRoot);
  const realWt = await fs.realpath(wt.root);
  assert.equal(inside(realRepo, realWt), false, `expected ${realWt} to be outside ${realRepo}`);
  // Root-anchored `/.env.local` in subproject `.worktreeinclude` is copied.
  assert.deepEqual(wt.seeded_files, ['.env.local']);
  assert.equal(await fs.readFile(path.join(wt.code_root, '.env.local'), 'utf8'), 'SECRET=1\n');
  // git.summary/status against the sparse subproject worktree opens code_root cleanly.
  const summary = await call('git.summary', { project_id: 'p0-workspace', workspace_id: 'wt-auto' });
  assert.equal(summary.is_git_repo, true);
  assert.equal(summary.subproject_prefix, 'work');
});

test('conversations.create validates agent profile before creating a worktree so retries never orphan or collide', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-conv-wt-validate-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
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
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  const profile = await call('agent_profiles.create', {
    id: 'profile-retry-wt',
    name: 'Test Claude',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [],
  });

  // Stale profile revision MUST fail before creating any worktree.
  await assert.rejects(
    call('conversations.create', {
      id: 'chat-retry-wt',
      project_id: 'p0-workspace',
      agent_profile_id: profile.id,
      expected_profile_revision: profile.revision + 99,
      work_location: { kind: 'new_worktree' },
    }),
    (error: any) => {
      assert.equal(error.code, 'VERSION_CONFLICT');
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  assert.deepEqual(await call('workspaces.list', { project_id: 'p0-workspace' }), []);

  // Retrying with the exact same conversation ID and current profile revision succeeds cleanly.
  const conv = await call('conversations.create', {
    id: 'chat-retry-wt',
    project_id: 'p0-workspace',
    agent_profile_id: profile.id,
    expected_profile_revision: profile.revision,
    work_location: { kind: 'new_worktree' },
  });
  assert.equal(conv.id, 'chat-retry-wt');
  assert.notEqual(conv.checkout_id, 'primary');
  const listed = await call('workspaces.list', { project_id: 'p0-workspace' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, conv.checkout_id);
});

test('non-file mutations (mcp_call) are not blocked by a running background command on the same checkout', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-mcp-bgcmd-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  f.config.grants[0].permission_mode = 'auto';
  f.config.command_profiles.push({
    id: 'dev-server',
    executable: process.execPath,
    args: ['-e', 'setInterval(()=>{},1000)'],
    timeout_ms: 10000,
    max_output_bytes: 1024,
  });
  f.config.grants[0].command_profiles.push('dev-server');
  const host = await Host.open(f.config);
  let mcpCalls = 0;
  host.scopedResourcePolicy = () => ({ policy_hash: 'h', require_approval: false });
  host.scopedResourceTool = async () => {
    mcpCalls++;
    return { ok: true };
  };
  t.after(async () => {
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const invoke = async (tool: string, args: Record<string, unknown>) =>
    ((await host.invoke(f.token, { protocol_version: '0.1', tool: tool as any, arguments: args })) as { data: any }).data;

  const cmd = await invoke('commands_start', { profile_id: 'dev-server', idempotency_key: 'bg-dev-1' });
  assert.equal(cmd.status, 'running');
  const mcp = await invoke('mcp_call', {
    extension_id: 'ext-ping',
    tool: 'ping',
    arguments: {},
    idempotency_key: 'mcp-during-dev-1',
  });
  assert.equal(mcp.status, 'succeeded');
  assert.equal(mcpCalls, 1);
  await invoke('commands_cancel', { operation_id: cmd.id });
});

test('workspaces.changes auto-discovers committed, uncommitted, untracked and deleted files, and workspaces.remove cleans up safely', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wt-lifecycle-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'keep.txt'), 'v1\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'drop.txt'), 'bye\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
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
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-life',
    root: path.join(directory, 'wt-life'),
    create_branch: true,
  });
  // Commit one change on the worktree branch, leave one modified, one untracked, one deleted.
  await fs.writeFile(path.join(wt.code_root, 'committed.txt'), 'committed\n', 'utf8');
  await runGit(wt.code_root, ['add', 'committed.txt']);
  await runGit(wt.code_root, ['commit', '-m', 'wt commit']);
  await fs.writeFile(path.join(wt.code_root, 'keep.txt'), 'v2\n', 'utf8');
  await fs.writeFile(path.join(wt.code_root, 'notes.txt'), 'draft\n', 'utf8');
  await fs.rm(path.join(wt.code_root, 'drop.txt'));

  const changed = await call('workspaces.changes', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-life',
  });
  assert.deepEqual(changed.files, [
    { path: 'committed.txt', kind: 'added' },
    { path: 'drop.txt', kind: 'deleted' },
    { path: 'keep.txt', kind: 'modified' },
    { path: 'notes.txt', kind: 'untracked' },
  ]);

  // Removing a dirty worktree without force is a clean retryable rejection.
  await assert.rejects(
    call('workspaces.remove', { project_id: 'p0-workspace', workspace_id: 'wt-life' }),
    (error: any) => {
      assert.equal(error.code, 'VERSION_CONFLICT');
      assert.match(error.message, /uncommitted changes/i);
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  // Forcing discards the uncommitted files, but the branch is all that still holds 'wt commit'.
  const ownCommit = (await runGit(wt.code_root, ['rev-parse', 'HEAD'])).stdout.trim();
  const removed = await call('workspaces.remove', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-life',
    force: true,
    delete_branch: true,
  });
  assert.equal(removed.removed, true);
  assert.equal(removed.branch_deleted, false);
  assert.equal((await runGit(f.root, ['rev-parse', removed.branch_ref])).stdout.trim(), ownCommit);
  assert.deepEqual(await call('workspaces.list', { project_id: 'p0-workspace' }), []);
  assert.equal(await fs.lstat(wt.root).then(() => true, () => false), false);

  // A branch goes with its worktree when it adds nothing, or when another branch has its commits.
  for (const id of ['wt-empty', 'wt-kept-elsewhere']) {
    const created = await call('workspaces.create', { project_id: 'p0-workspace', id, create_branch: true });
    if (id === 'wt-kept-elsewhere') {
      await fs.writeFile(path.join(created.code_root, 'more.txt'), 'more\n', 'utf8');
      await runGit(created.code_root, ['add', 'more.txt']);
      await runGit(created.code_root, ['commit', '-m', 'more']);
      await runGit(f.root, ['branch', 'elsewhere', created.branch_ref]);
    }
    const gone = await call('workspaces.remove', { project_id: 'p0-workspace', workspace_id: id });
    assert.equal(gone.branch_deleted, true, id);
  }
});

test('conversations.send lazily binds a fresh worktree on the first message when work_location is set', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-lazy-wt-send-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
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
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  const profile = await call('agent_profiles.create', {
    id: 'profile-lazy-wt',
    name: 'Lazy WT Claude',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [],
  });
  // Creating a normal conversation creates zero worktrees.
  const conv = await call('conversations.create', {
    id: 'chat-lazy-wt',
    project_id: 'p0-workspace',
    agent_profile_id: profile.id,
    expected_profile_revision: profile.revision,
  });
  assert.equal(conv.checkout_id, 'primary');
  assert.deepEqual(await call('workspaces.list', { project_id: 'p0-workspace' }), []);

  // A mismatched expected_revision rejects BEFORE creating any worktree.
  await assert.rejects(
    call('conversations.send', {
      conversation_id: conv.id,
      id: 'turn-bad-rev',
      expected_revision: conv.revision + 5,
      text: 'hello',
      idempotency_key: 'turn-bad-rev-key',
      work_location: { kind: 'new_worktree' },
    }),
    { code: 'VERSION_CONFLICT' },
  );
  assert.deepEqual(await call('workspaces.list', { project_id: 'p0-workspace' }), []);

  // Sending with valid expected_revision lazily creates and binds the worktree.
  const sent = await call('conversations.send', {
    conversation_id: conv.id,
    id: 'turn-first-wt',
    expected_revision: conv.revision,
    text: 'hello in worktree',
    idempotency_key: 'turn-first-wt-key',
    work_location: { kind: 'new_worktree' },
  });
  assert.notEqual(sent.conversation.checkout_id, 'primary');
  const listed = await call('workspaces.list', { project_id: 'p0-workspace' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, sent.conversation.checkout_id);
  await call('conversations.cancel', { conversation_id: conv.id }).catch(() => {});
});

test('workspaces.compare and integrate support deleted files, binary files, and explicit conflict overwrite', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wt-del-bin-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'obsolete.txt'), 'remove me\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'shared.txt'), 'base\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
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
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-del-bin',
    create_branch: true,
  });

  // In worktree: delete obsolete.txt, edit shared.txt, add binary.bin.
  await fs.rm(path.join(wt.code_root, 'obsolete.txt'));
  await fs.writeFile(path.join(wt.code_root, 'shared.txt'), 'from-worktree\n', 'utf8');
  await fs.writeFile(path.join(wt.code_root, 'binary.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  // In primary: create a conflicting edit on shared.txt.
  await fs.writeFile(path.join(f.root, 'shared.txt'), 'from-primary\n', 'utf8');

  const compared = await call('workspaces.compare', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-del-bin',
    paths: ['obsolete.txt', 'shared.txt', 'binary.bin'],
  });
  const byPath = new Map<string, any>(compared.files.map((item: any) => [item.path, item]));
  assert.equal(byPath.get('obsolete.txt').delete, true);
  assert.equal(byPath.get('obsolete.txt').conflict, false);
  assert.equal(byPath.get('shared.txt').conflict, true);
  assert.equal(byPath.get('binary.bin').binary, true);

  // Integrating binary file fails cleanly with PATH_UNSUPPORTED.
  await assert.rejects(
    call('workspaces.integrate', {
      project_id: 'p0-workspace',
      workspace_id: 'wt-del-bin',
      paths: ['obsolete.txt', 'shared.txt', 'binary.bin'],
      inspection_hash: compared.inspection_hash,
      idempotency_key: 'int-bin-reject',
    }),
    { code: 'PATH_UNSUPPORTED' },
  );

  // Re-compare text + deleted files only.
  const textPlan = await call('workspaces.compare', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-del-bin',
    paths: ['obsolete.txt', 'shared.txt'],
  });
  // Without overwrite_conflicts, conflict rejects.
  await assert.rejects(
    call('workspaces.integrate', {
      project_id: 'p0-workspace',
      workspace_id: 'wt-del-bin',
      paths: ['obsolete.txt', 'shared.txt'],
      inspection_hash: textPlan.inspection_hash,
      idempotency_key: 'int-conflict-reject',
    }),
    { code: 'VERSION_CONFLICT' },
  );
  // With overwrite_conflicts: true, both deletion and conflict overwrite apply cleanly.
  await call('workspaces.integrate', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-del-bin',
    paths: ['obsolete.txt', 'shared.txt'],
    inspection_hash: textPlan.inspection_hash,
    idempotency_key: 'int-conflict-overwrite',
    overwrite_conflicts: true,
  });
  assert.equal(await fs.lstat(path.join(f.root, 'obsolete.txt')).then(() => true, () => false), false);
  assert.equal(await fs.readFile(path.join(f.root, 'shared.txt'), 'utf8'), 'from-worktree\n');
});

test('files.list, files.preview and files.locate respect workspace_id for isolated worktrees', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wt-files-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'hello.txt'), 'primary-content\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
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
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-files-scope',
    create_branch: true,
  });
  await fs.writeFile(path.join(wt.code_root, 'hello.txt'), 'worktree-content\n', 'utf8');
  await fs.writeFile(path.join(wt.code_root, 'only-in-wt.txt'), 'isolated\n', 'utf8');
  await fs.mkdir(path.join(wt.code_root, 'nested'), { recursive: true });
  await fs.writeFile(path.join(wt.code_root, 'dup.txt'), 'shallow\n', 'utf8');
  await fs.writeFile(path.join(wt.code_root, 'nested', 'dup.txt'), 'deep\n', 'utf8');

  const primaryPreview = await call('files.preview', { project_id: 'p0-workspace', path: 'hello.txt' });
  const wtPreview = await call('files.preview', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-files-scope',
    path: 'hello.txt',
  });
  assert.equal(primaryPreview.content, 'primary-content\n');
  assert.equal(wtPreview.content, 'worktree-content\n');
  assert.equal(path.resolve(wtPreview.root), path.resolve(wt.code_root));

  const wtList = await call('files.list', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-files-scope',
    path: '',
  });
  assert.ok(wtList.entries.some((e: any) => e.name === 'only-in-wt.txt'));
  const primaryLocate = await call('files.locate', { project_id: 'p0-workspace', name: 'only-in-wt.txt' });
  const wtLocate = await call('files.locate', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-files-scope',
    name: 'only-in-wt.txt',
  });
  assert.deepEqual(primaryLocate.matches, []);
  assert.deepEqual(wtLocate.matches, ['only-in-wt.txt']);

  const primaryBatch = await call('files.locate_batch', {
    project_id: 'p0-workspace',
    names: ['hello.txt', 'only-in-wt.txt', 'dup.txt'],
  });
  assert.deepEqual(primaryBatch.items, [
    { name: 'hello.txt', matches: ['hello.txt'] },
    { name: 'only-in-wt.txt', matches: [] },
    { name: 'dup.txt', matches: [] },
  ]);

  const wtBatch = await call('files.locate_batch', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-files-scope',
    names: ['hello.txt', 'only-in-wt.txt', 'dup.txt'],
  });
  assert.deepEqual(wtBatch.items, [
    { name: 'hello.txt', matches: ['hello.txt'] },
    { name: 'only-in-wt.txt', matches: ['only-in-wt.txt'] },
    { name: 'dup.txt', matches: ['dup.txt', 'nested/dup.txt'] },
  ]);

  const wtBatchLimitOne = await call('files.locate_batch', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-files-scope',
    names: ['dup.txt', 'only-in-wt.txt'],
    limit: 1,
  });
  assert.deepEqual(wtBatchLimitOne.items, [
    { name: 'dup.txt', matches: ['dup.txt'] },
    { name: 'only-in-wt.txt', matches: ['only-in-wt.txt'] },
  ]);
});

test('workspaces.commit and workspaces.merge deliver changes via squash/merge, abort conflicts cleanly, and optionally delete worktree', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wt-git-deliver-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'app.txt'), 'v1\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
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
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  // 1. Clean commit + squash merge with delete_after: true (including binary asset!)
  const wt1 = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-deliver-ok',
    create_branch: true,
  });
  await fs.writeFile(path.join(wt1.code_root, 'feature.txt'), 'new feature\n', 'utf8');
  await fs.writeFile(path.join(wt1.code_root, 'icon.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
  const statusBeforeCommit = await call('workspaces.changes', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-deliver-ok',
  });
  assert.equal(statusBeforeCommit.uncommitted_count, 2);
  assert.equal(statusBeforeCommit.ahead_commits, 0);
  assert.equal(statusBeforeCommit.primary_branch, 'main');
  assert.equal(statusBeforeCommit.primary_dirty, false);

  const committed = await call('workspaces.commit', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-deliver-ok',
    message: 'feat: add feature and binary asset',
    idempotency_key: 'wt-commit-1',
  });
  assert.equal(committed.committed, true);
  assert.ok(committed.commit_oid.length >= 7);

  const statusAfterCommit = await call('workspaces.changes', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-deliver-ok',
  });
  assert.equal(statusAfterCommit.uncommitted_count, 0);
  assert.equal(statusAfterCommit.ahead_commits, 1);

  const merged = await call('workspaces.merge', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-deliver-ok',
    mode: 'squash',
    commit_message: 'feat: deliver feature cleanly',
    delete_after: true,
    idempotency_key: 'wt-merge-1',
  });
  assert.equal(merged.merged, true);
  assert.equal(merged.removed, true);
  assert.equal(merged.branch_deleted, true);
  assert.equal(await fs.readFile(path.join(f.root, 'feature.txt'), 'utf8'), 'new feature\n');
  assert.deepEqual(
    await fs.readFile(path.join(f.root, 'icon.bin')),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]),
  );
  assert.deepEqual(await call('workspaces.list', { project_id: 'p0-workspace' }), []);

  // 2. Conflicting merge aborts cleanly and leaves primary untouched.
  const wt2 = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-deliver-conflict',
    create_branch: true,
  });
  await fs.writeFile(path.join(wt2.code_root, 'app.txt'), 'wt-change\n', 'utf8');
  await call('workspaces.commit', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-deliver-conflict',
    message: 'wt edit app.txt',
    idempotency_key: 'wt-commit-2',
  });
  // Diverge main on the same file.
  await fs.writeFile(path.join(f.root, 'app.txt'), 'main-change\n', 'utf8');
  await runGit(f.root, ['add', 'app.txt']);
  await runGit(f.root, ['commit', '-m', 'main edit app.txt']);

  await assert.rejects(
    call('workspaces.merge', {
      project_id: 'p0-workspace',
      workspace_id: 'wt-deliver-conflict',
      mode: 'merge',
      idempotency_key: 'wt-merge-conflict',
    }),
    (error: any) => {
      assert.equal(error.code, 'VERSION_CONFLICT');
      assert.match(error.message, /app\.txt/);
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  // Primary working tree must still be clean with main-change (merge aborted cleanly).
  assert.equal(await fs.readFile(path.join(f.root, 'app.txt'), 'utf8'), 'main-change\n');
});

test('merges leave uncommitted primary edits alone and refuse only what would lose them', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wt-merge-edits-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const primary = (name: string) => path.join(f.root, name);
  const git = async (...args: string[]) => (await runGit(f.root, args)).stdout.trim();
  await fs.writeFile(primary('app.txt'), 'v1\n');
  await fs.writeFile(primary('notes.txt'), 'v1\n');
  await fs.writeFile(primary('.gitignore'), 'local.env\n');
  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Crossnode Test');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'core.autocrlf', 'false');
  await git('add', '.');
  await git('commit', '-m', 'init');

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({
      api_version: '1',
      request_id: randomUUID(),
      method,
      params: { project_id: 'p0-workspace', ...params },
    })) as { data: any }).data;
  const branchWith = async (id: string, name: string, text: string) => {
    const created = await call('workspaces.create', { id, create_branch: true });
    await fs.writeFile(path.join(created.code_root, name), text);
    await runGit(created.code_root, ['add', '-f', name]);
    await runGit(created.code_root, ['commit', '-m', id]);
    return created;
  };
  const merge = (id: string, mode: string, delete_after = false) =>
    call('workspaces.merge', { workspace_id: id, mode, delete_after, idempotency_key: randomUUID() });
  const refused = async (attempt: Promise<unknown>, message: RegExp) => {
    const before = [await git('rev-parse', 'HEAD'), await git('status', '--porcelain')];
    await assert.rejects(attempt, (error: any) => {
      assert.equal(error.code, 'VERSION_CONFLICT', error.message);
      assert.equal(requestErrorOutcome(error), 'rejected');
      assert.match(error.message, message);
      return true;
    });
    assert.deepEqual([await git('rev-parse', 'HEAD'), await git('status', '--porcelain')], before);
  };

  for (const mode of ['ff-only', 'merge', 'squash']) {
    const [ok, overlap, conflict] = [`ok-${mode}`, `overlap-${mode}`, `conflict-${mode}`];
    await branchWith(ok, `${mode}.txt`, 'new\n');
    if (mode !== 'ff-only') await git('commit', '--allow-empty', '-m', 'main moved');
    await fs.writeFile(primary('notes.txt'), 'my edit\n');
    assert.equal((await merge(ok, mode)).merged, true, mode);
    assert.equal(await fs.readFile(primary(`${mode}.txt`), 'utf8'), 'new\n');
    assert.equal(await git('status', '--porcelain'), 'M notes.txt', mode);

    await branchWith(overlap, 'notes.txt', 'from the worktree\n');
    if (mode !== 'ff-only') await git('commit', '--allow-empty', '-m', 'main moved');
    await refused(merge(overlap, mode), /^Not merged\. .*uncommitted file\(s\).*notes\.txt/);

    if (mode !== 'ff-only') {
      await branchWith(conflict, 'app.txt', `worktree ${mode}\n`);
      await fs.writeFile(primary('app.txt'), `main ${mode}\n`);
      await git('commit', '-m', 'main edits app', '--', 'app.txt');
      await refused(merge(conflict, mode), /conflicted on app\.txt/);

      await git('add', 'notes.txt');
      await refused(merge(conflict, mode), /staged changes/);
      await git('reset', '-q');
    }
    assert.equal(await fs.readFile(primary('notes.txt'), 'utf8'), 'my edit\n', mode);
    await git('checkout', '--', 'notes.txt');
  }

  await fs.writeFile(primary('local.env'), 'mine\n');
  await branchWith('ignored-file', 'local.env', 'from the worktree\n');
  await refused(merge('ignored-file', 'ff-only'), /local\.env/);
  assert.equal(await fs.readFile(primary('local.env'), 'utf8'), 'mine\n');

  // Without a branch to move, the merged commits would belong to nothing.
  const detached = await branchWith('no-branch', 'detached.txt', 'new\n');
  await git('checkout', '-q', '--detach');
  for (const mode of ['ff-only', 'merge', 'squash'])
    await refused(merge('no-branch', mode, true), /not on a branch/);
  await fs.access(detached.code_root);
  await git('rev-parse', '--verify', detached.branch_ref);
});

test('a merge cut off by a restart does not keep its write leases', async (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const sessions = new Sessions(db, nodes);
  t.after(async () => {
    await sessions.close();
    nodes.close();
  });
  const leases = new CheckoutLeases(db);
  sessions.checkoutLeases = leases;
  const lease = (key: string, owner_kind: 'git_op' | 'session') => ({
    physical_checkout_key: key,
    project_id: 'p',
    checkout_id: key,
    checkout_generation: 1,
    owner_kind,
    owner_id: `${owner_kind}-owner`,
  });
  leases.tryAcquireMultiple([lease('primary', 'git_op'), lease('wt', 'git_op')]);
  leases.tryAcquire(lease('wt-session', 'session'));
  sessions.restoreRecoveredCheckoutLeases();
  assert.deepEqual(leases.list().map((held) => held.checkout_id), ['wt-session']);
});

test('workspaces.merge guard blocks known writes to primary, and work in the worktree only when removing it', async (t) => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE agent_sessions(id TEXT PRIMARY KEY, status TEXT NOT NULL)');
  const checkoutLeases = new CheckoutLeases(db);
  t.after(() => db.close());

  const projectId = 'proj-merge-guard';
  const targetWt = 'wt-target';
  const primaryRecord = {
    checkout_id: 'primary',
    physical_key: 'pk-primary',
    generation: 1,
    status: 'ready',
  };
  const wtRecord = {
    checkout_id: targetWt,
    physical_key: 'pk-wt-target',
    generation: 1,
    status: 'ready',
  };

  const grants: Array<{
    id: string;
    permission_mode?: 'read_only' | 'ask' | 'auto' | 'full_access';
    modes: string[];
    checkout?: { id: string };
  }> = [
    { id: 'g-primary-ro', permission_mode: 'read_only', modes: ['read'] },
    { id: 'g-primary-rw', permission_mode: 'full_access', modes: ['read', 'edit', 'execute'] },
    { id: 'g-wt-target-ro', permission_mode: 'read_only', modes: ['read'], checkout: { id: targetWt } },
    { id: 'g-wt-other', permission_mode: 'full_access', modes: ['read', 'edit', 'execute'], checkout: { id: 'wt-other' } },
  ];

  const busyCheckouts = new Set<string>();
  const runningCmds = new Map<string, number>();
  const fakeHost = {
    config: { workspace: { id: projectId }, grants },
    checkouts: {
      getOptional: (id: string) => (id === 'primary' ? primaryRecord : id === targetWt ? wtRecord : undefined),
      ensurePrimary: async () => primaryRecord,
    },
    isCheckoutBusy: (id = 'primary') => busyCheckouts.has(id),
    runningCommandActivity: (grantId: string) => ({
      count: runningCmds.get(grantId) ?? 0,
      lastOutputMs: 0,
    }),
  };

  const live = new Map<string, { host: typeof fakeHost; grant_id: string }>();
  let mergeCalls = 0;
  let leasesDuringMerge: unknown[] = [];
  let wakeCalls = 0;
  const fakeBackend = {
    db,
    checkoutLeases,
    updates: { assertAvailable: () => {} },
    open: async () => fakeHost,
    requireOpen: () => fakeHost,
    sessions: {
      live,
      releaseSettledCheckoutLeases: () => {},
      scheduler: { wake: () => { wakeCalls++; } },
      conversationForSession: (id: string) => `conv-for-${id}`,
      conversationTitle: (convId: string) => `Title(${convId})`,
    },
    checkoutStatusCache: { markStale: () => {} },
    workspaces: {
      merge: async (_host: unknown, workspaceId: string, input: { mode: string }) => {
        mergeCalls++;
        const heldPrimary = checkoutLeases.activeForCheckout(projectId, 'primary');
        const heldWt = checkoutLeases.activeForCheckout(projectId, workspaceId);
        leasesDuringMerge = [heldPrimary?.owner_kind, heldWt?.owner_kind];
        return {
          merged: true,
          mode: input.mode,
          workspace_id: workspaceId,
          branch_ref: 'refs/heads/crossnode/wt-target',
          merged_oid: 'abc1234',
          removed: false,
          branch_deleted: false,
          cleanup_warning: null,
        };
      },
    },
  };

  const invokeMerge = (key: string, delete_after = false) =>
    dispatchProjectProcedure(
      fakeBackend as unknown as Backend,
      'workspaces.merge',
      {
        project_id: projectId,
        workspace_id: targetWt,
        mode: 'ff-only',
        delete_after,
        idempotency_key: key,
      },
    );

  // 1. Allow: primary has a running read-only session.
  live.set('sess-ro', { host: fakeHost, grant_id: 'g-primary-ro' });
  const res1 = (await invokeMerge('k-allow-ro')) as { merged: boolean; mode: string };
  assert.equal(res1.merged, true);
  assert.equal(res1.mode, 'ff-only');
  assert.deepEqual(leasesDuringMerge, ['git_op', undefined]);
  assert.equal(checkoutLeases.activeForCheckout(projectId, 'primary'), null);
  assert.equal(checkoutLeases.activeForCheckout(projectId, targetWt), null);
  assert.ok(wakeCalls >= 1);

  // 2. Allow: primary has a non-read-only session in pure Q&A (no lease, not busy, no running command),
  //    plus an unrelated worktree has a running session.
  live.clear();
  live.set('sess-qa', { host: fakeHost, grant_id: 'g-primary-rw' });
  live.set('sess-other-wt', { host: fakeHost, grant_id: 'g-wt-other' });
  const res2 = (await invokeMerge('k-allow-qa')) as { merged: boolean };
  assert.equal(res2.merged, true);
  assert.equal(mergeCalls, 2);

  // 3. A running session in the target worktree only matters when the worktree is removed afterwards.
  live.set('sess-wt-ro', { host: fakeHost, grant_id: 'g-wt-target-ro' });
  await assert.rejects(invokeMerge('k-block-wt-live', true), (err: any) => {
    assert.equal(err.code, 'BUSY');
    assert.equal(requestErrorOutcome(err), 'rejected');
    assert.match(err.message, /Not merged/i);
    assert.match(err.message, /sess-wt-ro/);
    assert.match(err.message, /Title\(conv-for-sess-wt-ro\)/);
    assert.match(err.message, /merge without removing the worktree/);
    return true;
  });
  await invokeMerge('k-allow-wt-live');
  assert.equal(mergeCalls, 3);
  live.delete('sess-wt-ro');
  await invokeMerge('k-allow-remove', true);
  assert.deepEqual(leasesDuringMerge, ['git_op', 'git_op']);
  assert.equal(mergeCalls, 4);

  // 4. Same for an active or draining lease on the target worktree.
  checkoutLeases.tryAcquire({
    physical_checkout_key: wtRecord.physical_key,
    project_id: projectId,
    checkout_id: targetWt,
    checkout_generation: 1,
    owner_kind: 'session',
    owner_id: 'sess-wt-lease',
  });
  await invokeMerge('k-allow-wt-lease');
  assert.equal(mergeCalls, 5);
  await assert.rejects(invokeMerge('k-block-wt-active-lease', true), (err: any) => {
    assert.equal(err.code, 'BUSY');
    assert.equal(requestErrorOutcome(err), 'rejected');
    assert.match(err.message, /Not merged/i);
    assert.match(err.message, /active write lease/i);
    assert.match(err.message, /sess-wt-lease/);
    return true;
  });
  checkoutLeases.beginDrain(wtRecord.physical_key, 'sess-wt-lease', 'awaiting:host_quiescent');
  await assert.rejects(invokeMerge('k-block-wt-draining-lease', true), (err: any) => {
    assert.equal(err.code, 'BUSY');
    assert.match(err.message, /Not merged/i);
    assert.match(err.message, /draining write lease/i);
    assert.match(err.message, /awaiting:host_quiescent/);
    assert.match(err.message, /reconcile/i);
    return true;
  });
  checkoutLeases.forceReleaseByOwnerReconcile(projectId, targetWt, 'cleanup');

  // 5. Block removing a target worktree that has isCheckoutBusy true.
  busyCheckouts.add(targetWt);
  await assert.rejects(invokeMerge('k-block-wt-busy', true), (err: any) => {
    assert.equal(err.code, 'BUSY');
    assert.equal(requestErrorOutcome(err), 'rejected');
    assert.match(err.message, /Not merged/i);
    assert.match(err.message, /wt-target/);
    assert.match(err.message, /in-progress file write/i);
    return true;
  });
  busyCheckouts.delete(targetWt);

  // 6. Block: primary has active lease, draining lease, or lease from an unknown session.
  checkoutLeases.tryAcquire({
    physical_checkout_key: primaryRecord.physical_key,
    project_id: projectId,
    checkout_id: 'primary',
    checkout_generation: 1,
    owner_kind: 'session',
    owner_id: 'sess-primary-lease',
  });
  await assert.rejects(invokeMerge('k-block-primary-active-lease'), (err: any) => {
    assert.equal(err.code, 'BUSY');
    assert.match(err.message, /Not merged/i);
    assert.match(err.message, /Primary directory/);
    assert.match(err.message, /sess-primary-lease/);
    return true;
  });
  checkoutLeases.beginDrain(primaryRecord.physical_key, 'sess-primary-lease', 'awaiting:worker_stopped_or_reconciled');
  db.prepare('INSERT INTO agent_sessions(id, status) VALUES(?, ?)').run('sess-primary-lease', 'unknown');
  await assert.rejects(invokeMerge('k-block-primary-unknown-lease'), (err: any) => {
    assert.equal(err.code, 'BUSY');
    assert.equal(requestErrorOutcome(err), 'rejected');
    assert.match(err.message, /Not merged/i);
    assert.match(err.message, /outcome unknown/i);
    assert.match(err.message, /sess-primary-lease/);
    assert.match(err.message, /reconcile/i);
    return true;
  });
  checkoutLeases.forceReleaseByOwnerReconcile(projectId, 'primary', 'cleanup');

  // 7. Block: primary has isCheckoutBusy('primary') === true.
  busyCheckouts.add('primary');
  await assert.rejects(invokeMerge('k-block-primary-busy'), (err: any) => {
    assert.equal(err.code, 'BUSY');
    assert.equal(requestErrorOutcome(err), 'rejected');
    assert.match(err.message, /Not merged/i);
    assert.match(err.message, /Primary directory/);
    assert.match(err.message, /in-progress file write/i);
    return true;
  });
  busyCheckouts.delete('primary');

  // None of the blocked attempts should have invoked workspaces.merge.
  assert.equal(mergeCalls, 5);

  // 8. Allow: a command running in primary, such as a dev server, is not a reason to wait.
  runningCmds.set('g-primary-rw', 1);
  await invokeMerge('k-allow-primary-cmd');
  assert.equal(mergeCalls, 6);

  // Verify the parser for Git's list of files it refused to overwrite.
  assert.deepEqual(
    parseOverwriteFiles(
      [
        'error: The following untracked working tree files would be overwritten by merge:',
        '\tcollide-a.txt',
        '\tnested/collide-b.txt',
        'Please move or remove them before you merge.',
        'Aborting',
      ].join('\n'),
    ),
    ['collide-a.txt', 'nested/collide-b.txt'],
  );
  assert.deepEqual(parseOverwriteFiles('fatal: Not possible to fast-forward, aborting.\n'), []);
});

test('workspaces.merge ff-only fast-forwards clean branches, rejects behind branches, and rejects colliding untracked files without touching primary', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wt-ff-only-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'base.txt'), 'v1\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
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
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  // 1. Allow: clean fast-forward preserves unrelated untracked files in primary and lands exact commit OID.
  const wtClean = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-ff-clean',
    create_branch: true,
  });
  await fs.writeFile(path.join(wtClean.code_root, 'ff-feature.txt'), 'fast-forward\n', 'utf8');
  const cleanCommit = await call('workspaces.commit', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-ff-clean',
    message: 'feat: ff-only change',
    idempotency_key: 'ff-commit-1',
  });
  await fs.writeFile(path.join(f.root, 'unrelated-untracked.txt'), 'keep me\n', 'utf8');

  const mergedClean = await call('workspaces.merge', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-ff-clean',
    mode: 'ff-only',
    delete_after: true,
    idempotency_key: 'ff-merge-1',
  });
  assert.equal(mergedClean.merged, true);
  assert.equal(mergedClean.mode, 'ff-only');
  assert.equal(mergedClean.merged_oid, cleanCommit.commit_oid);
  assert.equal(mergedClean.removed, true);
  assert.equal(mergedClean.branch_deleted, true);
  assert.equal(await fs.readFile(path.join(f.root, 'ff-feature.txt'), 'utf8'), 'fast-forward\n');
  assert.equal(await fs.readFile(path.join(f.root, 'unrelated-untracked.txt'), 'utf8'), 'keep me\n');
  assert.equal((await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim(), cleanCommit.commit_oid);

  // 2. Block: worktree behind main (even on a disjoint file) rejects and tells the user to rebase first.
  const wtBehind = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-ff-behind',
    create_branch: true,
  });
  await fs.writeFile(path.join(wtBehind.code_root, 'wt-disjoint.txt'), 'from wt\n', 'utf8');
  await call('workspaces.commit', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-ff-behind',
    message: 'wt disjoint commit',
    idempotency_key: 'ff-commit-2',
  });
  // Advance main on a completely unrelated file.
  await fs.writeFile(path.join(f.root, 'main-disjoint.txt'), 'from main\n', 'utf8');
  await runGit(f.root, ['add', 'main-disjoint.txt']);
  await runGit(f.root, ['commit', '-m', 'advance main']);
  const mainHeadBeforeBehind = (await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim();

  await assert.rejects(
    call('workspaces.merge', {
      project_id: 'p0-workspace',
      workspace_id: 'wt-ff-behind',
      mode: 'ff-only',
      idempotency_key: 'ff-merge-behind',
    }),
    (error: any) => {
      assert.equal(error.code, 'VERSION_CONFLICT');
      assert.equal(requestErrorOutcome(error), 'rejected');
      assert.match(error.message, /Not merged/i);
      assert.match(error.message, /rebase/i);
      return true;
    },
  );
  assert.equal((await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim(), mainHeadBeforeBehind);

  // 3. Block: untracked same-name files in primary would be overwritten -> VERSION_CONFLICT listing files, primary untouched.
  const wtUntracked = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-ff-untracked',
    create_branch: true,
  });
  await fs.mkdir(path.join(wtUntracked.code_root, 'nested'), { recursive: true });
  await fs.writeFile(path.join(wtUntracked.code_root, 'collide-a.txt'), 'branch-a\n', 'utf8');
  await fs.writeFile(path.join(wtUntracked.code_root, 'nested', 'collide-b.txt'), 'branch-b\n', 'utf8');
  await call('workspaces.commit', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-ff-untracked',
    message: 'add colliding files',
    idempotency_key: 'ff-commit-3',
  });

  await fs.mkdir(path.join(f.root, 'nested'), { recursive: true });
  await fs.writeFile(path.join(f.root, 'collide-a.txt'), 'primary-untracked-a\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'nested', 'collide-b.txt'), 'primary-untracked-b\n', 'utf8');
  const mainHeadBeforeUntracked = (await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim();

  await assert.rejects(
    call('workspaces.merge', {
      project_id: 'p0-workspace',
      workspace_id: 'wt-ff-untracked',
      mode: 'ff-only',
      idempotency_key: 'ff-merge-untracked',
    }),
    (error: any) => {
      assert.equal(error.code, 'VERSION_CONFLICT');
      assert.equal(requestErrorOutcome(error), 'rejected');
      assert.match(error.message, /Not merged/i);
      assert.match(error.message, /collide-a\.txt/);
      assert.match(error.message, /nested\/collide-b\.txt/);
      return true;
    },
  );
  // Primary HEAD and untracked file contents must remain untouched.
  assert.equal((await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim(), mainHeadBeforeUntracked);
  assert.equal(await fs.readFile(path.join(f.root, 'collide-a.txt'), 'utf8'), 'primary-untracked-a\n');
  assert.equal(
    await fs.readFile(path.join(f.root, 'nested', 'collide-b.txt'), 'utf8'),
    'primary-untracked-b\n',
  );

  // Removing the colliding untracked files lets the fast-forward retry succeed cleanly.
  await fs.rm(path.join(f.root, 'collide-a.txt'));
  await fs.rm(path.join(f.root, 'nested', 'collide-b.txt'));
  const mergedAfterCleanup = await call('workspaces.merge', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-ff-untracked',
    mode: 'ff-only',
    delete_after: true,
    idempotency_key: 'ff-merge-untracked-retry',
  });
  assert.equal(mergedAfterCleanup.merged, true);
  assert.equal(await fs.readFile(path.join(f.root, 'collide-a.txt'), 'utf8'), 'branch-a\n');
  assert.equal(await fs.readFile(path.join(f.root, 'nested', 'collide-b.txt'), 'utf8'), 'branch-b\n');
});

test('workspaces.merge through Backend allows idle primary sessions and running commands, and blocks unknown-session leases', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wt-merge-concurrency-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  // commands_exec needs an explicit execution permission mode on the grant.
  f.config.grants[0].permission_mode = 'full_access';
  await fs.writeFile(path.join(f.root, 'README.md'), 'hello\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'init']);

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    (backend.sessions.live as Map<string, unknown>).clear();
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;

  // Prepare a worktree with one commit.
  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-conc',
    create_branch: true,
  });
  await fs.writeFile(path.join(wt.code_root, 'step1.txt'), 's1\n', 'utf8');
  await call('workspaces.commit', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-conc',
    message: 'step 1',
    idempotency_key: 'conc-c1',
  });

  // 1. Block when primary has a lease left behind by a session whose outcome is unknown.
  const primary = await host.checkouts.ensurePrimary();
  const now = new Date().toISOString();
  backend.db
    .prepare(
      `INSERT INTO agent_sessions(id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, created_at, updated_at)
       VALUES(?, ?, 'local', ?, 'codex', ?, 'fixture', '{}', 'unknown', ?, ?)`,
    )
    .run('sess-unknown-primary', 'p0-workspace', host.config.grants[0]!.id, 'sess-unknown-primary', now, now);
  backend.checkoutLeases.tryAcquire({
    physical_checkout_key: primary.physical_key,
    project_id: 'p0-workspace',
    checkout_id: 'primary',
    checkout_generation: primary.generation,
    owner_kind: 'session',
    owner_id: 'sess-unknown-primary',
  });
  await assert.rejects(
    call('workspaces.merge', {
      project_id: 'p0-workspace',
      workspace_id: 'wt-conc',
      mode: 'ff-only',
      idempotency_key: 'conc-m-unknown',
    }),
    (error: any) => {
      assert.equal(error.code, 'BUSY');
      assert.equal(requestErrorOutcome(error), 'rejected');
      assert.match(error.message, /Not merged/i);
      assert.match(error.message, /sess-unknown-primary/);
      assert.match(error.message, /outcome unknown/i);
      assert.match(error.message, /reconcile/i);
      return true;
    },
  );
  // Lease must still exist (unknown sessions are never auto-released) until owner reconciles.
  assert.ok(backend.checkoutLeases.activeForCheckout('p0-workspace', 'primary'));
  await call('workspaces.leases.reconcile', {
    project_id: 'p0-workspace',
    checkout_id: 'primary',
    note: 'verified primary clean',
  });

  // 2. Allow when primary has a live idle non-read-only session (no lease, no busy write, no command).
  const rwGrant = host.config.grants[0]!;
  (backend.sessions.live as Map<string, unknown>).set('sess-primary-idle', {
    host,
    grant_id: rwGrant.id,
  });
  const mergedWhileIdle = await call('workspaces.merge', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-conc',
    mode: 'ff-only',
    idempotency_key: 'conc-m-idle',
  });
  assert.equal(mergedWhileIdle.merged, true);
  assert.equal(await fs.readFile(path.join(f.root, 'step1.txt'), 'utf8'), 's1\n');

  // 3. Allow while that session has a command running in primary.
  await fs.writeFile(path.join(wt.code_root, 'step2.txt'), 's2\n', 'utf8');
  await call('workspaces.commit', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-conc',
    message: 'step 2',
    idempotency_key: 'conc-c2',
  });
  const cmdStart = (await host.invoke(f.token, {
    protocol_version: '0.1',
    tool: 'commands_exec',
    arguments: {
      executable: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 5000)'],
      wait_ms: 0,
      idempotency_key: 'primary-sleep-cmd',
    },
  })) as { data: { id: string } };
  try {
    const merged = await call('workspaces.merge', {
      project_id: 'p0-workspace',
      workspace_id: 'wt-conc',
      mode: 'ff-only',
      delete_after: true,
      idempotency_key: 'conc-m-running-cmd',
    });
    assert.equal(merged.removed, true);
    assert.ok(host.commands.running.has(cmdStart.data.id), 'the command was still running');
    assert.equal(await fs.readFile(path.join(f.root, 'step2.txt'), 'utf8'), 's2\n');
  } finally {
    await host
      .invoke(f.token, {
        protocol_version: '0.1',
        tool: 'commands_cancel',
        arguments: { operation_id: cmdStart.data.id },
      })
      .catch(() => undefined);
    await host.commands.running.get(cmdStart.data.id)?.done.catch(() => undefined);
  }
});
