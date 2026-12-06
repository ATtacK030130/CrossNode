import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';

export const BASE_NODE_WINDOW = 8;
export const EXPAND_CPU_THRESHOLD = 80;
export const EXPAND_INTERVAL_MS = 5000;
export const SAMPLE_TTL_MS = 15000;
export const DEFAULT_MAX_QUEUE = 256;
export const DEFAULT_CPU_PAUSE_PERCENT = 95;

export const executionPolicySchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  // Older stored policies and clients may still send the retired estimates.
  // They no longer affect admission and are omitted from effective policy.
  const { memory_reserve_mb: _reserve, estimated_session_mb: _estimate, ...policy } = value as Record<string, unknown>;
  return policy;
}, z.object({
    global_limit: z.number().int().min(1).max(16).default(4),
    node_limit: z.number().int().min(1).max(16).default(2),
    provider_limit: z.number().int().min(1).max(16).default(2),
    project_limit: z.number().int().min(1).max(16).default(2),
    max_queue: z.number().int().min(1).max(1024).default(DEFAULT_MAX_QUEUE),
    cpu_pause_percent: z.number().min(50).max(100).default(DEFAULT_CPU_PAUSE_PERCENT),
  })
  .strict());
export type LegacyExecutionPolicy = z.infer<typeof executionPolicySchema>;

export const executionLimitUpdateSchema = z
  .object({
    max_active_tasks: z.number().int().min(1).nullable().optional(),
    clear_legacy_constraints: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => value.max_active_tasks !== undefined || value.clear_legacy_constraints === true,
    'Specify max_active_tasks or clear_legacy_constraints.',
  );
export type ExecutionLimitUpdate = z.infer<typeof executionLimitUpdateSchema>;

export type LegacyScopedConstraints = {
  node_limit?: number;
  provider_limit?: number;
  project_limit?: number;
};

const legacyScopedConstraintsSchema = z
  .object({
    node_limit: z.number().int().min(1).optional(),
    provider_limit: z.number().int().min(1).optional(),
    project_limit: z.number().int().min(1).optional(),
  })
  .strict();

const storedPolicyV2Schema = z
  .object({
    version: z.literal(2),
    max_active_tasks: z.number().int().min(1).nullable(),
    legacy_constraints: legacyScopedConstraintsSchema.nullable(),
    legacy_original: executionPolicySchema.nullable().optional(),
    max_queue: z.number().int().min(1).max(1024).default(DEFAULT_MAX_QUEUE),
    cpu_pause_percent: z.number().min(50).max(100).default(DEFAULT_CPU_PAUSE_PERCENT),
  })
  .strict();

type StoredPolicyV2 = {
  version: 2;
  max_active_tasks: number | null;
  legacy_constraints: LegacyScopedConstraints | null;
  legacy_original: LegacyExecutionPolicy | null;
  max_queue: number;
  cpu_pause_percent: number;
};

export type ExecutionPolicy = {
  max_active_tasks: number | null;
  global_limit: number | null;
  node_limit: number | null;
  provider_limit: number | null;
  project_limit: number | null;
  max_queue: number;
  cpu_pause_percent: number;
};

export type ExecutionPriority = 'P0' | 'P1' | 'P2' | 'P3';
export const EXECUTION_PRIORITY_RANK: Record<ExecutionPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export type ConstraintSource =
  | 'user_limit'
  | 'runtime_exclusive'
  | 'node_cpu'
  | 'legacy_project_limit'
  | 'legacy_provider_limit'
  | 'legacy_node_limit'
  | 'node_window'
  | 'checkout_preparing'
  | 'checkout_write_lease'
  | 'checkout_fenced'
  | 'swarm_control_plane_reserved'
  | 'swarm_worker_cap';

/** The admitted work (or durable lease owner) that currently prevents a queued ticket from starting. */
export type SchedulingHolder = {
  owner_kind: string;
  owner_id: string;
  checkout_id?: string | null;
  lease_state?: 'active' | 'draining' | null;
  drain_reason?: string | null;
  since?: string | null;
};

export type CheckoutLeaseClaimResult =
  | { ok: true; lease_epoch?: number; release?: () => void }
  | { ok: false; reason: string; source: ConstraintSource; holder?: SchedulingHolder };

type AdmissionBlock = {
  reason: string;
  source: ConstraintSource;
  holder?: SchedulingHolder;
};

function activeHolder(entry: ActiveEntry): SchedulingHolder {
  return {
    owner_kind: 'session',
    owner_id: entry.id,
    lease_state: 'active',
    drain_reason: null,
    since: entry.admitted_at,
  };
}

type Ticket = {
  id: string;
  project_id: string;
  node_id: string;
  provider: string;
  runtime: string;
  priority: ExecutionPriority;
  swarm_id?: string;
  is_swarm_worker?: boolean;
  swarm_max_active_workers?: number;
  checkout_physical_key?: string;
  checkout_access?: 'read' | 'write';
  tryClaimCheckoutLease?: () => CheckoutLeaseClaimResult;
  reason: string;
  constraint_source: ConstraintSource | null;
  blocked_by: SchedulingHolder | null;
  since: string;
  enqueued_mono: number;
  admitted_at?: string;
  admission_wait_ms?: number;
  recovered?: boolean;
  signal: AbortSignal;
  abort: () => void;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
};

type ActiveEntry = {
  id: string;
  project_id: string;
  node_id: string;
  provider: string;
  runtime: string;
  priority: ExecutionPriority;
  swarm_id?: string;
  is_swarm_worker?: boolean;
  swarm_max_active_workers?: number;
  checkout_physical_key?: string;
  checkout_access?: 'read' | 'write';
  lease_epoch?: number;
  reason: string;
  since: string;
  admitted_at: string;
  admission_wait_ms: number;
  recovered: boolean;
};

export type ResourceSample = {
  received_at: string;
  cpu_percent: number | null;
  available_bytes: number | null;
  generation?: number;
};

type NodeWindowState = {
  window: number;
  lastExpandedAt: number | null;
  lastExpandedWallAt: string | null;
  lastExpansionSampleAt: string | null;
  consumedSinceExpand: boolean;
  generation?: number;
};

type ParsedPolicyState = {
  revision: number;
  stored: StoredPolicyV2;
  policy: ExecutionPolicy;
};

export type ExecutionSchedulerOptions = {
  now?: () => number;
  monotonicNow?: () => number;
  pumpIntervalMs?: number;
};

function normalizeLegacyConstraints(
  input: LegacyScopedConstraints | null | undefined,
): LegacyScopedConstraints | null {
  if (!input) return null;
  const normalized: LegacyScopedConstraints = {};
  if (input.node_limit !== undefined) normalized.node_limit = input.node_limit;
  if (input.provider_limit !== undefined) normalized.provider_limit = input.provider_limit;
  if (input.project_limit !== undefined) normalized.project_limit = input.project_limit;
  return Object.keys(normalized).length ? normalized : null;
}

function migrateLegacyPolicy(legacy: LegacyExecutionPolicy): StoredPolicyV2 {
  const constraints: LegacyScopedConstraints = {};
  if (legacy.node_limit < legacy.global_limit) constraints.node_limit = legacy.node_limit;
  if (legacy.provider_limit < legacy.global_limit) constraints.provider_limit = legacy.provider_limit;
  if (legacy.project_limit < legacy.global_limit) constraints.project_limit = legacy.project_limit;
  return {
    version: 2,
    max_active_tasks: legacy.global_limit,
    legacy_constraints: normalizeLegacyConstraints(constraints),
    legacy_original: { ...legacy },
    max_queue: legacy.max_queue,
    cpu_pause_percent: legacy.cpu_pause_percent,
  };
}

function defaultStoredPolicy(): StoredPolicyV2 {
  return {
    version: 2,
    max_active_tasks: null,
    legacy_constraints: null,
    legacy_original: null,
    max_queue: DEFAULT_MAX_QUEUE,
    cpu_pause_percent: DEFAULT_CPU_PAUSE_PERCENT,
  };
}

function parseStoredPolicy(row: Record<string, unknown> | undefined): ParsedPolicyState {
  const revision = Number(row?.revision ?? 0);
  let stored: StoredPolicyV2;
  if (!row) {
    stored = defaultStoredPolicy();
  } else {
    const raw = JSON.parse(String(row.policy_json)) as Record<string, unknown>;
    if (raw && typeof raw === 'object' && raw.version === 2) {
      const parsed = storedPolicyV2Schema.parse(raw);
      stored = {
        version: 2,
        max_active_tasks: parsed.max_active_tasks,
        legacy_constraints: normalizeLegacyConstraints(parsed.legacy_constraints),
        legacy_original: parsed.legacy_original ?? null,
        max_queue: parsed.max_queue,
        cpu_pause_percent: parsed.cpu_pause_percent,
      };
    } else {
      stored = migrateLegacyPolicy(executionPolicySchema.parse(raw));
    }
  }
  return {
    revision,
    stored,
    policy: {
      max_active_tasks: stored.max_active_tasks,
      global_limit: stored.max_active_tasks,
      node_limit: stored.legacy_constraints?.node_limit ?? null,
      provider_limit: stored.legacy_constraints?.provider_limit ?? null,
      project_limit: stored.legacy_constraints?.project_limit ?? null,
      max_queue: stored.max_queue,
      cpu_pause_percent: stored.cpu_pause_percent,
    },
  };
}

function baseNodeWindowFor(maxActiveTasks: number | null): number {
  return maxActiveTasks === null ? BASE_NODE_WINDOW : Math.min(BASE_NODE_WINDOW, maxActiveTasks);
}

/** Fair automatic admission. Running prompts/commands are never retried or evicted. */
export class ExecutionScheduler {
  private db: DatabaseSync;
  private waiting: Ticket[] = [];
  private active = new Map<string, ActiveEntry>();
  private samples = new Map<string, ResourceSample>();
  private nodeStates = new Map<string, NodeWindowState>();
  private lastProject = '';
  private closed = false;
  private timer: ReturnType<typeof setInterval>;
  private now: () => number;
  private monotonicNow: () => number;
  private totalAdmitted = 0;
  private queuedAdmitted = 0;
  private lastWaitMs = 0;
  private maxWaitMs = 0;
  private recentWaitMs: number[] = [];

  constructor(db: DatabaseSync, options: ExecutionSchedulerOptions = {}) {
    this.db = db;
    this.now = options.now ?? (() => Date.now());
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
    db.exec(
      'CREATE TABLE IF NOT EXISTS execution_policy(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,policy_json TEXT NOT NULL)',
    );
    this.timer = setInterval(() => this.pump(), options.pumpIntervalMs ?? 500);
    this.timer.unref();
  }

  private readPolicyState(): ParsedPolicyState {
    const row = this.db.prepare('SELECT * FROM execution_policy WHERE id=1').get() as
      | Record<string, unknown>
      | undefined;
    return parseStoredPolicy(row);
  }

  /** Read-only policy snapshot; never writes to SQLite. */
  policy() {
    const state = this.readPolicyState();
    return {
      revision: state.revision,
      mode: 'automatic' as const,
      max_active_tasks: state.stored.max_active_tasks,
      effective_global_limit: state.stored.max_active_tasks,
      legacy_constraints: state.stored.legacy_constraints
        ? { ...state.stored.legacy_constraints }
        : null,
      policy: state.policy,
    };
  }

  /** Atomically update the optional global limit and/or clear migrated legacy scope constraints. */
  setLimit(expectedRevision: number, input: unknown) {
    let update: ExecutionLimitUpdate;
    try {
      update = executionLimitUpdateSchema.parse(input);
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
    let nextState!: ParsedPolicyState;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.readPolicyState();
      if (current.revision !== expectedRevision) {
        fail('VERSION_CONFLICT', 'Execution limit changed. Reload before saving.');
      }
      const nextStored: StoredPolicyV2 = {
        version: 2,
        max_active_tasks:
          update.max_active_tasks !== undefined
            ? update.max_active_tasks
            : current.stored.max_active_tasks,
        legacy_constraints: update.clear_legacy_constraints
          ? null
          : current.stored.legacy_constraints,
        legacy_original: current.stored.legacy_original,
        max_queue: current.stored.max_queue,
        cpu_pause_percent: current.stored.cpu_pause_percent,
      };
      const nextRevision = expectedRevision + 1;
      const serialized = JSON.stringify(nextStored);
      this.db
        .prepare(
          'INSERT INTO execution_policy VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,policy_json=excluded.policy_json',
        )
        .run(nextRevision, serialized);
      this.db.exec('COMMIT');
      nextState = parseStoredPolicy({ revision: nextRevision, policy_json: serialized });
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* Transaction already rolled back. */
      }
      markRequestRejected(error);
      throw error;
    }

    const base = baseNodeWindowFor(nextState.stored.max_active_tasks);
    for (const nodeState of this.nodeStates.values()) {
      if (nextState.stored.max_active_tasks !== null) {
        nodeState.window = Math.max(base, Math.min(nodeState.window, nextState.stored.max_active_tasks));
      } else {
        nodeState.window = Math.max(base, nodeState.window);
      }
    }
    this.pump(nextState);
    return this.status(nextState);
  }

  /** Reject obsolete four-quota manual configuration instead of silently dropping fields. */
  rejectLegacyConfigure(): never {
    const error = new CrossnodeError(
      'UPGRADE_REQUIRED',
      'Crossnode now schedules execution automatically. Upgrade the client to use scheduler.limit.set (max_active_tasks) instead of manual four-quota scheduler.configure.',
    );
    markRequestRejected(error);
    throw error;
  }

  configure(_revision: number, _input: unknown): never {
    return this.rejectLegacyConfigure();
  }

  /**
   * Transactional downgrade helper for release rollback to an older Host.
   * Writes a legacy v1 row whose global_limit never exceeds the current user limit
   * and preserves any still-active legacy constraints.
   */
  downgradeToLegacyPolicy(expectedRevision: number): { revision: number; policy: LegacyExecutionPolicy } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.readPolicyState();
      if (current.revision !== expectedRevision) {
        fail('VERSION_CONFLICT', 'Execution limit changed. Reload before rolling back.');
      }
      const cap =
        current.stored.max_active_tasks !== null
          ? Math.min(16, current.stored.max_active_tasks)
          : current.stored.legacy_original
            ? Math.min(16, current.stored.legacy_original.global_limit)
            : 16;
      const constraints = current.stored.legacy_constraints;
      const legacy: LegacyExecutionPolicy = {
        global_limit: cap,
        node_limit: Math.min(cap, constraints?.node_limit ?? cap),
        provider_limit: Math.min(cap, constraints?.provider_limit ?? cap),
        project_limit: Math.min(cap, constraints?.project_limit ?? cap),
        max_queue: current.stored.max_queue,
        cpu_pause_percent: current.stored.cpu_pause_percent,
      };
      const nextRevision = expectedRevision + 1;
      this.db
        .prepare(
          'INSERT INTO execution_policy VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,policy_json=excluded.policy_json',
        )
        .run(nextRevision, JSON.stringify(legacy));
      this.db.exec('COMMIT');
      return { revision: nextRevision, policy: legacy };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* Transaction already rolled back. */
      }
      markRequestRejected(error);
      throw error;
    }
  }

  private getNodeState(nodeId: string, maxActiveTasks: number | null): NodeWindowState {
    const base = baseNodeWindowFor(maxActiveTasks);
    let state = this.nodeStates.get(nodeId);
    if (!state) {
      state = {
        window: base,
        lastExpandedAt: null,
        lastExpandedWallAt: null,
        lastExpansionSampleAt: null,
        consumedSinceExpand: true,
      };
      this.nodeStates.set(nodeId, state);
    }
    return state;
  }

  private evaluateSample(
    nodeId: string,
    cpuPausePercent: number,
    nowMs = this.now(),
  ): {
    sample: ResourceSample | undefined;
    fresh: boolean;
    stale: boolean;
    invalid: boolean;
    cpuPressure: boolean;
    healthyForExpand: boolean;
    cpuPercent: number | null;
  } {
    const sample = this.samples.get(nodeId);
    if (!sample) {
      return {
        sample: undefined,
        fresh: false,
        stale: false,
        invalid: false,
        cpuPressure: false,
        healthyForExpand: false,
        cpuPercent: null,
      };
    }
    const state = this.nodeStates.get(nodeId);
    if (
      state?.generation !== undefined &&
      sample.generation !== undefined &&
      sample.generation !== state.generation
    ) {
      return {
        sample,
        fresh: false,
        stale: true,
        invalid: true,
        cpuPressure: false,
        healthyForExpand: false,
        cpuPercent: null,
      };
    }
    const receivedMs = Date.parse(sample.received_at);
    const age = Number.isFinite(receivedMs) ? nowMs - receivedMs : NaN;
    const stale = Number.isFinite(age) && age >= SAMPLE_TTL_MS;
    const fresh = Number.isFinite(age) && age >= 0 && age < SAMPLE_TTL_MS;
    const cpuValid =
      sample.cpu_percent !== null &&
      Number.isFinite(sample.cpu_percent) &&
      sample.cpu_percent >= 0 &&
      sample.cpu_percent <= 100;
    const invalid = !Number.isFinite(receivedMs) || age < 0 || !cpuValid;
    return {
      sample,
      fresh,
      stale,
      invalid,
      cpuPressure: fresh && cpuValid && sample.cpu_percent! >= cpuPausePercent,
      healthyForExpand: fresh && cpuValid && sample.cpu_percent! < EXPAND_CPU_THRESHOLD,
      cpuPercent: cpuValid ? sample.cpu_percent! : null,
    };
  }

  private effectiveWindow(nodeId: string, state: ParsedPolicyState, nowMs = this.now()): number {
    const base = baseNodeWindowFor(state.stored.max_active_tasks);
    const nodeState = this.getNodeState(nodeId, state.stored.max_active_tasks);
    if (nodeState.window > base) {
      const health = this.evaluateSample(nodeId, state.stored.cpu_pause_percent, nowMs);
      if (!health.fresh || health.invalid || health.cpuPressure) {
        nodeState.window = base;
        nodeState.consumedSinceExpand = true;
      }
    }
    if (state.stored.max_active_tasks !== null) {
      return Math.max(base, Math.min(nodeState.window, state.stored.max_active_tasks));
    }
    return Math.max(base, nodeState.window);
  }

  private resetIdleNodes(maxActiveTasks: number | null) {
    const base = baseNodeWindowFor(maxActiveTasks);
    for (const [nodeId, nodeState] of this.nodeStates) {
      const hasActive = [...this.active.values()].some((item) => item.node_id === nodeId);
      const hasQueued = this.waiting.some((item) => item.node_id === nodeId);
      if (!hasActive && !hasQueued) {
        nodeState.window = base;
        nodeState.lastExpandedAt = null;
        nodeState.consumedSinceExpand = true;
      }
    }
  }

  /** Reset adaptive window and invalidate cached sample on node disconnect/reconnect generation change. */
  resetNode(nodeId: string, generation?: number) {
    const policyState = this.readPolicyState();
    const base = baseNodeWindowFor(policyState.stored.max_active_tasks);
    this.samples.delete(nodeId);
    const nodeState = this.getNodeState(nodeId, policyState.stored.max_active_tasks);
    nodeState.window = base;
    nodeState.lastExpandedAt = null;
    nodeState.lastExpansionSampleAt = null;
    nodeState.consumedSinceExpand = true;
    if (generation !== undefined) nodeState.generation = generation;
    this.pump(policyState);
  }

  sample(nodeId: string, sample: ResourceSample) {
    const policyState = this.readPolicyState();
    const base = baseNodeWindowFor(policyState.stored.max_active_tasks);
    const nodeState = this.getNodeState(nodeId, policyState.stored.max_active_tasks);
    if (
      sample.generation !== undefined &&
      nodeState.generation !== undefined &&
      sample.generation !== nodeState.generation
    ) {
      nodeState.window = base;
      nodeState.lastExpandedAt = null;
      nodeState.lastExpansionSampleAt = null;
      nodeState.consumedSinceExpand = true;
    }
    if (sample.generation !== undefined) {
      nodeState.generation = sample.generation;
    }
    this.samples.set(nodeId, sample);

    const nowMs = this.now();
    const health = this.evaluateSample(nodeId, policyState.stored.cpu_pause_percent, nowMs);
    if (!health.fresh || health.invalid || health.cpuPressure) {
      nodeState.window = base;
      nodeState.consumedSinceExpand = true;
      this.pump(policyState);
      return;
    }

    if (health.healthyForExpand) {
      // Deduplicate repeated deliveries of the exact same telemetry sample timestamp.
      if (sample.received_at !== nodeState.lastExpansionSampleAt) {
        const activeSnapshot = [...this.active.values()];
        const activeOnNode = activeSnapshot.filter((t) => t.node_id === nodeId).length;
        const currentWindow = this.effectiveWindow(nodeId, policyState, nowMs);
        const globalLimit = policyState.stored.max_active_tasks;
        const globalHasRoom = globalLimit === null || activeSnapshot.length < globalLimit;
        const windowCanGrow = globalLimit === null || currentWindow < globalLimit;
        const hasNodeWindowBacklog = this.waiting.some((ticket) => {
          if (ticket.node_id !== nodeId) return false;
          const block = this.evaluateBlock(ticket, policyState, activeSnapshot, nowMs);
          return block?.source === 'node_window';
        });
        const nowMono = this.monotonicNow();
        const cooldownElapsed =
          nodeState.lastExpandedAt === null || nowMono - nodeState.lastExpandedAt >= EXPAND_INTERVAL_MS;

        if (
          hasNodeWindowBacklog &&
          activeOnNode >= currentWindow &&
          nodeState.consumedSinceExpand &&
          globalHasRoom &&
          windowCanGrow &&
          cooldownElapsed
        ) {
          nodeState.window = currentWindow + 1;
          nodeState.lastExpandedAt = nowMono;
          nodeState.lastExpandedWallAt = new Date(nowMs).toISOString();
          nodeState.lastExpansionSampleAt = sample.received_at;
          nodeState.consumedSinceExpand = false;
        } else if (!hasNodeWindowBacklog) {
          // Record non-backlog sample timestamps so a pre-backlog sample is not reused later.
          nodeState.lastExpansionSampleAt = sample.received_at;
        }
      }
    }

    this.pump(policyState);
  }

  get activeCount() {
    return this.active.size;
  }

  get queuedCount() {
    return this.waiting.length;
  }

  activeAndQueuedNodeIds(): string[] {
    const ids = new Set<string>();
    for (const item of this.active.values()) ids.add(item.node_id);
    for (const item of this.waiting) ids.add(item.node_id);
    return [...ids];
  }

  /**
   * Idempotently account for a surviving remote durable turn after Host restart.
   * Re-observing the same session ID never double-counts or launches duplicate work.
   */
  trackRecovered(input: {
    id: string;
    project_id: string;
    node_id: string;
    provider: string;
    runtime: string;
    priority?: ExecutionPriority;
    swarm_id?: string;
    is_swarm_worker?: boolean;
    swarm_max_active_workers?: number;
    checkout_physical_key?: string;
    checkout_access?: 'read' | 'write';
    lease_epoch?: number;
    admitted_at?: string;
    since?: string;
  }): () => void {
    const existing = this.active.get(input.id);
    if (!existing) {
      const nowIso = new Date(this.now()).toISOString();
      this.active.set(input.id, {
        id: input.id,
        project_id: input.project_id,
        node_id: input.node_id,
        provider: input.provider,
        runtime: input.runtime,
        priority: input.priority ?? 'P0',
        ...(input.swarm_id ? { swarm_id: input.swarm_id } : {}),
        ...(input.is_swarm_worker !== undefined ? { is_swarm_worker: input.is_swarm_worker } : {}),
        ...(input.swarm_max_active_workers !== undefined
          ? { swarm_max_active_workers: input.swarm_max_active_workers }
          : {}),
        ...(input.checkout_physical_key ? { checkout_physical_key: input.checkout_physical_key } : {}),
        ...(input.checkout_access ? { checkout_access: input.checkout_access } : {}),
        ...(input.lease_epoch !== undefined ? { lease_epoch: input.lease_epoch } : {}),
        reason: 'RECOVERED',
        since: input.since ?? input.admitted_at ?? nowIso,
        admitted_at: input.admitted_at ?? nowIso,
        admission_wait_ms: 0,
        recovered: true,
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.active.get(input.id);
      if (current?.recovered) {
        this.active.delete(input.id);
        this.pump();
      }
    };
  }

  /**
   * Attach a restored durable checkout write lease onto an already-tracked
   * active (especially restart-recovered) entry in place.
   */
  attachRecoveredCheckoutLease(
    sessionId: string,
    lease: { checkout_physical_key: string; checkout_access: 'write'; lease_epoch?: number },
  ): boolean {
    const entry = this.active.get(sessionId);
    if (!entry) return false;
    entry.checkout_physical_key = lease.checkout_physical_key;
    entry.checkout_access = lease.checkout_access;
    if (lease.lease_epoch !== undefined) {
      entry.lease_epoch = lease.lease_epoch;
    }
    return true;
  }

  private evaluateBlock(
    ticket: Pick<
      Ticket,
      | 'project_id'
      | 'node_id'
      | 'provider'
      | 'runtime'
      | 'checkout_physical_key'
      | 'checkout_access'
      | 'swarm_id'
      | 'is_swarm_worker'
      | 'swarm_max_active_workers'
    >,
    policyState: ParsedPolicyState,
    active: ActiveEntry[],
    nowMs = this.now(),
  ): AdmissionBlock | null {
    const maxActiveTasks = policyState.stored.max_active_tasks;
    if (maxActiveTasks !== null && active.length >= maxActiveTasks) {
      return { reason: 'GLOBAL_CAPACITY', source: 'user_limit' };
    }
    if (ticket.is_swarm_worker) {
      if (maxActiveTasks !== null && maxActiveTasks >= 2) {
        const activeSwarmWorkers = active.filter((e) => e.is_swarm_worker === true).length;
        if (activeSwarmWorkers >= maxActiveTasks - 1) {
          return {
            reason: 'SWARM_CONTROL_PLANE_RESERVED',
            source: 'swarm_control_plane_reserved',
          };
        }
      }
      if (ticket.swarm_id && ticket.swarm_max_active_workers !== undefined) {
        const activeInSwarm = active.filter(
          (e) => e.is_swarm_worker === true && e.swarm_id === ticket.swarm_id,
        ).length;
        if (activeInSwarm >= ticket.swarm_max_active_workers) {
          return {
            reason: 'SWARM_WORKER_CAP',
            source: 'swarm_worker_cap',
          };
        }
      }
    }
    const runtimeHolder = active.find(
      (t) => t.node_id === ticket.node_id && t.runtime === ticket.runtime,
    );
    if (runtimeHolder) {
      return {
        reason: 'AGENT_RUNTIME_BUSY',
        source: 'runtime_exclusive',
        holder: activeHolder(runtimeHolder),
      };
    }
    const writeHolder =
      ticket.checkout_physical_key && ticket.checkout_access === 'write'
        ? active.find(
            (t) =>
              t.checkout_physical_key === ticket.checkout_physical_key &&
              t.checkout_access === 'write',
          )
        : undefined;
    if (writeHolder) {
      return {
        reason: 'CHECKOUT_WRITE_LEASE_BUSY',
        source: 'checkout_write_lease',
        holder: activeHolder(writeHolder),
      };
    }
    const health = this.evaluateSample(ticket.node_id, policyState.stored.cpu_pause_percent, nowMs);
    if (health.cpuPressure) {
      return { reason: 'NODE_CPU_PRESSURE', source: 'node_cpu' };
    }
    const legacy = policyState.stored.legacy_constraints;
    if (legacy) {
      if (
        legacy.project_limit !== undefined &&
        active.filter((t) => t.project_id === ticket.project_id).length >= legacy.project_limit
      ) {
        return { reason: 'PROJECT_CAPACITY', source: 'legacy_project_limit' };
      }
      if (
        legacy.provider_limit !== undefined &&
        active.filter((t) => t.node_id === ticket.node_id && t.provider === ticket.provider)
          .length >= legacy.provider_limit
      ) {
        return { reason: 'PROVIDER_CAPACITY', source: 'legacy_provider_limit' };
      }
      if (
        legacy.node_limit !== undefined &&
        active.filter((t) => t.node_id === ticket.node_id).length >= legacy.node_limit
      ) {
        return { reason: 'NODE_CAPACITY', source: 'legacy_node_limit' };
      }
    }
    const window = this.effectiveWindow(ticket.node_id, policyState, nowMs);
    if (active.filter((t) => t.node_id === ticket.node_id).length >= window) {
      return { reason: 'NODE_CAPACITY', source: 'node_window' };
    }
    return null;
  }

  admissionReason(
    input: Pick<
      Ticket,
      | 'project_id'
      | 'node_id'
      | 'provider'
      | 'runtime'
      | 'checkout_physical_key'
      | 'checkout_access'
      | 'swarm_id'
      | 'is_swarm_worker'
      | 'swarm_max_active_workers'
    >,
  ) {
    const policyState = this.readPolicyState();
    const active = [...this.active.values()];
    return this.evaluateBlock(input, policyState, active)?.reason ?? null;
  }

  /** Re-evaluate queued tickets (for example after an external checkout write lease is released). */
  wake() {
    this.pump();
  }

  acquire(
    input: {
      id: string;
      project_id: string;
      node_id: string;
      provider: string;
      runtime: string;
      priority?: ExecutionPriority;
      swarm_id?: string;
      is_swarm_worker?: boolean;
      swarm_max_active_workers?: number;
      checkout_physical_key?: string;
      checkout_access?: 'read' | 'write';
      tryClaimCheckoutLease?: () => CheckoutLeaseClaimResult;
    },
    signal: AbortSignal,
    onWait?: (reason: string) => void,
  ) {
    if (this.closed)
      return Promise.reject(new CrossnodeError('CANCELLED', 'Execution scheduler closed.'));
    if (signal.aborted)
      return Promise.reject(new CrossnodeError('CANCELLED', 'Session cancelled before dispatch.'));
    if (this.active.has(input.id) || this.waiting.some((t) => t.id === input.id))
      return Promise.reject(new CrossnodeError('BUSY', 'Session already has an admission ticket.'));
    const policyState = this.readPolicyState();
    const maxQueue = policyState.stored.max_queue;
    return new Promise<() => void>((resolve, reject) => {
      const ticket: Ticket = {
        ...input,
        priority: input.priority ?? 'P0',
        signal,
        reason: 'WAITING_TURN',
        constraint_source: null,
        blocked_by: null,
        since: new Date(this.now()).toISOString(),
        enqueued_mono: this.monotonicNow(),
        resolve,
        reject,
        abort: () => {
          this.waiting = this.waiting.filter((t) => t !== ticket);
          this.resetIdleNodes(this.readPolicyState().stored.max_active_tasks);
          reject(new CrossnodeError('CANCELLED', 'Session cancelled while queued.'));
        },
      };
      signal.addEventListener('abort', ticket.abort, { once: true });
      this.waiting.push(ticket);
      // A full queue may be blocked on a different node or runtime. Give all
      // ready projects their normal fair turn before bounding retained waiters.
      this.pump(policyState);
      if (this.waiting.length > maxQueue && this.waiting.includes(ticket)) {
        this.waiting = this.waiting.filter((t) => t !== ticket);
        signal.removeEventListener('abort', ticket.abort);
        reject(new CrossnodeError('QUEUE_FULL', 'Agent execution queue is full.'));
        return;
      }
      if (this.waiting.includes(ticket)) {
        try {
          onWait?.(ticket.reason);
        } catch (error) {
          this.waiting = this.waiting.filter((t) => t !== ticket);
          signal.removeEventListener('abort', ticket.abort);
          reject(error);
          return;
        }
      }
    });
  }

  private pump(preloadedPolicy?: ParsedPolicyState) {
    if (this.closed) return;
    if (!this.waiting.length) {
      if (this.nodeStates.size) {
        const state = preloadedPolicy ?? this.readPolicyState();
        this.resetIdleNodes(state.stored.max_active_tasks);
      }
      return;
    }
    // Read policy once for this synchronous admission pass.
    const policyState = preloadedPolicy ?? this.readPolicyState();
    const nowMs = this.now();
    this.resetIdleNodes(policyState.stored.max_active_tasks);
    while (this.waiting.length) {
      // Refresh active snapshot after each admission, shared across this scan.
      const activeSnapshot = [...this.active.values()];
      const ready = this.waiting.filter((ticket) => {
        const block = this.evaluateBlock(ticket, policyState, activeSnapshot, nowMs);
        ticket.reason = block?.reason ?? 'WAITING_TURN';
        ticket.constraint_source = block?.source ?? null;
        ticket.blocked_by = block?.holder ?? null;
        return !block;
      });
      if (!ready.length) return;
      // Zero Hold-and-Wait: evaluate checkout write leases atomically inside admission.
      // Prioritize higher priority tiers (P0 -> P1 -> P2 -> P3) and within each tier
      // apply per-project round-robin. Only drop to a lower tier if no ticket in the
      // higher tier can claim its checkout lease.
      let next: Ticket | undefined;
      let claimedLease: Extract<CheckoutLeaseClaimResult, { ok: true }> | undefined;
      for (const tier of ['P0', 'P1', 'P2', 'P3'] as const) {
        const tierRank = EXECUTION_PRIORITY_RANK[tier];
        const candidates = ready.filter(
          (ticket) => EXECUTION_PRIORITY_RANK[ticket.priority] === tierRank,
        );
        while (candidates.length) {
          const projects = [...new Set(candidates.map((t) => t.project_id))];
          const project = projects[(projects.indexOf(this.lastProject) + 1) % projects.length];
          const pick = candidates.find((t) => t.project_id === project);
          if (!pick) break;
          const idx = candidates.indexOf(pick);
          if (idx >= 0) candidates.splice(idx, 1);
          if (pick.tryClaimCheckoutLease) {
            const claim = pick.tryClaimCheckoutLease();
            if (!claim.ok) {
              pick.reason = claim.reason;
              pick.constraint_source = claim.source;
              pick.blocked_by = claim.holder ?? null;
              continue;
            }
            claimedLease = claim;
          }
          next = pick;
          break;
        }
        if (next) break;
      }
      if (!next) return;
      this.waiting = this.waiting.filter((t) => t !== next);
      next.signal.removeEventListener('abort', next.abort);
      this.lastProject = next.project_id;
      const waitMs = Math.max(0, Math.round((this.monotonicNow() - next.enqueued_mono) * 100) / 100);
      this.totalAdmitted++;
      if (waitMs > 0) this.queuedAdmitted++;
      this.lastWaitMs = waitMs;
      if (waitMs > this.maxWaitMs) this.maxWaitMs = waitMs;
      this.recentWaitMs.push(waitMs);
      if (this.recentWaitMs.length > 200) this.recentWaitMs.shift();

      const activeEntry: ActiveEntry = {
        id: next.id,
        project_id: next.project_id,
        node_id: next.node_id,
        provider: next.provider,
        runtime: next.runtime,
        priority: next.priority,
        ...(next.swarm_id ? { swarm_id: next.swarm_id } : {}),
        ...(next.is_swarm_worker !== undefined ? { is_swarm_worker: next.is_swarm_worker } : {}),
        ...(next.swarm_max_active_workers !== undefined
          ? { swarm_max_active_workers: next.swarm_max_active_workers }
          : {}),
        ...(next.checkout_physical_key ? { checkout_physical_key: next.checkout_physical_key } : {}),
        ...(next.checkout_access ? { checkout_access: next.checkout_access } : {}),
        ...(claimedLease?.lease_epoch !== undefined ? { lease_epoch: claimedLease.lease_epoch } : {}),
        reason: next.reason,
        since: next.since,
        admitted_at: new Date(nowMs).toISOString(),
        admission_wait_ms: waitMs,
        recovered: false,
      };
      this.active.set(next.id, activeEntry);

      const nodeState = this.getNodeState(next.node_id, policyState.stored.max_active_tasks);
      const activeOnNode = [...this.active.values()].filter((t) => t.node_id === next.node_id).length;
      if (!nodeState.consumedSinceExpand && activeOnNode >= nodeState.window) {
        nodeState.consumedSinceExpand = true;
      }

      const leaseRelease = claimedLease?.release;
      let released = false;
      next.resolve(() => {
        if (released) return;
        released = true;
        this.active.delete(next.id);
        try {
          leaseRelease?.();
        } finally {
          this.pump();
        }
      });
    }
  }

  private p95WaitMs(): number {
    if (!this.recentWaitMs.length) return 0;
    const sorted = [...this.recentWaitMs].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    return sorted[Math.max(0, index)]!;
  }

  status(preloadedPolicy?: ParsedPolicyState) {
    const policyState = preloadedPolicy ?? this.readPolicyState();
    const nowMs = this.now();
    const baseWindow = baseNodeWindowFor(policyState.stored.max_active_tasks);
    const active = [...this.active.values()];
    const nodeIds = new Set<string>([
      ...active.map((item) => item.node_id),
      ...this.waiting.map((item) => item.node_id),
      ...this.samples.keys(),
      ...this.nodeStates.keys(),
    ]);
    const nodes = [...nodeIds].map((node_id) => {
      const nodeState = this.nodeStates.get(node_id);
      const health = this.evaluateSample(node_id, policyState.stored.cpu_pause_percent, nowMs);
      const window = this.effectiveWindow(node_id, policyState, nowMs);
      return {
        node_id,
        window,
        base_window: baseWindow,
        active: active.filter((item) => item.node_id === node_id).length,
        queued: this.waiting.filter((item) => item.node_id === node_id).length,
        cpu_percent: health.cpuPercent,
        sample_received_at: health.sample?.received_at ?? null,
        sample_stale: health.stale,
        cpu_pressure: health.cpuPressure,
        last_expanded_at: nodeState?.lastExpandedWallAt ?? null,
      };
    });
    return {
      revision: policyState.revision,
      mode: 'automatic' as const,
      max_active_tasks: policyState.stored.max_active_tasks,
      effective_global_limit: policyState.stored.max_active_tasks,
      legacy_constraints: policyState.stored.legacy_constraints
        ? { ...policyState.stored.legacy_constraints }
        : null,
      draining:
        policyState.stored.max_active_tasks !== null &&
        active.length > policyState.stored.max_active_tasks,
      policy: policyState.policy,
      active,
      queued: this.waiting.map(
        ({
          id,
          project_id,
          node_id,
          provider,
          runtime,
          priority,
          reason,
          constraint_source,
          blocked_by,
          since,
        }) => ({
          id,
          project_id,
          node_id,
          provider,
          runtime,
          priority,
          reason,
          constraint_source,
          blocked_by: blocked_by ? { ...blocked_by } : null,
          since,
        }),
      ),
      samples: [...this.samples].map(([node_id, sample]) => {
        const receivedMs = Date.parse(sample.received_at);
        return {
          node_id,
          ...sample,
          stale: !Number.isFinite(receivedMs) || nowMs - receivedMs >= SAMPLE_TTL_MS,
        };
      }),
      nodes,
      metrics: {
        total_admitted: this.totalAdmitted,
        queued_admitted: this.queuedAdmitted,
        last_wait_ms: this.lastWaitMs,
        max_wait_ms: this.maxWaitMs,
        p95_wait_ms: this.p95WaitMs(),
      },
      closed: this.closed,
    };
  }

  session(id: string) {
    const ticket = this.waiting.find((t) => t.id === id);
    if (ticket) {
      const {
        project_id,
        node_id,
        provider,
        runtime,
        priority,
        reason,
        constraint_source,
        blocked_by,
        since,
      } = ticket;
      return {
        state: 'queued' as const,
        id,
        project_id,
        node_id,
        provider,
        runtime,
        priority,
        reason,
        constraint_source,
        blocked_by: blocked_by ? { ...blocked_by } : null,
        since,
      };
    }
    const activeEntry = this.active.get(id);
    return activeEntry
      ? {
          state: 'admitted' as const,
          priority: activeEntry.priority,
          reason: null,
          blocked_by: null,
        }
      : null;
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const ticket of this.waiting.splice(0)) {
      ticket.signal.removeEventListener('abort', ticket.abort);
      ticket.reject(new CrossnodeError('CANCELLED', 'Execution scheduler closed.'));
    }
  }
}
