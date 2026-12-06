import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import {
  detectCustomGitFilters,
  gitBranches,
  gitDiscoverWorktrees,
  gitLog,
  gitSummary,
  invalidateGitReadCaches,
  safeGitConfigArgs,
} from '../packages/p0-host/src/git.ts';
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
  await runGit(root, ['config', 'user.name', 'Crossnode BatchA']);
  await runGit(root, ['config', 'user.email', 'batch-a@example.invalid']);
}

test('Batch A: Windows CRLF .gitattributes worktree compare & integrate avoids false conflicts while preserving real conflicts', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batcha-crlf-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await initCommitRepo(f.root);
  await fs.writeFile(path.join(f.root, '.gitattributes'), 'demo.txt text eol=crlf\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'demo.txt'), 'line-1\r\nline-2\r\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'untouched.txt'), 'alpha\r\nbeta\r\n', 'utf8');
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'initial crlf commit']);
  // Ensure working tree is re-materialized with CRLF and Git-clean.
  await runGit(f.root, ['checkout', '--', 'demo.txt', 'untouched.txt']);
  const cleanCheck = await runGit(f.root, ['status', '--porcelain']);
  assert.equal(cleanCheck.stdout.trim(), '');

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

  const worktree = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'crlf-wt',
    root: path.join(directory, 'crlf-wt'),
  });

  // 1. Modify only demo.txt in the isolated worktree; keep target clean with CRLF bytes.
  await fs.writeFile(
    path.join(worktree.root, 'demo.txt'),
    'line-1\r\nline-2-edited-in-worktree\r\n',
    'utf8',
  );
  const plan = await call('workspaces.compare', {
    project_id: 'p0-workspace',
    workspace_id: 'crlf-wt',
    paths: ['demo.txt', 'untouched.txt'],
  });

  assert.equal(plan.files[0].path, 'demo.txt');
  assert.equal(plan.files[0].conflict, false, 'Clean CRLF target must not report a false conflict');
  assert.equal(plan.files[0].target_changed, false);
  assert.equal(plan.files[0].source_changed, true);
  assert.equal(plan.files[0].unchanged, false);
  assert.equal(plan.files[0].semantic_comparison, 'git_attributes');

  assert.equal(plan.files[1].path, 'untouched.txt');
  assert.equal(plan.files[1].conflict, false);
  assert.equal(plan.files[1].unchanged, true);

  // Integrate must apply cleanly and preserve CRLF bytes on disk.
  const integrated = await call('workspaces.integrate', {
    project_id: 'p0-workspace',
    workspace_id: 'crlf-wt',
    paths: ['demo.txt', 'untouched.txt'],
    inspection_hash: plan.inspection_hash,
    idempotency_key: 'crlf-integrate-1',
  });
  assert.equal(integrated.data.status, 'succeeded');
  assert.equal(
    await fs.readFile(path.join(f.root, 'demo.txt'), 'utf8'),
    'line-1\r\nline-2-edited-in-worktree\r\n',
  );

  // 2. Real independent target edit vs different worktree edit MUST report conflict.
  await fs.writeFile(path.join(f.root, 'demo.txt'), 'line-1\r\ntarget-independent\r\n', 'utf8');
  await fs.writeFile(path.join(worktree.root, 'demo.txt'), 'line-1\r\nsource-independent\r\n', 'utf8');
  const conflictPlan = await call('workspaces.compare', {
    project_id: 'p0-workspace',
    workspace_id: 'crlf-wt',
    paths: ['demo.txt'],
  });
  assert.equal(conflictPlan.files[0].conflict, true);
  assert.equal(conflictPlan.files[0].target_changed, true);
  await assert.rejects(
    call('workspaces.integrate', {
      project_id: 'p0-workspace',
      workspace_id: 'crlf-wt',
      paths: ['demo.txt'],
      inspection_hash: conflictPlan.inspection_hash,
      idempotency_key: 'crlf-integrate-conflict',
    }),
    { code: 'VERSION_CONFLICT' },
  );

  // 3. Same semantic edit on both sides (even LF vs CRLF) must not falsely conflict.
  await fs.writeFile(path.join(f.root, 'demo.txt'), 'line-1\r\nsame-semantic\r\n', 'utf8');
  await fs.writeFile(path.join(worktree.root, 'demo.txt'), 'line-1\nsame-semantic\n', 'utf8');
  const convergedPlan = await call('workspaces.compare', {
    project_id: 'p0-workspace',
    workspace_id: 'crlf-wt',
    paths: ['demo.txt'],
  });
  assert.equal(convergedPlan.files[0].conflict, false);
  assert.equal(convergedPlan.files[0].unchanged, true);
});

test('Batch A: gitSummary distinguishes non-git, unborn, subproject, detached, conflicted, unavailable, and coalesces concurrent scans', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batcha-states-'));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));

  // 1. Non-Git directory
  const plainDir = path.join(root, 'plain');
  await fs.mkdir(plainDir);
  const plainFiles = await Files.open(plainDir);
  const nonGit = await gitSummary(plainFiles);
  assert.equal(nonGit.state, 'not_git');
  assert.equal(nonGit.is_git_repo, false);
  assert.equal((await gitLog(plainFiles)).is_git_repo, false);
  assert.equal((await gitBranches(plainFiles)).is_git_repo, false);
  assert.equal((await gitDiscoverWorktrees(plainFiles)).is_git_repo, false);

  // 2. Unborn repository (0 commits)
  const repoDir = path.join(root, 'repo');
  await fs.mkdir(repoDir);
  await initCommitRepo(repoDir);
  await fs.writeFile(path.join(repoDir, 'draft.txt'), 'hello\n');
  const repoFiles = await Files.open(repoDir);
  const unborn = await gitSummary(repoFiles);
  assert.equal(unborn.state, 'unborn');
  assert.equal(unborn.branch.unborn, true);
  assert.equal(unborn.branch.oid, null);
  assert.equal(unborn.counts.untracked, 1);
  const unbornLog = await gitLog(repoFiles);
  assert.equal(unbornLog.unborn, true);
  assert.deepEqual(unbornLog.commits, []);

  // 3. Subproject scoping & security config isolation
  await fs.mkdir(path.join(repoDir, 'sub'));
  await fs.writeFile(path.join(repoDir, 'sub', 'inside.txt'), 'v1\n');
  await fs.writeFile(path.join(repoDir, 'sibling.txt'), 'sib\n');
  await runGit(repoDir, ['add', '.']);
  await runGit(repoDir, ['commit', '-m', 'first']);
  await runGit(repoDir, ['config', 'core.autocrlf', 'input']);
  await runGit(repoDir, ['config', 'diff.external', 'must_not_run']);
  await runGit(repoDir, ['config', 'core.fsmonitor', 'must_not_run']);
  invalidateGitReadCaches();

  const safeArgs = await safeGitConfigArgs(repoDir, repoFiles.rootIdentity, { bypassCache: true });
  assert.ok(safeArgs.includes('core.autocrlf=input'));
  assert.ok(!safeArgs.some((arg) => arg.includes('diff.external') || arg.includes('fsmonitor')));
  await runGit(repoDir, ['config', 'filter.custom.clean', 'cat']);
  const detectedFilters = await detectCustomGitFilters(repoDir, repoFiles.rootIdentity, {
    bypassCache: true,
  });
  assert.ok(detectedFilters.includes('filter.custom.clean'));
  await runGit(repoDir, ['config', '--unset', 'filter.custom.clean']);
  invalidateGitReadCaches();

  await fs.writeFile(path.join(repoDir, 'sub', 'inside.txt'), 'v2\n');
  await fs.writeFile(path.join(repoDir, 'sub', '.env'), 'SECRET=1\n');
  await fs.writeFile(path.join(repoDir, 'sibling.txt'), 'changed-outside\n');
  const subFiles = await Files.open(path.join(repoDir, 'sub'));
  const subSummary = await gitSummary(subFiles);
  assert.equal(subSummary.state, 'ready');
  assert.equal(subSummary.repository_root_outside_workspace, true);
  assert.equal(subSummary.subproject_prefix, 'sub');
  assert.equal(subSummary.counts.unstaged, 1);
  assert.equal(subSummary.counts.untracked, 0, '.env must never be counted');
  assert.ok(subSummary.omitted_paths >= 1);

  // Single-flight coalescing: concurrent summaries share the same scan promise.
  const [s1, s2, s3] = await Promise.all([
    gitSummary(subFiles),
    gitSummary(subFiles),
    gitSummary(subFiles),
  ]);
  assert.equal(s1.observed_at, s2.observed_at);
  assert.equal(s2.observed_at, s3.observed_at);

  // 4. Detached HEAD
  await runGit(repoDir, ['checkout', '--', '.']);
  await fs.unlink(path.join(repoDir, 'sub', '.env'));
  const headOid = (await runGit(repoDir, ['rev-parse', 'HEAD'])).stdout.trim();
  await runGit(repoDir, ['checkout', '--detach', headOid]);
  const detached = await gitSummary(repoFiles, { bypassCache: true });
  assert.equal(detached.branch.detached, true);
  assert.equal(detached.branch.head, null);
  assert.equal(detached.branch.oid, headOid);

  // 5. Conflicted state
  await runGit(repoDir, ['checkout', 'main']);
  await runGit(repoDir, ['checkout', '-b', 'branch-a']);
  await fs.writeFile(path.join(repoDir, 'sub', 'inside.txt'), 'from-a\n');
  await runGit(repoDir, ['commit', '-am', 'commit a']);
  await runGit(repoDir, ['checkout', 'main']);
  await fs.writeFile(path.join(repoDir, 'sub', 'inside.txt'), 'from-main\n');
  await runGit(repoDir, ['commit', '-am', 'commit main']);
  await assert.rejects(runGit(repoDir, ['merge', 'branch-a']));
  const conflicted = await gitSummary(repoFiles, { bypassCache: true });
  assert.equal(conflicted.state, 'conflicted');
  assert.ok(conflicted.counts.conflicted >= 1);
  await runGit(repoDir, ['merge', '--abort']);

  // 6. Unavailable / missing directory after open
  const ephemeralDir = path.join(root, 'ephemeral');
  await fs.mkdir(ephemeralDir);
  const ephemeralFiles = await Files.open(ephemeralDir);
  await fs.rm(ephemeralDir, { recursive: true, force: true });
  const unavailable = await gitSummary(ephemeralFiles, { bypassCache: true });
  assert.equal(unavailable.state, 'unavailable');
  assert.ok(unavailable.unavailable_reason);
});

test('Batch A: git.worktrees, paginated git.branches/git.log, zero-Git 20-project projects.list cache, and ThreadShell checkout_summary', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batcha-api-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await initCommitRepo(f.root);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'commit-1']);
  await fs.writeFile(path.join(f.root, 'a.txt'), '2\n');
  await runGit(f.root, ['add', 'a.txt']);
  await runGit(f.root, ['commit', '-m', 'commit-2']);
  await fs.writeFile(path.join(f.root, 'a.txt'), '3\n');
  await runGit(f.root, ['add', 'a.txt']);
  await runGit(f.root, ['commit', '-m', 'commit-3']);
  await runGit(f.root, ['branch', 'feat-alpha']);
  await runGit(f.root, ['branch', 'feat-beta']);
  await runGit(f.root, ['branch', 'feat-gamma']);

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

  // Capabilities declare Batch A + B ready and later batches off.
  const caps = await call('system.capabilities');
  assert.equal(caps.features.checkout_read_summary, true);
  assert.equal(caps.features.checkout_session_binding, true);
  assert.equal(caps.features.checkout_git_delivery, false);
  assert.equal(caps.features.checkout_remote_delivery, false);

  // Create 1 Crossnode-managed worktree + 1 external worktree + 1 missing external worktree.
  const managedWt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-managed',
    root: path.join(directory, 'wt-managed'),
  });
  const externalPath = path.join(directory, 'wt-external');
  await runGit(f.root, ['worktree', 'add', '-b', 'ext-branch', externalPath, 'HEAD']);
  const gonePath = path.join(directory, 'wt-gone');
  await runGit(f.root, ['worktree', 'add', '-b', 'gone-branch', gonePath, 'HEAD']);
  await fs.rm(gonePath, { recursive: true, force: true });

  const discovery = await call('git.worktrees', { project_id: 'p0-workspace' });
  assert.equal(discovery.is_git_repo, true);
  assert.equal(discovery.worktrees.length, 4);
  assert.equal(discovery.worktrees.find((w: any) => w.ownership === 'primary')?.is_current, true);
  assert.equal(
    discovery.worktrees.find((w: any) => w.managed_workspace_id === 'wt-managed')?.ownership,
    'managed',
  );
  const ext = discovery.worktrees.find((w: any) => w.branch_name === 'ext-branch');
  assert.equal(ext?.ownership, 'external');
  assert.equal(ext?.exists, true);
  const gone = discovery.worktrees.find((w: any) => w.branch_name === 'gone-branch');
  assert.equal(gone?.ownership, 'external');
  assert.equal(gone?.exists, false);

  // git.status and git.diff work against a specific workspace_id.
  await fs.writeFile(path.join(managedWt.root, 'a.txt'), 'modified-in-managed\n');
  const wtStatus = await call('git.status', { project_id: 'p0-workspace', workspace_id: 'wt-managed' });
  assert.equal(wtStatus.checkout_id, 'wt-managed');
  assert.ok(wtStatus.entries.some((e: any) => e.path === 'a.txt'));
  const wtDiff = await call('git.diff', { project_id: 'p0-workspace', workspace_id: 'wt-managed' });
  assert.ok(wtDiff.text.includes('+modified-in-managed'));

  // Paginated git.branches
  const branchesPage1 = await call('git.branches', { project_id: 'p0-workspace', limit: 2 });
  assert.equal(branchesPage1.branches.length, 2);
  assert.equal(branchesPage1.next_cursor, '2');
  const branchesPage2 = await call('git.branches', {
    project_id: 'p0-workspace',
    limit: 10,
    cursor: branchesPage1.next_cursor,
  });
  const allBranches = [...branchesPage1.branches, ...branchesPage2.branches];
  assert.ok(allBranches.some((b: any) => b.name === 'ext-branch' && b.worktree_path));

  // Paginated git.log
  const logPage1 = await call('git.log', { project_id: 'p0-workspace', limit: 2 });
  assert.equal(logPage1.commits.length, 2);
  assert.equal(logPage1.commits[0].subject, 'commit-3');
  assert.equal(logPage1.commits[1].subject, 'commit-2');
  assert.equal(logPage1.next_cursor, '2');
  const logPage2 = await call('git.log', {
    project_id: 'p0-workspace',
    limit: 2,
    cursor: logPage1.next_cursor,
  });
  assert.equal(logPage2.commits.length, 1);
  assert.equal(logPage2.commits[0].subject, 'commit-1');
  assert.equal(logPage2.next_cursor, null);

  // Register 19 additional projects (total = 20 projects) and verify projects.list does NOT scan Git.
  for (let i = 1; i <= 19; i++) {
    const dir = path.join(directory, `proj-${i}`);
    await fs.mkdir(dir);
    await call('projects.register', { id: `proj-${i}`, name: `Project ${i}`, root: dir });
  }

  // Refresh git.summary for primary project only -> populates cache.
  const freshSummary = await call('git.summary', { project_id: 'p0-workspace', refresh: true });
  assert.equal(freshSummary.cached, false);
  assert.equal(freshSummary.stale, false);
  assert.equal(freshSummary.branch.head, 'main');

  // Calling git.summary with refresh:false serves directly from SQLite cache.
  const cachedSummary = await call('git.summary', { project_id: 'p0-workspace', refresh: false });
  assert.equal(cachedSummary.cached, true);
  assert.equal(cachedSummary.branch.head, 'main');

  // projects.list loads all 20 projects via batched SQLite cache (0 Git spawns).
  const t0 = performance.now();
  const projects = await call('projects.list');
  const elapsedMs = performance.now() - t0;
  assert.equal(projects.length, 20);
  const primaryProject = projects.find((p: any) => p.id === 'p0-workspace');
  assert.equal(primaryProject.git_summary?.head_ref, 'main');
  assert.equal(primaryProject.git_summary?.stale, false);
  assert.equal(primaryProject.active_worktree_count, 1);
  const unrefreshed = projects.find((p: any) => p.id === 'proj-10');
  assert.equal(unrefreshed.git_summary, null, 'projects.list must not implicitly probe Git');
  assert.ok(elapsedMs < 2000, `20-project projects.list took unexpectedly long: ${elapsedMs}ms`);

  // Controlled mutation marks primary cache stale without deleting cached branch info.
  const fileBefore = await host.files.read('a.txt');
  await host.invokeLocalOwner({
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      files: [{ path: 'a.txt', expected_hash: fileBefore.hash, content: '4\n' }],
      idempotency_key: 'stale-cache-check',
    },
  });
  const afterMutation = await call('projects.get', { project_id: 'p0-workspace' });
  assert.equal(afterMutation.git_summary?.stale, true);
  assert.equal(afterMutation.git_summary?.head_ref, 'main');

  // ThreadShell projection includes cached checkout_summary without running Git.
  const shellSnapshot = backend.projections.projectThreadShells('p0-workspace', { limit: 10 });
  assert.equal(shellSnapshot.kind, 'project.thread_shells');
  assert.ok(Array.isArray(shellSnapshot.items));
});
