import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { commandEnvironment } from './commands.ts';
import { Files, relativePath } from './files.ts';
import { fail } from '../../contracts/src/index.ts';

const SAFE_GIT_CONFIG_KEYS = new Set([
  'core.autocrlf',
  'core.eol',
  'core.safecrlf',
  'core.longpaths',
  'core.precomposeunicode',
  'core.quotepath',
  'core.filemode',
  'core.symlinks',
  'i18n.commitencoding',
  'i18n.logoutputencoding',
]);

const SAFE_GIT_CONFIG_REGEX =
  '^(core\\.(autocrlf|eol|safecrlf|longpaths|precomposeunicode|quotepath|filemode|symlinks)|i18n\\.(commitencoding|logoutputencoding))$';
const CUSTOM_FILTER_REGEX =
  '^(filter\\..*\\.(smudge|clean|process)|diff\\..*\\.textconv|merge\\..*\\.driver)$';
const SAFE_GIT_CONFIG_VALUE = /^[a-zA-Z0-9._+-]{1,64}$/;
const GIT_CONFIG_CACHE_TTL_MS = 30_000;
const GIT_NUMSTAT_CACHE_TTL_MS = 5_000;
const MAX_NUMSTAT_CACHE_ENTRIES = 64;
const MAX_BATCH_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_STATUS_ENTRIES = 500;

interface CachedSafeConfig {
  args: string[];
  customFilters: string[];
  expiresAt: number;
}

interface NumstatEntry {
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

interface CachedNumstat {
  entries: Map<string, NumstatEntry>;
  truncated: boolean;
  expiresAt: number;
}

const safeConfigCache = new Map<string, CachedSafeConfig>();
const inFlightSafeConfig = new Map<string, Promise<CachedSafeConfig>>();
const inFlightSummary = new Map<string, Promise<GitCheckoutSummary>>();
const numstatCache = new Map<string, CachedNumstat>();

export type GitInProgressOperation = 'merge' | 'rebase' | 'cherry_pick' | 'revert' | 'bisect';

export type GitStatusEntry = {
  status: string;
  path: string;
  original_path: string | null;
  additions?: number | null;
  deletions?: number | null;
  binary?: boolean;
  staged?: boolean;
  unstaged?: boolean;
  untracked?: boolean;
  conflicted?: boolean;
};

export type GitWorkingTreeStats = {
  tracked_additions: number;
  tracked_deletions: number;
  untracked_additions: number;
  tracked_files: number;
  staged_files: number;
  unstaged_files: number;
  untracked_files: number;
  conflicted_files: number;
  binary_files: number;
  truncated: boolean;
  unborn: boolean;
};

export type GitCommitReadiness = {
  branch: string | null;
  oid: string | null;
  detached: boolean;
  unborn: boolean;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  in_progress_operation: GitInProgressOperation | null;
  conflicted: boolean;
  can_commit: boolean;
  commit_blocked_reason: string | null;
};

export interface GitRepoInfo {
  is_git_repo: boolean;
  repo_root: string | null;
  subproject_prefix: string;
  repository_root_outside_workspace: boolean;
  git_dir: string | null;
  git_common_dir: string | null;
  unavailable_reason?: string;
}

export type GitCheckoutState = 'not_git' | 'unavailable' | 'unborn' | 'conflicted' | 'ready';

export interface GitCheckoutSummary {
  state: GitCheckoutState;
  is_git_repo: boolean;
  repository_root_outside_workspace: boolean;
  subproject_prefix: string;
  repo_root: string | null;
  git_dir: string | null;
  git_common_dir: string | null;
  in_progress_operation: GitInProgressOperation | null;
  branch: {
    head: string | null;
    oid: string | null;
    detached: boolean;
    unborn: boolean;
    upstream: string | null;
    ahead: number | null;
    behind: number | null;
  };
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
  };
  dirty: boolean;
  truncated: boolean;
  omitted_paths: number;
  has_custom_filters: boolean;
  unavailable_reason: string | null;
  observed_at: string;
  execution_node: 'local';
  read_only: true;
}

export interface GitDiscoveredWorktree {
  path: string;
  exists: boolean;
  head_oid: string | null;
  branch_ref: string | null;
  branch_name: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  locked_reason: string | null;
  prunable: boolean;
  prunable_reason: string | null;
  is_primary: boolean;
  is_current: boolean;
}

export interface GitWorktreeDiscovery {
  is_git_repo: boolean;
  repo_root: string | null;
  subproject_prefix: string;
  repository_root_outside_workspace: boolean;
  worktrees: GitDiscoveredWorktree[];
  observed_at: string;
  execution_node: 'local';
  read_only: true;
}

export interface GitBranchInfo {
  name: string;
  full_ref: string;
  oid: string;
  head: boolean;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  gone: boolean;
  worktree_path: string | null;
  committed_at: string | null;
}

export interface GitBranchesPage {
  is_git_repo: boolean;
  branches: GitBranchInfo[];
  next_cursor: string | null;
  truncated: boolean;
  execution_node: 'local';
  read_only: true;
}

export interface GitCommitInfo {
  oid: string;
  short_oid: string;
  parents: string[];
  subject: string;
  author_name: string;
  committed_at: string;
}

export interface GitLogPage {
  is_git_repo: boolean;
  unborn: boolean;
  commits: GitCommitInfo[];
  next_cursor: string | null;
  truncated: boolean;
  execution_node: 'local';
  read_only: true;
}

export interface GitTreeEntry {
  mode: string;
  type: string;
  oid: string;
}

export interface GitDiffRawEntry {
  old_mode: string;
  new_mode: string;
  old_oid: string;
  new_oid: string;
  status: string;
}

interface SpawnGitOptions {
  cwd: string;
  args: string[];
  includeSystemConfig?: boolean;
  safeConfig?: readonly string[];
  maxStdoutBytes?: number;
  timeoutMs?: number;
  stdin?: Buffer | string;
}

interface SpawnGitResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  truncated: boolean;
}

function nullConfigPath() {
  return process.platform === 'win32' ? 'NUL' : '/dev/null';
}

function canonicalFsKey(target: string) {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function spawnGit(options: SpawnGitOptions): Promise<SpawnGitResult> {
  const maxStdout = options.maxStdoutBytes ?? 1048576;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const env: NodeJS.ProcessEnv = {
    ...commandEnvironment(),
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    ...(options.includeSystemConfig
      ? {}
      : {
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: nullConfigPath(),
        }),
  };
  const prefixArgs = [
    '--no-pager',
    '--no-optional-locks',
    '--literal-pathspecs',
    ...(options.safeConfig ?? []),
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.untrackedCache=false',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'diff.external=',
    '-c',
    'protocol.ext.allow=never',
    '-c',
    'core.pager=cat',
    '-c',
    'status.relativePaths=true',
  ];

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let truncated = false;

  const child = spawn('git', [...prefixArgs, ...options.args], {
    cwd: options.cwd,
    env,
    shell: false,
    windowsHide: true,
    stdio: [options.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });

  const timer = setTimeout(() => child.kill(), timeoutMs);
  child.stdout!.on('data', (b: Buffer) => {
    const room = Math.max(0, maxStdout - stdoutBytes);
    if (b.length > room) truncated = true;
    if (room <= 0) return;
    const slice = b.length > room ? b.subarray(0, room) : b;
    stdoutChunks.push(slice);
    stdoutBytes += slice.length;
  });
  child.stderr!.on('data', (b: Buffer) => {
    const room = Math.max(0, 8192 - stderrBytes);
    if (room <= 0) return;
    const slice = b.length > room ? b.subarray(0, room) : b;
    stderrChunks.push(slice);
    stderrBytes += slice.length;
  });

  if (options.stdin !== undefined && child.stdin) {
    child.stdin.on('error', () => {
      /* Child may exit early before consuming all stdin. */
    });
    child.stdin.end(options.stdin);
  }

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', () => reject(new Error('Git executable is unavailable.')));
    child.once('close', resolve);
  }).finally(() => clearTimeout(timer));

  return {
    code,
    stdout: Buffer.concat(stdoutChunks, stdoutBytes),
    stderr: Buffer.concat(stderrChunks, stderrBytes).toString('utf8'),
    truncated,
  };
}

function configCacheKey(cwd: string, identityKey?: string) {
  return `${identityKey ?? ''}\0${canonicalFsKey(cwd)}`;
}

async function probeSafeConfig(
  cwd: string,
  identityKey?: string,
  options: { bypassCache?: boolean } = {},
): Promise<CachedSafeConfig> {
  const key = configCacheKey(cwd, identityKey);
  const now = Date.now();
  if (!options.bypassCache) {
    const cached = safeConfigCache.get(key);
    if (cached && cached.expiresAt > now) return cached;
    const pending = inFlightSafeConfig.get(key);
    if (pending) return pending;
  }

  const task = (async (): Promise<CachedSafeConfig> => {
    const [safeResult, filterResult] = await Promise.all([
      // Safe config fallback uses built-in Git defaults.
      spawnGit({
        cwd,
        args: ['config', '--null', '--get-regexp', SAFE_GIT_CONFIG_REGEX],
        includeSystemConfig: true,
        timeoutMs: 5000,
      }).catch(() => null),
      // Check repo-local/worktree custom filters (ignoring unrelated global git-lfs installs).
      // Non-git directories have none.
      spawnGit({
        cwd,
        args: ['config', '--name-only', '--get-regexp', CUSTOM_FILTER_REGEX],
        includeSystemConfig: false,
        timeoutMs: 5000,
      }).catch(() => null),
    ]);

    const effective = new Map<string, string>();
    if (safeResult?.code === 0) {
      for (const entry of safeResult.stdout.toString('utf8').split('\0')) {
        if (!entry) continue;
        const nl = entry.indexOf('\n');
        const rawKey = (nl >= 0 ? entry.slice(0, nl) : entry).trim().toLowerCase();
        const rawVal = (nl >= 0 ? entry.slice(nl + 1) : 'true').trim();
        if (SAFE_GIT_CONFIG_KEYS.has(rawKey) && SAFE_GIT_CONFIG_VALUE.test(rawVal)) {
          effective.set(rawKey, rawVal);
        }
      }
    }

    const customFilters: string[] = [];
    if (filterResult?.code === 0) {
      for (const line of filterResult.stdout.toString('utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) customFilters.push(trimmed);
      }
    }

    const args: string[] = [];
    for (const [k, v] of effective) {
      args.push('-c', `${k}=${v}`);
    }
    const entry: CachedSafeConfig = {
      args,
      customFilters,
      expiresAt: Date.now() + GIT_CONFIG_CACHE_TTL_MS,
    };
    safeConfigCache.set(key, entry);
    return entry;
  })();

  if (!options.bypassCache) {
    inFlightSafeConfig.set(key, task);
    void task.finally(() => {
      if (inFlightSafeConfig.get(key) === task) inFlightSafeConfig.delete(key);
    });
  }
  return task;
}

export function invalidateGitReadCaches(identityKey?: string) {
  if (!identityKey) {
    safeConfigCache.clear();
    numstatCache.clear();
    untrackedLinesCache.clear();
    return;
  }
  const prefix = `${identityKey}\0`;
  for (const key of safeConfigCache.keys()) {
    if (key.startsWith(prefix)) safeConfigCache.delete(key);
  }
  for (const key of numstatCache.keys()) {
    if (key.startsWith(prefix)) numstatCache.delete(key);
  }
  for (const key of untrackedLinesCache.keys()) {
    if (key.startsWith(prefix)) untrackedLinesCache.delete(key);
  }
}

export async function safeGitConfigArgs(
  cwd: string,
  identityKey?: string,
  options: { bypassCache?: boolean } = {},
): Promise<string[]> {
  const probed = await probeSafeConfig(cwd, identityKey, options);
  return [...probed.args];
}

export async function detectCustomGitFilters(
  cwd: string,
  identityKey?: string,
  options: { bypassCache?: boolean } = {},
): Promise<string[]> {
  const probed = await probeSafeConfig(cwd, identityKey, options);
  return [...probed.customFilters];
}

async function run(files: Files, args: string[], safeConfig?: readonly string[]) {
  await files.rootCheck();
  const effectiveSafeConfig = safeConfig ?? (await safeGitConfigArgs(files.root, files.rootIdentity));
  let res: SpawnGitResult;
  try {
    res = await spawnGit({
      cwd: files.root,
      args,
      safeConfig: effectiveSafeConfig,
      maxStdoutBytes: 1048576,
      timeoutMs: 10_000,
    });
  } catch (error) {
    fail('GIT_UNAVAILABLE', error instanceof Error ? error.message : 'Git executable is unavailable.');
  }
  if (res.code !== 0)
    fail('GIT_UNAVAILABLE', 'Git query failed: ' + res.stderr.slice(0, 1000));
  return {
    text: res.stdout.toString('utf8'),
    truncated: res.truncated,
    execution_node: 'local' as const,
    read_only: true as const,
  };
}

function isNotGitError(stderr: string) {
  return /not a git repository|not inside a git repository/i.test(stderr);
}

function isUnbornHeadError(stderr: string) {
  return /does not have any commits yet|bad (?:default )?revision ['`"]HEAD['`"]|unknown revision or path not in the working tree/i.test(
    stderr,
  );
}

export async function gitRepoInfo(files: Files): Promise<GitRepoInfo> {
  try {
    await files.rootCheck();
  } catch (error) {
    return {
      is_git_repo: false,
      repo_root: null,
      subproject_prefix: '',
      repository_root_outside_workspace: false,
      git_dir: null,
      git_common_dir: null,
      unavailable_reason: error instanceof Error ? error.message : 'Workspace directory is unavailable.',
    };
  }
  let res: SpawnGitResult;
  try {
    res = await spawnGit({
      cwd: files.root,
      args: [
        'rev-parse',
        '--is-inside-work-tree',
        '--show-toplevel',
        '--show-prefix',
        '--git-dir',
        '--git-common-dir',
      ],
      timeoutMs: 10_000,
    });
  } catch (error) {
    return {
      is_git_repo: false,
      repo_root: null,
      subproject_prefix: '',
      repository_root_outside_workspace: false,
      git_dir: null,
      git_common_dir: null,
      unavailable_reason: error instanceof Error ? error.message : 'Git executable is unavailable.',
    };
  }
  if (res.code !== 0) {
    if (isNotGitError(res.stderr)) {
      return {
        is_git_repo: false,
        repo_root: null,
        subproject_prefix: '',
        repository_root_outside_workspace: false,
        git_dir: null,
        git_common_dir: null,
      };
    }
    return {
      is_git_repo: false,
      repo_root: null,
      subproject_prefix: '',
      repository_root_outside_workspace: false,
      git_dir: null,
      git_common_dir: null,
      unavailable_reason: res.stderr.trim().slice(0, 500) || 'Git query failed.',
    };
  }
  const raw = res.stdout.toString('utf8').replace(/\r\n/g, '\n');
  const lines = raw.endsWith('\n') ? raw.slice(0, -1).split('\n') : raw.split('\n');
  const insideWorkTree = lines[0]?.trim() === 'true';
  if (!insideWorkTree || lines.length < 5) {
    return {
      is_git_repo: false,
      repo_root: null,
      subproject_prefix: '',
      repository_root_outside_workspace: false,
      git_dir: null,
      git_common_dir: null,
    };
  }
  const repoRoot = path.resolve(lines[1].trim());
  const rawPrefix = (lines[2] ?? '').trimEnd();
  const subprojectPrefix = rawPrefix.replace(/\/+$/, '');
  const gitDir = path.resolve(files.root, lines[3].trim());
  const gitCommonDir = path.resolve(files.root, lines[4].trim());
  return {
    is_git_repo: true,
    repo_root: repoRoot,
    subproject_prefix: subprojectPrefix,
    repository_root_outside_workspace: Boolean(subprojectPrefix),
    git_dir: gitDir,
    git_common_dir: gitCommonDir,
  };
}

/** Current HEAD commit only: one read-only Git process, no status scan or hashing.
 * Null for a non-Git directory, an unborn branch or an unavailable Git. */
export async function gitHeadOid(files: Files): Promise<string | null> {
  try {
    await files.rootCheck();
    const res = await spawnGit({
      cwd: files.root,
      args: ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
      timeoutMs: 10_000,
    });
    const oid = res.stdout.toString('utf8').trim();
    return res.code === 0 && /^[0-9a-f]{40,64}$/.test(oid) ? oid : null;
  } catch {
    return null;
  }
}

function nthSpaceIndex(text: string, count: number): number {
  let index = -1;
  for (let i = 0; i < count; i++) {
    index = text.indexOf(' ', index + 1);
    if (index < 0) return -1;
  }
  return index;
}

export async function detectGitInProgressOperation(
  gitDir: string | null,
): Promise<GitInProgressOperation | null> {
  if (!gitDir) return null;
  const exists = (name: string) =>
    fs
      .lstat(path.join(gitDir, name))
      .then(() => true)
      .catch(() => false);
  const [mergeHead, rebaseMerge, rebaseApply, rebaseHead, cherryPickHead, revertHead, bisectLog] =
    await Promise.all([
      exists('MERGE_HEAD'),
      exists('rebase-merge'),
      exists('rebase-apply'),
      exists('REBASE_HEAD'),
      exists('CHERRY_PICK_HEAD'),
      exists('REVERT_HEAD'),
      exists('BISECT_LOG'),
    ]);
  if (mergeHead) return 'merge';
  if (rebaseMerge || rebaseApply || rebaseHead) return 'rebase';
  if (cherryPickHead) return 'cherry_pick';
  if (revertHead) return 'revert';
  if (bisectLog) return 'bisect';
  return null;
}

export async function gitSummary(
  files: Files,
  options: { bypassCache?: boolean } = {},
): Promise<GitCheckoutSummary> {
  const key = `${files.rootIdentity}\0${canonicalFsKey(files.root)}`;
  if (!options.bypassCache) {
    const existing = inFlightSummary.get(key);
    if (existing) return existing;
  }

  const task = computeGitSummary(files, options);
  if (!options.bypassCache) {
    inFlightSummary.set(key, task);
    void task.finally(() => {
      if (inFlightSummary.get(key) === task) inFlightSummary.delete(key);
    });
  }
  return task;
}

async function computeGitSummary(
  files: Files,
  options: { bypassCache?: boolean },
): Promise<GitCheckoutSummary> {
  const observedAt = new Date().toISOString();
  const emptyBranch: GitCheckoutSummary['branch'] = {
    head: null,
    oid: null,
    detached: false,
    unborn: false,
    upstream: null,
    ahead: null,
    behind: null,
  };
  const emptyCounts: GitCheckoutSummary['counts'] = {
    staged: 0,
    unstaged: 0,
    untracked: 0,
    conflicted: 0,
  };

  const [repo, probed] = await Promise.all([
    gitRepoInfo(files),
    probeSafeConfig(files.root, files.rootIdentity, options),
  ]);
  if (!repo.is_git_repo) {
    return {
      state: repo.unavailable_reason ? 'unavailable' : 'not_git',
      is_git_repo: false,
      repository_root_outside_workspace: false,
      subproject_prefix: '',
      repo_root: null,
      git_dir: null,
      git_common_dir: null,
      in_progress_operation: null,
      branch: emptyBranch,
      counts: emptyCounts,
      dirty: false,
      truncated: false,
      omitted_paths: 0,
      has_custom_filters: false,
      unavailable_reason: repo.unavailable_reason ?? null,
      observed_at: observedAt,
      execution_node: 'local',
      read_only: true,
    };
  }

  let res: SpawnGitResult;
  try {
    res = await spawnGit({
      cwd: files.root,
      args: [
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--untracked-files=normal',
        '--ignore-submodules=dirty',
        '--',
        '.',
      ],
      safeConfig: probed.args,
      maxStdoutBytes: 1048576,
      timeoutMs: 10_000,
    });
  } catch (error) {
    return {
      state: 'unavailable',
      is_git_repo: true,
      repository_root_outside_workspace: repo.repository_root_outside_workspace,
      subproject_prefix: repo.subproject_prefix,
      repo_root: repo.repo_root,
      git_dir: repo.git_dir,
      git_common_dir: repo.git_common_dir,
      in_progress_operation: null,
      branch: emptyBranch,
      counts: emptyCounts,
      dirty: false,
      truncated: false,
      omitted_paths: 0,
      has_custom_filters: probed.customFilters.length > 0,
      unavailable_reason: error instanceof Error ? error.message : 'Git executable is unavailable.',
      observed_at: observedAt,
      execution_node: 'local',
      read_only: true,
    };
  }
  if (res.code !== 0) {
    return {
      state: 'unavailable',
      is_git_repo: true,
      repository_root_outside_workspace: repo.repository_root_outside_workspace,
      subproject_prefix: repo.subproject_prefix,
      repo_root: repo.repo_root,
      git_dir: repo.git_dir,
      git_common_dir: repo.git_common_dir,
      in_progress_operation: null,
      branch: emptyBranch,
      counts: emptyCounts,
      dirty: false,
      truncated: false,
      omitted_paths: 0,
      has_custom_filters: probed.customFilters.length > 0,
      unavailable_reason: res.stderr.trim().slice(0, 500) || 'Git status failed.',
      observed_at: observedAt,
      execution_node: 'local',
      read_only: true,
    };
  }

  const prefixWithSlash = repo.subproject_prefix ? repo.subproject_prefix + '/' : '';
  const scopeRepoPath = async (repoPath: string): Promise<string | null> => {
    const cleanRepoPath = repoPath.replace(/\/+$/, '');
    if (prefixWithSlash && !cleanRepoPath.startsWith(prefixWithSlash)) return null;
    const rel = prefixWithSlash ? cleanRepoPath.slice(prefixWithSlash.length) : cleanRepoPath;
    if (!rel) return null;
    try {
      const normalized = relativePath(rel);
      await files.resolve(normalized, true);
      return normalized;
    } catch {
      return null;
    }
  };

  const branch = { ...emptyBranch };
  const counts = { ...emptyCounts };
  let omitted = 0;

  const chunks = res.stdout.toString('utf8').split('\0');
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (!chunk) continue;
    if (chunk.startsWith('# ')) {
      if (chunk.startsWith('# branch.oid ')) {
        const oid = chunk.slice('# branch.oid '.length).trim();
        if (oid === '(initial)') {
          branch.unborn = true;
          branch.oid = null;
        } else {
          branch.oid = oid;
        }
      } else if (chunk.startsWith('# branch.head ')) {
        const head = chunk.slice('# branch.head '.length).trim();
        if (head === '(detached)') {
          branch.detached = true;
          branch.head = null;
        } else {
          branch.head = head;
        }
      } else if (chunk.startsWith('# branch.upstream ')) {
        branch.upstream = chunk.slice('# branch.upstream '.length).trim() || null;
      } else if (chunk.startsWith('# branch.ab ')) {
        const match = chunk.slice('# branch.ab '.length).match(/^\+(\d+)\s+-(\d+)$/);
        if (match) {
          branch.ahead = Number(match[1]);
          branch.behind = Number(match[2]);
        }
      }
      continue;
    }

    const kind = chunk[0];
    if (kind === '1') {
      const xy = chunk.slice(2, 4);
      const pathStart = nthSpaceIndex(chunk, 8);
      if (pathStart < 0) continue;
      const scoped = await scopeRepoPath(chunk.slice(pathStart + 1));
      if (!scoped) {
        omitted++;
        continue;
      }
      if (xy[0] !== '.') counts.staged++;
      if (xy[1] !== '.') counts.unstaged++;
    } else if (kind === '2') {
      const xy = chunk.slice(2, 4);
      const pathStart = nthSpaceIndex(chunk, 9);
      const origPath = chunks[++i];
      if (pathStart < 0) continue;
      const scoped = await scopeRepoPath(chunk.slice(pathStart + 1));
      const origOk = !origPath || (await scopeRepoPath(origPath)) !== null;
      if (!scoped || !origOk) {
        omitted++;
        continue;
      }
      if (xy[0] !== '.') counts.staged++;
      if (xy[1] !== '.') counts.unstaged++;
    } else if (kind === 'u') {
      const pathStart = nthSpaceIndex(chunk, 10);
      if (pathStart < 0) continue;
      const scoped = await scopeRepoPath(chunk.slice(pathStart + 1));
      if (!scoped) {
        omitted++;
        continue;
      }
      counts.conflicted++;
    } else if (kind === '?') {
      const scoped = await scopeRepoPath(chunk.slice(2));
      if (!scoped) {
        omitted++;
        continue;
      }
      counts.untracked++;
    }
  }

  const dirty =
    counts.staged > 0 || counts.unstaged > 0 || counts.untracked > 0 || counts.conflicted > 0;
  const state: GitCheckoutState =
    counts.conflicted > 0 ? 'conflicted' : branch.unborn ? 'unborn' : 'ready';
  const inProgressOperation = await detectGitInProgressOperation(repo.git_dir);

  return {
    state,
    is_git_repo: true,
    repository_root_outside_workspace: repo.repository_root_outside_workspace,
    subproject_prefix: repo.subproject_prefix,
    repo_root: repo.repo_root,
    git_dir: repo.git_dir,
    git_common_dir: repo.git_common_dir,
    in_progress_operation: inProgressOperation,
    branch,
    counts,
    dirty,
    truncated: res.truncated,
    omitted_paths: omitted,
    has_custom_filters: probed.customFilters.length > 0,
    unavailable_reason: null,
    observed_at: observedAt,
    execution_node: 'local',
    read_only: true,
  };
}

export async function gitDiscoverWorktrees(files: Files): Promise<GitWorktreeDiscovery> {
  const observedAt = new Date().toISOString();
  const repo = await gitRepoInfo(files);
  if (!repo.is_git_repo || !repo.repo_root) {
    return {
      is_git_repo: false,
      repo_root: null,
      subproject_prefix: '',
      repository_root_outside_workspace: false,
      worktrees: [],
      observed_at: observedAt,
      execution_node: 'local',
      read_only: true,
    };
  }

  const res = await run(files, ['worktree', 'list', '--porcelain', '-z']);
  const currentKey = canonicalFsKey(repo.repo_root);
  const rawBlocks: Array<Record<string, string | boolean>> = [];
  let current: Record<string, string | boolean> | null = null;

  for (const token of res.text.split('\0')) {
    if (!token) {
      if (current) {
        rawBlocks.push(current);
        current = null;
      }
      continue;
    }
    if (token.startsWith('worktree ')) {
      if (current) rawBlocks.push(current);
      current = { worktree: token.slice('worktree '.length) };
      continue;
    }
    if (!current) continue;
    const space = token.indexOf(' ');
    if (space < 0) {
      current[token] = true;
    } else {
      current[token.slice(0, space)] = token.slice(space + 1);
    }
  }
  if (current) rawBlocks.push(current);

  const primaryIndex = rawBlocks.findIndex((block) => !block.bare);
  const worktrees: GitDiscoveredWorktree[] = [];
  for (let idx = 0; idx < rawBlocks.length; idx++) {
    const block = rawBlocks[idx];
    const rawPath = String(block.worktree ?? '');
    if (!rawPath) continue;
    const resolved = path.resolve(rawPath);
    const exists = await fs
      .lstat(resolved)
      .then((stat) => stat.isDirectory())
      .catch(() => false);
    const branchRef = typeof block.branch === 'string' ? block.branch : null;
    const branchName = branchRef?.startsWith('refs/heads/')
      ? branchRef.slice('refs/heads/'.length)
      : branchRef;
    worktrees.push({
      path: resolved,
      exists,
      head_oid: typeof block.HEAD === 'string' && !/^0+$/.test(block.HEAD) ? block.HEAD : null,
      branch_ref: branchRef,
      branch_name: branchName,
      detached: block.detached === true,
      bare: block.bare === true,
      locked: block.locked !== undefined,
      locked_reason: typeof block.locked === 'string' && block.locked ? block.locked : null,
      prunable: block.prunable !== undefined,
      prunable_reason: typeof block.prunable === 'string' && block.prunable ? block.prunable : null,
      is_primary: idx === primaryIndex,
      is_current: canonicalFsKey(resolved) === currentKey,
    });
  }

  return {
    is_git_repo: true,
    repo_root: repo.repo_root,
    subproject_prefix: repo.subproject_prefix,
    repository_root_outside_workspace: repo.repository_root_outside_workspace,
    worktrees,
    observed_at: observedAt,
    execution_node: 'local',
    read_only: true,
  };
}

function parseOffsetCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  if (!/^\d+$/.test(cursor)) fail('INVALID_REQUEST', 'Invalid pagination cursor.');
  const value = Number(cursor);
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000)
    fail('INVALID_REQUEST', 'Pagination cursor is out of range.');
  return value;
}

export async function gitBranches(
  files: Files,
  options: { limit?: number; cursor?: string } = {},
): Promise<GitBranchesPage> {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)));
  const offset = parseOffsetCursor(options.cursor);
  const repo = await gitRepoInfo(files);
  if (!repo.is_git_repo) {
    return {
      is_git_repo: false,
      branches: [],
      next_cursor: null,
      truncated: false,
      execution_node: 'local',
      read_only: true,
    };
  }

  const format =
    '%(refname:short)%00%(refname)%00%(objectname)%00%(HEAD)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(worktreepath)%00%(committerdate:iso-strict)%00';
  const res = await run(files, [
    'for-each-ref',
    '--sort=-committerdate',
    `--format=${format}`,
    'refs/heads',
  ]);

  const all: GitBranchInfo[] = [];
  const fields = res.text.split('\0');
  // Each record produces 8 NUL-terminated fields followed by a trailing newline in the next token.
  for (let i = 0; i + 7 < fields.length; i += 8) {
    const rawName = fields[i].replace(/^\r?\n/, '');
    if (!rawName && !fields[i + 1]) continue;
    const track = fields[i + 5] ?? '';
    const aheadMatch = track.match(/ahead\s+(\d+)/);
    const behindMatch = track.match(/behind\s+(\d+)/);
    const worktreeRaw = fields[i + 6] ?? '';
    all.push({
      name: rawName,
      full_ref: fields[i + 1] ?? '',
      oid: fields[i + 2] ?? '',
      head: (fields[i + 3] ?? '').trim() === '*',
      upstream: fields[i + 4] ? fields[i + 4] : null,
      ahead: aheadMatch ? Number(aheadMatch[1]) : null,
      behind: behindMatch ? Number(behindMatch[1]) : null,
      gone: /\bgone\b/.test(track),
      worktree_path: worktreeRaw ? path.resolve(worktreeRaw) : null,
      committed_at: fields[i + 7] ? fields[i + 7] : null,
    });
  }

  const page = all.slice(offset, offset + limit);
  const hasMore = offset + limit < all.length;
  return {
    is_git_repo: true,
    branches: page,
    next_cursor: hasMore ? String(offset + limit) : null,
    truncated: res.truncated || hasMore,
    execution_node: 'local',
    read_only: true,
  };
}

export async function gitLog(
  files: Files,
  options: { ref?: string; limit?: number; cursor?: string } = {},
): Promise<GitLogPage> {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 30)));
  const offset = parseOffsetCursor(options.cursor);
  const ref = options.ref?.trim() || 'HEAD';
  if (ref.startsWith('-') || /[\0\r\n]/.test(ref))
    fail('INVALID_REQUEST', 'Invalid Git revision reference.');

  const repo = await gitRepoInfo(files);
  if (!repo.is_git_repo) {
    return {
      is_git_repo: false,
      unborn: false,
      commits: [],
      next_cursor: null,
      truncated: false,
      execution_node: 'local',
      read_only: true,
    };
  }

  await files.rootCheck();
  const safeConfig = await safeGitConfigArgs(files.root, files.rootIdentity);
  let res: SpawnGitResult;
  try {
    res = await spawnGit({
      cwd: files.root,
      args: [
        'log',
        `--max-count=${limit + 1}`,
        ...(offset > 0 ? [`--skip=${offset}`] : []),
        '--format=%H%x1f%h%x1f%P%x1f%s%x1f%an%x1f%cI',
        '-z',
        ref,
        '--',
        '.',
      ],
      safeConfig,
      maxStdoutBytes: 1048576,
      timeoutMs: 10_000,
    });
  } catch (error) {
    fail('GIT_UNAVAILABLE', error instanceof Error ? error.message : 'Git executable is unavailable.');
  }

  if (res.code !== 0) {
    if (ref === 'HEAD' && isUnbornHeadError(res.stderr)) {
      return {
        is_git_repo: true,
        unborn: true,
        commits: [],
        next_cursor: null,
        truncated: false,
        execution_node: 'local',
        read_only: true,
      };
    }
    fail('GIT_UNAVAILABLE', 'Git log query failed: ' + res.stderr.slice(0, 1000));
  }

  const commits: GitCommitInfo[] = [];
  for (const record of res.stdout.toString('utf8').split('\0')) {
    if (!record) continue;
    const parts = record.split('\x1f');
    if (parts.length < 6) continue;
    commits.push({
      oid: parts[0],
      short_oid: parts[1],
      parents: parts[2] ? parts[2].split(' ').filter(Boolean) : [],
      subject: parts[3],
      author_name: parts[4],
      committed_at: parts[5],
    });
  }

  const hasMore = commits.length > limit;
  const page = hasMore ? commits.slice(0, limit) : commits;
  return {
    is_git_repo: true,
    unborn: false,
    commits: page,
    next_cursor: hasMore ? String(offset + limit) : null,
    truncated: res.truncated || hasMore,
    execution_node: 'local',
    read_only: true,
  };
}

export async function gitLsTreeBatch(
  cwd: string,
  identityKey: string,
  commit: string,
  repoPaths: readonly string[],
): Promise<Map<string, GitTreeEntry>> {
  const result = new Map<string, GitTreeEntry>();
  if (!repoPaths.length) return result;
  const safeConfig = await safeGitConfigArgs(cwd, identityKey);
  const res = await spawnGit({
    cwd,
    args: ['ls-tree', '-z', commit, '--', ...repoPaths],
    safeConfig,
    maxStdoutBytes: 2 * 1024 * 1024,
    timeoutMs: 15_000,
  });
  if (res.code !== 0) {
    fail('GIT_UNAVAILABLE', 'Git tree inspection failed: ' + res.stderr.slice(0, 1000));
  }
  for (const entry of res.stdout.toString('utf8').split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const header = entry.slice(0, tab);
    const repoPath = entry.slice(tab + 1);
    const match = header.match(/^([0-7]{6}) (blob|tree|commit) ([a-f0-9]{40,64})$/);
    if (match) {
      result.set(repoPath, { mode: match[1], type: match[2], oid: match[3] });
    }
  }
  return result;
}

export async function gitDiffRawBatch(
  cwd: string,
  identityKey: string,
  commit: string,
  repoPaths: readonly string[],
  options: { cached?: boolean } = {},
): Promise<Map<string, GitDiffRawEntry>> {
  const result = new Map<string, GitDiffRawEntry>();
  if (!repoPaths.length) return result;
  const safeConfig = await safeGitConfigArgs(cwd, identityKey);
  const res = await spawnGit({
    cwd,
    args: [
      'diff',
      ...(options.cached ? ['--cached'] : []),
      '--raw',
      '--no-abbrev',
      '-z',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--ignore-submodules=all',
      commit,
      '--',
      ...repoPaths,
    ],
    safeConfig,
    maxStdoutBytes: 2 * 1024 * 1024,
    timeoutMs: 15_000,
  });
  if (res.code !== 0) {
    fail('GIT_UNAVAILABLE', 'Git baseline diff failed: ' + res.stderr.slice(0, 1000));
  }
  const chunks = res.stdout.toString('utf8').split('\0');
  for (let i = 0; i + 1 < chunks.length; i += 2) {
    const header = chunks[i];
    const repoPath = chunks[i + 1];
    if (!header || !repoPath) continue;
    const match = header.match(/^:([0-7]{6}) ([0-7]{6}) ([a-f0-9]{7,64}) ([a-f0-9]{7,64}) ([A-Z]\d*)$/);
    if (match) {
      result.set(repoPath, {
        old_mode: match[1],
        new_mode: match[2],
        old_oid: match[3],
        new_oid: match[4],
        status: match[5],
      });
    }
  }
  return result;
}

export async function gitCatFileBatch(
  cwd: string,
  identityKey: string,
  oids: readonly string[],
): Promise<Map<string, Buffer>> {
  const unique = [...new Set(oids)];
  const result = new Map<string, Buffer>();
  if (!unique.length) return result;
  for (const oid of unique) {
    if (!/^[a-f0-9]{40,64}$/.test(oid)) fail('INVALID_REQUEST', 'Invalid Git object identifier.');
  }
  const safeConfig = await safeGitConfigArgs(cwd, identityKey);
  const res = await spawnGit({
    cwd,
    args: ['cat-file', '--batch'],
    safeConfig,
    stdin: unique.join('\n') + '\n',
    maxStdoutBytes: MAX_BATCH_BYTES,
    timeoutMs: 15_000,
  });
  if (res.truncated) fail('OUTPUT_LIMIT', 'Git batch object output exceeded limit.');
  if (res.code !== 0) {
    fail('GIT_UNAVAILABLE', 'Git batch object read failed: ' + res.stderr.slice(0, 1000));
  }
  const buf = res.stdout;
  let offset = 0;
  while (offset < buf.length) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl < 0) break;
    const header = buf.subarray(offset, nl).toString('utf8').replace(/\r$/, '');
    offset = nl + 1;
    if (!header) continue;
    if (header.endsWith(' missing')) continue;
    const parts = header.split(' ');
    if (parts.length !== 3) fail('GIT_UNAVAILABLE', 'Unexpected Git batch object header.');
    const [oid, type, sizeStr] = parts;
    const size = Number(sizeStr);
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > buf.length) {
      fail('GIT_UNAVAILABLE', 'Truncated Git batch object stream.');
    }
    const body = Buffer.from(buf.subarray(offset, offset + size));
    offset += size;
    if (buf[offset] === 0x0a) offset += 1;
    if (type === 'blob') {
      if (body.length > 2 * 1024 * 1024) fail('OUTPUT_LIMIT', 'Git object output exceeded 2 MiB.');
      result.set(oid, body);
    }
  }
  return result;
}

export async function gitHashObjectBatch(
  cwd: string,
  identityKey: string,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!paths.length) return result;
  for (const item of paths) {
    if (/[\0\r\n]/.test(item)) fail('INVALID_REQUEST', 'Invalid path for Git hashing.');
  }
  const safeConfig = await safeGitConfigArgs(cwd, identityKey);
  const res = await spawnGit({
    cwd,
    args: ['hash-object', '--stdin-paths'],
    safeConfig,
    stdin: paths.join('\n') + '\n',
    maxStdoutBytes: 1048576,
    timeoutMs: 15_000,
  });
  if (res.code !== 0) {
    fail('GIT_UNAVAILABLE', 'Git semantic object hash failed: ' + res.stderr.slice(0, 1000));
  }
  const lines = res.stdout
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== paths.length) {
    fail('GIT_UNAVAILABLE', 'Git semantic hash count did not match input paths.');
  }
  for (let i = 0; i < paths.length; i++) {
    result.set(paths[i], lines[i]);
  }
  return result;
}

async function readScopedNumstat(
  files: Files,
  summary: GitCheckoutSummary,
  safeConfig: readonly string[],
  trackedEntries: readonly GitStatusEntry[],
  statusCapped: boolean,
): Promise<{ entries: Map<string, NumstatEntry>; truncated: boolean }> {
  if (!statusCapped && trackedEntries.length === 0) {
    return { entries: new Map(), truncated: false };
  }

  const gitDir = summary.git_dir;
  const [headMtime, indexMtime] = gitDir
    ? await Promise.all([
        fs
          .stat(path.join(gitDir, 'HEAD'))
          .then((s) => s.mtimeMs)
          .catch(() => 0),
        fs
          .stat(path.join(gitDir, 'index'))
          .then((s) => s.mtimeMs)
          .catch(() => 0),
      ])
    : [0, 0];

  let worktreeSig = '';
  if (!statusCapped && trackedEntries.length <= 128) {
    const sigParts = await Promise.all(
      trackedEntries.map(async (entry) => {
        const st = await fs
          .lstat(path.join(files.root, ...entry.path.split('/')))
          .then((s) => `${s.mtimeMs}:${s.size}`)
          .catch(() => 'missing');
        return `${entry.status}:${entry.path}:${st}`;
      }),
    );
    worktreeSig = sigParts.join('\n');
  } else {
    worktreeSig = `capped:${trackedEntries.length}:${summary.counts.staged}:${summary.counts.unstaged}:${summary.counts.conflicted}`;
  }

  const cacheKey = `${files.rootIdentity}\0${canonicalFsKey(files.root)}\0${headMtime}\0${indexMtime}\0${summary.branch.oid ?? 'unborn'}\0${worktreeSig}`;
  const now = Date.now();
  const cached = numstatCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { entries: cached.entries, truncated: cached.truncated };
  }

  const numstatArgs = summary.branch.unborn
    ? [
        'diff',
        '--cached',
        '--numstat',
        '-z',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--relative',
        '--ignore-submodules=all',
        '--',
        '.',
      ]
    : [
        'diff',
        '--numstat',
        '-z',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--relative',
        '--ignore-submodules=all',
        'HEAD',
        '--',
        '.',
      ];

  let res: SpawnGitResult;
  try {
    res = await spawnGit({
      cwd: files.root,
      args: numstatArgs,
      safeConfig,
      maxStdoutBytes: 1048576,
      timeoutMs: 8_000,
    });
  } catch {
    return { entries: new Map(), truncated: true };
  }
  if (res.code !== 0) {
    return { entries: new Map(), truncated: true };
  }

  const map = new Map<string, NumstatEntry>();
  const records = res.stdout.toString('utf8').split('\0');
  for (const record of records) {
    if (!record) continue;
    const tab1 = record.indexOf('\t');
    if (tab1 < 0) continue;
    const tab2 = record.indexOf('\t', tab1 + 1);
    if (tab2 < 0) continue;
    const addedRaw = record.slice(0, tab1);
    const deletedRaw = record.slice(tab1 + 1, tab2);
    const relPath = record.slice(tab2 + 1);
    if (!relPath) continue;
    let normalized: string;
    try {
      normalized = relativePath(relPath);
      await files.resolve(normalized, true);
    } catch {
      continue;
    }
    if (addedRaw === '-' || deletedRaw === '-') {
      map.set(normalized, { binary: true, additions: null, deletions: null });
    } else {
      map.set(normalized, {
        binary: false,
        additions: Number(addedRaw) || 0,
        deletions: Number(deletedRaw) || 0,
      });
    }
  }

  if (numstatCache.size >= MAX_NUMSTAT_CACHE_ENTRIES) {
    for (const [k, v] of numstatCache) {
      if (v.expiresAt <= now) numstatCache.delete(k);
    }
    if (numstatCache.size >= MAX_NUMSTAT_CACHE_ENTRIES) {
      const oldest = numstatCache.keys().next().value;
      if (oldest !== undefined) numstatCache.delete(oldest);
    }
  }
  numstatCache.set(cacheKey, {
    entries: map,
    truncated: res.truncated,
    expiresAt: Date.now() + GIT_NUMSTAT_CACHE_TTL_MS,
  });
  return { entries: map, truncated: res.truncated };
}

type UntrackedLineStat = { binary: boolean; additions: number | null };
type CachedUntrackedLines = {
  entries: Map<string, UntrackedLineStat>;
  totalAdditions: number;
  binaryFiles: number;
  truncated: boolean;
  expiresAt: number;
};

const untrackedLinesCache = new Map<string, CachedUntrackedLines>();
const MAX_UNTRACKED_LINE_FILES = 500;
const MAX_UNTRACKED_FILE_BYTES = 512 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 8 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;

async function readUntrackedLineStats(
  files: Files,
  untrackedEntries: readonly GitStatusEntry[],
): Promise<{
  entries: Map<string, UntrackedLineStat>;
  totalAdditions: number;
  binaryFiles: number;
  truncated: boolean;
}> {
  if (untrackedEntries.length === 0) {
    return { entries: new Map(), totalAdditions: 0, binaryFiles: 0, truncated: false };
  }

  const slice = untrackedEntries.slice(0, MAX_UNTRACKED_LINE_FILES);
  let truncated = untrackedEntries.length > MAX_UNTRACKED_LINE_FILES;

  const meta = await Promise.all(
    slice.map(async (entry) => {
      const fullPath = path.join(files.root, ...entry.path.split('/'));
      try {
        const st = await fs.lstat(fullPath);
        if (!st.isFile()) return { path: entry.path, fullPath, size: -1, mtimeMs: 0 };
        return { path: entry.path, fullPath, size: st.size, mtimeMs: st.mtimeMs };
      } catch {
        return { path: entry.path, fullPath, size: -1, mtimeMs: 0 };
      }
    }),
  );

  const sig = meta.map((m) => `${m.path}:${m.mtimeMs}:${m.size}`).join('\n');
  const cacheKey = `${files.rootIdentity}\0${canonicalFsKey(files.root)}\0${sig}`;
  const now = Date.now();
  const cached = untrackedLinesCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return {
      entries: cached.entries,
      totalAdditions: cached.totalAdditions,
      binaryFiles: cached.binaryFiles,
      truncated: cached.truncated || truncated,
    };
  }

  const map = new Map<string, UntrackedLineStat>();
  let totalAdditions = 0;
  let binaryFiles = 0;
  let totalBytes = 0;

  const readable: Array<{ path: string; fullPath: string; size: number }> = [];
  for (const item of meta) {
    if (item.size < 0) continue;
    if (item.size === 0) {
      map.set(item.path, { binary: false, additions: 0 });
      continue;
    }
    if (item.size > MAX_UNTRACKED_FILE_BYTES || totalBytes + item.size > MAX_UNTRACKED_TOTAL_BYTES) {
      truncated = true;
      continue;
    }
    totalBytes += item.size;
    readable.push({ path: item.path, fullPath: item.fullPath, size: item.size });
  }

  const READ_CONCURRENCY = 16;
  for (let offset = 0; offset < readable.length; offset += READ_CONCURRENCY) {
    const batch = readable.slice(offset, offset + READ_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (item) => {
        try {
          const buf = await fs.readFile(item.fullPath);
          const sniffLen = Math.min(buf.length, BINARY_SNIFF_BYTES);
          for (let i = 0; i < sniffLen; i++) {
            if (buf[i] === 0) return { path: item.path, binary: true, additions: null as number | null };
          }
          let lines = 0;
          for (let i = 0; i < buf.length; i++) {
            if (buf[i] === 0x0a) lines++;
          }
          if (buf.length > 0 && buf[buf.length - 1] !== 0x0a) lines++;
          return { path: item.path, binary: false, additions: lines };
        } catch {
          return null;
        }
      }),
    );
    for (const r of results) {
      if (!r) continue;
      if (r.binary) {
        binaryFiles++;
        map.set(r.path, { binary: true, additions: null });
      } else {
        totalAdditions += r.additions ?? 0;
        map.set(r.path, { binary: false, additions: r.additions });
      }
    }
  }

  if (untrackedLinesCache.size >= MAX_NUMSTAT_CACHE_ENTRIES) {
    for (const [k, v] of untrackedLinesCache) {
      if (v.expiresAt <= now) untrackedLinesCache.delete(k);
    }
    if (untrackedLinesCache.size >= MAX_NUMSTAT_CACHE_ENTRIES) {
      const oldest = untrackedLinesCache.keys().next().value;
      if (oldest !== undefined) untrackedLinesCache.delete(oldest);
    }
  }
  untrackedLinesCache.set(cacheKey, {
    entries: map,
    totalAdditions,
    binaryFiles,
    truncated,
    expiresAt: Date.now() + GIT_NUMSTAT_CACHE_TTL_MS,
  });

  return { entries: map, totalAdditions, binaryFiles, truncated };
}

export async function gitStatus(
  files: Files,
  maxEntries = DEFAULT_MAX_STATUS_ENTRIES,
  options: { includeStats?: boolean } = {},
): Promise<{
  text: string;
  truncated: boolean;
  execution_node: 'local';
  read_only: true;
  format: 'porcelain-v1-z';
  entries: GitStatusEntry[];
  omitted_paths: number;
  repository_root_outside_workspace: boolean;
  stats?: GitWorkingTreeStats;
  repo_state?: GitCommitReadiness;
}> {
  // Porcelain v1 always reports paths from the repository root, even from a subproject.
  const safeConfig = await safeGitConfigArgs(files.root, files.rootIdentity);
  const [prefixResult, result] = await Promise.all([
    run(files, ['rev-parse', '--show-prefix'], safeConfig),
    run(
      files,
      [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--ignore-submodules=all',
        '--',
        '.',
      ],
      safeConfig,
    ),
  ]);
  const prefix = prefixResult.text.trimEnd();
  const scoped = (name: string) => {
    if (prefix && !name.startsWith(prefix))
      fail('SCOPE_DENIED', 'Git status entry is outside the project.');
    return prefix ? name.slice(prefix.length) : name;
  };
  const chunks = result.text.split('\0');
  const candidates: Array<{ status: string; name: string; original: string | null }> = [];
  let omitted = 0;
  let capped = false;
  for (let i = 0; i < chunks.length; i++) {
    if (!chunks[i]) continue;
    const status = chunks[i].slice(0, 2),
      repoName = chunks[i].slice(3);
    const repoOriginal = /[RC]/.test(status) ? chunks[++i] : undefined;
    if (candidates.length >= maxEntries) {
      capped = true;
      omitted++;
      continue;
    }
    try {
      const name = scoped(repoName),
        original = repoOriginal ? scoped(repoOriginal) : undefined;
      const normalized = relativePath(name);
      const normalizedOriginal = original ? relativePath(original) : null;
      candidates.push({ status, name: normalized, original: normalizedOriginal });
    } catch {
      omitted++;
    }
  }
  const entries: GitStatusEntry[] = [];
  const RESOLVE_CONCURRENCY = 32;
  for (let offset = 0; offset < candidates.length; offset += RESOLVE_CONCURRENCY) {
    const batch = candidates.slice(offset, offset + RESOLVE_CONCURRENCY);
    const resolved = await Promise.all(
      batch.map(async (item) => {
        try {
          await files.resolve(item.name, true);
          return { status: item.status, path: item.name, original_path: item.original };
        } catch {
          return null;
        }
      }),
    );
    for (const entry of resolved) {
      if (entry) entries.push(entry);
      else omitted++;
    }
  }

  const base = {
    ...result,
    truncated: result.truncated || capped,
    text: entries
      .map((e) => e.status + ' ' + e.path + '\0' + (e.original_path ? e.original_path + '\0' : ''))
      .join(''),
    format: 'porcelain-v1-z' as const,
    entries,
    omitted_paths: omitted,
    repository_root_outside_workspace: Boolean(prefix),
  };

  if (!options.includeStats) {
    return base;
  }

  const summary = await gitSummary(files);
  for (const entry of entries) {
    const status = entry.status;
    const untracked = status === '??';
    const conflicted = status.includes('U') || status === 'AA' || status === 'DD';
    const staged = !untracked && !conflicted && status[0] !== ' ' && status[0] !== '?';
    const unstaged = !untracked && !conflicted && status[1] !== ' ' && status[1] !== '?';
    entry.untracked = untracked;
    entry.conflicted = conflicted;
    entry.staged = staged;
    entry.unstaged = unstaged;
  }

  const trackedEntries = entries.filter((e) => !e.untracked);
  const untrackedEntries = entries.filter((e) => e.untracked);
  const [numstat, untrackedStats] = await Promise.all([
    readScopedNumstat(files, summary, safeConfig, trackedEntries, capped),
    readUntrackedLineStats(files, untrackedEntries),
  ]);

  for (const entry of entries) {
    if (entry.untracked) {
      const uStat = untrackedStats.entries.get(entry.path);
      if (uStat) {
        entry.additions = uStat.additions;
        entry.deletions = uStat.binary ? null : 0;
        entry.binary = uStat.binary;
      } else {
        entry.additions = null;
        entry.deletions = null;
        entry.binary = false;
      }
    } else {
      const stat = numstat.entries.get(entry.path);
      if (stat) {
        entry.additions = stat.additions;
        entry.deletions = stat.deletions;
        entry.binary = stat.binary;
      } else if (numstat.truncated || entry.conflicted) {
        entry.additions = null;
        entry.deletions = null;
        entry.binary = false;
      } else {
        entry.additions = 0;
        entry.deletions = 0;
        entry.binary = false;
      }
    }
  }

  let trackedAdditions = 0;
  let trackedDeletions = 0;
  let binaryFiles = untrackedStats.binaryFiles;
  for (const stat of numstat.entries.values()) {
    if (stat.binary) {
      binaryFiles++;
    } else {
      trackedAdditions += stat.additions ?? 0;
      trackedDeletions += stat.deletions ?? 0;
    }
  }

  let stagedFiles = 0;
  let unstagedFiles = 0;
  let untrackedFiles = 0;
  let conflictedFiles = 0;
  for (const entry of entries) {
    if (entry.staged) stagedFiles++;
    if (entry.unstaged) unstagedFiles++;
    if (entry.untracked) untrackedFiles++;
    if (entry.conflicted) conflictedFiles++;
  }

  const stats: GitWorkingTreeStats = {
    tracked_additions: trackedAdditions,
    tracked_deletions: trackedDeletions,
    untracked_additions: untrackedStats.totalAdditions,
    tracked_files: capped
      ? Math.max(trackedEntries.length, numstat.entries.size)
      : trackedEntries.length,
    staged_files: capped ? Math.max(stagedFiles, summary.counts.staged) : stagedFiles,
    unstaged_files: capped ? Math.max(unstagedFiles, summary.counts.unstaged) : unstagedFiles,
    untracked_files: capped ? Math.max(untrackedFiles, summary.counts.untracked) : untrackedFiles,
    conflicted_files: capped
      ? Math.max(conflictedFiles, summary.counts.conflicted)
      : conflictedFiles,
    binary_files: binaryFiles,
    truncated:
      result.truncated || capped || numstat.truncated || untrackedStats.truncated || summary.truncated,
    unborn: summary.branch.unborn,
  };

  const conflicted = summary.counts.conflicted > 0 || stats.conflicted_files > 0;
  let commitBlockedReason: string | null = null;
  if (!summary.is_git_repo || summary.state === 'unavailable') {
    commitBlockedReason = summary.unavailable_reason ?? 'Git repository state is unavailable.';
  } else if (summary.in_progress_operation) {
    const opLabel = summary.in_progress_operation.replace('_', '-');
    commitBlockedReason = `A Git ${opLabel} operation is in progress. Finish or abort it before committing.`;
  } else if (summary.branch.detached) {
    commitBlockedReason = 'Detached HEAD: switch to a branch before committing.';
  } else if (conflicted) {
    commitBlockedReason = 'Resolve merge conflicts before committing.';
  }

  const repo_state: GitCommitReadiness = {
    branch: summary.branch.head,
    oid: summary.branch.oid,
    detached: summary.branch.detached,
    unborn: summary.branch.unborn,
    upstream: summary.branch.upstream,
    ahead: summary.branch.ahead,
    behind: summary.branch.behind,
    in_progress_operation: summary.in_progress_operation,
    conflicted,
    can_commit: commitBlockedReason === null,
    commit_blocked_reason: commitBlockedReason,
  };

  return {
    ...base,
    stats,
    repo_state,
  };
}

export async function gitDiff(files: Files, name: string | undefined, staged: boolean) {
  if (name) await files.resolve(relativePath(name), true);
  const safeConfig = await safeGitConfigArgs(files.root, files.rootIdentity);
  const base = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--relative',
    '--ignore-submodules=all',
    ...(staged ? ['--cached'] : []),
  ];
  const names = await run(
    files,
    [...base, '--name-only', '-z', '--', name ? relativePath(name) : '.'],
    safeConfig,
  );
  const permitted: string[] = [];
  let omitted = 0,
    characters = 0;
  for (const filename of names.text.split('\0').filter(Boolean)) {
    try {
      relativePath(filename);
      await files.resolve(filename, true);
      if (permitted.length >= 64 || characters + filename.length > 16000) {
        omitted++;
        continue;
      }
      permitted.push(filename);
      characters += filename.length;
    } catch {
      omitted++;
    }
  }
  if (!permitted.length)
    return {
      text: '',
      truncated: names.truncated,
      execution_node: 'local',
      read_only: true,
      omitted_paths: omitted,
    };
  const result = await run(files, [...base, '--', ...permitted], safeConfig);
  return { ...result, truncated: result.truncated || names.truncated, omitted_paths: omitted };
}
