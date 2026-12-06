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
  detectGitInProgressOperation,
  gitStatus,
  gitSummary,
  invalidateGitReadCaches,
} from '../packages/p0-host/src/git.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { requestErrorOutcome } from '../packages/contracts/src/request-outcome.ts';

const execFileAsync = promisify(execFile);

function runGit(cwd: string, args: string[]) {
  return execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    windowsHide: true,
  });
}

async function initRepo(root: string) {
  await runGit(root, ['init', '-b', 'main']);
  await runGit(root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(root, ['config', 'user.email', 'test@example.invalid']);
}

test('gitStatus with includeStats computes accurate net diffs, binary files, untracked separation, and omits .env', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-git-stats-'));
  t.after(async () => {
    invalidateGitReadCaches();
    await fs.rm(root, { recursive: true, force: true });
  });

  await initRepo(root);
  await fs.writeFile(path.join(root, 'tracked.txt'), 'line1\nline2\nline3\n', 'utf8');
  await fs.writeFile(path.join(root, 'both.txt'), 'a\nb\nc\n', 'utf8');
  await fs.writeFile(path.join(root, 'asset.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  await fs.writeFile(path.join(root, '.env'), 'SECRET=old\n', 'utf8');
  await runGit(root, ['add', '.']);
  await runGit(root, ['commit', '-m', 'initial']);

  // Modify tracked.txt (delete 1 line, add 2 lines => +2, -1)
  await fs.writeFile(path.join(root, 'tracked.txt'), 'line1\nline2-edited\nline3\nline4\n', 'utf8');

  // Modify both.txt in index (+2 lines) AND in working tree (+1 more line, delete 1 line => net vs HEAD: +3, -1, NOT double-counted!)
  await fs.writeFile(path.join(root, 'both.txt'), 'a\nb\nc\nstaged1\nstaged2\n', 'utf8');
  await runGit(root, ['add', 'both.txt']);
  await fs.writeFile(path.join(root, 'both.txt'), 'a\nc\nstaged1\nstaged2\nunstaged1\n', 'utf8');

  // Modify binary file
  await fs.writeFile(
    path.join(root, 'asset.bin'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02, 0x03]),
  );

  // Modify .env (must be omitted from entries AND from stats!)
  await fs.writeFile(path.join(root, '.env'), 'SECRET=new\nEXTRA=1\nEXTRA=2\n', 'utf8');

  // Add untracked file with 5 lines (must NOT be mixed into tracked_additions!)
  await fs.writeFile(path.join(root, 'untracked.txt'), 'u1\nu2\nu3\nu4\nu5\n', 'utf8');

  const files = await Files.open(root);

  // Default call (includeStats omitted) stays backwards-compatible
  const plain = await gitStatus(files);
  assert.equal(plain.stats, undefined);
  assert.equal(plain.repo_state, undefined);
  assert.ok(!plain.entries.some((e) => e.path === '.env'));

  // Enhanced call with includeStats: true
  const detailed = await gitStatus(files, undefined, { includeStats: true });
  assert.ok(detailed.stats);
  assert.ok(detailed.repo_state);

  assert.ok(!detailed.entries.some((e) => e.path === '.env'));
  assert.equal(detailed.omitted_paths, 1);

  const trackedEntry = detailed.entries.find((e) => e.path === 'tracked.txt');
  assert.ok(trackedEntry);
  assert.equal(trackedEntry.additions, 2);
  assert.equal(trackedEntry.deletions, 1);
  assert.equal(trackedEntry.binary, false);
  assert.equal(trackedEntry.staged, false);
  assert.equal(trackedEntry.unstaged, true);
  assert.equal(trackedEntry.untracked, false);
  assert.equal(trackedEntry.conflicted, false);

  const bothEntry = detailed.entries.find((e) => e.path === 'both.txt');
  assert.ok(bothEntry);
  assert.equal(bothEntry.additions, 3);
  assert.equal(bothEntry.deletions, 1);
  assert.equal(bothEntry.binary, false);
  assert.equal(bothEntry.staged, true);
  assert.equal(bothEntry.unstaged, true);

  const binEntry = detailed.entries.find((e) => e.path === 'asset.bin');
  assert.ok(binEntry);
  assert.equal(binEntry.binary, true);
  assert.equal(binEntry.additions, null);
  assert.equal(binEntry.deletions, null);

  const untrackedEntry = detailed.entries.find((e) => e.path === 'untracked.txt');
  assert.ok(untrackedEntry);
  assert.equal(untrackedEntry.untracked, true);
  assert.equal(untrackedEntry.staged, false);
  assert.equal(untrackedEntry.unstaged, false);
  assert.equal(untrackedEntry.additions, 5);
  assert.equal(untrackedEntry.deletions, 0);
  assert.equal(untrackedEntry.binary, false);

  // Totals: tracked.txt (+2/-1) + both.txt (+3/-1) = +5 / -2; untracked.txt = +5 separately; binary_files = 1; untracked_files = 1
  assert.equal(detailed.stats.tracked_additions, 5);
  assert.equal(detailed.stats.tracked_deletions, 2);
  assert.equal(detailed.stats.untracked_additions, 5);
  assert.equal(detailed.stats.tracked_files, 3);
  assert.equal(detailed.stats.staged_files, 1);
  assert.equal(detailed.stats.unstaged_files, 3);
  assert.equal(detailed.stats.untracked_files, 1);
  assert.equal(detailed.stats.conflicted_files, 0);
  assert.equal(detailed.stats.binary_files, 1);
  assert.equal(detailed.stats.truncated, false);
  assert.equal(detailed.stats.unborn, false);

  assert.equal(detailed.repo_state.branch, 'main');
  assert.equal(detailed.repo_state.detached, false);
  assert.equal(detailed.repo_state.unborn, false);
  assert.equal(detailed.repo_state.in_progress_operation, null);
  assert.equal(detailed.repo_state.conflicted, false);
  assert.equal(detailed.repo_state.can_commit, true);
  assert.equal(detailed.repo_state.commit_blocked_reason, null);

  // Rapid subsequent edit to an unstaged tracked file refreshes numstat immediately
  await fs.writeFile(
    path.join(root, 'tracked.txt'),
    'line1\nline2-edited\nline3\nline4\nline5\nline6\n',
    'utf8',
  );
  const refreshed = await gitStatus(files, undefined, { includeStats: true });
  assert.equal(refreshed.entries.find((e) => e.path === 'tracked.txt')?.additions, 4);
  assert.equal(refreshed.stats?.tracked_additions, 7);
});

test('gitStatus and gitSummary detect unborn repo, detached HEAD, MERGE_HEAD, rebase-merge, and other in-progress ops', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-git-state-'));
  t.after(async () => {
    invalidateGitReadCaches();
    await fs.rm(root, { recursive: true, force: true });
  });

  await initRepo(root);
  const files = await Files.open(root);

  // 1. Unborn repository with staged file + untracked file
  await fs.writeFile(path.join(root, 'staged.txt'), 's1\ns2\ns3\n', 'utf8');
  await fs.writeFile(path.join(root, 'untracked.txt'), 'u1\nu2\n', 'utf8');
  await runGit(root, ['add', 'staged.txt']);

  const unbornStatus = await gitStatus(files, undefined, { includeStats: true });
  assert.equal(unbornStatus.stats?.unborn, true);
  assert.equal(unbornStatus.stats?.tracked_additions, 3);
  assert.equal(unbornStatus.stats?.tracked_deletions, 0);
  assert.equal(unbornStatus.stats?.staged_files, 1);
  assert.equal(unbornStatus.stats?.untracked_files, 1);
  assert.equal(unbornStatus.repo_state?.unborn, true);
  assert.equal(unbornStatus.repo_state?.can_commit, true);
  assert.equal(unbornStatus.repo_state?.in_progress_operation, null);

  // Make initial commit
  await runGit(root, ['commit', '-m', 'init']);
  const headOid = (await runGit(root, ['rev-parse', 'HEAD'])).stdout.trim();
  const gitDir = path.join(root, '.git');

  // 2. MERGE_HEAD detection
  await fs.writeFile(path.join(gitDir, 'MERGE_HEAD'), headOid + '\n', 'utf8');
  const mergeSummary = await gitSummary(files, { bypassCache: true });
  assert.equal(mergeSummary.in_progress_operation, 'merge');
  const mergeStatus = await gitStatus(files, undefined, { includeStats: true });
  assert.equal(mergeStatus.repo_state?.in_progress_operation, 'merge');
  assert.equal(mergeStatus.repo_state?.can_commit, false);
  assert.match(mergeStatus.repo_state?.commit_blocked_reason ?? '', /merge/i);
  await fs.rm(path.join(gitDir, 'MERGE_HEAD'));

  // 3. rebase-merge detection
  await fs.mkdir(path.join(gitDir, 'rebase-merge'));
  const rebaseSummary = await gitSummary(files, { bypassCache: true });
  assert.equal(rebaseSummary.in_progress_operation, 'rebase');
  const rebaseStatus = await gitStatus(files, undefined, { includeStats: true });
  assert.equal(rebaseStatus.repo_state?.in_progress_operation, 'rebase');
  assert.equal(rebaseStatus.repo_state?.can_commit, false);
  assert.match(rebaseStatus.repo_state?.commit_blocked_reason ?? '', /rebase/i);
  await fs.rm(path.join(gitDir, 'rebase-merge'), { recursive: true });

  // 4. cherry_pick / revert / bisect helpers
  await fs.writeFile(path.join(gitDir, 'CHERRY_PICK_HEAD'), headOid + '\n', 'utf8');
  assert.equal(await detectGitInProgressOperation(gitDir), 'cherry_pick');
  await fs.rm(path.join(gitDir, 'CHERRY_PICK_HEAD'));

  await fs.writeFile(path.join(gitDir, 'REVERT_HEAD'), headOid + '\n', 'utf8');
  assert.equal(await detectGitInProgressOperation(gitDir), 'revert');
  await fs.rm(path.join(gitDir, 'REVERT_HEAD'));

  await fs.writeFile(path.join(gitDir, 'BISECT_LOG'), 'git bisect start\n', 'utf8');
  assert.equal(await detectGitInProgressOperation(gitDir), 'bisect');
  await fs.rm(path.join(gitDir, 'BISECT_LOG'));
  assert.equal(await detectGitInProgressOperation(gitDir), null);
  assert.equal(await detectGitInProgressOperation(null), null);

  // 5. Detached HEAD detection
  await runGit(root, ['checkout', '--detach', headOid]);
  const detachedStatus = await gitStatus(files, undefined, { includeStats: true });
  assert.equal(detachedStatus.repo_state?.detached, true);
  assert.equal(detachedStatus.repo_state?.can_commit, false);
  assert.match(detachedStatus.repo_state?.commit_blocked_reason ?? '', /Detached HEAD/i);
});

test('git.commit via Backend handles primary, worktree, partial commits preserving pre-staged files, deletes, security, and idempotency', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-git-commit-rpc-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'keep.txt'), 'keep-v1\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'mod.txt'), 'mod-v1\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'del-a.txt'), 'delete-case-a\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'del-b.txt'), 'delete-case-b\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'prestaged.txt'), 'pre-v1\n', 'utf8');
  await fs.writeFile(path.join(f.root, '.env'), 'SECRET=init\n', 'utf8');
  await initRepo(f.root);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'init']);

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    invalidateGitReadCaches();
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
      data: any;
    }).data;

  // 1. RPC git.status with include_stats: true works end-to-end
  await fs.writeFile(path.join(f.root, 'mod.txt'), 'mod-v2\nextra\n', 'utf8');
  const statusRpc = await call('git.status', {
    project_id: 'p0-workspace',
    include_stats: true,
  });
  assert.equal(statusRpc.checkout_id, 'primary');
  assert.equal(statusRpc.stats.tracked_additions, 2);
  assert.equal(statusRpc.stats.tracked_deletions, 1);
  assert.equal(statusRpc.repo_state.can_commit, true);

  // 2. Primary commit (Case A: no unrelated staged files), including a deleted file
  await fs.rm(path.join(f.root, 'del-a.txt'));
  await fs.writeFile(path.join(f.root, 'keep.txt'), 'keep-unstaged\n', 'utf8');

  const commit1 = await call('git.commit', {
    project_id: 'p0-workspace',
    message: 'feat: primary commit with delete',
    paths: ['mod.txt', 'del-a.txt'],
    idempotency_key: 'commit-primary-1',
  });
  assert.equal(commit1.committed, true);
  assert.equal(commit1.checkout_id, 'primary');
  assert.equal(commit1.branch_ref, 'refs/heads/main');
  assert.ok(commit1.commit_oid.length >= 7);
  assert.equal(commit1.files_committed, 2);
  assert.match(commit1.summary, /feat: primary commit with delete/);

  const commit1Files = (
    await runGit(f.root, ['show', '--name-status', '--format=', commit1.commit_oid])
  ).stdout.trim();
  assert.match(commit1Files, /M\s+mod\.txt/);
  assert.match(commit1Files, /D\s+del-a\.txt/);
  assert.ok(!commit1Files.includes('keep.txt'), 'unselected modified file must not be committed');

  // Verify git.committed audit event was emitted
  const events = host.store.localEvents(0, 50);
  assert.ok(events.some((ev) => ev.kind === 'git.committed'));

  // 3. Idempotency replay returns identical result without creating a second commit
  const headBeforeReplay = (await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim();
  const replayed = await call('git.commit', {
    project_id: 'p0-workspace',
    message: 'feat: primary commit with delete',
    paths: ['del-a.txt', 'mod.txt'], // different path order -> same canonical fingerprint!
    idempotency_key: 'commit-primary-1',
  });
  assert.deepEqual(replayed, commit1);
  assert.equal((await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim(), headBeforeReplay);

  // Idempotency conflict with same key but different message
  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'different message',
      paths: ['mod.txt', 'del-a.txt'],
      idempotency_key: 'commit-primary-1',
    }),
    (err: any) => {
      assert.equal(err.code, 'IDEMPOTENCY_CONFLICT');
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );

  // 4. Case B: partial commit with UNTRACKED + MODIFIED + DELETED files while an unrelated file AND .env remain pre-staged!
  await fs.writeFile(path.join(f.root, 'prestaged.txt'), 'pre-staged-content\n', 'utf8');
  await fs.writeFile(path.join(f.root, '.env'), 'SECRET=staged-do-not-commit\n', 'utf8');
  await runGit(f.root, ['add', 'prestaged.txt', '.env']);

  await fs.writeFile(path.join(f.root, 'mod.txt'), 'mod-v3\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'brand-new.txt'), 'hello untracked\n', 'utf8');
  await fs.rm(path.join(f.root, 'del-b.txt'));

  const commit2 = await call('git.commit', {
    project_id: 'p0-workspace',
    message: 'feat: partial commit preserving index',
    paths: ['mod.txt', 'brand-new.txt', 'del-b.txt'],
    idempotency_key: 'commit-partial-1',
  });
  assert.equal(commit2.committed, true);
  assert.equal(commit2.files_committed, 3);

  const commit2Files = (
    await runGit(f.root, ['show', '--name-status', '--format=', commit2.commit_oid])
  ).stdout.trim();
  assert.match(commit2Files, /M\s+mod\.txt/);
  assert.match(commit2Files, /A\s+brand-new\.txt/);
  assert.match(commit2Files, /D\s+del-b\.txt/);
  assert.ok(!commit2Files.includes('prestaged.txt'), 'unrelated pre-staged file must NOT be committed');
  assert.ok(!commit2Files.includes('.env'), 'pre-staged .env must NOT be committed');
  assert.ok(!commit2Files.includes('keep.txt'), 'unselected unstaged file must NOT be committed');

  // Verify prestaged.txt and .env are STILL staged in the index!
  const stagedAfter = (await runGit(f.root, ['diff', '--cached', '--name-only'])).stdout
    .trim()
    .split(/\r?\n/);
  assert.ok(stagedAfter.includes('prestaged.txt'));
  assert.ok(stagedAfter.includes('.env'));
  // Clean up staged .env and prestaged.txt for subsequent steps
  await runGit(f.root, ['reset', 'HEAD', '--', '.env', 'prestaged.txt']);

  // 5. Security: .env and path traversal rejected with SCOPE_DENIED
  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'attempt secret commit',
      paths: ['.env'],
      idempotency_key: 'commit-env-denied',
    }),
    (err: any) => {
      assert.equal(err.code, 'SCOPE_DENIED');
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );
  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'attempt traversal',
      paths: ['../outside.txt'],
      idempotency_key: 'commit-traversal-denied',
    }),
    (err: any) => {
      assert.equal(err.code, 'SCOPE_DENIED');
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );

  // 6. Managed worktree commit
  const wt = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-commit-test',
    create_branch: true,
  });
  await fs.writeFile(path.join(wt.code_root, 'wt-file.txt'), 'in worktree\n', 'utf8');
  const wtCommit = await call('git.commit', {
    project_id: 'p0-workspace',
    workspace_id: 'wt-commit-test',
    message: 'feat: commit inside worktree',
    paths: ['wt-file.txt'],
    idempotency_key: 'commit-wt-1',
  });
  assert.equal(wtCommit.committed, true);
  assert.equal(wtCommit.checkout_id, 'wt-commit-test');
  assert.equal(wtCommit.branch_ref, wt.branch_ref);
  assert.equal(wtCommit.files_committed, 1);

  // Primary did not receive wt-file.txt
  await assert.rejects(fs.lstat(path.join(f.root, 'wt-file.txt')));

  // 7. Active session BUSY guard & active write lease BUSY guard
  await fs.writeFile(path.join(f.root, 'guard.txt'), 'guard-check\n', 'utf8');

  (backend.sessions.live as any).set('sess-primary-live', {
    host,
    grant_id: 'nonexistent-primary-grant',
  });
  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'blocked by live session',
      paths: ['guard.txt'],
      idempotency_key: 'commit-busy-session',
    }),
    (err: any) => {
      assert.equal(err.code, 'BUSY');
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );
  backend.sessions.live.delete('sess-primary-live');

  const acquired = backend.checkoutLeases.tryAcquire({
    physical_checkout_key: 'test-primary-lease-key',
    project_id: 'p0-workspace',
    checkout_id: 'primary',
    checkout_generation: 1,
    owner_kind: 'git_op',
    owner_id: 'external-git-op',
  });
  assert.equal(acquired.ok, true);
  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'blocked by write lease',
      paths: ['guard.txt'],
      idempotency_key: 'commit-busy-lease',
    }),
    (err: any) => {
      assert.equal(err.code, 'BUSY');
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );
  backend.checkoutLeases.forceReleaseByOwnerReconcile('p0-workspace', 'primary', 'test cleanup');

  // After clearing guards, commit succeeds
  const guardCommit = await call('git.commit', {
    project_id: 'p0-workspace',
    message: 'feat: after guards cleared',
    paths: ['guard.txt'],
    idempotency_key: 'commit-after-guards',
  });
  assert.equal(guardCommit.committed, true);

  // 8. MERGE_HEAD and detached HEAD rejected with VERSION_CONFLICT
  await fs.writeFile(path.join(f.root, 'blocked.txt'), 'blocked\n', 'utf8');
  const headOid = (await runGit(f.root, ['rev-parse', 'HEAD'])).stdout.trim();
  await fs.writeFile(path.join(f.root, '.git', 'MERGE_HEAD'), headOid + '\n', 'utf8');
  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'blocked during merge',
      paths: ['blocked.txt'],
      idempotency_key: 'commit-during-merge',
    }),
    (err: any) => {
      assert.equal(err.code, 'VERSION_CONFLICT');
      assert.match(err.message, /merge/i);
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );
  await fs.rm(path.join(f.root, '.git', 'MERGE_HEAD'));

  await runGit(f.root, ['checkout', '--detach', headOid]);
  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'blocked on detached HEAD',
      paths: ['blocked.txt'],
      idempotency_key: 'commit-detached',
    }),
    (err: any) => {
      assert.equal(err.code, 'VERSION_CONFLICT');
      assert.match(err.message, /Detached HEAD/i);
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );
});

test('git.commit handles unborn repository initial commit and rejects excluding pre-staged files on unborn repo', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-git-unborn-commit-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await initRepo(f.root);
  await fs.writeFile(path.join(f.root, 'first.txt'), 'first\n', 'utf8');
  await fs.writeFile(path.join(f.root, 'second.txt'), 'second\n', 'utf8');

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    invalidateGitReadCaches();
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
      data: any;
    }).data;

  // Stage second.txt; trying to commit only first.txt on unborn repo must reject cleanly
  await runGit(f.root, ['add', 'second.txt']);
  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'initial partial blocked',
      paths: ['first.txt'],
      idempotency_key: 'unborn-excluded-staged',
    }),
    (err: any) => {
      assert.equal(err.code, 'VERSION_CONFLICT');
      assert.match(err.message, /Initial commit cannot exclude already-staged files/i);
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );

  // Unstage second.txt -> initial commit of only first.txt succeeds and leaves second.txt untracked!
  await runGit(f.root, ['rm', '--cached', 'second.txt']);
  const initCommit = await call('git.commit', {
    project_id: 'p0-workspace',
    message: 'chore: initial commit',
    paths: ['first.txt'],
    idempotency_key: 'unborn-initial-ok',
  });
  assert.equal(initCommit.committed, true);
  assert.equal(initCommit.branch_ref, 'refs/heads/main');
  assert.equal(initCommit.files_committed, 1);

  const committedFiles = (
    await runGit(f.root, ['show', '--name-only', '--format=', initCommit.commit_oid])
  ).stdout.trim();
  assert.equal(committedFiles, 'first.txt');

  // second.txt remains untracked (alongside any initial fixture files)
  const afterStatus = await call('git.status', {
    project_id: 'p0-workspace',
    include_stats: true,
  });
  assert.equal(afterStatus.repo_state.unborn, false);
  assert.ok(afterStatus.stats.untracked_files >= 1);
  assert.ok(afterStatus.entries.some((e: any) => e.path === 'second.txt' && e.untracked === true));
  assert.ok(!afterStatus.entries.some((e: any) => e.path === 'first.txt'));
});

test('git.commit rejects real Git merge conflicts with VERSION_CONFLICT', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-git-conflict-commit-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await initRepo(f.root);
  await fs.writeFile(path.join(f.root, 'shared.txt'), 'base\n', 'utf8');
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'base']);

  await runGit(f.root, ['checkout', '-b', 'feature']);
  await fs.writeFile(path.join(f.root, 'shared.txt'), 'feature-change\n', 'utf8');
  await runGit(f.root, ['add', 'shared.txt']);
  await runGit(f.root, ['commit', '-m', 'feature change']);

  await runGit(f.root, ['checkout', 'main']);
  await fs.writeFile(path.join(f.root, 'shared.txt'), 'main-change\n', 'utf8');
  await runGit(f.root, ['add', 'shared.txt']);
  await runGit(f.root, ['commit', '-m', 'main change']);

  // Trigger real merge conflict
  await assert.rejects(runGit(f.root, ['merge', 'feature']));

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    invalidateGitReadCaches();
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
      data: any;
    }).data;

  const conflictStatus = await call('git.status', {
    project_id: 'p0-workspace',
    include_stats: true,
  });
  assert.equal(conflictStatus.repo_state.in_progress_operation, 'merge');
  assert.equal(conflictStatus.repo_state.conflicted, true);
  assert.equal(conflictStatus.repo_state.can_commit, false);
  assert.equal(conflictStatus.stats.conflicted_files, 1);
  assert.equal(conflictStatus.entries.find((e: any) => e.path === 'shared.txt')?.conflicted, true);

  await assert.rejects(
    call('git.commit', {
      project_id: 'p0-workspace',
      message: 'attempt commit during conflict',
      paths: ['shared.txt'],
      idempotency_key: 'commit-conflict-blocked',
    }),
    (err: any) => {
      assert.equal(err.code, 'VERSION_CONFLICT');
      assert.equal(requestErrorOutcome(err), 'rejected');
      return true;
    },
  );
});
