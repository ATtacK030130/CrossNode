import type { DatabaseSync } from 'node:sqlite';
import type { GitCheckoutState, GitCheckoutSummary } from '../../p0-host/src/git.ts';

export const PRIMARY_CHECKOUT_ID = 'primary';

export interface CachedCheckoutSummary {
  project_id: string;
  checkout_id: string;
  state: GitCheckoutState;
  is_git_repo: boolean;
  repository_root_outside_workspace: boolean;
  subproject_prefix: string;
  head_ref: string | null;
  head_oid: string | null;
  detached: boolean;
  unborn: boolean;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
  };
  dirty: boolean;
  has_custom_filters: boolean;
  unavailable_reason: string | null;
  stale: boolean;
  observed_at: string;
}

export interface ProjectGitSummary {
  checkout_id: string;
  state: GitCheckoutState;
  is_git_repo: boolean;
  repository_root_outside_workspace: boolean;
  subproject_prefix: string;
  head_ref: string | null;
  head_oid: string | null;
  detached: boolean;
  unborn: boolean;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
  };
  dirty: boolean;
  stale: boolean;
  observed_at: string;
}

type CacheRow = Record<string, unknown>;

function decodeRow(row: CacheRow): CachedCheckoutSummary {
  const staged = Number(row.dirty_staged ?? 0);
  const unstaged = Number(row.dirty_unstaged ?? 0);
  const untracked = Number(row.dirty_untracked ?? 0);
  const conflicted = Number(row.conflicted ?? 0);
  return {
    project_id: String(row.project_id),
    checkout_id: String(row.checkout_id),
    state: String(row.state) as GitCheckoutState,
    is_git_repo: Boolean(row.is_git_repo),
    repository_root_outside_workspace: Boolean(row.repository_root_outside_workspace),
    subproject_prefix: String(row.subproject_prefix ?? ''),
    head_ref: row.head_ref == null ? null : String(row.head_ref),
    head_oid: row.head_oid == null ? null : String(row.head_oid),
    detached: Boolean(row.detached),
    unborn: Boolean(row.unborn),
    upstream: row.upstream == null ? null : String(row.upstream),
    ahead: row.ahead == null ? null : Number(row.ahead),
    behind: row.behind == null ? null : Number(row.behind),
    counts: { staged, unstaged, untracked, conflicted },
    dirty: staged > 0 || unstaged > 0 || untracked > 0 || conflicted > 0,
    has_custom_filters: Boolean(row.has_custom_filters),
    unavailable_reason: row.unavailable_reason == null ? null : String(row.unavailable_reason),
    stale: Boolean(row.stale),
    observed_at: String(row.observed_at),
  };
}

export function toProjectGitSummary(entry: CachedCheckoutSummary): ProjectGitSummary {
  return {
    checkout_id: entry.checkout_id,
    state: entry.state,
    is_git_repo: entry.is_git_repo,
    repository_root_outside_workspace: entry.repository_root_outside_workspace,
    subproject_prefix: entry.subproject_prefix,
    head_ref: entry.head_ref,
    head_oid: entry.head_oid,
    detached: entry.detached,
    unborn: entry.unborn,
    upstream: entry.upstream,
    ahead: entry.ahead,
    behind: entry.behind,
    counts: { ...entry.counts },
    dirty: entry.dirty,
    stale: entry.stale,
    observed_at: entry.observed_at,
  };
}

/**
 * Pure SQLite read-projection cache for project/checkout Git summaries.
 * List and conversation hot paths read ONLY from this cache (0 Git subprocesses).
 */
export class CheckoutStatusCache {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS checkout_status_cache (
        project_id                        TEXT NOT NULL,
        checkout_id                       TEXT NOT NULL,
        state                             TEXT NOT NULL,
        is_git_repo                       INTEGER NOT NULL DEFAULT 0,
        repository_root_outside_workspace INTEGER NOT NULL DEFAULT 0,
        subproject_prefix                 TEXT NOT NULL DEFAULT '',
        head_ref                          TEXT,
        head_oid                          TEXT,
        detached                          INTEGER NOT NULL DEFAULT 0,
        unborn                            INTEGER NOT NULL DEFAULT 0,
        upstream                          TEXT,
        ahead                             INTEGER,
        behind                            INTEGER,
        dirty_staged                      INTEGER NOT NULL DEFAULT 0,
        dirty_unstaged                    INTEGER NOT NULL DEFAULT 0,
        dirty_untracked                   INTEGER NOT NULL DEFAULT 0,
        conflicted                        INTEGER NOT NULL DEFAULT 0,
        has_custom_filters                INTEGER NOT NULL DEFAULT 0,
        unavailable_reason                TEXT,
        stale                             INTEGER NOT NULL DEFAULT 0,
        observed_at                       TEXT NOT NULL,
        PRIMARY KEY (project_id, checkout_id)
      );
      CREATE INDEX IF NOT EXISTS checkout_status_cache_project
        ON checkout_status_cache(project_id, checkout_id);
    `);
  }

  get(projectId: string, checkoutId = PRIMARY_CHECKOUT_ID): CachedCheckoutSummary | null {
    const row = this.db
      .prepare('SELECT * FROM checkout_status_cache WHERE project_id=? AND checkout_id=?')
      .get(projectId, checkoutId);
    return row ? decodeRow(row as CacheRow) : null;
  }

  /** Batch read primary Git summaries for project lists in 1 SQLite query (0 Git processes). */
  getPrimaryBatch(projectIds: readonly string[]): Map<string, ProjectGitSummary> {
    const map = new Map<string, ProjectGitSummary>();
    if (!projectIds.length) return map;
    const placeholders = projectIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT * FROM checkout_status_cache WHERE checkout_id=? AND project_id IN (${placeholders})`,
      )
      .all(PRIMARY_CHECKOUT_ID, ...projectIds);
    for (const row of rows) {
      const decoded = decodeRow(row as CacheRow);
      map.set(decoded.project_id, toProjectGitSummary(decoded));
    }
    return map;
  }

  /** Batch read active managed worktree counts for project lists in 1 SQLite query. */
  getWorktreeCountsBatch(projectIds: readonly string[]): Map<string, number> {
    const counts = new Map<string, number>();
    if (!projectIds.length) return counts;
    const hasTable = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces'")
      .get();
    if (!hasTable) return counts;
    const placeholders = projectIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT project_id, COUNT(*) AS cnt FROM workspaces WHERE status='ready' AND project_id IN (${placeholders}) GROUP BY project_id`,
      )
      .all(...projectIds);
    for (const row of rows) {
      counts.set(String(row.project_id), Number(row.cnt ?? 0));
    }
    return counts;
  }

  record(
    projectId: string,
    checkoutId: string,
    summary: GitCheckoutSummary,
  ): CachedCheckoutSummary {
    this.db
      .prepare(
        `INSERT INTO checkout_status_cache(
          project_id, checkout_id, state, is_git_repo, repository_root_outside_workspace,
          subproject_prefix, head_ref, head_oid, detached, unborn, upstream, ahead, behind,
          dirty_staged, dirty_unstaged, dirty_untracked, conflicted, has_custom_filters,
          unavailable_reason, stale, observed_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?)
        ON CONFLICT(project_id, checkout_id) DO UPDATE SET
          state=excluded.state,
          is_git_repo=excluded.is_git_repo,
          repository_root_outside_workspace=excluded.repository_root_outside_workspace,
          subproject_prefix=excluded.subproject_prefix,
          head_ref=excluded.head_ref,
          head_oid=excluded.head_oid,
          detached=excluded.detached,
          unborn=excluded.unborn,
          upstream=excluded.upstream,
          ahead=excluded.ahead,
          behind=excluded.behind,
          dirty_staged=excluded.dirty_staged,
          dirty_unstaged=excluded.dirty_unstaged,
          dirty_untracked=excluded.dirty_untracked,
          conflicted=excluded.conflicted,
          has_custom_filters=excluded.has_custom_filters,
          unavailable_reason=excluded.unavailable_reason,
          stale=0,
          observed_at=excluded.observed_at`,
      )
      .run(
        projectId,
        checkoutId,
        summary.state,
        summary.is_git_repo ? 1 : 0,
        summary.repository_root_outside_workspace ? 1 : 0,
        summary.subproject_prefix,
        summary.branch.head,
        summary.branch.oid,
        summary.branch.detached ? 1 : 0,
        summary.branch.unborn ? 1 : 0,
        summary.branch.upstream,
        summary.branch.ahead,
        summary.branch.behind,
        summary.counts.staged,
        summary.counts.unstaged,
        summary.counts.untracked,
        summary.counts.conflicted,
        summary.has_custom_filters ? 1 : 0,
        summary.unavailable_reason,
        summary.observed_at,
      );
    return this.get(projectId, checkoutId)!;
  }

  markStale(projectId: string, checkoutId?: string): void {
    if (checkoutId) {
      this.db
        .prepare('UPDATE checkout_status_cache SET stale=1 WHERE project_id=? AND checkout_id=?')
        .run(projectId, checkoutId);
    } else {
      this.db
        .prepare('UPDATE checkout_status_cache SET stale=1 WHERE project_id=?')
        .run(projectId);
    }
  }

  deleteProject(projectId: string): void {
    this.db.prepare('DELETE FROM checkout_status_cache WHERE project_id=?').run(projectId);
  }
}
