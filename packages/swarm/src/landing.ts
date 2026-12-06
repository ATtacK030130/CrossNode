import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { commandEnvironment } from '../../p0-host/src/commands.ts';
import { safeGitConfigArgs } from '../../p0-host/src/git.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import type {
  SwarmLandingRecord,
  SwarmLandingStatus,
  SwarmMemberRecord,
  SwarmRecord,
} from './contracts.ts';

export const SWARM_LANDING_PRIMARY_CHECKOUT_ID = 'primary' as const;
export const SWARM_LANDING_DEFAULT_GIT_TIMEOUT_MS = 60_000;
const SWARM_LANDING_MAX_GIT_BUFFER_BYTES = 16 * 1024 * 1024;
const SWARM_FALLBACK_GIT_AUTHOR_NAME = 'Crossnode Swarm';
const SWARM_FALLBACK_GIT_AUTHOR_EMAIL = 'swarm@crossnode.local';

const BUSY_MEMBER_STATES = new Set<string>(['working', 'queued', 'spawning', 'killing']);
const ACTIVE_STAGING_LANDING_STATUSES = new Set<SwarmLandingStatus>([
  'staging',
  'conflict',
  'verifying',
  'held_for_user',
]);
const RESUMABLE_STAGING_STATUSES = new Set<SwarmLandingStatus>(['conflict', 'verifying']);
const UNMERGED_PORCELAIN_CODES = new Set<string>(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const GIT_OID_RE = /^[a-f0-9]{40,64}$/;

// ---------------------------------------------------------------------------
// Port Interfaces & Contracts
// ---------------------------------------------------------------------------

export interface SwarmLandingStorePort {
  getSwarm(swarmId: string): SwarmRecord;
  getMember(swarmId: string, name: string): SwarmMemberRecord;
  listMembers(swarmId: string): SwarmMemberRecord[];
  listLandings(swarmId: string): SwarmLandingRecord[];
  createLanding(
    swarmId: string,
    input: {
      idempotency_key: string;
      member_names: string[];
      request_hash: string;
      status?: SwarmLandingStatus;
      staging_checkout_id?: string | null;
      staging_tree_oid?: string | null;
      verified_tree_oid?: string | null;
      conflict_files?: string[] | null;
      landed_commit_oid?: string | null;
      error?: Record<string, unknown> | null;
    },
  ): { landing: SwarmLandingRecord; replayed: boolean };
  getLanding(swarmId: string, landingId: string): SwarmLandingRecord | null;
  getLandingByIdempotency(swarmId: string, idempotencyKey: string): SwarmLandingRecord | null;
  updateLanding(
    swarmId: string,
    landingId: string,
    patch: {
      staging_checkout_id?: string | null;
      staging_tree_oid?: string | null;
      verified_tree_oid?: string | null;
      status?: SwarmLandingStatus;
      conflict_files?: string[] | null;
      landed_commit_oid?: string | null;
      error?: Record<string, unknown> | null;
    },
  ): SwarmLandingRecord;
  findActiveStagingLanding(swarmId: string): SwarmLandingRecord | null;
}

export interface SwarmCheckoutDirtyFile {
  path: string;
  status: string;
  untracked?: boolean;
  original_path?: string | null;
}

export interface SwarmCheckoutInspectResult {
  checkout_id: string;
  physical_key: string | null;
  generation: number;
  code_root: string;
  is_git: boolean;
  branch: string | null;
  head_oid: string | null;
  tree_oid: string | null;
  dirty_files: Array<SwarmCheckoutDirtyFile>;
  changed_paths_from_base: string[];
  ahead_commits: number;
  has_unmerged_conflicts: boolean;
}

export interface SwarmWorktreeSnapshotResult {
  commit_oid: string;
  tree_oid: string;
  had_uncommitted: boolean;
}

export interface SwarmDryRunMergeTreeResult {
  clean: boolean;
  merged_tree_oid: string | null;
  conflict_files: string[];
}

export interface SwarmStagingWorktreeInfo {
  checkout_id: string;
  physical_key: string;
  code_root: string;
  generation: number;
}

export type SwarmStagingMergeResult =
  | { ok: true; head_oid: string; tree_oid: string }
  | { ok: false; conflict_files: string[]; message: string };

export interface SwarmFinalizeStagingResult {
  head_oid: string;
  tree_oid: string;
  changed_paths_from_primary: string[];
}

export interface SwarmLandStagingInput {
  staging_checkout_id: string;
  primary_checkout_id: string;
  staging_head_oid: string;
  changed_paths: string[];
  mode: 'merge' | 'integrate';
  overwrite_conflicts?: boolean;
  commit_message: string;
  idempotency_key: string;
}

export interface SwarmLandStagingResult {
  landed_commit_oid: string | null;
  method: 'merge' | 'integrate';
}

export interface SwarmLandingGitPort {
  inspectCheckout(
    checkoutId: string,
    baseOid: string | null,
  ): Promise<SwarmCheckoutInspectResult>;
  snapshotWorktreeCommit(
    checkoutId: string,
    label: string,
  ): Promise<SwarmWorktreeSnapshotResult>;
  dryRunMergeTree(
    baseCommitOid: string,
    commitA: string,
    commitB: string,
  ): Promise<SwarmDryRunMergeTreeResult>;
  createStagingWorktree(input: {
    checkout_id: string;
    base_oid: string;
    branch: string;
  }): Promise<SwarmStagingWorktreeInfo>;
  mergeCommitIntoStaging(
    stagingCheckoutId: string,
    sourceCommitOid: string,
    label: string,
  ): Promise<SwarmStagingMergeResult>;
  finalizeStagingCommits(
    stagingCheckoutId: string,
    message: string,
  ): Promise<SwarmFinalizeStagingResult>;
  landStagingToPrimary(input: SwarmLandStagingInput): Promise<SwarmLandStagingResult>;
  removeStagingWorktree(
    stagingCheckoutId: string,
    options?: { force?: boolean; delete_branch?: boolean },
  ): Promise<void>;
  createPrimaryDirtySnapshot?(primaryCheckoutId: string): Promise<string | null>;
}

export interface SwarmLandingLeaseTarget {
  physical_checkout_key: string;
  checkout_id: string;
  checkout_generation: number;
}

export type SwarmLandingLeaseResult =
  | { ok: true; release: () => Promise<void> }
  | { ok: false; reason: string; holder_id?: string };

export interface SwarmLandingLeasePort {
  acquireMultiple(
    targets: Array<SwarmLandingLeaseTarget>,
    ownerId: string,
  ): Promise<SwarmLandingLeaseResult>;
}

export interface SwarmLandingPipelineDeps {
  store: SwarmLandingStorePort;
  gitPort: SwarmLandingGitPort;
  leasePort?: SwarmLandingLeasePort;
  primaryCheckoutId?: string;
}

// ---------------------------------------------------------------------------
// Verification Freshness Types & Evaluator
// ---------------------------------------------------------------------------

export type SwarmVerificationStaleReason =
  | 'missing_verification'
  | 'tree_modified_after_verify';

export interface SwarmVerificationStaleItem {
  name: string;
  checkout_id: string;
  reason: SwarmVerificationStaleReason;
  verified_tree_oid: string | null;
  current_tree_oid: string | null;
}

export interface SwarmVerificationFreshnessTarget {
  member: Pick<SwarmMemberRecord, 'name' | 'checkout_id' | 'verified_tree_oid'>;
  current_tree_oid: string | null;
}

export interface SwarmVerificationFreshnessResult {
  all_fresh: boolean;
  stale_members: SwarmVerificationStaleItem[];
}

function normalizeNonEmptyString(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveEffectiveVerifiedTreeOid(
  member: Pick<SwarmMemberRecord, 'name' | 'checkout_id' | 'verified_tree_oid'>,
  swarm: Pick<SwarmRecord, 'overview'>,
  currentTreeOid: string | null,
): string | null {
  const direct = normalizeNonEmptyString(member.verified_tree_oid);
  if (direct) return direct;

  const workstreams = swarm.overview?.workstreams ?? [];
  const byCheckout = workstreams.filter(
    (ws) =>
      ws.checkout_id === member.checkout_id &&
      normalizeNonEmptyString(ws.verified_tree_oid) !== null,
  );
  if (byCheckout.length > 0) {
    const matchingCurrent = currentTreeOid
      ? byCheckout.find((ws) => normalizeNonEmptyString(ws.verified_tree_oid) === currentTreeOid)
      : undefined;
    return normalizeNonEmptyString(
      (matchingCurrent ?? byCheckout[byCheckout.length - 1])!.verified_tree_oid,
    );
  }

  const byOwner = workstreams.filter(
    (ws) =>
      ws.owner === member.name && normalizeNonEmptyString(ws.verified_tree_oid) !== null,
  );
  if (byOwner.length > 0) {
    const matchingCurrent = currentTreeOid
      ? byOwner.find((ws) => normalizeNonEmptyString(ws.verified_tree_oid) === currentTreeOid)
      : undefined;
    return normalizeNonEmptyString(
      (matchingCurrent ?? byOwner[byOwner.length - 1])!.verified_tree_oid,
    );
  }

  return null;
}

/**
 * Evaluates verification freshness for each target member by comparing the anchored
 * `verified_tree_oid` (falling back to a matching workstream in `swarm.overview.workstreams`
 * when `member.verified_tree_oid` is null) against the checkout's live `current_tree_oid`.
 */
export function evaluateVerificationFreshness(input: {
  swarm: Pick<SwarmRecord, 'overview'>;
  targets: readonly SwarmVerificationFreshnessTarget[];
}): SwarmVerificationFreshnessResult {
  const staleMembers: SwarmVerificationStaleItem[] = [];

  for (const target of input.targets) {
    const currentTreeOid = normalizeNonEmptyString(target.current_tree_oid);
    const verifiedTreeOid = resolveEffectiveVerifiedTreeOid(
      target.member,
      input.swarm,
      currentTreeOid,
    );

    if (verifiedTreeOid === null) {
      staleMembers.push({
        name: target.member.name,
        checkout_id: target.member.checkout_id,
        reason: 'missing_verification',
        verified_tree_oid: null,
        current_tree_oid: currentTreeOid,
      });
    } else if (verifiedTreeOid !== currentTreeOid) {
      staleMembers.push({
        name: target.member.name,
        checkout_id: target.member.checkout_id,
        reason: 'tree_modified_after_verify',
        verified_tree_oid: verifiedTreeOid,
        current_tree_oid: currentTreeOid,
      });
    }
  }

  return {
    all_fresh: staleMembers.length === 0,
    stale_members: staleMembers,
  };
}

// ---------------------------------------------------------------------------
// Internal Path, Validation & Lease Utilities
// ---------------------------------------------------------------------------

function normalizeRepoPath(raw: string): string {
  const slashes = raw.replaceAll('\\', '/').replace(/^\.\//, '');
  return slashes.endsWith('/') && slashes.length > 1 ? slashes.slice(0, -1) : slashes;
}

function deduplicateSorted(items: readonly string[]): string[] {
  return Array.from(new Set(items.filter(Boolean))).sort();
}

function deduplicatePreserveOrder(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function sameMemberSet(a: readonly string[], b: readonly string[]): boolean {
  const left = deduplicateSorted(a);
  const right = deduplicateSorted(b);
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function isMemberUnknown(member: SwarmMemberRecord): boolean {
  return member.member_state === 'unknown' || (member.runtime_state as string) === 'unknown';
}

function isMemberBusy(member: SwarmMemberRecord): boolean {
  return BUSY_MEMBER_STATES.has(member.member_state);
}

function isConflictPorcelainStatus(status: string): boolean {
  return UNMERGED_PORCELAIN_CODES.has(status) || status.includes('U');
}

function pathsCollide(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function computeDirtyOverlaps(
  changedPaths: readonly string[],
  primaryDirtyFiles: readonly SwarmCheckoutDirtyFile[],
): string[] {
  if (changedPaths.length === 0 || primaryDirtyFiles.length === 0) return [];
  const primaryPaths: string[] = [];
  const primaryExact = new Set<string>();
  for (const entry of primaryDirtyFiles) {
    const p = normalizeRepoPath(entry.path);
    if (p) {
      primaryPaths.push(p);
      primaryExact.add(p);
    }
    if (entry.original_path) {
      const orig = normalizeRepoPath(entry.original_path);
      if (orig && !primaryExact.has(orig)) {
        primaryPaths.push(orig);
        primaryExact.add(orig);
      }
    }
  }

  const overlaps: string[] = [];
  for (const rawChanged of changedPaths) {
    const changed = normalizeRepoPath(rawChanged);
    if (!changed) continue;
    if (primaryExact.has(changed) || primaryPaths.some((dirty) => pathsCollide(changed, dirty))) {
      overlaps.push(changed);
    }
  }
  return deduplicateSorted(overlaps);
}

function primaryHasTrackedDirtyChanges(
  primaryDirtyFiles: readonly SwarmCheckoutDirtyFile[],
): boolean {
  return primaryDirtyFiles.some((f) => f.untracked !== true && f.status !== '??');
}

function formatStaleVerificationMessage(staleMembers: readonly SwarmVerificationStaleItem[]): string {
  const details = staleMembers
    .map((item) => {
      if (item.reason === 'missing_verification') {
        return `${item.name} (${item.checkout_id}): missing verification (current_tree_oid=${item.current_tree_oid ?? 'null'})`;
      }
      return `${item.name} (${item.checkout_id}): tree modified after verify (verified=${item.verified_tree_oid ?? 'null'}, current=${item.current_tree_oid ?? 'null'})`;
    })
    .join('; ');
  return `Verification freshness gate failed: ${details}. Re-verify the stale worktree(s) or pass allow_stale_verification=true.`;
}

function computeLandingRequestHash(input: {
  member_names: readonly string[];
  stage_only: boolean;
  allow_stale_verification: boolean;
}): string {
  return hash(
    canonical({
      member_names: [...input.member_names],
      stage_only: input.stage_only,
      allow_stale_verification: input.allow_stale_verification,
    }),
  );
}

function buildLeaseTargets(
  checkouts: ReadonlyArray<Pick<SwarmCheckoutInspectResult, 'checkout_id' | 'physical_key' | 'generation'>>,
): SwarmLandingLeaseTarget[] {
  const byKey = new Map<string, SwarmLandingLeaseTarget>();
  for (const checkout of checkouts) {
    const key = checkout.physical_key ?? checkout.checkout_id;
    if (!byKey.has(key)) {
      byKey.set(key, {
        physical_checkout_key: key,
        checkout_id: checkout.checkout_id,
        checkout_generation: checkout.generation,
      });
    }
  }
  return Array.from(byKey.values()).sort((a, b) =>
    a.physical_checkout_key.localeCompare(b.physical_checkout_key),
  );
}

async function acquireLeasesOrThrow(
  leasePort: SwarmLandingLeasePort | undefined,
  targets: SwarmLandingLeaseTarget[],
  ownerId: string,
): Promise<() => Promise<void>> {
  if (!leasePort || targets.length === 0) {
    return async () => undefined;
  }
  const acquired = await leasePort.acquireMultiple(targets, ownerId);
  if (!acquired.ok) {
    const holderNote = acquired.holder_id ? ` (held by ${acquired.holder_id})` : '';
    fail(
      'BUSY',
      `Failed to acquire checkout leases for landing: ${acquired.reason}${holderNote}.`,
    );
  }
  return acquired.release;
}

function settleSupersededStagingLandings(
  store: SwarmLandingStorePort,
  swarmId: string,
  primaryLandingId: string,
  stagingCheckoutId: string,
  patch: {
    status: 'landed' | 'aborted';
    landed_commit_oid?: string | null;
    staging_tree_oid?: string | null;
  },
): void {
  const all = store.listLandings(swarmId);
  for (const other of all) {
    if (other.id === primaryLandingId) continue;
    if (other.staging_checkout_id !== stagingCheckoutId) continue;
    if (!ACTIVE_STAGING_LANDING_STATUSES.has(other.status)) continue;
    store.updateLanding(swarmId, other.id, {
      status: patch.status,
      ...(patch.status === 'landed'
        ? {
            landed_commit_oid: patch.landed_commit_oid ?? null,
            staging_tree_oid: patch.staging_tree_oid ?? other.staging_tree_oid,
            conflict_files: null,
            error: null,
          }
        : {}),
    });
  }
}

function extractRemainingMemberNames(
  errorObj: Record<string, unknown> | null | undefined,
): string[] {
  if (!errorObj) return [];
  const raw = errorObj.remaining_member_names;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

// ---------------------------------------------------------------------------
// Stage 1: planSwarmLanding (Strictly Read-Only & Zero Side Effects)
// ---------------------------------------------------------------------------

export interface PlanSwarmLandingInput {
  swarm_id: string;
  member_names: string[];
}

export interface SwarmLandPlanBlocker {
  code: string;
  member_name: string | null;
  message: string;
}

export interface SwarmLandPlanMemberSummary {
  name: string;
  member_state: SwarmMemberRecord['member_state'];
  runtime_state: SwarmMemberRecord['runtime_state'];
  workspace_mode: SwarmMemberRecord['workspace_mode'];
  checkout_id: string;
  branch: string | null;
  head_oid: string | null;
  tree_oid: string | null;
  snapshot_commit_oid: string | null;
  had_uncommitted: boolean;
  ahead_commits: number;
  dirty_file_count: number;
  changed_paths_from_base: string[];
  verified_tree_oid: string | null;
  verification_fresh: boolean;
  has_unmerged_conflicts: boolean;
}

export interface SwarmLandPairwiseConflict {
  member_a: string;
  member_b: string;
  conflict_files: string[];
}

export type SwarmPredictedStage4Outcome = 'auto_land' | 'held_for_user' | 'blocked';

export interface SwarmLandPlanResult {
  swarm_id: string;
  base_oid: string | null;
  primary_head_oid: string | null;
  ready_to_land: boolean;
  blockers: SwarmLandPlanBlocker[];
  stale_members: SwarmVerificationStaleItem[];
  members: SwarmLandPlanMemberSummary[];
  pairwise_conflicts: SwarmLandPairwiseConflict[];
  sequential_conflict_files: string[];
  primary_dirty_overlaps: string[];
  predicted_stage4_outcome: SwarmPredictedStage4Outcome;
}

/**
 * Stage 1 (`swarm_land_plan`): read-only pre-flight inspection, freshness check,
 * zero-side-effect snapshot + pairwise/sequential `merge-tree` conflict matrix,
 * and primary dirty-draft overlap analysis. Never mutates primary, worker trees, or DB.
 */
export async function planSwarmLanding(
  deps: SwarmLandingPipelineDeps,
  input: PlanSwarmLandingInput,
): Promise<SwarmLandPlanResult> {
  const primaryCheckoutId = deps.primaryCheckoutId ?? SWARM_LANDING_PRIMARY_CHECKOUT_ID;
  const memberNames = deduplicatePreserveOrder(input.member_names);
  if (memberNames.length === 0) {
    fail('INVALID_REQUEST', 'member_names must contain at least one member.');
  }

  const swarm = deps.store.getSwarm(input.swarm_id);
  const targetMembers = memberNames.map((name) => deps.store.getMember(swarm.id, name));

  const primary = await deps.gitPort.inspectCheckout(primaryCheckoutId, swarm.base_oid);
  if (!primary.is_git) {
    fail(
      'NON_GIT_WORKTREE_UNAVAILABLE',
      'Primary checkout is not a Git repository; multi-worktree landing is unavailable.',
    );
  }

  const blockers: SwarmLandPlanBlocker[] = [];
  if (primary.has_unmerged_conflicts) {
    blockers.push({
      code: 'VERSION_CONFLICT',
      member_name: null,
      message: 'Primary checkout has unresolved Git merge conflicts.',
    });
  }
  if (!primary.head_oid) {
    blockers.push({
      code: 'GIT_UNAVAILABLE',
      member_name: null,
      message: 'Primary checkout has an unborn HEAD (no commits yet).',
    });
  }

  const memberBaseOid = swarm.base_oid ?? primary.head_oid;
  const mergeBaseOid = swarm.base_oid ?? primary.head_oid;

  interface InspectedPlanMember {
    member: SwarmMemberRecord;
    inspected: SwarmCheckoutInspectResult | null;
    snapshot: SwarmWorktreeSnapshotResult | null;
    changed_paths: string[];
    eligible_for_merge: boolean;
  }

  const inspectedMembers: InspectedPlanMember[] = [];

  for (const member of targetMembers) {
    let eligible = true;

    if (member.workspace_mode !== 'worktree' || member.checkout_id === primaryCheckoutId) {
      blockers.push({
        code: 'INVALID_REQUEST',
        member_name: member.name,
        message: `Member "${member.name}" does not own an isolated Git worktree (workspace_mode=${member.workspace_mode}, checkout_id=${member.checkout_id}).`,
      });
      eligible = false;
    }

    if (isMemberUnknown(member)) {
      blockers.push({
        code: 'STATE_UNKNOWN',
        member_name: member.name,
        message: `Member "${member.name}" is in unknown state and must be reconciled before landing.`,
      });
      eligible = false;
    } else if (isMemberBusy(member)) {
      blockers.push({
        code: 'BUSY',
        member_name: member.name,
        message: `Member "${member.name}" is currently ${member.member_state}; wait for steady state before landing.`,
      });
      eligible = false;
    }

    let inspected: SwarmCheckoutInspectResult | null = null;
    if (member.workspace_mode === 'worktree' && member.checkout_id !== primaryCheckoutId) {
      try {
        inspected = await deps.gitPort.inspectCheckout(member.checkout_id, memberBaseOid);
      } catch (err) {
        blockers.push({
          code: err instanceof CrossnodeError ? err.code : 'CHECKOUT_UNAVAILABLE',
          member_name: member.name,
          message: err instanceof Error ? err.message : String(err),
        });
        eligible = false;
      }
    }

    if (inspected) {
      if (!inspected.is_git) {
        blockers.push({
          code: 'NON_GIT_WORKTREE_UNAVAILABLE',
          member_name: member.name,
          message: `Member "${member.name}" checkout "${member.checkout_id}" is not a Git worktree.`,
        });
        eligible = false;
      }
      if (inspected.has_unmerged_conflicts) {
        blockers.push({
          code: 'VERSION_CONFLICT',
          member_name: member.name,
          message: `Member "${member.name}" worktree "${member.checkout_id}" has unresolved Git merge conflicts.`,
        });
        eligible = false;
      }
      if (!inspected.head_oid) {
        blockers.push({
          code: 'GIT_UNAVAILABLE',
          member_name: member.name,
          message: `Member "${member.name}" worktree "${member.checkout_id}" has an unborn HEAD.`,
        });
        eligible = false;
      }
    }

    let snapshot: SwarmWorktreeSnapshotResult | null = null;
    if (eligible && inspected) {
      snapshot = await deps.gitPort.snapshotWorktreeCommit(
        member.checkout_id,
        `swarm-plan-snapshot:${member.name}`,
      );
    }

    const changedPaths = inspected
      ? deduplicateSorted([
          ...inspected.changed_paths_from_base.map(normalizeRepoPath),
          ...inspected.dirty_files.map((f) => normalizeRepoPath(f.path)),
        ])
      : [];

    inspectedMembers.push({
      member,
      inspected,
      snapshot,
      changed_paths: changedPaths,
      eligible_for_merge: eligible && snapshot !== null,
    });
  }

  const freshness = evaluateVerificationFreshness({
    swarm,
    targets: inspectedMembers.map((entry) => ({
      member: entry.member,
      current_tree_oid: entry.inspected?.tree_oid ?? entry.snapshot?.tree_oid ?? null,
    })),
  });
  const staleByName = new Set(freshness.stale_members.map((s) => s.name));

  // Pairwise dry-run merge-tree matrix + sequential accumulation against base/primary.
  const pairwiseConflicts: SwarmLandPairwiseConflict[] = [];
  const sequentialConflictSet = new Set<string>();
  const mergeable = inspectedMembers.filter(
    (entry): entry is InspectedPlanMember & { snapshot: SwarmWorktreeSnapshotResult } =>
      entry.eligible_for_merge && entry.snapshot !== null,
  );

  if (mergeBaseOid && mergeable.length > 0) {
    let pair01Result: SwarmDryRunMergeTreeResult | null = null;

    for (let i = 0; i < mergeable.length; i++) {
      for (let j = i + 1; j < mergeable.length; j++) {
        const left = mergeable[i]!;
        const right = mergeable[j]!;
        const res = await deps.gitPort.dryRunMergeTree(
          mergeBaseOid,
          left.snapshot.commit_oid,
          right.snapshot.commit_oid,
        );
        if (i === 0 && j === 1) {
          pair01Result = res;
        }
        if (!res.clean) {
          pairwiseConflicts.push({
            member_a: left.member.name,
            member_b: right.member.name,
            conflict_files: deduplicateSorted(res.conflict_files.map(normalizeRepoPath)),
          });
        }
      }
    }

    const primaryHead = primary.head_oid;
    if (primaryHead && primaryHead !== mergeBaseOid) {
      let currentTarget: string = primaryHead;
      for (const entry of mergeable) {
        const res = await deps.gitPort.dryRunMergeTree(
          mergeBaseOid,
          currentTarget,
          entry.snapshot.commit_oid,
        );
        if (res.clean && res.merged_tree_oid) {
          currentTarget = res.merged_tree_oid;
        } else if (!res.clean) {
          for (const f of res.conflict_files) {
            const norm = normalizeRepoPath(f);
            if (norm) sequentialConflictSet.add(norm);
          }
        }
      }
    } else if (mergeable.length >= 2) {
      let currentTarget: string = mergeable[0]!.snapshot.commit_oid;
      const firstMerge =
        pair01Result ??
        (await deps.gitPort.dryRunMergeTree(
          mergeBaseOid,
          mergeable[0]!.snapshot.commit_oid,
          mergeable[1]!.snapshot.commit_oid,
        ));
      if (firstMerge.clean && firstMerge.merged_tree_oid) {
        currentTarget = firstMerge.merged_tree_oid;
      } else if (!firstMerge.clean) {
        for (const f of firstMerge.conflict_files) {
          const norm = normalizeRepoPath(f);
          if (norm) sequentialConflictSet.add(norm);
        }
      }

      for (let k = 2; k < mergeable.length; k++) {
        const res = await deps.gitPort.dryRunMergeTree(
          mergeBaseOid,
          currentTarget,
          mergeable[k]!.snapshot.commit_oid,
        );
        if (res.clean && res.merged_tree_oid) {
          currentTarget = res.merged_tree_oid;
        } else if (!res.clean) {
          for (const f of res.conflict_files) {
            const norm = normalizeRepoPath(f);
            if (norm) sequentialConflictSet.add(norm);
          }
        }
      }
    }
  }

  const sequentialConflictFiles = Array.from(sequentialConflictSet).sort();

  const allMemberChangedPaths = deduplicateSorted(
    inspectedMembers.flatMap((entry) => entry.changed_paths),
  );
  const primaryDirtyOverlaps = computeDirtyOverlaps(allMemberChangedPaths, primary.dirty_files);

  const memberSummaries: SwarmLandPlanMemberSummary[] = inspectedMembers.map((entry) => {
    const currentTreeOid = entry.inspected?.tree_oid ?? entry.snapshot?.tree_oid ?? null;
    const verifiedTreeOid = resolveEffectiveVerifiedTreeOid(entry.member, swarm, currentTreeOid);
    return {
      name: entry.member.name,
      member_state: entry.member.member_state,
      runtime_state: entry.member.runtime_state,
      workspace_mode: entry.member.workspace_mode,
      checkout_id: entry.member.checkout_id,
      branch: entry.inspected?.branch ?? null,
      head_oid: entry.inspected?.head_oid ?? null,
      tree_oid: currentTreeOid,
      snapshot_commit_oid: entry.snapshot?.commit_oid ?? null,
      had_uncommitted: entry.snapshot?.had_uncommitted ?? false,
      ahead_commits: entry.inspected?.ahead_commits ?? 0,
      dirty_file_count: entry.inspected?.dirty_files.length ?? 0,
      changed_paths_from_base: entry.changed_paths,
      verified_tree_oid: verifiedTreeOid,
      verification_fresh: !staleByName.has(entry.member.name),
      has_unmerged_conflicts: entry.inspected?.has_unmerged_conflicts ?? false,
    };
  });

  const readyToLand =
    blockers.length === 0 &&
    freshness.stale_members.length === 0 &&
    sequentialConflictFiles.length === 0;

  const predictedStage4Outcome: SwarmPredictedStage4Outcome = !readyToLand
    ? 'blocked'
    : primaryDirtyOverlaps.length > 0
      ? 'held_for_user'
      : 'auto_land';

  return {
    swarm_id: swarm.id,
    base_oid: mergeBaseOid,
    primary_head_oid: primary.head_oid,
    ready_to_land: readyToLand,
    blockers,
    stale_members: freshness.stale_members,
    members: memberSummaries,
    pairwise_conflicts: pairwiseConflicts,
    sequential_conflict_files: sequentialConflictFiles,
    primary_dirty_overlaps: primaryDirtyOverlaps,
    predicted_stage4_outcome: predictedStage4Outcome,
  };
}

// ---------------------------------------------------------------------------
// Stages 1–4: executeSwarmLanding
// ---------------------------------------------------------------------------

export interface ExecuteSwarmLandingInput {
  swarm_id: string;
  idempotency_key: string;
  member_names: string[];
  stage_only?: boolean;
  allow_stale_verification?: boolean;
  resume_staging_checkout_id?: string;
  commit_message?: string;
  lease_owner_id?: string;
}

export type SwarmLandExecuteStage = 'conflict' | 'verifying' | 'held_for_user' | 'landed';

export interface SwarmLandExecuteResult {
  landing: SwarmLandingRecord;
  replayed: boolean;
  stage: SwarmLandExecuteStage;
  staging_checkout_id: string | null;
  staging_tree_oid: string | null;
  conflict_files?: string[];
  primary_dirty_overlaps?: string[];
  landed_commit_oid?: string | null;
  landing_method?: 'merge' | 'integrate';
  original_worktrees_preserved: true;
  cleanup_warning?: string | null;
}

function buildReplayedExecuteResult(landing: SwarmLandingRecord): SwarmLandExecuteResult {
  if (landing.status === 'landed') {
    return {
      landing,
      replayed: true,
      stage: 'landed',
      staging_checkout_id: landing.staging_checkout_id,
      staging_tree_oid: landing.staging_tree_oid,
      landed_commit_oid: landing.landed_commit_oid,
      original_worktrees_preserved: true,
      cleanup_warning: null,
    };
  }
  if (landing.status === 'held_for_user') {
    return {
      landing,
      replayed: true,
      stage: 'held_for_user',
      staging_checkout_id: landing.staging_checkout_id,
      staging_tree_oid: landing.staging_tree_oid,
      primary_dirty_overlaps: landing.conflict_files ?? [],
      original_worktrees_preserved: true,
    };
  }
  if (landing.status === 'verifying') {
    return {
      landing,
      replayed: true,
      stage: 'verifying',
      staging_checkout_id: landing.staging_checkout_id,
      staging_tree_oid: landing.staging_tree_oid,
      original_worktrees_preserved: true,
    };
  }
  if (landing.status === 'conflict') {
    return {
      landing,
      replayed: true,
      stage: 'conflict',
      staging_checkout_id: landing.staging_checkout_id,
      staging_tree_oid: landing.staging_tree_oid,
      conflict_files: landing.conflict_files ?? [],
      original_worktrees_preserved: true,
    };
  }
  if (landing.status === 'aborted') {
    fail(
      'VERSION_CONFLICT',
      `Landing "${landing.id}" for idempotency_key "${landing.idempotency_key}" was aborted.`,
    );
  }
  if (landing.status === 'failed') {
    const errMsg =
      typeof landing.error?.message === 'string'
        ? landing.error.message
        : `Landing "${landing.id}" previously failed.`;
    const errCode =
      typeof landing.error?.code === 'string' ? landing.error.code : 'INTERNAL_ERROR';
    fail(errCode, errMsg);
  }
  fail(
    'STATE_UNKNOWN',
    `Landing "${landing.id}" is still in status "${landing.status}"; inspect staging checkout before retrying with a new idempotency_key.`,
  );
}

function findResumableLanding(
  store: SwarmLandingStorePort,
  swarmId: string,
  memberNames: readonly string[],
  explicitStagingCheckoutId?: string,
): SwarmLandingRecord | null {
  if (explicitStagingCheckoutId) {
    const candidates = store
      .listLandings(swarmId)
      .filter((l) => l.staging_checkout_id === explicitStagingCheckoutId);
    const matching = candidates.find(
      (l) => RESUMABLE_STAGING_STATUSES.has(l.status) && sameMemberSet(l.member_names, memberNames),
    );
    if (!matching) {
      fail(
        'VERSION_CONFLICT',
        `No resumable conflict/verifying landing found for staging checkout "${explicitStagingCheckoutId}" with matching members.`,
      );
    }
    return matching;
  }

  const active = store.findActiveStagingLanding(swarmId);
  if (
    active &&
    active.staging_checkout_id &&
    RESUMABLE_STAGING_STATUSES.has(active.status) &&
    sameMemberSet(active.member_names, memberNames)
  ) {
    return active;
  }
  return null;
}

/**
 * Stages 1–4 (`swarm_land_execute`):
 * - Stage 1 Gate: steady state, worktree isolation, Git check, verification freshness gate.
 * - Lease acquisition over all target member worktrees + primary (+ existing `wt_integrate`).
 * - Stage 2: create or resume `wt_integrate` staging worktree without mutating `wt_1..N`.
 * - Stage 3: live `staging_tree_oid` inspection, `stage_only` pause for verification, and whole-tree freshness check.
 * - Stage 4: Option 2.A primary dirty-draft protection -> `'held_for_user'` on overlap, or safe auto-land (`'merge'` / `'integrate'`) + best-effort `wt_integrate` cleanup.
 */
export async function executeSwarmLanding(
  deps: SwarmLandingPipelineDeps,
  input: ExecuteSwarmLandingInput,
): Promise<SwarmLandExecuteResult> {
  const primaryCheckoutId = deps.primaryCheckoutId ?? SWARM_LANDING_PRIMARY_CHECKOUT_ID;
  const idempotencyKey = input.idempotency_key?.trim();
  if (!idempotencyKey) {
    fail('INVALID_REQUEST', 'idempotency_key is required.');
  }
  const memberNames = deduplicatePreserveOrder(input.member_names);
  if (memberNames.length === 0) {
    fail('INVALID_REQUEST', 'member_names must contain at least one member.');
  }

  const stageOnly = input.stage_only === true;
  const allowStale = input.allow_stale_verification === true;
  const requestHash = computeLandingRequestHash({
    member_names: memberNames,
    stage_only: stageOnly,
    allow_stale_verification: allowStale,
  });

  // Check idempotency FIRST so replays succeed even if members were later killed or changed.
  const existingByKey = deps.store.getLandingByIdempotency(input.swarm_id, idempotencyKey);
  if (existingByKey) {
    // Delegate through createLanding so store validates request_hash -> IDEMPOTENCY_CONFLICT on mismatch.
    const checked = deps.store.createLanding(input.swarm_id, {
      idempotency_key: idempotencyKey,
      member_names: memberNames,
      request_hash: requestHash,
    });
    if (!sameMemberSet(checked.landing.member_names, memberNames)) {
      fail('IDEMPOTENCY_CONFLICT', 'Landing idempotency_key belongs to a different member set.');
    }
    return buildReplayedExecuteResult(checked.landing);
  }

  // ---------------- Stage 1 Gate ----------------
  const swarm = deps.store.getSwarm(input.swarm_id);
  const members = memberNames.map((name) => deps.store.getMember(swarm.id, name));

  for (const member of members) {
    if (isMemberUnknown(member)) {
      fail(
        'STATE_UNKNOWN',
        `Member "${member.name}" is in unknown state and must be reconciled before landing.`,
      );
    }
    if (isMemberBusy(member)) {
      fail(
        'BUSY',
        `Member "${member.name}" is currently ${member.member_state}; wait for steady state before landing.`,
      );
    }
    if (member.workspace_mode !== 'worktree' || member.checkout_id === primaryCheckoutId) {
      fail(
        'INVALID_REQUEST',
        `Member "${member.name}" does not own an isolated Git worktree (workspace_mode=${member.workspace_mode}, checkout_id=${member.checkout_id}).`,
      );
    }
  }

  const primary = await deps.gitPort.inspectCheckout(primaryCheckoutId, swarm.base_oid);
  if (!primary.is_git) {
    fail(
      'NON_GIT_WORKTREE_UNAVAILABLE',
      'Primary checkout is not a Git repository; multi-worktree landing is unavailable.',
    );
  }
  if (primary.has_unmerged_conflicts) {
    fail('VERSION_CONFLICT', 'Primary checkout has unresolved Git merge conflicts.');
  }
  const baseOid = primary.head_oid ?? swarm.base_oid;
  if (!baseOid) {
    fail('GIT_UNAVAILABLE', 'Primary checkout has an unborn HEAD (no commits yet).');
  }

  const memberBaseOid = swarm.base_oid ?? primary.head_oid;
  const memberInspections = new Map<string, SwarmCheckoutInspectResult>();
  for (const member of members) {
    const inspected = await deps.gitPort.inspectCheckout(member.checkout_id, memberBaseOid);
    if (!inspected.is_git) {
      fail(
        'NON_GIT_WORKTREE_UNAVAILABLE',
        `Member "${member.name}" checkout "${member.checkout_id}" is not a Git worktree.`,
      );
    }
    if (inspected.has_unmerged_conflicts) {
      fail(
        'VERSION_CONFLICT',
        `Member "${member.name}" worktree "${member.checkout_id}" has unresolved Git merge conflicts.`,
      );
    }
    if (!inspected.head_oid) {
      fail(
        'GIT_UNAVAILABLE',
        `Member "${member.name}" worktree "${member.checkout_id}" has an unborn HEAD.`,
      );
    }
    memberInspections.set(member.name, inspected);
  }

  // Detect whether we are resuming an existing conflict/verifying staging checkout.
  const resumedLanding = findResumableLanding(
    deps.store,
    swarm.id,
    memberNames,
    input.resume_staging_checkout_id,
  );
  const resumedHasAnchoredWholeTreeVerify =
    resumedLanding?.status === 'verifying' &&
    normalizeNonEmptyString(resumedLanding.verified_tree_oid) !== null;

  // Freshness gate BEFORE creating any worktree or landing row!
  if (!resumedHasAnchoredWholeTreeVerify) {
    const freshness = evaluateVerificationFreshness({
      swarm,
      targets: members.map((member) => ({
        member,
        current_tree_oid: memberInspections.get(member.name)?.tree_oid ?? null,
      })),
    });
    if (!freshness.all_fresh && !allowStale) {
      fail('VERIFICATION_STALE', formatStaleVerificationMessage(freshness.stale_members));
    }
  }

  // Inspect existing staging worktree if resuming, so we can include it in lease acquisition.
  let resumedStagingInspect: SwarmCheckoutInspectResult | null = null;
  if (resumedLanding?.staging_checkout_id) {
    resumedStagingInspect = await deps.gitPort.inspectCheckout(
      resumedLanding.staging_checkout_id,
      primary.head_oid,
    );
    if (!resumedStagingInspect.is_git) {
      fail(
        'CHECKOUT_UNAVAILABLE',
        `Staging worktree "${resumedLanding.staging_checkout_id}" is no longer a valid Git worktree.`,
      );
    }
  }

  // ---------------- Lease Acquisition ----------------
  const leaseTargets = buildLeaseTargets([
    primary,
    ...members.map((m) => memberInspections.get(m.name)!),
    ...(resumedStagingInspect ? [resumedStagingInspect] : []),
  ]);
  const leaseOwnerId = input.lease_owner_id ?? `swarm_landing:${swarm.id}:${idempotencyKey}`;
  const releaseLeases = await acquireLeasesOrThrow(deps.leasePort, leaseTargets, leaseOwnerId);

  let landing: SwarmLandingRecord | null = null;
  let stagingCheckoutId: string | null = resumedLanding?.staging_checkout_id ?? null;

  try {
    // ---------------- Stage 2: wt_integrate Staging ----------------
    const created = deps.store.createLanding(swarm.id, {
      idempotency_key: idempotencyKey,
      member_names: memberNames,
      request_hash: requestHash,
      status: 'staging',
      staging_checkout_id: resumedLanding?.staging_checkout_id ?? null,
      staging_tree_oid: resumedLanding?.staging_tree_oid ?? null,
      verified_tree_oid: resumedLanding?.verified_tree_oid ?? null,
    });
    if (created.replayed) {
      return buildReplayedExecuteResult(created.landing);
    }
    landing = created.landing;

    const commitMessage =
      input.commit_message?.trim() || `Swarm landing (${swarm.id}): ${memberNames.join(', ')}`;

    let lastHeadOid: string | null = null;
    let lastTreeOid: string | null = null;
    let finalizedChangedPaths: string[] | null = null;

    const mergeMembersIntoStaging = async (
      targetStagingId: string,
      membersToMerge: SwarmMemberRecord[],
    ): Promise<SwarmLandExecuteResult | null> => {
      for (let i = 0; i < membersToMerge.length; i++) {
        const member = membersToMerge[i]!;
        const snapshot = await deps.gitPort.snapshotWorktreeCommit(
          member.checkout_id,
          `swarm-snapshot:${member.name}`,
        );
        const merged = await deps.gitPort.mergeCommitIntoStaging(
          targetStagingId,
          snapshot.commit_oid,
          `Swarm stage merge: ${member.name}`,
        );
        if (!merged.ok) {
          const conflictFiles = deduplicateSorted(merged.conflict_files.map(normalizeRepoPath));
          const remaining = membersToMerge.slice(i + 1).map((m) => m.name);
          landing = deps.store.updateLanding(swarm.id, landing!.id, {
            status: 'conflict',
            staging_checkout_id: targetStagingId,
            conflict_files: conflictFiles,
            error: {
              code: 'MERGE_CONFLICT',
              member_name: member.name,
              remaining_member_names: remaining,
              message: merged.message,
            },
          });
          return {
            landing,
            replayed: false,
            stage: 'conflict',
            staging_checkout_id: targetStagingId,
            staging_tree_oid: landing.staging_tree_oid,
            conflict_files: conflictFiles,
            original_worktrees_preserved: true,
          };
        }
        lastHeadOid = merged.head_oid;
        lastTreeOid = merged.tree_oid;
      }
      return null;
    };

    if (resumedLanding && resumedLanding.staging_checkout_id) {
      stagingCheckoutId = resumedLanding.staging_checkout_id;

      // Re-inspect under lease before finalizing.
      const preFinalizeInspect = await deps.gitPort.inspectCheckout(
        stagingCheckoutId,
        primary.head_oid,
      );
      if (preFinalizeInspect.has_unmerged_conflicts) {
        const conflictFiles = deduplicateSorted(
          preFinalizeInspect.dirty_files
            .filter((f) => isConflictPorcelainStatus(f.status))
            .map((f) => normalizeRepoPath(f.path)),
        );
        landing = deps.store.updateLanding(swarm.id, landing.id, {
          status: 'conflict',
          staging_checkout_id: stagingCheckoutId,
          conflict_files: conflictFiles,
          error: {
            code: 'MERGE_CONFLICT',
            remaining_member_names: extractRemainingMemberNames(resumedLanding.error),
            message: `Staging worktree "${stagingCheckoutId}" still has unresolved merge conflicts.`,
          },
        });
        return {
          landing,
          replayed: false,
          stage: 'conflict',
          staging_checkout_id: stagingCheckoutId,
          staging_tree_oid: landing.staging_tree_oid,
          conflict_files: conflictFiles,
          original_worktrees_preserved: true,
        };
      }

      try {
        const finalized = await deps.gitPort.finalizeStagingCommits(
          stagingCheckoutId,
          commitMessage,
        );
        lastHeadOid = finalized.head_oid;
        lastTreeOid = finalized.tree_oid;
        finalizedChangedPaths = finalized.changed_paths_from_primary.map(normalizeRepoPath);
      } catch (err) {
        if (
          err instanceof CrossnodeError &&
          (err.code === 'MERGE_CONFLICT' || err.code === 'VERSION_CONFLICT')
        ) {
          const postErrInspect = await deps.gitPort
            .inspectCheckout(stagingCheckoutId, primary.head_oid)
            .catch(() => null);
          const conflictFiles = deduplicateSorted(
            (postErrInspect?.dirty_files ?? [])
              .filter((f) => isConflictPorcelainStatus(f.status))
              .map((f) => normalizeRepoPath(f.path)),
          );
          landing = deps.store.updateLanding(swarm.id, landing.id, {
            status: 'conflict',
            staging_checkout_id: stagingCheckoutId,
            conflict_files: conflictFiles.length > 0 ? conflictFiles : resumedLanding.conflict_files,
            error: {
              code: 'MERGE_CONFLICT',
              remaining_member_names: extractRemainingMemberNames(resumedLanding.error),
              message: err.message,
            },
          });
          return {
            landing,
            replayed: false,
            stage: 'conflict',
            staging_checkout_id: stagingCheckoutId,
            staging_tree_oid: landing.staging_tree_oid,
            conflict_files: landing.conflict_files ?? [],
            original_worktrees_preserved: true,
          };
        }
        throw err;
      }

      // If an earlier conflict halted mid-way through a 3+ member batch, merge remaining members now.
      const remainingNames = extractRemainingMemberNames(resumedLanding.error);
      if (remainingNames.length > 0) {
        const membersByName = new Map(members.map((m) => [m.name, m]));
        const remainingMembers = remainingNames
          .map((name) => membersByName.get(name))
          .filter((m): m is SwarmMemberRecord => Boolean(m));
        const conflictOutcome = await mergeMembersIntoStaging(stagingCheckoutId, remainingMembers);
        if (conflictOutcome) {
          return conflictOutcome;
        }
        finalizedChangedPaths = null;
      }
    } else {
      const shortRand = randomBytes(4).toString('hex');
      const shortSwarmId = swarm.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'swarm';
      const seq = Math.max(1, deps.store.listLandings(swarm.id).length);
      const newStagingId = `wt_integrate_${shortRand}`;
      const stagingBranch = `swarm/${shortSwarmId}/integrate-${seq}`;

      const createdStaging = await deps.gitPort.createStagingWorktree({
        checkout_id: newStagingId,
        base_oid: baseOid,
        branch: stagingBranch,
      });
      stagingCheckoutId = createdStaging.checkout_id;
      landing = deps.store.updateLanding(swarm.id, landing.id, {
        staging_checkout_id: stagingCheckoutId,
      });

      const conflictOutcome = await mergeMembersIntoStaging(stagingCheckoutId, members);
      if (conflictOutcome) {
        return conflictOutcome;
      }
    }

    // ---------------- Stage 3: Whole-Tree Verification Gate ----------------
    const stagingInspect = await deps.gitPort.inspectCheckout(stagingCheckoutId, primary.head_oid);
    const stagingTreeOid = stagingInspect.tree_oid ?? lastTreeOid;
    const stagingHeadOid = stagingInspect.head_oid ?? lastHeadOid;

    landing = deps.store.updateLanding(swarm.id, landing.id, {
      staging_checkout_id: stagingCheckoutId,
      staging_tree_oid: stagingTreeOid,
      conflict_files: null,
      error: null,
    });

    if (stageOnly) {
      landing = deps.store.updateLanding(swarm.id, landing.id, {
        status: 'verifying',
        staging_checkout_id: stagingCheckoutId,
        staging_tree_oid: stagingTreeOid,
        conflict_files: null,
        error: null,
      });
      return {
        landing,
        replayed: false,
        stage: 'verifying',
        staging_checkout_id: stagingCheckoutId,
        staging_tree_oid: stagingTreeOid,
        original_worktrees_preserved: true,
      };
    }

    // If resuming a verifying landing whose verified_tree_oid was anchored, enforce Stage 3 freshness.
    const anchoredVerifiedTree = normalizeNonEmptyString(
      resumedLanding?.verified_tree_oid ?? landing.verified_tree_oid,
    );
    if (
      resumedLanding?.status === 'verifying' &&
      anchoredVerifiedTree !== null &&
      anchoredVerifiedTree !== stagingTreeOid &&
      !allowStale
    ) {
      landing = deps.store.updateLanding(swarm.id, landing.id, {
        status: 'verifying',
        staging_checkout_id: stagingCheckoutId,
        staging_tree_oid: stagingTreeOid,
        verified_tree_oid: anchoredVerifiedTree,
        error: {
          code: 'VERIFICATION_STALE',
          message: `Staging checkout "${stagingCheckoutId}" tree changed after whole-tree verification.`,
        },
      });
      fail(
        'VERIFICATION_STALE',
        `Staging checkout "${stagingCheckoutId}" tree changed after verification (verified=${anchoredVerifiedTree}, current=${stagingTreeOid ?? 'null'}). Re-verify wt_integrate or pass allow_stale_verification=true.`,
      );
    }

    if (!stagingHeadOid) {
      fail('GIT_UNAVAILABLE', `Staging checkout "${stagingCheckoutId}" has no HEAD commit OID.`);
    }

    // ---------------- Stage 4: Auto-Land with Primary Dirty-Draft Protection (Option 2.A) ----------------
    const livePrimary = await deps.gitPort.inspectCheckout(primaryCheckoutId, swarm.base_oid);
    if (livePrimary.has_unmerged_conflicts) {
      fail('VERSION_CONFLICT', 'Primary checkout has unresolved Git merge conflicts.');
    }

    const changedPaths = deduplicateSorted([
      ...(finalizedChangedPaths ?? []),
      ...stagingInspect.changed_paths_from_base.map(normalizeRepoPath),
    ]);

    const primaryDirtyOverlaps = computeDirtyOverlaps(changedPaths, livePrimary.dirty_files);
    if (primaryDirtyOverlaps.length > 0) {
      landing = deps.store.updateLanding(swarm.id, landing.id, {
        status: 'held_for_user',
        staging_checkout_id: stagingCheckoutId,
        staging_tree_oid: stagingTreeOid,
        conflict_files: primaryDirtyOverlaps,
        error: {
          code: 'PRIMARY_DIRTY_OVERLAP',
          message: `Primary checkout has uncommitted changes overlapping landing paths: ${primaryDirtyOverlaps.join(', ')}.`,
        },
      });
      return {
        landing,
        replayed: false,
        stage: 'held_for_user',
        staging_checkout_id: stagingCheckoutId,
        staging_tree_oid: stagingTreeOid,
        primary_dirty_overlaps: primaryDirtyOverlaps,
        original_worktrees_preserved: true,
      };
    }

    const landingMode: 'merge' | 'integrate' = primaryHasTrackedDirtyChanges(
      livePrimary.dirty_files,
    )
      ? 'integrate'
      : 'merge';

    if (livePrimary.dirty_files.length > 0 && deps.gitPort.createPrimaryDirtySnapshot) {
      await deps.gitPort.createPrimaryDirtySnapshot(primaryCheckoutId).catch(() => null);
    }

    const landed = await deps.gitPort.landStagingToPrimary({
      staging_checkout_id: stagingCheckoutId,
      primary_checkout_id: primaryCheckoutId,
      staging_head_oid: stagingHeadOid,
      changed_paths: changedPaths,
      mode: landingMode,
      overwrite_conflicts: false,
      commit_message: commitMessage,
      idempotency_key: idempotencyKey,
    });

    landing = deps.store.updateLanding(swarm.id, landing.id, {
      status: 'landed',
      staging_checkout_id: stagingCheckoutId,
      staging_tree_oid: stagingTreeOid,
      landed_commit_oid: landed.landed_commit_oid,
      conflict_files: null,
      error: null,
    });

    settleSupersededStagingLandings(deps.store, swarm.id, landing.id, stagingCheckoutId, {
      status: 'landed',
      landed_commit_oid: landed.landed_commit_oid,
      staging_tree_oid: stagingTreeOid,
    });

    let cleanupWarning: string | null = null;
    try {
      await deps.gitPort.removeStagingWorktree(stagingCheckoutId, {
        force: true,
        delete_branch: true,
      });
    } catch (err) {
      cleanupWarning = err instanceof Error ? err.message : String(err);
    }

    return {
      landing,
      replayed: false,
      stage: 'landed',
      staging_checkout_id: stagingCheckoutId,
      staging_tree_oid: stagingTreeOid,
      landed_commit_oid: landed.landed_commit_oid,
      landing_method: landed.method,
      original_worktrees_preserved: true,
      cleanup_warning: cleanupWarning,
    };
  } catch (err) {
    if (landing && landing.status === 'staging') {
      try {
        deps.store.updateLanding(swarm.id, landing.id, {
          status: 'failed',
          staging_checkout_id: stagingCheckoutId,
          error: {
            code: err instanceof CrossnodeError ? err.code : 'INTERNAL_ERROR',
            message: err instanceof Error ? err.message : String(err),
          },
        });
      } catch {
        /* Preserve original error even if status update fails. */
      }
    }
    throw err;
  } finally {
    await releaseLeases();
  }
}

// ---------------------------------------------------------------------------
// Owner Confirmation of Held Landing (`swarm.landing_confirm`)
// ---------------------------------------------------------------------------

export interface ConfirmHeldLandingInput {
  swarm_id: string;
  landing_id: string;
  idempotency_key: string;
  overwrite_primary_conflicts?: boolean;
  commit_message?: string;
  lease_owner_id?: string;
}

export interface SwarmConfirmHeldLandingResult {
  landing: SwarmLandingRecord;
  landed_commit_oid: string | null;
  landing_method: 'merge' | 'integrate';
  staging_checkout_id: string;
  staging_tree_oid: string | null;
  primary_dirty_snapshot_oid: string | null;
  cleanup_warning: string | null;
}

/**
 * Confirms and completes a `'held_for_user'` landing (`swarm.landing_confirm`).
 * Re-validates primary dirty overlaps under lease, allowing overwrite only when
 * `overwrite_primary_conflicts === true`, or clean `'merge'` if the owner cleaned primary.
 */
export async function confirmHeldLanding(
  deps: SwarmLandingPipelineDeps,
  input: ConfirmHeldLandingInput,
): Promise<SwarmConfirmHeldLandingResult> {
  const primaryCheckoutId = deps.primaryCheckoutId ?? SWARM_LANDING_PRIMARY_CHECKOUT_ID;
  const idempotencyKey = input.idempotency_key?.trim();
  if (!idempotencyKey) {
    fail('INVALID_REQUEST', 'idempotency_key is required.');
  }

  const landing = deps.store.getLanding(input.swarm_id, input.landing_id);
  if (!landing) {
    fail('NOT_FOUND', `Landing "${input.landing_id}" was not found in swarm "${input.swarm_id}".`);
  }
  if (landing.status !== 'held_for_user') {
    fail(
      'VERSION_CONFLICT',
      `Landing "${landing.id}" is in status "${landing.status}"; only "held_for_user" landings can be confirmed.`,
    );
  }
  const stagingCheckoutId = landing.staging_checkout_id;
  if (!stagingCheckoutId) {
    fail('STATE_UNKNOWN', `Landing "${landing.id}" has no staging_checkout_id.`);
  }

  const swarm = deps.store.getSwarm(input.swarm_id);
  const prePrimary = await deps.gitPort.inspectCheckout(primaryCheckoutId, swarm.base_oid);
  if (!prePrimary.is_git) {
    fail('NON_GIT_WORKTREE_UNAVAILABLE', 'Primary checkout is not a Git repository.');
  }
  const preStaging = await deps.gitPort.inspectCheckout(stagingCheckoutId, prePrimary.head_oid);
  if (!preStaging.is_git || !preStaging.head_oid) {
    fail(
      'CHECKOUT_UNAVAILABLE',
      `Staging checkout "${stagingCheckoutId}" is unavailable for confirmation.`,
    );
  }
  if (preStaging.has_unmerged_conflicts) {
    fail(
      'VERSION_CONFLICT',
      `Staging checkout "${stagingCheckoutId}" has unresolved merge conflicts.`,
    );
  }

  const leaseTargets = buildLeaseTargets([prePrimary, preStaging]);
  const leaseOwnerId =
    input.lease_owner_id ?? `swarm_landing_confirm:${swarm.id}:${landing.id}:${idempotencyKey}`;
  const releaseLeases = await acquireLeasesOrThrow(deps.leasePort, leaseTargets, leaseOwnerId);

  try {
    const livePrimary = await deps.gitPort.inspectCheckout(primaryCheckoutId, swarm.base_oid);
    if (livePrimary.has_unmerged_conflicts) {
      fail('VERSION_CONFLICT', 'Primary checkout has unresolved Git merge conflicts.');
    }

    const liveStaging = await deps.gitPort.inspectCheckout(stagingCheckoutId, livePrimary.head_oid);
    if (!liveStaging.is_git || !liveStaging.head_oid) {
      fail(
        'CHECKOUT_UNAVAILABLE',
        `Staging checkout "${stagingCheckoutId}" is no longer available.`,
      );
    }

    const changedPaths = deduplicateSorted(
      liveStaging.changed_paths_from_base.map(normalizeRepoPath),
    );
    const overlaps = computeDirtyOverlaps(changedPaths, livePrimary.dirty_files);
    const overwrite = input.overwrite_primary_conflicts === true;

    if (overlaps.length > 0 && !overwrite) {
      fail(
        'VERSION_CONFLICT',
        `Primary checkout still has uncommitted changes overlapping landing paths: ${overlaps.join(', ')}. Clean/commit them or confirm with overwrite_primary_conflicts=true.`,
      );
    }

    const primaryTrackedDirty = primaryHasTrackedDirtyChanges(livePrimary.dirty_files);
    const mode: 'merge' | 'integrate' =
      overlaps.length > 0 ? 'integrate' : primaryTrackedDirty ? 'integrate' : 'merge';

    const primaryDirtySnapshotOid =
      livePrimary.dirty_files.length > 0 && deps.gitPort.createPrimaryDirtySnapshot
        ? await deps.gitPort.createPrimaryDirtySnapshot(primaryCheckoutId).catch(() => null)
        : null;

    const commitMessage =
      input.commit_message?.trim() ||
      `Swarm landing (${swarm.id}): ${landing.member_names.join(', ')}`;

    const landed = await deps.gitPort.landStagingToPrimary({
      staging_checkout_id: stagingCheckoutId,
      primary_checkout_id: primaryCheckoutId,
      staging_head_oid: liveStaging.head_oid,
      changed_paths: changedPaths,
      mode,
      overwrite_conflicts: overwrite && overlaps.length > 0,
      commit_message: commitMessage,
      idempotency_key: idempotencyKey,
    });

    const stagingTreeOid = liveStaging.tree_oid ?? landing.staging_tree_oid;
    const updated = deps.store.updateLanding(swarm.id, landing.id, {
      status: 'landed',
      staging_checkout_id: stagingCheckoutId,
      staging_tree_oid: stagingTreeOid,
      landed_commit_oid: landed.landed_commit_oid,
      conflict_files: null,
      error: null,
    });

    settleSupersededStagingLandings(deps.store, swarm.id, updated.id, stagingCheckoutId, {
      status: 'landed',
      landed_commit_oid: landed.landed_commit_oid,
      staging_tree_oid: stagingTreeOid,
    });

    let cleanupWarning: string | null = null;
    try {
      await deps.gitPort.removeStagingWorktree(stagingCheckoutId, {
        force: true,
        delete_branch: true,
      });
    } catch (err) {
      cleanupWarning = err instanceof Error ? err.message : String(err);
    }

    return {
      landing: updated,
      landed_commit_oid: landed.landed_commit_oid,
      landing_method: landed.method,
      staging_checkout_id: stagingCheckoutId,
      staging_tree_oid: stagingTreeOid,
      primary_dirty_snapshot_oid: primaryDirtySnapshotOid,
      cleanup_warning: cleanupWarning,
    };
  } finally {
    await releaseLeases();
  }
}

// ---------------------------------------------------------------------------
// Owner Abort of Landing (`swarm.landing_abort`)
// ---------------------------------------------------------------------------

export interface AbortSwarmLandingInput {
  swarm_id: string;
  landing_id: string;
  reason?: string;
  lease_owner_id?: string;
}

export interface SwarmAbortLandingResult {
  landing: SwarmLandingRecord;
  staging_removed: boolean;
  cleanup_warning: string | null;
}

/**
 * Aborts a non-landed landing (`swarm.landing_abort`), removing its `wt_integrate`
 * staging worktree + branch if present and updating status to `'aborted'`.
 */
export async function abortSwarmLanding(
  deps: SwarmLandingPipelineDeps,
  input: AbortSwarmLandingInput,
): Promise<SwarmAbortLandingResult> {
  const landing = deps.store.getLanding(input.swarm_id, input.landing_id);
  if (!landing) {
    fail('NOT_FOUND', `Landing "${input.landing_id}" was not found in swarm "${input.swarm_id}".`);
  }
  if (landing.status === 'landed') {
    fail('VERSION_CONFLICT', `Landing "${landing.id}" has already landed and cannot be aborted.`);
  }
  if (landing.status === 'aborted') {
    return {
      landing,
      staging_removed: false,
      cleanup_warning: null,
    };
  }

  let releaseLeases: () => Promise<void> = async () => undefined;
  const stagingCheckoutId = landing.staging_checkout_id;

  if (stagingCheckoutId && deps.leasePort) {
    const inspected = await deps.gitPort.inspectCheckout(stagingCheckoutId, null).catch(() => null);
    if (inspected) {
      const leaseTargets = buildLeaseTargets([inspected]);
      const leaseOwnerId =
        input.lease_owner_id ?? `swarm_landing_abort:${input.swarm_id}:${landing.id}`;
      releaseLeases = await acquireLeasesOrThrow(deps.leasePort, leaseTargets, leaseOwnerId);
    }
  }

  let stagingRemoved = false;
  let cleanupWarning: string | null = null;

  try {
    if (stagingCheckoutId) {
      try {
        await deps.gitPort.removeStagingWorktree(stagingCheckoutId, {
          force: true,
          delete_branch: true,
        });
        stagingRemoved = true;
      } catch (err) {
        cleanupWarning = err instanceof Error ? err.message : String(err);
      }
    }

    const updated = deps.store.updateLanding(input.swarm_id, landing.id, {
      status: 'aborted',
      error: input.reason
        ? { code: 'ABORTED', message: input.reason }
        : landing.error,
    });

    if (stagingCheckoutId) {
      settleSupersededStagingLandings(deps.store, input.swarm_id, updated.id, stagingCheckoutId, {
        status: 'aborted',
      });
    }

    return {
      landing: updated,
      staging_removed: stagingRemoved,
      cleanup_warning: cleanupWarning,
    };
  } finally {
    await releaseLeases();
  }
}

// ---------------------------------------------------------------------------
// Real Git Subprocess Port Builder (`createGitLandingPort`)
// ---------------------------------------------------------------------------

export interface GitLandingResolvedCheckout {
  checkout_id: string;
  code_root: string;
  physical_key: string | null;
  generation: number;
  branch?: string | null;
}

export interface GitLandingPortDeps {
  primaryRoot: string;
  primaryIdentity?: string;
  primaryCheckoutId?: string;
  resolveCheckout: (
    checkoutId: string,
  ) => Promise<GitLandingResolvedCheckout> | GitLandingResolvedCheckout;
  createWorktree: (input: {
    checkout_id: string;
    base_oid: string;
    branch: string;
  }) => Promise<SwarmStagingWorktreeInfo> | SwarmStagingWorktreeInfo;
  removeWorktree: (
    checkoutId: string,
    options?: { force?: boolean; delete_branch?: boolean },
  ) => Promise<void> | void;
  integrateWorktree?: (input: {
    staging_checkout_id: string;
    primary_checkout_id: string;
    staging_head_oid: string;
    changed_paths: string[];
    overwrite_conflicts?: boolean;
    commit_message: string;
    idempotency_key: string;
  }) => Promise<{ landed_commit_oid?: string | null }>;
  computeTreeOid?: (input: {
    checkout_id: string;
    code_root: string;
    head_oid: string | null;
    dirty_files: SwarmCheckoutDirtyFile[];
  }) => Promise<string | null>;
  timeoutMs?: number;
}

interface ExecGitOptions {
  cwd: string;
  args: string[];
  safeConfig?: readonly string[];
  includeSystemConfig?: boolean;
  extraEnv?: Record<string, string>;
  timeoutMs?: number;
}

interface ExecGitResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

function nullConfigPath(): string {
  return process.platform === 'win32' ? 'NUL' : '/dev/null';
}

function summarizeStderr(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';
  const joined = lines.slice(0, 3).join(' | ');
  return joined.length > 320 ? `${joined.slice(0, 317)}...` : joined;
}

async function execGit(options: ExecGitOptions): Promise<ExecGitResult> {
  const timeoutMs = options.timeoutMs ?? SWARM_LANDING_DEFAULT_GIT_TIMEOUT_MS;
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
    ...(options.extraEnv ?? {}),
  };

  const fullArgs = [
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
    'core.quotepath=false',
    ...options.args,
  ];

  return await new Promise<ExecGitResult>((resolve, reject) => {
    execFile(
      'git',
      fullArgs,
      {
        cwd: options.cwd,
        env,
        shell: false,
        windowsHide: true,
        encoding: 'buffer',
        maxBuffer: SWARM_LANDING_MAX_GIT_BUFFER_BYTES,
        timeout: timeoutMs,
      },
      (err, stdout: Buffer | string, stderr: Buffer | string) => {
        const outBuf = Buffer.isBuffer(stdout)
          ? stdout
          : Buffer.from(stdout, 'utf8');
        const errText = Buffer.isBuffer(stderr)
          ? stderr.toString('utf8')
          : stderr;

        if (!err) {
          resolve({ code: 0, stdout: outBuf, stderr: errText });
          return;
        }

        if (err.code === 'ENOENT') {
          reject(new CrossnodeError('GIT_UNAVAILABLE', 'Git executable is unavailable.'));
          return;
        }
        if (err.killed) {
          reject(
            new CrossnodeError(
              'GIT_UNAVAILABLE',
              `Git operation timed out after ${Math.round(timeoutMs / 1000)}s.`,
            ),
          );
          return;
        }
        if (typeof err.code === 'number') {
          resolve({ code: err.code, stdout: outBuf, stderr: errText });
          return;
        }
        reject(
          new CrossnodeError(
            'GIT_UNAVAILABLE',
            `Git execution error: ${err.message || 'unknown failure'}`,
          ),
        );
      },
    );
  });
}

async function resolveGitCommitIdentityEnv(
  cwd: string,
  safeConfig: readonly string[],
  timeoutMs: number,
): Promise<Record<string, string>> {
  const [nameRes, emailRes] = await Promise.all([
    execGit({
      cwd,
      args: ['config', '--get', 'user.name'],
      safeConfig,
      includeSystemConfig: true,
      timeoutMs: Math.min(timeoutMs, 10_000),
    }),
    execGit({
      cwd,
      args: ['config', '--get', 'user.email'],
      safeConfig,
      includeSystemConfig: true,
      timeoutMs: Math.min(timeoutMs, 10_000),
    }),
  ]);

  const name =
    (nameRes.code === 0 ? nameRes.stdout.toString('utf8').trim() : '') ||
    SWARM_FALLBACK_GIT_AUTHOR_NAME;
  const email =
    (emailRes.code === 0 ? emailRes.stdout.toString('utf8').trim() : '') ||
    SWARM_FALLBACK_GIT_AUTHOR_EMAIL;

  return {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  };
}

function parsePorcelainV1Z(stdout: Buffer): SwarmCheckoutDirtyFile[] {
  const entries: SwarmCheckoutDirtyFile[] = [];
  const raw = stdout.toString('utf8');
  if (!raw) return entries;
  const tokens = raw.split('\0');

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const xy = token.slice(0, 2);
    const filePath = normalizeRepoPath(token.slice(3));
    const isRenameOrCopy =
      xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C';
    let originalPath: string | null = null;
    if (isRenameOrCopy && i + 1 < tokens.length) {
      originalPath = normalizeRepoPath(tokens[i + 1] ?? '') || null;
      i++;
    }
    const untracked = xy === '??';
    entries.push({
      path: filePath,
      status: xy,
      ...(untracked ? { untracked: true } : {}),
      ...(originalPath ? { original_path: originalPath } : {}),
    });
  }
  return entries;
}

function parseNulPaths(stdout: Buffer): string[] {
  const raw = stdout.toString('utf8');
  if (!raw) return [];
  return deduplicateSorted(
    raw
      .split('\0')
      .map((s) => normalizeRepoPath(s))
      .filter(Boolean),
  );
}

function assertSafeRelativeIntegrationPath(relPath: string): string {
  const normalized = normalizeRepoPath(relPath);
  if (
    !normalized ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    /[\0\r\n]/.test(normalized)
  ) {
    fail('SCOPE_DENIED', `Refusing unsafe integration path: ${relPath}`);
  }
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part === '.git') {
      fail('SCOPE_DENIED', `Refusing unsafe integration path segment in: ${relPath}`);
    }
  }
  return parts.join('/');
}

function isPathInsideRoot(root: string, target: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Builds a real Git subprocess implementation of `SwarmLandingGitPort`.
 * All Stage 1–3 reads and snapshots execute with zero side effects on primary
 * or worker working trees, indexes, or branch refs.
 */
export function createGitLandingPort(deps: GitLandingPortDeps): SwarmLandingGitPort {
  const timeoutMs = deps.timeoutMs ?? SWARM_LANDING_DEFAULT_GIT_TIMEOUT_MS;

  const revParseOptional = async (
    cwd: string,
    rev: string,
    safeConfig: readonly string[],
  ): Promise<string | null> => {
    const res = await execGit({
      cwd,
      args: ['rev-parse', '--verify', '--quiet', rev],
      safeConfig,
      timeoutMs,
    });
    if (res.code !== 0) return null;
    const oid = res.stdout.toString('utf8').trim();
    return oid || null;
  };

  const resolveWorktreeRoot = async (
    codeRoot: string,
    safeConfig: readonly string[],
  ): Promise<string | null> => {
    const res = await execGit({
      cwd: codeRoot,
      args: ['rev-parse', '--show-toplevel'],
      safeConfig,
      timeoutMs,
    });
    if (res.code !== 0) return null;
    const top = res.stdout.toString('utf8').trim();
    return top ? path.resolve(top) : null;
  };

  /**
   * Computes a working-tree Git tree OID (including staged, unstaged, deleted, and
   * untracked non-ignored files) using a disposable `GIT_INDEX_FILE` inside `os.tmpdir()`.
   * Never touches the worktree's real `.git/index`, working files, or `HEAD`.
   */
  const writeTempWorkingTreeOid = async (
    worktreeRoot: string,
    headOid: string | null,
    safeConfig: readonly string[],
  ): Promise<string> => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-idx-'));
    const tempIndexFile = path.join(tmpDir, 'index');
    try {
      const indexEnv = { GIT_INDEX_FILE: tempIndexFile };
      if (headOid) {
        const readRes = await execGit({
          cwd: worktreeRoot,
          args: ['read-tree', headOid],
          safeConfig,
          extraEnv: indexEnv,
          timeoutMs,
        });
        if (readRes.code !== 0) {
          fail(
            'GIT_UNAVAILABLE',
            `git read-tree failed while snapshotting worktree: ${summarizeStderr(readRes.stderr)}`,
          );
        }
      }

      // Override core.safecrlf=false only during ephemeral temp-index add so mixed CRLF
      // drafts on Windows never abort snapshots while still honoring core.autocrlf/.gitattributes.
      const addRes = await execGit({
        cwd: worktreeRoot,
        args: ['-c', 'core.safecrlf=false', 'add', '-A', '--', '.'],
        safeConfig,
        extraEnv: indexEnv,
        timeoutMs,
      });
      if (addRes.code !== 0) {
        fail(
          'GIT_UNAVAILABLE',
          `git add -A failed while snapshotting temp index: ${summarizeStderr(addRes.stderr)}`,
        );
      }

      const writeRes = await execGit({
        cwd: worktreeRoot,
        args: ['write-tree'],
        safeConfig,
        extraEnv: indexEnv,
        timeoutMs,
      });
      if (writeRes.code !== 0) {
        fail(
          'GIT_UNAVAILABLE',
          `git write-tree failed while snapshotting worktree: ${summarizeStderr(writeRes.stderr)}`,
        );
      }
      const treeOid = writeRes.stdout.toString('utf8').trim();
      if (!GIT_OID_RE.test(treeOid)) {
        fail('GIT_UNAVAILABLE', `git write-tree returned invalid OID: ${treeOid}`);
      }
      return treeOid;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const diffChangedPathsBetween = async (
    cwd: string,
    baseRef: string,
    targetRef: string,
    safeConfig: readonly string[],
  ): Promise<string[]> => {
    const res = await execGit({
      cwd,
      args: ['diff', '--name-only', '-z', '--no-renames', baseRef, targetRef],
      safeConfig,
      timeoutMs,
    });
    if (res.code !== 0) return [];
    return parseNulPaths(res.stdout);
  };

  const computeChangedPathsFromPrimaryHead = async (
    stagingRoot: string,
    stagingHeadOid: string,
    safeConfig: readonly string[],
  ): Promise<string[]> => {
    const primarySafeConfig = await safeGitConfigArgs(deps.primaryRoot, deps.primaryIdentity);
    const primaryHead = await revParseOptional(deps.primaryRoot, 'HEAD', primarySafeConfig);
    if (!primaryHead) {
      const lsRes = await execGit({
        cwd: stagingRoot,
        args: ['ls-tree', '-r', '--name-only', '-z', stagingHeadOid],
        safeConfig,
        timeoutMs,
      });
      return lsRes.code === 0 ? parseNulPaths(lsRes.stdout) : [];
    }

    const mbRes = await execGit({
      cwd: stagingRoot,
      args: ['merge-base', primaryHead, stagingHeadOid],
      safeConfig,
      timeoutMs,
    });
    const diffBase =
      mbRes.code === 0 && mbRes.stdout.toString('utf8').trim()
        ? mbRes.stdout.toString('utf8').trim()
        : primaryHead;
    return await diffChangedPathsBetween(stagingRoot, diffBase, stagingHeadOid, safeConfig);
  };

  return {
    async inspectCheckout(
      checkoutId: string,
      baseOid: string | null,
    ): Promise<SwarmCheckoutInspectResult> {
      const resolved = await deps.resolveCheckout(checkoutId);
      const safeConfig = await safeGitConfigArgs(
        resolved.code_root,
        resolved.physical_key ?? undefined,
      );
      const worktreeRoot = await resolveWorktreeRoot(resolved.code_root, safeConfig);
      if (!worktreeRoot) {
        return {
          checkout_id: resolved.checkout_id,
          physical_key: resolved.physical_key,
          generation: resolved.generation,
          code_root: resolved.code_root,
          is_git: false,
          branch: null,
          head_oid: null,
          tree_oid: null,
          dirty_files: [],
          changed_paths_from_base: [],
          ahead_commits: 0,
          has_unmerged_conflicts: false,
        };
      }

      const [headOid, headTreeOid, branchRes, statusRes] = await Promise.all([
        revParseOptional(worktreeRoot, 'HEAD', safeConfig),
        revParseOptional(worktreeRoot, 'HEAD^{tree}', safeConfig),
        execGit({
          cwd: worktreeRoot,
          args: ['symbolic-ref', '--short', '-q', 'HEAD'],
          safeConfig,
          timeoutMs,
        }),
        execGit({
          cwd: worktreeRoot,
          args: ['status', '--porcelain=v1', '-z', '-uall', '--ignore-submodules=all'],
          safeConfig,
          timeoutMs,
        }),
      ]);

      if (statusRes.code !== 0) {
        fail(
          'GIT_UNAVAILABLE',
          `git status failed for checkout "${checkoutId}": ${summarizeStderr(statusRes.stderr)}`,
        );
      }

      const branch =
        branchRes.code === 0 ? branchRes.stdout.toString('utf8').trim() || null : null;
      const dirtyFiles = parsePorcelainV1Z(statusRes.stdout);
      const hasUnmergedConflicts = dirtyFiles.some((entry) =>
        isConflictPorcelainStatus(entry.status),
      );

      let treeOid: string | null = null;
      if (deps.computeTreeOid) {
        treeOid = await deps.computeTreeOid({
          checkout_id: resolved.checkout_id,
          code_root: worktreeRoot,
          head_oid: headOid,
          dirty_files: dirtyFiles,
        });
      } else if (hasUnmergedConflicts) {
        treeOid = null;
      } else if (dirtyFiles.length === 0) {
        treeOid = headTreeOid;
      } else {
        treeOid = await writeTempWorkingTreeOid(worktreeRoot, headOid, safeConfig);
      }

      let aheadCommits = 0;
      let changedPathsFromBase: string[] = [];

      if (headOid && baseOid) {
        const validBase = await revParseOptional(worktreeRoot, `${baseOid}^{commit}`, safeConfig);
        if (validBase) {
          const countRes = await execGit({
            cwd: worktreeRoot,
            args: ['rev-list', '--count', `${validBase}..${headOid}`],
            safeConfig,
            timeoutMs,
          });
          if (countRes.code === 0) {
            const parsed = Number.parseInt(countRes.stdout.toString('utf8').trim(), 10);
            if (Number.isFinite(parsed) && parsed >= 0) aheadCommits = parsed;
          }

          const mbRes = await execGit({
            cwd: worktreeRoot,
            args: ['merge-base', validBase, headOid],
            safeConfig,
            timeoutMs,
          });
          const diffBase =
            mbRes.code === 0 && mbRes.stdout.toString('utf8').trim()
              ? mbRes.stdout.toString('utf8').trim()
              : validBase;

          if (treeOid && !deps.computeTreeOid) {
            // Exact net diff from fork point to live working tree (committed + dirty + untracked).
            changedPathsFromBase = await diffChangedPathsBetween(
              worktreeRoot,
              diffBase,
              treeOid,
              safeConfig,
            );
          } else {
            const committedDiff = await diffChangedPathsBetween(
              worktreeRoot,
              diffBase,
              headOid,
              safeConfig,
            );
            changedPathsFromBase = deduplicateSorted([
              ...committedDiff,
              ...dirtyFiles.map((f) => f.path),
            ]);
          }
        } else {
          changedPathsFromBase = deduplicateSorted(dirtyFiles.map((f) => f.path));
        }
      } else {
        changedPathsFromBase = deduplicateSorted(dirtyFiles.map((f) => f.path));
      }

      return {
        checkout_id: resolved.checkout_id,
        physical_key: resolved.physical_key,
        generation: resolved.generation,
        code_root: worktreeRoot,
        is_git: true,
        branch,
        head_oid: headOid,
        tree_oid: treeOid,
        dirty_files: dirtyFiles,
        changed_paths_from_base: changedPathsFromBase,
        ahead_commits: aheadCommits,
        has_unmerged_conflicts: hasUnmergedConflicts,
      };
    },

    async snapshotWorktreeCommit(
      checkoutId: string,
      label: string,
    ): Promise<SwarmWorktreeSnapshotResult> {
      const resolved = await deps.resolveCheckout(checkoutId);
      const safeConfig = await safeGitConfigArgs(
        resolved.code_root,
        resolved.physical_key ?? undefined,
      );
      const worktreeRoot = await resolveWorktreeRoot(resolved.code_root, safeConfig);
      if (!worktreeRoot) {
        fail('NON_GIT_WORKTREE_UNAVAILABLE', `Checkout "${checkoutId}" is not a Git repository.`);
      }

      const [headOid, headTreeOid, statusRes] = await Promise.all([
        revParseOptional(worktreeRoot, 'HEAD', safeConfig),
        revParseOptional(worktreeRoot, 'HEAD^{tree}', safeConfig),
        execGit({
          cwd: worktreeRoot,
          args: ['status', '--porcelain=v1', '-z', '-uall', '--ignore-submodules=all'],
          safeConfig,
          timeoutMs,
        }),
      ]);

      if (statusRes.code !== 0) {
        fail(
          'GIT_UNAVAILABLE',
          `git status failed while snapshotting "${checkoutId}": ${summarizeStderr(statusRes.stderr)}`,
        );
      }

      const dirtyFiles = parsePorcelainV1Z(statusRes.stdout);
      if (dirtyFiles.some((f) => isConflictPorcelainStatus(f.status))) {
        fail(
          'VERSION_CONFLICT',
          `Cannot snapshot checkout "${checkoutId}" while unresolved merge conflicts exist.`,
        );
      }

      if (dirtyFiles.length === 0 && headOid && headTreeOid) {
        return {
          commit_oid: headOid,
          tree_oid: headTreeOid,
          had_uncommitted: false,
        };
      }

      const treeOid = await writeTempWorkingTreeOid(worktreeRoot, headOid, safeConfig);
      if (headOid && headTreeOid && treeOid === headTreeOid) {
        return {
          commit_oid: headOid,
          tree_oid: headTreeOid,
          had_uncommitted: false,
        };
      }

      const identityEnv = await resolveGitCommitIdentityEnv(worktreeRoot, safeConfig, timeoutMs);
      const commitArgs = [
        'commit-tree',
        treeOid,
        ...(headOid ? ['-p', headOid] : []),
        '-m',
        label || `Swarm snapshot: ${checkoutId}`,
      ];
      const commitRes = await execGit({
        cwd: worktreeRoot,
        args: commitArgs,
        safeConfig,
        extraEnv: identityEnv,
        timeoutMs,
      });
      if (commitRes.code !== 0) {
        fail(
          'GIT_UNAVAILABLE',
          `git commit-tree failed while snapshotting "${checkoutId}": ${summarizeStderr(commitRes.stderr)}`,
        );
      }
      const commitOid = commitRes.stdout.toString('utf8').trim();
      if (!GIT_OID_RE.test(commitOid)) {
        fail('GIT_UNAVAILABLE', `git commit-tree returned invalid commit OID: ${commitOid}`);
      }

      return {
        commit_oid: commitOid,
        tree_oid: treeOid,
        had_uncommitted: true,
      };
    },

    async dryRunMergeTree(
      baseCommitOid: string,
      commitA: string,
      commitB: string,
    ): Promise<SwarmDryRunMergeTreeResult> {
      const safeConfig = await safeGitConfigArgs(deps.primaryRoot, deps.primaryIdentity);

      const parseMergeTreeOutput = (res: ExecGitResult): SwarmDryRunMergeTreeResult => {
        const lines = res.stdout.toString('utf8').split(/\r?\n/);
        const firstLine = (lines[0] ?? '').trim();
        const mergedTreeOid = GIT_OID_RE.test(firstLine) ? firstLine : null;

        if (res.code === 0) {
          return {
            clean: true,
            merged_tree_oid: mergedTreeOid,
            conflict_files: [],
          };
        }

        const conflictFiles: string[] = [];
        for (let i = 1; i < lines.length; i++) {
          const line = lines[i]!;
          if (line === '') break;
          const normalized = normalizeRepoPath(line);
          if (normalized) conflictFiles.push(normalized);
        }

        return {
          clean: false,
          merged_tree_oid: mergedTreeOid,
          conflict_files: deduplicateSorted(conflictFiles),
        };
      };

      const hasBase = Boolean(baseCommitOid && baseCommitOid.trim().length > 0);
      let res: ExecGitResult;

      if (hasBase) {
        res = await execGit({
          cwd: deps.primaryRoot,
          args: [
            'merge-tree',
            '--write-tree',
            '--name-only',
            '--no-messages',
            `--merge-base=${baseCommitOid}`,
            commitA,
            commitB,
          ],
          safeConfig,
          timeoutMs,
        });

        const unsupportedMergeBase =
          res.code !== 0 &&
          res.code !== 1 &&
          /unknown option|merge-base|usage:/i.test(res.stderr);

        if (unsupportedMergeBase) {
          // Fallback for Git 2.38–2.39 which lacks `--merge-base`: wrap any raw tree OIDs
          // into ephemeral commits parented by `baseCommitOid` without mutating any ref.
          const ensureCommitOid = async (ref: string): Promise<string> => {
            const typeRes = await execGit({
              cwd: deps.primaryRoot,
              args: ['cat-file', '-t', ref],
              safeConfig,
              timeoutMs,
            });
            if (typeRes.code === 0 && typeRes.stdout.toString('utf8').trim() === 'tree') {
              const identityEnv = await resolveGitCommitIdentityEnv(
                deps.primaryRoot,
                safeConfig,
                timeoutMs,
              );
              const wrapRes = await execGit({
                cwd: deps.primaryRoot,
                args: ['commit-tree', ref, '-p', baseCommitOid, '-m', 'swarm-dry-run-merge'],
                safeConfig,
                extraEnv: identityEnv,
                timeoutMs,
              });
              if (wrapRes.code === 0) {
                const wrapped = wrapRes.stdout.toString('utf8').trim();
                if (GIT_OID_RE.test(wrapped)) return wrapped;
              }
            }
            return ref;
          };

          const [effA, effB] = await Promise.all([
            ensureCommitOid(commitA),
            ensureCommitOid(commitB),
          ]);
          res = await execGit({
            cwd: deps.primaryRoot,
            args: ['merge-tree', '--write-tree', '--name-only', '--no-messages', effA, effB],
            safeConfig,
            timeoutMs,
          });
        }
      } else {
        res = await execGit({
          cwd: deps.primaryRoot,
          args: ['merge-tree', '--write-tree', '--name-only', '--no-messages', commitA, commitB],
          safeConfig,
          timeoutMs,
        });
      }

      if (res.code === 0 || res.code === 1) {
        return parseMergeTreeOutput(res);
      }

      fail(
        'GIT_UNAVAILABLE',
        `git merge-tree failed: ${summarizeStderr(res.stderr) || `exit code ${String(res.code)}`}`,
      );
    },

    async createStagingWorktree(input: {
      checkout_id: string;
      base_oid: string;
      branch: string;
    }): Promise<SwarmStagingWorktreeInfo> {
      return await deps.createWorktree(input);
    },

    async mergeCommitIntoStaging(
      stagingCheckoutId: string,
      sourceCommitOid: string,
      label: string,
    ): Promise<SwarmStagingMergeResult> {
      const resolved = await deps.resolveCheckout(stagingCheckoutId);
      const safeConfig = await safeGitConfigArgs(
        resolved.code_root,
        resolved.physical_key ?? undefined,
      );
      const worktreeRoot = await resolveWorktreeRoot(resolved.code_root, safeConfig);
      if (!worktreeRoot) {
        fail(
          'CHECKOUT_UNAVAILABLE',
          `Staging checkout "${stagingCheckoutId}" is not a Git worktree.`,
        );
      }

      const identityEnv = await resolveGitCommitIdentityEnv(worktreeRoot, safeConfig, timeoutMs);
      const mergeRes = await execGit({
        cwd: worktreeRoot,
        args: ['merge', '--no-edit', '-m', label || `Merge ${sourceCommitOid}`, sourceCommitOid],
        safeConfig,
        extraEnv: identityEnv,
        timeoutMs,
      });

      if (mergeRes.code === 0) {
        const [headOid, treeOid] = await Promise.all([
          revParseOptional(worktreeRoot, 'HEAD', safeConfig),
          revParseOptional(worktreeRoot, 'HEAD^{tree}', safeConfig),
        ]);
        if (!headOid || !treeOid) {
          fail(
            'GIT_UNAVAILABLE',
            `Staging checkout "${stagingCheckoutId}" HEAD could not be read after merge.`,
          );
        }
        return { ok: true, head_oid: headOid, tree_oid: treeOid };
      }

      // Inspect unmerged paths WITHOUT aborting the merge so conflict resolution can proceed inside wt_integrate.
      const [unmergedRes, statusRes] = await Promise.all([
        execGit({
          cwd: worktreeRoot,
          args: ['diff', '--name-only', '-z', '--diff-filter=U'],
          safeConfig,
          timeoutMs,
        }),
        execGit({
          cwd: worktreeRoot,
          args: ['status', '--porcelain=v1', '-z', '-uall', '--ignore-submodules=all'],
          safeConfig,
          timeoutMs,
        }),
      ]);

      const unmergedFromDiff = unmergedRes.code === 0 ? parseNulPaths(unmergedRes.stdout) : [];
      const unmergedFromStatus =
        statusRes.code === 0
          ? parsePorcelainV1Z(statusRes.stdout)
              .filter((f) => isConflictPorcelainStatus(f.status))
              .map((f) => f.path)
          : [];
      const conflictFiles = deduplicateSorted([...unmergedFromDiff, ...unmergedFromStatus]);

      if (conflictFiles.length > 0) {
        const detail =
          summarizeStderr(mergeRes.stderr) ||
          summarizeStderr(mergeRes.stdout.toString('utf8')) ||
          `Merge conflict integrating ${label}.`;
        return {
          ok: false,
          conflict_files: conflictFiles,
          message: detail,
        };
      }

      fail(
        'GIT_UNAVAILABLE',
        `git merge into staging "${stagingCheckoutId}" failed: ${summarizeStderr(mergeRes.stderr) || summarizeStderr(mergeRes.stdout.toString('utf8'))}`,
      );
    },

    async finalizeStagingCommits(
      stagingCheckoutId: string,
      message: string,
    ): Promise<SwarmFinalizeStagingResult> {
      const resolved = await deps.resolveCheckout(stagingCheckoutId);
      const safeConfig = await safeGitConfigArgs(
        resolved.code_root,
        resolved.physical_key ?? undefined,
      );
      const worktreeRoot = await resolveWorktreeRoot(resolved.code_root, safeConfig);
      if (!worktreeRoot) {
        fail(
          'CHECKOUT_UNAVAILABLE',
          `Staging checkout "${stagingCheckoutId}" is not a Git worktree.`,
        );
      }

      const statusRes = await execGit({
        cwd: worktreeRoot,
        args: ['status', '--porcelain=v1', '-z', '-uall', '--ignore-submodules=all'],
        safeConfig,
        timeoutMs,
      });
      if (statusRes.code !== 0) {
        fail(
          'GIT_UNAVAILABLE',
          `git status failed on staging checkout "${stagingCheckoutId}": ${summarizeStderr(statusRes.stderr)}`,
        );
      }

      const dirtyFiles = parsePorcelainV1Z(statusRes.stdout);
      const unmergedFiles = deduplicateSorted(
        dirtyFiles.filter((f) => isConflictPorcelainStatus(f.status)).map((f) => f.path),
      );
      if (unmergedFiles.length > 0) {
        fail(
          'MERGE_CONFLICT',
          `Staging checkout "${stagingCheckoutId}" still has unresolved merge conflicts: ${unmergedFiles.join(', ')}.`,
        );
      }

      const mergeHeadPathRes = await execGit({
        cwd: worktreeRoot,
        args: ['rev-parse', '--git-path', 'MERGE_HEAD'],
        safeConfig,
        timeoutMs,
      });
      let hasMergeHead = false;
      if (mergeHeadPathRes.code === 0) {
        const rawPath = mergeHeadPathRes.stdout.toString('utf8').trim();
        if (rawPath) {
          const resolvedMergeHead = path.isAbsolute(rawPath)
            ? rawPath
            : path.resolve(worktreeRoot, rawPath);
          hasMergeHead = await fs
            .access(resolvedMergeHead)
            .then(() => true)
            .catch(() => false);
        }
      }

      if (dirtyFiles.length > 0 || hasMergeHead) {
        const addRes = await execGit({
          cwd: worktreeRoot,
          args: ['add', '-A', '--', '.'],
          safeConfig,
          timeoutMs,
        });
        if (addRes.code !== 0) {
          fail(
            'GIT_UNAVAILABLE',
            `git add -A failed while finalizing staging checkout "${stagingCheckoutId}": ${summarizeStderr(addRes.stderr)}`,
          );
        }

        const stagedDiffRes = await execGit({
          cwd: worktreeRoot,
          args: ['diff', '--cached', '--quiet'],
          safeConfig,
          timeoutMs,
        });
        const hasStagedChanges = stagedDiffRes.code === 1;

        if (hasStagedChanges || hasMergeHead) {
          const identityEnv = await resolveGitCommitIdentityEnv(
            worktreeRoot,
            safeConfig,
            timeoutMs,
          );
          const commitRes = await execGit({
            cwd: worktreeRoot,
            args: [
              'commit',
              '-m',
              message.trim() || 'Swarm staging conflict resolution',
            ],
            safeConfig,
            extraEnv: identityEnv,
            timeoutMs,
          });
          if (commitRes.code !== 0) {
            fail(
              'GIT_UNAVAILABLE',
              `git commit failed while finalizing staging checkout "${stagingCheckoutId}": ${summarizeStderr(commitRes.stderr) || summarizeStderr(commitRes.stdout.toString('utf8'))}`,
            );
          }
        }
      }

      const [headOid, treeOid] = await Promise.all([
        revParseOptional(worktreeRoot, 'HEAD', safeConfig),
        revParseOptional(worktreeRoot, 'HEAD^{tree}', safeConfig),
      ]);
      if (!headOid || !treeOid) {
        fail(
          'GIT_UNAVAILABLE',
          `Staging checkout "${stagingCheckoutId}" HEAD could not be read after finalization.`,
        );
      }

      const changedPathsFromPrimary = await computeChangedPathsFromPrimaryHead(
        worktreeRoot,
        headOid,
        safeConfig,
      );

      return {
        head_oid: headOid,
        tree_oid: treeOid,
        changed_paths_from_primary: changedPathsFromPrimary,
      };
    },

    async landStagingToPrimary(input: SwarmLandStagingInput): Promise<SwarmLandStagingResult> {
      const primarySafeConfig = await safeGitConfigArgs(deps.primaryRoot, deps.primaryIdentity);

      if (input.mode === 'merge') {
        const ancestorRes = await execGit({
          cwd: deps.primaryRoot,
          args: ['merge-base', '--is-ancestor', input.staging_head_oid, 'HEAD'],
          safeConfig: primarySafeConfig,
          timeoutMs,
        });
        if (ancestorRes.code === 0) {
          const currentHead = await revParseOptional(deps.primaryRoot, 'HEAD', primarySafeConfig);
          return { landed_commit_oid: currentHead, method: 'merge' };
        }

        const identityEnv = await resolveGitCommitIdentityEnv(
          deps.primaryRoot,
          primarySafeConfig,
          timeoutMs,
        );
        const mergeRes = await execGit({
          cwd: deps.primaryRoot,
          args: [
            'merge',
            '--no-edit',
            '-m',
            input.commit_message || 'Swarm landing merge',
            input.staging_head_oid,
          ],
          safeConfig: primarySafeConfig,
          extraEnv: identityEnv,
          timeoutMs,
        });

        if (mergeRes.code !== 0) {
          // Always abort a failed primary merge so primary is never left conflicted.
          await execGit({
            cwd: deps.primaryRoot,
            args: ['merge', '--abort'],
            safeConfig: primarySafeConfig,
            timeoutMs,
          }).catch(() => undefined);
          fail(
            'VERSION_CONFLICT',
            `Failed to merge staging commit into primary (aborted cleanly): ${summarizeStderr(mergeRes.stderr) || summarizeStderr(mergeRes.stdout.toString('utf8'))}`,
          );
        }

        const landedHead = await revParseOptional(deps.primaryRoot, 'HEAD', primarySafeConfig);
        return { landed_commit_oid: landedHead, method: 'merge' };
      }

      // Mode === 'integrate': apply scoped file changes without touching unrelated tracked dirty files.
      if (deps.integrateWorktree) {
        const integrated = await deps.integrateWorktree({
          staging_checkout_id: input.staging_checkout_id,
          primary_checkout_id: input.primary_checkout_id,
          staging_head_oid: input.staging_head_oid,
          changed_paths: input.changed_paths,
          overwrite_conflicts: input.overwrite_conflicts,
          commit_message: input.commit_message,
          idempotency_key: input.idempotency_key,
        });
        return {
          landed_commit_oid: integrated.landed_commit_oid ?? null,
          method: 'integrate',
        };
      }

      // Standalone pure-Git scoped integration fallback (binary & CRLF safe).
      const stagingResolved = await deps.resolveCheckout(input.staging_checkout_id);
      const stagingSafeConfig = await safeGitConfigArgs(
        stagingResolved.code_root,
        stagingResolved.physical_key ?? undefined,
      );
      const stagingRoot =
        (await resolveWorktreeRoot(stagingResolved.code_root, stagingSafeConfig)) ??
        stagingResolved.code_root;

      if (!input.overwrite_conflicts) {
        const primaryStatusRes = await execGit({
          cwd: deps.primaryRoot,
          args: ['status', '--porcelain=v1', '-z', '-uall', '--ignore-submodules=all'],
          safeConfig: primarySafeConfig,
          timeoutMs,
        });
        if (primaryStatusRes.code === 0) {
          const overlaps = computeDirtyOverlaps(
            input.changed_paths,
            parsePorcelainV1Z(primaryStatusRes.stdout),
          );
          if (overlaps.length > 0) {
            fail(
              'VERSION_CONFLICT',
              `Refusing scoped integration over overlapping dirty primary files: ${overlaps.join(', ')}.`,
            );
          }
        }
      }

      const uniqueSafePaths = deduplicateSorted(
        input.changed_paths.map(assertSafeRelativeIntegrationPath),
      );
      const realPrimaryRoot = await fs.realpath(path.resolve(deps.primaryRoot));
      const realStagingRoot = await fs.realpath(path.resolve(stagingRoot));

      for (const relPath of uniqueSafePaths) {
        const parts = relPath.split('/');
        const srcPath = path.resolve(realStagingRoot, ...parts);
        const dstPath = path.resolve(realPrimaryRoot, ...parts);
        if (!isPathInsideRoot(realStagingRoot, srcPath) || !isPathInsideRoot(realPrimaryRoot, dstPath)) {
          fail('SCOPE_DENIED', `Integration path escapes checkout root: ${relPath}`);
        }

        const existsInStaging = await execGit({
          cwd: realStagingRoot,
          args: ['cat-file', '-e', `${input.staging_head_oid}:${relPath}`],
          safeConfig: stagingSafeConfig,
          timeoutMs,
        });

        if (existsInStaging.code === 0) {
          const srcStat = await fs.lstat(srcPath).catch(() => null);
          if (srcStat && srcStat.isSymbolicLink()) {
            const linkTarget = await fs.readlink(srcPath);
            await fs.mkdir(path.dirname(dstPath), { recursive: true });
            await fs.rm(dstPath, { force: true });
            await fs.symlink(linkTarget, dstPath);
          } else if (srcStat && srcStat.isFile()) {
            const content = await fs.readFile(srcPath);
            await fs.mkdir(path.dirname(dstPath), { recursive: true });
            await fs.writeFile(dstPath, content);
            if (process.platform !== 'win32') {
              await fs.chmod(dstPath, srcStat.mode & 0o777).catch(() => undefined);
            }
          } else {
            // Fallback to Git blob read if working tree file wasn't checked out as a regular file.
            const blobRes = await execGit({
              cwd: realStagingRoot,
              args: ['show', `${input.staging_head_oid}:${relPath}`],
              safeConfig: stagingSafeConfig,
              timeoutMs,
            });
            if (blobRes.code !== 0) {
              fail(
                'GIT_UNAVAILABLE',
                `Failed reading blob "${relPath}" from staging commit: ${summarizeStderr(blobRes.stderr)}`,
              );
            }
            await fs.mkdir(path.dirname(dstPath), { recursive: true });
            await fs.writeFile(dstPath, blobRes.stdout);
          }
        } else {
          // File was deleted in staging relative to primary.
          await fs.rm(dstPath, { force: true });
        }
      }

      return { landed_commit_oid: null, method: 'integrate' };
    },

    async removeStagingWorktree(
      stagingCheckoutId: string,
      options?: { force?: boolean; delete_branch?: boolean },
    ): Promise<void> {
      await deps.removeWorktree(stagingCheckoutId, options);
    },

    async createPrimaryDirtySnapshot(_primaryCheckoutId: string): Promise<string | null> {
      const primarySafeConfig = await safeGitConfigArgs(deps.primaryRoot, deps.primaryIdentity);
      const identityEnv = await resolveGitCommitIdentityEnv(
        deps.primaryRoot,
        primarySafeConfig,
        timeoutMs,
      );
      const res = await execGit({
        cwd: deps.primaryRoot,
        args: ['stash', 'create', 'crossnode-swarm-primary-backup'],
        safeConfig: primarySafeConfig,
        extraEnv: identityEnv,
        timeoutMs,
      });
      if (res.code !== 0) return null;
      const oid = res.stdout.toString('utf8').trim();
      return GIT_OID_RE.test(oid) ? oid : null;
    },
  };
}
