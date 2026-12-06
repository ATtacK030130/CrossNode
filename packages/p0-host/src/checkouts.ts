import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fail, type Grant } from '../../contracts/src/index.ts';
import { Files, inside } from './files.ts';
import { canonical, hash } from './hash.ts';

export const PRIMARY_CHECKOUT_ID = 'primary';

export type CheckoutKind = 'primary' | 'managed_worktree' | 'external_worktree';
export type CheckoutMode = 'full' | 'sparse_subproject';
export type CheckoutStatus =
  | 'preparing'
  | 'bootstrapping'
  | 'ready'
  | 'ready_degraded'
  | 'failed'
  | 'missing'
  | 'drifted'
  | 'removing'
  | 'removed'
  | 'unknown';

export type RepositoryAuthorizationScope =
  | 'subproject_only'
  | 'sparse_subproject'
  | 'full_repo'
  | 'repo_worktree_managed';

export interface PhysicalCheckoutIdentity {
  version: 2;
  canonical_root: string;
  root_fs_id: string;
  git_common_dir_fs_id: string | null;
  git_worktree_dir_fs_id: string | null;
  subproject_prefix: string;
}

export interface HostCheckoutRecord {
  checkout_id: string;
  kind: CheckoutKind;
  worktree_root: string;
  code_root: string;
  subproject_prefix: string;
  root_fs_id: string;
  git_common_dir_fs_id: string | null;
  git_worktree_dir_fs_id: string | null;
  physical_key: string;
  generation: number;
  base_oid: string | null;
  managed_branch_ref: string | null;
  checkout_mode: CheckoutMode;
  status: CheckoutStatus;
  created_at: string;
  updated_at: string;
}

export interface RepoAuthorizationRecord {
  git_common_dir_fs_id: string;
  repo_root: string;
  subproject_prefix: string;
  scope: RepositoryAuthorizationScope;
  granted_at: string;
}

export interface CheckoutExecutionContext {
  readonly project_id: string;
  readonly checkout_id: string;
  readonly checkout_generation: number;
  readonly physical_key: string;
  readonly kind: CheckoutKind;
  readonly worktree_root: string;
  readonly root: string;
  readonly root_identity: string;
  readonly subproject_prefix: string;
  readonly files: Files;
  readonly grant: Grant;
}

export interface FsGitAnchor {
  is_git_repo: boolean;
  is_linked_worktree: boolean;
  worktree_root: string;
  subproject_prefix: string;
  git_dir: string | null;
  git_common_dir: string | null;
  git_dir_fs_id: string | null;
  git_common_dir_fs_id: string | null;
}

function canonicalFsPath(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export async function bigintFsIdentity(target: string): Promise<string> {
  const stat = await fs.lstat(target, { bigint: true });
  return `${stat.dev.toString()}:${stat.ino.toString()}`;
}

/**
 * Pure-fs Git anchor probe (spawns 0 Git subprocesses, safe for Host.open hot path).
 * Walks upward from codeRoot to find `.git` dir or linked worktree `.git` pointer file,
 * and performs bidirectional pointer verification (`worktree/.git` <-> `admin/gitdir`).
 */
export async function probeFsGitAnchor(
  codeRoot: string,
  options: { requireBidirectionalWorktree?: boolean } = {},
): Promise<FsGitAnchor> {
  const resolvedCodeRoot = await fs.realpath(path.resolve(codeRoot));
  let current = resolvedCodeRoot;
  while (true) {
    const dotGit = path.join(current, '.git');
    const stat = await fs.lstat(dotGit).catch(() => null);
    if (stat) {
      const prefixRel = path.relative(current, resolvedCodeRoot).split(path.sep).join('/');
      const subprojectPrefix = prefixRel === '.' ? '' : prefixRel.replace(/^\/+|\/+$/g, '');
      if (stat.isDirectory()) {
        const realGitDir = await fs.realpath(dotGit);
        const gitDirId = await bigintFsIdentity(realGitDir);
        return {
          is_git_repo: true,
          is_linked_worktree: false,
          worktree_root: current,
          subproject_prefix: subprojectPrefix,
          git_dir: realGitDir,
          git_common_dir: realGitDir,
          git_dir_fs_id: gitDirId,
          git_common_dir_fs_id: gitDirId,
        };
      }
      if (stat.isFile()) {
        const raw = (await fs.readFile(dotGit, 'utf8')).trim();
        const match = raw.match(/^gitdir:\s*(.+)$/i);
        if (!match) break;
        const resolvedGitDir = await fs.realpath(path.resolve(current, match[1].trim()));
        const gitDirId = await bigintFsIdentity(resolvedGitDir);
        const commondirFile = path.join(resolvedGitDir, 'commondir');
        const commonRel = await fs.readFile(commondirFile, 'utf8').catch(() => null);
        const resolvedCommonDir = commonRel
          ? await fs.realpath(path.resolve(resolvedGitDir, commonRel.trim()))
          : resolvedGitDir;
        const commonDirId = await bigintFsIdentity(resolvedCommonDir);

        // Bidirectional verification: admin/gitdir must point back to this worktree's .git file.
        const backPtrFile = path.join(resolvedGitDir, 'gitdir');
        const backPtr = await fs.readFile(backPtrFile, 'utf8').catch(() => null);
        if (backPtr) {
          const backResolved = await fs
            .realpath(path.resolve(resolvedGitDir, backPtr.trim()))
            .catch(() => path.resolve(resolvedGitDir, backPtr.trim()));
          const expectedDotGit = await fs.realpath(dotGit).catch(() => dotGit);
          if (canonicalFsPath(backResolved) !== canonicalFsPath(expectedDotGit)) {
            if (options.requireBidirectionalWorktree) {
              fail(
                'SCOPE_DENIED',
                'Linked Git worktree bidirectional admin pointer verification failed.',
              );
            }
          }
        } else if (options.requireBidirectionalWorktree) {
          fail('SCOPE_DENIED', 'Linked Git worktree admin directory is missing its back-pointer.');
        }

        return {
          is_git_repo: true,
          is_linked_worktree: Boolean(commonRel),
          worktree_root: current,
          subproject_prefix: subprojectPrefix,
          git_dir: resolvedGitDir,
          git_common_dir: resolvedCommonDir,
          git_dir_fs_id: gitDirId,
          git_common_dir_fs_id: commonDirId,
        };
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return {
    is_git_repo: false,
    is_linked_worktree: false,
    worktree_root: resolvedCodeRoot,
    subproject_prefix: '',
    git_dir: null,
    git_common_dir: null,
    git_dir_fs_id: null,
    git_common_dir_fs_id: null,
  };
}

export function derivePhysicalCheckoutKey(identity: PhysicalCheckoutIdentity): string {
  return hash(canonical(identity));
}

export async function inspectPhysicalCheckout(
  codeRoot: string,
  options: { requireBidirectionalWorktree?: boolean } = {},
): Promise<{
  anchor: FsGitAnchor;
  identity: PhysicalCheckoutIdentity;
  physical_key: string;
}> {
  const realRoot = await fs.realpath(path.resolve(codeRoot));
  const rootFsId = await bigintFsIdentity(realRoot);
  const anchor = await probeFsGitAnchor(realRoot, options);
  const identity: PhysicalCheckoutIdentity = {
    version: 2,
    canonical_root: canonicalFsPath(realRoot),
    root_fs_id: rootFsId,
    git_common_dir_fs_id: anchor.git_common_dir_fs_id,
    git_worktree_dir_fs_id: anchor.git_dir_fs_id,
    subproject_prefix: anchor.subproject_prefix,
  };
  return {
    anchor,
    identity,
    physical_key: derivePhysicalCheckoutKey(identity),
  };
}

type Row = Record<string, unknown>;

function decodeCheckoutRow(row: Row): HostCheckoutRecord {
  return {
    checkout_id: String(row.checkout_id),
    kind: String(row.kind) as CheckoutKind,
    worktree_root: String(row.worktree_root),
    code_root: String(row.code_root),
    subproject_prefix: String(row.subproject_prefix ?? ''),
    root_fs_id: String(row.root_fs_id),
    git_common_dir_fs_id: row.git_common_dir_fs_id == null ? null : String(row.git_common_dir_fs_id),
    git_worktree_dir_fs_id:
      row.git_worktree_dir_fs_id == null ? null : String(row.git_worktree_dir_fs_id),
    physical_key: String(row.physical_key),
    generation: Number(row.generation),
    base_oid: row.base_oid == null ? null : String(row.base_oid),
    managed_branch_ref: row.managed_branch_ref == null ? null : String(row.managed_branch_ref),
    checkout_mode: String(row.checkout_mode) as CheckoutMode,
    status: String(row.status) as CheckoutStatus,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/**
 * Authoritative P0 Host checkout registry persisted in `operations.sqlite`.
 * Enforces physical directory truth, generation matching, bidirectional Git worktree pointers,
 * subproject repository authorization, and monotonic write-lease fencing tokens.
 */
export class HostCheckouts {
  private readonly db: DatabaseSync;
  private readonly projectId: string;
  private readonly stateDir: string;
  private readonly primaryFiles: Files;
  private readonly filesCache = new Map<string, Files>();
  private readonly observedLeaseEpochs = new Map<string, number>();

  constructor(db: DatabaseSync, projectId: string, stateDir: string, primaryFiles: Files) {
    this.db = db;
    this.projectId = projectId;
    this.stateDir = path.resolve(stateDir);
    this.primaryFiles = primaryFiles;
    db.exec(`
      CREATE TABLE IF NOT EXISTS host_checkouts (
        checkout_id            TEXT PRIMARY KEY,
        kind                   TEXT NOT NULL CHECK (kind IN ('primary','managed_worktree','external_worktree')),
        worktree_root          TEXT NOT NULL,
        code_root              TEXT NOT NULL,
        subproject_prefix      TEXT NOT NULL DEFAULT '',
        root_fs_id             TEXT NOT NULL,
        git_common_dir_fs_id   TEXT,
        git_worktree_dir_fs_id TEXT,
        physical_key           TEXT NOT NULL,
        generation             INTEGER NOT NULL DEFAULT 1,
        base_oid               TEXT,
        managed_branch_ref     TEXT,
        checkout_mode          TEXT NOT NULL DEFAULT 'full' CHECK (checkout_mode IN ('full','sparse_subproject')),
        status                 TEXT NOT NULL CHECK (status IN ('preparing','bootstrapping','ready','ready_degraded','failed','missing','drifted','removing','removed','unknown')),
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS host_checkouts_active_physical
        ON host_checkouts(physical_key) WHERE status NOT IN ('removed');
      CREATE TABLE IF NOT EXISTS host_repo_authorizations (
        git_common_dir_fs_id   TEXT PRIMARY KEY,
        repo_root              TEXT NOT NULL,
        subproject_prefix      TEXT NOT NULL,
        scope                  TEXT NOT NULL CHECK (scope IN ('subproject_only','sparse_subproject','full_repo','repo_worktree_managed')),
        granted_at             TEXT NOT NULL
      );
    `);
  }

  /** Idempotently initialize/refresh the primary checkout record during Host.open (0 Git processes). */
  async ensurePrimary(): Promise<HostCheckoutRecord> {
    const inspected = await inspectPhysicalCheckout(this.primaryFiles.root);
    const now = new Date().toISOString();
    const existing = this.getOptional(PRIMARY_CHECKOUT_ID);
    if (existing) {
      this.db
        .prepare(
          `UPDATE host_checkouts SET worktree_root=?, code_root=?, subproject_prefix=?,
             root_fs_id=?, git_common_dir_fs_id=?, git_worktree_dir_fs_id=?, physical_key=?,
             status='ready', updated_at=? WHERE checkout_id=?`,
        )
        .run(
          inspected.anchor.worktree_root,
          this.primaryFiles.root,
          inspected.identity.subproject_prefix,
          inspected.identity.root_fs_id,
          inspected.identity.git_common_dir_fs_id,
          inspected.identity.git_worktree_dir_fs_id,
          inspected.physical_key,
          now,
          PRIMARY_CHECKOUT_ID,
        );
      return this.get(PRIMARY_CHECKOUT_ID);
    }
    this.db
      .prepare(
        `INSERT INTO host_checkouts(
          checkout_id, kind, worktree_root, code_root, subproject_prefix,
          root_fs_id, git_common_dir_fs_id, git_worktree_dir_fs_id, physical_key,
          generation, base_oid, managed_branch_ref, checkout_mode, status, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,1,NULL,NULL,'full','ready',?,?)`,
      )
      .run(
        PRIMARY_CHECKOUT_ID,
        'primary',
        inspected.anchor.worktree_root,
        this.primaryFiles.root,
        inspected.identity.subproject_prefix,
        inspected.identity.root_fs_id,
        inspected.identity.git_common_dir_fs_id,
        inspected.identity.git_worktree_dir_fs_id,
        inspected.physical_key,
        now,
        now,
      );
    return this.get(PRIMARY_CHECKOUT_ID);
  }

  getOptional(checkoutId: string): HostCheckoutRecord | null {
    const row = this.db
      .prepare('SELECT * FROM host_checkouts WHERE checkout_id=?')
      .get(checkoutId);
    return row ? decodeCheckoutRow(row as Row) : null;
  }

  get(checkoutId: string): HostCheckoutRecord {
    const record = this.getOptional(checkoutId);
    if (!record) fail('NOT_FOUND', `Checkout ${checkoutId} is not registered on this Host.`);
    return record;
  }

  list(options: { includeRemoved?: boolean } = {}): HostCheckoutRecord[] {
    const rows = options.includeRemoved
      ? this.db.prepare('SELECT * FROM host_checkouts ORDER BY created_at, checkout_id').all()
      : this.db
          .prepare(
            "SELECT * FROM host_checkouts WHERE status <> 'removed' ORDER BY created_at, checkout_id",
          )
          .all();
    return rows.map((row) => decodeCheckoutRow(row as Row));
  }

  bindingSnapshot(checkoutId: string): {
    id: string;
    generation: number;
    root_fs_id: string;
    code_root: string;
    subproject_prefix: string;
  } | null {
    const record = this.getOptional(checkoutId);
    if (!record) return null;
    return {
      id: record.checkout_id,
      generation: record.generation,
      root_fs_id: record.root_fs_id,
      code_root: record.code_root,
      subproject_prefix: record.subproject_prefix,
    };
  }

  /** Register a verified managed or external Git worktree into this Host's authoritative catalog. */
  async registerWorktree(input: {
    checkout_id: string;
    kind: 'managed_worktree' | 'external_worktree';
    worktree_root: string;
    subproject_prefix?: string;
    base_oid?: string | null;
    managed_branch_ref?: string | null;
    checkout_mode?: CheckoutMode;
    status?: CheckoutStatus;
  }): Promise<HostCheckoutRecord> {
    if (input.checkout_id === PRIMARY_CHECKOUT_ID)
      fail('INVALID_REQUEST', 'Primary checkout identity is reserved.');
    const resolvedWt = path.resolve(input.worktree_root);
    if (!path.isAbsolute(resolvedWt)) fail('INVALID_CONFIG', 'Worktree root must be absolute.');
    if (inside(this.stateDir, resolvedWt) || inside(resolvedWt, this.stateDir))
      fail('SCOPE_DENIED', 'Worktree directory must not overlap Host private state.');

    const primary = await this.ensurePrimary();
    const prefix = input.subproject_prefix ?? primary.subproject_prefix;
    const codeRoot = prefix ? path.resolve(resolvedWt, ...prefix.split('/')) : resolvedWt;
    if (inside(this.primaryFiles.root, codeRoot) || inside(codeRoot, this.primaryFiles.root))
      fail('SCOPE_DENIED', 'Worktree directory must not overlap the primary project root.');

    const opened = await Files.open(codeRoot, this.primaryFiles.inheritedPolicy());
    const inspected = await inspectPhysicalCheckout(opened.root, {
      requireBidirectionalWorktree: true,
    });
    if (!inspected.anchor.is_git_repo)
      fail('INVALID_CONFIG', 'Worktree directory is not inside a Git repository.');
    if (
      primary.git_common_dir_fs_id &&
      inspected.identity.git_common_dir_fs_id !== primary.git_common_dir_fs_id
    )
      fail('SCOPE_DENIED', 'Worktree does not belong to this project Git repository.');

    const conflict = this.db
      .prepare(
        "SELECT checkout_id FROM host_checkouts WHERE physical_key=? AND status <> 'removed' AND checkout_id <> ?",
      )
      .get(inspected.physical_key, input.checkout_id);
    if (conflict)
      fail(
        'VERSION_CONFLICT',
        `Physical checkout directory is already registered as ${String(conflict.checkout_id)}.`,
      );

    const now = new Date().toISOString();
    const existing = this.getOptional(input.checkout_id);
    const nextGeneration = existing
      ? existing.physical_key === inspected.physical_key && existing.root_fs_id === inspected.identity.root_fs_id
        ? existing.generation
        : existing.generation + 1
      : 1;
    const status = input.status ?? 'ready';
    const mode = input.checkout_mode ?? 'full';

    this.db
      .prepare(
        `INSERT INTO host_checkouts(
          checkout_id, kind, worktree_root, code_root, subproject_prefix,
          root_fs_id, git_common_dir_fs_id, git_worktree_dir_fs_id, physical_key,
          generation, base_oid, managed_branch_ref, checkout_mode, status, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(checkout_id) DO UPDATE SET
          kind=excluded.kind,
          worktree_root=excluded.worktree_root,
          code_root=excluded.code_root,
          subproject_prefix=excluded.subproject_prefix,
          root_fs_id=excluded.root_fs_id,
          git_common_dir_fs_id=excluded.git_common_dir_fs_id,
          git_worktree_dir_fs_id=excluded.git_worktree_dir_fs_id,
          physical_key=excluded.physical_key,
          generation=excluded.generation,
          base_oid=excluded.base_oid,
          managed_branch_ref=excluded.managed_branch_ref,
          checkout_mode=excluded.checkout_mode,
          status=excluded.status,
          updated_at=excluded.updated_at`,
      )
      .run(
        input.checkout_id,
        input.kind,
        inspected.anchor.worktree_root,
        opened.root,
        inspected.identity.subproject_prefix,
        inspected.identity.root_fs_id,
        inspected.identity.git_common_dir_fs_id,
        inspected.identity.git_worktree_dir_fs_id,
        inspected.physical_key,
        nextGeneration,
        input.base_oid ?? null,
        input.managed_branch_ref ?? null,
        mode,
        status,
        existing?.created_at ?? now,
        now,
      );
    this.evictFilesCache(input.checkout_id);
    this.filesCache.set(this.cacheKey(input.checkout_id, nextGeneration, opened.root, inspected.identity.root_fs_id), opened);
    return this.get(input.checkout_id);
  }

  markStatus(checkoutId: string, status: CheckoutStatus): HostCheckoutRecord {
    const existing = this.get(checkoutId);
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE host_checkouts SET status=?, updated_at=? WHERE checkout_id=?')
      .run(status, now, checkoutId);
    if (status !== 'ready' && status !== 'ready_degraded') {
      this.evictFilesCache(checkoutId);
    }
    return { ...existing, status, updated_at: now };
  }

  async rebind(checkoutId: string): Promise<HostCheckoutRecord> {
    if (checkoutId === PRIMARY_CHECKOUT_ID)
      fail('INVALID_REQUEST', 'Primary checkout identity cannot be rebound here.');
    const existing = this.get(checkoutId);
    const opened = await Files.open(existing.code_root, this.primaryFiles.inheritedPolicy());
    const inspected = await inspectPhysicalCheckout(opened.root, {
      requireBidirectionalWorktree: true,
    });
    const primary = await this.ensurePrimary();
    if (
      primary.git_common_dir_fs_id &&
      inspected.identity.git_common_dir_fs_id !== primary.git_common_dir_fs_id
    )
      fail('SCOPE_DENIED', 'Rebound checkout no longer belongs to this project repository.');
    const nextGen = existing.generation + 1;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE host_checkouts SET worktree_root=?, code_root=?, subproject_prefix=?,
           root_fs_id=?, git_common_dir_fs_id=?, git_worktree_dir_fs_id=?, physical_key=?,
           generation=?, status='ready', updated_at=? WHERE checkout_id=?`,
      )
      .run(
        inspected.anchor.worktree_root,
        opened.root,
        inspected.identity.subproject_prefix,
        inspected.identity.root_fs_id,
        inspected.identity.git_common_dir_fs_id,
        inspected.identity.git_worktree_dir_fs_id,
        inspected.physical_key,
        nextGen,
        now,
        checkoutId,
      );
    this.evictFilesCache(checkoutId);
    this.filesCache.set(this.cacheKey(checkoutId, nextGen, opened.root, inspected.identity.root_fs_id), opened);
    return this.get(checkoutId);
  }

  removeRecord(checkoutId: string): void {
    if (checkoutId === PRIMARY_CHECKOUT_ID)
      fail('INVALID_REQUEST', 'Primary checkout cannot be removed.');
    this.evictFilesCache(checkoutId);
    this.db
      .prepare("UPDATE host_checkouts SET status='removed', updated_at=? WHERE checkout_id=?")
      .run(new Date().toISOString(), checkoutId);
  }

  /** Explicit local owner consent to manage Git worktrees when registered project is a repo subdirectory. */
  async authorizeRepositoryScope(
    scope: RepositoryAuthorizationScope,
  ): Promise<RepoAuthorizationRecord> {
    const primary = await this.ensurePrimary();
    if (!primary.git_common_dir_fs_id)
      fail('INVALID_CONFIG', 'Project is not inside a Git repository.');
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO host_repo_authorizations(git_common_dir_fs_id, repo_root, subproject_prefix, scope, granted_at)
         VALUES(?,?,?,?,?)
         ON CONFLICT(git_common_dir_fs_id) DO UPDATE SET
           repo_root=excluded.repo_root,
           subproject_prefix=excluded.subproject_prefix,
           scope=excluded.scope,
           granted_at=excluded.granted_at`,
      )
      .run(primary.git_common_dir_fs_id, primary.worktree_root, primary.subproject_prefix, scope, now);
    return this.getRepositoryAuthorization(primary.git_common_dir_fs_id)!;
  }

  getRepositoryAuthorization(gitCommonDirFsId: string): RepoAuthorizationRecord | null {
    const row = this.db
      .prepare('SELECT * FROM host_repo_authorizations WHERE git_common_dir_fs_id=?')
      .get(gitCommonDirFsId);
    if (!row) return null;
    return {
      git_common_dir_fs_id: String(row.git_common_dir_fs_id),
      repo_root: String(row.repo_root),
      subproject_prefix: String(row.subproject_prefix),
      scope: String(row.scope) as RepoAuthorizationRecord['scope'],
      granted_at: String(row.granted_at),
    };
  }

  async isRepositoryWorktreeAuthorized(
    requiredScope: 'sparse_subproject' | 'full_repo' = 'sparse_subproject',
  ): Promise<boolean> {
    const primary = await this.ensurePrimary();
    if (!primary.git_common_dir_fs_id) return false;
    if (!primary.subproject_prefix) return true;
    const auth = this.getRepositoryAuthorization(primary.git_common_dir_fs_id);
    if (!auth || auth.scope === 'subproject_only') return false;
    if (requiredScope === 'full_repo') {
      return auth.scope === 'full_repo' || auth.scope === 'repo_worktree_managed';
    }
    return (
      auth.scope === 'sparse_subproject' ||
      auth.scope === 'full_repo' ||
      auth.scope === 'repo_worktree_managed'
    );
  }

  recordLeaseEpoch(physicalKey: string, epoch: number): void {
    const current = this.observedLeaseEpochs.get(physicalKey) ?? 0;
    if (epoch > current) this.observedLeaseEpochs.set(physicalKey, epoch);
  }

  highestLeaseEpoch(physicalKey: string): number {
    return this.observedLeaseEpochs.get(physicalKey) ?? 0;
  }

  /**
   * Resolve an immutable execution context for a request.
   * Never trusts caller-supplied paths; never silently falls back to primary if a bound worktree is missing/moved.
   */
  async resolveContext(
    grant: Grant | undefined,
    explicitCheckoutId?: string,
  ): Promise<CheckoutExecutionContext> {
    let targetId: string;
    if (!grant || grant.id === 'local-owner') {
      targetId = explicitCheckoutId ?? PRIMARY_CHECKOUT_ID;
    } else if (grant.checkout) {
      if (explicitCheckoutId && explicitCheckoutId !== grant.checkout.id)
        fail('SCOPE_DENIED', 'Grant is bound to a different checkout.');
      targetId = grant.checkout.id;
    } else {
      if (explicitCheckoutId && explicitCheckoutId !== PRIMARY_CHECKOUT_ID)
        fail('SCOPE_DENIED', 'Legacy grant cannot target a non-primary checkout.');
      targetId = PRIMARY_CHECKOUT_ID;
    }

    const record = this.getOptional(targetId);
    if (!record) {
      if (targetId === PRIMARY_CHECKOUT_ID) {
        await this.ensurePrimary();
        return this.resolveContext(grant, explicitCheckoutId);
      }
      fail('CHECKOUT_UNAVAILABLE', `Bound checkout ${targetId} is no longer registered.`);
    }
    if (record.status !== 'ready' && record.status !== 'ready_degraded') {
      fail(
        'CHECKOUT_UNAVAILABLE',
        `Checkout ${record.checkout_id} is currently ${record.status} and unavailable for execution.`,
      );
    }
    if (grant?.checkout) {
      if (record.generation !== grant.checkout.generation)
        fail('CHECKOUT_MOVED', 'Checkout generation changed since authorization was issued.');
      if (record.root_fs_id !== grant.checkout.root_identity)
        fail('CHECKOUT_MOVED', 'Checkout physical directory identity changed since authorization.');
      if (grant.checkout.lease_epoch !== undefined) {
        const highest = this.highestLeaseEpoch(record.physical_key);
        if (grant.checkout.lease_epoch < highest)
          fail('LEASE_FENCED', 'Checkout write lease has been superseded by a newer epoch.');
        this.recordLeaseEpoch(record.physical_key, grant.checkout.lease_epoch);
      }
    }

    let files: Files;
    if (record.checkout_id === PRIMARY_CHECKOUT_ID) {
      files = this.primaryFiles;
      await files.rootCheck();
    } else {
      const key = this.cacheKey(record.checkout_id, record.generation, record.code_root, record.root_fs_id);
      let cached = this.filesCache.get(key);
      if (!cached) {
        try {
          cached = await Files.open(record.code_root, this.primaryFiles.inheritedPolicy());
        } catch (error) {
          this.markStatus(record.checkout_id, 'missing');
          fail(
            'CHECKOUT_UNAVAILABLE',
            `Bound worktree directory is missing or inaccessible: ${error instanceof Error ? error.message : 'unavailable'}`,
          );
        }
        const liveFsId = await bigintFsIdentity(cached.root).catch(() => null);
        if (liveFsId !== record.root_fs_id) {
          this.markStatus(record.checkout_id, 'drifted');
          fail('CHECKOUT_MOVED', 'Worktree physical directory identity no longer matches registration.');
        }
        this.filesCache.set(key, cached);
      }
      try {
        await cached.rootCheck();
      } catch {
        this.evictFilesCache(record.checkout_id);
        this.markStatus(record.checkout_id, 'missing');
        fail('CHECKOUT_UNAVAILABLE', 'Bound worktree directory disappeared or changed identity.');
      }
      files = cached;
    }

    const effectiveGrant: Grant = grant ?? {
      id: 'local-owner',
      token_hash: '',
      session_id: 'local-owner',
      workspace_id: this.projectId,
      modes: ['read', 'edit', 'execute'],
      command_profiles: [],
      browser_ids: [],
      visual_origins: [],
      artifact_ids: [],
      expires_at: '9999-12-31T23:59:59.000Z',
    };

    return {
      project_id: this.projectId,
      checkout_id: record.checkout_id,
      checkout_generation: record.generation,
      physical_key: record.physical_key,
      kind: record.kind,
      worktree_root: record.worktree_root,
      root: files.root,
      root_identity: record.root_fs_id,
      subproject_prefix: record.subproject_prefix,
      files,
      grant: effectiveGrant,
    };
  }

  private cacheKey(checkoutId: string, generation: number, codeRoot: string, rootFsId: string) {
    return `${checkoutId}\0${generation}\0${canonicalFsPath(codeRoot)}\0${rootFsId}`;
  }

  private evictFilesCache(checkoutId: string) {
    const prefix = `${checkoutId}\0`;
    for (const key of this.filesCache.keys()) {
      if (key.startsWith(prefix)) this.filesCache.delete(key);
    }
  }
}
