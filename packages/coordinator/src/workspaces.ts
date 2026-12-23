import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import type { Host } from '../../p0-host/src/host.ts';
import { Files, inside, relativePath } from '../../p0-host/src/files.ts';
import { commandShell } from '../../p0-host/src/command-shell.ts';
import { commandEnvironment } from '../../p0-host/src/commands.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import {
  detectCustomGitFilters,
  gitCatFileBatch,
  gitDiffRawBatch,
  gitHashObjectBatch,
  gitLsTreeBatch,
  gitStatus,
  gitSummary,
  safeGitConfigArgs,
  type GitStatusEntry,
} from '../../p0-host/src/git.ts';
import type { CheckoutMode, RepositoryAuthorizationScope } from '../../p0-host/src/checkouts.ts';
import { PRIMARY_CHECKOUT_ID } from './checkout-status-cache.ts';

export type WorktreeBootstrapStatus = 'none' | 'running' | 'ready' | 'ready_degraded' | 'failed';
export type BootstrapFailureMode = 'degrade' | 'fail';
/**
 * How several conversations share the project's primary directory.
 * - `parallel` (default): no turn-long exclusive lease; concurrent writers are
 *   detected by write preconditions, and the UI offers an isolated worktree.
 * - `exclusive`: legacy behaviour; a writing turn queues until the directory is free.
 */
export type PrimaryWritePolicy = 'parallel' | 'exclusive';
export type DefaultWorkLocation = 'primary' | 'new_worktree';

export interface WorktreePolicy {
  project_id: string;
  default_base_dir: string | null;
  subproject_checkout_mode: CheckoutMode;
  auto_seed_ignored_paths: string[];
  bootstrap_command_profile_id: string | null;
  /** Shell command run once in every new worktree, e.g. `npm ci`. Used instead of the profile. */
  bootstrap_command: string | null;
  on_bootstrap_failure: BootstrapFailureMode;
  primary_write_policy: PrimaryWritePolicy;
  default_work_location: DefaultWorkLocation;
  updated_at: string | null;
}

/** Project-root file listing extra untracked/ignored files to copy into new worktrees (gitignore syntax). */
export const WORKTREE_INCLUDE_FILE = '.worktreeinclude';
const MAX_WORKTREE_INCLUDE_FILES = 200;

export interface CreateWorkspaceInput {
  id: string;
  root?: string;
  ref?: string;
  branch?: string;
  create_branch?: boolean;
  checkout_mode?: CheckoutMode;
  seed_ignored_paths?: string[];
  bootstrap_profile_id?: string | null;
  run_bootstrap?: boolean;
  /** Return once the worktree exists; `setupRunning` tells when the setup command is done. */
  defer_bootstrap?: boolean;
}

type WorktreeSetup = { command: string } | { profile_id: string };

interface RunningSetup {
  settled: Promise<string | null>;
  operation_id: string | null;
  stopped: boolean;
}

const SETUP_TIMEOUT_MS = 30 * 60_000;

export interface WorkspaceRecord {
  id: string;
  project_id: string;
  root: string;
  code_root: string;
  subproject_prefix: string;
  base_commit: string;
  branch_ref: string | null;
  checkout_mode: CheckoutMode;
  physical_key: string | null;
  generation: number;
  status: string;
  bootstrap_status: WorktreeBootstrapStatus;
  bootstrap_error: string | null;
  created_at?: string;
}

type Row = Record<string, SQLOutputValue>;

/** Branches SwarmService creates for member and staging worktrees. */
function isSwarmBranch(branchRef: string): boolean {
  return branchRef.startsWith('refs/heads/swarm/');
}

function sanitizeBranchSlug(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'worktree';
}

function validateBranchName(name: string): string {
  const trimmed = name.trim();
  if (
    !trimmed ||
    trimmed.length > 200 ||
    trimmed.startsWith('-') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('.lock') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    trimmed.includes('\\') ||
    /[\x00-\x20\x7f~^:?*[]/.test(trimmed)
  ) {
    fail('INVALID_REQUEST', 'Invalid Git branch name.');
  }
  return trimmed;
}

const MAX_SEED_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Validate an Owner-configured local seed path (e.g. `.env.local`).
 * Unlike Agent-facing `relativePath`, this allows local ignored files like `.env.local`
 * because copying is Owner-authorized disk-to-disk and never exposes secrets to Agents.
 * Still strictly blocks traversal, absolute paths, drive letters, NUL/control chars, and `.git`.
 */
function normalizeOwnerSeedPath(raw: string): string {
  if (!raw || /[\x00-\x1f\x7f\\]/.test(raw)) {
    fail('INVALID_REQUEST', 'Invalid seed file path.');
  }
  const normalized = raw.replace(/^\/+/, '');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || !normalized) {
    fail('SCOPE_DENIED', 'Seed file path must be relative to the project root.');
  }
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0) fail('INVALID_REQUEST', 'Invalid seed file path.');
  for (const part of parts) {
    if (part === '.' || part === '..') {
      fail('SCOPE_DENIED', 'Seed file path must not contain traversal segments.');
    }
    if (part === '.git') {
      fail('SCOPE_DENIED', 'Refusing to seed Git metadata paths.');
    }
  }
  return parts.join('/');
}

async function assertNoSymlinkPath(baseDir: string, rel: string) {
  const parts = rel.split('/');
  let current = baseDir;
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg === '.git') fail('SCOPE_DENIED', 'Refusing to seed Git metadata paths.');
    current = path.join(current, seg);
    try {
      const st = await fs.lstat(current);
      if (st.isSymbolicLink()) fail('SCOPE_DENIED', `Refusing to follow symlink while seeding ${rel}.`);
      if (i < parts.length - 1 && !st.isDirectory()) {
        fail('INVALID_CONFIG', `Seed path parent is not a directory: ${rel}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
  return await fs.lstat(current);
}

async function seedIgnoredFiles(
  primaryCodeRoot: string,
  targetCodeRoot: string,
  relPaths: readonly string[],
): Promise<string[]> {
  const seeded: string[] = [];
  for (const raw of relPaths) {
    const rel = normalizeOwnerSeedPath(raw);
    const srcStat = await assertNoSymlinkPath(primaryCodeRoot, rel);
    if (!srcStat) continue;
    if (!srcStat.isFile()) fail('PATH_UNSUPPORTED', `Seed path must be a regular file: ${rel}`);
    if (srcStat.size > MAX_SEED_FILE_BYTES) {
      fail('OUTPUT_LIMIT', `Seed file exceeds 4 MiB limit: ${rel}`);
    }
    const srcPath = path.resolve(primaryCodeRoot, ...rel.split('/'));
    const realSrc = await fs.realpath(srcPath);
    if (!inside(primaryCodeRoot, realSrc)) {
      fail('SCOPE_DENIED', `Seed file resolves outside the project root: ${rel}`);
    }
    const dstPath = path.resolve(targetCodeRoot, ...rel.split('/'));
    if (!inside(targetCodeRoot, dstPath)) {
      fail('SCOPE_DENIED', `Seed destination resolves outside target checkout: ${rel}`);
    }
    const dstParentParts = rel.split('/').slice(0, -1);
    let walk = targetCodeRoot;
    for (const part of dstParentParts) {
      if (part === '.git') fail('SCOPE_DENIED', 'Refusing to seed Git metadata paths.');
      walk = path.join(walk, part);
      try {
        const st = await fs.lstat(walk);
        if (st.isSymbolicLink() || !st.isDirectory()) {
          fail('SCOPE_DENIED', `Unsafe target parent while seeding ${rel}.`);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          await fs.mkdir(walk);
        } else {
          throw error;
        }
      }
    }
    const existingDst = await fs.lstat(dstPath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (existingDst?.isSymbolicLink()) {
      fail('SCOPE_DENIED', `Refusing to overwrite symlink in target checkout: ${rel}`);
    }
    const bytes = await fs.readFile(realSrc);
    await fs.writeFile(dstPath, bytes, { mode: 0o600 });
    seeded.push(rel);
  }
  return seeded;
}

/**
 * Rewrite root-anchored `.worktreeinclude` lines (`/foo` or `!/foo`) so
 * `git ls-files --exclude-from` matches relative to `subprojectPrefix` rather
 * than the parent repository root.
 */
function rewriteSubprojectIncludePatterns(content: string, subprojectPrefix: string): string {
  const prefix = subprojectPrefix.replace(/^\/+|\/+$/g, '');
  if (!prefix) return content;
  return content
    .split(/\r?\n/)
    .map((line) => {
      if (!line || line.startsWith('#')) return line;
      if (line.startsWith('!/')) return '!/' + prefix + line.slice(1);
      if (line.startsWith('/')) return '/' + prefix + line;
      return line;
    })
    .join('\n');
}

/**
 * Resolve `.worktreeinclude` (gitignore syntax) to concrete untracked files in
 * the primary checkout. Oversized, symlinked and excess entries are skipped with
 * a warning instead of failing worktree creation.
 */
async function listWorktreeIncludes(
  primaryCodeRoot: string,
  safeConfig: readonly string[],
  subprojectPrefix = '',
): Promise<{ paths: string[]; warnings: string[] }> {
  const includeFile = path.join(primaryCodeRoot, WORKTREE_INCLUDE_FILE);
  const st = await fs.lstat(includeFile).catch(() => null);
  if (!st || !st.isFile()) return { paths: [], warnings: [] };
  let excludePath = includeFile;
  let tempExclude: string | null = null;
  if (subprojectPrefix) {
    const raw = await fs.readFile(includeFile, 'utf8');
    const rewritten = rewriteSubprojectIncludePatterns(raw, subprojectPrefix);
    if (rewritten !== raw) {
      tempExclude = path.join(os.tmpdir(), `crossnode-wtinclude-${randomUUID()}.txt`);
      await fs.writeFile(tempExclude, rewritten, { encoding: 'utf8', mode: 0o600 });
      excludePath = tempExclude;
    }
  }
  let listed: string[];
  try {
    listed = (
      await git(
        primaryCodeRoot,
        ['ls-files', '-z', '--others', '--ignored', '--exclude-from=' + excludePath],
        false,
        safeConfig,
      )
    )
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
  } finally {
    if (tempExclude) await fs.rm(tempExclude, { force: true }).catch(() => {});
  }
  const paths: string[] = [];
  const warnings: string[] = [];
  for (const rel of listed) {
    if (paths.length >= MAX_WORKTREE_INCLUDE_FILES) {
      warnings.push(
        `${WORKTREE_INCLUDE_FILE} matched more than ${MAX_WORKTREE_INCLUDE_FILES} files; the rest were not copied.`,
      );
      break;
    }
    let normalized: string;
    try {
      normalized = normalizeOwnerSeedPath(rel);
    } catch {
      warnings.push(`Skipped ${rel}: unsupported path in ${WORKTREE_INCLUDE_FILE}.`);
      continue;
    }
    let fileStat: Awaited<ReturnType<typeof fs.lstat>> | null;
    try {
      fileStat = await assertNoSymlinkPath(primaryCodeRoot, normalized);
    } catch {
      warnings.push(`Skipped ${normalized}: symlinked path is not copied.`);
      continue;
    }
    if (!fileStat || !fileStat.isFile()) continue;
    if (fileStat.size > MAX_SEED_FILE_BYTES) {
      warnings.push(`Skipped ${normalized}: larger than 4 MiB.`);
      continue;
    }
    const realSrc = await fs.realpath(path.resolve(primaryCodeRoot, ...normalized.split('/'))).catch(() => null);
    if (!realSrc || !inside(primaryCodeRoot, realSrc)) {
      warnings.push(`Skipped ${normalized}: resolves outside the project root.`);
      continue;
    }
    paths.push(normalized);
  }
  return { paths, warnings };
}

/**
 * Removes directory links inside a worktree, leaving what they point to alone. Git for Windows
 * follows junctions when it deletes a worktree, which would empty e.g. a shared `node_modules`.
 */
async function detachDirectoryLinks(dir: string): Promise<void> {
  if (process.platform !== 'win32') return;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      const pointsToFile = await fs.stat(target).then(
        (stat) => !stat.isDirectory(),
        () => false,
      );
      if (!pointsToFile) await fs.unlink(target);
    } else if (entry.isDirectory()) {
      await detachDirectoryLinks(target);
    }
  }
}

const DEFAULT_GIT_TIMEOUT_MS = 15_000;
const CHECKOUT_GIT_TIMEOUT_MS = 120_000;

function summarizeGitStderr(stderr: Buffer): string {
  const text = stderr
    .toString('utf8')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!text.length) return '';
  const summary = text.slice(0, 2).join(' | ');
  return summary.length > 240 ? summary.slice(0, 237) + '...' : summary;
}

/** The uncommitted files (edited or untracked) that Git refused to overwrite in a merge. */
export function parseOverwriteFiles(stderr: string): string[] {
  const lines = stderr.split(/\r?\n/);
  const files: string[] = [];
  let collecting = false;
  for (const line of lines) {
    if (!collecting) {
      if (/files would be overwritten by merge:/i.test(line)) {
        collecting = true;
      }
      continue;
    }
    if (/^\s*Please |^Aborting\b/i.test(line)) break;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^\s+/.test(line)) {
      files.push(trimmed);
    } else {
      break;
    }
  }
  return files;
}

function failIfMergeBlocked(files: string[]): void {
  if (!files.length) return;
  const preview =
    files.slice(0, 20).join(', ') + (files.length > 20 ? ` (+${files.length - 20} more)` : '');
  fail(
    'VERSION_CONFLICT',
    `Not merged. The merge would overwrite uncommitted file(s) in the primary directory: ${preview}. They were left untouched; commit, move, or remove them, then retry.`,
  );
}

async function findUntrackedMergeCollisions(
  gitCwd: string,
  branchRef: string,
  safeConfig: readonly string[],
): Promise<string[]> {
  const incomingBuf = await git(
    gitCwd,
    ['diff', '--name-only', '--diff-filter=AR', '-z', `HEAD..${branchRef}`],
    false,
    safeConfig,
  ).catch(() => Buffer.alloc(0));
  const incoming = incomingBuf.toString('utf8').split('\0').filter(Boolean);
  if (!incoming.length) return [];
  const collisions = new Set<string>();
  for (const rel of incoming) {
    const abs = path.join(gitCwd, rel);
    const exists = await fs
      .lstat(abs)
      .then(() => true)
      .catch(() => false);
    if (exists) {
      collisions.add(rel);
      continue;
    }
    // Check if an ancestor segment of `rel` exists as a non-directory file in primary.
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      const isFile = await fs
        .lstat(path.join(gitCwd, prefix))
        .then((st) => !st.isDirectory())
        .catch(() => false);
      if (isFile) {
        collisions.add(prefix);
        break;
      }
    }
  }
  return [...collisions];
}

async function git(
  cwd: string,
  args: string[],
  allowMissing = false,
  safeConfig: readonly string[] = [],
  options: { userConfig?: boolean; timeoutMs?: number; onStderr?: (raw: string) => void } = {},
) {
  // Checkout-producing commands use the owner's own Git configuration (LFS
  // filters, autocrlf, longpaths) exactly like their terminal would. Hooks,
  // fsmonitor and ext transports stay disabled either way.
  const isolation = options.userConfig
    ? {}
    : {
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      };
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const child = spawn(
    'git',
    [
      '--no-pager',
      '--literal-pathspecs',
      ...safeConfig,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'protocol.ext.allow=never',
      ...args,
    ],
    {
      cwd,
      env: {
        ...commandEnvironment(),
        GIT_TERMINAL_PROMPT: '0',
        ...isolation,
        GIT_OPTIONAL_LOCKS: '0',
      },
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let bytes = Buffer.alloc(0),
    stderrBytes = Buffer.alloc(0),
    overflow = false,
    timedOut = false;
  child.stdout.on('data', (b: Buffer) => {
    if (bytes.length + b.length > 2 * 1024 * 1024) overflow = true;
    bytes = Buffer.concat([bytes, b]).subarray(0, 2 * 1024 * 1024);
  });
  child.stderr.on('data', (b: Buffer) => {
    if (stderrBytes.length < 8192) {
      stderrBytes = Buffer.concat([stderrBytes, b]).subarray(0, 8192);
    }
  });
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  }).finally(() => clearTimeout(timer));
  if (overflow) fail('OUTPUT_LIMIT', 'Git object output exceeded 2 MiB.');
  if (timedOut) {
    fail(
      'GIT_UNAVAILABLE',
      `Git workspace operation timed out after ${Math.round(timeoutMs / 1000)}s. Inspect the managed workspace record before retrying.`,
    );
  }
  if (code !== 0 && !(allowMissing && code === 1)) {
    if (options.onStderr && stderrBytes.length > 0) {
      options.onStderr(stderrBytes.toString('utf8'));
    }
    const detail = summarizeGitStderr(stderrBytes);
    fail(
      'GIT_UNAVAILABLE',
      detail
        ? `Git workspace operation failed: ${detail}`
        : 'Git workspace operation failed. Inspect the managed workspace record before retrying.',
    );
  }
  return bytes;
}

async function resolveCommitIdentityArgs(codeRoot: string): Promise<string[]> {
  // Read effective user.name / user.email (repo-local overrides global/system)
  // without enabling hooks, fsmonitor, or global commit settings (e.g. gpgsign).
  const readKey = async (key: 'user.name' | 'user.email'): Promise<string | null> => {
    try {
      const buf = await git(codeRoot, ['config', '--get', key], true, [], { userConfig: true });
      const val = buf.toString('utf8').replace(/\r?\n$/, '').trim();
      if (!val || val.length > 256 || /[\x00-\x1f\x7f]/.test(val)) return null;
      return val;
    } catch {
      return null;
    }
  };
  const [name, email] = await Promise.all([readKey('user.name'), readKey('user.email')]);
  const args: string[] = [];
  if (name) args.push('-c', `user.name=${name}`);
  if (email) args.push('-c', `user.email=${email}`);
  return args;
}

export class Workspaces {
  db: DatabaseSync;
  private runningSetups = new Map<string, RunningSetup>();

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        root TEXT NOT NULL,
        base_commit TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_integrations(
        project_id TEXT NOT NULL,
        key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        result_json TEXT,
        PRIMARY KEY(project_id,key)
      );
      CREATE TABLE IF NOT EXISTS workspace_git_ops(
        project_id TEXT NOT NULL,
        key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        result_json TEXT,
        PRIMARY KEY(project_id,key)
      );
      CREATE TABLE IF NOT EXISTS project_worktree_policies(
        project_id TEXT PRIMARY KEY,
        default_base_dir TEXT,
        subproject_checkout_mode TEXT NOT NULL DEFAULT 'sparse_subproject',
        auto_seed_ignored_paths_json TEXT NOT NULL DEFAULT '[]',
        bootstrap_command_profile_id TEXT,
        on_bootstrap_failure TEXT NOT NULL DEFAULT 'degrade',
        updated_at TEXT NOT NULL
      );
    `);
    const policyColumns = new Set(
      db
        .prepare('PRAGMA table_info(project_worktree_policies)')
        .all()
        .map((c) => String(c.name)),
    );
    if (!policyColumns.has('primary_write_policy'))
      db.exec(
        "ALTER TABLE project_worktree_policies ADD COLUMN primary_write_policy TEXT NOT NULL DEFAULT 'parallel'",
      );
    if (!policyColumns.has('default_work_location'))
      db.exec(
        "ALTER TABLE project_worktree_policies ADD COLUMN default_work_location TEXT NOT NULL DEFAULT 'primary'",
      );
    if (!policyColumns.has('bootstrap_command'))
      db.exec('ALTER TABLE project_worktree_policies ADD COLUMN bootstrap_command TEXT');
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(workspaces)')
        .all()
        .map((c) => String(c.name)),
    );
    if (!columns.has('branch_ref')) db.exec('ALTER TABLE workspaces ADD COLUMN branch_ref TEXT');
    if (!columns.has('subproject_prefix')) {
      db.exec("ALTER TABLE workspaces ADD COLUMN subproject_prefix TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.has('code_root')) db.exec('ALTER TABLE workspaces ADD COLUMN code_root TEXT');
    if (!columns.has('checkout_mode')) {
      db.exec("ALTER TABLE workspaces ADD COLUMN checkout_mode TEXT NOT NULL DEFAULT 'full'");
    }
    if (!columns.has('physical_key')) db.exec('ALTER TABLE workspaces ADD COLUMN physical_key TEXT');
    if (!columns.has('generation')) {
      db.exec('ALTER TABLE workspaces ADD COLUMN generation INTEGER NOT NULL DEFAULT 1');
    }
    if (!columns.has('bootstrap_status')) {
      db.exec("ALTER TABLE workspaces ADD COLUMN bootstrap_status TEXT NOT NULL DEFAULT 'none'");
    }
    if (!columns.has('bootstrap_error')) {
      db.exec('ALTER TABLE workspaces ADD COLUMN bootstrap_error TEXT');
    }
    // Commands do not outlive the process that started them.
    db.exec(
      `UPDATE workspaces SET bootstrap_status='ready_degraded',
         bootstrap_error='The setup command was interrupted because Crossnode closed.'
       WHERE bootstrap_status='running'`,
    );
  }

  private decodeRow(row: Row, includeCreatedAt = false): WorkspaceRecord {
    const root = String(row.root);
    return {
      id: String(row.id),
      project_id: String(row.project_id),
      root,
      code_root: row.code_root ? String(row.code_root) : root,
      subproject_prefix: row.subproject_prefix ? String(row.subproject_prefix) : '',
      base_commit: String(row.base_commit),
      branch_ref: row.branch_ref == null ? null : String(row.branch_ref),
      checkout_mode:
        row.checkout_mode === 'sparse_subproject' ? 'sparse_subproject' : 'full',
      physical_key: row.physical_key == null ? null : String(row.physical_key),
      generation: Number(row.generation ?? 1),
      status: String(row.status),
      bootstrap_status: (row.bootstrap_status
        ? String(row.bootstrap_status)
        : 'none') as WorktreeBootstrapStatus,
      bootstrap_error: row.bootstrap_error == null ? null : String(row.bootstrap_error),
      ...(includeCreatedAt ? { created_at: String(row.created_at) } : {}),
    };
  }

  policyGet(projectId: string): WorktreePolicy {
    const row = this.db
      .prepare('SELECT * FROM project_worktree_policies WHERE project_id=?')
      .get(projectId) as Row | undefined;
    if (!row) {
      return {
        project_id: projectId,
        default_base_dir: null,
        subproject_checkout_mode: 'sparse_subproject',
        auto_seed_ignored_paths: [],
        bootstrap_command_profile_id: null,
        bootstrap_command: null,
        on_bootstrap_failure: 'degrade',
        primary_write_policy: 'parallel',
        default_work_location: 'primary',
        updated_at: null,
      };
    }
    let seedPaths: string[] = [];
    try {
      const parsed = JSON.parse(String(row.auto_seed_ignored_paths_json ?? '[]'));
      if (Array.isArray(parsed)) seedPaths = parsed.map(String);
    } catch {
      seedPaths = [];
    }
    return {
      project_id: projectId,
      default_base_dir: row.default_base_dir == null ? null : String(row.default_base_dir),
      subproject_checkout_mode:
        row.subproject_checkout_mode === 'full' ? 'full' : 'sparse_subproject',
      auto_seed_ignored_paths: seedPaths,
      bootstrap_command_profile_id:
        row.bootstrap_command_profile_id == null ? null : String(row.bootstrap_command_profile_id),
      bootstrap_command: row.bootstrap_command == null ? null : String(row.bootstrap_command),
      on_bootstrap_failure: row.on_bootstrap_failure === 'fail' ? 'fail' : 'degrade',
      primary_write_policy: row.primary_write_policy === 'exclusive' ? 'exclusive' : 'parallel',
      default_work_location:
        row.default_work_location === 'new_worktree' ? 'new_worktree' : 'primary',
      updated_at: String(row.updated_at),
    };
  }

  policySet(
    host: Host,
    patch: {
      default_base_dir?: string | null;
      subproject_checkout_mode?: CheckoutMode;
      auto_seed_ignored_paths?: string[];
      bootstrap_command_profile_id?: string | null;
      bootstrap_command?: string | null;
      on_bootstrap_failure?: BootstrapFailureMode;
      primary_write_policy?: PrimaryWritePolicy;
      default_work_location?: DefaultWorkLocation;
    },
  ): WorktreePolicy {
    const projectId = host.config.workspace.id;
    const current = this.policyGet(projectId);
    const defaultBaseDir =
      patch.default_base_dir === undefined
        ? current.default_base_dir
        : patch.default_base_dir === null
          ? null
          : path.resolve(patch.default_base_dir);
    if (defaultBaseDir !== null && !path.isAbsolute(defaultBaseDir)) {
      fail('INVALID_CONFIG', 'Default worktree base directory must be absolute.');
    }
    if (
      defaultBaseDir !== null &&
      (inside(host.files.root, defaultBaseDir) ||
        inside(defaultBaseDir, host.files.root) ||
        inside(host.config.state_dir, defaultBaseDir) ||
        inside(defaultBaseDir, host.config.state_dir))
    ) {
      fail('SCOPE_DENIED', 'Default worktree base directory must not overlap workspace or Host state.');
    }
    const seedPaths =
      patch.auto_seed_ignored_paths !== undefined
        ? patch.auto_seed_ignored_paths.map((item) => normalizeOwnerSeedPath(item))
        : current.auto_seed_ignored_paths;
    const profileId =
      patch.bootstrap_command_profile_id === undefined
        ? current.bootstrap_command_profile_id
        : patch.bootstrap_command_profile_id;
    if (
      profileId !== null &&
      !host.config.command_profiles.some((profile) => profile.id === profileId)
    ) {
      fail(
        'NOT_FOUND',
        'Bootstrap command profile must be an Owner-registered command profile on this project.',
      );
    }
    const command =
      patch.bootstrap_command === undefined
        ? current.bootstrap_command
        : patch.bootstrap_command?.trim() || null;
    const mode = patch.subproject_checkout_mode ?? current.subproject_checkout_mode;
    const onFailure = patch.on_bootstrap_failure ?? current.on_bootstrap_failure;
    const writePolicy = patch.primary_write_policy ?? current.primary_write_policy;
    const workLocation = patch.default_work_location ?? current.default_work_location;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO project_worktree_policies(
          project_id, default_base_dir, subproject_checkout_mode,
          auto_seed_ignored_paths_json, bootstrap_command_profile_id,
          bootstrap_command, on_bootstrap_failure, primary_write_policy, default_work_location,
          updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET
          default_base_dir=excluded.default_base_dir,
          subproject_checkout_mode=excluded.subproject_checkout_mode,
          auto_seed_ignored_paths_json=excluded.auto_seed_ignored_paths_json,
          bootstrap_command_profile_id=excluded.bootstrap_command_profile_id,
          bootstrap_command=excluded.bootstrap_command,
          on_bootstrap_failure=excluded.on_bootstrap_failure,
          primary_write_policy=excluded.primary_write_policy,
          default_work_location=excluded.default_work_location,
          updated_at=excluded.updated_at`,
      )
      .run(
        projectId,
        defaultBaseDir,
        mode,
        JSON.stringify(seedPaths),
        profileId,
        command,
        onFailure,
        writePolicy,
        workLocation,
        now,
      );
    return this.policyGet(projectId);
  }

  async authorizeRepo(host: Host, scope: RepositoryAuthorizationScope) {
    return host.checkouts.authorizeRepositoryScope(scope);
  }

  list(projectId: string): WorkspaceRecord[] {
    return this.db
      .prepare('SELECT * FROM workspaces WHERE project_id=? ORDER BY created_at')
      .all(projectId)
      .map((row) => this.decodeRow(row as Row, true));
  }

  get(host: Host, id: string): WorkspaceRecord {
    const row = this.db
      .prepare('SELECT * FROM workspaces WHERE id=? AND project_id=?')
      .get(id, host.config.workspace.id);
    if (!row) fail('NOT_FOUND', 'Managed workspace not found.');
    return this.decodeRow(row as Row, false);
  }

  /** True while the owner's setup command still runs in this worktree. */
  setupRunning(id: string): boolean {
    return this.runningSetups.has(id);
  }

  /** Resolves to null on success, otherwise to a description of the failure. */
  private startSetup(
    host: Host,
    id: string,
    setup: WorktreeSetup,
    onFailure: BootstrapFailureMode,
  ): Promise<string | null> {
    this.db
      .prepare("UPDATE workspaces SET bootstrap_status='running', bootstrap_error=NULL WHERE id=?")
      .run(id);
    const running: RunningSetup = {
      settled: Promise.resolve(null),
      operation_id: null,
      stopped: false,
    };
    this.runningSetups.set(id, running);
    running.settled = this.runSetup(host, id, setup, running)
      .then((error) => {
        if (running.stopped) return error; // The worktree is being removed.
        const outcome =
          error === null ? 'ready' : onFailure === 'fail' ? 'failed' : 'ready_degraded';
        this.db
          .prepare('UPDATE workspaces SET status=?, bootstrap_status=?, bootstrap_error=? WHERE id=?')
          .run(outcome, outcome, error, id);
        if (outcome !== 'ready') host.checkouts.markStatus(id, outcome);
        return error;
      })
      .finally(() => this.runningSetups.delete(id));
    return running.settled;
  }

  private async runSetup(
    host: Host,
    id: string,
    setup: WorktreeSetup,
    running: RunningSetup,
  ): Promise<string | null> {
    const label = 'command' in setup ? setup.command : setup.profile_id;
    try {
      const idempotencyKey = 'bootstrap_' + hash(id + ':' + label).slice(7, 47);
      let request: { tool: string; arguments: Record<string, unknown> };
      if ('command' in setup) {
        const shell = await commandShell();
        request = {
          tool: 'commands_exec',
          arguments: {
            executable: shell.executable,
            args: [...shell.args_prefix, setup.command],
            timeout_ms: SETUP_TIMEOUT_MS,
            idempotency_key: idempotencyKey,
          },
        };
      } else {
        request = {
          tool: 'commands_start',
          arguments: { profile_id: setup.profile_id, idempotency_key: idempotencyKey },
        };
      }
      const started = (await host.invokeLocalOwner(
        { protocol_version: '0.1', ...request },
        { checkout_id: id },
      )) as { data?: { id?: string }; id?: string };
      const opId = started?.data?.id ?? started?.id;
      if (!opId) return 'The setup command did not return an operation ID.';
      running.operation_id = opId;
      if (running.stopped) await this.cancelSetupCommand(host, opId);
      await host.commands.running.get(opId)?.done;
      const op = host.store.localGet(opId);
      const result = op.result as {
        exit_code?: number | null;
        timed_out?: boolean;
        stdout?: string;
        stderr?: string;
        error?: { message?: string } | null;
      } | null;
      if (op.status === 'succeeded' && result?.exit_code === 0) return null;
      const reason = result?.timed_out
        ? `did not finish within ${SETUP_TIMEOUT_MS / 60_000} minutes`
        : (result?.error?.message ??
          `exited with status=${op.status} exit_code=${String(result?.exit_code ?? 'null')}`);
      const output = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`.trim().slice(-1500);
      return `Setup command \`${label}\`: ${reason}.${output ? `\n${output}` : ''}`;
    } catch (err) {
      return `Setup command \`${label}\`: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async cancelSetupCommand(host: Host, operationId: string): Promise<void> {
    await host
      .invokeLocalOwner({
        protocol_version: '0.1',
        tool: 'commands_cancel',
        arguments: { operation_id: operationId },
      })
      .catch(() => undefined); // It may have just finished.
  }

  /** A running command would keep files of the worktree open. */
  private async stopSetup(host: Host, id: string): Promise<void> {
    const running = this.runningSetups.get(id);
    if (!running) return;
    running.stopped = true;
    if (running.operation_id) await this.cancelSetupCommand(host, running.operation_id);
    await running.settled.catch(() => undefined);
  }

  async create(host: Host, p: CreateWorkspaceInput) {
    const progress = { effects: false };
    try {
      return await this.createChecked(host, p, progress);
    } catch (error) {
      // Validation failures before the workspace row and `git worktree add`
      // are definite rejections, so callers can fix the input and retry.
      if (!progress.effects) markRequestRejected(error);
      throw error;
    }
  }

  private async createChecked(
    host: Host,
    p: CreateWorkspaceInput,
    progress: { effects: boolean },
  ) {
    await host.files.rootCheck();
    await host.checkouts.ensurePrimary();
    const policy = this.policyGet(host.config.workspace.id);
    if (this.db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(p.id))
      fail('VERSION_CONFLICT', 'Worktree ID already exists.');

    const [toplevel, filters] = await Promise.all([
      git(host.files.root, ['rev-parse', '--show-toplevel']).catch(() =>
        fail(
          'GIT_UNAVAILABLE',
          'This project is not inside a Git repository, so a worktree cannot be created.',
        ),
      ),
      detectCustomGitFilters(host.files.root, host.files.rootIdentity, { bypassCache: true }),
    ]);
    const repositoryRaw = toplevel.toString('utf8').trim();
    const repository = await fs.realpath(repositoryRaw);
    const relSub = path.relative(repository, host.files.root);
    const isSubproject =
      relSub !== '' && !relSub.startsWith('..') && !path.isAbsolute(relSub);
    const subprojectPrefix = isSubproject ? relSub.split(path.sep).join('/') : '';
    const checkoutMode: CheckoutMode = isSubproject
      ? (p.checkout_mode ?? policy.subproject_checkout_mode ?? 'sparse_subproject')
      : 'full';

    // Default worktrees go beside the Git repository root (never inside a
    // parent repository working tree when the project is a subdirectory).
    const repoParent = path.dirname(repository);
    const automaticBaseDir =
      policy.default_base_dir ??
      (repoParent && repoParent !== repository
        ? path.join(repoParent, '.crossnode-worktrees', host.config.workspace.id)
        : path.join(os.tmpdir(), 'crossnode-worktrees', host.config.workspace.id));
    const rawTarget = p.root ?? path.join(automaticBaseDir, p.id);
    if (!path.isAbsolute(rawTarget)) fail('INVALID_CONFIG', 'Worktree root must be absolute.');
    const target = path.resolve(rawTarget);
    if (
      inside(host.files.root, target) ||
      inside(target, host.files.root) ||
      inside(host.config.state_dir, target) ||
      inside(target, host.config.state_dir)
    )
      fail(
        'SCOPE_DENIED',
        'Choose a separate worktree directory outside the source workspace and state.',
      );
    if (
      await fs.lstat(target).then(
        () => true,
        () => false,
      )
    )
      fail('VERSION_CONFLICT', 'Worktree target must not exist.');

    const runsPolicySetup = p.bootstrap_profile_id === undefined && p.run_bootstrap !== false;
    const setupCommand = runsPolicySetup ? policy.bootstrap_command : null;
    const effectiveProfile =
      setupCommand !== null
        ? null
        : runsPolicySetup
          ? policy.bootstrap_command_profile_id
          : (p.bootstrap_profile_id ?? null);
    const setup: WorktreeSetup | null =
      setupCommand !== null
        ? { command: setupCommand }
        : effectiveProfile
          ? { profile_id: effectiveProfile }
          : null;
    if (
      effectiveProfile &&
      !host.config.command_profiles.some((profile) => profile.id === effectiveProfile)
    ) {
      fail(
        'NOT_FOUND',
        'Bootstrap command profile must be an Owner-registered command profile on this project.',
      );
    }

    // A sparse worktree materialises only this project's directory, so it
    // exposes nothing beyond what the project already grants. Only a full
    // parent-repository checkout (sibling directories on disk) needs consent.
    if (isSubproject && checkoutMode === 'full') {
      if (!(await host.checkouts.isRepositoryWorktreeAuthorized('full_repo'))) {
        fail(
          'REPO_SCOPE_REQUIRED',
          'Full repository worktree mode requires explicit full_repo authorization (workspaces.authorize_repo).',
        );
      }
    }

    const warnings: string[] = [];
    // Filters live in the owner's own Git config, not in repository content;
    // Git runs them exactly as it would in the owner's terminal.
    if (filters.length)
      warnings.push(`Repository-local Git filters run during checkout: ${filters.join(', ')}.`);
    // Cached: read together with the filters above.
    const safeConfig = await safeGitConfigArgs(host.files.root, host.files.rootIdentity);
    const ref = p.ref ?? 'HEAD';
    let commit: string;
    try {
      commit = (
        await git(
          host.files.root,
          ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
          false,
          safeConfig,
        )
      )
        .toString('utf8')
        .trim();
    } catch (error) {
      if (ref === 'HEAD') {
        const anyCommit = await git(host.files.root, ['rev-list', '--max-count=1', '--all'], true, safeConfig)
          .then((buf) => buf.toString('utf8').trim())
          .catch(() => '');
        if (!anyCommit) {
          fail(
            'GIT_UNAVAILABLE',
            'This Git repository does not have any commits yet. Create an initial commit before creating a worktree.',
          );
        }
      }
      throw error;
    }
    if (!/^[a-f0-9]{40,64}$/.test(commit))
      fail('INVALID_CONFIG', 'Git did not return a commit identity.');

    const branchName = p.branch
      ? validateBranchName(p.branch)
      : p.create_branch
        ? `crossnode/${sanitizeBranchSlug(p.id)}-${commit.slice(0, 7)}`
        : null;
    const branchRef = branchName ? `refs/heads/${branchName}` : null;
    const gitCwd = isSubproject ? repository : host.files.root;
    if (branchRef) {
      const existingBranch = (
        await git(gitCwd, ['rev-parse', '--verify', '--quiet', branchRef], true, safeConfig)
      )
        .toString('utf8')
        .trim();
      if (existingBranch) {
        fail('VERSION_CONFLICT', `Git branch already exists: ${branchName}.`);
      }
    }
    const expectedCodeRoot = subprojectPrefix
      ? path.resolve(target, ...subprojectPrefix.split('/'))
      : target;

    if (!p.root) {
      await fs.mkdir(path.dirname(target), { recursive: true });
    }
    await Files.open(path.dirname(target));

    const now = new Date().toISOString();
    progress.effects = true;
    this.db
      .prepare(
        `INSERT INTO workspaces(
          id, project_id, root, base_commit, status, created_at,
          branch_ref, subproject_prefix, code_root, checkout_mode,
          physical_key, generation, bootstrap_status, bootstrap_error
        ) VALUES(?,?,?,?,?,?,?,?,?,?,NULL,1,'none',NULL)`,
      )
      .run(
        p.id,
        host.config.workspace.id,
        target,
        commit,
        'creating',
        now,
        branchRef,
        subprojectPrefix,
        expectedCodeRoot,
        checkoutMode,
      );

    try {
      if (isSubproject && checkoutMode === 'sparse_subproject') {
        const addArgs = branchName
          ? ['worktree', 'add', '--no-checkout', '-b', branchName, '--', target, commit]
          : ['worktree', 'add', '--no-checkout', '--detach', '--', target, commit];
        await git(gitCwd, addArgs, false, safeConfig, {
          userConfig: true,
          timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        });
        await git(target, ['config', 'extensions.worktreeConfig', 'true'], false, safeConfig);
        await git(target, ['sparse-checkout', 'init', '--cone'], false, safeConfig, {
          userConfig: true,
          timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        });
        await git(target, ['sparse-checkout', 'set', '--', subprojectPrefix], false, safeConfig, {
          userConfig: true,
          timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        });
        await git(target, ['checkout'], false, safeConfig, {
          userConfig: true,
          timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        });
      } else {
        const addArgs = branchName
          ? ['worktree', 'add', '-b', branchName, '--', target, commit]
          : ['worktree', 'add', '--detach', '--', target, commit];
        await git(gitCwd, addArgs, false, safeConfig, {
          userConfig: true,
          timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        });
      }

      const hostRecord = await host.checkouts.registerWorktree({
        checkout_id: p.id,
        kind: 'managed_worktree',
        worktree_root: target,
        subproject_prefix: subprojectPrefix,
        base_oid: commit,
        managed_branch_ref: branchRef,
        checkout_mode: checkoutMode,
        status: 'ready',
      });

      const explicitSeedPaths = p.seed_ignored_paths ?? policy.auto_seed_ignored_paths;
      const seededFiles = explicitSeedPaths.length
        ? await seedIgnoredFiles(host.files.root, hostRecord.code_root, explicitSeedPaths)
        : [];
      const seededSet = new Set(seededFiles);

      const included = await listWorktreeIncludes(
        host.files.root,
        safeConfig,
        subprojectPrefix,
      ).catch(() => ({
        paths: [] as string[],
        warnings: [`Could not read ${WORKTREE_INCLUDE_FILE}; no extra files were copied.`],
      }));
      warnings.push(...included.warnings);
      for (const rel of included.paths) {
        if (seededSet.has(rel)) continue;
        try {
          const copied = await seedIgnoredFiles(host.files.root, hostRecord.code_root, [rel]);
          for (const item of copied) {
            seededSet.add(item);
            seededFiles.push(item);
          }
        } catch (err) {
          warnings.push(
            `Skipped ${rel}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      this.db
        .prepare(
          `UPDATE workspaces SET
            root=?, code_root=?, physical_key=?, generation=?, status='ready'
           WHERE id=?`,
        )
        .run(
          hostRecord.worktree_root,
          hostRecord.code_root,
          hostRecord.physical_key,
          hostRecord.generation,
          p.id,
        );

      if (setup) {
        const settled = this.startSetup(host, p.id, setup, policy.on_bootstrap_failure);
        if (p.defer_bootstrap) {
          settled.catch(() => undefined); // Only recording the outcome can fail, e.g. while closing.
        } else {
          const failure = await settled;
          if (failure !== null && policy.on_bootstrap_failure === 'fail') {
            fail('BOOTSTRAP_FAILED', failure);
          }
        }
      } else if (seededFiles.length > 0) {
        this.db
          .prepare("UPDATE workspaces SET bootstrap_status='ready', bootstrap_error=NULL WHERE id=?")
          .run(p.id);
      }

      return {
        ...this.get(host, p.id),
        includes_uncommitted_changes: false,
        seeded_files: seededFiles,
        warnings,
      };
    } catch (error) {
      const currentRow = this.db.prepare('SELECT status FROM workspaces WHERE id=?').get(p.id);
      if (currentRow && String(currentRow.status) === 'creating') {
        this.db.prepare("UPDATE workspaces SET status='unknown' WHERE id=?").run(p.id);
      }
      throw error;
    }
  }

  /**
   * Best-effort rollback of a brand-new worktree when its enclosing creation
   * request (such as `conversations.create`) fails immediately afterwards.
   */
  async rollbackCreated(host: Host, id: string): Promise<void> {
    const row = this.db
      .prepare('SELECT * FROM workspaces WHERE id=? AND project_id=?')
      .get(id, host.config.workspace.id) as Row | undefined;
    if (!row) return;
    const record = this.decodeRow(row, false);
    const safeConfig = await safeGitConfigArgs(host.files.root, host.files.rootIdentity, {
      bypassCache: true,
    }).catch(() => [] as string[]);
    const repoRaw = await git(host.files.root, ['rev-parse', '--show-toplevel'], false, safeConfig)
      .then((buf) => buf.toString('utf8').trim())
      .catch(() => '');
    const gitCwd = repoRaw || host.files.root;
    await this.stopSetup(host, id);
    // Continuing past a link that could not be detached would let Git empty its target.
    await detachDirectoryLinks(record.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await git(gitCwd, ['worktree', 'remove', '--force', '--', record.root], false, safeConfig).catch(
      async () => {
        await fs.rm(record.root, { recursive: true, force: true }).catch(() => {});
      },
    );
    if (record.branch_ref && record.branch_ref.startsWith('refs/heads/')) {
      await git(
        gitCwd,
        ['update-ref', '-d', record.branch_ref, record.base_commit],
        false,
        safeConfig,
      ).catch(() => {});
    }
    try {
      host.checkouts.removeRecord(id);
    } catch {
      /* Checkout may not have been registered yet. */
    }
    this.db
      .prepare('DELETE FROM workspaces WHERE id=? AND project_id=?')
      .run(id, host.config.workspace.id);
  }

  async adoptExternal(host: Host, p: { id: string; root: string }) {
    await host.files.rootCheck();
    await host.checkouts.ensurePrimary();
    if (!path.isAbsolute(p.root)) fail('INVALID_CONFIG', 'Worktree root must be absolute.');
    if (this.db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(p.id)) {
      fail('VERSION_CONFLICT', 'Worktree ID already exists.');
    }
    const target = path.resolve(p.root);
    const safeConfig = await safeGitConfigArgs(host.files.root, host.files.rootIdentity, {
      bypassCache: true,
    });
    const hostRecord = await host.checkouts.registerWorktree({
      checkout_id: p.id,
      kind: 'external_worktree',
      worktree_root: target,
      checkout_mode: 'full',
      status: 'ready',
    });
    const commit = (await git(hostRecord.code_root, ['rev-parse', 'HEAD'], false, safeConfig))
      .toString('utf8')
      .trim();
    const branchRefBuf = await git(
      hostRecord.code_root,
      ['symbolic-ref', '-q', 'HEAD'],
      true,
      safeConfig,
    );
    const branchRef = branchRefBuf.toString('utf8').trim() || null;
    this.db
      .prepare(
        `INSERT INTO workspaces(
          id, project_id, root, base_commit, status, created_at,
          branch_ref, subproject_prefix, code_root, checkout_mode,
          physical_key, generation, bootstrap_status, bootstrap_error
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'none',NULL)`,
      )
      .run(
        p.id,
        host.config.workspace.id,
        hostRecord.worktree_root,
        commit,
        'ready',
        new Date().toISOString(),
        branchRef,
        hostRecord.subproject_prefix,
        hostRecord.code_root,
        hostRecord.checkout_mode,
        hostRecord.physical_key,
        hostRecord.generation,
      );
    return this.get(host, p.id);
  }

  async rebind(host: Host, id: string) {
    this.get(host, id);
    const updated = await host.checkouts.rebind(id);
    this.db
      .prepare(
        `UPDATE workspaces SET
          root=?, code_root=?, subproject_prefix=?, physical_key=?, generation=?, status=?
         WHERE id=? AND project_id=?`,
      )
      .run(
        updated.worktree_root,
        updated.code_root,
        updated.subproject_prefix,
        updated.physical_key,
        updated.generation,
        updated.status,
        id,
        host.config.workspace.id,
      );
    return this.get(host, id);
  }

  /**
   * List all files changed inside a managed worktree relative to `base_commit`,
   * covering both committed edits on the worktree branch and uncommitted /
   * untracked edits in the working tree.
   */
  async changes(host: Host, id: string): Promise<{
    workspace_id: string;
    base_commit: string;
    branch_ref: string | null;
    code_root: string;
    status: string;
    files: Array<{ path: string; kind: 'added' | 'modified' | 'deleted' | 'untracked' }>;
    truncated: boolean;
    uncommitted_count: number;
    ahead_commits: number;
    primary_branch: string | null;
    primary_dirty: boolean;
  }> {
    const workspace = this.get(host, id);
    if (workspace.status !== 'ready' && workspace.status !== 'ready_degraded')
      fail('STATE_UNKNOWN', 'Workspace creation did not finish.');
    const source = await Files.open(workspace.code_root);
    const [safeConfig, primarySafeConfig] = await Promise.all([
      safeGitConfigArgs(workspace.code_root, source.rootIdentity),
      safeGitConfigArgs(host.files.root, host.files.rootIdentity).catch(() => [] as string[]),
    ]);
    const prefix = workspace.subproject_prefix ? workspace.subproject_prefix + '/' : '';
    const toLocalPath = (repoPath: string): string | null => {
      if (prefix) {
        if (!repoPath.startsWith(prefix)) return null;
        return repoPath.slice(prefix.length);
      }
      return repoPath;
    };
    const byPath = new Map<string, 'added' | 'modified' | 'deleted' | 'untracked'>();

    const [diffBuf, untrackedBuf, wtStatusBuf, aheadBuf, primaryBranchBuf, primaryDirtyBuf] =
      await Promise.all([
        git(
          workspace.code_root,
          ['diff', '--name-status', '-z', '--no-renames', workspace.base_commit, '--', '.'],
          false,
          safeConfig,
        ),
        git(
          workspace.code_root,
          ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'],
          false,
          safeConfig,
        ),
        git(workspace.code_root, ['status', '--porcelain=v1', '--', '.'], false, safeConfig).catch(
          () => Buffer.alloc(0),
        ),
        workspace.branch_ref
          ? git(
              host.files.root,
              [
                'rev-list',
                '--count',
                workspace.branch_ref,
                '^HEAD',
                // A Swarm base may be a workspace snapshot; it is not a commit made in the worktree.
                ...(isSwarmBranch(workspace.branch_ref) ? [`^${workspace.base_commit}`] : []),
              ],
              false,
              primarySafeConfig,
            ).catch(() => Buffer.alloc(0))
          : Promise.resolve(Buffer.alloc(0)),
        git(
          host.files.root,
          ['symbolic-ref', '--quiet', '--short', 'HEAD'],
          false,
          primarySafeConfig,
        ).catch(() => Buffer.alloc(0)),
        git(
          host.files.root,
          ['status', '--porcelain=v1', '--untracked-files=no'],
          false,
          primarySafeConfig,
        ).catch(() => Buffer.alloc(0)),
      ]);

    // 1. Tracked changes (committed on the worktree branch + unstaged/staged) relative to base_commit.
    const diffRaw = diffBuf.toString('utf8');
    const diffTokens = diffRaw.split('\0');
    for (let i = 0; i + 1 < diffTokens.length; i += 2) {
      const code = diffTokens[i]!.trim();
      const repoPath = diffTokens[i + 1]!;
      if (!code || !repoPath) continue;
      const local = toLocalPath(repoPath);
      if (!local) continue;
      try {
        relativePath(local);
      } catch {
        continue;
      }
      const kind = code.startsWith('D') ? 'deleted' : code.startsWith('A') ? 'added' : 'modified';
      byPath.set(local, kind);
    }

    // 2. Untracked files inside the worktree's code_root.
    const untrackedRaw = untrackedBuf.toString('utf8');
    for (const rel of untrackedRaw.split('\0')) {
      if (!rel) continue;
      try {
        relativePath(rel);
      } catch {
        continue;
      }
      if (!byPath.has(rel)) byPath.set(rel, 'untracked');
    }

    const uncommittedCount = wtStatusBuf
      .toString('utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0).length;
    const aheadParsed = Number.parseInt(aheadBuf.toString('utf8').trim(), 10);
    const aheadCommits = Number.isFinite(aheadParsed) && aheadParsed > 0 ? aheadParsed : 0;
    const primaryBranch = primaryBranchBuf.toString('utf8').trim() || null;
    const primaryDirty = primaryDirtyBuf.toString('utf8').trim().length > 0;

    const sorted = [...byPath.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([filePath, kind]) => ({ path: filePath, kind }));
    const truncated = sorted.length > 200;
    return {
      workspace_id: workspace.id,
      base_commit: workspace.base_commit,
      branch_ref: workspace.branch_ref,
      code_root: workspace.code_root,
      status: workspace.status,
      files: truncated ? sorted.slice(0, 200) : sorted,
      truncated,
      uncommitted_count: uncommittedCount,
      ahead_commits: aheadCommits,
      primary_branch: primaryBranch,
      primary_dirty: primaryDirty,
    };
  }

  async compare(host: Host, id: string, names: string[]) {
    const workspace = this.get(host, id);
    if (workspace.status !== 'ready' && workspace.status !== 'ready_degraded')
      fail('STATE_UNKNOWN', 'Workspace creation did not finish.');
    const source = await Files.open(workspace.code_root);
    const createTwoFilesPatch = names.length ? (await import('diff')).createTwoFilesPatch : null;

    const normalizedNames = names.map((input) => relativePath(input));
    const readEntries = await Promise.all(
      normalizedNames.map(async (name) => {
        let content: Awaited<ReturnType<Files['read']>> | null = null;
        let sourceMissing = false;
        let binaryReason: string | null = null;
        try {
          content = await source.read(name);
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (code === 'NOT_FOUND') {
            sourceMissing = true;
          } else {
            binaryReason = error instanceof Error ? error.message : String(error);
          }
        }
        let target: Awaited<ReturnType<Files['read']>> | null = null;
        try {
          target = await host.files.read(name);
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (code !== 'NOT_FOUND') {
            binaryReason ??= error instanceof Error ? error.message : String(error);
          }
        }
        return { name, content, sourceMissing, binaryReason, target };
      }),
    );

    // Batch Git baseline & semantic working-tree comparison in O(1) Git processes.
    // Separates Git-attribute-aware content change detection (CRLF-safe on Windows)
    // from raw on-disk sha256 hashes (used for TOCTOU preconditions in changes_apply).
    const repoRelative = (name: string) =>
      workspace.subproject_prefix ? `${workspace.subproject_prefix}/${name}` : name;
    const repoNames = normalizedNames.map(repoRelative);
    const [lsTreeMap, targetDiffMap, sourceDiffMap, targetStagedMap, customFilters] =
      normalizedNames.length
        ? await Promise.all([
            gitLsTreeBatch(workspace.root, source.rootIdentity, workspace.base_commit, repoNames),
            gitDiffRawBatch(
              host.files.root,
              host.files.rootIdentity,
              workspace.base_commit,
              normalizedNames,
            ),
            gitDiffRawBatch(
              workspace.code_root,
              source.rootIdentity,
              workspace.base_commit,
              normalizedNames,
            ),
            gitDiffRawBatch(
              host.files.root,
              host.files.rootIdentity,
              workspace.base_commit,
              normalizedNames,
              { cached: true },
            ),
            detectCustomGitFilters(host.files.root, host.files.rootIdentity),
          ])
        : [new Map(), new Map(), new Map(), new Map(), []];

    const baseOids: string[] = [];
    const unsupportedBase = new Map<string, string>();
    for (const { name } of readEntries) {
      const entry = lsTreeMap.get(repoRelative(name)) ?? lsTreeMap.get(name);
      if (entry) {
        if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755')) {
          unsupportedBase.set(name, 'Only ordinary text-file integration is supported.');
          continue;
        }
        baseOids.push(entry.oid);
      }
    }
    const baseBlobs = baseOids.length
      ? await gitCatFileBatch(workspace.root, source.rootIdentity, baseOids)
      : new Map<string, Buffer>();

    // Only compute Git-canonical working-tree blob OIDs when both sides diverged on disk
    // and no custom filters are configured, so CRLF/LF equivalent edits don't false-conflict.
    // The target side is also compared with the base: Git reports a file that exists on disk
    // but not in the index (untracked in primary) as changed even when its content is the base.
    const sourceHashPaths: string[] = [];
    const targetHashPaths: string[] = [];
    if (customFilters.length === 0) {
      for (const { name, content, target, binaryReason } of readEntries) {
        if (binaryReason || !target || target.hash === content?.hash) continue;
        const repoName = repoRelative(name);
        const baseEntry = lsTreeMap.get(repoName) ?? lsTreeMap.get(name);
        const targetChanged = baseEntry
          ? targetDiffMap.has(repoName) || targetDiffMap.has(name)
          : true;
        if (!targetChanged) continue;
        targetHashPaths.push(name);
        if (content) sourceHashPaths.push(name);
      }
    }
    const [sourceGitOids, targetGitOids] = await Promise.all([
      sourceHashPaths.length
        ? gitHashObjectBatch(workspace.code_root, source.rootIdentity, sourceHashPaths)
        : new Map<string, string>(),
      targetHashPaths.length
        ? gitHashObjectBatch(host.files.root, host.files.rootIdentity, targetHashPaths)
        : new Map<string, string>(),
    ]);

    const files = readEntries.map(({ name, content, sourceMissing, binaryReason, target }) => {
      const repoName = repoRelative(name);
      const baseEntry = lsTreeMap.get(repoName) ?? lsTreeMap.get(name);
      const baseline = baseEntry ? (baseBlobs.get(baseEntry.oid) ?? null) : null;
      const baseHash = baseline === null ? null : hash(baseline);
      const targetHash = target?.hash ?? null;

      const targetChanged = baseEntry
        ? target === null ||
          ((targetDiffMap.has(repoName) || targetDiffMap.has(name)) &&
            targetGitOids.get(name) !== baseEntry.oid)
        : target !== null;
      const sourceChanged = baseEntry
        ? sourceDiffMap.has(repoName) || sourceDiffMap.has(name) || sourceMissing
        : !sourceMissing;
      const targetStaged = targetStagedMap.has(repoName) || targetStagedMap.has(name);

      const effectiveUnsupported = binaryReason ?? unsupportedBase.get(name) ?? null;
      if (effectiveUnsupported) {
        return {
          path: name,
          base_hash: baseHash,
          base_blob_oid: baseEntry?.oid ?? null,
          target_hash: targetHash,
          source_hash: null as string | null,
          source_changed: sourceChanged,
          target_changed: targetChanged,
          target_staged: targetStaged,
          semantic_comparison: 'git_attributes' as const,
          content: null as string | null,
          delete: false,
          binary: true,
          unsupported_reason: effectiveUnsupported,
          conflict: false,
          unchanged: false,
          diff: '',
        };
      }

      if (sourceMissing || !content) {
        const unchanged = target === null;
        const conflict = !unchanged && targetChanged;
        return {
          path: name,
          base_hash: baseHash,
          base_blob_oid: baseEntry?.oid ?? null,
          target_hash: targetHash,
          source_hash: null as string | null,
          source_changed: sourceChanged,
          target_changed: targetChanged,
          target_staged: targetStaged,
          semantic_comparison: 'git_attributes' as const,
          content: null as string | null,
          delete: true,
          binary: false,
          unsupported_reason: null as string | null,
          conflict,
          unchanged,
          diff: unchanged
            ? ''
            : createTwoFilesPatch!(name, '/dev/null', target?.content ?? '', '').slice(0, 50000),
        };
      }

      const diskSame = targetHash === content.hash;
      const gitOidSame =
        sourceGitOids.has(name) &&
        targetGitOids.has(name) &&
        sourceGitOids.get(name) === targetGitOids.get(name);
      const semanticallySame = diskSame || (!sourceChanged && !targetChanged) || gitOidSame;
      const conflict = targetChanged && !semanticallySame;
      const unchanged = semanticallySame;

      return {
        path: name,
        base_hash: baseHash,
        base_blob_oid: baseEntry?.oid ?? null,
        target_hash: targetHash,
        source_hash: content.hash,
        source_changed: sourceChanged,
        target_changed: targetChanged,
        target_staged: targetStaged,
        semantic_comparison: 'git_attributes' as const,
        content: content.content,
        delete: false,
        binary: false,
        unsupported_reason: null as string | null,
        conflict,
        unchanged,
        diff: createTwoFilesPatch!(name, name, target?.content ?? '', content.content).slice(0, 50000),
      };
    });

    const result = {
      workspace_id: id,
      target_project_id: host.config.workspace.id,
      base_commit: workspace.base_commit,
      files,
    };
    return { ...result, inspection_hash: hash(canonical(result)) };
  }
  async integrate(
    host: Host,
    id: string,
    names: string[],
    inspectionHash: string,
    key: string,
    options: { overwrite_conflicts?: boolean } = {},
  ) {
    const overwriteConflicts = options.overwrite_conflicts === true;
    const projectId = host.config.workspace.id,
      fingerprint = overwriteConflicts
        ? hash(canonical({ id, names, inspectionHash, overwriteConflicts: true }))
        : hash(canonical({ id, names, inspectionHash })),
      innerKey = 'integrate_' + hash(key).slice(7, 47);
    const previous = this.db
      .prepare('SELECT * FROM workspace_integrations WHERE project_id=? AND key=?')
      .get(projectId, key);
    if (previous) {
      if (previous.request_hash !== fingerprint)
        fail('IDEMPOTENCY_CONFLICT', 'Integration key belongs to a different review.');
      if (previous.result_json) return JSON.parse(String(previous.result_json));
      const operation = host.store.db
        .prepare('SELECT id FROM operations WHERE grant_id=? AND key=?')
        .get('local-owner', innerKey);
      if (operation) return host.evidence(host.store.localGet(String(operation.id)));
      fail('STATE_UNKNOWN', 'Integration intent was recorded without a final result.');
    }
    const plan = await this.compare(host, id, names);
    if (plan.inspection_hash !== inspectionHash)
      fail('VERSION_CONFLICT', 'Source or destination changed after review.');
    if (plan.files.some((f) => f.binary))
      fail(
        'PATH_UNSUPPORTED',
        'Binary or non-UTF-8 files cannot be integrated by text copy; use Git Commit & Merge instead.',
      );
    if (!overwriteConflicts && plan.files.some((f) => f.conflict))
      fail(
        'VERSION_CONFLICT',
        'Destination has independent edits. Resolve conflicts before integration.',
      );
    const files = plan.files
      .filter((f) => !f.unchanged)
      .map((f) =>
        f.delete
          ? { path: f.path, expected_hash: f.target_hash, delete: true as const }
          : { path: f.path, expected_hash: f.target_hash, content: f.content! },
      );
    this.db
      .prepare('INSERT INTO workspace_integrations VALUES(?,?,?,NULL)')
      .run(projectId, key, fingerprint);
    const result = files.length
      ? await host.invokeLocalOwner({
          protocol_version: '0.1',
          tool: 'changes_apply',
          arguments: { files, idempotency_key: innerKey },
        })
      : { unchanged: true };
    this.db
      .prepare('UPDATE workspace_integrations SET result_json=? WHERE project_id=? AND key=?')
      .run(JSON.stringify(result), projectId, key);
    return result;
  }

  /**
   * Stage and commit all changes inside a managed worktree's code_root on its branch.
   */
  async commit(
    host: Host,
    id: string,
    input: { message: string; idempotency_key: string },
  ): Promise<{
    committed: true;
    workspace_id: string;
    branch_ref: string | null;
    commit_oid: string;
    summary: string;
  }> {
    const projectId = host.config.workspace.id;
    const message = input.message.trim();
    if (!message) {
      const err = new Error('Commit message must not be empty.');
      markRequestRejected(err);
      fail('INVALID_REQUEST', err.message);
    }
    const fingerprint = hash(canonical({ op: 'commit', id, message }));
    const previous = this.db
      .prepare('SELECT * FROM workspace_git_ops WHERE project_id=? AND key=?')
      .get(projectId, input.idempotency_key);
    if (previous) {
      if (previous.request_hash !== fingerprint)
        fail('IDEMPOTENCY_CONFLICT', 'Commit idempotency key belongs to a different request.');
      if (previous.result_json) return JSON.parse(String(previous.result_json));
      fail('STATE_UNKNOWN', 'Worktree commit intent was recorded without a final result.');
    }

    const progress = { effects: false };
    try {
      const workspace = this.get(host, id);
      if (workspace.status !== 'ready' && workspace.status !== 'ready_degraded')
        fail('STATE_UNKNOWN', 'Workspace creation did not finish.');
      const source = await Files.open(workspace.code_root);
      const safeConfig = await safeGitConfigArgs(workspace.code_root, source.rootIdentity);

      const dirtyRaw = (
        await git(workspace.code_root, ['status', '--porcelain=v1', '--', '.'], false, safeConfig)
      )
        .toString('utf8')
        .trim();
      if (!dirtyRaw) {
        fail('VERSION_CONFLICT', 'No uncommitted changes to commit in this worktree.');
      }

      this.db
        .prepare('INSERT INTO workspace_git_ops VALUES(?,?,?,NULL)')
        .run(projectId, input.idempotency_key, fingerprint);
      progress.effects = true;

      await git(workspace.code_root, ['add', '-A', '--', '.'], false, safeConfig, {
        timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
      });
      const staged = (
        await git(
          workspace.code_root,
          ['diff', '--cached', '--name-only', '-z', '--', '.'],
          false,
          safeConfig,
        )
      )
        .toString('utf8')
        .trim();
      if (!staged) {
        this.db
          .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
          .run(projectId, input.idempotency_key);
        progress.effects = false;
        fail('VERSION_CONFLICT', 'No staged changes to commit in this worktree.');
      }

      try {
        await git(workspace.code_root, ['commit', '-m', message], false, safeConfig, {
          timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Author identity unknown|Please tell me who you are/i.test(msg)) {
          this.db
            .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
            .run(projectId, input.idempotency_key);
          progress.effects = false;
          fail(
            'GIT_UNAVAILABLE',
            'Git user.name and user.email are not configured. Set them in Git config before committing.',
          );
        }
        throw err;
      }

      const [oidBuf, summaryBuf] = await Promise.all([
        git(workspace.code_root, ['rev-parse', 'HEAD'], false, safeConfig),
        git(workspace.code_root, ['log', '-1', '--format=%h %s'], false, safeConfig).catch(() =>
          Buffer.alloc(0),
        ),
      ]);
      const result = {
        committed: true as const,
        workspace_id: id,
        branch_ref: workspace.branch_ref,
        commit_oid: oidBuf.toString('utf8').trim(),
        summary: summaryBuf.toString('utf8').trim() || message.split(/\r?\n/)[0]!,
      };
      this.db
        .prepare('UPDATE workspace_git_ops SET result_json=? WHERE project_id=? AND key=?')
        .run(JSON.stringify(result), projectId, input.idempotency_key);
      return result;
    } catch (error) {
      if (!progress.effects) markRequestRejected(error);
      throw error;
    }
  }

  /**
   * Commit a caller-selected list of project-relative paths on either the primary checkout
   * or a managed worktree, preserving any unrelated already-staged index entries.
   */
  async commitPaths(
    host: Host,
    checkoutId: string,
    input: {
      message: string;
      paths: string[];
      idempotency_key: string;
      conversation_id?: string;
    },
  ): Promise<{
    committed: true;
    checkout_id: string;
    branch_ref: string | null;
    commit_oid: string;
    summary: string;
    files_committed: number;
  }> {
    const projectId = host.config.workspace.id;
    const message = input.message.trim();
    if (!message) {
      const err = new CrossnodeError('INVALID_REQUEST', 'Commit message must not be empty.');
      markRequestRejected(err);
      throw err;
    }

    let targetFiles: Files;
    let codeRoot: string;
    const uniquePaths: string[] = [];
    try {
      if (checkoutId === PRIMARY_CHECKOUT_ID) {
        targetFiles = host.files;
        codeRoot = host.files.root;
      } else {
        const workspace = this.get(host, checkoutId);
        if (workspace.status !== 'ready' && workspace.status !== 'ready_degraded') {
          fail('STATE_UNKNOWN', 'Workspace creation did not finish.');
        }
        targetFiles = await Files.open(workspace.code_root);
        codeRoot = workspace.code_root;
      }

      const seen = new Set<string>();
      for (const raw of input.paths) {
        const normalized = relativePath(raw);
        await targetFiles.resolve(normalized, true);
        if (!seen.has(normalized)) {
          seen.add(normalized);
          uniquePaths.push(normalized);
        }
      }
      if (uniquePaths.length === 0) {
        fail('INVALID_REQUEST', 'Select at least one file to commit.');
      }
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }

    const fingerprint = hash(
      canonical({
        op: 'git_commit',
        checkout_id: checkoutId,
        message,
        paths: [...uniquePaths].sort(),
      }),
    );
    const previous = this.db
      .prepare('SELECT * FROM workspace_git_ops WHERE project_id=? AND key=?')
      .get(projectId, input.idempotency_key);
    if (previous) {
      if (previous.request_hash !== fingerprint) {
        const err = new CrossnodeError(
          'IDEMPOTENCY_CONFLICT',
          'Commit idempotency key belongs to a different request.',
        );
        markRequestRejected(err);
        throw err;
      }
      if (previous.result_json) return JSON.parse(String(previous.result_json));
      fail('STATE_UNKNOWN', 'Git commit intent was recorded without a final result.');
    }

    const progress = { effects: false };
    try {
      const summary = await gitSummary(targetFiles, { bypassCache: true });
      if (!summary.is_git_repo) {
        fail('GIT_UNAVAILABLE', 'This directory is not a Git repository.');
      }
      if (summary.state === 'unavailable') {
        fail('GIT_UNAVAILABLE', summary.unavailable_reason || 'Git repository state is unavailable.');
      }
      if (summary.in_progress_operation) {
        const opLabel = summary.in_progress_operation.replace('_', '-');
        fail(
          'VERSION_CONFLICT',
          `A Git ${opLabel} operation is in progress. Finish or abort it before committing.`,
        );
      }
      if (summary.branch.detached) {
        fail('VERSION_CONFLICT', 'Detached HEAD: switch to a branch before committing.');
      }
      if (summary.counts.conflicted > 0) {
        fail('VERSION_CONFLICT', 'Resolve merge conflicts before committing.');
      }

      const status = await gitStatus(targetFiles, 5000, { includeStats: false });
      const statusByPath = new Map(status.entries.map((entry) => [entry.path, entry]));
      const selectedEntries = uniquePaths
        .map((p) => statusByPath.get(p))
        .filter((entry): entry is GitStatusEntry => Boolean(entry));
      if (selectedEntries.length === 0) {
        fail('VERSION_CONFLICT', 'None of the selected files have uncommitted changes.');
      }
      if (
        selectedEntries.some(
          (entry) => entry.status.includes('U') || entry.status === 'AA' || entry.status === 'DD',
        )
      ) {
        fail('VERSION_CONFLICT', 'Resolve merge conflicts before committing.');
      }

      const selectedSet = new Set(selectedEntries.map((entry) => entry.path));
      const unselectedStaged = status.entries.filter(
        (entry) =>
          !selectedSet.has(entry.path) &&
          entry.status !== '??' &&
          entry.status[0] !== ' ' &&
          entry.status[0] !== '?',
      );

      const safeConfig = await safeGitConfigArgs(codeRoot, targetFiles.rootIdentity);
      const prefixWithSlash = summary.subproject_prefix ? `${summary.subproject_prefix}/` : '';
      const selectedRepoPaths = new Set<string>();
      for (const entry of selectedEntries) {
        selectedRepoPaths.add(prefixWithSlash + entry.path);
        if (entry.original_path) selectedRepoPaths.add(prefixWithSlash + entry.original_path);
      }
      const allStagedRepoPaths = (
        await git(codeRoot, ['diff', '--cached', '--name-only', '-z'], false, safeConfig)
      )
        .toString('utf8')
        .split('\0')
        .filter(Boolean);
      const hasUnselectedStaged =
        unselectedStaged.length > 0 ||
        allStagedRepoPaths.some((repoPath) => !selectedRepoPaths.has(repoPath));

      if (hasUnselectedStaged && summary.branch.unborn) {
        fail(
          'VERSION_CONFLICT',
          'Initial commit cannot exclude already-staged files. Select all staged files or unstage them first.',
        );
      }

      const identityArgs = await resolveCommitIdentityArgs(codeRoot);
      const commitSafeConfig = [...safeConfig, ...identityArgs];

      this.db
        .prepare('INSERT INTO workspace_git_ops VALUES(?,?,?,NULL)')
        .run(projectId, input.idempotency_key, fingerprint);
      progress.effects = true;

      const effectivePaths = selectedEntries.map((entry) => entry.path);
      if (!hasUnselectedStaged) {
        await git(codeRoot, ['add', '-A', '--', ...effectivePaths], false, safeConfig, {
          timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        });
        const staged = (
          await git(
            codeRoot,
            ['diff', '--cached', '--name-only', '-z', '--', ...effectivePaths],
            false,
            safeConfig,
          )
        )
          .toString('utf8')
          .trim();
        if (!staged) {
          this.db
            .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
            .run(projectId, input.idempotency_key);
          progress.effects = false;
          fail('VERSION_CONFLICT', 'No staged changes to commit for the selected files.');
        }
        try {
          await git(codeRoot, ['commit', '-m', message], false, commitSafeConfig, {
            timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/Author identity unknown|Please tell me who you are/i.test(msg)) {
            this.db
              .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
              .run(projectId, input.idempotency_key);
            progress.effects = false;
            fail(
              'GIT_UNAVAILABLE',
              'Git user.name and user.email are not configured. Set them in Git config before committing.',
            );
          }
          throw err;
        }
      } else {
        const untrackedSelected = selectedEntries
          .filter((entry) => entry.status === '??')
          .map((entry) => entry.path);
        const commitPathSpecs = [
          ...new Set(
            selectedEntries.flatMap((entry) =>
              entry.status[0] === 'R' && entry.original_path
                ? [entry.path, entry.original_path]
                : [entry.path],
            ),
          ),
        ];
        if (untrackedSelected.length > 0) {
          await git(codeRoot, ['add', '-N', '--', ...untrackedSelected], false, safeConfig, {
            timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
          });
        }
        try {
          await git(
            codeRoot,
            ['commit', '--only', '-m', message, '--', ...commitPathSpecs],
            false,
            commitSafeConfig,
            { timeoutMs: CHECKOUT_GIT_TIMEOUT_MS },
          );
        } catch (err) {
          if (untrackedSelected.length > 0) {
            await git(codeRoot, ['reset', '--', ...untrackedSelected], false, safeConfig).catch(
              () => undefined,
            );
          }
          const msg = err instanceof Error ? err.message : String(err);
          if (/Author identity unknown|Please tell me who you are/i.test(msg)) {
            this.db
              .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
              .run(projectId, input.idempotency_key);
            progress.effects = false;
            fail(
              'GIT_UNAVAILABLE',
              'Git user.name and user.email are not configured. Set them in Git config before committing.',
            );
          }
          throw err;
        }
      }

      const [oidBuf, symRefBuf, summaryBuf] = await Promise.all([
        git(codeRoot, ['rev-parse', 'HEAD'], false, safeConfig),
        git(codeRoot, ['symbolic-ref', '-q', 'HEAD'], true, safeConfig).catch(() => Buffer.alloc(0)),
        git(codeRoot, ['log', '-1', '--format=%h %s'], false, safeConfig).catch(() =>
          Buffer.alloc(0),
        ),
      ]);
      const branchRef =
        symRefBuf.toString('utf8').trim() ||
        (summary.branch.head ? `refs/heads/${summary.branch.head}` : null);
      const result = {
        committed: true as const,
        checkout_id: checkoutId,
        branch_ref: branchRef,
        commit_oid: oidBuf.toString('utf8').trim(),
        summary: summaryBuf.toString('utf8').trim() || message.split(/\r?\n/)[0]!,
        files_committed: effectivePaths.length,
      };
      this.db
        .prepare('UPDATE workspace_git_ops SET result_json=? WHERE project_id=? AND key=?')
        .run(JSON.stringify(result), projectId, input.idempotency_key);
      return result;
    } catch (error) {
      if (!progress.effects) markRequestRejected(error);
      throw error;
    }
  }

  /**
   * Merge, squash-merge, or fast-forward a managed worktree branch back into the project's primary branch.
   * Automatically aborts on merge conflict so primary is never left in a half-merged state.
   */
  async merge(
    host: Host,
    id: string,
    input: {
      mode: 'merge' | 'squash' | 'ff-only';
      commit_message?: string;
      delete_after?: boolean;
      idempotency_key: string;
    },
  ): Promise<{
    merged: true;
    mode: 'merge' | 'squash' | 'ff-only';
    workspace_id: string;
    branch_ref: string;
    merged_oid: string;
    removed: boolean;
    branch_deleted: boolean;
    cleanup_warning: string | null;
  }> {
    const projectId = host.config.workspace.id;
    const mode = input.mode;
    const commitMessage = input.commit_message?.trim() || undefined;
    const deleteAfter = input.delete_after === true;
    const fingerprint = hash(
      canonical({ op: 'merge', id, mode, commitMessage: commitMessage ?? null, deleteAfter }),
    );
    const previous = this.db
      .prepare('SELECT * FROM workspace_git_ops WHERE project_id=? AND key=?')
      .get(projectId, input.idempotency_key);
    if (previous) {
      if (previous.request_hash !== fingerprint)
        fail('IDEMPOTENCY_CONFLICT', 'Merge idempotency key belongs to a different request.');
      if (previous.result_json) return JSON.parse(String(previous.result_json));
      fail('STATE_UNKNOWN', 'Worktree merge intent was recorded without a final result.');
    }

    const progress = { effects: false };
    try {
      const workspace = this.get(host, id);
      if (workspace.status !== 'ready' && workspace.status !== 'ready_degraded')
        fail('STATE_UNKNOWN', 'Workspace creation did not finish.');
      if (!workspace.branch_ref) {
        fail('VERSION_CONFLICT', 'This worktree is detached and has no branch to merge.');
      }

      const safeConfig = await safeGitConfigArgs(host.files.root, host.files.rootIdentity, {
        bypassCache: true,
      });
      const repoRaw = (
        await git(host.files.root, ['rev-parse', '--show-toplevel'], false, safeConfig)
      )
        .toString('utf8')
        .trim();
      const gitCwd = repoRaw || host.files.root;

      const primaryBranch = (
        await git(gitCwd, ['symbolic-ref', '--short', '-q', 'HEAD'], true, safeConfig)
      )
        .toString('utf8')
        .trim();
      if (!primaryBranch) {
        fail(
          'VERSION_CONFLICT',
          'Not merged. The primary directory is not on a branch (detached HEAD), so no branch would receive the merge. Switch it to a branch, then retry.',
        );
      }

      if (isSwarmBranch(workspace.branch_ref)) {
        const baseInHistory = await git(
          gitCwd,
          ['merge-base', '--is-ancestor', workspace.base_commit, 'HEAD'],
          false,
          safeConfig,
        ).then(
          () => true,
          () => false,
        );
        if (!baseInHistory) {
          fail(
            'VERSION_CONFLICT',
            'Not merged. This Swarm worktree started from a snapshot that includes edits you had not committed, so merging its branch would commit those edits too. Use Integrate to copy only the changes made in this worktree, or ask the Swarm coordinator to land it.',
          );
        }
      }

      const aheadRaw = (
        await git(gitCwd, ['rev-list', '--count', `HEAD..${workspace.branch_ref}`], false, safeConfig)
      )
        .toString('utf8')
        .trim();
      const ahead = Number.parseInt(aheadRaw, 10);
      if (!Number.isFinite(ahead) || ahead <= 0) {
        fail(
          'VERSION_CONFLICT',
          'No new commits on this worktree branch yet. Commit worktree changes first, or use Integrate to copy uncommitted files.',
        );
      }

      // Git itself refuses to overwrite uncommitted edits and leaves unrelated ones alone. Staged
      // edits need this check: a squash would commit them, and undoing a failed merge drops them.
      if (mode !== 'ff-only') {
        const staged = (
          await git(gitCwd, ['diff', '--cached', '--name-only'], false, safeConfig)
        )
          .toString('utf8')
          .trim();
        if (staged) {
          fail(
            'VERSION_CONFLICT',
            'Not merged. The primary directory has staged changes, which this merge could commit or discard. Commit or unstage them, then retry.',
          );
        }
      }

      const shortBranch = workspace.branch_ref.replace(/^refs\/heads\//, '');
      let mergeStderr = '';
      const mergeOptions = {
        timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        onStderr: (raw: string) => {
          mergeStderr = raw;
        },
      };

      if (mode === 'ff-only') {
        const canFastForward = await git(
          gitCwd,
          ['merge-base', '--is-ancestor', 'HEAD', workspace.branch_ref],
          false,
          safeConfig,
        ).then(
          () => true,
          () => false,
        );
        if (!canFastForward) {
          fail(
            'VERSION_CONFLICT',
            `Not merged. Worktree branch "${shortBranch}" is behind "${primaryBranch}" and cannot be fast-forwarded. Rebase the worktree onto "${primaryBranch}" first, re-verify, and retry fast-forward merge.`,
          );
        }
      }

      this.db
        .prepare('INSERT INTO workspace_git_ops VALUES(?,?,?,NULL)')
        .run(projectId, input.idempotency_key, fingerprint);
      progress.effects = true;

      if (mode === 'ff-only') {
        try {
          await git(
            gitCwd,
            ['merge', '--ff-only', '--no-overwrite-ignore', workspace.branch_ref],
            false,
            safeConfig,
            mergeOptions,
          );
        } catch (err) {
          this.db
            .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
            .run(projectId, input.idempotency_key);
          progress.effects = false;
          failIfMergeBlocked(parseOverwriteFiles(mergeStderr));
          failIfMergeBlocked(
            await findUntrackedMergeCollisions(gitCwd, workspace.branch_ref, safeConfig),
          );
          const stillAncestor = await git(
            gitCwd,
            ['merge-base', '--is-ancestor', 'HEAD', workspace.branch_ref],
            false,
            safeConfig,
          ).then(
            () => true,
            () => false,
          );
          if (!stillAncestor || /Not possible to fast-forward/i.test(mergeStderr)) {
            fail(
              'VERSION_CONFLICT',
              `Not merged. Worktree branch "${shortBranch}" is behind "${primaryBranch}" and cannot be fast-forwarded. Rebase the worktree onto "${primaryBranch}" first, re-verify, and retry fast-forward merge.`,
            );
          }
          throw err;
        }
      } else if (mode === 'merge') {
        try {
          await git(
            gitCwd,
            ['merge', '--no-edit', ...(commitMessage ? ['-m', commitMessage] : []), workspace.branch_ref],
            false,
            safeConfig,
            mergeOptions,
          );
        } catch (err) {
          const conflicts = (
            await git(gitCwd, ['diff', '--name-only', '--diff-filter=U'], false, safeConfig).catch(
              () => Buffer.alloc(0),
            )
          )
            .toString('utf8')
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
          await git(gitCwd, ['merge', '--abort'], false, safeConfig).catch(() => undefined);
          this.db
            .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
            .run(projectId, input.idempotency_key);
          progress.effects = false;
          if (conflicts.length > 0) {
            fail(
              'VERSION_CONFLICT',
              `Git merge conflicted on ${conflicts.slice(0, 8).join(', ')}. Merge was aborted cleanly.`,
            );
          }
          failIfMergeBlocked(parseOverwriteFiles(mergeStderr));
          throw err;
        }
      } else {
        try {
          await git(
            gitCwd,
            ['merge', '--squash', workspace.branch_ref],
            false,
            safeConfig,
            mergeOptions,
          );
        } catch (err) {
          const conflicts = (
            await git(gitCwd, ['diff', '--name-only', '--diff-filter=U'], false, safeConfig).catch(
              () => Buffer.alloc(0),
            )
          )
            .toString('utf8')
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
          await git(gitCwd, ['reset', '--merge'], false, safeConfig).catch(() => undefined);
          this.db
            .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
            .run(projectId, input.idempotency_key);
          progress.effects = false;
          if (conflicts.length > 0) {
            fail(
              'VERSION_CONFLICT',
              `Git squash merge conflicted on ${conflicts.slice(0, 8).join(', ')}. Merge was aborted cleanly.`,
            );
          }
          failIfMergeBlocked(parseOverwriteFiles(mergeStderr));
          throw err;
        }
        const finalMsg = commitMessage || `Merge worktree branch ${shortBranch}`;
        try {
          await git(gitCwd, ['commit', '-m', finalMsg], false, safeConfig, {
            timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
          });
        } catch (err) {
          await git(gitCwd, ['reset', '--merge'], false, safeConfig).catch(() => undefined);
          this.db
            .prepare('DELETE FROM workspace_git_ops WHERE project_id=? AND key=?')
            .run(projectId, input.idempotency_key);
          progress.effects = false;
          const msg = err instanceof Error ? err.message : String(err);
          if (/Author identity unknown|Please tell me who you are/i.test(msg)) {
            fail(
              'GIT_UNAVAILABLE',
              'Git user.name and user.email are not configured. Set them in Git config before squash-merging.',
            );
          }
          throw err;
        }
      }

      const mergedOid = (await git(gitCwd, ['rev-parse', 'HEAD'], false, safeConfig))
        .toString('utf8')
        .trim();

      let removed = false;
      let branchDeleted = false;
      let cleanupWarning: string | null = null;
      if (deleteAfter) {
        try {
          const cleanup = await this.remove(host, id, { force: false, delete_branch: true });
          removed = cleanup.removed;
          branchDeleted = cleanup.branch_deleted;
        } catch (err) {
          cleanupWarning = err instanceof Error ? err.message : String(err);
        }
      }

      const result = {
        merged: true as const,
        mode,
        workspace_id: id,
        branch_ref: workspace.branch_ref,
        merged_oid: mergedOid,
        removed,
        branch_deleted: branchDeleted,
        cleanup_warning: cleanupWarning,
      };
      this.db
        .prepare('UPDATE workspace_git_ops SET result_json=? WHERE project_id=? AND key=?')
        .run(JSON.stringify(result), projectId, input.idempotency_key);
      return result;
    } catch (error) {
      if (!progress.effects) markRequestRejected(error);
      throw error;
    }
  }

  /**
   * Remove a managed Git worktree, optionally deleting its managed `crossnode/*`
   * branch via compare-and-swap (`git update-ref -d <ref> <oid>`), and clean up
   * both Host and Coordinator records. `keep_unmerged` keeps a branch that is the
   * only thing still pointing at some of its commits.
   */
  async remove(
    host: Host,
    id: string,
    options: { force?: boolean; delete_branch?: boolean; keep_unmerged?: boolean } = {},
  ): Promise<{
    removed: true;
    workspace_id: string;
    branch_ref: string | null;
    branch_deleted: boolean;
  }> {
    const progress = { effects: false };
    try {
      const workspace = this.get(host, id);
      const [safeConfig, repoRaw] = await Promise.all([
        safeGitConfigArgs(host.files.root, host.files.rootIdentity, { bypassCache: true }).catch(
          () => [] as string[],
        ),
        git(host.files.root, ['rev-parse', '--show-toplevel'])
          .then((buf) => buf.toString('utf8').trim())
          .catch(() => ''),
      ]);
      const gitCwd = repoRaw || host.files.root;
      const rootExists = await fs
        .lstat(workspace.root)
        .then(() => true)
        .catch(() => false);
      const codeRootExists = await fs
        .lstat(workspace.code_root)
        .then(() => true)
        .catch(() => false);

      if (codeRootExists && !options.force) {
        const porcelain = (
          await git(workspace.code_root, ['status', '--porcelain=v1'], false, safeConfig).catch(
            () => Buffer.alloc(0),
          )
        )
          .toString('utf8')
          .trim();
        if (porcelain.length > 0) {
          fail(
            'VERSION_CONFLICT',
            'Worktree has uncommitted changes. Confirm force removal to discard them.',
          );
        }
      }

      progress.effects = true;
      await this.stopSetup(host, id);
      if (rootExists) {
        await detachDirectoryLinks(workspace.root);
        const removeArgs = options.force
          ? ['worktree', 'remove', '--force', '--', workspace.root]
          : ['worktree', 'remove', '--', workspace.root];
        await git(gitCwd, removeArgs, false, safeConfig, {
          timeoutMs: CHECKOUT_GIT_TIMEOUT_MS,
        }).catch(async (error) => {
          if (!options.force) throw error;
          await fs.rm(workspace.root, { recursive: true, force: true });
        });
      }

      let branchDeleted = false;
      if (
        options.delete_branch !== false &&
        workspace.branch_ref &&
        (workspace.branch_ref.startsWith('refs/heads/crossnode/') ||
          isSwarmBranch(workspace.branch_ref))
      ) {
        const currentOid = (
          await git(gitCwd, ['rev-parse', '--verify', '--quiet', workspace.branch_ref], true, safeConfig).catch(
            () => Buffer.alloc(0),
          )
        )
          .toString('utf8')
          .trim();
        const shortBranch = workspace.branch_ref.replace(/^refs\/heads\//, '');
        const hasOwnCommits =
          !!currentOid &&
          !!options.keep_unmerged &&
          (await git(
            gitCwd,
            ['rev-list', '--max-count=1', currentOid, '--not', 'HEAD', `--exclude=${shortBranch}`, '--branches', '--tags', '--remotes'],
            false,
            safeConfig,
          ).then(
            (own) => own.length > 0,
            () => true,
          ));
        if (currentOid && !hasOwnCommits) {
          branchDeleted = await git(
            gitCwd,
            ['update-ref', '-d', workspace.branch_ref, currentOid],
            false,
            safeConfig,
          ).then(
            () => true,
            () => false,
          );
        }
      }

      try {
        host.checkouts.removeRecord(id);
      } catch {
        /* Host record may already be absent or removed. */
      }
      this.db
        .prepare('DELETE FROM workspaces WHERE id=? AND project_id=?')
        .run(id, host.config.workspace.id);
      return {
        removed: true,
        workspace_id: id,
        branch_ref: workspace.branch_ref,
        branch_deleted: branchDeleted,
      };
    } catch (error) {
      if (!progress.effects) markRequestRejected(error);
      throw error;
    }
  }
}
