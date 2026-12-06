import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';

export type LeaseOwnerKind = 'session' | 'team_job' | 'integration' | 'git_op' | 'bootstrap' | 'swarm_member' | 'swarm_verification' | 'swarm_landing';
export type CheckoutLeaseState = 'active' | 'draining';

export interface CheckoutWriteLease {
  physical_checkout_key: string;
  project_id: string;
  checkout_id: string;
  checkout_generation: number;
  lease_epoch: number;
  owner_kind: LeaseOwnerKind;
  owner_id: string;
  state: CheckoutLeaseState;
  drain_reason: string | null;
  acquired_at: string;
  updated_at: string;
}

export interface AcquireCheckoutLeaseInput {
  physical_checkout_key: string;
  project_id: string;
  checkout_id: string;
  checkout_generation: number;
  owner_kind: LeaseOwnerKind;
  owner_id: string;
}

export type AcquireCheckoutLeaseResult =
  | { ok: true; lease: CheckoutWriteLease }
  | {
      ok: false;
      holder: CheckoutWriteLease;
      reason: 'CHECKOUT_WRITE_LEASE_BUSY' | 'CHECKOUT_LEASE_DRAINING';
    };

export type AcquireMultipleCheckoutLeasesResult =
  | { ok: true; leases: CheckoutWriteLease[] }
  | {
      ok: false;
      blocked_key: string;
      holder: CheckoutWriteLease;
      reason: 'CHECKOUT_WRITE_LEASE_BUSY' | 'CHECKOUT_LEASE_DRAINING';
    };

export interface LeaseReleaseProofs {
  grant_revoked: boolean;
  host_quiescent: boolean;
  worker_stopped_or_reconciled: boolean;
}

export type CompleteLeaseReleaseResult =
  | { released: true }
  | {
      released: false;
      lease: CheckoutWriteLease | null;
      missing_proofs: Array<keyof LeaseReleaseProofs>;
    };

type Row = Record<string, SQLOutputValue>;

function decodeLeaseRow(row: Row): CheckoutWriteLease {
  return {
    physical_checkout_key: String(row.physical_checkout_key),
    project_id: String(row.project_id),
    checkout_id: String(row.checkout_id),
    checkout_generation: Number(row.checkout_generation),
    lease_epoch: Number(row.lease_epoch),
    owner_kind: String(row.owner_kind) as LeaseOwnerKind,
    owner_id: String(row.owner_id),
    state: String(row.state) as CheckoutLeaseState,
    drain_reason: row.drain_reason == null ? null : String(row.drain_reason),
    acquired_at: String(row.acquired_at),
    updated_at: String(row.updated_at),
  };
}

/**
 * Durable per-physical-checkout write lease table with monotonic fencing epochs,
 * canonical multi-lease ordering (AB-BA deadlock-free), and 3-proof draining release.
 *
 * Keyed by `physical_checkout_key` (never logical workspace ID) so two aliases or
 * external adoptions pointing at the same physical checkout can never race.
 */
export class CheckoutLeases {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS checkout_lease_epochs(
        physical_checkout_key TEXT PRIMARY KEY,
        last_epoch INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS checkout_write_leases(
        physical_checkout_key TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        checkout_id TEXT NOT NULL,
        checkout_generation INTEGER NOT NULL,
        lease_epoch INTEGER NOT NULL,
        owner_kind TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        state TEXT NOT NULL,
        drain_reason TEXT,
        acquired_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS checkout_write_leases_project_checkout
        ON checkout_write_leases(project_id, checkout_id);
    `);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore rollback failure */
      }
      throw error;
    }
  }

  private bumpEpochInTx(physicalKey: string): number {
    const existing = this.db
      .prepare('SELECT last_epoch FROM checkout_lease_epochs WHERE physical_checkout_key=?')
      .get(physicalKey);
    const next = existing ? Number(existing.last_epoch) + 1 : 1;
    this.db
      .prepare(
        `INSERT INTO checkout_lease_epochs(physical_checkout_key, last_epoch) VALUES(?, ?)
         ON CONFLICT(physical_checkout_key) DO UPDATE SET last_epoch=excluded.last_epoch`,
      )
      .run(physicalKey, next);
    return next;
  }

  highestEpoch(physicalKey: string): number {
    const row = this.db
      .prepare('SELECT last_epoch FROM checkout_lease_epochs WHERE physical_checkout_key=?')
      .get(physicalKey);
    return row ? Number(row.last_epoch) : 0;
  }

  byPhysicalKey(physicalKey: string): CheckoutWriteLease | null {
    const row = this.db
      .prepare('SELECT * FROM checkout_write_leases WHERE physical_checkout_key=?')
      .get(physicalKey);
    return row ? decodeLeaseRow(row as Row) : null;
  }

  activeForCheckout(projectId: string, checkoutId: string): CheckoutWriteLease | null {
    const row = this.db
      .prepare('SELECT * FROM checkout_write_leases WHERE project_id=? AND checkout_id=? LIMIT 1')
      .get(projectId, checkoutId);
    return row ? decodeLeaseRow(row as Row) : null;
  }

  list(projectId?: string): CheckoutWriteLease[] {
    const rows = projectId
      ? this.db
          .prepare('SELECT * FROM checkout_write_leases WHERE project_id=? ORDER BY acquired_at, physical_checkout_key')
          .all(projectId)
      : this.db
          .prepare('SELECT * FROM checkout_write_leases ORDER BY acquired_at, physical_checkout_key')
          .all();
    return rows.map((row) => decodeLeaseRow(row as Row));
  }

  /** Atomically acquire a single physical checkout write lease (idempotent for same owner). */
  tryAcquire(input: AcquireCheckoutLeaseInput): AcquireCheckoutLeaseResult {
    return this.transaction(() => {
      const existingRow = this.db
        .prepare('SELECT * FROM checkout_write_leases WHERE physical_checkout_key=?')
        .get(input.physical_checkout_key);
      if (existingRow) {
        const holder = decodeLeaseRow(existingRow as Row);
        if (holder.owner_kind === input.owner_kind && holder.owner_id === input.owner_id) {
          return { ok: true as const, lease: holder };
        }
        return {
          ok: false as const,
          holder,
          reason:
            holder.state === 'draining'
              ? ('CHECKOUT_LEASE_DRAINING' as const)
              : ('CHECKOUT_WRITE_LEASE_BUSY' as const),
        };
      }
      const epoch = this.bumpEpochInTx(input.physical_checkout_key);
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO checkout_write_leases(
            physical_checkout_key, project_id, checkout_id, checkout_generation,
            lease_epoch, owner_kind, owner_id, state, drain_reason, acquired_at, updated_at
          ) VALUES(?,?,?,?,?,?,?,'active',NULL,?,?)`,
        )
        .run(
          input.physical_checkout_key,
          input.project_id,
          input.checkout_id,
          input.checkout_generation,
          epoch,
          input.owner_kind,
          input.owner_id,
          now,
          now,
        );
      return {
        ok: true as const,
        lease: {
          physical_checkout_key: input.physical_checkout_key,
          project_id: input.project_id,
          checkout_id: input.checkout_id,
          checkout_generation: input.checkout_generation,
          lease_epoch: epoch,
          owner_kind: input.owner_kind,
          owner_id: input.owner_id,
          state: 'active',
          drain_reason: null,
          acquired_at: now,
          updated_at: now,
        },
      };
    });
  }

  /**
   * Atomically acquire multiple checkout write leases in strictly ascending
   * `physical_checkout_key` order inside a single SQLite write transaction.
   * Guarantees zero partial lock retention and makes AB-BA deadlocks impossible.
   */
  tryAcquireMultiple(inputs: AcquireCheckoutLeaseInput[]): AcquireMultipleCheckoutLeasesResult {
    if (!inputs.length) return { ok: true, leases: [] };
    const deduped = new Map<string, AcquireCheckoutLeaseInput>();
    for (const item of inputs) {
      if (!deduped.has(item.physical_checkout_key)) {
        deduped.set(item.physical_checkout_key, item);
      }
    }
    const ordered = [...deduped.values()].sort((a, b) =>
      a.physical_checkout_key < b.physical_checkout_key
        ? -1
        : a.physical_checkout_key > b.physical_checkout_key
          ? 1
          : 0,
    );

    return this.transaction(() => {
      const existingByKey = new Map<string, CheckoutWriteLease>();
      for (const item of ordered) {
        const row = this.db
          .prepare('SELECT * FROM checkout_write_leases WHERE physical_checkout_key=?')
          .get(item.physical_checkout_key);
        if (row) {
          const holder = decodeLeaseRow(row as Row);
          if (holder.owner_kind === item.owner_kind && holder.owner_id === item.owner_id) {
            existingByKey.set(item.physical_checkout_key, holder);
          } else {
            return {
              ok: false as const,
              blocked_key: item.physical_checkout_key,
              holder,
              reason:
                holder.state === 'draining'
                  ? ('CHECKOUT_LEASE_DRAINING' as const)
                  : ('CHECKOUT_WRITE_LEASE_BUSY' as const),
            };
          }
        }
      }
      const now = new Date().toISOString();
      const leases: CheckoutWriteLease[] = [];
      for (const item of ordered) {
        const kept = existingByKey.get(item.physical_checkout_key);
        if (kept) {
          leases.push(kept);
          continue;
        }
        const epoch = this.bumpEpochInTx(item.physical_checkout_key);
        this.db
          .prepare(
            `INSERT INTO checkout_write_leases(
              physical_checkout_key, project_id, checkout_id, checkout_generation,
              lease_epoch, owner_kind, owner_id, state, drain_reason, acquired_at, updated_at
            ) VALUES(?,?,?,?,?,?,?,'active',NULL,?,?)`,
          )
          .run(
            item.physical_checkout_key,
            item.project_id,
            item.checkout_id,
            item.checkout_generation,
            epoch,
            item.owner_kind,
            item.owner_id,
            now,
            now,
          );
        leases.push({
          physical_checkout_key: item.physical_checkout_key,
          project_id: item.project_id,
          checkout_id: item.checkout_id,
          checkout_generation: item.checkout_generation,
          lease_epoch: epoch,
          owner_kind: item.owner_kind,
          owner_id: item.owner_id,
          state: 'active',
          drain_reason: null,
          acquired_at: now,
          updated_at: now,
        });
      }
      return { ok: true as const, leases };
    });
  }

  /** Transition an active write lease to `draining` (blocks new writers until proofs pass). */
  beginDrain(physicalKey: string, ownerId: string, reason: string): CheckoutWriteLease | null {
    return this.transaction(() => {
      const row = this.db
        .prepare('SELECT * FROM checkout_write_leases WHERE physical_checkout_key=? AND owner_id=?')
        .get(physicalKey, ownerId);
      if (!row) return null;
      const now = new Date().toISOString();
      this.db
        .prepare(
          "UPDATE checkout_write_leases SET state='draining', drain_reason=?, updated_at=? WHERE physical_checkout_key=? AND owner_id=?",
        )
        .run(reason, now, physicalKey, ownerId);
      return {
        ...decodeLeaseRow(row as Row),
        state: 'draining',
        drain_reason: reason,
        updated_at: now,
      };
    });
  }

  /**
   * Release a write lease ONLY when all 3 liveness/safety proofs are satisfied:
   *   1. grant_revoked
   *   2. host_quiescent
   *   3. worker_stopped_or_reconciled
   * If any proof is missing, the lease stays locked in `draining` state.
   */
  completeRelease(
    physicalKey: string,
    ownerId: string,
    proofs: LeaseReleaseProofs,
  ): CompleteLeaseReleaseResult {
    const missing: Array<keyof LeaseReleaseProofs> = [];
    if (!proofs.grant_revoked) missing.push('grant_revoked');
    if (!proofs.host_quiescent) missing.push('host_quiescent');
    if (!proofs.worker_stopped_or_reconciled) missing.push('worker_stopped_or_reconciled');

    if (missing.length > 0) {
      const lease = this.beginDrain(physicalKey, ownerId, 'awaiting:' + missing.join(','));
      return { released: false, lease, missing_proofs: missing };
    }

    this.transaction(() => {
      this.db
        .prepare('DELETE FROM checkout_write_leases WHERE physical_checkout_key=? AND owner_id=?')
        .run(physicalKey, ownerId);
    });
    return { released: true };
  }

  /** Explicit owner reconciliation escape hatch for stuck/orphaned draining leases. */
  forceReleaseByOwnerReconcile(
    projectId: string,
    checkoutId: string,
    note: string,
  ): { released: number; leases: CheckoutWriteLease[]; note: string } {
    return this.transaction(() => {
      const rows = this.db
        .prepare('SELECT * FROM checkout_write_leases WHERE project_id=? AND checkout_id=?')
        .all(projectId, checkoutId);
      const leases = rows.map((row) => decodeLeaseRow(row as Row));
      if (leases.length > 0) {
        this.db
          .prepare('DELETE FROM checkout_write_leases WHERE project_id=? AND checkout_id=?')
          .run(projectId, checkoutId);
      }
      return { released: leases.length, leases, note };
    });
  }

  /**
   * Idempotently restore or retain a write lease for a surviving durable turn
   * discovered during Coordinator startup recovery.
   */
  restoreRecovered(input: AcquireCheckoutLeaseInput & { lease_epoch?: number }): CheckoutWriteLease {
    return this.transaction(() => {
      const existingRow = this.db
        .prepare('SELECT * FROM checkout_write_leases WHERE physical_checkout_key=?')
        .get(input.physical_checkout_key);
      if (existingRow) {
        const existing = decodeLeaseRow(existingRow as Row);
        if (existing.owner_kind === input.owner_kind && existing.owner_id === input.owner_id) {
          return existing;
        }
      }
      const currentEpoch = this.highestEpoch(input.physical_checkout_key);
      const epoch =
        input.lease_epoch !== undefined && input.lease_epoch > currentEpoch
          ? input.lease_epoch
          : this.bumpEpochInTx(input.physical_checkout_key);
      if (epoch > currentEpoch) {
        this.db
          .prepare(
            `INSERT INTO checkout_lease_epochs(physical_checkout_key, last_epoch) VALUES(?, ?)
             ON CONFLICT(physical_checkout_key) DO UPDATE SET last_epoch=MAX(last_epoch, excluded.last_epoch)`,
          )
          .run(input.physical_checkout_key, epoch);
      }
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO checkout_write_leases(
            physical_checkout_key, project_id, checkout_id, checkout_generation,
            lease_epoch, owner_kind, owner_id, state, drain_reason, acquired_at, updated_at
          ) VALUES(?,?,?,?,?,?,?,'active',NULL,?,?)
          ON CONFLICT(physical_checkout_key) DO UPDATE SET
            project_id=excluded.project_id,
            checkout_id=excluded.checkout_id,
            checkout_generation=excluded.checkout_generation,
            lease_epoch=excluded.lease_epoch,
            owner_kind=excluded.owner_kind,
            owner_id=excluded.owner_id,
            state='active',
            drain_reason=NULL,
            updated_at=excluded.updated_at`,
        )
        .run(
          input.physical_checkout_key,
          input.project_id,
          input.checkout_id,
          input.checkout_generation,
          epoch,
          input.owner_kind,
          input.owner_id,
          now,
          now,
        );
      return this.byPhysicalKey(input.physical_checkout_key)!;
    });
  }
}
