import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  fail,
  publicError,
  swarmToolSchemas,
  type Grant,
  type SwarmGrantMetadata,
} from '../../contracts/src/index.ts';
import { nativePermissionAuthoritySchema, type PermissionMode } from '../../contracts/src/permissions.ts';
import { SWARM_COORDINATOR_ONLY_TOOLS } from '../../contracts/src/tool-scope.ts';
import type { AssistantOutput } from '../../contracts/src/assistant-output.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import {
  isUsageLimitError,
  sanitizeUsageLimitMeta,
  USAGE_LIMIT_GRACE_MS,
  USAGE_LIMIT_MAX_CHAIN,
  type UsageLimitFailureMeta,
} from '../../contracts/src/usage-limit.ts';
import { defaultNativeControls } from '../../agent-host/src/native-controls.ts';
import type { NativeControls } from '../../agent-host/src/native-controls.ts';
import type { InferenceOptions } from '../../agent-host/src/inference-options.ts';
import type {
  NativeInterjectionCapability,
  NativeInterjectionResult,
} from '../../agent-host/src/native-interjection.ts';
import {
  clampSwarmNativeControls,
  cleanupEphemeralDshHome,
  resolveEffectiveSubagentPolicy,
  type SwarmRuntimeControls,
} from '../../agent-host/src/swarm-controls.ts';
import { PRIMARY_CHECKOUT_ID } from '../../p0-host/src/checkouts.ts';
import { gitHashObjectBatch, gitHeadOid, gitStatus, gitSummary } from '../../p0-host/src/git.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import type { Host } from '../../p0-host/src/host.ts';
import type { AgentProfiles } from './agent-profiles.ts';
import { AssistantOutputStore } from './assistant-output-store.ts';
import type { CheckoutLeases } from './checkout-leases.ts';
import type { SwarmConversationUsageLimitWait } from './conversation-usage-limit.ts';
import type { ConversationTurnSwarmMeta, ConversationTurnSwarmSlot } from './conversations.ts';
import { verifyLocalRuntimeStopped } from './conversation-runtimes.ts';
import type { ExecutionPriority, ExecutionScheduler } from './execution-scheduler.ts';
import { providerCapabilities } from './provider-capabilities.ts';
import type { Sessions } from './sessions.ts';
import type { Workspaces } from './workspaces.ts';
import {
  SWARM_COORDINATOR_NAME,
  SWARM_SOFT_ROSTER_WORKER_LIMIT,
  SWARM_TERMINAL_WORKSTREAM_STATUSES,
  SWARM_WATCHDOG_DEFAULT_INTERVAL_MS,
  SwarmBoardRouter,
  SwarmQuotaCooldownTracker,
  SwarmStore,
  abortSwarmLanding,
  buildForkBoundaryDelta,
  buildSelfHandoffPack,
  buildStructuredHandoffPack,
  buildWorkerFailureNotice,
  collectPostAttestedEvidence,
  computeSwarmStallFingerprint,
  computeWakeDebounceMs,
  confirmHeldLanding,
  createGitLandingPort,
  evaluateRestartMemberRecovery,
  evaluateSwarmWatchdogTick,
  executeSwarmLanding,
  extractTurnEvidenceSignals,
  formatAuthorizedSlotsXml,
  formatQuotaBucketKey,
  formatSubagentAvailabilityXml,
  inspectSwarmMemberEvidence,
  isQuotaOrRateLimitError,
  isSwarmWorkerWorkspaceJailed,
  normalizeSwarmTaskReadGrant,
  planSwarmLanding,
  resolveContextTransfer,
  resolveSwarmHostPermissionMode,
  sanitizeSwarmMemberError,
  swarmMemberResumeAtMs,
  swarmOwnerProcedures,
  swarmSpawnInputSchema,
  swarmUsageLimitWait,
  type CheckoutTreeSnapshot,
  type HostCommandOutputSnapshot,
  type HostOperationSnapshot,
  type SwarmBoardMessage,
  type SwarmDeliveryReceipt,
  type SwarmEvidenceHostPort,
  type SwarmHostPermissionMode,
  type SwarmLandingGitPort,
  type SwarmLandingLeasePort,
  type SwarmLandingPipelineDeps,
  type SwarmMemberRecord,
  type SwarmPendingModelSwitch,
  type SwarmPermission,
  type SwarmPrimarySnapshotResult,
  type SwarmProvider,
  type SwarmRecord,
  type SwarmRestartLocalProcessProof,
  type SwarmRestartRecoveryDecision,
  type SwarmSnapshot,
  type SwarmTaskReadGrant,
  type SwarmUsageLimitWait,
  type SwarmWatchdogMemberProbe,
  type SwarmWatchdogSchedulerInfo,
  type SwarmWatchdogThresholds,
  type SwarmWatchdogTickResult,
  type SwarmWakeDeltaWorkspaceInfo,
  type SwarmWorkspaceStateSnapshot,
  type SwarmWorktreeAction,
  type SwarmLimitedSubagentWorker,
} from '../../swarm/src/index.ts';

export interface SwarmProjectRecoverySummary {
  project_id: string;
  durable_reconnecting: Array<{ swarm_id: string; member_name: string; session_id: string }>;
  auto_reconciled: Array<{
    swarm_id: string;
    member_name: string;
    decision: SwarmRestartRecoveryDecision;
  }>;
  fenced_unknown: Array<{
    swarm_id: string;
    member_name: string;
    decision: SwarmRestartRecoveryDecision;
  }>;
  downgraded_warm: Array<{ swarm_id: string; member_name: string }>;
}

export interface SwarmTurnDispatchContext {
  swarm: SwarmRecord;
  member: SwarmMemberRecord;
  session_id: string;
  grant_id: string;
  prompt: string;
  attachments?: Array<{ artifact_id: string }>;
  swarm_controls: SwarmRuntimeControls;
  scheduling_priority?: ExecutionPriority;
  wake_origin_member: string | null;
  resume_from?: string;
  fork_from?: { session_id: string; boundary: 'after' };
}

/** How often a turn checks whether the ordinary reply or worktree setup it waits for has ended. */
const DISPATCH_RECHECK_MS = 1_500;

/** Longest delay setTimeout accepts; a later wake is rescheduled when this one fires. */
const MAX_TIMER_MS = 2_147_483_647;
const USAGE_LIMIT_REPEAT_BACKOFF_MS = 60_000;
const USAGE_LIMIT_RESUME_NOTE =
  'Your previous turn was cut off by a provider usage limit. Continue where you left off without repeating finished work; ' +
  'board messages shown above may be ones you already handled. If a newer message changes the task, follow the newer message.';

const NON_RESUMABLE_ERRORS = new Set([
  'EXTENSIONS_CHANGED',
  'AGENT_PROFILE_CHANGED',
  'NODE_CONFIG_CHANGED',
  'SCOPE_DENIED',
  'STATE_UNKNOWN',
  'NATIVE_SESSION_MISMATCH',
  'NATIVE_SESSION_UNCONFIRMED',
]);

// Subset of NON_RESUMABLE_ERRORS that specifically indicates the retained native
// session itself cannot be resumed (as opposed to policy/scope/config mismatches).
const UNRESUMABLE_NATIVE_SESSION_ERRORS = new Set([
  'NATIVE_SESSION_MISMATCH',
  'NATIVE_SESSION_UNCONFIRMED',
]);

import { dshFailureCause } from '../../contracts/src/dsh-failure.ts';

export interface SwarmTurnSettlement {
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  final_assistant_text?: string;
  had_external_evidence?: boolean;
  tree_hash?: string | null;
  fail_cmd_signature?: string | null;
  native_session_id?: string | null;
  error?: { code: string; message: string; subcode?: string; usage_limit?: UsageLimitFailureMeta } | null;
}

export interface SwarmUrgentDeliveryReceipt {
  target_name: string;
  delivery:
    | 'mid_turn_steer'
    | 'queued_next_turn'
    | 'cancelled_and_requeued'
    | 'unknown_fenced';
  status: 'accepted' | 'rejected' | 'unknown' | 'cancelled_requeued';
  native_steer?: 'supported' | 'unsupported_by_provider';
  native_message_id?: string;
  reason?: string;
}

export interface SwarmMemberSessionEntry {
  session_id: string;
  swarm_id: string;
  member_id: string;
  member_name: string;
  conversation_id: string;
  grant_id: string;
  status: string;
  board_seq_at_settle: number | null;
  created_at: string;
  updated_at: string;
  assistant_text?: string;
  assistant_output?: AssistantOutput | null;
  assistant_output_seq?: number;
}

export interface SwarmMemberSessionsResult {
  swarm_id: string;
  member: SwarmMemberRecord;
  full_brief: string | null;
  brief_seq: number | null;
  sessions: SwarmMemberSessionEntry[];
}

export interface SwarmMemberMessageResult {
  replayed: boolean;
  post: SwarmBoardMessage;
  delivery_receipts: SwarmDeliveryReceipt[];
  urgent_receipts: SwarmUrgentDeliveryReceipt[];
  snapshot: SwarmSnapshot;
}

export interface SwarmMemberTelemetryTarget {
  projectId: string;
  swarmId: string;
  memberName: string;
  sessionId: string | null;
  agentProfileId: string;
  provider: SwarmProvider;
  model: string | null;
  reasoningEffort: string | null;
  conversationId: string;
}

export interface SwarmServicePorts {
  host: (projectId: string) => Host;
  profiles: Pick<AgentProfiles, 'get'>;
  /** Refreshes data-only DSH configuration pins before a DSH member launches (owner parity). */
  refreshDshConfiguration?: (profileId: string) => Promise<unknown>;
  sessions: Pick<Sessions, 'create' | 'cancel' | 'get' | 'extensions'> & {
    live?: Sessions['live'];
    forkEligibility?: Sessions['forkEligibility'];
    conversationRuntimes?: Pick<
      Sessions['conversationRuntimes'],
      'interjectionCapabilityForSession' | 'interjectForSession'
    > &
      Partial<
        Pick<
          Sessions['conversationRuntimes'],
          'localProcessAliveForSession' | 'closeConversation' | 'requestIdleTrim'
        >
      >;
  };
  issueGrant: (input: {
    project_id: string;
    session_id: string;
    permission_mode: PermissionMode;
    modes: Array<'read' | 'edit' | 'execute'>;
    command_profiles: string[];
    browser_ids: string[];
    visual_origins: [];
    artifact_ids: string[];
    approval_tools: [];
    ttl_seconds: number;
    full_access_confirmed?: boolean;
    checkout_id?: string;
    workspace_jailed?: boolean;
    allow_external_read?: boolean;
    external_read_dirs?: string[];
    public_web_read?: { allowed_origins?: string[] };
    swarm: SwarmGrantMetadata;
    native_permissions?: Grant['native_permissions'];
  }) => Promise<{ id: string }>;
  closeSessionBrowsers?: (projectId: string, sessionId: string) => Promise<unknown> | unknown;
  resolveHostConversation?: (conversationId: string) => {
    agent_profile_id: string;
    checkout_id: string;
    model?: string | null;
    model_provider?: string | null;
    reasoning_effort?: string | null;
    permission_mode?: SwarmHostPermissionMode | null;
    authorization?: { permission_mode?: string; modes?: string[] } | null;
  };
  hasUnlandedChanges?: (projectId: string, checkoutId: string) => Promise<boolean> | boolean;
  listModels?: (profileId: string) => Promise<unknown> | unknown;
  syncCoordinatorRuntimeOptionsToHost?: (
    conversationId: string,
    options: {
      model: string | null;
      model_provider?: string | null;
      reasoning_effort: string | null;
    },
  ) => void;
  event?: (kind: string, payload: Record<string, unknown>) => void;
  /** Optional hook for deterministic isolated tests; defaults to real Sessions dispatch. */
  dispatchTurn?: (context: SwarmTurnDispatchContext) => Promise<SwarmTurnSettlement | void>;
  /** Optional override for native interjection capability/delivery in isolated tests. */
  interjectionCapability?: (sessionId: string) => NativeInterjectionCapability;
  interjectSession?: (
    sessionId: string,
    input: { id: string; text: string },
  ) => Promise<NativeInterjectionResult>;
  /** Optional override for checkout workspace snapshot in isolated tests. */
  readWorkspaceSnapshot?: (
    projectId: string,
    checkoutId: string,
  ) => Promise<SwarmWorkspaceStateSnapshot>;
  /** Managed Git worktree lifecycle service (Batch C). */
  workspaces?: Pick<
    Workspaces,
    'create' | 'rollbackCreated' | 'remove' | 'get' | 'compare' | 'integrate'
  > &
    Partial<Pick<Workspaces, 'setupRunning' | 'policyGet'>>;
  /** Physical checkout write leases (Batch C). */
  checkoutLeases?: CheckoutLeases;
  /** Execution scheduler for P0–P3 observability & wake nudges (Batch D). */
  scheduler?: Pick<ExecutionScheduler, 'session' | 'wake'>;
  /** Optional overrides for landing git/lease ports in isolated tests. */
  landingGitPort?: (projectId: string) => SwarmLandingGitPort;
  landingLeasePort?: (projectId: string) => SwarmLandingLeasePort;
  /** Optional local OS process stop verifier override for deterministic restart recovery tests (Batch D). */
  verifyLocalStopped?: (input: {
    session_id: string;
    member: SwarmMemberRecord;
    runtime_directory: string | null;
  }) => Promise<SwarmRestartLocalProcessProof>;
  /** Optional account identity resolver for per-(provider, account_identity) 429 cooldown isolation (Batch D). */
  resolveAccountIdentity?: (profileId: string) => string | null;
  /** Optional deterministic clock & Watchdog configuration (Batch D). */
  nowMs?: () => number;
  watchdogIntervalMs?: number;
  watchdogThresholds?: SwarmWatchdogThresholds;
  /** Optional hooks projecting @coordinator turns into the host main conversation. */
  canResumeInterjection?: (conversationId: string, id: string, previousSession?: string) => boolean;
  attachCoordinatorMainTurn?: (input: {
    interjectionIds?: readonly string[];
    conversationId: string;
    sessionId: string;
    grantId: string;
    userText: string;
    swarm: ConversationTurnSwarmMeta;
    titleHint?: string;
    attachments?: Array<{ artifact_id: string }>;
    resumeFrom?: string | null;
  }) => { parentSessionId: string | null };
  failCoordinatorMainTurn?: (
    sessionId: string,
    error: { code: string; message: string },
  ) => void;
  recoverHostConversationIfInterrupted?: (conversationId: string) => Promise<void>;
  resolveHostConversationContext?: (conversationId: string) => {
    last_session_id: string | null;
    runtime_options?: InferenceOptions;
    extension_ids?: string[];
    disabled_extension_ids?: string[];
  } | null;
  validateAttachments?: (
    projectId: string,
    provider: string,
    attachments: ReadonlyArray<{ artifact_id: string }>,
  ) => void;
  listHostContextArtifactIds?: (conversationId: string) => string[];
  /** Owner preference `usage_limit_auto_continue`; defaults to on. */
  isUsageLimitAutoContinueEnabled?: () => boolean;
  /** The coordinator started, changed or left a usage-limit wait. */
  onUsageLimitWaitChanged?: (conversationId: string) => void;
}

type PendingContextTransfer =
  | {
      kind: 'native_fork';
      source_session_id: string;
      boundary: 'after';
      prefix_xml?: string;
    }
  | {
      kind: 'structured_handoff' | 'self_handoff';
      prefix_xml: string;
      covered_board_seq?: number;
    };

function normalizeProvider(provider: string): SwarmProvider {
  if (
    provider === 'claude' ||
    provider === 'codex' ||
    provider === 'antigravity' ||
    provider === 'dsh' ||
    provider === 'minimax' ||
    provider === 'zcode' ||
    provider === 'grok' ||
    provider === 'pi'
  ) {
    return provider;
  }
  fail('UNSUPPORTED', `Provider "${provider}" is not supported in Swarm mode.`);
}

function buildSwarmRuntimeControls(
  member: SwarmMemberRecord,
  options?: { mcpOnlyNativeTools?: boolean },
): SwarmRuntimeControls {
  const unattended = member.role === 'worker';
  return {
    role: member.role,
    depth: member.depth,
    unattended,
    worktree_jailed_writes:
      unattended &&
      member.permission === 'workspace_full' &&
      member.workspace_mode === 'worktree',
    ...(options?.mcpOnlyNativeTools ? { mcp_only_native_tools: true } : {}),
    ...(member.ephemeral_dsh_home ? { ephemeral_dsh_home: member.ephemeral_dsh_home } : {}),
  };
}

function buildGrantMetadata(member: SwarmMemberRecord): SwarmGrantMetadata {
  return {
    swarm_id: member.swarm_id,
    member_id: member.member_id,
    member_name: member.name,
    role: member.role,
    depth: member.depth,
    unattended: member.role === 'worker',
  };
}

/**
 * Strictly non-mutating Git/non-Git checkout state snapshot for handoff & evidence.
 * Never touches `.git/index` or `.git/objects`, and gracefully falls back on non-Git dirs.
 */
export async function readCheckoutWorkspaceSnapshot(
  host: Host,
  checkoutId: string,
): Promise<SwarmWorkspaceStateSnapshot> {
  let files = host.files;
  let codeRoot = host.config.workspace.root;
  let identityKey = checkoutId;
  if (host.checkouts && typeof host.checkouts.resolveContext === 'function') {
    try {
      const ctx = await host.checkouts.resolveContext(undefined, checkoutId);
      files = ctx.files;
      codeRoot = ctx.root;
      identityKey = ctx.physical_key;
    } catch {
      if (checkoutId !== 'primary') {
        return {
          checkout_id: checkoutId,
          is_git: false,
          branch: null,
          head_oid: null,
          tree_oid: null,
          dirty_files: [],
        };
      }
    }
  }
  if (!files) {
    return {
      checkout_id: checkoutId,
      is_git: false,
      branch: null,
      head_oid: null,
      tree_oid: null,
      dirty_files: [],
    };
  }
  try {
    const summary = await gitSummary(files, { bypassCache: true });
    if (!summary.is_git_repo || summary.state === 'unavailable') {
      return {
        checkout_id: checkoutId,
        is_git: false,
        branch: null,
        head_oid: null,
        tree_oid: null,
        dirty_files: [],
      };
    }
    const headOid = summary.branch.oid ?? null;
    const branch = summary.branch.head ?? null;
    if (!summary.dirty && !summary.branch.unborn && headOid) {
      return {
        checkout_id: checkoutId,
        is_git: true,
        branch,
        head_oid: headOid,
        tree_oid: headOid,
        dirty_files: [],
      };
    }
    const status = await gitStatus(files, 500);
    const dirtyFiles = status.entries.slice(0, 50).map((entry) => ({
      path: entry.path,
      status: entry.status,
      hash: null as string | null,
    }));
    const existingPaths = status.entries
      .filter((entry) => !entry.status.includes('D') && !/[\0\r\n]/.test(entry.path))
      .slice(0, 200)
      .map((entry) => entry.path);
    let fileHashes: Record<string, string> = {};
    if (existingPaths.length > 0) {
      try {
        const hashed = await gitHashObjectBatch(codeRoot, identityKey, existingPaths);
        fileHashes = Object.fromEntries(hashed.entries());
        for (const df of dirtyFiles) {
          if (fileHashes[df.path]) df.hash = fileHashes[df.path]!;
        }
      } catch {
        /* Best-effort blob hashing; status entries still fingerprint dirty state. */
      }
    }
    const fingerprint = hash(
      canonical({
        head_oid: headOid,
        entries: status.entries.map((entry) => [entry.status, entry.path]),
        hashes: fileHashes,
      }),
    );
    return {
      checkout_id: checkoutId,
      is_git: true,
      branch,
      head_oid: headOid,
      tree_oid: fingerprint,
      dirty_files: dirtyFiles,
    };
  } catch {
    return {
      checkout_id: checkoutId,
      is_git: false,
      branch: null,
      head_oid: null,
      tree_oid: null,
      dirty_files: [],
    };
  }
}

function memberRuntimeOptions(
  member: SwarmMemberRecord,
  profile: ReturnType<AgentProfiles['get']>,
  hostOptions?: InferenceOptions,
): InferenceOptions {
  // Swarm stores resolved model slots (null means profile default). Sessions instead
  // takes sparse overrides where null explicitly clears a field. Preserve that exact
  // representation for unchanged slots, even when another slot was switched.
  const options = { ...hostOptions };
  for (const key of ['model', 'model_provider', 'reasoning_effort'] as const) {
    if (key === 'model_provider' && member.provider !== 'dsh') {
      if (options.model_provider) delete options.model_provider;
      continue;
    }
    const value = member[key];
    if (hostOptions && (value ?? profile[key]) === (hostOptions[key] ?? profile[key])) continue;
    if (value) options[key] = value;
    else delete options[key];
  }
  return options;
}

function toConversationTurnSwarmSlot(slot: {
  slot_id?: string;
  agent_profile_id: string;
  provider: string;
  node_id?: string;
  model?: string | null;
  model_provider?: string | null;
  reasoning_effort?: string | null;
  max_instances?: number;
  display_label: string;
}): ConversationTurnSwarmSlot {
  return {
    ...(slot.slot_id ? { slot_id: slot.slot_id } : {}),
    agent_profile_id: slot.agent_profile_id,
    provider: slot.provider,
    ...(slot.node_id ? { node_id: slot.node_id } : {}),
    ...(slot.model !== undefined ? { model: slot.model } : {}),
    ...(slot.model_provider !== undefined ? { model_provider: slot.model_provider } : {}),
    ...(slot.reasoning_effort !== undefined ? { reasoning_effort: slot.reasoning_effort } : {}),
    ...(slot.max_instances !== undefined ? { max_instances: slot.max_instances } : {}),
    display_label: slot.display_label,
  };
}

function mergePendingMainTurnSlots(
  existing: readonly ConversationTurnSwarmSlot[],
  incoming: readonly ConversationTurnSwarmSlot[],
): ConversationTurnSwarmSlot[] {
  const keyOf = (s: ConversationTurnSwarmSlot): string =>
    `${s.agent_profile_id}|${s.provider}|${s.model ?? ''}|${s.model_provider ?? ''}|${s.reasoning_effort ?? ''}|${s.display_label}`;
  const seen = new Set<string>();
  const merged: ConversationTurnSwarmSlot[] = [];
  for (const slot of existing) {
    const key = keyOf(slot);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(slot);
  }
  for (const slot of incoming) {
    const key = keyOf(slot);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(slot);
  }
  return merged;
}

/**
 * Coordinator-side Swarm orchestration service (Batch A + Batch B:
 * cross-vendor persistent runtime closure, Two-Tier native fork / Structured Handoff Pack,
 * DSH atomic self-handoff reincarnation, `<host_attested_evidence>` truth separation,
 * unbounded cursor-paginated `swarm_inspect_evidence`, and `priority='urgent'` two-track delivery).
 */
export class SwarmService {
  readonly db: DatabaseSync;
  readonly store: SwarmStore;
  readonly router: SwarmBoardRouter;
  readonly ports: SwarmServicePorts;
  readonly quotaTracker: SwarmQuotaCooldownTracker;
  private assistantOutputs: AssistantOutputStore | null = null;
  private wakeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private wakeOrigin = new Map<string, string | null>();
  private turnPostCount = new Map<string, number>();
  private inFlightTurns = new Set<string>();
  private sessionToConversation = new Map<string, string>();
  private readonly activeSessionToMember = new Map<string, { swarmId: string; memberName: string }>();
  private authorizedForks = new Map<string, string>();
  private pendingTransfer = new Map<string, PendingContextTransfer>();
  private memberActivityMs = new Map<string, number>();
  // Track receipt identities alongside the exact text batch, not the board cursor:
  // a tool result can advance that cursor without creating a new main-chat turn.
  private pendingMainTurns = new Map<string, {
    text: string;
    interjectionIds: string[];
    // A later direct owner send is a new intent, not an automatic continuation.
    wakeInterjectionId?: string;
  }>();
  private readonly pendingMainTurnAttachments = new Map<string, Array<{ artifact_id: string }>>();
  private readonly pendingMainTurnSlots = new Map<string, ConversationTurnSwarmSlot[]>();
  private pendingMainTurnTitleHint = new Map<string, string>();
  private pendingMainTurnSessionId = new Map<string, string>();
  private hostParentSessionBySwarm = new Map<string, string>();
  private pendingWatchdogNudge = new Map<string, string>();
  private mainAttachedSessions = new Set<string>();
  private shuttingDownSwarms = new Set<string>();
  private deferredUncountedWakes = new Set<string>();
  private resumedSessions = new Set<string>();
  private coldFallbackAttempted = new Set<string>();
  private targetedRetryAllowed = new Set<string>();
  private busyRetryCount = new Map<string, number>();
  // Consecutive usage limits without progress, so a wrong reset time cannot cause a retry loop.
  private usageLimitHits = new Map<string, number>();
  // checkout_id -> snapshot base commit, or null when the base is in primary history.
  private worktreeSnapshotBases = new Map<string, string | null>();
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private nowMs: () => number;
  private closed = false;

  constructor(db: DatabaseSync, store: SwarmStore, ports: SwarmServicePorts) {
    this.db = db;
    this.store = store;
    this.router = new SwarmBoardRouter(store);
    this.ports = ports;
    this.nowMs = ports.nowMs ?? (() => Date.now());
    this.quotaTracker = new SwarmQuotaCooldownTracker({ nowMs: this.nowMs });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS swarm_member_sessions (
        session_id TEXT PRIMARY KEY,
        swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL,
        member_name TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        grant_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        board_seq_at_settle INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS swarm_member_sessions_member
        ON swarm_member_sessions(swarm_id, member_name, created_at DESC);
      CREATE TABLE IF NOT EXISTS swarm_member_landed_trees (
        swarm_id TEXT NOT NULL REFERENCES swarms(id) ON DELETE CASCADE,
        member_name TEXT NOT NULL,
        checkout_id TEXT NOT NULL,
        landed_tree_oid TEXT NOT NULL,
        landing_id TEXT NOT NULL,
        landed_at TEXT NOT NULL,
        PRIMARY KEY (swarm_id, member_name)
      );
    `);
    try {
      const hasSessionEvents = this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_events'")
        .get();
      if (hasSessionEvents) {
        this.assistantOutputs = new AssistantOutputStore(this.db);
      }
    } catch {
      this.assistantOutputs = null;
    }
  }

  /** Resolves persistent resident runtime key for Sessions.conversationForSession. */
  conversationForSession(sessionId: string): string | null {
    const cached = this.sessionToConversation.get(sessionId);
    if (cached) return cached;
    try {
      const row = this.db
        .prepare('SELECT conversation_id FROM swarm_member_sessions WHERE session_id = ?')
        .get(sessionId) as { conversation_id?: unknown } | undefined;
      if (typeof row?.conversation_id === 'string' && row.conversation_id) {
        this.sessionToConversation.set(sessionId, row.conversation_id);
        return row.conversation_id;
      }
    } catch {
      /* Ignore lookup error on closed DB. */
    }
    return null;
  }

  /** Authorizes Swarm parent -> child Tier-1 native forks in Sessions.create. */
  isAuthorizedFork(targetSessionId: string, sourceSessionId: string): boolean {
    return this.authorizedForks.get(targetSessionId) === sourceSessionId;
  }

  /**
   * Returns the open (non-paused, non-closed, non-shutting-down) Swarm bound to
   * `hostConversationId` for seamless main-chat follow-up routing (Option A).
   */
  findOpenSwarmForConversation(conversationId: string): SwarmRecord | null {
    try {
      const swarm = this.store.getSwarmByConversation(conversationId);
      if (!swarm) return null;
      if (this.shuttingDownSwarms.has(swarm.id)) return null;
      if (swarm.status !== 'active' && swarm.status !== 'needs_attention') return null;
      return swarm;
    } catch {
      return null;
    }
  }

  /** Permission-derived launch choices of a member's next turn. */
  private memberTurnControls(swarm: SwarmRecord, member: SwarmMemberRecord) {
    const hostPermissionMode = this.readHostConversationPermissionMode(
      swarm.project_id,
      swarm.host_conversation_id,
    );
    const effectivePermission: SwarmPermission =
      hostPermissionMode === 'read_only' ? 'read_only' : member.permission;
    const permissionMode: PermissionMode =
      effectivePermission === 'read_only'
        ? 'read_only'
        : hostPermissionMode === 'full_access' ||
            hostPermissionMode === 'auto' ||
            hostPermissionMode === 'ask'
          ? hostPermissionMode
          : 'ask';
    const mcpOnlyNativeTools =
      member.role === 'worker' &&
      effectivePermission === 'workspace_full' &&
      permissionMode !== 'full_access';
    const swarmControls = buildSwarmRuntimeControls(member, { mcpOnlyNativeTools });
    const nativeControls = clampSwarmNativeControls(
      member.provider,
      defaultNativeControls(member.provider, permissionMode),
      swarmControls,
      effectivePermission,
    );
    const hostAllowsExternalRead =
      hostPermissionMode === 'full_access' ||
      hostPermissionMode === 'auto' ||
      hostPermissionMode === 'ask';
    const effectiveAllowExternalRead =
      member.role === 'worker' &&
      effectivePermission === 'read_only' &&
      Boolean(member.allow_external_read) &&
      hostAllowsExternalRead;
    const rawTaskGrant =
      member.role === 'worker' ? normalizeSwarmTaskReadGrant(member.task_read_grant) : null;
    const activeTaskGrant =
      rawTaskGrant &&
      (!rawTaskGrant.workstream_id ||
        swarm.overview.workstreams.some(
          (ws) =>
            ws.id === rawTaskGrant.workstream_id &&
            !SWARM_TERMINAL_WORKSTREAM_STATUSES.has(ws.status),
        ))
        ? rawTaskGrant
        : null;
    const workerJailedForFiles = isSwarmWorkerWorkspaceJailed(
      { role: member.role, permission: effectivePermission },
      hostPermissionMode,
    );
    const effectiveExternalReadDirs =
      member.role === 'worker' &&
      hostAllowsExternalRead &&
      !effectiveAllowExternalRead &&
      workerJailedForFiles &&
      activeTaskGrant?.external_read_dirs?.length
        ? [...activeTaskGrant.external_read_dirs]
        : undefined;
    const hostWebEnabled = this.readHostConversationWebEnabled(
      swarm.project_id,
      swarm.host_conversation_id,
    );
    const effectivePublicWebRead =
      member.role === 'worker' && hostWebEnabled && activeTaskGrant?.public_web_read
        ? {
            ...(activeTaskGrant.public_web_origins?.length
              ? { allowed_origins: [...activeTaskGrant.public_web_origins] }
              : {}),
          }
        : undefined;
    return {
      hostPermissionMode,
      effectivePermission,
      permissionMode,
      effectiveAllowExternalRead,
      effectiveExternalReadDirs,
      effectivePublicWebRead,
      swarmControls,
      nativeControls,
    };
  }

  private readHostConversationWebEnabled(projectId: string, conversationId: string): boolean {
    try {
      const row = this.db
        .prepare(
          `SELECT enabled, web_enabled FROM task_browser_settings
           WHERE project_id = ? AND kind = 'conversation' AND target_id = ?`,
        )
        .get(projectId, conversationId) as
        | { enabled?: unknown; web_enabled?: unknown }
        | undefined;
      if (!row) return true;
      return Boolean(row.enabled) && Boolean(row.web_enabled);
    } catch {
      return true;
    }
  }

  private closeWorkerSessionBrowsersQuietly(projectId: string, sessionId: string | null | undefined): void {
    if (!sessionId) return;
    try {
      void Promise.resolve(this.ports.closeSessionBrowsers?.(projectId, sessionId)).catch(() => {});
    } catch {
      /* Browser cleanup must never disrupt turn settlement. */
    }
  }

  private reclaimTaskReadGrantIfFinished(swarmId: string, memberName: string): void {
    try {
      const current = this.store.getMember(swarmId, memberName);
      if (current.role !== 'worker' || !current.task_read_grant) return;
      const boundWsId = current.task_read_grant.workstream_id;
      if (boundWsId) {
        const currentSwarm = this.store.getSwarm(swarmId);
        const ws = currentSwarm.overview.workstreams.find((item) => item.id === boundWsId);
        if (ws && !SWARM_TERMINAL_WORKSTREAM_STATUSES.has(ws.status)) {
          return;
        }
      }
      this.store.updateMemberState(swarmId, memberName, { task_read_grant: null });
    } catch {
      /* Non-fatal if member or swarm was removed concurrently. */
    }
  }

  private validateAndBuildTaskReadGrant(
    swarm: SwarmRecord,
    caller: SwarmMemberRecord,
    input: {
      external_read_dirs?: string[];
      public_web_read?: boolean;
      public_web_origins?: string[];
      task_workstream_id?: string;
      revoke_task_read_grant?: boolean;
    },
    liveHostMode: SwarmHostPermissionMode | null,
  ): { requested: boolean; revoke: boolean; grant: SwarmTaskReadGrant | null } {
    const hasGrantFields =
      input.external_read_dirs !== undefined ||
      input.public_web_read !== undefined ||
      input.public_web_origins !== undefined ||
      input.task_workstream_id !== undefined;
    const revoke = input.revoke_task_read_grant === true;
    if (!hasGrantFields && input.revoke_task_read_grant === undefined) {
      return { requested: false, revoke: false, grant: null };
    }
    if (caller.role !== 'coordinator' || caller.depth !== 0) {
      fail(
        'SCOPE_DENIED',
        'Only @coordinator can grant or revoke per-task read-only access (external_read_dirs / public_web_read).',
      );
    }
    if (revoke && hasGrantFields) {
      fail(
        'INVALID_REQUEST',
        'revoke_task_read_grant cannot be combined with external_read_dirs, public_web_read, or public_web_origins in the same call.',
      );
    }
    if (revoke) {
      return { requested: true, revoke: true, grant: null };
    }
    if (input.external_read_dirs?.length) {
      for (const dir of input.external_read_dirs) {
        if (
          (!path.win32.isAbsolute(dir) && !path.posix.isAbsolute(dir)) ||
          /[\x00-\x1f]/.test(dir)
        ) {
          fail(
            'INVALID_REQUEST',
            `external_read_dirs entry "${dir}" must be an absolute directory path on the execution node.`,
          );
        }
      }
      if (
        liveHostMode !== 'full_access' &&
        liveHostMode !== 'auto' &&
        liveHostMode !== 'ask'
      ) {
        fail(
          'SCOPE_DENIED',
          'external_read_dirs requires the host conversation to allow external reads (ask, auto, or full_access).',
        );
      }
    }
    if (input.public_web_read === true || input.public_web_origins?.length) {
      if (!this.readHostConversationWebEnabled(swarm.project_id, swarm.host_conversation_id)) {
        fail(
          'SCOPE_DENIED',
          'public_web_read requires task browser public web access to be enabled on the host conversation.',
        );
      }
    }
    if (input.task_workstream_id !== undefined) {
      const ws = swarm.overview.workstreams.find((item) => item.id === input.task_workstream_id);
      if (!ws || SWARM_TERMINAL_WORKSTREAM_STATUSES.has(ws.status)) {
        fail(
          'INVALID_REQUEST',
          `task_workstream_id "${input.task_workstream_id}" must reference an open (non-terminal) workstream on the Swarm Overview.`,
        );
      }
    }
    const normalized = normalizeSwarmTaskReadGrant({
      external_read_dirs: input.external_read_dirs,
      public_web_read: input.public_web_read,
      public_web_origins: input.public_web_origins,
      ...(input.task_workstream_id !== undefined ? { workstream_id: input.task_workstream_id } : {}),
    });
    return { requested: true, revoke: false, grant: normalized };
  }

  /**
   * How the next main-chat message will launch while its Swarm is open, or null when it is an
   * ordinary send. Read-only: speculative startup uses it to prepare the same configuration.
   */
  mainChatLaunch(conversationId: string): {
    swarm_controls: SwarmRuntimeControls;
    native_controls?: NativeControls;
    runtime_options: InferenceOptions;
  } | null {
    const swarm = this.findOpenSwarmForConversation(conversationId);
    if (!swarm) return null;
    const member = this.store.getMember(swarm.id, SWARM_COORDINATOR_NAME);
    const { swarmControls, nativeControls } = this.memberTurnControls(swarm, member);
    return {
      swarm_controls: swarmControls,
      ...(nativeControls ? { native_controls: nativeControls } : {}),
      runtime_options: memberRuntimeOptions(
        member,
        this.ports.profiles.get(member.agent_profile_id),
        this.ports.resolveHostConversationContext?.(conversationId)?.runtime_options,
      ),
    };
  }

  /**
   * Cancels all active, queued, or spawning members (coordinator + workers) in a non-closed
   * Swarm bound to `conversationId` when the owner clicks Stop in the main conversation.
   */
  cancelActiveMembersForConversation(conversationId: string, reason: string): number {
    let swarm: SwarmRecord | null = null;
    try {
      swarm = this.store.getSwarmByConversation(conversationId);
    } catch {
      return 0;
    }
    if (
      !swarm ||
      this.shuttingDownSwarms.has(swarm.id) ||
      swarm.status === 'completed' ||
      swarm.status === 'cancelled' ||
      swarm.status === 'shutdown'
    ) {
      return 0;
    }
    this.pendingMainTurns.delete(swarm.id);
    this.pendingMainTurnAttachments.delete(swarm.id);
    this.pendingMainTurnSlots.delete(swarm.id);
    this.pendingMainTurnTitleHint.delete(swarm.id);
    this.pendingMainTurnSessionId.delete(swarm.id);
    let cancelledCount = 0;
    for (const member of this.store.listMembers(swarm.id)) {
      if (member.member_state === 'killed' || member.member_state === 'killing') continue;
      const key = this.memberKey(swarm.id, member.name);
      const isActiveOrPending =
        member.member_state === 'spawning' ||
        member.member_state === 'queued' ||
        member.member_state === 'working' ||
        member.active_session_id !== null ||
        this.wakeTimers.has(key) ||
        this.pendingWatchdogNudge.has(key);
      if (!isActiveOrPending) continue;
      this.executeMemberCancel(swarm, null, {
        target_name: member.name,
        reason,
      });
      cancelledCount++;
    }
    return cancelledCount;
  }

  /**
   * The main chat's latest session when it is newer than the coordinator's last turn, i.e. the
   * owner kept chatting while the Swarm was paused. Resuming the coordinator's own
   * session would leave those turns out of its context.
   */
  private newerHostSession(
    swarm: SwarmRecord,
    member: SwarmMemberRecord,
    lastSettled: { session_id: string } | null,
  ): string | null {
    if (member.role !== 'coordinator' || !lastSettled) return null;
    const latest = this.ports.resolveHostConversationContext?.(
      swarm.host_conversation_id,
    )?.last_session_id;
    if (!latest || latest === lastSettled.session_id) return null;
    try {
      const newer = this.db
        .prepare(
          `SELECT 1 FROM agent_sessions host, swarm_member_sessions own
           WHERE host.id = ? AND own.session_id = ? AND host.created_at > own.created_at
             AND NOT EXISTS (SELECT 1 FROM swarm_member_sessions WHERE session_id = host.id)`,
        )
        .get(latest, lastSettled.session_id);
      return newer ? latest : null;
    } catch {
      return null; // agent_sessions may be absent in isolated unit-test DBs.
    }
  }

  private isHostSessionResumable(
    sessionId: string,
    swarm: SwarmRecord,
    member: SwarmMemberRecord,
  ): boolean {
    if (this.ports.sessions.live?.has(sessionId)) return false;
    try {
      const row = this.db
        .prepare(
          `SELECT id, project_id, node_id, provider, status, native_session_id,
                  runtime_directory, agent_profile_json
           FROM agent_sessions WHERE id = ?`,
        )
        .get(sessionId) as
        | {
            id?: unknown;
            project_id?: unknown;
            node_id?: unknown;
            provider?: unknown;
            status?: unknown;
            native_session_id?: unknown;
            runtime_directory?: unknown;
            agent_profile_json?: unknown;
          }
        | undefined;
      if (!row) return false;
      if (typeof row.native_session_id !== 'string' || !row.native_session_id) return false;
      if (typeof row.runtime_directory !== 'string' || !row.runtime_directory) return false;
      if (!['succeeded', 'failed', 'cancelled'].includes(String(row.status))) return false;
      if (String(row.project_id) !== swarm.project_id) return false;
      if (String(row.provider) !== member.provider) return false;
      if (String(row.node_id) !== member.node_id) return false;
      if (typeof row.agent_profile_json === 'string' && row.agent_profile_json) {
        const parsed = JSON.parse(row.agent_profile_json) as { profile_id?: unknown };
        if (parsed.profile_id !== member.agent_profile_id) return false;
      } else {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private isSessionIdUnused(sessionId: string): boolean {
    try {
      if (
        this.db.prepare('SELECT 1 FROM swarm_member_sessions WHERE session_id = ?').get(sessionId)
      ) {
        return false;
      }
    } catch {
      /* Table check non-fatal. */
    }
    try {
      if (this.db.prepare('SELECT 1 FROM conversation_turns WHERE id = ?').get(sessionId)) {
        return false;
      }
    } catch {
      /* conversation_turns may not exist in isolated unit-test DBs. */
    }
    try {
      if (this.db.prepare('SELECT 1 FROM agent_sessions WHERE id = ?').get(sessionId)) {
        return false;
      }
    } catch {
      /* agent_sessions may not exist in isolated unit-test DBs. */
    }
    return true;
  }

  private nextTransientBusyRetryDelayMs(
    swarmId: string,
    key: string,
    errObj: { code: string; message: string },
  ): number | null {
    if (errObj.code !== 'BUSY' || this.closed) return null;
    try {
      const swarm = this.store.getSwarm(swarmId);
      if (swarm.status !== 'active' && swarm.status !== 'needs_attention') return null;
    } catch {
      return null;
    }
    const attempts = (this.busyRetryCount.get(key) ?? 0) + 1;
    if (attempts > 5) {
      this.busyRetryCount.delete(key);
      return null;
    }
    this.busyRetryCount.set(key, attempts);
    const delays = [1500, 3000, 5000, 5000, 5000];
    return delays[attempts - 1] ?? 5000;
  }

  private memberKey(swarmId: string, memberName: string): string {
    return swarmId + ':' + memberName;
  }

  private emit(kind: string, payload: Record<string, unknown>): void {
    try {
      this.ports.event?.(kind, payload);
    } catch {
      /* Durable swarm state never fails because an observer threw. */
    }
  }

  private updateMemberStateAndEmit(
    swarmId: string,
    memberName: string,
    patch: Parameters<SwarmStore['updateMemberState']>[2],
    projectId?: string,
  ): SwarmMemberRecord {
    const prev = this.store.getMember(swarmId, memberName);
    const updated = this.store.updateMemberState(swarmId, memberName, patch);
    if (
      prev.member_state !== updated.member_state ||
      prev.runtime_state !== updated.runtime_state
    ) {
      let pid = projectId;
      if (!pid) {
        try {
          pid = this.store.getSwarm(swarmId).project_id;
        } catch {
          pid = undefined;
        }
      }
      this.emit('swarm.member.state_changed', {
        swarm_id: swarmId,
        ...(pid ? { project_id: pid } : {}),
        member_name: memberName,
        previous_member_state: prev.member_state,
        member_state: updated.member_state,
        previous_runtime_state: prev.runtime_state,
        runtime_state: updated.runtime_state,
        active_session_id: updated.active_session_id,
      });
    }
    if (
      memberName === SWARM_COORDINATOR_NAME &&
      updated.member_state !== 'working' &&
      (swarmUsageLimitWait(prev.last_error) || swarmUsageLimitWait(updated.last_error))
    ) {
      this.notifyUsageLimitWaitChanged(swarmId);
    }
    return updated;
  }

  private notifyUsageLimitWaitChanged(swarmId: string): void {
    try {
      this.ports.onUsageLimitWaitChanged?.(this.store.getSwarm(swarmId).host_conversation_id);
    } catch {
      /* Durable swarm state never fails because an observer threw. */
    }
  }

  private usageLimitAutoContinueEnabled(): boolean {
    return this.ports.isUsageLimitAutoContinueEnabled?.() ?? true;
  }

  private addUsageLimitResumeNote(key: string): void {
    if (!this.pendingWatchdogNudge.has(key)) this.pendingWatchdogNudge.set(key, USAGE_LIMIT_RESUME_NOTE);
  }

  /**
   * Queue a usage-limited member until its provider quota resets. The wait lives in
   * `last_error`, so it survives a restart. `not_applicable` leaves the ordinary failure
   * path in charge: unknown reset time, or the owner turned auto-continue off.
   */
  private waitForUsageLimitReset(
    swarmId: string,
    memberName: string,
    sessionId: string,
    wakeOrigin: string | null,
    errObj: NonNullable<SwarmTurnSettlement['error']>,
    options: { worked: boolean; native_session_id?: string },
  ): 'waiting' | 'chain_limited' | 'not_applicable' {
    if (!isUsageLimitError(errObj) || !this.usageLimitAutoContinueEnabled()) return 'not_applicable';
    const now = this.nowMs();
    const resetsAtMs = Date.parse(sanitizeUsageLimitMeta(errObj.usage_limit, now)?.resets_at ?? '');
    if (!Number.isFinite(resetsAtMs)) return 'not_applicable';
    const key = this.memberKey(swarmId, memberName);
    const hits = options.worked ? 1 : (this.usageLimitHits.get(key) ?? 0) + 1;
    this.usageLimitHits.set(key, hits);
    if (hits > USAGE_LIMIT_MAX_CHAIN) return 'chain_limited';
    const backoffMs = hits > 1 ? USAGE_LIMIT_REPEAT_BACKOFF_MS * 2 ** (hits - 2) : 0;
    const resumeAtMs = Math.max(resetsAtMs + USAGE_LIMIT_GRACE_MS, now + Math.max(USAGE_LIMIT_GRACE_MS, backoffMs));
    const resumeAt = new Date(resumeAtMs).toISOString();

    const swarm = this.store.getSwarm(swarmId);
    const current = this.store.getMember(swarmId, memberName);
    this.updateMemberStateAndEmit(
      swarmId,
      memberName,
      {
        // Unread messages stay unread, as after any other quota hit.
        ...(current.pending_wake_seq <= current.delivered_seq && current.delivered_seq > current.acked_seq
          ? { delivered_seq: Math.max(0, current.acked_seq) }
          : {}),
        member_state: 'queued',
        runtime_state: 'cold',
        active_session_id: null,
        active_grant_id: null,
        last_error: {
          ...errObj,
          usage_limit_wait: { source_session_id: sessionId, resume_at: resumeAt, worked: options.worked },
        },
        ...(options.native_session_id ? { native_session_id: options.native_session_id } : {}),
      },
      swarm.project_id,
    );
    this.emit('swarm.usage_limit.waiting', {
      swarm_id: swarmId,
      project_id: swarm.project_id,
      member_name: memberName,
      resume_at: resumeAt,
      consecutive_hits: hits,
    });
    this.clearWakeTimer(swarmId, memberName);
    this.scheduleWake(swarmId, memberName, wakeOrigin, resumeAtMs - now);
    return 'waiting';
  }

  /** Let a waiting member run now: the owner wrote to it, retried it, or switched its model. */
  private releaseUsageLimitWait(swarmId: string, memberName: string): boolean {
    const member = this.store.getMember(swarmId, memberName);
    const wait = swarmUsageLimitWait(member.last_error);
    if (!wait?.resume_at || member.member_state !== 'queued') return false;
    const key = this.memberKey(swarmId, memberName);
    this.usageLimitHits.delete(key);
    this.addUsageLimitResumeNote(key);
    this.updateMemberStateAndEmit(swarmId, memberName, {
      last_error: { ...member.last_error, usage_limit_wait: { ...wait, resume_at: null } },
    });
    return true;
  }

  /** End a wait without continuing. The member shows as failed and can be retried. */
  private stopUsageLimitWait(swarm: SwarmRecord, member: SwarmMemberRecord): void {
    const wait = swarmUsageLimitWait(member.last_error);
    if (!wait) return;
    this.clearWakeTimer(swarm.id, member.name);
    this.pendingWatchdogNudge.delete(this.memberKey(swarm.id, member.name));
    this.updateMemberStateAndEmit(
      swarm.id,
      member.name,
      {
        member_state: 'failed',
        last_error: {
          ...member.last_error,
          usage_limit_wait: { source_session_id: wait.source_session_id, resume_at: null, worked: wait.worked },
        },
      },
      swarm.project_id,
    );
    this.reclaimTaskReadGrantIfFinished(swarm.id, member.name);
    this.reportWorkerFailure(swarm.id, member.name, wait.worked);
  }

  /**
   * Re-arm waits whose timer is gone (restart, or the Swarm was paused meanwhile) and end
   * them when the owner has turned auto-continue off.
   */
  reconcileUsageLimitWaits(): void {
    if (this.closed) return;
    const enabled = this.usageLimitAutoContinueEnabled();
    for (const swarm of this.store.listSwarms()) {
      if (swarm.status !== 'active') continue;
      for (const member of this.store.listMembers(swarm.id)) {
        const wait = swarmUsageLimitWait(member.last_error);
        if (!wait || member.member_state !== 'queued') continue;
        const key = this.memberKey(swarm.id, member.name);
        if (this.inFlightTurns.has(key)) continue;
        if (wait.resume_at && !enabled) {
          this.stopUsageLimitWait(swarm, member);
          continue;
        }
        if (this.wakeTimers.has(key)) continue;
        try {
          this.ports.host(swarm.project_id);
        } catch {
          break; // The project is not open yet.
        }
        this.addUsageLimitResumeNote(key);
        this.scheduleWake(
          swarm.id,
          member.name,
          this.wakeOrigin.get(key) ?? null,
          Math.max(0, (swarmMemberResumeAtMs(member) ?? 0) - this.nowMs()),
        );
      }
    }
  }

  /** Recovery of the main chat's coordinator while this Swarm, not the conversation, owns it. */
  usageLimitWaitForConversation(conversationId: string): SwarmConversationUsageLimitWait | null {
    if (this.closed) return null;
    try {
      const swarm = this.store.getSwarmByConversation(conversationId);
      if (!swarm || !['active', 'needs_attention', 'paused'].includes(swarm.status)) return null;
      const member = this.store.getMember(swarm.id, SWARM_COORDINATOR_NAME);
      const wait = swarmUsageLimitWait(member.last_error);
      if (!wait) return null;
      const chainLimited = member.member_state === 'failed' && wait.chain_limited === true;
      if (member.member_state !== 'queued' && !chainLimited) return null;
      const usageLimit = sanitizeUsageLimitMeta(member.last_error?.usage_limit, this.nowMs());
      const message = member.last_error?.message;
      return {
        source_session_id: wait.source_session_id,
        provider: member.provider,
        window: usageLimit?.window ?? null,
        resets_at: usageLimit?.resets_at ?? null,
        resume_at: wait.resume_at,
        paused: swarm.status === 'paused',
        chain_limited: chainLimited,
        error_message: usageLimit?.detail ?? (typeof message === 'string' ? message : null),
      };
    } catch {
      return null;
    }
  }

  /** Conversations whose coordinator may be in `usageLimitWaitForConversation`, for list views. */
  usageLimitWaitConversationIds(): string[] {
    if (this.closed) return [];
    return this.db
      .prepare(
        `SELECT s.host_conversation_id AS id FROM swarm_members m JOIN swarms s ON s.id = m.swarm_id
         WHERE m.name = ? AND m.member_state IN ('queued', 'failed')
           AND s.status IN ('active', 'needs_attention', 'paused')
           AND m.last_error_json LIKE '%"usage_limit_wait"%'`,
      )
      .all(SWARM_COORDINATOR_NAME)
      .map((row) => String(row.id));
  }

  /** Owner chose not to continue the coordinator automatically. */
  cancelUsageLimitWait(conversationId: string): void {
    if (!this.usageLimitWaitForConversation(conversationId)) return;
    const swarm = this.store.getSwarmByConversation(conversationId);
    if (swarm) this.stopUsageLimitWait(swarm, this.store.getMember(swarm.id, SWARM_COORDINATOR_NAME));
  }

  private async executeMemberKill(
    swarm: SwarmRecord,
    callerName: string | null,
    params: {
      target_name: string;
      idempotency_key: string;
      worktree_action: SwarmWorktreeAction;
      /**
       * Optional synchronous safety re-check executed immediately AFTER awaiting
       * `computeHasUnlandedChanges` and BEFORE `store.killMember`. Returning a
       * non-null reason aborts the kill cleanly without mutating state.
       */
      beforeKillCheck?: () => string | null;
    },
  ): Promise<{
    replayed: boolean;
    skipped_reason?: string;
    killed: ReturnType<SwarmStore['killMember']> | null;
    worktree_cleanup: {
      removed: boolean;
      preserved: boolean;
      warning: string | null;
    } | null;
  }> {
    const target = this.store.getMember(swarm.id, params.target_name);
    if (callerName !== null && !this.store.canManage(callerName)) {
      fail(
        'SCOPE_DENIED',
        `Member "${callerName}" is not authorized to kill "${target.name}".`,
      );
    }
    const prevMemberState = target.member_state;
    const prevRuntimeState = target.runtime_state;
    const hasUnlanded = await this.computeHasUnlandedChanges(swarm, target);
    if (params.beforeKillCheck) {
      const skipReason = params.beforeKillCheck();
      if (skipReason) {
        return {
          replayed: false,
          skipped_reason: skipReason,
          killed: null,
          worktree_cleanup: null,
        };
      }
    }
    const killed = this.store.killMember(swarm.id, callerName, target.name, {
      idempotency_key: params.idempotency_key,
      worktree_action: params.worktree_action,
      has_unlanded_changes: hasUnlanded,
    });
    this.clearWakeTimer(swarm.id, target.name);
    const targetKey = this.memberKey(swarm.id, target.name);
    this.pendingTransfer.delete(targetKey);
    this.coldFallbackAttempted.delete(targetKey);
    this.targetedRetryAllowed.delete(targetKey);
    this.busyRetryCount.delete(targetKey);
    if (target.active_session_id) {
      this.closeWorkerSessionBrowsersQuietly(swarm.project_id, target.active_session_id);
      this.cancelActiveSessionQuietly(swarm.project_id, target);
    }
    if (target.role === 'worker' && target.conversation_id !== swarm.host_conversation_id) {
      await this.ports.sessions.conversationRuntimes
        ?.closeConversation?.(target.conversation_id)
        .catch(() => {});
    }
    if (target.ephemeral_dsh_home) {
      await cleanupEphemeralDshHome(target.ephemeral_dsh_home).catch(() => {});
    }
    let worktreeCleanup: {
      removed: boolean;
      preserved: boolean;
      warning: string | null;
    } | null = null;
    if (!killed.replayed && target.workspace_mode === 'worktree') {
      worktreeCleanup = await this.cleanupMemberWorktree(
        swarm.project_id,
        target.checkout_id,
        params.worktree_action,
      );
    }
    if (!killed.replayed) {
      if (
        prevMemberState !== killed.member.member_state ||
        prevRuntimeState !== killed.member.runtime_state
      ) {
        this.emit('swarm.member.state_changed', {
          swarm_id: swarm.id,
          project_id: swarm.project_id,
          member_name: target.name,
          previous_member_state: prevMemberState,
          member_state: killed.member.member_state,
          previous_runtime_state: prevRuntimeState,
          runtime_state: killed.member.runtime_state,
          active_session_id: killed.member.active_session_id,
        });
      }
      this.emit('swarm.member.killed', {
        swarm_id: swarm.id,
        project_id: swarm.project_id,
        caller: callerName ?? 'owner',
        target: target.name,
        worktree_action: params.worktree_action,
        ...(worktreeCleanup ? { worktree_cleanup: worktreeCleanup } : {}),
      });
    }
    return {
      replayed: killed.replayed,
      killed,
      worktree_cleanup: worktreeCleanup,
    };
  }

  private executeMemberCancel(
    swarm: SwarmRecord,
    callerName: string | null,
    params: {
      target_name: string;
      expected_session_id?: string;
      reason: string;
    },
  ): {
    target_name: string;
    cancelled_active_session: boolean;
    session_mismatch?: boolean;
    reason: string;
  } {
    const target = this.store.getMember(swarm.id, params.target_name);
    if (callerName !== null && !this.store.canManage(callerName)) {
      fail(
        'SCOPE_DENIED',
        `Member "${callerName}" is not authorized to cancel "${target.name}".`,
      );
    }
    if (
      params.expected_session_id !== undefined &&
      target.active_session_id !== params.expected_session_id
    ) {
      return {
        target_name: target.name,
        cancelled_active_session: false,
        session_mismatch: true,
        reason: params.reason,
      };
    }
    const key = this.memberKey(swarm.id, target.name);
    this.clearWakeTimer(swarm.id, target.name);
    this.wakeOrigin.delete(key);
    this.pendingWatchdogNudge.delete(key);
    this.deferredUncountedWakes.delete(key);
    this.coldFallbackAttempted.delete(key);
    this.targetedRetryAllowed.delete(key);
    this.busyRetryCount.delete(key);
    const cancelled = target.active_session_id
      ? (() => {
          this.closeWorkerSessionBrowsersQuietly(swarm.project_id, target.active_session_id);
          return this.cancelActiveSessionQuietly(swarm.project_id, target);
        })()
      : false;
    if (target.role === 'worker' && target.task_read_grant) {
      this.reclaimTaskReadGrantIfFinished(swarm.id, target.name);
    }
    if (target.member_state !== 'killed') {
      const consumeSeq = Math.max(target.delivered_seq, target.acked_seq, target.pending_wake_seq);
      if (consumeSeq > target.delivered_seq) {
        this.store.advanceDeliveredSeq(swarm.id, target.name, consumeSeq);
      }
      if (consumeSeq > target.acked_seq) {
        this.store.advanceAckedSeq(swarm.id, target.name, consumeSeq);
      }
    }
    if (
      target.member_state === 'spawning' ||
      target.member_state === 'queued' ||
      target.member_state === 'working' ||
      target.member_state === 'failed'
    ) {
      this.updateMemberStateAndEmit(
        swarm.id,
        target.name,
        {
          member_state: 'stopped',
          runtime_state: 'cold',
          active_session_id: null,
          active_grant_id: null,
          last_error: null,
        },
        swarm.project_id,
      );
    }
    this.emit('swarm.member.turn_cancelled', {
      swarm_id: swarm.id,
      project_id: swarm.project_id,
      caller: callerName ?? 'owner',
      target_name: target.name,
      cancelled_active_session: cancelled,
      reason: params.reason,
    });
    return {
      target_name: target.name,
      cancelled_active_session: cancelled,
      reason: params.reason,
    };
  }

  private hasPendingModelSwitch(swarmId: string, memberName: string): boolean {
    try {
      return this.store.getMember(swarmId, memberName).pending_model_switch !== null;
    } catch {
      return false;
    }
  }

  private async applyImmediateModelSwitch(
    swarm: SwarmRecord,
    target: SwarmMemberRecord,
    input: {
      model: string | null;
      model_provider?: string | null;
      reasoning_effort: string | null;
      reason: string;
      callerName: string | null;
      skipHostSync?: boolean;
    },
  ): Promise<{
    target_name: string;
    model: string | null;
    reasoning_effort: string | null;
    applied: 'immediate';
    pending_model_switch: null;
    context_continuity: 'handoff_reincarnated' | 'native_session_resumed';
    member_epoch?: number;
    reason?: string;
  }> {
    const nextModel = input.model;
    const nextModelProvider = input.model_provider;
    const nextReasoningEffort = input.reasoning_effort;
    // Usage limits belong to a model, so a member moved to another one no longer has to wait.
    const releaseWaitAfterSwitch = () => {
      const routeChanged =
        nextModel !== target.model ||
        (nextModelProvider !== undefined && nextModelProvider !== target.model_provider);
      if (routeChanged && this.releaseUsageLimitWait(swarm.id, target.name)) {
        this.scheduleWake(swarm.id, target.name, null, 0);
      }
    };
    if (target.provider === 'dsh') {
      const nextEpoch = target.member_epoch + 1;
      const nextDshHome = this.ephemeralDshHomePath(
        swarm.project_id,
        swarm.id,
        `${target.member_id}_e${nextEpoch}`,
      );
      const oldHome = target.ephemeral_dsh_home;
      const currentSwarm = this.store.getSwarm(swarm.id);
      const boardMsgs = this.store.readBoardMessages(swarm.id, { limit: 100 }).messages;
      const origBrief =
        boardMsgs.find(
          (m) =>
            (m.sender_name === null || m.sender_name === SWARM_COORDINATOR_NAME) &&
            m.kind === 'brief' &&
            m.mentions.includes(target.name),
        )?.body ??
        currentSwarm.goal ??
        'Continue assigned work.';
      const wsSnapshot = await this.getWorkspaceSnapshot(swarm.project_id, target.checkout_id);
      const selfHandoff = buildSelfHandoffPack({
        swarm_id: swarm.id,
        title: currentSwarm.title,
        goal: currentSwarm.goal,
        overview: currentSwarm.overview,
        member_name: target.name,
        member_role: target.role,
        member_permission: target.permission,
        member_workspace: target.workspace_mode,
        old_model: target.model,
        new_model: nextModel,
        old_reasoning_effort: target.reasoning_effort,
        new_reasoning_effort: nextReasoningEffort,
        member_epoch: nextEpoch,
        reason: input.reason,
        original_brief: origBrief,
        workspace_state: wsSnapshot,
        board_messages: boardMsgs,
        delivered_seq: target.delivered_seq,
        current_epoch: currentSwarm.epoch,
      });
      this.pendingTransfer.set(this.memberKey(swarm.id, target.name), {
        kind: 'self_handoff',
        prefix_xml: selfHandoff.text,
      });
      this.updateMemberStateAndEmit(
        swarm.id,
        target.name,
        {
          model: nextModel,
          ...(nextModelProvider !== undefined ? { model_provider: nextModelProvider } : {}),
          reasoning_effort: nextReasoningEffort,
          pending_model_switch: null,
          member_epoch: nextEpoch,
          ephemeral_dsh_home: nextDshHome,
          native_session_id: null,
          runtime_state: 'cold',
        },
        swarm.project_id,
      );
      if (oldHome) await cleanupEphemeralDshHome(oldHome).catch(() => {});
      if (target.role === 'coordinator' && !input.skipHostSync) {
        this.ports.syncCoordinatorRuntimeOptionsToHost?.(swarm.host_conversation_id, {
          model: nextModel,
          ...(nextModelProvider !== undefined ? { model_provider: nextModelProvider } : {}),
          reasoning_effort: nextReasoningEffort,
        });
      }
      this.emit('swarm.member.model_switched', {
        swarm_id: swarm.id,
        project_id: swarm.project_id,
        caller: input.callerName ?? 'owner',
        target_name: target.name,
        model: nextModel,
        reasoning_effort: nextReasoningEffort,
        context_continuity: 'handoff_reincarnated',
        member_epoch: nextEpoch,
      });
      releaseWaitAfterSwitch();
      return {
        target_name: target.name,
        model: nextModel,
        reasoning_effort: nextReasoningEffort,
        applied: 'immediate',
        pending_model_switch: null,
        context_continuity: 'handoff_reincarnated',
        member_epoch: nextEpoch,
        reason: 'dsh_model_pin_incompatible',
      };
    }
    this.updateMemberStateAndEmit(
      swarm.id,
      target.name,
      {
        model: nextModel,
        ...(nextModelProvider !== undefined ? { model_provider: nextModelProvider } : {}),
        reasoning_effort: nextReasoningEffort,
        pending_model_switch: null,
        runtime_state: 'cold',
      },
      swarm.project_id,
    );
    if (target.role === 'coordinator' && !input.skipHostSync) {
      this.ports.syncCoordinatorRuntimeOptionsToHost?.(swarm.host_conversation_id, {
        model: nextModel,
        ...(nextModelProvider !== undefined ? { model_provider: nextModelProvider } : {}),
        reasoning_effort: nextReasoningEffort,
      });
    }
    this.emit('swarm.member.model_switched', {
      swarm_id: swarm.id,
      project_id: swarm.project_id,
      caller: input.callerName ?? 'owner',
      target_name: target.name,
      model: nextModel,
      reasoning_effort: nextReasoningEffort,
      context_continuity: 'native_session_resumed',
    });
    releaseWaitAfterSwitch();
    return {
      target_name: target.name,
      model: nextModel,
      reasoning_effort: nextReasoningEffort,
      applied: 'immediate',
      pending_model_switch: null,
      context_continuity: 'native_session_resumed',
    };
  }

  private async applyPendingModelSwitchIfAny(swarmId: string, memberName: string): Promise<void> {
    let swarm: SwarmRecord;
    let member: SwarmMemberRecord;
    try {
      swarm = this.store.getSwarm(swarmId);
      member = this.store.getMember(swarmId, memberName);
    } catch {
      return;
    }
    const pending = member.pending_model_switch;
    if (!pending) return;
    if (
      member.member_state === 'working' ||
      member.member_state === 'killed' ||
      member.member_state === 'killing' ||
      member.member_state === 'unknown'
    ) {
      return;
    }
    await this.applyImmediateModelSwitch(swarm, member, {
      model: pending.model,
      ...(pending.model_provider !== undefined ? { model_provider: pending.model_provider } : {}),
      reasoning_effort: pending.reasoning_effort,
      reason: pending.reason,
      callerName: pending.requested_by === 'owner' ? null : pending.requested_by,
    });
  }

  async syncHostConversationRuntimeOptions(
    hostConversationId: string,
    runtimeOptions: {
      model?: string | null;
      model_provider?: string | null;
      reasoning_effort?: string | null;
    },
  ): Promise<void> {
    if (this.closed) return;
    let swarm: SwarmRecord | null = null;
    try {
      swarm = this.store.getSwarmByConversation(hostConversationId);
    } catch {
      return;
    }
    if (
      !swarm ||
      (swarm.status !== 'active' &&
        swarm.status !== 'paused' &&
        swarm.status !== 'needs_attention')
    ) {
      return;
    }
    let coordinator: SwarmMemberRecord;
    try {
      coordinator = this.store.getMember(swarm.id, SWARM_COORDINATOR_NAME);
    } catch {
      return;
    }
    if (
      coordinator.member_state === 'killed' ||
      coordinator.member_state === 'killing' ||
      coordinator.member_state === 'unknown'
    ) {
      return;
    }
    const profile = this.ports.profiles.get(coordinator.agent_profile_id);
    const nextModel = runtimeOptions.model ?? profile.model ?? null;
    const nextModelProvider =
      coordinator.provider === 'dsh'
        ? (runtimeOptions.model_provider ?? profile.model_provider ?? null)
        : null;
    const nextReasoningEffort = runtimeOptions.reasoning_effort ?? null;
    const currentEffective = coordinator.pending_model_switch
      ? {
          model: coordinator.pending_model_switch.model ?? profile.model ?? null,
          model_provider:
            coordinator.provider === 'dsh'
              ? (coordinator.pending_model_switch.model_provider ??
                coordinator.model_provider ??
                profile.model_provider ??
                null)
              : null,
          reasoning_effort: coordinator.pending_model_switch.reasoning_effort ?? null,
        }
      : {
          model: coordinator.model ?? profile.model ?? null,
          model_provider:
            coordinator.provider === 'dsh'
              ? (coordinator.model_provider ?? profile.model_provider ?? null)
              : null,
          reasoning_effort: coordinator.reasoning_effort ?? null,
        };
    if (
      currentEffective.model === nextModel &&
      currentEffective.model_provider === nextModelProvider &&
      currentEffective.reasoning_effort === nextReasoningEffort
    ) {
      return;
    }
    await this.executeMemberSwitchModel(swarm, null, {
      target_name: SWARM_COORDINATOR_NAME,
      model: nextModel,
      ...(coordinator.provider === 'dsh' ? { model_provider: nextModelProvider } : {}),
      reasoning_effort: nextReasoningEffort,
      reason: 'Synced from host conversation toolbar.',
      skipHostSync: true,
    });
  }

  private hostPermissionRank(mode: SwarmHostPermissionMode | null, role: 'prev' | 'next'): number {
    if (mode === 'full_access') return 3;
    if (mode === 'auto') return 2;
    if (mode === 'ask') return 1;
    if (mode === 'read_only') return 0;
    // Unknown previous mode is treated as highest (fail-closed: narrowing still revokes).
    // Unknown next mode falls back to 'ask' (rank 1) matching memberTurnControls.
    return role === 'prev' ? 4 : 1;
  }

  /**
   * Syncs Swarm permission_ceiling when the owner changes the host conversation's permission mode.
   * Only owner-initiated host updates may call this; never exposed to model/worker MCP tools.
   * - read_only: narrows ceiling to read_only for subsequent spawns and member turns.
   * - ask / auto / full_access: unlocks workspace_full only when permission strictly increased
   *   (when previousAuthorization is supplied); downgrading (e.g. full_access -> ask) never
   *   overrides a user's explicit read-only Swarm collaboration choice.
   * Does not swallow errors; caller and spawn-time live checks remain fail-closed.
   */
  syncHostConversationPermission(
    hostConversationId: string,
    nextAuthorization: { permission_mode?: string; modes?: string[] } | null | undefined,
    previousAuthorization?: { permission_mode?: string; modes?: string[] } | null | undefined,
  ): {
    updated: boolean;
    swarm_id?: string;
    previous_ceiling?: SwarmPermission;
    permission_ceiling?: SwarmPermission;
  } {
    if (this.closed) return { updated: false };
    const swarm = this.store.getSwarmByConversation(hostConversationId);
    if (
      !swarm ||
      (swarm.status !== 'active' &&
        swarm.status !== 'paused' &&
        swarm.status !== 'needs_attention')
    ) {
      return { updated: false };
    }
    const nextMode = resolveSwarmHostPermissionMode(nextAuthorization);
    if (!nextMode) {
      return {
        updated: false,
        swarm_id: swarm.id,
        previous_ceiling: swarm.permission_ceiling,
        permission_ceiling: swarm.permission_ceiling,
      };
    }
    let nextCeiling: SwarmPermission;
    if (nextMode === 'read_only') {
      nextCeiling = 'read_only';
    } else if (swarm.permission_ceiling === 'read_only' && previousAuthorization !== undefined) {
      const prevMode = resolveSwarmHostPermissionMode(previousAuthorization);
      const strictlyUpgraded =
        prevMode !== null &&
        this.hostPermissionRank(nextMode, 'next') > this.hostPermissionRank(prevMode, 'prev');
      nextCeiling = strictlyUpgraded ? 'workspace_full' : 'read_only';
    } else {
      nextCeiling = 'workspace_full';
    }
    const result = this.store.updatePermissionCeiling(swarm.id, nextCeiling);
    if (!result.changed) {
      return {
        updated: false,
        swarm_id: swarm.id,
        previous_ceiling: result.previous_permission_ceiling,
        permission_ceiling: result.swarm.permission_ceiling,
      };
    }
    this.emit('swarm.permission_ceiling_updated', {
      swarm_id: swarm.id,
      project_id: swarm.project_id,
      previous_permission_ceiling: result.previous_permission_ceiling,
      permission_ceiling: result.swarm.permission_ceiling,
    });
    return {
      updated: true,
      swarm_id: swarm.id,
      previous_ceiling: result.previous_permission_ceiling,
      permission_ceiling: result.swarm.permission_ceiling,
    };
  }

  /**
   * When the owner narrows the host conversation's permission mode (e.g. full_access -> auto/ask/read_only
   * or ask/auto -> read_only), synchronously revokes all active & historical grants for affected members,
   * cancels active turns (while preserving queued/unstarted work so briefs are not dropped), and awaits
   * command cancellations and extension cleanup. Upgrades never interrupt active members.
   */
  async enforceHostPermissionNarrowing(
    hostConversationId: string,
    previousAuthorization: { permission_mode?: string; modes?: string[] } | null | undefined,
    nextAuthorization: { permission_mode?: string; modes?: string[] } | null | undefined,
    closeExtensionSession?: (sessionId: string) => Promise<void> | void,
  ): Promise<{
    revoked_members: string[];
    revoked_grants: string[];
    failed_revocations: Array<{ grant_id: string; error: string }>;
  }> {
    if (this.closed) return { revoked_members: [], revoked_grants: [], failed_revocations: [] };
    const prevMode = resolveSwarmHostPermissionMode(previousAuthorization);
    const nextMode = resolveSwarmHostPermissionMode(nextAuthorization);
    if (
      nextMode === 'full_access' ||
      (prevMode === null && nextMode === null) ||
      (prevMode !== null &&
        this.hostPermissionRank(nextMode, 'next') >= this.hostPermissionRank(prevMode, 'prev'))
    ) {
      return { revoked_members: [], revoked_grants: [], failed_revocations: [] };
    }
    const swarm = this.store.getSwarmByConversation(hostConversationId);
    if (
      !swarm ||
      (swarm.status !== 'active' &&
        swarm.status !== 'paused' &&
        swarm.status !== 'needs_attention')
    ) {
      return { revoked_members: [], revoked_grants: [], failed_revocations: [] };
    }
    let host: Host | null = null;
    try {
      host = this.ports.host(swarm.project_id);
    } catch {
      host = null;
    }

    const effectiveNextLabel = nextMode ?? 'ask';
    const effectivePrevLabel = prevMode ?? 'unknown';
    const grantsToRevoke = new Set<string>();
    const sessionsToClose = new Set<string>();
    const cancelledMembers: string[] = [];
    const cancelledWorkers: string[] = [];
    let cancelledCoordinator = false;

    // Synchronous phase (BEFORE any await): revoke every affected member's active & historical
    // grants in the Host store and stop active turns immediately so no tool call can slip through
    // while command cancellations are awaiting. Queued/unstarted members are NOT cancelled so their
    // pending brief/wake launches cleanly under the already-committed new host permission mode.
    for (const member of this.store.listMembers(swarm.id)) {
      const hasTaskExternalDirs = Boolean(member.task_read_grant?.external_read_dirs?.length);
      const exceedsNext =
        member.permission === 'workspace_full' ||
        ((nextMode === 'read_only' || nextMode === null) &&
          (Boolean(member.allow_external_read) || hasTaskExternalDirs));
      if (!exceedsNext) continue;

      if ((nextMode === 'read_only' || nextMode === null) && hasTaskExternalDirs) {
        const remainingGrant = normalizeSwarmTaskReadGrant({
          ...member.task_read_grant,
          external_read_dirs: undefined,
        });
        this.store.updateMemberState(swarm.id, member.name, {
          task_read_grant: remainingGrant,
        });
      }

      if (member.active_grant_id) grantsToRevoke.add(member.active_grant_id);
      try {
        const histRows = this.db
          .prepare(
            `SELECT DISTINCT grant_id FROM swarm_member_sessions
             WHERE swarm_id = ? AND member_id = ? AND grant_id IS NOT NULL`,
          )
          .all(swarm.id, member.member_id) as Array<{ grant_id?: string | null }>;
        for (const row of histRows) {
          if (row.grant_id) grantsToRevoke.add(String(row.grant_id));
        }
      } catch {
        /* Older schemas/mocks without swarm_member_sessions still revoke active_grant_id. */
      }

      if (member.member_state === 'killed') continue;

      const hasActiveExecution =
        member.active_grant_id !== null ||
        member.active_session_id !== null ||
        member.member_state === 'working';
      if (!hasActiveExecution) continue;

      if (member.active_session_id) sessionsToClose.add(member.active_session_id);
      this.executeMemberCancel(swarm, null, {
        target_name: member.name,
        reason: `Host conversation permission narrowed from ${effectivePrevLabel} to ${effectiveNextLabel}.`,
      });
      cancelledMembers.push(member.name);
      if (member.role === 'coordinator') cancelledCoordinator = true;
      else cancelledWorkers.push(member.name);
    }

    if (host && !host.closed) {
      for (const grantId of grantsToRevoke) {
        try {
          host.store?.revoke?.(grantId, 'permission_changed');
        } catch {
          /* Async revokeGrant below reports any persistent failure. */
        }
      }
    }

    // Post a Board notice when active turn(s) were stopped so @coordinator does not hang waiting
    // on a worker deliverable that was cancelled due to permission narrowing.
    if (cancelledMembers.length > 0) {
      const stoppedList = cancelledMembers.map((name) => `@${name}`).join(', ');
      const wakeCoordinator =
        cancelledWorkers.length > 0 &&
        !cancelledCoordinator &&
        this.store.getSwarm(swarm.id).status === 'active';
      try {
        this.router.routePost(
          swarm.id,
          null,
          {
            idempotency_key: `perm_narrow_${Date.now()}_${randomUUID().slice(0, 8)}`,
            kind: wakeCoordinator ? 'directive' : 'status_update',
            priority: 'normal',
            body: `Host conversation permission narrowed (${effectivePrevLabel} -> ${effectiveNextLabel}). Stopped active turn(s) for ${stoppedList} and revoked their prior grants.`,
            mentions: wakeCoordinator ? [SWARM_COORDINATOR_NAME] : [],
            artifact_ids: [],
            evidence_op_ids: [],
          },
          { is_user_origin: true },
        );
        if (wakeCoordinator) {
          this.scheduleWake(swarm.id, SWARM_COORDINATOR_NAME, null, 0);
        }
      } catch {
        /* Board notification is best-effort; never block grant revocation. */
      }
    }

    // Asynchronous phase: cancel any running commands owned by active OR historical grants
    // (including background commands left over from earlier finished turns) and close extensions.
    const revokedGrants: string[] = [];
    const failedRevocations: Array<{ grant_id: string; error: string }> = [];
    if (host && !host.closed) {
      for (const grantId of grantsToRevoke) {
        try {
          if (typeof host.revokeGrant === 'function') {
            await host.revokeGrant(grantId, 'permission_changed');
          } else {
            host.store?.revoke?.(grantId, 'permission_changed');
          }
          revokedGrants.push(grantId);
        } catch (error) {
          failedRevocations.push({
            grant_id: grantId,
            error: publicError(error).message,
          });
        }
      }
    }
    if (failedRevocations.length > 0) {
      this.emit('swarm.permission_narrowing_revocation_failed', {
        swarm_id: swarm.id,
        project_id: swarm.project_id,
        previous_mode: effectivePrevLabel,
        next_mode: effectiveNextLabel,
        failed_revocations: failedRevocations,
      });
    }
    if (closeExtensionSession) {
      for (const sessionId of sessionsToClose) {
        try {
          await closeExtensionSession(sessionId);
        } catch {
          // Best-effort extension session cleanup.
        }
      }
    }
    return {
      revoked_members: cancelledMembers,
      revoked_grants: revokedGrants,
      failed_revocations: failedRevocations,
    };
  }

  /**
   * Reads the host conversation's live effective permission mode from ports or SQLite.
   * Fail-closed: returns null if the conversation cannot be read or has no recognized mode.
   */
  private readHostConversationPermissionMode(
    projectId: string,
    conversationId: string,
  ): SwarmHostPermissionMode | null {
    if (this.ports.resolveHostConversation) {
      try {
        const resolved = this.ports.resolveHostConversation(conversationId);
        if (resolved?.permission_mode !== undefined) {
          return resolveSwarmHostPermissionMode({ permission_mode: resolved.permission_mode ?? undefined });
        }
        if (resolved?.authorization !== undefined) {
          return resolveSwarmHostPermissionMode(resolved.authorization);
        }
      } catch {
        return null;
      }
    }
    try {
      const row = this.db
        .prepare(
          `SELECT settings_json
           FROM conversations
           WHERE id = ? AND project_id = ? AND deleted_at IS NULL AND archived_at IS NULL`,
        )
        .get(conversationId, projectId) as { settings_json?: unknown } | undefined;
      if (typeof row?.settings_json === 'string' && row.settings_json) {
        const parsed = JSON.parse(row.settings_json) as {
          authorization?: { permission_mode?: string; modes?: string[] };
        };
        return resolveSwarmHostPermissionMode(parsed?.authorization);
      }
    } catch {
      /* Missing conversations table or malformed JSON: fail closed. */
    }
    return null;
  }

  private async executeMemberSwitchModel(
    swarm: SwarmRecord,
    callerName: string | null,
    params: {
      target_name: string;
      model?: string | null;
      model_provider?: string | null;
      reasoning_effort?: string | null;
      cancel_active_turn?: boolean;
      reason: string;
      skipHostSync?: boolean;
    },
  ): Promise<{
    target_name: string;
    model: string | null;
    reasoning_effort: string | null;
    applied: 'immediate' | 'deferred';
    pending_model_switch?: SwarmPendingModelSwitch | null;
    context_continuity: 'handoff_reincarnated' | 'native_session_resumed' | 'deferred';
    member_epoch?: number;
    reason?: string;
  }> {
    const target = this.store.getMember(swarm.id, params.target_name);
    if (callerName !== null && !this.store.canManage(callerName)) {
      fail(
        'SCOPE_DENIED',
        `Member "${callerName}" is not authorized to switch model for "${target.name}".`,
      );
    }
    if (
      target.member_state === 'unknown' ||
      target.member_state === 'killed' ||
      target.member_state === 'killing'
    ) {
      fail(
        'CONFLICT',
        `Cannot switch model while "${target.name}" is in state "${target.member_state}".`,
      );
    }
    const profile = this.ports.profiles.get(target.agent_profile_id);
    const effectiveCurrentModel =
      target.pending_model_switch !== null
        ? (target.pending_model_switch.model ?? profile.model ?? null)
        : (target.model ?? profile.model ?? null);
    const effectiveCurrentEffort =
      target.pending_model_switch !== null
        ? target.pending_model_switch.reasoning_effort
        : target.reasoning_effort;
    const nextModel = params.model !== undefined ? params.model : effectiveCurrentModel;
    const nextReasoningEffort =
      params.reasoning_effort !== undefined ? params.reasoning_effort : effectiveCurrentEffort;
    // DSH route this switch targets: explicit, else the queued one, else the member's current.
    const nextModelProvider =
      target.provider === 'dsh'
        ? params.model_provider !== undefined
          ? params.model_provider
          : (target.pending_model_switch?.model_provider ??
            target.model_provider ??
            profile.model_provider ??
            null)
        : null;

    if (
      this.ports.listModels &&
      (params.model !== undefined ||
        (params.reasoning_effort !== undefined && params.reasoning_effort !== null))
    ) {
      let rawCatalog: unknown = null;
      try {
        rawCatalog = await this.ports.listModels(target.agent_profile_id);
      } catch {
        rawCatalog = null;
      }
      const catalogModels =
        rawCatalog &&
        typeof rawCatalog === 'object' &&
        Array.isArray((rawCatalog as { models?: unknown }).models)
          ? (
              rawCatalog as {
                models: Array<{
                  id?: unknown;
                  resolved_model?: unknown;
                  provider?: unknown;
                  is_default?: unknown;
                  reasoning_efforts?: Array<{ id?: unknown }>;
                }>;
              }
            ).models
          : [];
      if (catalogModels.length > 0) {
        if (params.model !== undefined && params.model !== null) {
          const matchedModel = catalogModels.find(
            (m) => m.id === params.model || m.resolved_model === params.model,
          );
          if (!matchedModel) {
            const availableIds = catalogModels
              .map((m) => (typeof m.id === 'string' ? m.id : null))
              .filter((v): v is string => v !== null);
            fail(
              'INVALID_REQUEST',
              `Model "${params.model}" is not available for provider "${target.provider}". Available models: ${availableIds.join(', ')}.`,
            );
          }
        }
        if (params.reasoning_effort !== undefined && params.reasoning_effort !== null) {
          const lookupModel =
            nextModel ??
            (typeof (rawCatalog as { current_model?: unknown }).current_model === 'string'
              ? (rawCatalog as { current_model: string }).current_model
              : null);
          const sameModel = (m: (typeof catalogModels)[number]) =>
            m.id === lookupModel || m.resolved_model === lookupModel;
          // Two DSH routes can serve the same model id with different effort sets: check the
          // target route's entry before falling back to the first same-named one.
          const matchedForEffort = lookupModel
            ? ((nextModelProvider
                ? catalogModels.find((m) => sameModel(m) && m.provider === nextModelProvider)
                : undefined) ?? catalogModels.find(sameModel))
            : catalogModels.find((m) => m.is_default === true);
          if (
            matchedForEffort &&
            Array.isArray(matchedForEffort.reasoning_efforts) &&
            matchedForEffort.reasoning_efforts.length > 0 &&
            !matchedForEffort.reasoning_efforts.some((e) => e?.id === params.reasoning_effort)
          ) {
            const validEfforts = matchedForEffort.reasoning_efforts
              .map((e) => (typeof e?.id === 'string' ? e.id : null))
              .filter((v): v is string => v !== null);
            fail(
              'INVALID_REQUEST',
              `Reasoning effort "${params.reasoning_effort}" is not supported for model "${lookupModel ?? String(matchedForEffort.id ?? 'default')}". Supported reasoning efforts: ${validEfforts.join(', ')}.`,
            );
          }
        }
      }
    }

    let currentTarget = target;
    if (currentTarget.member_state === 'working') {
      if (params.cancel_active_turn === true) {
        if (callerName !== null && callerName === currentTarget.name) {
          fail(
            'INVALID_REQUEST',
            `Member "${callerName}" cannot set cancel_active_turn=true when switching its own model mid-turn. Omit cancel_active_turn to schedule a deferred switch for the next turn.`,
          );
        }
        this.executeMemberCancel(swarm, callerName, {
          target_name: currentTarget.name,
          reason: `Cancelled active turn to apply model switch: ${params.reason}`,
        });
        currentTarget = this.store.getMember(swarm.id, currentTarget.name);
      } else {
        // A later effort-only (or model-only) request must not drop an already queued route.
        const queuedModelProvider =
          params.model_provider !== undefined
            ? params.model_provider
            : currentTarget.pending_model_switch?.model_provider;
        const pendingSwitch: SwarmPendingModelSwitch = {
          model: nextModel,
          ...(queuedModelProvider !== undefined ? { model_provider: queuedModelProvider } : {}),
          reasoning_effort: nextReasoningEffort,
          reason: params.reason,
          requested_by: callerName ?? 'owner',
          requested_at: new Date(this.nowMs()).toISOString(),
        };
        this.updateMemberStateAndEmit(
          swarm.id,
          currentTarget.name,
          {
            pending_model_switch: pendingSwitch,
          },
          swarm.project_id,
        );
        this.emit('swarm.member.model_switch_scheduled', {
          swarm_id: swarm.id,
          project_id: swarm.project_id,
          caller: callerName ?? 'owner',
          target_name: currentTarget.name,
          model: nextModel,
          reasoning_effort: nextReasoningEffort,
          pending_model_switch: pendingSwitch,
        });
        return {
          target_name: currentTarget.name,
          model: nextModel,
          reasoning_effort: nextReasoningEffort,
          applied: 'deferred',
          pending_model_switch: pendingSwitch,
          context_continuity: 'deferred',
        };
      }
    }

    return await this.applyImmediateModelSwitch(swarm, currentTarget, {
      model: nextModel,
      ...(params.model_provider !== undefined ? { model_provider: params.model_provider } : {}),
      reasoning_effort: nextReasoningEffort,
      reason: params.reason,
      callerName,
      skipHostSync: params.skipHostSync,
    });
  }

  private async executeLandPlanInternal(swarm: SwarmRecord, memberNames: string[]) {
    return await planSwarmLanding(this.createLandingDeps(swarm.project_id), {
      swarm_id: swarm.id,
      member_names: memberNames,
    });
  }

  private async executeLandRunInternal(
    swarm: SwarmRecord,
    params: {
      member_names: string[];
      idempotency_key: string;
      stage_only: boolean;
      allow_stale_verification: boolean;
    },
  ) {
    const inspectedTrees = new Map<string, string | null>();
    const executed = await executeSwarmLanding(
      this.createLandingDeps(swarm.project_id, inspectedTrees),
      {
        swarm_id: swarm.id,
        idempotency_key: params.idempotency_key,
        member_names: params.member_names,
        stage_only: params.stage_only,
        allow_stale_verification: params.allow_stale_verification,
      },
    );
    if (executed.stage === 'landed' && !executed.replayed) {
      const landedTrees = await Promise.all(
        params.member_names.map(async (name) => {
          const { checkout_id } = this.store.getMember(swarm.id, name);
          // Landing leaves member worktrees as they were, so a late read gives the same tree.
          const tree_oid = inspectedTrees.has(checkout_id)
            ? inspectedTrees.get(checkout_id)!
            : (await this.getWorkspaceSnapshot(swarm.project_id, checkout_id)).tree_oid;
          return { member_name: name, checkout_id, tree_oid };
        }),
      );
      this.recordLandedMemberTrees(swarm.id, executed.landing.id, landedTrees);
    }
    this.emit(`swarm.landing.${executed.stage}`, {
      swarm_id: swarm.id,
      project_id: swarm.project_id,
      landing_id: executed.landing.id,
      staging_checkout_id: executed.staging_checkout_id,
      stage: executed.stage,
      landed_commit_oid: executed.landed_commit_oid ?? null,
    });
    return executed.staging_checkout_id &&
      this.ports.workspaces?.setupRunning?.(executed.staging_checkout_id)
      ? {
          ...executed,
          note: "The owner's worktree setup command is still running in the staging worktree. Files it installs may be missing until it finishes.",
        }
      : executed;
  }

  private ephemeralDshHomePath(projectId: string, swarmId: string, memberId: string): string {
    const host = this.ports.host(projectId);
    return path.join(host.config.state_dir, 'swarm-dsh-homes', swarmId, memberId);
  }

  private async getWorkspaceSnapshot(
    projectId: string,
    checkoutId: string,
  ): Promise<SwarmWorkspaceStateSnapshot> {
    if (this.ports.readWorkspaceSnapshot) {
      return await this.ports.readWorkspaceSnapshot(projectId, checkoutId);
    }
    return await readCheckoutWorkspaceSnapshot(this.ports.host(projectId), checkoutId);
  }

  /** HEAD only. `swarm.start` answers the owner's click, so it must not pay for a full snapshot. */
  private async getWorkspaceHeadOid(projectId: string, checkoutId: string): Promise<string | null> {
    if (this.ports.readWorkspaceSnapshot) {
      const snap = await this.ports.readWorkspaceSnapshot(projectId, checkoutId);
      return snap.is_git ? snap.head_oid : null;
    }
    const host = this.ports.host(projectId);
    let files = host.files;
    if (host.checkouts && typeof host.checkouts.resolveContext === 'function') {
      try {
        files = (await host.checkouts.resolveContext(undefined, checkoutId)).files;
      } catch {
        if (checkoutId !== PRIMARY_CHECKOUT_ID) return null;
      }
    }
    return files ? await gitHeadOid(files) : null;
  }

  /** Lightweight, non-mutating workspace capability summary for `<control><workspace .../></control>`. */
  private async getWorkspaceControlInfo(
    projectId: string,
    checkoutId: string,
  ): Promise<SwarmWakeDeltaWorkspaceInfo | null> {
    try {
      if (this.ports.readWorkspaceSnapshot) {
        const snap = await this.ports.readWorkspaceSnapshot(projectId, checkoutId);
        return {
          checkout_id: snap.checkout_id,
          is_git: snap.is_git,
          dirty: snap.dirty_files.length > 0,
          worktree_available: snap.is_git && Boolean(snap.head_oid),
        };
      }
      const host = this.ports.host(projectId);
      let files = host.files;
      if (host.checkouts && typeof host.checkouts.resolveContext === 'function') {
        try {
          const ctx = await host.checkouts.resolveContext(undefined, checkoutId);
          files = ctx.files;
        } catch {
          if (checkoutId !== PRIMARY_CHECKOUT_ID) {
            return {
              checkout_id: checkoutId,
              is_git: false,
              dirty: false,
              worktree_available: false,
            };
          }
        }
      }
      if (!files) {
        return {
          checkout_id: checkoutId,
          is_git: false,
          dirty: false,
          worktree_available: false,
        };
      }
      const summary = await gitSummary(files);
      if (!summary.is_git_repo || summary.state === 'unavailable') {
        return {
          checkout_id: checkoutId,
          is_git: false,
          dirty: false,
          worktree_available: false,
        };
      }
      return {
        checkout_id: checkoutId,
        is_git: true,
        dirty: Boolean(summary.dirty),
        worktree_available: !summary.branch.unborn && Boolean(summary.branch.oid),
        worktree_setup: this.ports.workspaces?.policyGet?.(projectId).bootstrap_command ?? null,
      };
    } catch {
      return null;
    }
  }

  /**
   * Programmatic & internal helper: anchors `verified_tree_oid` on a member (or active
   * staging landing) to the live `tree_oid` of its checkout.
   */
  async anchorVerifiedTree(
    swarmId: string,
    target: { member_name?: string; checkout_id?: string },
  ): Promise<{ checkout_id: string; tree_oid: string }> {
    const swarm = this.store.getSwarm(swarmId);
    const targetMember = target.member_name
      ? this.store.getMember(swarmId, target.member_name)
      : target.checkout_id
        ? (this.store
            .listMembers(swarmId)
            .find(
              (m) =>
                m.workspace_mode === 'worktree' &&
                m.checkout_id === target.checkout_id,
            ) ?? null)
        : null;
    const checkoutId = target.checkout_id ?? targetMember?.checkout_id;
    if (!checkoutId) {
      fail('INVALID_REQUEST', 'Either member_name or checkout_id is required to anchor verification.');
    }
    const ws = await this.getWorkspaceSnapshot(swarm.project_id, checkoutId);
    if (!ws.tree_oid) {
      fail('GIT_UNAVAILABLE', `Checkout "${checkoutId}" has no Git tree_oid to anchor.`);
    }
    if (targetMember) {
      this.store.setMemberVerifiedTreeOid(swarmId, targetMember.name, ws.tree_oid);
    }
    const activeStaging = this.store.findActiveStagingLanding(swarmId);
    if (activeStaging && activeStaging.staging_checkout_id === checkoutId) {
      this.store.updateLanding(swarmId, activeStaging.id, {
        verified_tree_oid: ws.tree_oid,
      });
    }
    return { checkout_id: checkoutId, tree_oid: ws.tree_oid };
  }

  private recordLandedMemberTrees(
    swarmId: string,
    landingId: string,
    entries: Array<{ member_name: string; checkout_id: string; tree_oid: string | null }>,
  ): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO swarm_member_landed_trees(
         swarm_id, member_name, checkout_id, landed_tree_oid, landing_id, landed_at
       ) VALUES(?, ?, ?, ?, ?, ?)
       ON CONFLICT(swarm_id, member_name) DO UPDATE SET
         checkout_id = excluded.checkout_id,
         landed_tree_oid = excluded.landed_tree_oid,
         landing_id = excluded.landing_id,
         landed_at = excluded.landed_at`,
    );
    for (const entry of entries) {
      if (!entry.tree_oid) continue;
      stmt.run(swarmId, entry.member_name, entry.checkout_id, entry.tree_oid, landingId, now);
    }
  }

  private getLandedMemberTreeOid(swarmId: string, memberName: string): string | null {
    const row = this.db
      .prepare(
        'SELECT landed_tree_oid FROM swarm_member_landed_trees WHERE swarm_id = ? AND member_name = ?',
      )
      .get(swarmId, memberName) as { landed_tree_oid?: unknown } | undefined;
    return typeof row?.landed_tree_oid === 'string' && row.landed_tree_oid
      ? row.landed_tree_oid
      : null;
  }

  /** `inspectedTrees` receives the first tree read of every checkout, keyed by checkout ID. */
  private createHostLandingGitPort(
    projectId: string,
    inspectedTrees?: Map<string, string | null>,
  ): SwarmLandingGitPort {
    if (this.ports.landingGitPort) {
      return this.ports.landingGitPort(projectId);
    }
    const host = this.ports.host(projectId);
    const workspaces = this.ports.workspaces;
    return createGitLandingPort({
      primaryRoot: host.files.root,
      primaryIdentity: host.files.rootIdentity,
      primaryCheckoutId: PRIMARY_CHECKOUT_ID,
      resolveCheckout: async (checkoutId) => {
        if (checkoutId === PRIMARY_CHECKOUT_ID) {
          const rec = host.checkouts
            ? await host.checkouts.ensurePrimary()
            : null;
          return {
            checkout_id: PRIMARY_CHECKOUT_ID,
            code_root: rec?.code_root ?? host.files.root,
            physical_key: rec?.physical_key ?? null,
            generation: rec?.generation ?? 1,
            branch: rec?.managed_branch_ref ?? null,
          };
        }
        const rec = host.checkouts?.getOptional(checkoutId) ?? null;
        if (!rec || (rec.status !== 'ready' && rec.status !== 'ready_degraded')) {
          fail('CHECKOUT_UNAVAILABLE', `Checkout "${checkoutId}" is not available.`);
        }
        return {
          checkout_id: rec.checkout_id,
          code_root: rec.code_root,
          physical_key: rec.physical_key,
          generation: rec.generation,
          branch: rec.managed_branch_ref,
          base_oid: rec.base_oid,
        };
      },
      createWorktree: async ({ checkout_id, base_oid, branch, for_verification }) => {
        if (!workspaces) {
          fail('INVALID_CONFIG', 'Workspaces manager is not configured on SwarmService.');
        }
        const primaryRec = host.checkouts ? await host.checkouts.ensurePrimary() : null;
        const checkoutMode = primaryRec?.subproject_prefix ? 'sparse_subproject' : 'full';
        const created = await workspaces.create(host, {
          id: checkout_id,
          ref: base_oid,
          branch,
          checkout_mode: checkoutMode,
          run_bootstrap: for_verification,
          defer_bootstrap: true,
        });
        const hostRec = host.checkouts.get(created.id);
        return {
          checkout_id: created.id,
          physical_key: hostRec.physical_key,
          code_root: created.code_root,
          generation: hostRec.generation,
        };
      },
      removeWorktree: async (checkoutId, options) => {
        if (!workspaces) return;
        await workspaces.remove(host, checkoutId, options);
      },
      integrateWorktree: workspaces
        ? async ({
            staging_checkout_id,
            changed_paths,
            overwrite_conflicts,
            idempotency_key,
          }) => {
            if (changed_paths.length === 0) {
              return { landed_commit_oid: null };
            }
            // Landing paths are repository-relative; compare/integrate take project-relative ones.
            const prefix = host.checkouts.get(staging_checkout_id).subproject_prefix;
            const outside = prefix
              ? changed_paths.filter((p) => !p.startsWith(`${prefix}/`))
              : [];
            if (outside.length > 0) {
              fail(
                'SCOPE_DENIED',
                `Not landed. These changes are outside this project's directory "${prefix}": ${outside.slice(0, 8).join(', ')}. Revert them in the worktree, then land again.`,
              );
            }
            const names = prefix
              ? changed_paths.map((p) => p.slice(prefix.length + 1))
              : changed_paths;
            const compared = await workspaces.compare(host, staging_checkout_id, names);
            const binary = compared.files.filter((f) => f.binary).map((f) => f.path);
            if (binary.length > 0) {
              fail(
                'PATH_UNSUPPORTED',
                `Not landed. The primary checkout has uncommitted tracked edits, so changes are copied file by file, and these are not text files: ${binary.slice(0, 8).join(', ')}. Commit or stash the primary edits and land again to land them as a Git commit.`,
              );
            }
            await workspaces.integrate(
              host,
              staging_checkout_id,
              names,
              compared.inspection_hash,
              idempotency_key,
              { overwrite_conflicts: overwrite_conflicts === true },
            );
            return { landed_commit_oid: null };
          }
        : undefined,
      computeTreeOid: async (checkoutId) => {
        const { tree_oid } = await this.getWorkspaceSnapshot(projectId, checkoutId);
        if (inspectedTrees && !inspectedTrees.has(checkoutId)) {
          inspectedTrees.set(checkoutId, tree_oid);
        }
        return tree_oid;
      },
    });
  }

  private createHostLandingLeasePort(projectId: string): SwarmLandingLeasePort | undefined {
    if (this.ports.landingLeasePort) {
      return this.ports.landingLeasePort(projectId);
    }
    const checkoutLeases = this.ports.checkoutLeases;
    if (!checkoutLeases) return undefined;
    const host = this.ports.host(projectId);
    return {
      acquireMultiple: async (targets, ownerId) => {
        const leaseInputs = targets.map((t) => ({
          physical_checkout_key: t.physical_checkout_key,
          project_id: projectId,
          checkout_id: t.checkout_id,
          checkout_generation: t.checkout_generation,
          owner_kind: 'swarm_landing' as const,
          owner_id: ownerId,
        }));
        const res = checkoutLeases.tryAcquireMultiple(leaseInputs);
        if (!res.ok) {
          return {
            ok: false as const,
            reason: res.reason,
            holder_id: res.holder.owner_id,
          };
        }
        for (const lease of res.leases) {
          host.checkouts?.recordLeaseEpoch(lease.physical_checkout_key, lease.lease_epoch);
        }
        return {
          ok: true as const,
          release: async () => {
            for (const lease of res.leases) {
              checkoutLeases.completeRelease(lease.physical_checkout_key, ownerId, {
                grant_revoked: true,
                host_quiescent: true,
                worker_stopped_or_reconciled: true,
              });
            }
          },
        };
      },
    };
  }

  private createLandingDeps(
    projectId: string,
    inspectedTrees?: Map<string, string | null>,
  ): SwarmLandingPipelineDeps {
    const leasePort = this.createHostLandingLeasePort(projectId);
    return {
      store: this.store,
      gitPort: this.createHostLandingGitPort(projectId, inspectedTrees),
      ...(leasePort ? { leasePort } : {}),
    };
  }

  private async computeHasUnlandedChanges(
    swarm: SwarmRecord,
    member: SwarmMemberRecord,
  ): Promise<boolean> {
    if (member.workspace_mode !== 'worktree' || member.checkout_id === PRIMARY_CHECKOUT_ID) {
      return false;
    }
    if (this.ports.hasUnlandedChanges) {
      return await this.ports.hasUnlandedChanges(swarm.project_id, member.checkout_id);
    }
    const host = this.ports.host(swarm.project_id);
    const rec = host.checkouts?.getOptional(member.checkout_id) ?? null;
    if (!rec || rec.status === 'removed' || rec.status === 'missing') {
      return false;
    }
    try {
      const gitPort = this.createHostLandingGitPort(swarm.project_id);
      const primary = await gitPort.inspectCheckout(PRIMARY_CHECKOUT_ID, swarm.base_oid);
      const inspected = await gitPort.inspectCheckout(member.checkout_id, primary.head_oid);
      if (!inspected.is_git) return false;
      if (inspected.dirty_files.length === 0 && inspected.ahead_commits === 0) {
        return false;
      }
      // A snapshot base is itself one commit ahead of primary, but it holds no worker changes.
      const base = (await gitPort.resolveCheckoutBase?.(member.checkout_id)) ?? null;
      if (inspected.dirty_files.length === 0 && base && base.base_oid === inspected.head_oid) {
        return false;
      }
      const landedTreeOid = this.getLandedMemberTreeOid(swarm.id, member.name);
      if (landedTreeOid && inspected.tree_oid && landedTreeOid === inspected.tree_oid) {
        return false;
      }
      return true;
    } catch {
      return true;
    }
  }

  /**
   * The worktree's base commit when it is a workspace snapshot rather than a commit in primary
   * history. Known since the spawn; Git is only asked again after a restart.
   */
  private async readWorktreeSnapshotBase(
    projectId: string,
    checkoutId: string,
  ): Promise<string | null> {
    try {
      const gitPort = this.createHostLandingGitPort(projectId);
      const base = (await gitPort.resolveCheckoutBase?.(checkoutId)) ?? null;
      const snapshotBase = base && !base.in_primary_history ? base.base_oid : null;
      this.worktreeSnapshotBases.set(checkoutId, snapshotBase);
      return snapshotBase;
    } catch {
      return null; // Only an explanatory prompt line depends on this.
    }
  }

  /** Tells a worker whether the owner's setup command prepared its worktree. */
  private describeWorktreeSetup(projectId: string, checkoutId: string): string | null {
    try {
      const record = this.ports.workspaces?.get(this.ports.host(projectId), checkoutId);
      if (record?.bootstrap_error) {
        return `The owner's worktree setup did not complete, so installed dependencies or other Git-ignored files may be missing here. ${record.bootstrap_error}`;
      }
      return this.ports.workspaces?.policyGet?.(projectId).bootstrap_command &&
        record?.bootstrap_status === 'ready'
        ? "The owner's worktree setup command has finished in this worktree, so the dependencies it installs are available."
        : null;
    } catch {
      return null; // Only an explanatory prompt line depends on this.
    }
  }

  private async cleanupMemberWorktree(
    projectId: string,
    checkoutId: string,
    action: SwarmWorktreeAction,
  ): Promise<{ removed: boolean; preserved: boolean; warning: string | null }> {
    if (!this.ports.workspaces || checkoutId === PRIMARY_CHECKOUT_ID) {
      return { removed: false, preserved: false, warning: null };
    }
    const host = this.ports.host(projectId);
    const rec = host.checkouts?.getOptional(checkoutId) ?? null;
    if (!rec || rec.status === 'removed') {
      return { removed: false, preserved: false, warning: null };
    }
    if (action === 'keep_branch') {
      try {
        await this.ports.workspaces.remove(host, checkoutId, {
          force: false,
          delete_branch: false,
        });
        return { removed: true, preserved: true, warning: null };
      } catch (err) {
        return {
          removed: false,
          preserved: true,
          warning:
            err instanceof Error
              ? err.message
              : 'Worktree has uncommitted changes; directory and branch preserved.',
        };
      }
    }
    try {
      await this.ports.workspaces.remove(host, checkoutId, {
        force: true,
        delete_branch: true,
      });
      return { removed: true, preserved: false, warning: null };
    } catch (err) {
      return {
        removed: false,
        preserved: false,
        warning: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private formatSwarmBranchName(swarmId: string, memberName: string): string {
    const shortSwarm =
      swarmId
        .replace(/^swarm_/, '')
        .replace(/[^a-zA-Z0-9._-]/g, '')
        .slice(0, 12) || 'swarm';
    const slug =
      memberName
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'worker';
    return `swarm/${shortSwarm}/${slug}`;
  }

  private createEvidencePort(projectId: string): SwarmEvidenceHostPort {
    const host = this.ports.host(projectId);
    const toSnapshot = (opId: string): HostOperationSnapshot | null => {
      try {
        const op = host.store.localGet(opId);
        return {
          id: op.id,
          grant_id: op.grant_id,
          tool: op.tool,
          status: op.status,
          created_at: op.created_at,
          updated_at: op.updated_at,
          result: op.result,
          reconciled: host.store.reconciliation(op.id) !== null,
        };
      } catch {
        return null;
      }
    };
    return {
      getOperation: toSnapshot,
      listOperationsByGrant: (grantId: string, limit: number): HostOperationSnapshot[] => {
        try {
          const rows = host.store.db
            .prepare(
              'SELECT id FROM operations WHERE grant_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
            )
            .all(grantId, limit) as Array<{ id?: unknown }>;
          const out: HostOperationSnapshot[] = [];
          for (const row of rows) {
            if (typeof row.id === 'string') {
              const snap = toSnapshot(row.id);
              if (snap) out.push(snap);
            }
          }
          return out;
        } catch {
          return [];
        }
      },
      readCommandOutput: (opId: string): HostCommandOutputSnapshot | null => {
        const running = host.commands?.running?.get(opId)?.output?.();
        if (running) {
          return {
            stdout: running.stdout ?? '',
            stderr: running.stderr ?? '',
            truncated: Boolean(running.truncated),
          };
        }
        const snap = toSnapshot(opId);
        const res = snap?.result as {
          stdout?: unknown;
          stderr?: unknown;
          truncated?: unknown;
        } | null;
        if (!res || (typeof res.stdout !== 'string' && typeof res.stderr !== 'string')) {
          return null;
        }
        return {
          stdout: typeof res.stdout === 'string' ? res.stdout : '',
          stderr: typeof res.stderr === 'string' ? res.stderr : '',
          truncated: res.truncated === true,
        };
      },
      getCheckoutTree: async (checkoutId: string): Promise<CheckoutTreeSnapshot | null> => {
        const ws = await this.getWorkspaceSnapshot(projectId, checkoutId);
        return {
          checkout_id: ws.checkout_id,
          head_oid: ws.head_oid,
          tree_oid: ws.tree_oid,
          changed_paths: ws.dirty_files.map((d) => d.path),
          is_git: ws.is_git,
        };
      },
    };
  }

  private getLastSettledMemberSession(
    swarmId: string,
    memberName: string,
  ): { session_id: string; board_seq: number; status: string } | null {
    const row = this.db
      .prepare(
        `SELECT session_id, board_seq_at_settle, status
         FROM swarm_member_sessions
         WHERE swarm_id = ? AND member_name = ? AND status IN ('succeeded', 'failed', 'cancelled')
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(swarmId, memberName) as
      | { session_id?: unknown; board_seq_at_settle?: unknown; status?: unknown }
      | undefined;
    if (!row || typeof row.session_id !== 'string') return null;
    return {
      session_id: row.session_id,
      board_seq: typeof row.board_seq_at_settle === 'number' ? row.board_seq_at_settle : 0,
      status: typeof row.status === 'string' ? row.status : 'succeeded',
    };
  }

  private lookupHostConversation(
    projectId: string,
    conversationId: string,
  ): {
    agent_profile_id: string;
    checkout_id: string;
    model?: string | null;
    model_provider?: string | null;
    reasoning_effort?: string | null;
  } {
    if (this.ports.resolveHostConversation) {
      return this.ports.resolveHostConversation(conversationId);
    }
    const row = this.db
      .prepare(
        `SELECT agent_profile_id, runtime_options_json, checkout_id
         FROM conversations
         WHERE id = ? AND project_id = ? AND deleted_at IS NULL AND archived_at IS NULL`,
      )
      .get(conversationId, projectId) as
      | {
          agent_profile_id?: unknown;
          runtime_options_json?: unknown;
          checkout_id?: unknown;
        }
      | undefined;
    if (!row || typeof row.agent_profile_id !== 'string') {
      fail('NOT_FOUND', `Host conversation "${conversationId}" was not found.`);
    }
    let model: string | null = null;
    let modelProvider: string | null = null;
    let reasoningEffort: string | null = null;
    if (typeof row.runtime_options_json === 'string' && row.runtime_options_json) {
      try {
        const parsed = JSON.parse(row.runtime_options_json) as {
          model?: unknown;
          model_provider?: unknown;
          reasoning_effort?: unknown;
        };
        if (typeof parsed.model === 'string') model = parsed.model;
        if (typeof parsed.model_provider === 'string') modelProvider = parsed.model_provider;
        if (typeof parsed.reasoning_effort === 'string') reasoningEffort = parsed.reasoning_effort;
      } catch {
        /* Ignore malformed historical options JSON. */
      }
    }
    return {
      agent_profile_id: row.agent_profile_id,
      checkout_id:
        typeof row.checkout_id === 'string' && row.checkout_id ? row.checkout_id : 'primary',
      model,
      model_provider: modelProvider,
      reasoning_effort: reasoningEffort,
    };
  }

  private authenticateCaller(grant: Grant): { swarm: SwarmRecord; member: SwarmMemberRecord } {
    if (!grant.swarm) {
      fail('SCOPE_DENIED', 'This session grant is not bound to an active Swarm member.');
    }
    const swarm = this.store.getSwarm(grant.swarm.swarm_id);
    if (swarm.project_id !== grant.workspace_id) {
      fail('SCOPE_DENIED', 'Swarm belongs to another project.');
    }
    const member = this.store.getMemberById(grant.swarm.member_id);
    if (
      member.swarm_id !== swarm.id ||
      member.name !== grant.swarm.member_name ||
      member.role !== grant.swarm.role ||
      member.depth !== grant.swarm.depth
    ) {
      fail('SCOPE_DENIED', 'Swarm grant identity mismatch.');
    }
    if (member.active_grant_id !== grant.id) {
      fail('SCOPE_DENIED', 'Swarm grant is not the active turn grant for this member.');
    }
    if (member.member_state === 'killed') {
      fail('SCOPE_DENIED', 'Killed Swarm member cannot invoke Swarm tools.');
    }
    return { swarm, member };
  }

  private assertToolDepth(member: SwarmMemberRecord, tool: string): void {
    if (SWARM_COORDINATOR_ONLY_TOOLS.has(tool) && member.depth !== 0) {
      fail(
        'SCOPE_DENIED',
        `Tool "${tool}" was not run: only @coordinator can use it. If your slice needs more workers or a change to the roster, ask with swarm_post(kind="question", mentions=["coordinator"]) and describe the split you need; for parallel subtasks inside your slice, use your own native subagents when available.`,
      );
    }
  }

  /** The user's subagent policy for this Swarm; undefined falls back to each Agent profile. */
  private hostSubagentPolicy(swarm: SwarmRecord): InferenceOptions['subagent_policy'] {
    const live = this.ports.resolveHostConversationContext?.(swarm.host_conversation_id)
      ?.runtime_options?.subagent_policy;
    if (live !== undefined) return live;
    try {
      const row = this.db
        .prepare(
          `SELECT runtime_options_json FROM conversations
           WHERE id = ? AND project_id = ? AND deleted_at IS NULL AND archived_at IS NULL`,
        )
        .get(swarm.host_conversation_id, swarm.project_id) as
        | { runtime_options_json?: unknown }
        | undefined;
      if (typeof row?.runtime_options_json !== 'string' || !row.runtime_options_json) return undefined;
      return (JSON.parse(row.runtime_options_json) as InferenceOptions | null)?.subagent_policy;
    } catch {
      /* Missing conversations table or malformed JSON falls back to profile default. */
      return undefined;
    }
  }

  /** Extensions the user turned off in the main conversation stay off for every member. */
  private hostExtensionSelection(swarm: SwarmRecord): {
    extension_ids?: string[];
    disabled_extension_ids?: string[];
  } {
    const host = this.ports.resolveHostConversationContext?.(swarm.host_conversation_id);
    return {
      ...(host?.extension_ids !== undefined ? { extension_ids: host.extension_ids } : {}),
      ...(host?.disabled_extension_ids !== undefined
        ? { disabled_extension_ids: host.disabled_extension_ids }
        : {}),
    };
  }

  /** Workers the Coordinator can spawn that may be unable to split their own work. */
  private limitedSubagentWorkers(
    swarm: SwarmRecord,
    coordinator: SwarmMemberRecord,
  ): SwarmLimitedSubagentWorker[] {
    const hostPolicy = this.hostSubagentPolicy(swarm);
    const limit = (
      provider: SwarmProvider,
      profileId: string,
    ): SwarmLimitedSubagentWorker['reason'] | null => {
      let policy = hostPolicy;
      if (policy === undefined) {
        try {
          policy = this.ports.profiles.get(profileId).subagent_policy;
        } catch {
          /* A deleted profile cannot be spawned; report the Agent's own capability. */
        }
      }
      if (resolveEffectiveSubagentPolicy(policy) === 'off') return 'disabled_by_policy';
      const { availability } = providerCapabilities(provider).subagents;
      return availability === 'confirmed' ? null : availability;
    };
    const workers: SwarmLimitedSubagentWorker[] = [];
    const own = limit(coordinator.provider, coordinator.agent_profile_id);
    if (own) workers.push({ provider: coordinator.provider, slot_ids: [], reason: own });
    const slots = new Map<string, { provider: string; slot_ids: string[]; reason: SwarmLimitedSubagentWorker['reason'] }>();
    for (const slot of this.store.listAuthorizedSlots(swarm.id)) {
      if (slot.max_instances <= 0) continue;
      const reason = limit(slot.provider, slot.agent_profile_id);
      if (!reason) continue;
      const key = `${slot.provider}:${reason}`;
      const entry = slots.get(key) ?? { provider: slot.provider, slot_ids: [], reason };
      entry.slot_ids.push(slot.slot_id);
      slots.set(key, entry);
    }
    return [...workers, ...slots.values()];
  }

  /**
   * Executes Phase 2 Track 2 (`priority='urgent'`) delivery against any currently `working` target.
   * - Claude/Codex/AGY with supported capability: single coalesced native `interject()`.
   *   - `accepted` -> advances `delivered_seq`, returns `mid_turn_steer`.
   *   - `rejected` -> lossless fallback to `queued_next_turn` (never `unknown`).
   *   - `unknown` -> immediately fences target member to `unknown` (never resends new key).
   * - DSH / unsteerable: returns honest `queued_next_turn (provider_no_native_steer)`, OR
   *   cancels active turn and immediately re-queues if `interruptIfUnsteerable === true`.
   */
  private async deliverUrgentToWorkingTargets(
    swarm: SwarmRecord,
    urgentSeq: number,
    targetNames: readonly string[],
    interruptIfUnsteerable: boolean,
  ): Promise<SwarmUrgentDeliveryReceipt[]> {
    const receipts: SwarmUrgentDeliveryReceipt[] = [];
    for (const targetName of targetNames) {
      const target = this.store.getMember(swarm.id, targetName);
      if (target.member_state !== 'working' || !target.active_session_id) continue;

      const sessionId = target.active_session_id;
      const capability =
        this.ports.interjectionCapability?.(sessionId) ??
        this.ports.sessions.conversationRuntimes?.interjectionCapabilityForSession(sessionId) ?? {
          supported: false,
          reason:
            target.provider === 'dsh'
              ? 'provider_no_native_steer'
              : 'NATIVE_STEERING_UNSUPPORTED',
        };

      if (!capability.supported) {
        if (interruptIfUnsteerable) {
          this.clearWakeTimer(swarm.id, target.name);
          this.cancelActiveSessionQuietly(swarm.project_id, target);
          this.updateMemberStateAndEmit(
            swarm.id,
            target.name,
            {
              member_state: 'queued',
              runtime_state: 'cold',
              active_session_id: null,
              active_grant_id: null,
            },
            swarm.project_id,
          );
          this.scheduleWake(swarm.id, target.name, SWARM_COORDINATOR_NAME, 0);
          receipts.push({
            target_name: target.name,
            delivery: 'cancelled_and_requeued',
            status: 'cancelled_requeued',
            native_steer: 'unsupported_by_provider',
            reason: capability.reason ?? 'provider_no_native_steer',
          });
        } else {
          receipts.push({
            target_name: target.name,
            delivery: 'queued_next_turn',
            status: 'rejected',
            native_steer: 'unsupported_by_provider',
            reason: capability.reason ?? 'provider_no_native_steer',
          });
        }
        continue;
      }

      const delta = this.router.buildWakeDeltaEnvelope(swarm.id, target.name, {
        to_seq: urgentSeq,
      });
      let steerText = delta.xml;
      if (target.depth === 0) {
        const slotsXml = formatAuthorizedSlotsXml(
          this.store.listAuthorizedSlots(swarm.id),
          swarm.epoch,
        );
        if (slotsXml) {
          steerText = `${slotsXml}\n\n${delta.xml}`;
        }
      }
      const steerId =
        'swarm-urgent-' +
        hash(canonical([swarm.id, target.name, sessionId, urgentSeq])).slice(7, 47);

      let result: NativeInterjectionResult;
      try {
        const interjectFn =
          this.ports.interjectSession ??
          (this.ports.sessions.conversationRuntimes
            ? (sid: string, input: { id: string; text: string }) =>
                this.ports.sessions.conversationRuntimes!.interjectForSession(sid, input)
            : null);
        if (!interjectFn) {
          result = {
            status: 'rejected',
            delivery: 'current_turn',
            reason: 'NATIVE_STEERING_UNSUPPORTED',
          };
        } else {
          result = await interjectFn(sessionId, { id: steerId, text: steerText });
        }
      } catch (error) {
        result = {
          status: 'unknown',
          delivery: 'current_turn',
          reason: error instanceof Error ? error.message : 'NATIVE_RECEIPT_UNAVAILABLE',
        };
      }

      if (result.status === 'accepted') {
        this.store.advanceDeliveredSeq(swarm.id, target.name, urgentSeq);
        receipts.push({
          target_name: target.name,
          delivery: 'mid_turn_steer',
          status: 'accepted',
          native_steer: 'supported',
          ...(result.native_message_id ? { native_message_id: result.native_message_id } : {}),
        });
      } else if (result.status === 'rejected') {
        receipts.push({
          target_name: target.name,
          delivery: 'queued_next_turn',
          status: 'rejected',
          native_steer: 'supported',
          reason: result.reason ?? 'STEER_REJECTED',
        });
      } else {
        // Honest uncertainty fence: never resend with a new key!
        this.clearWakeTimer(swarm.id, target.name);
        this.updateMemberStateAndEmit(
          swarm.id,
          target.name,
          {
            member_state: 'unknown',
            runtime_state: 'cold',
            last_error: {
              code: 'URGENT_STEER_UNCONFIRMED',
              message:
                result.reason ??
                'Native urgent steer receipt was unconfirmed; member is fenced in unknown state.',
            },
          },
          swarm.project_id,
        );
        receipts.push({
          target_name: target.name,
          delivery: 'unknown_fenced',
          status: 'unknown',
          native_steer: 'supported',
          reason: result.reason ?? 'URGENT_STEER_UNCONFIRMED',
        });
      }
    }
    return receipts;
  }

  private assertSwarmArtifactIdsAuthorized(
    swarmId: string,
    grant: Grant,
    artifactIds: readonly string[],
  ): string[] {
    if (artifactIds.length === 0) return [];
    const allowed = new Set<string>([
      ...(grant.artifact_ids ?? []),
      ...this.store.listSwarmArtifactIds(swarmId),
    ]);
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const artifactId of artifactIds) {
      if (!allowed.has(artifactId)) {
        fail(
          'SCOPE_DENIED',
          `Artifact "${artifactId}" is not authorized for Swarm "${swarmId}".`,
        );
      }
      if (!seen.has(artifactId)) {
        seen.add(artifactId);
        unique.push(artifactId);
      }
    }
    return unique;
  }

  /**
   * Authoritative MCP tool dispatch entry wired from `Host.scopedSwarmTool`.
   * Caller identity is derived solely from the authenticated `grant`, never from tool arguments.
   */
  async invoke(
    grant: Grant,
    tool: string,
    rawArgs: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const { swarm, member } = this.authenticateCaller(grant);
    this.assertToolDepth(member, tool);
    this.memberActivityMs.set(this.memberKey(swarm.id, member.name), this.nowMs());

    let data: Record<string, unknown>;
    switch (tool) {
      case 'swarm_status': {
        swarmToolSchemas.swarm_status.parse(rawArgs);
        const snap = this.store.snapshot(swarm.id);
        data = {
          swarm: {
            id: snap.swarm.id,
            title: snap.swarm.title,
            goal: snap.swarm.goal,
            status: snap.swarm.status,
            attention_reason: snap.swarm.attention_reason,
            permission_ceiling: snap.swarm.permission_ceiling,
            epoch: snap.swarm.epoch,
            board_head_seq: snap.swarm.board_head_seq,
          },
          overview: snap.swarm.overview,
          budget: snap.budget,
          your_identity: {
            name: member.name,
            role: member.role,
            depth: member.depth,
            permission: member.permission,
            checkout_id: member.checkout_id,
          },
          members: this.memberProbes(snap.swarm, snap.members).map(({ member: m, ...probe }) => ({
            last_activity_age_ms: Math.max(0, this.nowMs() - probe.last_activity_ms),
            activity_phase: probe.activity_phase,
            activity_source: probe.activity_source,
            waiting_for: probe.scheduler?.state === 'queued' ? 'queue' : probe.waiting_for,
            running_commands_count: probe.running_commands_count,
            local_process_alive: probe.local_process_alive,
            name: m.name,
            provider: m.provider,
            node_id: m.node_id,
            role: m.role,
            depth: m.depth,
            spawned_by: m.spawned_by,
            origin: m.origin,
            model: m.model,
            reasoning_effort: m.reasoning_effort,
            pending_model_switch: m.pending_model_switch,
            permission: m.permission,
            workspace_mode: m.workspace_mode,
            checkout_id: m.checkout_id,
            member_state: m.member_state,
            runtime_state: m.runtime_state,
            delivered_seq: m.delivered_seq,
            pending_wake_seq: m.pending_wake_seq,
            verified_tree_oid: m.verified_tree_oid,
            last_error: sanitizeSwarmMemberError(m.last_error),
          })),
          paused_loop_edges: snap.active_loop_edges.filter((edge) => edge.paused),
          authorized_slots:
            member.depth === 0
              ? snap.authorized_slots
                  .filter((slot) => slot.max_instances > 0)
                  .map((slot) => ({
                    slot_id: slot.slot_id,
                    provider: slot.provider,
                    node_id: slot.node_id,
                    model: slot.model,
                    ...(slot.model_provider ? { model_provider: slot.model_provider } : {}),
                    reasoning_effort: slot.reasoning_effort,
                    spawned_count: slot.spawned_count,
                    display_label: slot.display_label,
                  }))
              : [],
        };
        break;
      }

      case 'swarm_post': {
        const args = swarmToolSchemas.swarm_post.parse(rawArgs);
        const liveHostModeForPost = this.readHostConversationPermissionMode(
          swarm.project_id,
          swarm.host_conversation_id,
        );
        const taskGrantAction = this.validateAndBuildTaskReadGrant(
          swarm,
          member,
          {
            external_read_dirs: args.external_read_dirs,
            public_web_read: args.public_web_read,
            public_web_origins: args.public_web_origins,
            task_workstream_id: args.task_workstream_id,
            revoke_task_read_grant: args.revoke_task_read_grant,
          },
          liveHostModeForPost,
        );
        if (taskGrantAction.requested) {
          const workerMentions = args.mentions.filter(
            (name) => name !== 'all' && name !== SWARM_COORDINATOR_NAME,
          );
          if (workerMentions.length === 0) {
            fail(
              'INVALID_REQUEST',
              'Per-task read-only grant parameters on swarm_post require explicit worker recipient(s) in mentions[].',
            );
          }
        }
        const validatedArtifactIds = this.assertSwarmArtifactIdsAuthorized(
          swarm.id,
          grant,
          args.artifact_ids,
        );
        const turnKey = this.memberKey(swarm.id, member.name);
        this.memberActivityMs.set(turnKey, this.nowMs());
        this.turnPostCount.set(turnKey, (this.turnPostCount.get(turnKey) ?? 0) + 1);

        // Batch B: Automatically collect & verify Host-attested evidence (anti-forgery).
        const evidencePort = this.createEvidencePort(swarm.project_id);
        const memberGrants = this.collectMemberGrantIds(swarm.id, member);
        const collected = await collectPostAttestedEvidence({
          host: evidencePort,
          member,
          memberGrantIds: memberGrants,
          activeGrantId: grant.id,
          kind: args.kind,
          explicitOpIds: args.evidence_op_ids,
        });
        const turnSignals = extractTurnEvidenceSignals(evidencePort, grant.id);

        const routed = this.router.routePost(
          swarm.id,
          member.name,
          {
            idempotency_key: args.idempotency_key,
            kind: args.kind,
            priority: args.priority,
            body: args.body,
            mentions: args.mentions,
            reply_to_seq: args.reply_to_seq,
            artifact_ids: validatedArtifactIds,
            evidence_op_ids: args.evidence_op_ids,
            attested_evidence: collected.evidence,
          },
          { had_external_evidence: turnSignals.had_external_evidence },
        );

        // Batch C: Automatic verified_tree_oid anchoring when a Verifier on target_checkout
        // posts a passing, non-stale verdict backed by Host-attested evidence.
        let anchoredVerification: {
          checkout_id: string;
          verified_tree_oid: string;
          target_member?: string;
          landing_id?: string;
        } | null = null;
        if (
          args.kind === 'result' &&
          !routed.replayed &&
          member.workspace_mode === 'target_checkout' &&
          collected.evidence &&
          collected.evidence.stale_against_current_tree !== true &&
          collected.evidence.operations.length > 0 &&
          collected.evidence.operations.every(
            (op) =>
              op.status === 'succeeded' &&
              (op.exit_code === null || op.exit_code === undefined || op.exit_code === 0) &&
              op.timed_out !== true &&
              op.cancelled !== true,
          )
        ) {
          const verifiedWs = await this.getWorkspaceSnapshot(swarm.project_id, member.checkout_id);
          if (verifiedWs.tree_oid) {
            const ownerMember = this.store
              .listMembers(swarm.id)
              .find(
                (m) =>
                  m.workspace_mode === 'worktree' && m.checkout_id === member.checkout_id,
              );
            if (ownerMember) {
              this.store.setMemberVerifiedTreeOid(swarm.id, ownerMember.name, verifiedWs.tree_oid);
              anchoredVerification = {
                checkout_id: member.checkout_id,
                verified_tree_oid: verifiedWs.tree_oid,
                target_member: ownerMember.name,
              };
            }
            const activeStaging = this.store.findActiveStagingLanding(swarm.id);
            if (activeStaging && activeStaging.staging_checkout_id === member.checkout_id) {
              this.store.updateLanding(swarm.id, activeStaging.id, {
                verified_tree_oid: verifiedWs.tree_oid,
              });
              anchoredVerification = {
                checkout_id: member.checkout_id,
                verified_tree_oid: verifiedWs.tree_oid,
                ...(anchoredVerification?.target_member
                  ? { target_member: anchoredVerification.target_member }
                  : {}),
                landing_id: activeStaging.id,
              };
            }
          }
        }

        // Track 2: urgent delivery against currently working targets (native steer / DSH fallback).
        let urgentDeliveries: SwarmUrgentDeliveryReceipt[] = [];
        if (args.priority === 'urgent' && !routed.replayed && validatedArtifactIds.length === 0) {
          const workingTargets = routed.receipts
            .filter((r) => r.status === 'deferred_working')
            .map((r) => r.target_name);
          if (workingTargets.length > 0) {
            urgentDeliveries = await this.deliverUrgentToWorkingTargets(
              swarm,
              routed.message.seq,
              workingTargets,
              args.interrupt_if_unsteerable,
            );
          }
        }

        if (!routed.replayed) {
          if (taskGrantAction.requested) {
            const host = this.ports.host(swarm.project_id);
            for (const targetName of args.mentions) {
              if (targetName === 'all' || targetName === SWARM_COORDINATOR_NAME) continue;
              let targetMember: SwarmMemberRecord | null = null;
              try {
                targetMember = this.store.getMember(swarm.id, targetName);
              } catch {
                targetMember = null;
              }
              if (!targetMember || targetMember.role !== 'worker' || targetMember.member_state === 'killed') {
                continue;
              }
              if (taskGrantAction.revoke) {
                const hadGrant = Boolean(targetMember.task_read_grant);
                this.store.updateMemberState(swarm.id, targetMember.name, {
                  task_read_grant: null,
                });
                if (hadGrant && targetMember.active_grant_id) {
                  try {
                    host.store?.revoke?.(targetMember.active_grant_id, 'permission_changed');
                  } catch {}
                  this.executeMemberCancel(swarm, null, {
                    target_name: targetMember.name,
                    reason: 'Per-task read-only grant was revoked by @coordinator.',
                  });
                }
              } else {
                this.store.updateMemberState(swarm.id, targetMember.name, {
                  task_read_grant: taskGrantAction.grant
                    ? { ...taskGrantAction.grant, granted_at_seq: routed.message.seq }
                    : null,
                });
              }
            }
          } else if (
            member.role === 'coordinator' &&
            (args.kind === 'directive' || args.kind === 'handoff')
          ) {
            for (const targetName of args.mentions) {
              if (targetName === 'all' || targetName === SWARM_COORDINATOR_NAME) continue;
              try {
                const targetMember = this.store.getMember(swarm.id, targetName);
                if (
                  targetMember.role === 'worker' &&
                  targetMember.task_read_grant &&
                  (targetMember.member_state === 'waiting' || targetMember.member_state === 'stopped')
                ) {
                  this.reclaimTaskReadGrantIfFinished(swarm.id, targetMember.name);
                }
              } catch {}
            }
          }
          for (const receipt of routed.receipts) {
            if (receipt.status === 'deferred_working') {
              this.deferredUncountedWakes.add(this.memberKey(swarm.id, receipt.target_name));
            }
          }
        }
        for (const planned of routed.wakes) {
          this.scheduleWake(
            swarm.id,
            planned.member_name,
            member.name,
            computeWakeDebounceMs(args.kind, false, planned.priority),
          );
        }
        for (const breaker of routed.circuit_breakers) {
          if (breaker.escalated_to) {
            this.scheduleWake(swarm.id, breaker.escalated_to, null, 0);
          }
        }
        this.emit('swarm.board.posted', {
          swarm_id: swarm.id,
          project_id: swarm.project_id,
          seq: routed.message.seq,
          sender: member.name,
          kind: args.kind,
          priority: args.priority,
        });
        data = {
          seq: routed.message.seq,
          id: routed.message.id,
          replayed: routed.replayed,
          delivery_receipts: routed.receipts,
          ...(urgentDeliveries.length > 0 ? { urgent_deliveries: urgentDeliveries } : {}),
          ...(collected.evidence ? { attested_evidence: collected.evidence } : {}),
          ...(collected.unverified_refs.length > 0
            ? { unverified_evidence_refs: collected.unverified_refs }
            : {}),
          ...(anchoredVerification ? { verification_anchored: anchoredVerification } : {}),
          woken_members: routed.wakes.map((w) => w.member_name),
          soft_warnings: routed.soft_warnings,
          circuit_breakers: routed.circuit_breakers,
          budget: routed.budget,
        };
        break;
      }

      case 'swarm_read_board': {
        const args = swarmToolSchemas.swarm_read_board.parse(rawArgs);
        const page = this.store.readBoardMessages(swarm.id, {
          from_seq: args.from_seq,
          to_seq: args.to_seq,
          limit: args.limit,
          sender: args.sender,
          mentions_me: args.mentions_me,
          viewer_name: args.mentions_me ? member.name : undefined,
        });
        const firstSeq = page.messages[0]?.seq;
        const isContiguousUnfiltered =
          !args.sender &&
          !args.mentions_me &&
          (firstSeq === undefined || firstSeq <= member.delivered_seq + 1);
        const maxSeq = page.messages.reduce(
          (acc, item) => Math.max(acc, item.seq),
          member.delivered_seq,
        );
        const nextDeliveredSeq =
          isContiguousUnfiltered && maxSeq > member.delivered_seq ? maxSeq : member.delivered_seq;
        if (nextDeliveredSeq > member.delivered_seq) {
          this.store.advanceDeliveredSeq(swarm.id, member.name, nextDeliveredSeq);
        }
        return {
          board_head_seq: page.board_head_seq,
          delivered_seq: nextDeliveredSeq,
          has_more: page.has_more,
          messages: page.messages,
        };
      }

      case 'swarm_inspect_evidence': {
        const args = swarmToolSchemas.swarm_inspect_evidence.parse(rawArgs);
        const target = this.store.getMember(swarm.id, args.member_name);
        const targetGrants = this.collectMemberGrantIds(swarm.id, target);
        const inspected = await inspectSwarmMemberEvidence({
          host: this.createEvidencePort(swarm.project_id),
          target,
          targetGrantIds: targetGrants,
          op_id: args.op_id,
          include_output: args.include_output,
          stdout_offset: args.stdout_offset,
          stderr_offset: args.stderr_offset,
          limit: args.limit,
        });
        data = inspected as unknown as Record<string, unknown>;
        break;
      }

      case 'swarm_models': {
        const args = swarmToolSchemas.swarm_models.parse(rawArgs);
        const target = args.target_name
          ? this.store.getMember(swarm.id, args.target_name)
          : member;
        if (target.name !== member.name && !this.store.canManage(member.name)) {
          fail(
            'SCOPE_DENIED',
            `Member "${member.name}" is not authorized to inspect models for "${target.name}".`,
          );
        }
        const profile = this.ports.profiles.get(target.agent_profile_id);
        const catalog = this.ports.listModels
          ? await this.ports.listModels(target.agent_profile_id)
          : null;
        data = {
          target_name: target.name,
          agent_profile_id: target.agent_profile_id,
          provider: target.provider,
          node_id: target.node_id,
          current_model: target.model ?? profile.model ?? null,
          current_reasoning_effort: target.reasoning_effort ?? profile.reasoning_effort ?? null,
          pending_model_switch: target.pending_model_switch,
          catalog,
          scope_note:
            'Coordinator can inspect and switch models/efforts for itself and any managed member (including cross-vendor workers) via target_name; autonomous spawning without authorized_slot_id remains bounded to your own provider and agent profile.',
        };
        break;
      }

      case 'swarm_spawn': {
        const args = swarmToolSchemas.swarm_spawn.parse(rawArgs);
        const validatedArtifactIds = this.assertSwarmArtifactIdsAuthorized(
          swarm.id,
          grant,
          args.artifact_ids,
        );
        // Validate against SwarmStore's authoritative spawn schema BEFORE creating any Git worktrees.
        swarmSpawnInputSchema.parse({
          idempotency_key: args.idempotency_key,
          name: args.name,
          brief: args.brief,
          permission: args.permission,
          workspace: args.workspace,
          target_checkout_id: args.target_checkout_id,
          authorized_slot_id: args.authorized_slot_id,
          model: args.model,
          reasoning_effort: args.reasoning_effort,
          context_mode: args.context_mode,
          fork_from: args.fork_from,
          n: args.n,
          tasks: args.tasks,
          artifact_ids: validatedArtifactIds,
        });
        const host = this.ports.host(swarm.project_id);
        const plannedNames: string[] =
          args.tasks && args.tasks.length > 0
            ? args.tasks.map((_, i) => `${args.name}-${i + 1}`)
            : args.n && args.n > 1
              ? Array.from({ length: args.n }, (_, i) => `${args.name}-${i + 1}`)
              : [args.name];

        // Pre-check idempotency so replays never create duplicate Git worktrees.
        const existingIntent = this.db
          .prepare(
            'SELECT 1 FROM swarm_intents WHERE swarm_id = ? AND caller_name = ? AND idempotency_key = ?',
          )
          .get(swarm.id, member.name, args.idempotency_key);

        // Fail-closed live ceiling check: take the lower of stored swarm ceiling and live host
        // conversation permission mode so a failed downgrade sync can never spawn write workers.
        if (!existingIntent) {
          const liveHostMode = this.readHostConversationPermissionMode(
            swarm.project_id,
            swarm.host_conversation_id,
          );
          const effectiveCeiling: SwarmPermission =
            liveHostMode === 'read_only' ? 'read_only' : swarm.permission_ceiling;
          if (args.permission === 'workspace_full' && effectiveCeiling !== 'workspace_full') {
            fail(
              'SCOPE_DENIED',
              `Requested permission "workspace_full" exceeds the current Swarm permission ceiling ("${effectiveCeiling}"). Switch the host conversation to a writable permission mode (ask, auto, or full_access), or start a new Swarm with write permissions.`,
            );
          }
          if (
            args.allow_external_read === true &&
            liveHostMode !== 'full_access' &&
            liveHostMode !== 'auto' &&
            liveHostMode !== 'ask'
          ) {
            fail(
              'SCOPE_DENIED',
              'allow_external_read requires the host conversation to allow external reads (ask, auto, or full_access).',
            );
          }
          this.validateAndBuildTaskReadGrant(
            swarm,
            member,
            {
              external_read_dirs: args.external_read_dirs,
              public_web_read: args.public_web_read,
              public_web_origins: args.public_web_origins,
              task_workstream_id: args.task_workstream_id,
            },
            liveHostMode,
          );
        }

        const createdWorktrees = new Map<
          string,
          { checkout_id: string; physical_checkout_key: string }
        >();
        const createdWorktreeIds: string[] = [];
        let worktreeSnapshot: SwarmPrimarySnapshotResult | null = null;

        if (!existingIntent && args.workspace === 'worktree') {
          if (args.permission === 'read_only') {
            fail('INVALID_REQUEST', 'read_only members cannot allocate an isolated worktree.');
          }
          if (this.ports.workspaces || this.ports.readWorkspaceSnapshot) {
            const primaryHeadOid = await this.getWorkspaceHeadOid(
              swarm.project_id,
              PRIMARY_CHECKOUT_ID,
            );
            if (!primaryHeadOid) {
              fail(
                'NON_GIT_WORKTREE_UNAVAILABLE',
                'Isolated worktree mode requires a Git repository with at least one commit; use workspace="inherit" for this project.',
              );
            }
            if (this.ports.workspaces) {
              const primaryRec = host.checkouts ? await host.checkouts.ensurePrimary() : null;
              const checkoutMode = primaryRec?.subproject_prefix ? 'sparse_subproject' : 'full';
              if (args.worktree_base !== 'head') {
                try {
                  const gitPort = this.createHostLandingGitPort(swarm.project_id);
                  worktreeSnapshot = (await gitPort.snapshotPrimary?.()) ?? null;
                } catch (err) {
                  const cause = publicError(err);
                  fail(
                    cause.code,
                    `No worker was created: the current workspace content could not be used as the worktree base. ${cause.message} Alternatives: worktree_base="head" starts from the last commit without uncommitted edits; workspace="inherit" works in the primary checkout.`,
                  );
                }
              }
              const baseRef = worktreeSnapshot?.commit_oid ?? primaryHeadOid;
              try {
                for (const targetName of plannedNames) {
                  const wtId = 'wt_' + randomUUID().replaceAll('-', '').slice(0, 12);
                  const branch = this.formatSwarmBranchName(swarm.id, targetName);
                  const created = await this.ports.workspaces.create(host, {
                    id: wtId,
                    ref: baseRef,
                    branch,
                    checkout_mode: checkoutMode,
                    defer_bootstrap: true, // The worker's first turn waits for it.
                  });
                  createdWorktreeIds.push(created.id);
                  this.worktreeSnapshotBases.set(
                    created.id,
                    worktreeSnapshot?.includes_uncommitted ? worktreeSnapshot.commit_oid : null,
                  );
                  const hostRec = host.checkouts.get(created.id);
                  createdWorktrees.set(targetName, {
                    checkout_id: created.id,
                    physical_checkout_key: hostRec.physical_key,
                  });
                }
              } catch (err) {
                for (const wtId of createdWorktreeIds) {
                  await this.ports.workspaces.rollbackCreated(host, wtId).catch(() => {});
                }
                const code = (err as { code?: string })?.code;
                if (code === 'GIT_UNAVAILABLE') {
                  fail(
                    'NON_GIT_WORKTREE_UNAVAILABLE',
                    'Isolated worktree mode requires a Git repository with at least one commit.',
                  );
                }
                throw err;
              }
            }
          }
        }

        const resolvePhysicalKey = (checkoutId: string | undefined): string | null => {
          if (!checkoutId) return null;
          return host.checkouts?.getOptional(checkoutId)?.physical_key ?? null;
        };

        const beforeSpawnWakeCount = this.store.getSwarm(swarm.id).epoch_wake_count;
        let spawned: ReturnType<SwarmStore['spawnMembers']>;
        try {
          spawned = this.store.spawnMembers(
            swarm.id,
            member.name,
            {
              idempotency_key: args.idempotency_key,
              name: args.name,
              brief: args.brief,
              permission: args.permission,
              ...(args.allow_external_read !== undefined
                ? { allow_external_read: args.allow_external_read }
                : {}),
              ...(args.external_read_dirs !== undefined
                ? { external_read_dirs: args.external_read_dirs }
                : {}),
              ...(args.public_web_read !== undefined
                ? { public_web_read: args.public_web_read }
                : {}),
              ...(args.public_web_origins !== undefined
                ? { public_web_origins: args.public_web_origins }
                : {}),
              ...(args.task_workstream_id !== undefined
                ? { task_workstream_id: args.task_workstream_id }
                : {}),
              workspace: args.workspace,
              target_checkout_id: args.target_checkout_id,
              authorized_slot_id: args.authorized_slot_id,
              model: args.model,
              reasoning_effort: args.reasoning_effort,
              context_mode: args.context_mode,
              fork_from: args.fork_from,
              n: args.n,
              tasks: args.tasks,
              artifact_ids: validatedArtifactIds,
            },
            {
              resolveMember: (spec) => {
                const memberId = 'sm_' + randomUUID().replaceAll('-', '').slice(0, 16);
                const allocated = createdWorktrees.get(spec.name);
                const physicalKey =
                  allocated?.physical_checkout_key ??
                  (spec.workspace === 'target_checkout'
                    ? resolvePhysicalKey(args.target_checkout_id)
                    : spec.workspace === 'inherit'
                      ? (member.physical_checkout_key ?? resolvePhysicalKey(member.checkout_id))
                      : null);
                return {
                  member_id: memberId,
                  ...(allocated ? { checkout_id: allocated.checkout_id } : {}),
                  ...(physicalKey ? { physical_checkout_key: physicalKey } : {}),
                  ephemeral_dsh_home:
                    spec.provider === 'dsh'
                      ? this.ephemeralDshHomePath(swarm.project_id, swarm.id, memberId)
                      : null,
                };
              },
            },
          );
        } catch (err) {
          if (this.ports.workspaces) {
            for (const wtId of createdWorktreeIds) {
              await this.ports.workspaces.rollbackCreated(host, wtId).catch(() => {});
            }
          }
          throw err;
        }
        if (spawned.replayed && createdWorktreeIds.length > 0 && this.ports.workspaces) {
          for (const wtId of createdWorktreeIds) {
            await this.ports.workspaces.rollbackCreated(host, wtId).catch(() => {});
          }
        }

        // Batch B: Resolve Two-Tier context transfer (native_fork vs deterministic Structured Handoff Pack).
        let contextTransfer: 'fresh' | 'native_fork' | 'structured_handoff' = 'fresh';
        let degradeReason: string | null = null;
        let forkAnchorSessionId: string | null = null;

        if (!spawned.replayed && spawned.members.length > 0) {
          const sampleTarget = spawned.members[0]!;
          const requestedMode =
            args.context_mode === 'fork' || args.fork_from ? 'fork' : 'fresh';
          if (requestedMode === 'fork') {
            const sourceName = args.fork_from ?? member.name;
            let sourceMember: SwarmMemberRecord | null = null;
            try {
              sourceMember = this.store.getMember(swarm.id, sourceName);
            } catch {
              sourceMember = null;
            }
            const lastSettled = sourceMember
              ? this.getLastSettledMemberSession(swarm.id, sourceMember.name)
              : null;
            const settledSessionId = lastSettled?.session_id ?? null;
            let forkIneligibleReason: string | null = null;
            if (settledSessionId && this.ports.sessions.forkEligibility) {
              try {
                const check = this.ports.sessions.forkEligibility(
                  settledSessionId,
                  'after',
                );
                if (!check.allowed) {
                  forkIneligibleReason = check.reason ?? 'CONVERSATION_FORK_UNAVAILABLE';
                }
              } catch (err) {
                forkIneligibleReason = publicError(err).code;
              }
            }
            const targetCapabilities = providerCapabilities(sampleTarget.provider);
            const resolution = resolveContextTransfer({
              requested_mode: 'fork',
              source_member: sourceMember,
              source_settled_session_id: settledSessionId,
              source_settled_board_seq: lastSettled?.board_seq ?? 0,
              source_is_mid_turn: sourceMember?.member_state === 'working',
              target_provider: sampleTarget.provider,
              target_node_id: sampleTarget.node_id,
              target_profile_id: sampleTarget.agent_profile_id,
              provider_supports_native_fork: targetCapabilities.native_fork,
              provider_head_only_fork: targetCapabilities.native_fork_scope === 'head_only',
              source_fork_ineligible_reason: forkIneligibleReason,
            });
            contextTransfer = resolution.context_transfer;
            degradeReason = resolution.degrade_reason;
            forkAnchorSessionId = resolution.native_fork_from?.session_id ?? null;

            const currentSwarm = this.store.getSwarm(swarm.id);
            const recentBoard = this.store.readBoardMessages(swarm.id, { limit: 100 }).messages;

            if (resolution.context_transfer === 'native_fork' && resolution.native_fork_from) {
              for (const created of spawned.members) {
                if (resolution.inherited_delivered_seq > 0) {
                  this.store.advanceDeliveredSeq(
                    swarm.id,
                    created.name,
                    resolution.inherited_delivered_seq,
                  );
                }
                const boundaryDelta =
                  resolution.needs_fork_boundary_delta && sourceMember
                    ? buildForkBoundaryDelta({
                        source_member_name: sourceMember.name,
                        forked_after_session_id: resolution.native_fork_from.session_id,
                        forked_after_seq: resolution.inherited_delivered_seq,
                        caller_name: member.name,
                        target_name: created.name,
                        target_permission: created.permission,
                        target_workspace: created.workspace_mode,
                        brief: args.brief,
                        board_messages: recentBoard,
                        current_board_seq: currentSwarm.board_head_seq,
                      })
                    : undefined;
                this.pendingTransfer.set(this.memberKey(swarm.id, created.name), {
                  kind: 'native_fork',
                  source_session_id: resolution.native_fork_from.session_id,
                  boundary: 'after',
                  ...(boundaryDelta ? { prefix_xml: boundaryDelta } : {}),
                });
              }
            } else if (resolution.context_transfer === 'structured_handoff') {
              const wsSnapshot = await this.getWorkspaceSnapshot(
                swarm.project_id,
                sampleTarget.checkout_id,
              );
              for (const created of spawned.members) {
                const pack = buildStructuredHandoffPack({
                  swarm_id: swarm.id,
                  title: currentSwarm.title,
                  goal: currentSwarm.goal,
                  overview: currentSwarm.overview,
                  caller_name: member.name,
                  caller_role: member.role,
                  target_name: created.name,
                  target_role: created.role,
                  target_permission: created.permission,
                  target_workspace: created.workspace_mode,
                  brief: args.brief,
                  workspace_state: wsSnapshot,
                  board_messages: recentBoard,
                  spawn_board_seq: currentSwarm.board_head_seq,
                  source_member_name: sourceMember?.name ?? args.fork_from ?? member.name,
                  degrade_reason: resolution.degrade_reason,
                  current_epoch: currentSwarm.epoch,
                });
                this.pendingTransfer.set(this.memberKey(swarm.id, created.name), {
                  kind: 'structured_handoff',
                  prefix_xml: pack.text,
                  covered_board_seq: currentSwarm.board_head_seq,
                });
              }
            }
          } else if (sampleTarget.origin === 'user_specified') {
            // Cross-vendor user-specified worker onboarding: attach structured handoff context cleanly.
            const currentSwarm = this.store.getSwarm(swarm.id);
            const recentBoard = this.store.readBoardMessages(swarm.id, { limit: 100 }).messages;
            const wsSnapshot = await this.getWorkspaceSnapshot(
              swarm.project_id,
              sampleTarget.checkout_id,
            );
            contextTransfer = 'structured_handoff';
            degradeReason =
              sampleTarget.provider !== member.provider ? 'cross_vendor' : 'cross_profile';
            for (const created of spawned.members) {
              const pack = buildStructuredHandoffPack({
                swarm_id: swarm.id,
                title: currentSwarm.title,
                goal: currentSwarm.goal,
                overview: currentSwarm.overview,
                caller_name: member.name,
                caller_role: member.role,
                target_name: created.name,
                target_role: created.role,
                target_permission: created.permission,
                target_workspace: created.workspace_mode,
                brief: args.brief,
                workspace_state: wsSnapshot,
                board_messages: recentBoard,
                spawn_board_seq: currentSwarm.board_head_seq,
                source_member_name: member.name,
                degrade_reason:
                  sampleTarget.provider !== member.provider ? 'cross_vendor' : 'cross_profile',
                current_epoch: currentSwarm.epoch,
              });
              this.pendingTransfer.set(this.memberKey(swarm.id, created.name), {
                kind: 'structured_handoff',
                prefix_xml: pack.text,
                covered_board_seq: currentSwarm.board_head_seq,
              });
            }
          }

          if (
            spawned.members.length > 0 &&
            this.store.getSwarm(swarm.id).epoch_wake_count === beforeSpawnWakeCount
          ) {
            this.store.incrementEpochWakeCount(swarm.id, spawned.members.length);
          }
          for (const created of spawned.members) {
            this.scheduleWake(swarm.id, created.name, member.name, 0);
          }
          this.emit('swarm.members.spawned', {
            swarm_id: swarm.id,
            project_id: swarm.project_id,
            caller: member.name,
            members: spawned.members.map((m) => m.name),
            context_transfer: contextTransfer,
          });
        }
        const enrolledWorkers = this.store.countEnrolledWorkers(swarm.id);
        data = {
          replayed: spawned.replayed,
          ...(enrolledWorkers > SWARM_SOFT_ROSTER_WORKER_LIMIT
            ? { soft_warning: `Swarm has ${enrolledWorkers} enrolled workers (soft limit: ${SWARM_SOFT_ROSTER_WORKER_LIMIT}). Consider removing idle workers you no longer need.` }
            : {}),
          context_transfer: contextTransfer,
          ...(degradeReason ? { degrade_reason: degradeReason } : {}),
          ...(forkAnchorSessionId ? { fork_anchor_session_id: forkAnchorSessionId } : {}),
          ...(worktreeSnapshot
            ? {
                worktree_base: {
                  commit: worktreeSnapshot.commit_oid,
                  includes_uncommitted_edits: worktreeSnapshot.includes_uncommitted,
                  // Credential-like files and nested repositories stay in the primary checkout.
                  excluded_path_count: worktreeSnapshot.excluded_paths.length,
                  excluded_paths: worktreeSnapshot.excluded_paths.slice(0, 50),
                },
              }
            : {}),
          members: spawned.members.map((m) => ({
            name: m.name,
            member_id: m.member_id,
            provider: m.provider,
            depth: m.depth,
            permission: m.permission,
            workspace_mode: m.workspace_mode,
            checkout_id: m.checkout_id,
            model: m.model,
            reasoning_effort: m.reasoning_effort,
            pending_model_switch: m.pending_model_switch,
            member_state: m.member_state,
          })),
          brief_seqs: spawned.brief_messages.map((msg) => msg.seq),
        };
        break;
      }

      case 'swarm_kill': {
        const args = swarmToolSchemas.swarm_kill.parse(rawArgs);
        if (args.target_names !== undefined) {
          if (member.depth !== 0 || member.role !== 'coordinator') {
            fail('SCOPE_DENIED', 'Only the Coordinator may batch-kill workers with target_names.');
          }
          if (args.worktree_action === 'force_discard') {
            fail(
              'INVALID_REQUEST',
              'Batch swarm_kill defaults to safe retirement and does not allow force_discard; use single-target swarm_kill for explicit force_discard.',
            );
          }
          const requestedNames = [...new Set(args.target_names)];
          const batchRequestHash = hash(
            canonical({
              operation: 'kill_batch',
              swarm_id: swarm.id,
              caller_name: member.name,
              target_names: requestedNames,
              worktree_action: args.worktree_action,
              reason: args.reason ?? null,
            }),
          );
          const existingBatchIntent = this.store.lookupIntent(
            swarm.id,
            member.name,
            args.idempotency_key,
          );
          if (existingBatchIntent) {
            if (existingBatchIntent.request_hash !== batchRequestHash) {
              fail(
                'IDEMPOTENCY_CONFLICT',
                `Idempotency key "${args.idempotency_key}" was already used for a different batch swarm_kill request.`,
              );
            }
            const cached = JSON.parse(existingBatchIntent.result_json) as Record<string, unknown>;
            data = { ...cached, replayed: true };
            break;
          }

          const initialMembers = this.store.listMembers(swarm.id);
          const initialDepthByName = new Map(initialMembers.map((m) => [m.name, m.depth]));
          // Retire deeper helpers before their parents so retiring [parent, child] in one call succeeds.
          const executionOrder = [...requestedNames].sort(
            (a, b) => (initialDepthByName.get(b) ?? 0) - (initialDepthByName.get(a) ?? 0),
          );

          const evaluateBatchRetireSafety = (targetName: string): string | null => {
            const freshSwarm = this.store.getSwarm(swarm.id);
            const allMembers = this.store.listMembers(swarm.id);
            const liveTarget = allMembers.find((m) => m.name === targetName);
            if (!liveTarget) return 'not_found';
            if (liveTarget.role === 'coordinator' || liveTarget.name === SWARM_COORDINATOR_NAME) {
              return 'cannot_kill_coordinator';
            }
            if (liveTarget.member_state === 'killed') return 'already_killed';
            if (liveTarget.member_state === 'unknown') return 'unknown_fenced';
            const targetKey = this.memberKey(swarm.id, targetName);
            if (
              liveTarget.member_state === 'working' ||
              liveTarget.member_state === 'queued' ||
              liveTarget.member_state === 'spawning' ||
              liveTarget.member_state === 'killing' ||
              liveTarget.active_session_id !== null ||
              this.inFlightTurns.has(targetKey) ||
              this.wakeTimers.has(targetKey)
            ) {
              return 'member_busy';
            }
            if (
              liveTarget.member_state === 'waiting' &&
              liveTarget.pending_wake_seq > liveTarget.delivered_seq
            ) {
              return 'pending_wake';
            }
            for (const ws of freshSwarm.overview.workstreams) {
              if (SWARM_TERMINAL_WORKSTREAM_STATUSES.has(ws.status)) continue;
              if (
                ws.owner === targetName ||
                (liveTarget.checkout_id !== PRIMARY_CHECKOUT_ID &&
                  ws.checkout_id === liveTarget.checkout_id)
              ) {
                return 'in_active_workstream';
              }
            }
            if (allMembers.some((m) => m.spawned_by === targetName && m.member_state !== 'killed')) {
              return 'has_active_children';
            }
            if (liveTarget.workspace_mode === 'worktree') {
              if (
                allMembers.some(
                  (m) =>
                    m.name !== targetName &&
                    m.member_state !== 'killed' &&
                    m.checkout_id === liveTarget.checkout_id,
                )
              ) {
                return 'shared_worktree_checkout';
              }
              const activeLanding = this.store.listLandings(swarm.id).some(
                (l) =>
                  (l.status === 'planning' ||
                    l.status === 'staging' ||
                    l.status === 'conflict' ||
                    l.status === 'verifying' ||
                    l.status === 'held_for_user') &&
                  (l.member_names.includes(targetName) ||
                    l.staging_checkout_id === liveTarget.checkout_id),
              );
              if (activeLanding) return 'active_landing';
            }
            // Reuse P0 runtime safety check for unsettled sessions, leases, durable turns, and host ops.
            const runtimeCheck = this.canHibernateWorkerRuntime({
              conversationId: liveTarget.conversation_id,
            });
            if (runtimeCheck && !runtimeCheck.allowed) {
              return runtimeCheck.reason;
            }
            return null;
          };

          type BatchKillEntry = {
            target_name: string;
            status: 'retired' | 'skipped';
            reason?: string;
            replayed?: boolean;
            cleanup_pending?: boolean;
            worktree_cleanup?: {
              removed: boolean;
              preserved: boolean;
              warning: string | null;
            } | null;
          };
          const outcomeByName = new Map<string, BatchKillEntry>();

          for (const targetName of executionOrder) {
            const preSkip = evaluateBatchRetireSafety(targetName);
            if (preSkip) {
              outcomeByName.set(targetName, {
                target_name: targetName,
                status: 'skipped',
                reason: preSkip,
              });
              continue;
            }
            try {
              const rawItemKey = `${args.idempotency_key}__${targetName}`;
              const itemKey =
                rawItemKey.length <= 100
                  ? rawItemKey
                  : `${args.idempotency_key.slice(0, 60)}__${hash(rawItemKey).slice(7, 23)}`;
              const result = await this.executeMemberKill(this.store.getSwarm(swarm.id), member.name, {
                target_name: targetName,
                idempotency_key: itemKey,
                worktree_action: args.worktree_action,
                beforeKillCheck: () => evaluateBatchRetireSafety(targetName),
              });
              if (result.skipped_reason) {
                outcomeByName.set(targetName, {
                  target_name: targetName,
                  status: 'skipped',
                  reason: result.skipped_reason,
                });
              } else {
                outcomeByName.set(targetName, {
                  target_name: targetName,
                  status: 'retired',
                  replayed: result.replayed,
                  ...(result.worktree_cleanup?.warning ? { cleanup_pending: true } : {}),
                  ...(result.worktree_cleanup ? { worktree_cleanup: result.worktree_cleanup } : {}),
                });
              }
            } catch (err) {
              const code =
                err && typeof err === 'object' && 'code' in err
                  ? String((err as { code?: unknown }).code)
                  : '';
              if (code === 'UNLANDED_WORKTREE_CHANGES') {
                outcomeByName.set(targetName, {
                  target_name: targetName,
                  status: 'skipped',
                  reason: 'unlanded_worktree_changes',
                });
              } else {
                throw err;
              }
            }
          }

          const results = requestedNames.map((n) => outcomeByName.get(n)!);
          const batchPayload = {
            mode: 'batch' as const,
            replayed: false,
            ...(args.reason ? { reason: args.reason } : {}),
            results,
            retired_count: results.filter((r) => r.status === 'retired').length,
            skipped_count: results.filter((r) => r.status === 'skipped').length,
          };
          this.store.recordIntent(
            swarm.id,
            member.name,
            args.idempotency_key,
            'kill_batch',
            batchRequestHash,
            batchPayload,
          );
          data = batchPayload;
        } else {
          const result = await this.executeMemberKill(swarm, member.name, {
            target_name: args.target_name!,
            idempotency_key: args.idempotency_key,
            worktree_action: args.worktree_action,
          });
          data = {
            replayed: result.replayed,
            member: {
              name: result.killed!.member.name,
              member_state: result.killed!.member.member_state,
            },
            orphaned_children: result.killed!.orphaned_children,
            ...(result.worktree_cleanup ? { worktree_cleanup: result.worktree_cleanup } : {}),
          };
        }
        break;
      }

      case 'swarm_cancel_turn': {
        const args = swarmToolSchemas.swarm_cancel_turn.parse(rawArgs);
        data = this.executeMemberCancel(swarm, member.name, {
          target_name: args.target_name,
          reason: args.reason,
        });
        break;
      }

      case 'swarm_overview_update': {
        const args = swarmToolSchemas.swarm_overview_update.parse(rawArgs);
        const prevWorkstreams = swarm.overview.workstreams;
        const updatedSwarm = this.store.updateOverview(swarm.id, member.name, {
          idempotency_key: args.idempotency_key,
          title: args.title,
          goal: args.goal,
          workstreams: args.workstreams,
          decisions: args.decisions,
        });
        if (args.workstreams) {
          const allMembers = this.store.listMembers(swarm.id);
          const activeStaging = this.store.findActiveStagingLanding(swarm.id);
          for (const ws of args.workstreams) {
            if (!ws.verified_tree_oid) continue;
            const ownerMember =
              (ws.owner ? allMembers.find((m) => m.name === ws.owner) : undefined) ??
              (ws.checkout_id
                ? allMembers.find(
                    (m) => m.workspace_mode === 'worktree' && m.checkout_id === ws.checkout_id,
                  )
                : undefined);
            if (ownerMember) {
              this.store.setMemberVerifiedTreeOid(swarm.id, ownerMember.name, ws.verified_tree_oid);
            }
            if (activeStaging && ws.checkout_id && activeStaging.staging_checkout_id === ws.checkout_id) {
              this.store.updateLanding(swarm.id, activeStaging.id, {
                verified_tree_oid: ws.verified_tree_oid,
              });
            }
          }
          for (const m of allMembers) {
            if (m.role !== 'worker' || !m.task_read_grant?.workstream_id) continue;
            const boundWs = updatedSwarm.overview.workstreams.find(
              (ws) => ws.id === m.task_read_grant?.workstream_id,
            );
            if (!boundWs || SWARM_TERMINAL_WORKSTREAM_STATUSES.has(boundWs.status)) {
              this.store.updateMemberState(swarm.id, m.name, { task_read_grant: null });
            }
          }
        }
        this.emit('swarm.overview_updated', {
          swarm_id: swarm.id,
          project_id: swarm.project_id,
          caller: member.name,
          title: updatedSwarm.title,
          goal: updatedSwarm.goal,
        });
        const nextWorkstreams = updatedSwarm.overview.workstreams;
        const remaining = nextWorkstreams.filter((ws) => !SWARM_TERMINAL_WORKSTREAM_STATUSES.has(ws.status));
        data = {
          title: updatedSwarm.title,
          goal: updatedSwarm.goal,
          overview: updatedSwarm.overview,
        };
        const summary = (items: typeof nextWorkstreams) => ({
          count: items.length,
          ids: items.slice(0, 10).map((ws) => ws.id),
        });
        if (remaining.length) data.remaining_non_terminal = summary(remaining);
        if (args.workstreams) {
          const nextIds = new Set(nextWorkstreams.map((ws) => ws.id));
          const dropped = prevWorkstreams.filter(
            (ws) => !SWARM_TERMINAL_WORKSTREAM_STATUSES.has(ws.status) && !nextIds.has(ws.id),
          );
          if (dropped.length) data.dropped_non_terminal = summary(dropped);
        }
        break;
      }

      case 'swarm_switch_model': {
        const args = swarmToolSchemas.swarm_switch_model.parse(rawArgs);
        data = await this.executeMemberSwitchModel(swarm, member.name, {
          target_name: args.target_name,
          model: args.model,
          reasoning_effort: args.reasoning_effort,
          cancel_active_turn: args.cancel_active_turn,
          reason: args.reason,
        });
        break;
      }

      case 'swarm_land_plan': {
        const args = swarmToolSchemas.swarm_land_plan.parse(rawArgs);
        const plan = await this.executeLandPlanInternal(swarm, args.member_names);
        data = { ...plan };
        break;
      }

      case 'swarm_land_execute': {
        const args = swarmToolSchemas.swarm_land_execute.parse(rawArgs);
        const executed = await this.executeLandRunInternal(swarm, {
          member_names: args.member_names,
          idempotency_key: args.idempotency_key,
          stage_only: args.stage_only,
          allow_stale_verification: args.allow_stale_verification,
        });
        data = { ...executed };
        break;
      }

      default:
        fail('INVALID_REQUEST', `Unsupported Swarm tool "${tool}".`);
    }

    const piggyback = this.router.consumePiggybackDelta(swarm.id, member.name);
    if (piggyback) {
      const { messages: _omitted, ...compactPiggyback } = piggyback;
      void _omitted;
      data.piggyback_delta = compactPiggyback;
    }
    return data;
  }

  /** Owner-facing Coordinator RPC entry (`swarm.*`), never exposed to agents. */
  async ownerInvoke(method: string, params: unknown, interjectionId?: string): Promise<unknown> {
    try {
      switch (method) {
        case 'swarm.start': {
          let displayPrompt: string | undefined;
          let strictStartParams: unknown = params;
          if (params && typeof params === 'object' && !Array.isArray(params)) {
            const raw = params as Record<string, unknown>;
            if (typeof raw.display_prompt === 'string') {
              displayPrompt = raw.display_prompt;
              const { display_prompt: _ignored, ...rest } = raw;
              strictStartParams = rest;
            }
          }
          const input = swarmOwnerProcedures['swarm.start'].parse(strictStartParams);
          this.ports.host(input.project_id);
          const hostConv = this.lookupHostConversation(
            input.project_id,
            input.host_conversation_id,
          );
          const profile = this.ports.profiles.get(hostConv.agent_profile_id);
          const provider = normalizeProvider(profile.provider);
          const attachments = input.attachments ?? [];
          if (attachments.length > 0) {
            this.ports.validateAttachments?.(input.project_id, profile.provider, attachments);
          }
          const swarmId = 'swarm_' + randomUUID().replaceAll('-', '').slice(0, 16);
          const coordinatorMemberId = 'sm_' + randomUUID().replaceAll('-', '').slice(0, 16);
          const ephemeralDshHome =
            provider === 'dsh'
              ? this.ephemeralDshHomePath(input.project_id, swarmId, coordinatorMemberId)
              : null;
          const created = this.store.createSwarm({
            swarm_id: swarmId,
            project_id: input.project_id,
            host_conversation_id: input.host_conversation_id,
            title: input.title,
            goal: input.goal,
            initial_prompt: input.prompt,
            attachments,
            permission_ceiling: input.permission_ceiling,
            write_ceiling_confirmed: input.write_ceiling_confirmed,
            base_mode: input.base_mode,
            idempotency_key: input.idempotency_key ?? 'swarm_start_' + swarmId,
            coordinator: {
              member_id: coordinatorMemberId,
              agent_profile_id: profile.id,
              provider,
              node_id: profile.node_id,
              model: hostConv.model ?? profile.model ?? null,
              model_provider:
                provider === 'dsh'
                  ? (hostConv.model_provider ?? profile.model_provider ?? null)
                  : null,
              reasoning_effort: hostConv.reasoning_effort ?? profile.reasoning_effort ?? null,
              checkout_id: hostConv.checkout_id,
              ephemeral_dsh_home: ephemeralDshHome,
            },
            authorized_slots: input.authorized_slots,
          });
          if (created.replayed) {
            return this.store.snapshot(created.swarm.id);
          }
          const initialUserText =
            displayPrompt && displayPrompt.trim().length > 0
              ? displayPrompt.trim()
              : input.prompt
                ? '/swarm ' + input.prompt
                : '/swarm';
          this.pendingMainTurns.set(created.swarm.id, { text: initialUserText, interjectionIds: [] });
          this.pendingMainTurnTitleHint.set(
            created.swarm.id,
            input.title ?? (input.prompt || 'Attached files'),
          );
          if (attachments.length > 0) {
            this.pendingMainTurnAttachments.set(
              created.swarm.id,
              attachments.map((a) => ({ artifact_id: a.artifact_id })),
            );
          }
          const createdSlots = this.store.listAuthorizedSlots(created.swarm.id);
          if (createdSlots.length > 0) {
            this.pendingMainTurnSlots.set(
              created.swarm.id,
              createdSlots.map((slot) => toConversationTurnSwarmSlot(slot)),
            );
          }
          const hostCtx = this.ports.resolveHostConversationContext?.(input.host_conversation_id);
          if (hostCtx?.last_session_id) {
            this.hostParentSessionBySwarm.set(created.swarm.id, hostCtx.last_session_id);
          }
          if (!created.swarm.base_oid) {
            const headOid = await this.getWorkspaceHeadOid(
              input.project_id,
              hostConv.checkout_id,
            ).catch(() => null);
            if (headOid) this.store.updateSwarmBaseOid(created.swarm.id, headOid);
          }
          this.scheduleWake(created.swarm.id, SWARM_COORDINATOR_NAME, null, 0);
          this.emit('swarm.started', {
            swarm_id: created.swarm.id,
            project_id: created.swarm.project_id,
          });
          return this.store.snapshot(created.swarm.id);
        }

        case 'swarm.send': {
          let fromMainChat = false;
          let preferredSessionId: string | undefined;
          let awaitDispatch = false;
          let strictSendParams: unknown = params;
          if (params && typeof params === 'object' && !Array.isArray(params)) {
            const raw = params as Record<string, unknown>;
            if (
              'from_main_chat' in raw ||
              'preferred_session_id' in raw ||
              'await_dispatch' in raw
            ) {
              fromMainChat = raw.from_main_chat === true;
              if (typeof raw.preferred_session_id === 'string' && raw.preferred_session_id.trim()) {
                preferredSessionId = raw.preferred_session_id.trim();
              }
              awaitDispatch = raw.await_dispatch === true;
              const {
                from_main_chat: _fmc,
                preferred_session_id: _psi,
                await_dispatch: _ad,
                ...rest
              } = raw;
              strictSendParams = rest;
            }
          }
          const input = swarmOwnerProcedures['swarm.send'].parse(strictSendParams);
          const swarm = this.store.getSwarm(input.swarm_id);
          this.ports.host(swarm.project_id);
          const attachments = input.attachments ?? [];
          if (attachments.length > 0) {
            const coordMember = this.store.getMember(swarm.id, SWARM_COORDINATOR_NAME);
            const coordProfile = this.ports.profiles.get(coordMember.agent_profile_id);
            this.ports.validateAttachments?.(swarm.project_id, coordProfile.provider, attachments);
          }
          const attachmentIds = attachments.map((a) => a.artifact_id);
          const sendRequestHash = hash(
            canonical({
              operation: 'owner_send',
              swarm_id: input.swarm_id,
              text: input.text,
              attachment_ids: attachmentIds,
              priority: input.priority,
              interrupt_if_unsteerable: input.interrupt_if_unsteerable,
              authorized_slots: input.authorized_slots,
            }),
          );
          const sendResult = this.store.runInSavepoint('owner_send', () => {
            const existing = this.store.lookupIntent(
              swarm.id,
              '__owner__',
              input.idempotency_key,
            );
            if (existing) {
              if (existing.request_hash !== sendRequestHash) {
                fail(
                  'IDEMPOTENCY_CONFLICT',
                  `Idempotency key "${input.idempotency_key}" was already used for a different swarm.send request.`,
                );
              }
              return { replayed: true as const };
            }
            const updated = this.store.openNewEpoch(swarm.id);
            if (updated.status === 'needs_attention') {
              const coordCheck = this.store.getMember(swarm.id, SWARM_COORDINATOR_NAME);
              if (coordCheck.member_state !== 'unknown') {
                this.store.resumeSwarm(swarm.id);
              }
            }
            const addedSlots =
              input.authorized_slots.length > 0
                ? this.store.addAuthorizedSlots(swarm.id, updated.epoch, input.authorized_slots)
                : [];
            const routed = this.router.routePost(
              swarm.id,
              null,
              {
                idempotency_key: input.idempotency_key,
                kind: 'directive',
                priority: input.priority,
                body: input.text || 'Please inspect the attached files.',
                mentions: [SWARM_COORDINATOR_NAME],
                artifact_ids: attachmentIds,
                evidence_op_ids: [],
              },
              { is_user_origin: true },
            );
            this.store.recordIntent(
              swarm.id,
              '__owner__',
              input.idempotency_key,
              'owner_send',
              sendRequestHash,
              {
                epoch: updated.epoch,
                message_seq: routed.message.seq,
                message_id: routed.message.id,
              },
            );
            return {
              replayed: false as const,
              epoch: updated.epoch,
              routed,
              addedSlots,
            };
          });
          if (sendResult.replayed) {
            return this.store.snapshot(swarm.id);
          }
          let steeredCoordMidTurn = false;
          if (input.priority === 'urgent' && attachments.length === 0) {
            const urgentReceipts = await this.deliverUrgentToWorkingTargets(
              this.store.getSwarm(swarm.id),
              sendResult.routed.message.seq,
              [SWARM_COORDINATOR_NAME],
              input.interrupt_if_unsteerable,
            );
            steeredCoordMidTurn = urgentReceipts.some(
              (r) => r.target_name === SWARM_COORDINATOR_NAME && r.status === 'accepted',
            );
          } else if (
            input.priority === 'urgent' &&
            attachments.length > 0 &&
            input.interrupt_if_unsteerable
          ) {
            const workingCoord = this.store.getMember(swarm.id, SWARM_COORDINATOR_NAME);
            if (workingCoord.member_state === 'working' && workingCoord.active_session_id) {
              this.clearWakeTimer(swarm.id, SWARM_COORDINATOR_NAME);
              this.cancelActiveSessionQuietly(swarm.project_id, workingCoord);
              this.updateMemberStateAndEmit(
                swarm.id,
                SWARM_COORDINATOR_NAME,
                {
                  member_state: 'queued',
                  runtime_state: 'cold',
                  active_session_id: null,
                  active_grant_id: null,
                },
                swarm.project_id,
              );
            }
          }
          if (!steeredCoordMidTurn) {
            const displayText = fromMainChat
              ? input.text
              : input.text
                ? '/swarm ' + input.text
                : '';
            const pending = this.pendingMainTurns.get(swarm.id);
            const previous = pending?.text;
            const interjectionIds = pending?.interjectionIds ?? [];
            this.pendingMainTurns.set(swarm.id, {
              text: previous && displayText ? `${previous}\n\n${displayText}` : previous || displayText,
              interjectionIds: interjectionId ? [...interjectionIds, interjectionId] : interjectionIds,
              wakeInterjectionId: interjectionId,
            });
            if (attachments.length > 0) {
              const existingAttachments = this.pendingMainTurnAttachments.get(swarm.id) ?? [];
              const seen = new Set(existingAttachments.map((a) => a.artifact_id));
              const merged = [...existingAttachments];
              for (const a of attachments) {
                if (!seen.has(a.artifact_id)) {
                  seen.add(a.artifact_id);
                  merged.push({ artifact_id: a.artifact_id });
                }
              }
              this.pendingMainTurnAttachments.set(swarm.id, merged);
            }
            if (sendResult.addedSlots.length > 0) {
              const existingSlots = this.pendingMainTurnSlots.get(swarm.id) ?? [];
              const incomingSlots = sendResult.addedSlots.map((slot) =>
                toConversationTurnSwarmSlot(slot),
              );
              this.pendingMainTurnSlots.set(
                swarm.id,
                mergePendingMainTurnSlots(existingSlots, incomingSlots),
              );
            }
            if (preferredSessionId) {
              this.pendingMainTurnSessionId.set(swarm.id, preferredSessionId);
            }
          }
          const coordNow = this.store.getMember(swarm.id, SWARM_COORDINATOR_NAME);
          if (coordNow.member_state === 'waiting_for_user') {
            this.updateMemberStateAndEmit(
              swarm.id,
              SWARM_COORDINATOR_NAME,
              { member_state: 'queued' },
              swarm.project_id,
            );
          }
          // A direct owner message is tried now instead of waiting for the quota reset.
          this.releaseUsageLimitWait(swarm.id, SWARM_COORDINATOR_NAME);
          this.usageLimitHits.delete(this.memberKey(swarm.id, SWARM_COORDINATOR_NAME));
          this.emit('swarm.board.posted', {
            swarm_id: swarm.id,
            project_id: swarm.project_id,
            seq: sendResult.routed.message.seq,
            sender: null,
            kind: 'directive',
            priority: input.priority,
            epoch: sendResult.epoch,
          });
          if (awaitDispatch) {
            this.clearWakeTimer(swarm.id, SWARM_COORDINATOR_NAME);
            await this.dispatchMemberTurn(swarm.id, SWARM_COORDINATOR_NAME);
          } else {
            this.scheduleWake(swarm.id, SWARM_COORDINATOR_NAME, null, 0);
          }
          return this.store.snapshot(swarm.id);
        }

        case 'swarm.snapshot': {
          const input = swarmOwnerProcedures['swarm.snapshot'].parse(params);
          return this.store.snapshot(input.swarm_id, {
            recent_messages_limit: input.recent_messages_limit,
          });
        }

        case 'swarm.list': {
          const input = swarmOwnerProcedures['swarm.list'].parse(params);
          return {
            swarms: this.store.listSwarms(input.project_id, {
              include_closed: input.include_closed,
              host_conversation_id: input.host_conversation_id,
            }),
          };
        }

        case 'swarm.pause': {
          const input = swarmOwnerProcedures['swarm.pause'].parse(params);
          const swarm = this.store.pauseSwarm(input.swarm_id, input.reason);
          for (const member of this.store.listMembers(swarm.id)) {
            this.clearWakeTimer(swarm.id, member.name);
            this.targetedRetryAllowed.delete(this.memberKey(swarm.id, member.name));
          }
          this.emit('swarm.paused', {
            swarm_id: swarm.id,
            project_id: swarm.project_id,
            reason: input.reason ?? null,
          });
          this.notifyUsageLimitWaitChanged(swarm.id);
          return this.store.snapshot(swarm.id);
        }

        case 'swarm.resume': {
          const input = swarmOwnerProcedures['swarm.resume'].parse(params);
          const swarm = this.store.resumeSwarm(input.swarm_id, {
            open_new_epoch: input.open_new_epoch,
            extra_budget: input.extra_budget,
          });
          for (const member of this.store.listMembers(swarm.id)) {
            if (
              member.member_state === 'failed' &&
              member.pending_wake_seq > member.acked_seq &&
              member.delivered_seq >= member.pending_wake_seq
            ) {
              this.store.updateMemberState(swarm.id, member.name, {
                delivered_seq: Math.max(0, member.acked_seq),
              });
              this.scheduleWake(swarm.id, member.name, null, 0);
              continue;
            }
            if (member.member_state === 'waiting_for_user') {
              if (member.pending_wake_seq > member.delivered_seq) {
                this.updateMemberStateAndEmit(
                  swarm.id,
                  member.name,
                  { member_state: 'queued' },
                  swarm.project_id,
                );
                this.scheduleWake(swarm.id, member.name, null, 0);
              } else {
                this.updateMemberStateAndEmit(
                  swarm.id,
                  member.name,
                  { member_state: 'waiting' },
                  swarm.project_id,
                );
              }
              continue;
            }
            if (
              (member.member_state === 'waiting' ||
                (member.member_state === 'queued' && member.role === 'coordinator' &&
                  this.pendingMainTurns.has(swarm.id)) ||
                member.member_state === 'stopped' ||
                member.member_state === 'failed') &&
              member.pending_wake_seq > member.delivered_seq
            ) {
              this.scheduleWake(swarm.id, member.name, null, 0);
            }
          }
          this.reconcileUsageLimitWaits();
          this.emit('swarm.resumed', {
            swarm_id: swarm.id,
            project_id: swarm.project_id,
            epoch: swarm.epoch,
          });
          this.notifyUsageLimitWaitChanged(swarm.id);
          return this.store.snapshot(swarm.id);
        }

        case 'swarm.refill_budget': {
          const input = swarmOwnerProcedures['swarm.refill_budget'].parse(params);
          const updatedSwarm = input.open_new_epoch
            ? this.store.openNewEpoch(input.swarm_id, input.extra_wakes)
            : this.store.refillBudget(input.swarm_id, input.extra_wakes ?? 20);
          this.emit('swarm.budget_updated', {
            swarm_id: updatedSwarm.id,
            project_id: updatedSwarm.project_id,
            epoch: updatedSwarm.epoch,
            wake_limit: updatedSwarm.epoch_wake_limit,
          });
          return this.store.snapshot(input.swarm_id);
        }

        case 'swarm.reconcile_unknown': {
          const input = swarmOwnerProcedures['swarm.reconcile_unknown'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const target = this.store.getMember(swarm.id, input.member_name);
          const resolution = input.resolution === 'kill' ? 'killed' : input.resolution;
          if (
            resolution === 'killed' &&
            target.workspace_mode === 'worktree' &&
            input.worktree_action === 'require_landed'
          ) {
            const hasUnlanded = await this.computeHasUnlandedChanges(swarm, target);
            if (hasUnlanded) {
              fail(
                'UNLANDED_WORKTREE_CHANGES',
                `Member "${target.name}" has unlanded worktree changes; use keep_branch or force_discard to kill during reconciliation.`,
              );
            }
          }
          const prevMemberState = target.member_state;
          const prevRuntimeState = target.runtime_state;
          this.store.reconcileUnknownMember(
            input.swarm_id,
            input.member_name,
            resolution,
            input.note,
          );
          const reconciledMember = this.store.getMember(swarm.id, target.name);
          if (
            prevMemberState !== reconciledMember.member_state ||
            prevRuntimeState !== reconciledMember.runtime_state
          ) {
            this.emit('swarm.member.state_changed', {
              swarm_id: swarm.id,
              project_id: swarm.project_id,
              member_name: target.name,
              previous_member_state: prevMemberState,
              member_state: reconciledMember.member_state,
              previous_runtime_state: prevRuntimeState,
              runtime_state: reconciledMember.runtime_state,
              active_session_id: reconciledMember.active_session_id,
            });
          }
          if (resolution === 'killed') {
            this.clearWakeTimer(swarm.id, target.name);
            this.pendingTransfer.delete(this.memberKey(swarm.id, target.name));
            if (target.ephemeral_dsh_home) {
              await cleanupEphemeralDshHome(target.ephemeral_dsh_home).catch(() => {});
            }
            if (target.workspace_mode === 'worktree') {
              await this.cleanupMemberWorktree(
                swarm.project_id,
                target.checkout_id,
                input.worktree_action,
              ).catch(() => {});
            }
          }
          if (this.ports.checkoutLeases && target.checkout_id !== PRIMARY_CHECKOUT_ID) {
            try {
              this.ports.checkoutLeases.forceReleaseByOwnerReconcile(
                swarm.project_id,
                target.checkout_id,
                input.note ?? `Owner reconciled unknown Swarm member "${target.name}" as ${resolution}.`,
              );
              this.ports.scheduler?.wake();
            } catch {
              /* No active lease may remain on this checkout. */
            }
          }
          if (this.store.getSwarm(swarm.id).status === 'active') {
            this.router.routePost(
              swarm.id,
              null,
              {
                idempotency_key: `reconcile_unknown_${input.idempotency_key}`,
                kind: 'directive',
                priority: 'normal',
                body: `Owner reconciled unknown member @${target.name} -> ${resolution}.${input.note ? ` Note: ${input.note}` : ''}`,
                mentions: [SWARM_COORDINATOR_NAME],
                artifact_ids: [],
                evidence_op_ids: [],
              },
              { is_user_origin: true },
            );
            this.scheduleWake(swarm.id, SWARM_COORDINATOR_NAME, null, 0);
          }
          this.emit('swarm.member.reconciled', {
            swarm_id: swarm.id,
            project_id: swarm.project_id,
            member_name: target.name,
            resolution,
          });
          return this.store.snapshot(input.swarm_id);
        }

        case 'swarm.landing_confirm': {
          const input = swarmOwnerProcedures['swarm.landing_confirm'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const landing = this.store.getLanding(swarm.id, input.landing_id);
          const memberTrees: Array<{
            member_name: string;
            checkout_id: string;
            tree_oid: string | null;
          }> = [];
          if (landing) {
            for (const name of landing.member_names) {
              try {
                const m = this.store.getMember(swarm.id, name);
                if (m.workspace_mode === 'worktree') {
                  const snap = await this.getWorkspaceSnapshot(swarm.project_id, m.checkout_id);
                  memberTrees.push({
                    member_name: name,
                    checkout_id: m.checkout_id,
                    tree_oid: snap.tree_oid,
                  });
                }
              } catch {
                /* Member may already be killed. */
              }
            }
          }
          const confirmed = await confirmHeldLanding(this.createLandingDeps(swarm.project_id), {
            swarm_id: swarm.id,
            landing_id: input.landing_id,
            idempotency_key: input.idempotency_key,
            overwrite_primary_conflicts: input.overwrite_primary_conflicts,
          });
          this.recordLandedMemberTrees(swarm.id, confirmed.landing.id, memberTrees);
          this.emit('swarm.landing.landed', {
            swarm_id: swarm.id,
            project_id: swarm.project_id,
            landing_id: confirmed.landing.id,
            landed_commit_oid: confirmed.landed_commit_oid,
            confirmed_by_owner: true,
          });
          return {
            ...confirmed,
            snapshot: this.store.snapshot(swarm.id),
          };
        }

        case 'swarm.landing_abort': {
          const input = swarmOwnerProcedures['swarm.landing_abort'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const aborted = await abortSwarmLanding(this.createLandingDeps(swarm.project_id), {
            swarm_id: swarm.id,
            landing_id: input.landing_id,
          });
          this.emit('swarm.landing.aborted', {
            swarm_id: swarm.id,
            project_id: swarm.project_id,
            landing_id: aborted.landing.id,
          });
          return {
            ...aborted,
            snapshot: this.store.snapshot(swarm.id),
          };
        }

        case 'swarm.shutdown': {
          const input = swarmOwnerProcedures['swarm.shutdown'].parse(params);
          this.shuttingDownSwarms.add(input.swarm_id);
          try {
          const swarm = this.store.getSwarm(input.swarm_id);
          const members = this.store.listMembers(swarm.id);
          if (!input.force) {
            const unknownMembers = members
              .filter((m) => m.member_state === 'unknown')
              .map((m) => m.name);
            if (unknownMembers.length > 0) {
              fail(
                'UNKNOWN_MEMBER_FENCED',
                `Cannot shutdown Swarm with unreconciled unknown members: ${unknownMembers.join(', ')}.`,
              );
            }
            const unlandedMembers: string[] = [];
            for (const m of members) {
              if (m.member_state === 'killed') continue;
              const action = input.worktree_actions?.[m.name] ?? 'require_landed';
              if (m.workspace_mode === 'worktree' && action === 'require_landed') {
                if (await this.computeHasUnlandedChanges(swarm, m)) {
                  unlandedMembers.push(m.name);
                }
              }
            }
            if (unlandedMembers.length > 0) {
              fail(
                'UNLANDED_WORKTREE_CHANGES',
                `Cannot shutdown Swarm with unlanded worktrees: ${unlandedMembers.join(', ')}.`,
              );
            }
          }
          const updated = this.store.shutdownSwarm(swarm.id, {
            reason: input.reason,
            status: 'shutdown',
          });
          this.pendingMainTurns.delete(swarm.id);
          this.pendingMainTurnAttachments.delete(swarm.id);
          this.pendingMainTurnSlots.delete(swarm.id);
          this.pendingMainTurnTitleHint.delete(swarm.id);
          this.pendingMainTurnSessionId.delete(swarm.id);
          this.hostParentSessionBySwarm.delete(swarm.id);
          for (const m of members) {
            this.clearWakeTimer(swarm.id, m.name);
            this.pendingTransfer.delete(this.memberKey(swarm.id, m.name));
            this.pendingWatchdogNudge.delete(this.memberKey(swarm.id, m.name));
            this.deferredUncountedWakes.delete(this.memberKey(swarm.id, m.name));
            if (m.active_session_id) {
              this.activeSessionToMember.delete(m.active_session_id);
              this.cancelActiveSessionQuietly(swarm.project_id, m);
            }
            if (m.role === 'worker' && m.conversation_id !== swarm.host_conversation_id) {
              await this.ports.sessions.conversationRuntimes
                ?.closeConversation?.(m.conversation_id)
                .catch(() => {});
            }
            if (m.ephemeral_dsh_home) {
              await cleanupEphemeralDshHome(m.ephemeral_dsh_home).catch(() => {});
            }
            if (m.workspace_mode === 'worktree' && m.member_state !== 'killed') {
              const action: SwarmWorktreeAction =
                input.worktree_actions?.[m.name] ??
                (input.force ? 'force_discard' : 'require_landed');
              await this.cleanupMemberWorktree(swarm.project_id, m.checkout_id, action).catch(
                () => {},
              );
            }
            const afterMember = this.store.getMember(swarm.id, m.name);
            if (
              m.member_state !== afterMember.member_state ||
              m.runtime_state !== afterMember.runtime_state
            ) {
              this.emit('swarm.member.state_changed', {
                swarm_id: swarm.id,
                project_id: swarm.project_id,
                member_name: m.name,
                previous_member_state: m.member_state,
                member_state: afterMember.member_state,
                previous_runtime_state: m.runtime_state,
                runtime_state: afterMember.runtime_state,
                active_session_id: afterMember.active_session_id,
              });
            }
          }
          for (const landing of this.store.listLandings(swarm.id)) {
            if (
              landing.staging_checkout_id &&
              (landing.status === 'staging' ||
                landing.status === 'conflict' ||
                landing.status === 'verifying' ||
                (landing.status === 'held_for_user' && input.force))
            ) {
              await abortSwarmLanding(this.createLandingDeps(swarm.project_id), {
                swarm_id: swarm.id,
                landing_id: landing.id,
                reason: 'Swarm shutdown',
              }).catch(() => {});
            }
          }
          this.emit('swarm.shutdown', {
            swarm_id: updated.id,
            project_id: updated.project_id,
            status: updated.status,
            reason: input.reason ?? null,
          });
          return this.store.snapshot(updated.id);
          } finally {
            this.shuttingDownSwarms.delete(input.swarm_id);
          }
        }

        case 'swarm.member_cancel': {
          const input = swarmOwnerProcedures['swarm.member_cancel'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const result = this.executeMemberCancel(swarm, null, {
            target_name: input.target_name,
            ...(input.expected_session_id ? { expected_session_id: input.expected_session_id } : {}),
            reason: input.reason,
          });
          return {
            ...result,
            snapshot: this.store.snapshot(swarm.id),
          };
        }

        case 'swarm.member_retry': {
          const input = swarmOwnerProcedures['swarm.member_retry'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const member = this.store.getMember(swarm.id, input.target_name);
          if (
            swarm.status === 'completed' ||
            swarm.status === 'cancelled' ||
            swarm.status === 'shutdown'
          ) {
            fail('SWARM_CLOSED', `Swarm "${swarm.id}" is already ${swarm.status}.`);
          }
          if (swarm.status === 'paused') {
            return {
              target_name: member.name,
              queued: false,
              reason: 'swarm_paused',
              snapshot: this.store.snapshot(swarm.id),
            };
          }
          const key = this.memberKey(swarm.id, member.name);
          const trackedActive = [...this.activeSessionToMember.values()].some(
            (entry) => entry.swarmId === swarm.id && entry.memberName === member.name,
          );
          const usageLimitWait = swarmUsageLimitWait(member.last_error);
          const waitingForReset = swarmMemberResumeAtMs(member) !== null;
          if (
            member.member_state === 'working' ||
            member.member_state === 'spawning' ||
            (member.member_state === 'queued' && !waitingForReset) ||
            member.runtime_state === 'reconnecting' ||
            member.active_session_id !== null ||
            this.inFlightTurns.has(key) ||
            trackedActive
          ) {
            return {
              target_name: member.name,
              queued: false,
              reason: 'already_active',
              snapshot: this.store.snapshot(swarm.id),
            };
          }
          if (member.member_state !== 'failed' && !waitingForReset) {
            return {
              target_name: member.name,
              queued: false,
              reason: 'member_not_failed',
              snapshot: this.store.snapshot(swarm.id),
            };
          }
          // A cut-off turn is unfinished work even when no board message is unread.
          if (member.pending_wake_seq <= member.acked_seq && !usageLimitWait) {
            return {
              target_name: member.name,
              queued: false,
              reason: 'no_pending_task',
              snapshot: this.store.snapshot(swarm.id),
            };
          }
          const currentSnapshot = this.store.snapshot(swarm.id);
          if (currentSnapshot.budget.exhausted) {
            return {
              target_name: member.name,
              queued: false,
              reason: 'budget_exhausted',
              snapshot: currentSnapshot,
            };
          }
          this.releaseUsageLimitWait(swarm.id, member.name);
          if (usageLimitWait) {
            this.usageLimitHits.delete(key);
            this.addUsageLimitResumeNote(key);
          }
          this.updateMemberStateAndEmit(
            swarm.id,
            member.name,
            {
              ...(member.delivered_seq > member.acked_seq
                ? { delivered_seq: Math.max(0, member.acked_seq) }
                : {}),
              member_state: 'queued',
            },
            swarm.project_id,
          );
          if (swarm.status === 'needs_attention') {
            this.targetedRetryAllowed.add(key);
          }
          this.scheduleWake(swarm.id, member.name, null, 0);
          return {
            target_name: member.name,
            queued: true,
            reason: null,
            snapshot: this.store.snapshot(swarm.id),
          };
        }

        case 'swarm.member_kill': {
          const input = swarmOwnerProcedures['swarm.member_kill'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const result = await this.executeMemberKill(swarm, null, {
            target_name: input.target_name,
            worktree_action: input.worktree_action,
            idempotency_key: input.idempotency_key,
          });
          return {
            replayed: result.replayed,
            target_name: result.killed!.member.name,
            orphaned_children: result.killed!.orphaned_children,
            worktree_cleanup: result.worktree_cleanup,
            snapshot: this.store.snapshot(swarm.id),
          };
        }

        case 'swarm.member_switch_model': {
          const input = swarmOwnerProcedures['swarm.member_switch_model'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const result = await this.executeMemberSwitchModel(swarm, null, {
            target_name: input.target_name,
            model: input.model,
            reasoning_effort: input.reasoning_effort,
            cancel_active_turn: input.cancel_active_turn,
            reason: input.reason,
          });
          return {
            ...result,
            snapshot: this.store.snapshot(swarm.id),
          };
        }

        case 'swarm.land_plan': {
          const input = swarmOwnerProcedures['swarm.land_plan'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          return await this.executeLandPlanInternal(swarm, input.member_names);
        }

        case 'swarm.land_execute': {
          const input = swarmOwnerProcedures['swarm.land_execute'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const executed = await this.executeLandRunInternal(swarm, {
            member_names: input.member_names,
            idempotency_key: input.idempotency_key,
            stage_only: input.stage_only,
            allow_stale_verification: input.allow_stale_verification,
          });
          return {
            ...executed,
            snapshot: this.store.snapshot(swarm.id),
          };
        }

        case 'swarm.board_read': {
          const input = swarmOwnerProcedures['swarm.board_read'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          return this.store.readBoardMessages(swarm.id, {
            from_seq: input.from_seq,
            after_seq: input.after_seq,
            to_seq: input.to_seq,
            limit: input.limit,
            sender: input.sender,
            mentions_me: input.mentions_me,
            viewer_name: input.mentions_me ? SWARM_COORDINATOR_NAME : undefined,
          });
        }

        case 'swarm.inspect_evidence': {
          const input = swarmOwnerProcedures['swarm.inspect_evidence'].parse(params);
          const swarm = this.store.getSwarm(input.swarm_id);
          const target = this.store.getMember(swarm.id, input.member_name);
          const targetGrants = this.collectMemberGrantIds(swarm.id, target);
          return await inspectSwarmMemberEvidence({
            host: this.createEvidencePort(swarm.project_id),
            target,
            targetGrantIds: targetGrants,
            op_id: input.op_id,
            include_output: input.include_output,
            stdout_offset: input.stdout_offset,
            stderr_offset: input.stderr_offset,
            limit: input.limit,
          });
        }

        case 'swarm.member_sessions':
          return this.memberSessions(params);

        case 'swarm.member_message':
          return await this.memberMessage(params);

        default:
          fail('INVALID_REQUEST', `Unknown Swarm procedure "${method}".`);
      }
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
  }

  /**
   * Lists the latest recorded turns (`swarm_member_sessions`) and assignment brief
   * for a single Swarm member, ordered chronologically (oldest -> newest) within `limit`.
   */
  memberSessions(params: unknown): SwarmMemberSessionsResult {
    try {
      const input = swarmOwnerProcedures['swarm.member_sessions'].parse(params);
      const swarm = this.store.getSwarm(input.swarm_id);
      const member = this.store.getMember(swarm.id, input.member_name);

      const sessionRows = this.db
        .prepare(
          `SELECT session_id, swarm_id, member_id, member_name, conversation_id, grant_id,
                  status, board_seq_at_settle, created_at, updated_at
           FROM (
             SELECT session_id, swarm_id, member_id, member_name, conversation_id, grant_id,
                    status, board_seq_at_settle, created_at, updated_at, rowid AS _rid
             FROM swarm_member_sessions
             WHERE swarm_id = ? AND member_name = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?
           )
           ORDER BY created_at ASC, _rid ASC`,
        )
        .all(swarm.id, member.name, input.limit) as Array<Record<string, unknown>>;

      const sessions: SwarmMemberSessionEntry[] = sessionRows.map((row) => {
        const sessionId = String(row.session_id);
        const status = String(row.status);
        const projected = this.readSessionAssistantOutput(sessionId, status);
        const assistantText = projected ? this.formatMemberSessionText(projected.output) : '';
        return {
          session_id: sessionId,
          swarm_id: String(row.swarm_id),
          member_id: String(row.member_id),
          member_name: String(row.member_name),
          conversation_id: String(row.conversation_id),
          grant_id: String(row.grant_id),
          status,
          board_seq_at_settle:
            typeof row.board_seq_at_settle === 'number' ? row.board_seq_at_settle : null,
          created_at: String(row.created_at),
          updated_at: String(row.updated_at),
          ...(projected
            ? {
                assistant_output: projected.output,
                assistant_output_seq: projected.seq,
                assistant_text: assistantText,
              }
            : {}),
        };
      });

      const briefRows = this.db
        .prepare(
          `SELECT seq, kind, mentions_json, body
           FROM swarm_board_messages
           WHERE swarm_id = ? AND kind IN ('brief', 'directive')
           ORDER BY seq ASC`,
        )
        .all(swarm.id) as Array<{
        seq?: unknown;
        kind?: unknown;
        mentions_json?: unknown;
        body?: unknown;
      }>;

      let fullBrief: string | null = null;
      let briefSeq: number | null = null;
      let fallbackDirective: { seq: number; body: string } | null = null;
      for (const row of briefRows) {
        if (typeof row.seq !== 'number' || typeof row.body !== 'string') continue;
        let mentions: string[] = [];
        if (typeof row.mentions_json === 'string') {
          try {
            const parsed = JSON.parse(row.mentions_json);
            if (Array.isArray(parsed)) {
              mentions = parsed.filter((item): item is string => typeof item === 'string');
            }
          } catch {
            mentions = [];
          }
        }
        if (!mentions.includes(member.name)) continue;
        if (row.kind === 'brief') {
          fullBrief = row.body;
          briefSeq = row.seq;
          break;
        }
        if (row.kind === 'directive' && fallbackDirective === null) {
          fallbackDirective = { seq: row.seq, body: row.body };
        }
      }
      if (fullBrief === null && fallbackDirective !== null) {
        fullBrief = fallbackDirective.body;
        briefSeq = fallbackDirective.seq;
      }
      if (fullBrief === null && member.role === 'coordinator' && swarm.goal) {
        fullBrief = swarm.goal;
        briefSeq = null;
      }

      return {
        swarm_id: swarm.id,
        member,
        full_brief: fullBrief,
        brief_seq: briefSeq,
        sessions,
      };
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
  }

  /**
   * Sends an owner-originated direct directive to a specific Swarm member with optional
   * attachments across all 7 providers. Strictly requires the Swarm to be `active`.
   */
  async memberMessage(params: unknown): Promise<SwarmMemberMessageResult> {
    try {
      const input = swarmOwnerProcedures['swarm.member_message'].parse(params);
      const text = input.text.trim();
      const attachments = input.attachments ?? [];
      if (text.length === 0 && attachments.length === 0) {
        fail('INVALID_INPUT', 'Write a message or attach at least one file.');
      }

      const swarm = this.store.getSwarm(input.swarm_id);
      if (this.shuttingDownSwarms.has(swarm.id) || swarm.status !== 'active') {
        fail(
          'INVALID_STATE',
          `Cannot send direct message to Swarm member while Swarm "${swarm.id}" is "${swarm.status}". Swarm must be active.`,
        );
      }
      this.ports.host(swarm.project_id);

      const target = this.store.getMember(swarm.id, input.member_name);
      if (target.member_state === 'killed' || target.member_state === 'killing') {
        fail(
          'INVALID_STATE',
          `Cannot send direct message to member "@${target.name}" because it is ${target.member_state}.`,
        );
      }
      if (target.member_state === 'unknown') {
        fail(
          'UNKNOWN_MEMBER_FENCED',
          `Cannot send direct message to member "@${target.name}" while fenced in unknown state; reconcile or retry first.`,
        );
      }

      if (attachments.length > 0) {
        const targetProfile = this.ports.profiles.get(target.agent_profile_id);
        normalizeProvider(targetProfile.provider);
        this.ports.validateAttachments?.(swarm.project_id, targetProfile.provider, attachments);
      }
      const attachmentIds = attachments.map((a) => a.artifact_id);

      const routed = this.router.routePost(
        swarm.id,
        null,
        {
          idempotency_key: input.idempotency_key,
          kind: 'directive',
          priority: input.priority,
          body: text || 'Please inspect the attached files.',
          mentions: [target.name],
          artifact_ids: attachmentIds,
          evidence_op_ids: [],
        },
        { is_user_origin: true },
      );

      if (routed.replayed) {
        return {
          replayed: true,
          post: routed.message,
          delivery_receipts: [],
          urgent_receipts: [],
          snapshot: this.store.snapshot(swarm.id),
        };
      }

      this.emit('swarm.board.posted', {
        swarm_id: swarm.id,
        project_id: swarm.project_id,
        seq: routed.message.seq,
        sender: null,
        kind: 'directive',
        priority: input.priority,
        epoch: routed.message.epoch,
      });

      let urgentReceipts: SwarmUrgentDeliveryReceipt[] = [];
      const currentTarget = this.store.getMember(swarm.id, target.name);
      if (input.priority === 'urgent' && currentTarget.member_state === 'working') {
        if (attachments.length === 0) {
          urgentReceipts = await this.deliverUrgentToWorkingTargets(
            this.store.getSwarm(swarm.id),
            routed.message.seq,
            [target.name],
            input.interrupt_if_unsteerable,
          );
        } else if (input.interrupt_if_unsteerable && currentTarget.active_session_id) {
          this.clearWakeTimer(swarm.id, target.name);
          this.cancelActiveSessionQuietly(swarm.project_id, currentTarget);
          this.updateMemberStateAndEmit(
            swarm.id,
            target.name,
            {
              member_state: 'queued',
              runtime_state: 'cold',
              active_session_id: null,
              active_grant_id: null,
            },
            swarm.project_id,
          );
          this.scheduleWake(swarm.id, target.name, null, 0);
          urgentReceipts = [
            {
              target_name: target.name,
              delivery: 'cancelled_and_requeued',
              status: 'cancelled_requeued',
              reason: 'attachments_require_fresh_turn',
            },
          ];
        } else {
          urgentReceipts = [
            {
              target_name: target.name,
              delivery: 'queued_next_turn',
              status: 'rejected',
              reason: 'attachments_require_fresh_turn',
            },
          ];
        }
      } else {
        const shouldWake = routed.receipts.some(
          (receipt) => receipt.target_name === target.name && receipt.status === 'queued',
        );
        if (shouldWake) {
          this.scheduleWake(swarm.id, target.name, null, 0);
        }
      }

      return {
        replayed: false,
        post: routed.message,
        delivery_receipts: routed.receipts,
        urgent_receipts: urgentReceipts,
        snapshot: this.store.snapshot(swarm.id),
      };
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
  }

  /**
   * Resolves a Swarm member's active or most recent session target for project-scoped telemetry.
   * Returns `null` when the swarm or member does not exist or belongs to another project.
   */
  resolveMemberTelemetryTarget(
    projectId: string,
    swarmId: string,
    memberName: string,
  ): SwarmMemberTelemetryTarget | null {
    if (!projectId || !swarmId || !memberName) return null;
    let swarm: SwarmRecord;
    let member: SwarmMemberRecord;
    try {
      swarm = this.store.getSwarm(swarmId);
      if (swarm.project_id !== projectId) return null;
      member = this.store.getMember(swarm.id, memberName);
    } catch {
      return null;
    }

    let sessionId: string | null = member.active_session_id ?? null;
    if (!sessionId) {
      try {
        const latest = this.db
          .prepare(
            `SELECT session_id
             FROM swarm_member_sessions
             WHERE swarm_id = ? AND member_name = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT 1`,
          )
          .get(swarm.id, member.name) as { session_id?: unknown } | undefined;
        if (typeof latest?.session_id === 'string' && latest.session_id) {
          sessionId = latest.session_id;
        }
      } catch {
        sessionId = null;
      }
    }

    return {
      projectId: swarm.project_id,
      swarmId: swarm.id,
      memberName: member.name,
      sessionId,
      agentProfileId: member.agent_profile_id,
      provider: member.provider,
      model: member.model,
      reasoningEffort: member.reasoning_effort,
      conversationId: swarm.host_conversation_id,
    };
  }

  /**
   * Schedule a coalesced turn wake for a Swarm member.
   * Respects `paused` / `shutdown` / `unknown` / `killed` fences.
   */
  scheduleWake(
    swarmId: string,
    memberName: string,
    originMember: string | null,
    debounceMs: number,
  ): void {
    if (this.closed) return;
    const key = this.memberKey(swarmId, memberName);
    if (originMember !== null || !this.wakeOrigin.has(key)) {
      this.wakeOrigin.set(key, originMember);
    }
    const existing = this.wakeTimers.get(key);
    if (existing) {
      if (debounceMs === 0) {
        clearTimeout(existing);
        this.wakeTimers.delete(key);
      } else {
        return;
      }
    }
    const timer = setTimeout(() => {
      this.wakeTimers.delete(key);
      void this.dispatchMemberTurn(swarmId, memberName).catch((error) => {
        let projectId: string | undefined;
        try {
          projectId = this.store.getSwarm(swarmId).project_id;
        } catch {
          projectId = undefined;
        }
        this.emit('swarm.dispatch.error', {
          swarm_id: swarmId,
          ...(projectId ? { project_id: projectId } : {}),
          member_name: memberName,
          error: publicError(error),
        });
      });
    }, Math.min(MAX_TIMER_MS, Math.max(0, debounceMs)));
    this.wakeTimers.set(key, timer);
  }

  /** Dispatch a single coalesced turn for `memberName` with an independent `session_id` + `grant_id`. */
  async dispatchMemberTurn(swarmId: string, memberName: string): Promise<void> {
    if (this.closed) return;
    const key = this.memberKey(swarmId, memberName);
    if (this.inFlightTurns.has(key)) return;

    const swarm = this.store.getSwarm(swarmId);
    const allowNeedsAttention =
      swarm.status === 'needs_attention' && this.targetedRetryAllowed.has(key);
    if (swarm.status !== 'active' && !allowNeedsAttention) return;
    let member = this.store.getMember(swarmId, memberName);
    if (
      member.member_state === 'killed' ||
      member.member_state === 'killing' ||
      member.member_state === 'unknown' ||
      member.member_state === 'working' ||
      member.member_state === 'waiting_for_user' ||
      member.runtime_state === 'reconnecting'
    ) {
      return;
    }
    if (member.pending_model_switch) {
      await this.applyPendingModelSwitchIfAny(swarmId, memberName);
      if (this.closed || this.inFlightTurns.has(key)) return;
      member = this.store.getMember(swarmId, memberName);
      if (
        member.member_state === 'killed' ||
        member.member_state === 'killing' ||
        member.member_state === 'unknown' ||
        member.member_state === 'working' ||
        member.member_state === 'waiting_for_user' ||
        member.runtime_state === 'reconnecting'
      ) {
        return;
      }
    }
    const usageLimitWait = swarmUsageLimitWait(member.last_error);
    const usageLimitResumeAtMs = swarmMemberResumeAtMs(member);
    if (usageLimitResumeAtMs !== null) {
      const remainingMs = usageLimitResumeAtMs - this.nowMs();
      if (remainingMs > 0) {
        this.clearWakeTimer(swarmId, memberName);
        this.scheduleWake(swarmId, memberName, this.wakeOrigin.get(key) ?? null, remainingMs);
        return;
      }
      if (!this.usageLimitAutoContinueEnabled()) {
        this.stopUsageLimitWait(swarm, member);
        return;
      }
    }
    if (usageLimitWait && (usageLimitResumeAtMs !== null || member.pending_wake_seq > member.delivered_seq)) {
      this.addUsageLimitResumeNote(key);
    }
    const hasPendingNudge = this.pendingWatchdogNudge.has(key);
    if (member.pending_wake_seq <= member.delivered_seq && !hasPendingNudge) return;

    // Batch D: Per-(provider, account_identity) 429 / Quota Exhausted isolation.
    const quotaBucket = this.quotaBucketForMember(member);
    const remainingCooldown = this.quotaTracker.remainingCooldownMs(quotaBucket);
    if (remainingCooldown > 0) {
      if (member.member_state !== 'queued') {
        this.updateMemberStateAndEmit(
          swarmId,
          memberName,
          {
            member_state: 'queued',
          },
          swarm.project_id,
        );
      }
      this.emit('swarm.quota.deferred', {
        swarm_id: swarmId,
        project_id: swarm.project_id,
        member_name: memberName,
        bucket_key: quotaBucket,
        retry_after_ms: remainingCooldown,
      });
      this.scheduleWake(swarmId, memberName, this.wakeOrigin.get(key) ?? null, remainingCooldown);
      return;
    }

    if (this.ports.workspaces?.setupRunning?.(member.checkout_id)) {
      this.clearWakeTimer(swarmId, memberName);
      this.scheduleWake(
        swarmId,
        memberName,
        this.wakeOrigin.get(key) ?? null,
        DISPATCH_RECHECK_MS,
      );
      return;
    }

    const lastSettled = this.getLastSettledMemberSession(swarmId, memberName);
    const newerHostSession = this.newerHostSession(swarm, member, lastSettled);
    if (newerHostSession && this.ports.sessions.live?.has(newerHostSession)) {
      // The ordinary reply still owns the native session this turn continues from.
      if (member.member_state !== 'queued') {
        this.updateMemberStateAndEmit(
          swarmId,
          memberName,
          { member_state: 'queued' },
          swarm.project_id,
        );
      }
      this.clearWakeTimer(swarmId, memberName);
      this.scheduleWake(
        swarmId,
        memberName,
        this.wakeOrigin.get(key) ?? null,
        DISPATCH_RECHECK_MS,
      );
      return;
    }

    this.clearWakeTimer(swarmId, memberName);
    this.inFlightTurns.add(key);
    const wakeOrigin = this.wakeOrigin.get(key) ?? null;
    this.wakeOrigin.delete(key);
    const watchdogNudge = this.pendingWatchdogNudge.get(key) ?? null;
    if (watchdogNudge !== null) this.pendingWatchdogNudge.delete(key);
    if (this.deferredUncountedWakes.delete(key)) {
      this.store.incrementEpochWakeCount(swarmId, 1);
    }

    let sessionId = 'sws_' + randomUUID().replaceAll('-', '').slice(0, 20);
    if (member.role === 'coordinator') {
      const preferred = this.pendingMainTurnSessionId.get(swarmId);
      if (preferred) {
        this.pendingMainTurnSessionId.delete(swarmId);
        if (this.isSessionIdUnused(preferred)) {
          sessionId = preferred;
        }
      }
    }
    const schedulingPriority = this.computeSchedulingPriority(member);
    const {
      hostPermissionMode,
      effectivePermission,
      permissionMode,
      effectiveAllowExternalRead,
      effectiveExternalReadDirs,
      effectivePublicWebRead,
      swarmControls,
      nativeControls,
    } = this.memberTurnControls(swarm, member);
    const modes: Array<'read' | 'edit' | 'execute'> =
      effectivePermission === 'workspace_full' ? ['read', 'edit', 'execute'] : ['read'];
    const workspaceJailed = isSwarmWorkerWorkspaceJailed(
      { role: member.role, permission: effectivePermission },
      hostPermissionMode,
    );
    const grantMeta = buildGrantMetadata(member);
    const claudeNativePerm: Grant['native_permissions'] =
      member.provider === 'claude' &&
      nativeControls?.permission_mode &&
      nativeControls.permission_mode !== 'crossnode_read_only'
        ? nativePermissionAuthoritySchema.parse({
            provider: 'claude',
            mode: nativeControls.permission_mode,
          })
        : undefined;

    const transfer = this.pendingTransfer.get(key);
    let forkFrom: { session_id: string; boundary: 'after' } | undefined;
    let resumeFrom: string | undefined;
    let resumedFromHostParent = false;
    let resumedFromFailedMember = false;
    let ownSessionFallback: string | undefined;
    if (transfer?.kind === 'native_fork') {
      forkFrom = { session_id: transfer.source_session_id, boundary: transfer.boundary };
      this.authorizedForks.set(sessionId, transfer.source_session_id);
    } else if (
      transfer?.kind !== 'self_handoff' &&
      newerHostSession &&
      this.isHostSessionResumable(newerHostSession, swarm, member)
    ) {
      resumeFrom = newerHostSession;
      resumedFromHostParent = true;
      if (member.native_session_id) ownSessionFallback = lastSettled?.session_id;
    } else if (transfer?.kind !== 'self_handoff' && lastSettled && member.native_session_id) {
      resumeFrom = lastSettled.session_id;
      resumedFromFailedMember =
        lastSettled.status === 'failed' || lastSettled.status === 'cancelled';
    } else if (member.role === 'coordinator' && transfer?.kind !== 'self_handoff' && !lastSettled) {
      const hostParentId = this.hostParentSessionBySwarm.get(swarmId);
      if (hostParentId) {
        this.hostParentSessionBySwarm.delete(swarmId);
        if (this.isHostSessionResumable(hostParentId, swarm, member)) {
          resumeFrom = hostParentId;
          resumedFromHostParent = true;
        }
      }
    }

    let grantId: string | null = null;
    let attachedMainTurn = false;
    let attachedSwarmMeta: ConversationTurnSwarmMeta | null = null;
    try {
      const host = this.ports.host(swarm.project_id);
      const workspaceControl =
        member.depth === 0
          ? await this.getWorkspaceControlInfo(swarm.project_id, member.checkout_id)
          : null;
      let snapshotBaseOid: string | null = null;
      let worktreeSetupNote: string | null = null;
      if (member.role === 'worker' && member.workspace_mode === 'worktree' && !resumeFrom) {
        worktreeSetupNote = this.describeWorktreeSetup(swarm.project_id, member.checkout_id);
        const known = this.worktreeSnapshotBases.get(member.checkout_id);
        snapshotBaseOid =
          known === undefined
            ? await this.readWorktreeSnapshotBase(swarm.project_id, member.checkout_id)
            : known;
      }
      const handoffCoveredSeq =
        transfer?.kind === 'structured_handoff' && typeof transfer.covered_board_seq === 'number'
          ? transfer.covered_board_seq
          : 0;
      const envelopeFromSeq =
        handoffCoveredSeq > member.delivered_seq ? handoffCoveredSeq + 1 : undefined;
      const envelope = this.router.buildWakeDeltaEnvelope(swarmId, memberName, {
        ...(workspaceControl ? { workspace: workspaceControl } : {}),
        ...(envelopeFromSeq !== undefined ? { from_seq: envelopeFromSeq } : {}),
      });
      const pending = member.role === 'coordinator' ? this.pendingMainTurns.get(swarmId) : undefined;
      const pendingAttachments =
        member.role === 'coordinator' ? this.pendingMainTurnAttachments.get(swarmId) : undefined;
      const turnArtifactIdSet = new Set<string>();
      const attachmentMessages =
        envelopeFromSeq !== undefined
          ? this.store.readBoardMessages(swarmId, {
              from_seq: member.delivered_seq + 1,
              limit: 200,
            }).messages
          : envelope.messages;
      for (const msg of attachmentMessages) {
        if (!msg.mentions.includes(memberName) && !msg.mentions.includes('all')) continue;
        for (const artifactId of msg.artifact_ids) {
          if (artifactId) turnArtifactIdSet.add(artifactId);
        }
      }
      if (pendingAttachments) {
        for (const item of pendingAttachments) {
          if (item.artifact_id) turnArtifactIdSet.add(item.artifact_id);
        }
      }
      const turnArtifactIds = [...turnArtifactIdSet];
      await this.ports.sessions.extensions?.probeForTurn({
        project_id: swarm.project_id,
        session_id: sessionId,
        provider: member.provider,
        agent_profile_id: member.agent_profile_id,
        ...this.hostExtensionSelection(swarm),
      });
      const grantArtifactIds = [
        ...new Set<string>([
          ...this.store.listSwarmArtifactIds(swarmId),
          ...turnArtifactIds,
          ...(member.role === 'coordinator' && this.ports.listHostContextArtifactIds
            ? this.ports.listHostContextArtifactIds(swarm.host_conversation_id)
            : []),
        ]),
      ];

      const issued = await this.ports.issueGrant({
        project_id: swarm.project_id,
        session_id: sessionId,
        permission_mode: permissionMode,
        modes,
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: grantArtifactIds,
        approval_tools: [],
        ttl_seconds: 3600,
        full_access_confirmed: permissionMode === 'full_access',
        checkout_id: member.checkout_id,
        workspace_jailed: workspaceJailed,
        ...(effectiveAllowExternalRead ? { allow_external_read: true } : {}),
        ...(effectiveExternalReadDirs ? { external_read_dirs: effectiveExternalReadDirs } : {}),
        ...(effectivePublicWebRead ? { public_web_read: effectivePublicWebRead } : {}),
        swarm: grantMeta,
        ...(claudeNativePerm ? { native_permissions: claudeNativePerm } : {}),
      });
      grantId = issued.id;
      if (pending && this.ports.attachCoordinatorMainTurn) {
        await this.ports.recoverHostConversationIfInterrupted?.(swarm.host_conversation_id);
      }

      // Re-check member, swarm, and live host permission state after async grant/workspace awaits
      // so a cancellation, kill, pause, or host permission narrowing arriving mid-dispatch aborts
      // cleanly before launching the runtime with stale permissions.
      const freshSwarm = this.store.getSwarm(swarmId);
      const freshMember = this.store.getMember(swarmId, memberName);
      const freshAllowNeedsAttention =
        freshSwarm.status === 'needs_attention' && this.targetedRetryAllowed.has(key);
      if (
        this.closed ||
        (freshSwarm.status !== 'active' && !freshAllowNeedsAttention) ||
        freshMember.member_state === 'killed' ||
        freshMember.member_state === 'killing' ||
        freshMember.member_state === 'unknown' ||
        freshMember.member_state === 'working' ||
        freshMember.member_state === 'waiting_for_user' ||
        freshMember.runtime_state === 'reconnecting' ||
        (freshMember.pending_wake_seq <= freshMember.delivered_seq && watchdogNudge === null)
      ) {
        this.authorizedForks.delete(sessionId);
        this.targetedRetryAllowed.delete(key);
        try {
          this.ports.host(swarm.project_id).store.revoke(grantId);
        } catch {}
        return;
      }
      const freshControls = this.memberTurnControls(freshSwarm, freshMember);
      const permissionsDrifted =
        freshControls.permissionMode !== permissionMode ||
        freshControls.effectivePermission !== effectivePermission ||
        freshControls.effectiveAllowExternalRead !== effectiveAllowExternalRead ||
        canonical(freshControls.effectiveExternalReadDirs ?? null) !==
          canonical(effectiveExternalReadDirs ?? null) ||
        canonical(freshControls.effectivePublicWebRead ?? null) !==
          canonical(effectivePublicWebRead ?? null) ||
        Boolean(freshControls.swarmControls.mcp_only_native_tools) !==
          Boolean(swarmControls.mcp_only_native_tools);
      if (permissionsDrifted) {
        this.authorizedForks.delete(sessionId);
        if (watchdogNudge !== null) this.pendingWatchdogNudge.set(key, watchdogNudge);
        try {
          this.ports.host(swarm.project_id).store.revoke(grantId, 'permission_changed');
        } catch {}
        this.scheduleWake(swarmId, memberName, wakeOrigin, 0);
        return;
      }
      this.targetedRetryAllowed.delete(key);

      if (member.role === 'coordinator') {
        // The envelope and its display batch must describe the same inputs. A send
        // during grant preparation could not dispatch because this turn was in flight.
        const changed = pending !== this.pendingMainTurns.get(swarmId);
        const stopped = pending?.wakeInterjectionId &&
          !this.ports.canResumeInterjection?.(swarm.host_conversation_id, pending.wakeInterjectionId);
        if (changed || stopped) {
          this.authorizedForks.delete(sessionId);
          host.store.revoke(grantId);
          if (changed) this.scheduleWake(swarmId, memberName, wakeOrigin, 0);
          else this.updateMemberStateAndEmit(swarmId, memberName, { member_state: 'stopped' });
          return;
        }
      }

      const protocolBlock =
        member.depth === 0
          ? [
              `<swarm_protocol role="coordinator" name="${member.name}" depth="0" swarm_id="${swarm.id}">`,
              'You are @coordinator of this Crossnode Swarm. Coordinate formal Swarm work strictly through Crossnode Swarm MCP tools (`swarm_spawn`, `swarm_post`, `swarm_read_board`, `swarm_overview_update`, `swarm_status`, `swarm_inspect_evidence`, `swarm_land_plan`, `swarm_land_execute`, `swarm_kill`, `swarm_cancel_turn`); do NOT invoke native workflow, schedule, worktree, or built-in swarm tools.',
              'Task triage & execution balance (choose lightweight direct/subagent vs formal Swarm — avoid both extremes):',
              '- User-explicit instructions always take precedence (e.g., if the user explicitly asks to use Swarm, names cross-vendor collaborators, or asks to handle directly).',
              '- Lightweight / non-Swarm follow-ups (quick Q&A, read-only codebase or external-path research, or small single-file/tightly coupled edits that do not warrant a multi-worker Swarm round): handle directly in @coordinator and, when >=2 independent read-only lookups help (and your provider/subagent policy allows it), use lightweight native subagents (e.g., Antigravity `invoke_subagent` with `TypeName="self"` / Claude `Agent` / Codex native read-only subagent) instead of spawning Swarm workers or rewriting the Swarm Overview panel. Native follow-up tools (Claude `SendMessage`, Antigravity `send_message`) reach only subagents you launched, never Swarm members.',
              '- Formal Swarm work (multi-module implementation, parallel edits across disjoint file slices or Git worktrees, cross-vendor collaboration via `<swarm_authorized_slots>`, or structured multi-track design/verification): update the Overview task panel via `swarm_overview_update` (`title`, `goal`, and current-round `workstreams`; prior rounds remain on the Swarm Board), and act as a hands-on lead — combine orchestration with direct implementation (handle shared contracts/core wiring, integration, code review, final builds/verification, and optionally one core track yourself) while delegating >=2 independent tracks (via directed `swarm_post` reuse of matching standby workers or `swarm_spawn` for fresh workers — omit `authorized_slot_id` to spawn same-provider helper workers; `soft_roster_limit` in `<capacity>` is a soft reminder; pass `authorized_slot_id` only for `<swarm_authorized_slots>`).',
              '- Workspace selection for `swarm_spawn` (check `<workspace>` in `<control>`): when `worktree_available="true"`, `workspace="worktree"` gives a worker its own Git worktree that starts from the project\'s current content, including uncommitted edits, and landing brings back only what that worker changed. Choose it for parallel edits that may touch the same files. Add `worktree_base="head"` when the branch itself will be pushed or opened as a PR, so uncommitted edits stay out of it. When `worktree_available="false"` (e.g., non-Git repo), or when workers need Git-ignored files such as installed dependencies or build output and `<workspace>` has no `worktree_setup`, use `workspace="inherit"` with strictly non-overlapping file ownership (or `permission="read_only"` for scouts/reviewers) rather than avoiding delegation. `worktree_setup` is the owner\'s command that prepares every new worktree; a worker starts once it has finished.',
              'Dual-channel communication:',
              '- Direct assistant reply (User channel): Displayed directly to the user in the main conversation. On launch, concisely summarize your plan (what you handle directly and any team/tasks you dispatched); on completion, present the final deliverables, verified file paths/evidence, and acceptance results directly to the user.',
              '- Swarm Board (`swarm_post` / `swarm_spawn`, Team channel): Strictly for agent-to-agent coordination (task briefs, review feedback, blockers, and `[done]` team closure). Do not duplicate long user summaries onto the Board.',
              '- Board posts and attachments are visible to the whole Swarm. For worker requests about external sources, verify within your existing authorization and relay only the necessary shareable excerpt, not credentials or private files.',
              'When delegating to a user-authorized cross-vendor agent listed in <swarm_authorized_slots>, prefer reusing an existing matching worker via `swarm_post` if role, permission, model/effort, and checkout baseline match; otherwise call `swarm_spawn` with its exact `authorized_slot_id` (and a clear `brief` + unique `idempotency_key`; do not override locked model/reasoning_effort).',
              'Multi-round worker hygiene (only when planning a NEW formal Swarm round — NOT for lightweight follow-up Q&A, interjections, or budget refills): review existing idle / `<standby_workers>` members first. Reuse a worker via directed `swarm_post(kind="directive"|"review_request", mentions=[name])` (stating the new scope and superseding prior work) when domain/role (or persistent reviewer), permission, model/effort, and checkout match; otherwise batch-retire obsolete workers via `swarm_kill(target_names=[...], reason="retired")` and spawn fresh workers for unrelated modules, blind reviews, lower-privilege read-only checks, stale worktrees, or heavy context. Never block independent new tasks if an old worker is skipped during retirement.',
              'When user messages include attachments (artifact_ids on board posts), you can materialize them into the workspace with `artifacts_save` or inspect bytes via `artifacts_read`, and forward relevant artifact_ids to workers via swarm_spawn(artifact_ids=[...]) or swarm_post(artifact_ids=[...]) so they can also inspect or save the images or files.',
              'Use `swarm_overview_update` to track workstreams. If the user cancels or skips a worker task (or a worker hits quota/rate limits and is no longer needed), immediately call `swarm_cancel_turn` (or `swarm_kill`) on that worker to stop its active/queued turn and clear any failure alert, and mark its workstream `cancelled` via `swarm_overview_update`. Once all workstreams are `verified`, `landed`, or `cancelled` and you have delivered your final report to the user, the Swarm automatically enters quiet standby awaiting the user.',
              '</swarm_protocol>',
            ].join('\n')
          : (() => {
              const spawner = member.spawned_by ?? SWARM_COORDINATOR_NAME;
              return [
                `<swarm_protocol role="worker" name="${member.name}" depth="${member.depth}" spawned_by="${spawner}" workspace="${member.workspace_mode}" swarm_id="${swarm.id}">`,
                `You are @${member.name} in this Crossnode Swarm. Use Crossnode MCP tools for project work; do NOT invoke native workflow, schedule/cron, worktree, or built-in swarm tools. You may use lightweight native subagents for parallel subtasks within your assigned slice when your subagent policy allows it, and continue the ones you launched with your native follow-up tool (Claude \`SendMessage\`, Antigravity \`send_message\`). Reach other members only through \`swarm_post\`. Only @coordinator can add or manage members: if your slice has more independent parts than you can handle, post the split you propose to @coordinator (kind="question").`,
                !workspaceJailed && permissionMode === 'full_access'
                  ? 'You have full workspace access (matching the host full-access file and command policy), but the task browser is unavailable to workers. For task-browser actions or shared context, use swarm_post(kind="question", mentions=["coordinator"]). Do not disclose secrets: board posts and attachments are visible to all members.'
                  : !workspaceJailed
                    ? 'You can edit files and run commands inside the project via Crossnode MCP and read non-sensitive external files (matching host ask/auto read scope), but external file writes and the task browser are unavailable to workers. Commands must also stay within the project workspace (do not modify external files via commands). For external edits or task-browser actions, use swarm_post(kind="question", mentions=["coordinator"]). Do not disclose secrets: board posts and attachments are visible to all members.'
                    : effectivePermission === 'workspace_full'
                      ? 'Workers are project-jailed (no external directories or task browser). For external information use swarm_post(kind="question", mentions=["coordinator"]) to request a verified, shareable excerpt. Identify the source and fields needed without disclosing secrets: board posts and attachments are visible to all members.'
                      : effectiveAllowExternalRead
                        ? 'You are read-only (no file edits, command execution, or task browser), with explicit permission to read non-sensitive external files outside the workspace (note: images_read and video_frames remain restricted to workspace files). Do not disclose secrets: board posts and attachments are visible to all members.'
                        : 'You are read-only and project-jailed (no file edits, command execution, external directories, or task browser). For external information use swarm_post(kind="question", mentions=["coordinator"]) to request a verified, shareable excerpt (or ask @coordinator to enable allow_external_read if needed). Identify the source and fields needed without disclosing secrets: board posts and attachments are visible to all members.',
                ...(effectiveExternalReadDirs
                  ? [
                      `Task-scoped external read-only directory grant active for this task (auto-reclaimed on task end): ${effectiveExternalReadDirs.join(', ')}. Sensitive files remain excluded.`,
                    ]
                  : []),
                ...(effectivePublicWebRead
                  ? [
                      `Task-scoped stateless public web read-only grant active for this task (zero-login ephemeral isolation, no local ports or cross-origin hops, auto-reclaimed on task end${effectivePublicWebRead.allowed_origins?.length ? `; allowed origins: ${effectivePublicWebRead.allowed_origins.join(', ')}` : ''}): you may use browser_open, browser_navigate, browser_snapshot, browser_screenshot, browser_tabs, and browser_release.`,
                    ]
                  : []),
                `When you complete your task or hit a blocker, call \`swarm_post\` (kind="result" or "blocker", mentions=["${spawner}"]) with concise evidence so @${spawner} is woken to inspect and accept your work.`,
                ...(snapshotBaseOid
                  ? [
                      `Your worktree starts from commit ${snapshotBaseOid.slice(0, 12)}, a snapshot that includes the user's uncommitted edits. \`git diff ${snapshotBaseOid.slice(0, 12)}\` shows only your own changes. Do not push this branch or open a PR from it, because that would publish those edits; the coordinator lands your changes.`,
                    ]
                  : []),
                ...(worktreeSetupNote ? [worktreeSetupNote] : []),
                '</swarm_protocol>',
              ].join('\n');
            })();
      const promptParts: string[] = [];
      if (!resumeFrom || resumedFromHostParent) {
        promptParts.push(protocolBlock);
      }
      if (transfer?.prefix_xml) {
        promptParts.push(transfer.prefix_xml);
      }
      if (member.depth === 0) {
        const slotsXml = formatAuthorizedSlotsXml(
          this.store.listAuthorizedSlots(swarmId),
          swarm.epoch,
        );
        if (slotsXml) promptParts.push(slotsXml);
        const subagentXml = formatSubagentAvailabilityXml(this.limitedSubagentWorkers(swarm, member));
        if (subagentXml) promptParts.push(subagentXml);
      }
      promptParts.push(envelope.xml);
      if (watchdogNudge !== null) {
        promptParts.push(
          `<host_watchdog_nudge trust="host_attested">\n${watchdogNudge}\n</host_watchdog_nudge>`,
        );
      }
      const fullPrompt = promptParts.join('\n\n');

      // Consume pending one-shot transfer once committed to dispatch.
      if (transfer) this.pendingTransfer.delete(key);

      const now = new Date().toISOString();
      this.sessionToConversation.set(sessionId, member.conversation_id);
      this.activeSessionToMember.set(sessionId, { swarmId, memberName });
      this.db
        .prepare(
          `INSERT INTO swarm_member_sessions(
             session_id, swarm_id, member_id, member_name, conversation_id, grant_id,
             status, board_seq_at_settle, created_at, updated_at
           ) VALUES(?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
        )
        .run(
          sessionId,
          swarmId,
          member.member_id,
          member.name,
          member.conversation_id,
          grantId,
          now,
          now,
        );

      this.turnPostCount.set(key, 0);
      this.memberActivityMs.set(key, this.nowMs());
      this.store.advanceDeliveredSeq(swarmId, memberName, envelope.to_seq);
      this.updateMemberStateAndEmit(
        swarmId,
        memberName,
        {
          member_state: 'working',
          runtime_state: 'active',
          active_session_id: sessionId,
          active_grant_id: grantId,
          last_error: null,
        },
        swarm.project_id,
      );

      // Project @coordinator turns into the host main conversation BEFORE Sessions.create
      // so Conversations.observe captures every event from session.accepted onward.
      if (member.role === 'coordinator') {
        const pendingText = pending?.text;
        const pendingTitleHint = this.pendingMainTurnTitleHint.get(swarmId);
        const consumedPendingAttachments = this.pendingMainTurnAttachments.get(swarmId);
        const consumedPendingSlots = this.pendingMainTurnSlots.get(swarmId);
        if (pendingText !== undefined) {
          this.pendingMainTurns.delete(swarmId);
          this.pendingMainTurnTitleHint.delete(swarmId);
        }
        if (consumedPendingAttachments !== undefined) {
          this.pendingMainTurnAttachments.delete(swarmId);
        }
        if (consumedPendingSlots !== undefined) {
          this.pendingMainTurnSlots.delete(swarmId);
        }
        const suppressMainTurn =
          watchdogNudge !== null &&
          // The user saw work stop at the limit, so continuing it is shown as well.
          usageLimitWait === null &&
          pendingText === undefined &&
          !(consumedPendingAttachments && consumedPendingAttachments.length > 0) &&
          member.pending_wake_seq <= member.delivered_seq;
        if (!suppressMainTurn && this.ports.attachCoordinatorMainTurn) {
          const isUserDispatch =
            pendingText !== undefined ||
            (consumedPendingAttachments !== undefined && consumedPendingAttachments.length > 0);
          attachedSwarmMeta = isUserDispatch
            ? {
                swarm_id: swarm.id,
                role: 'coordinator',
                phase: 'dispatch',
                ...(consumedPendingSlots?.length
                  ? { authorized_slots: consumedPendingSlots }
                  : {}),
              }
            : {
                swarm_id: swarm.id,
                role: 'coordinator',
                phase: 'report',
                is_followup_report: true,
              };
          this.ports.attachCoordinatorMainTurn({
            interjectionIds: pending?.interjectionIds,
            conversationId: swarm.host_conversation_id,
            sessionId,
            grantId,
            userText: isUserDispatch ? (pendingText ?? '') : '',
            swarm: attachedSwarmMeta,
            ...(pendingTitleHint ? { titleHint: pendingTitleHint } : {}),
            ...(consumedPendingAttachments?.length
              ? { attachments: consumedPendingAttachments }
              : {}),
            ...(resumeFrom ? { resumeFrom } : {}),
          });
          attachedMainTurn = true;
          this.mainAttachedSessions.add(sessionId);
        }
      }

      const turnAttachments = turnArtifactIds.map((artifact_id) => ({ artifact_id }));
      const updatedMember = this.store.getMember(swarmId, memberName);
      if (updatedMember.provider === 'dsh' && this.ports.refreshDshConfiguration) {
        // Owner turns refresh data-only DSH pins before every launch; without the same step a
        // routine pin update fails every Swarm DSH turn with NATIVE_CONFIG_CHANGED. A real
        // connection-binding change still throws and fails this turn visibly.
        await this.ports.refreshDshConfiguration(updatedMember.agent_profile_id);
      }
      if (resumeFrom) {
        this.resumedSessions.add(sessionId);
      }
      let settlement: SwarmTurnSettlement | void;
      if (this.ports.dispatchTurn) {
        settlement = await this.ports.dispatchTurn({
          swarm: this.store.getSwarm(swarmId),
          member: updatedMember,
          session_id: sessionId,
          grant_id: grantId,
          prompt: fullPrompt,
          ...(turnAttachments.length > 0 ? { attachments: turnAttachments } : {}),
          swarm_controls: swarmControls,
          scheduling_priority: schedulingPriority,
          wake_origin_member: wakeOrigin,
          ...(resumeFrom ? { resume_from: resumeFrom } : {}),
          ...(forkFrom ? { fork_from: forkFrom } : {}),
        });
      } else {
        const profile = this.ports.profiles.get(updatedMember.agent_profile_id);
        const hostConvCtx =
          this.ports.resolveHostConversationContext?.(swarm.host_conversation_id) ?? null;
        const workerHostSubagentPolicy =
          updatedMember.role === 'worker' ? this.hostSubagentPolicy(swarm) : undefined;
        const memberBaseHostOptions: InferenceOptions | undefined =
          updatedMember.role === 'coordinator'
            ? hostConvCtx?.runtime_options
            : workerHostSubagentPolicy !== undefined
              ? { subagent_policy: workerHostSubagentPolicy }
              : undefined;
        const runtimeOptions = memberRuntimeOptions(updatedMember, profile, memberBaseHostOptions);
        const extensionSelection = this.hostExtensionSelection(swarm);
        const buildCreateInput = (withResume: string | undefined) => ({
          id: sessionId,
          project_id: swarm.project_id,
          grant_id: grantId!,
          agent_profile_id: profile.id,
          expected_profile_revision: profile.revision,
          prompt:
            withResume || !resumedFromFailedMember
              ? fullPrompt
              : `${protocolBlock}\n\n${fullPrompt}`,
          ...(turnAttachments.length > 0 ? { attachments: turnAttachments } : {}),
          runtime_options: runtimeOptions,
          timeout_ms: null,
          idle_warning_ms: 900_000,
          ...(withResume ? { resume_from: withResume } : {}),
          ...(forkFrom ? { fork_from: forkFrom } : {}),
          ...extensionSelection,
          ...(nativeControls ? { native_controls: nativeControls } : {}),
          swarm_controls: swarmControls,
          scheduling_priority: schedulingPriority,
          swarm_id: swarm.id,
          idempotency_key: 'swarm_turn_' + sessionId,
        });
        try {
          this.ports.sessions.create(buildCreateInput(resumeFrom), host);
        } catch (createErr) {
          const errCode = publicError(createErr).code;
          let sessionAlreadyRegistered = false;
          try {
            sessionAlreadyRegistered = Boolean(
              this.db.prepare('SELECT 1 FROM agent_sessions WHERE id = ?').get(sessionId),
            );
          } catch {
            sessionAlreadyRegistered = false;
          }
          const canFallbackFromResume =
            (resumedFromHostParent || resumedFromFailedMember) &&
            Boolean(resumeFrom) &&
            (NON_RESUMABLE_ERRORS.has(errCode) ||
              (resumedFromFailedMember && errCode === 'NOT_FOUND')) &&
            !sessionAlreadyRegistered;
          if (!canFallbackFromResume) throw createErr;
          resumeFrom = ownSessionFallback;
          if (!resumeFrom) this.resumedSessions.delete(sessionId);
          if (resumedFromFailedMember) {
            this.store.updateMemberState(swarmId, memberName, { native_session_id: null });
          }
          if (attachedMainTurn && attachedSwarmMeta) {
            try {
              this.db
                .prepare('UPDATE conversation_turns SET context_json = ? WHERE id = ?')
                .run(
                  JSON.stringify({
                    ...(resumeFrom ? { resume_from: resumeFrom } : {}),
                    swarm: attachedSwarmMeta,
                  }),
                  sessionId,
                );
            } catch {
              /* Non-fatal metadata update. */
            }
          }
          this.ports.sessions.create(buildCreateInput(resumeFrom), host);
        }
        this.watchRealSessionCompletion(
          swarmId,
          memberName,
          sessionId,
          grantId,
          wakeOrigin,
          updatedMember.checkout_id,
        );
        return;
      }

      if (settlement) {
        await this.settleTurn(swarmId, memberName, sessionId, grantId, wakeOrigin, settlement);
      }
    } catch (error) {
      this.authorizedForks.delete(sessionId);
      this.activeSessionToMember.delete(sessionId);
      this.resumedSessions.delete(sessionId);
      this.closeWorkerSessionBrowsersQuietly(swarm.project_id, sessionId);
      const errObj = publicError(error);
      if (attachedMainTurn) {
        let sessionRegistered = false;
        try {
          sessionRegistered = Boolean(
            this.db.prepare('SELECT 1 FROM agent_sessions WHERE id = ?').get(sessionId),
          );
        } catch {
          sessionRegistered = false;
        }
        if (!sessionRegistered) {
          this.mainAttachedSessions.delete(sessionId);
          try {
            this.ports.failCoordinatorMainTurn?.(sessionId, {
              code: errObj.code,
              message: errObj.message,
            });
          } catch {
            /* Cleanup failure must not mask primary dispatch error. */
          }
        }
      }
      if (grantId) {
        try {
          this.ports.host(swarm.project_id).store.revoke(grantId);
        } catch {}
      }
      try {
        this.db
          .prepare(
            `UPDATE swarm_member_sessions
             SET status = 'failed', updated_at = ?
             WHERE session_id = ? AND status = 'active'`,
          )
          .run(new Date().toISOString(), sessionId);
      } catch {
        /* Non-fatal if session row was not inserted yet. */
      }
      try {
        const current = this.store.getMember(swarmId, memberName);
        if (current.pending_wake_seq <= current.delivered_seq && current.delivered_seq > current.acked_seq) {
          this.store.updateMemberState(swarmId, memberName, {
            delivered_seq: Math.max(0, current.acked_seq),
          });
        }
      } catch {
        /* Non-fatal if member disappeared. */
      }
      const quotaHit = isQuotaOrRateLimitError(errObj);
      const busyRetryDelayMs = this.nextTransientBusyRetryDelayMs(swarmId, key, errObj);
      if (quotaHit.matched) {
        const cd = this.quotaTracker.recordCooldown(quotaBucket, {
          retryAfterMs: quotaHit.retry_after_ms,
          reason: errObj.message,
        });
        this.updateMemberStateAndEmit(
          swarmId,
          memberName,
          {
            member_state: 'queued',
            runtime_state: 'cold',
            active_session_id: null,
            active_grant_id: null,
            last_error: errObj,
          },
          swarm.project_id,
        );
        this.emit('swarm.quota.cooldown', {
          swarm_id: swarmId,
          project_id: swarm.project_id,
          member_name: memberName,
          bucket_key: quotaBucket,
          cooldown_ms: cd.cooldown_ms,
          consecutive_hits: cd.consecutive_hits,
        });
        if (this.hasPendingModelSwitch(swarmId, memberName)) {
          await this.applyPendingModelSwitchIfAny(swarmId, memberName);
        }
        this.scheduleWake(swarmId, memberName, wakeOrigin, cd.cooldown_ms);
      } else if (busyRetryDelayMs !== null) {
        // Without unread messages the nudge is the only reason for the retried turn.
        if (watchdogNudge !== null) this.pendingWatchdogNudge.set(key, watchdogNudge);
        this.updateMemberStateAndEmit(
          swarmId,
          memberName,
          {
            member_state: 'queued',
            runtime_state: 'cold',
            active_session_id: null,
            active_grant_id: null,
            last_error: errObj,
          },
          swarm.project_id,
        );
        if (this.hasPendingModelSwitch(swarmId, memberName)) {
          await this.applyPendingModelSwitchIfAny(swarmId, memberName);
        }
        this.clearWakeTimer(swarmId, memberName);
        this.scheduleWake(swarmId, memberName, wakeOrigin, busyRetryDelayMs);
      } else {
        this.updateMemberStateAndEmit(
          swarmId,
          memberName,
          {
            member_state: 'failed',
            runtime_state: 'cold',
            active_session_id: null,
            active_grant_id: null,
            last_error: errObj,
          },
          swarm.project_id,
        );
        if (this.hasPendingModelSwitch(swarmId, memberName)) {
          await this.applyPendingModelSwitchIfAny(swarmId, memberName);
        }
        this.reportWorkerFailure(swarmId, memberName, false);
      }
    } finally {
      this.inFlightTurns.delete(key);
    }
  }

  /** Observes a real `Sessions.live` turn until `done` resolves and settles cleanly into `settleTurn`. */
  private watchRealSessionCompletion(
    swarmId: string,
    memberName: string,
    sessionId: string,
    grantId: string,
    wakeOrigin: string | null,
    checkoutId: string,
  ): void {
    const donePromise = this.ports.sessions.live?.get(sessionId)?.done;
    if (!donePromise) return;
    void donePromise.then(async () => {
      if (this.closed) return;
      try {
        const session = this.ports.sessions.get(sessionId);
        const rawStatus = String(session.status ?? 'unknown');
        const outcome: SwarmTurnSettlement['outcome'] =
          rawStatus === 'succeeded'
            ? 'succeeded'
            : rawStatus === 'failed'
              ? 'failed'
              : rawStatus === 'cancelled'
                ? 'cancelled'
                : 'unknown';
        const finalText = this.extractSessionAssistantText(sessionId, outcome);
        const evidencePort = this.createEvidencePort(this.store.getSwarm(swarmId).project_id);
        const hostSignals = extractTurnEvidenceSignals(evidencePort, grantId);
        const nativeEvidence = this.observedNativeExternalTool(sessionId);
        const ws = await this.getWorkspaceSnapshot(
          this.store.getSwarm(swarmId).project_id,
          checkoutId,
        );
        const sessionResult = session.result as {
          error?: { code?: string; message?: string; subcode?: unknown; usage_limit?: unknown };
          stop_reason?: unknown;
          stderr?: unknown;
        } | null;
        const sessionError = sessionResult?.error;
        const usageLimit = sanitizeUsageLimitMeta(sessionError?.usage_limit, this.nowMs());
        let settlementError: SwarmTurnSettlement['error'] =
          sessionError && typeof sessionError.message === 'string' && sessionError.message.trim()
            ? { code: String(sessionError.code ?? 'RUNTIME_FAILED'), message: sessionError.message,
                ...(sessionError.code === 'NATIVE_PROVIDER_FAILED' ? dshFailureCause(sessionError.subcode) : {}),
                ...(usageLimit ? { usage_limit: usageLimit } : {}) }
            : null;
        if (outcome === 'failed' && !settlementError) {
          const stopReason = sessionResult?.stop_reason;
          const stderr = sessionResult?.stderr;
          if (stopReason === 'timeout') {
            settlementError = {
              code: 'SESSION_TIMEOUT',
              message: 'Turn timed out before completing.',
            };
          } else if (typeof stopReason === 'string' && stopReason.trim()) {
            settlementError = {
              code: 'RUNTIME_FAILED',
              message: `Turn failed (${stopReason.trim()}).`,
            };
          } else if (typeof stderr === 'string' && stderr.trim()) {
            settlementError = {
              code: 'RUNTIME_FAILED',
              message: stderr.trim().slice(-400),
            };
          }
        }
        await this.settleTurn(swarmId, memberName, sessionId, grantId, wakeOrigin, {
          outcome,
          final_assistant_text: finalText,
          had_external_evidence: hostSignals.had_external_evidence || nativeEvidence,
          tree_hash: ws.tree_oid,
          fail_cmd_signature: hostSignals.fail_cmd_signature,
          native_session_id:
            typeof session.native_session_id === 'string' ? session.native_session_id : null,
          error: settlementError,
        });
      } catch (error) {
        await this.settleTurn(swarmId, memberName, sessionId, grantId, wakeOrigin, {
          outcome: 'unknown',
          error: publicError(error),
        });
      } finally {
        this.trimIdleRuntimesAfter(sessionId);
      }
    });
  }

  /** A member's process is only reclaimable once its turn is settled here, which is
   * later than the session's own end-of-turn trim. */
  private trimIdleRuntimesAfter(sessionId: string): void {
    if (this.closed) return;
    try {
      const nodeId = this.ports.sessions.get(sessionId).node_id;
      if (nodeId) this.ports.sessions.conversationRuntimes?.requestIdleTrim?.(nodeId);
    } catch {
      /* Reclaiming idle processes must not affect the settled turn. */
    }
  }

  private readSessionAssistantOutput(
    sessionId: string,
    status: string,
  ): { output: AssistantOutput; seq: number } | null {
    if (!this.assistantOutputs) return null;
    try {
      const normalizedStatus = status === 'active' ? 'running' : status;
      let output = this.assistantOutputs.read(sessionId, normalizedStatus, '', false);
      let guard = 0;
      while (output.rebuilding && guard < 16) {
        output = this.assistantOutputs.read(sessionId, normalizedStatus, '', false);
        guard += 1;
      }
      return { output, seq: this.assistantOutputs.cursor(sessionId) };
    } catch {
      return null;
    }
  }

  private formatMemberSessionText(output: AssistantOutput | null): string {
    if (!output) return '';
    return output.messages
      .map((m) => m.text.trim())
      .filter((t) => t.length > 0)
      .join('\n\n');
  }

  private extractSessionAssistantText(sessionId: string, status: string): string {
    const projected = this.readSessionAssistantOutput(sessionId, status);
    if (!projected) return '';
    const { output } = projected;
    if (output.final_message_id) {
      const finalMsg = output.messages.find((m) => m.id === output.final_message_id);
      if (finalMsg?.text) return finalMsg.text;
    }
    const answers = output.messages.filter((m) => m.channel === 'answer' && m.text.trim());
    if (answers.length > 0) return answers.map((m) => m.text).join('\n\n');
    return this.formatMemberSessionText(output);
  }

  private observedNativeExternalTool(sessionId: string): boolean {
    try {
      const rows = this.db
        .prepare(
          `SELECT payload_json FROM session_events
           WHERE session_id = ? AND kind IN ('native', 'native.event', 'tool.call', 'assistant.tool_use')
           LIMIT 256`,
        )
        .all(sessionId) as Array<{ payload_json?: unknown }>;
      for (const row of rows) {
        if (typeof row.payload_json !== 'string') continue;
        const text = row.payload_json;
        if (
          text.includes('"tool_use"') ||
          text.includes('"tool/call"') ||
          text.includes('"item/tool/call"') ||
          text.includes('"tool_call"')
        ) {
          if (!text.includes('mcp_crossnode_swarm_') && !text.includes('"swarm_')) {
            return true;
          }
        }
      }
    } catch {
      /* session_events table may not exist in minimal unit-test DBs. */
    }
    return false;
  }

  /** Settle a completed Swarm member turn, revoke per-turn grant, run guards & coalesce follow-up wakes. */
  async settleTurn(
    swarmId: string,
    memberName: string,
    sessionId: string,
    grantId: string,
    wakeOrigin: string | null,
    settlement: SwarmTurnSettlement,
  ): Promise<void> {
    const key = this.memberKey(swarmId, memberName);
    this.authorizedForks.delete(sessionId);
    this.activeSessionToMember.delete(sessionId);
    const wasResumed = this.resumedSessions.delete(sessionId);
    const wasAttachedToMain = this.mainAttachedSessions.delete(sessionId);
    const swarm = this.store.getSwarm(swarmId);
    const member = this.store.getMember(swarmId, memberName);
    this.closeWorkerSessionBrowsersQuietly(swarm.project_id, sessionId);
    if (member.active_grant_id !== grantId) {
      try {
        this.ports.host(swarm.project_id).store.revoke(grantId);
      } catch {}
      // Late settlement of a cancelled/superseded turn must still close its historical
      // swarm_member_sessions row so hibernation checks do not see a stale 'active' row.
      try {
        this.db
          .prepare(
            `UPDATE swarm_member_sessions
             SET status = ?, updated_at = ?
             WHERE session_id = ? AND grant_id = ? AND status = 'active'`,
          )
          .run(settlement.outcome, new Date().toISOString(), sessionId, grantId);
      } catch {}
      return;
    }

    // Decouple grant lifetime from resident process lifetime: revoke immediately on turn end.
    try {
      this.ports.host(swarm.project_id).store.revoke(grantId);
    } catch {}

    const postsThisTurn = this.turnPostCount.get(key) ?? 0;
    this.turnPostCount.delete(key);

    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `UPDATE swarm_member_sessions
           SET status = ?, board_seq_at_settle = ?, updated_at = ?
           WHERE session_id = ?`,
        )
        .run(
          settlement.outcome,
          settlement.outcome === 'succeeded' ? member.delivered_seq : null,
          now,
          sessionId,
        );
    } catch {
      /* Non-fatal if session row was not recorded (direct settleTurn unit test). */
    }

    const outcome = this.router.recordTurnOutcome(swarmId, memberName, {
      had_external_evidence: settlement.had_external_evidence ?? false,
      tree_hash: settlement.tree_hash ?? null,
      fail_cmd_signature: settlement.fail_cmd_signature ?? null,
      peer_name: wakeOrigin,
    });
    if (outcome.oscillation_detected && memberName !== SWARM_COORDINATOR_NAME) {
      this.scheduleWake(swarmId, SWARM_COORDINATOR_NAME, null, 0);
    }

    if (member.member_state === 'killed') return;

    if (settlement.outcome === 'unknown') {
      this.reclaimTaskReadGrantIfFinished(swarmId, memberName);
      this.updateMemberStateAndEmit(swarmId, memberName, {
        member_state: 'unknown',
        runtime_state: 'cold',
        active_session_id: null,
        active_grant_id: null,
        last_error: settlement.error ?? {
          code: 'STATE_UNKNOWN',
          message: 'Turn ended with unconfirmed outcome.',
        },
      });
      return;
    }
    if (settlement.outcome === 'failed') {
      this.memberActivityMs.set(key, this.nowMs());
      let errObj: NonNullable<SwarmTurnSettlement['error']> & { usage_limit_wait?: SwarmUsageLimitWait } =
        settlement.error ?? { code: 'RUNTIME_FAILED', message: 'Turn failed.' };
      const preservedNativeSessionId =
        typeof settlement.native_session_id === 'string' &&
        settlement.native_session_id.trim() &&
        !NON_RESUMABLE_ERRORS.has(errObj.code)
          ? settlement.native_session_id
          : undefined;
      const worked = settlement.had_external_evidence === true;
      // Synchronous: the member leaves `working` in the same tick, as on every failure path.
      const usageLimit = this.waitForUsageLimitReset(swarmId, memberName, sessionId, wakeOrigin, errObj, {
        worked,
        native_session_id: preservedNativeSessionId,
      });
      if (usageLimit === 'waiting') {
        if (this.hasPendingModelSwitch(swarmId, memberName)) {
          // A switch to another model ends the wait right away.
          await this.applyPendingModelSwitchIfAny(swarmId, memberName);
        }
        this.reportWorkerFailure(swarmId, memberName, worked);
        return;
      }
      if (isUsageLimitError(errObj)) {
        errObj = {
          ...errObj,
          usage_limit_wait: {
            source_session_id: sessionId,
            resume_at: null,
            worked,
            ...(usageLimit === 'chain_limited' ? { chain_limited: true } : {}),
          },
        };
      }
      const quotaHit = usageLimit === 'chain_limited' ? { matched: false } : isQuotaOrRateLimitError(errObj);
      if (quotaHit.matched) {
        const bucket = this.quotaBucketForMember(member);
        const cd = this.quotaTracker.recordCooldown(bucket, {
          retryAfterMs: quotaHit.retry_after_ms,
          reason: errObj.message,
        });
        // Preserve pending wake cursor so the member retries after cooldown without losing unread messages.
        const current = this.store.getMember(swarmId, memberName);
        if (current.pending_wake_seq <= current.delivered_seq) {
          this.store.updateMemberState(swarmId, memberName, {
            delivered_seq: Math.max(0, current.acked_seq),
          });
        }
        const projectId = this.store.getSwarm(swarmId).project_id;
        this.updateMemberStateAndEmit(
          swarmId,
          memberName,
          {
            member_state: 'queued',
            runtime_state: 'cold',
            active_session_id: null,
            active_grant_id: null,
            last_error: errObj,
            ...(preservedNativeSessionId ? { native_session_id: preservedNativeSessionId } : {}),
          },
          projectId,
        );
        this.emit('swarm.quota.cooldown', {
          swarm_id: swarmId,
          project_id: projectId,
          member_name: memberName,
          bucket_key: bucket,
          cooldown_ms: cd.cooldown_ms,
          consecutive_hits: cd.consecutive_hits,
        });
        if (this.hasPendingModelSwitch(swarmId, memberName)) {
          await this.applyPendingModelSwitchIfAny(swarmId, memberName);
        }
        this.scheduleWake(swarmId, memberName, wakeOrigin, cd.cooldown_ms);
        return;
      }

      const busyRetryDelayMs = this.nextTransientBusyRetryDelayMs(swarmId, key, errObj);
      if (busyRetryDelayMs !== null) {
        const current = this.store.getMember(swarmId, memberName);
        if (current.pending_wake_seq <= current.delivered_seq && current.delivered_seq > current.acked_seq) {
          this.store.updateMemberState(swarmId, memberName, {
            delivered_seq: Math.max(0, current.acked_seq),
          });
        }
        const projectId = this.store.getSwarm(swarmId).project_id;
        this.updateMemberStateAndEmit(
          swarmId,
          memberName,
          {
            member_state: 'queued',
            runtime_state: 'cold',
            active_session_id: null,
            active_grant_id: null,
            last_error: errObj,
            ...(preservedNativeSessionId ? { native_session_id: preservedNativeSessionId } : {}),
          },
          projectId,
        );
        if (this.hasPendingModelSwitch(swarmId, memberName)) {
          await this.applyPendingModelSwitchIfAny(swarmId, memberName);
        }
        this.clearWakeTimer(swarmId, memberName);
        this.scheduleWake(swarmId, memberName, wakeOrigin, busyRetryDelayMs);
        return;
      }
      const currentFailed = this.store.getMember(swarmId, memberName);
      const trackedOtherActive = [...this.activeSessionToMember.values()].some(
        (entry) => entry.swarmId === swarmId && entry.memberName === memberName,
      );
      const oldExecutionSettled =
        (currentFailed.active_session_id === null ||
          currentFailed.active_session_id === sessionId) &&
        !trackedOtherActive;
      const currentSwarm = this.store.getSwarm(swarmId);
      const canAttemptColdStartFallback =
        wasResumed &&
        UNRESUMABLE_NATIVE_SESSION_ERRORS.has(errObj.code) &&
        oldExecutionSettled &&
        !settlement.had_external_evidence &&
        postsThisTurn === 0 &&
        !this.coldFallbackAttempted.has(key) &&
        currentFailed.pending_wake_seq > currentFailed.acked_seq &&
        !this.closed &&
        currentSwarm.status === 'active' &&
        !this.store.snapshot(swarmId).budget.exhausted;

      if (canAttemptColdStartFallback) {
        const boardMsgs = this.store.readBoardMessages(swarmId, { limit: 100 }).messages;
        const origBrief =
          boardMsgs.find((m) => m.kind === 'brief' && m.mentions.includes(currentFailed.name))
            ?.body ??
          currentSwarm.goal ??
          'Continue assigned work.';
        const wsSnapshot = await this.getWorkspaceSnapshot(
          currentSwarm.project_id,
          currentFailed.checkout_id,
        );
        const postAwaitSwarm = this.store.getSwarm(swarmId);
        const postAwaitMember = this.store.getMember(swarmId, memberName);
        if (postAwaitMember.member_state === 'killed' || postAwaitMember.member_state === 'stopped') {
          return;
        }
        const postAwaitTrackedActive = [...this.activeSessionToMember.values()].some(
          (entry) => entry.swarmId === swarmId && entry.memberName === memberName,
        );
        const stillEligible =
          !this.closed &&
          postAwaitSwarm.status === 'active' &&
          !this.store.snapshot(swarmId).budget.exhausted &&
          postAwaitMember.member_state !== 'killing' &&
          (postAwaitMember.active_session_id === null ||
            postAwaitMember.active_session_id === sessionId) &&
          !postAwaitTrackedActive &&
          postAwaitMember.pending_wake_seq > postAwaitMember.acked_seq &&
          !this.coldFallbackAttempted.has(key);
        if (stillEligible) {
          this.coldFallbackAttempted.add(key);
          const rolledBackDeliveredSeq = Math.max(0, postAwaitMember.acked_seq);
          const selfHandoff = buildSelfHandoffPack({
            swarm_id: swarmId,
            title: postAwaitSwarm.title,
            goal: postAwaitSwarm.goal,
            overview: postAwaitSwarm.overview,
            member_name: postAwaitMember.name,
            member_role: postAwaitMember.role,
            member_permission: postAwaitMember.permission,
            member_workspace: postAwaitMember.workspace_mode,
            old_model: postAwaitMember.model,
            new_model: postAwaitMember.model,
            old_reasoning_effort: postAwaitMember.reasoning_effort,
            new_reasoning_effort: postAwaitMember.reasoning_effort,
            member_epoch: postAwaitMember.member_epoch,
            reason: `One-shot cold-start fallback after non-resumable native session error (${errObj.code}).`,
            original_brief: origBrief,
            workspace_state: wsSnapshot,
            board_messages: boardMsgs,
            delivered_seq: rolledBackDeliveredSeq,
            current_epoch: postAwaitSwarm.epoch,
          });
          this.pendingTransfer.set(key, {
            kind: 'self_handoff',
            prefix_xml: selfHandoff.text,
          });
          this.updateMemberStateAndEmit(
            swarmId,
            memberName,
            {
              ...(postAwaitMember.delivered_seq > postAwaitMember.acked_seq
                ? { delivered_seq: rolledBackDeliveredSeq }
                : {}),
              native_session_id: null,
              member_state: 'queued',
              runtime_state: 'cold',
              active_session_id: null,
              active_grant_id: null,
              last_error: errObj,
            },
            postAwaitSwarm.project_id,
          );
          if (this.hasPendingModelSwitch(swarmId, memberName)) {
            await this.applyPendingModelSwitchIfAny(swarmId, memberName);
          }
          this.scheduleWake(swarmId, memberName, wakeOrigin, 0);
          return;
        }
      }

      const latestFailed = this.store.getMember(swarmId, memberName);
      if (
        latestFailed.pending_wake_seq <= latestFailed.delivered_seq &&
        latestFailed.delivered_seq > latestFailed.acked_seq
      ) {
        this.store.updateMemberState(swarmId, memberName, {
          delivered_seq: Math.max(0, latestFailed.acked_seq),
        });
      }
      this.reclaimTaskReadGrantIfFinished(swarmId, memberName);
      this.updateMemberStateAndEmit(swarmId, memberName, {
        member_state: 'failed',
        runtime_state: 'cold',
        active_session_id: null,
        active_grant_id: null,
        last_error: errObj,
        ...(preservedNativeSessionId ? { native_session_id: preservedNativeSessionId } : {}),
      });
      if (this.hasPendingModelSwitch(swarmId, memberName)) {
        await this.applyPendingModelSwitchIfAny(swarmId, memberName);
      }
      this.reportWorkerFailure(swarmId, memberName, settlement.had_external_evidence === true);
      return;
    }
    if (settlement.outcome === 'cancelled') {
      const preservedNativeSessionId =
        typeof settlement.native_session_id === 'string' && settlement.native_session_id.trim()
          ? settlement.native_session_id
          : undefined;
      // Conversation cleanup can drain an interrupt before this watcher settles.
      // Worker posts alone must never restart an explicitly stopped coordinator.
      const pending = member.role === 'coordinator' ? this.pendingMainTurns.get(swarmId) : undefined;
      const resume = pending && member.pending_wake_seq > member.delivered_seq &&
        pending.interjectionIds.find(id =>
          this.ports.canResumeInterjection?.(swarm.host_conversation_id, id, sessionId));
      if (resume) pending.wakeInterjectionId = resume;
      if (!resume) {
        this.reclaimTaskReadGrantIfFinished(swarmId, memberName);
      }
      this.updateMemberStateAndEmit(swarmId, memberName, {
        member_state: resume && swarm.status === 'active' ? 'queued' : 'stopped',
        runtime_state: 'cold',
        active_session_id: null,
        active_grant_id: null,
        ...(preservedNativeSessionId ? { native_session_id: preservedNativeSessionId } : {}),
      });
      if (this.hasPendingModelSwitch(swarmId, memberName)) {
        await this.applyPendingModelSwitchIfAny(swarmId, memberName);
      }
      if (resume) this.scheduleWake(swarmId, memberName, null, 0);
      return;
    }

    // Guard against native CLI executor errors reported as a completed turn with warning text
    // (e.g. Antigravity "⚠ agent executor error: building toolbox: ...").
    const trimmedAssistantText = (settlement.final_assistant_text ?? '').trim();
    if (
      postsThisTurn === 0 &&
      /agent executor error:/i.test(trimmedAssistantText)
    ) {
      const currentFailed = this.store.getMember(swarmId, memberName);
      if (
        currentFailed.pending_wake_seq <= currentFailed.delivered_seq &&
        currentFailed.delivered_seq > currentFailed.acked_seq
      ) {
        this.store.updateMemberState(swarmId, memberName, {
          delivered_seq: Math.max(0, currentFailed.acked_seq),
        });
      }
      this.reclaimTaskReadGrantIfFinished(swarmId, memberName);
      this.updateMemberStateAndEmit(
        swarmId,
        memberName,
        {
          member_state: 'failed',
          runtime_state: 'cold',
          active_session_id: null,
          active_grant_id: null,
          last_error: {
            code: 'AGENT_EXECUTOR_ERROR',
            message: trimmedAssistantText.slice(0, 1000),
          },
        },
        swarm.project_id,
      );
      if (this.hasPendingModelSwitch(swarmId, memberName)) {
        await this.applyPendingModelSwitchIfAny(swarmId, memberName);
      }
      this.reportWorkerFailure(swarmId, memberName, settlement.had_external_evidence === true);
      return;
    }

    // Succeeded: clear any quota backoff, busy retry counter, and one-shot cold-fallback guard.
    this.memberActivityMs.set(key, this.nowMs());
    this.coldFallbackAttempted.delete(key);
    this.busyRetryCount.delete(key);
    this.usageLimitHits.delete(key);
    this.quotaTracker.clearCooldown(this.quotaBucketForMember(member));

    // Succeeded: check silent-turn fallback for woken Workers (Phase 2 Q1 Option A).
    if (member.role === 'worker' && postsThisTurn === 0) {
      const fallback = this.router.handleSilentTurnEnd(
        swarmId,
        memberName,
        settlement.final_assistant_text ?? '',
        wakeOrigin,
        'silent_fallback_' + sessionId,
      );
      if (!fallback.replayed) {
        this.emit('swarm.board.posted', {
          swarm_id: swarmId,
          project_id: swarm.project_id,
          seq: fallback.message.seq,
          sender: null,
          kind: 'system_fallback',
          priority: 'normal',
          epoch: fallback.message.epoch,
        });
        for (const receipt of fallback.receipts) {
          if (receipt.status === 'deferred_working') {
            this.deferredUncountedWakes.add(this.memberKey(swarmId, receipt.target_name));
          }
        }
      }
      for (const planned of fallback.wakes) {
        this.scheduleWake(swarmId, planned.member_name, memberName, 0);
      }
    } else if (
      member.role === 'coordinator' &&
      !wasAttachedToMain &&
      postsThisTurn === 0 &&
      trimmedAssistantText.length > 0
    ) {
      // Mirror silent Coordinator text to the Swarm board ONLY when not already projected into main chat.
      const routed = this.router.routePost(swarmId, memberName, {
        idempotency_key: 'coord_silent_' + sessionId,
        kind: 'status_update',
        priority: 'normal',
        body: trimmedAssistantText.slice(0, 16_000),
        mentions: [],
        artifact_ids: [],
        evidence_op_ids: [],
      });
      if (!routed.replayed) {
        this.emit('swarm.board.posted', {
          swarm_id: swarmId,
          project_id: swarm.project_id,
          seq: routed.message.seq,
          sender: memberName,
          kind: 'status_update',
          priority: 'normal',
        });
      }
    }

    const latest = this.store.getMember(swarmId, memberName);
    this.store.advanceAckedSeq(swarmId, memberName, latest.delivered_seq);
    const hasUnreadWake = latest.pending_wake_seq > latest.delivered_seq;
    let nextMemberState: SwarmMemberRecord['member_state'] = hasUnreadWake ? 'queued' : 'waiting';
    if (member.role === 'coordinator' && !hasUnreadWake) {
      const freshSwarm = this.store.getSwarm(swarmId);
      const liveWorkers = this.store
        .listMembers(swarmId)
        .filter((m) => m.role === 'worker' && m.member_state !== 'killed');
      const hasBusyWorker = liveWorkers.some(
        (w) =>
          w.member_state === 'spawning' ||
          w.member_state === 'queued' ||
          w.member_state === 'working' ||
          w.runtime_state === 'reconnecting',
      );
      const hasTroubledWorker = liveWorkers.some(
        (w) => w.member_state === 'failed' || w.member_state === 'unknown',
      );
      const workstreams = freshSwarm.overview.workstreams;
      const allWorkstreamsTerminal =
        workstreams.length > 0
          ? workstreams.every(
              (ws) =>
                ws.status === 'verified' ||
                ws.status === 'landed' ||
                ws.status === 'cancelled' ||
                (ws.status as string) === 'completed',
            )
          : true;
      if (
        !hasBusyWorker &&
        !hasTroubledWorker &&
        allWorkstreamsTerminal &&
        (workstreams.length > 0 || trimmedAssistantText.length > 0 || postsThisTurn > 0)
      ) {
        nextMemberState = 'waiting_for_user';
      }
    }
    this.reclaimTaskReadGrantIfFinished(swarmId, memberName);
    this.updateMemberStateAndEmit(swarmId, memberName, {
      member_state: nextMemberState,
      runtime_state: 'warm',
      active_session_id: null,
      active_grant_id: null,
      ...(settlement.native_session_id !== undefined
        ? { native_session_id: settlement.native_session_id }
        : {}),
    });

    if (this.hasPendingModelSwitch(swarmId, memberName)) {
      await this.applyPendingModelSwitchIfAny(swarmId, memberName);
    }

    if (hasUnreadWake) {
      this.scheduleWake(swarmId, memberName, null, 0);
    }
  }

  private collectMemberGrantIds(swarmId: string, member: SwarmMemberRecord): Set<string> {
    const ids = new Set<string>();
    if (member.active_grant_id) ids.add(member.active_grant_id);
    const host = this.ports.host(this.store.getSwarm(swarmId).project_id);
    for (const grant of host.config.grants) {
      if (grant.swarm?.swarm_id === swarmId && grant.swarm?.member_id === member.member_id) {
        ids.add(grant.id);
      }
    }
    try {
      const rows = this.db
        .prepare('SELECT grant_id FROM swarm_member_sessions WHERE swarm_id = ? AND member_id = ?')
        .all(swarmId, member.member_id) as Array<{ grant_id?: unknown }>;
      for (const row of rows) {
        if (typeof row.grant_id === 'string') ids.add(row.grant_id);
      }
    } catch {
      /* Ignore if closed. */
    }
    return ids;
  }

  private cancelActiveSessionQuietly(projectId: string, member: SwarmMemberRecord): boolean {
    if (member.active_grant_id) {
      try {
        this.ports.host(projectId).store.revoke(member.active_grant_id);
      } catch {}
    }
    if (!member.active_session_id) return false;
    const cancelledSessionId = member.active_session_id;
    this.activeSessionToMember.delete(cancelledSessionId);
    try {
      this.db
        .prepare(
          `UPDATE swarm_member_sessions
           SET status = 'cancelled', updated_at = ?
           WHERE session_id = ? AND status = 'active'`,
        )
        .run(new Date().toISOString(), cancelledSessionId);
    } catch {}
    try {
      void Promise.resolve(
        this.ports.sessions.cancel(cancelledSessionId, 'session_cancelled', {
          nativeInterrupt: true,
        }),
      ).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  private clearWakeTimer(swarmId: string, memberName: string): void {
    const key = this.memberKey(swarmId, memberName);
    const timer = this.wakeTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.wakeTimers.delete(key);
    }
  }

  private computeSchedulingPriority(member: SwarmMemberRecord): ExecutionPriority {
    if (member.role === 'coordinator') return 'P1';
    if (member.workspace_mode === 'target_checkout') return 'P2';
    return 'P3';
  }

  private quotaBucketForMember(member: SwarmMemberRecord): string {
    let accountIdentity = this.ports.resolveAccountIdentity?.(member.agent_profile_id) ?? null;
    if (!accountIdentity) {
      try {
        const profile = this.ports.profiles.get(member.agent_profile_id) as {
          id: string;
          model_provider?: string;
          dsh?: { provider?: string; profile?: string };
        };
        accountIdentity = profile.dsh?.provider ?? profile.model_provider ?? profile.id;
      } catch {
        accountIdentity = member.agent_profile_id;
      }
    }
    return formatQuotaBucketKey(member.provider, accountIdentity, member.agent_profile_id);
  }

  /**
   * Refresh watchdog liveness for an active Swarm member session whenever live streaming
   * or tool activity is observed by the Coordinator.
   */
  recordSessionActivity(sessionId: string, atMs = this.nowMs()): void {
    if (this.closed) return;
    const entry = this.activeSessionToMember.get(sessionId);
    if (!entry) return;
    const key = this.memberKey(entry.swarmId, entry.memberName);
    const prev = this.memberActivityMs.get(key) ?? 0;
    if (atMs > prev) {
      this.memberActivityMs.set(key, atMs);
    }
  }

  /**
   * Batch D: Mirror durable remote SSH disconnect/reconnect into member `runtime_state`
   * without changing logical `member_state='working'` or triggering duplicate wakes.
   */
  handleDurableConnectionChanged(sessionId: string, connected: boolean): void {
    if (this.closed) return;
    try {
      const row = this.db
        .prepare('SELECT swarm_id, member_name FROM swarm_member_sessions WHERE session_id = ?')
        .get(sessionId) as { swarm_id?: unknown; member_name?: unknown } | undefined;
      if (typeof row?.swarm_id !== 'string' || typeof row.member_name !== 'string') return;
      const member = this.store.getMember(row.swarm_id, row.member_name);
      if (member.member_state !== 'working' || member.active_session_id !== sessionId) return;
      const nextRuntime = connected ? 'active' : 'reconnecting';
      if (member.runtime_state === nextRuntime) return;
      const swarm = this.store.getSwarm(row.swarm_id);
      this.updateMemberStateAndEmit(
        row.swarm_id,
        row.member_name,
        {
          runtime_state: nextRuntime,
        },
        swarm.project_id,
      );
      this.memberActivityMs.set(this.memberKey(row.swarm_id, row.member_name), this.nowMs());
      this.emit(connected ? 'swarm.member.reconnected' : 'swarm.member.reconnecting', {
        swarm_id: row.swarm_id,
        project_id: swarm.project_id,
        member_name: row.member_name,
        session_id: sessionId,
      });
    } catch {
      /* Ignore if swarm/member was removed or closed. */
    }
  }

  /**
   * Runtime hibernation eligibility for independent Swarm worker keys (`sconv_*`).
   * Returns `null` when `conversationId` is not an independent Swarm worker so
   * normal chats and host-conversation coordinators continue through
   * `Conversations.canHibernateRuntime` unchanged.
   */
  canHibernateWorkerRuntime(input: {
    conversationId: string;
    sessionId?: string;
    unclaimedResumePrewarm?: true;
  }): { allowed: boolean; reason: string } | null {
    const id = input.conversationId;
    if (!id) return null;
    try {
      const row = this.db
        .prepare(
          `SELECT m.swarm_id, m.name, m.member_id, m.member_state, m.active_session_id,
                  m.delivered_seq, m.pending_wake_seq,
                  s.project_id, s.status AS swarm_status
           FROM swarm_members m
           JOIN swarms s ON s.id = m.swarm_id
           WHERE m.conversation_id = ?
             AND m.role = 'worker'
             AND m.conversation_id != s.host_conversation_id
           ORDER BY CASE WHEN s.status = 'active' THEN 0 ELSE 1 END, m.created_at DESC
           LIMIT 1`,
        )
        .get(id) as
        | {
            swarm_id: string;
            name: string;
            member_id: string;
            member_state: string;
            active_session_id: string | null;
            delivered_seq: number;
            pending_wake_seq: number;
            project_id: string;
            swarm_status: string;
          }
        | undefined;
      if (!row) return null;
      if (this.closed) return { allowed: false, reason: 'host_stopping' };

      const key = this.memberKey(row.swarm_id, row.name);
      if (row.active_session_id || this.inFlightTurns.has(key)) {
        return { allowed: false, reason: 'swarm_turn_active' };
      }
      if (input.sessionId && this.ports.sessions.live?.has(input.sessionId)) {
        return { allowed: false, reason: 'turn_unsettled' };
      }
      if (this.wakeTimers.has(key)) return { allowed: false, reason: 'swarm_wake_scheduled' };

      const workerSessions = this.db
        .prepare(
          `SELECT session_id, grant_id, status FROM swarm_member_sessions
           WHERE swarm_id = ? AND member_id = ?`,
        )
        .all(row.swarm_id, row.member_id) as Array<{
        session_id: string;
        grant_id: string;
        status: string;
      }>;
      if (input.sessionId && !workerSessions.some((s) => s.session_id === input.sessionId)) {
        return { allowed: false, reason: 'runtime_context_unconfirmed' };
      }
      for (const s of workerSessions) {
        if (s.status === 'active' || this.ports.sessions.live?.has(s.session_id)) {
          return { allowed: false, reason: 'turn_unsettled' };
        }
        const sched = this.ports.scheduler?.session(s.session_id);
        if (sched && (sched.state === 'queued' || sched.state === 'admitted')) {
          return { allowed: false, reason: 'swarm_scheduler_inflight' };
        }
      }

      if (workerSessions.length > 0) {
        const sessionIdsJson = JSON.stringify(workerSessions.map((s) => s.session_id));
        const isMissingTable = (err: unknown): boolean =>
          /no such table/i.test(err instanceof Error ? err.message : String(err));
        try {
          if (
            this.db
              .prepare(
                `SELECT 1 FROM session_durable_turns
                 WHERE session_id IN (SELECT value FROM json_each(?))
                   AND state IN ('pending', 'cancel_requested')
                 LIMIT 1`,
              )
              .get(sessionIdsJson)
          ) {
            return { allowed: false, reason: 'runtime_recovery_pending' };
          }
        } catch (err) {
          if (!isMissingTable(err)) throw err;
        }
        try {
          if (
            this.db
              .prepare(
                `SELECT 1 FROM checkout_write_leases
                 WHERE owner_kind = 'session'
                   AND owner_id IN (SELECT value FROM json_each(?))
                 LIMIT 1`,
              )
              .get(sessionIdsJson)
          ) {
            return { allowed: false, reason: 'checkout_lease_active' };
          }
        } catch (err) {
          if (!isMissingTable(err)) throw err;
        }
      }

      const grants = [...new Set(workerSessions.map((s) => s.grant_id).filter(Boolean))];
      if (grants.length > 0) {
        const host = this.ports.host(row.project_id);
        if (host.closed || host.maintenance) {
          return { allowed: false, reason: 'host_unavailable' };
        }
        const encoded = JSON.stringify(grants);
        if (
          host.store.db
            .prepare(
              `SELECT 1 FROM operations o
               WHERE o.grant_id IN (SELECT value FROM json_each(?))
                 AND (o.status IN ('accepted', 'running', 'awaiting_approval')
                   OR (o.status IN ('unknown', 'partial') AND NOT EXISTS (
                     SELECT 1 FROM reconciliations r WHERE r.operation_id = o.id
                   )))
               LIMIT 1`,
            )
            .get(encoded)
        ) {
          return { allowed: false, reason: 'operation_unsettled' };
        }
      }

      if (row.member_state === 'killed') {
        return { allowed: true, reason: 'swarm_worker_killed' };
      }
      if (row.member_state === 'unknown') {
        return { allowed: false, reason: 'outcome_unconfirmed' };
      }
      // Failed / stopped workers or members of non-active (paused/shutdown/completed) swarms
      // do not auto-wake on unread seqs and must remain eligible to hibernate.
      if (
        row.swarm_status !== 'active' ||
        row.member_state === 'stopped' ||
        row.member_state === 'failed'
      ) {
        return { allowed: true, reason: 'swarm_worker_inactive' };
      }
      if (
        row.member_state === 'working' ||
        row.member_state === 'queued' ||
        row.member_state === 'spawning' ||
        row.member_state === 'killing'
      ) {
        return { allowed: false, reason: 'swarm_member_busy' };
      }
      if (row.pending_wake_seq > row.delivered_seq) {
        return { allowed: false, reason: 'swarm_wake_pending' };
      }

      return { allowed: true, reason: 'swarm_worker_idle' };
    } catch {
      return { allowed: false, reason: 'swarm_hibernation_check_failed' };
    }
  }

  /**
   * Batch D: Warm-pool LRU eviction score for `ConversationRuntimes`.
   * Higher scores are kept warmer; active current-round Swarm members outrank idle single chats (0),
   * standby prior-round waiting workers rank below idle single chats (-5),
   * and Helpers (`depth=2`) are cold-stored before Workers (`depth=1`) and Coordinator (`depth=0`).
   */
  warmPoolEvictionScore(conversationId: string): number {
    try {
      const row = this.db
        .prepare(
          `SELECT m.name, m.depth, m.member_state, m.checkout_id, s.status, s.overview_json
           FROM swarm_members m
           JOIN swarms s ON s.id = m.swarm_id
           WHERE m.conversation_id = ?
           ORDER BY CASE WHEN s.status = 'active' THEN 0 ELSE 1 END, m.created_at DESC
           LIMIT 1`,
        )
        .get(conversationId) as
        | {
            name?: unknown;
            depth?: unknown;
            member_state?: unknown;
            checkout_id?: unknown;
            status?: unknown;
            overview_json?: unknown;
          }
        | undefined;
      if (!row) return 0;
      if (row.status !== 'active') return -10;
      if (row.member_state === 'killed' || row.member_state === 'stopped' || row.member_state === 'failed') {
        return -20;
      }
      const depth = Number(row.depth ?? 1);
      if (depth <= 0) return 300;
      if (row.member_state === 'waiting' && typeof row.overview_json === 'string') {
        try {
          const overview = JSON.parse(row.overview_json) as {
            workstreams?: Array<{ owner?: string | null; checkout_id?: string | null }>;
          };
          const workstreams = Array.isArray(overview.workstreams) ? overview.workstreams : [];
          if (workstreams.length > 0) {
            const memberName = String(row.name ?? '');
            const checkoutId = String(row.checkout_id ?? '');
            const inCurrentRound = workstreams.some(
              (ws) =>
                ws.owner === memberName ||
                (ws.checkout_id && ws.checkout_id !== PRIMARY_CHECKOUT_ID && ws.checkout_id === checkoutId),
            );
            if (!inCurrentRound) return -5;
          }
        } catch {
          /* Fallback to normal depth score if overview JSON is malformed. */
        }
      }
      if (depth === 1) return 200;
      return 100;
    } catch {
      return 0;
    }
  }

  /**
   * Batch D: Option 2.A Dual-Proof Local Restart Auto-Reconciliation + Durable Lease Restoration.
   * Scans active/paused/needs_attention Swarms for `projectId` after Coordinator/Host restart:
   * - Live durable turns stay attached in `reconnecting` with checkout write lease preserved.
   * - Previously `waiting` warm members naturally downgrade to `stopped` (`cold`).
   * - Local non-durable in-flight members auto-reconcile to `stopped` ONLY when BOTH local OS
   *   process death AND zero unreconciled Host operations/busy checkout are proven; otherwise
   *   strictly remain fenced in `unknown` without blocking healthy slices on other worktrees.
   */
  async recoverProject(projectId: string): Promise<SwarmProjectRecoverySummary> {
    const summary: SwarmProjectRecoverySummary = {
      project_id: projectId,
      durable_reconnecting: [],
      auto_reconciled: [],
      fenced_unknown: [],
      downgraded_warm: [],
    };
    if (this.closed) return summary;

    let host: Host;
    try {
      host = this.ports.host(projectId);
    } catch {
      return summary;
    }

    const hasTable = (db: DatabaseSync, name: string): boolean => {
      try {
        return Boolean(
          db
            .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
            .get(name),
        );
      } catch {
        return false;
      }
    };
    const hasDurableTurnsTable = hasTable(this.db, 'session_durable_turns');
    const hasAgentSessionsTable = hasTable(this.db, 'agent_sessions');
    const hasHostOpsTable = hasTable(host.store.db, 'operations');

    const swarms = this.store
      .listSwarms(projectId)
      .filter((s) => s.status === 'active' || s.status === 'paused' || s.status === 'needs_attention');

    for (const swarm of swarms) {
      const members = this.store.listMembers(swarm.id);
      for (const member of members) {
        if (member.member_state === 'killed') continue;

        // 1. Previously warm waiting members fall back to cold stopped across process restart.
        if (member.member_state === 'waiting' && member.runtime_state === 'warm' && !member.active_session_id) {
          this.updateMemberStateAndEmit(
            swarm.id,
            member.name,
            {
              member_state: 'stopped',
              runtime_state: 'cold',
            },
            projectId,
          );
          summary.downgraded_warm.push({ swarm_id: swarm.id, member_name: member.name });
          continue;
        }

        // 2. Orphaned in-flight turns (`working` / `killing` or non-null active_session_id).
        if (
          member.member_state !== 'working' &&
          member.member_state !== 'killing' &&
          !member.active_session_id
        ) {
          continue;
        }

        const sessionId = member.active_session_id;
        const grantId = member.active_grant_id;

        let isDurableLive = false;
        if (sessionId && hasDurableTurnsTable) {
          const durableRow = this.db
            .prepare(
              "SELECT 1 FROM session_durable_turns WHERE session_id = ? AND state IN ('pending', 'cancel_requested')",
            )
            .get(sessionId);
          isDurableLive = Boolean(durableRow);
        }

        let sessionStatus: string | null = null;
        let runtimeDirectory: string | null = null;
        if (sessionId && hasAgentSessionsTable) {
          const sessRow = this.db
            .prepare('SELECT status, runtime_directory FROM agent_sessions WHERE id = ?')
            .get(sessionId) as { status?: unknown; runtime_directory?: unknown } | undefined;
          if (typeof sessRow?.status === 'string') sessionStatus = sessRow.status;
          if (typeof sessRow?.runtime_directory === 'string') {
            runtimeDirectory = sessRow.runtime_directory;
          }
        }

        // Proof 2: Inspect Host operations & checkout busy state for active_grant_id.
        const unreconciledOpIds: string[] = [];
        if (grantId && hasHostOpsTable) {
          const opRows = host.store.db
            .prepare(
              "SELECT id FROM operations WHERE grant_id = ? AND status IN ('accepted', 'running', 'unknown', 'partial')",
            )
            .all(grantId) as Array<{ id?: unknown }>;
          for (const opRow of opRows) {
            if (typeof opRow.id !== 'string') continue;
            const reconciled = host.store.reconciliation(opRow.id);
            if (!reconciled) {
              unreconciledOpIds.push(opRow.id);
            }
          }
        }
        const checkoutBusy =
          typeof host.isCheckoutBusy === 'function' ? host.isCheckoutBusy(member.checkout_id) : false;
        const runningCommands =
          typeof host.runningCommandsForCheckout === 'function'
            ? host.runningCommandsForCheckout(member.checkout_id)
            : 0;

        if (!isDurableLive && grantId) {
          try {
            host.store.revoke(grantId, 'session_lost');
          } catch {
            /* Grant may already be revoked or absent. */
          }
        }

        // Proof 1: Local OS process termination proof (only for non-durable local nodes).
        let localProcessProof: SwarmRestartLocalProcessProof | null = null;
        if (!isDurableLive && member.node_id === 'local') {
          if (this.ports.verifyLocalStopped && sessionId) {
            localProcessProof = await this.ports.verifyLocalStopped({
              session_id: sessionId,
              member,
              runtime_directory: runtimeDirectory,
            });
          } else if (runtimeDirectory) {
            const verified = await verifyLocalRuntimeStopped({
              node_id: 'local',
              provider: member.provider,
              runtime_directory: runtimeDirectory,
              ...(member.ephemeral_dsh_home ? { dsh_home: member.ephemeral_dsh_home } : {}),
            });
            localProcessProof = {
              checked: true,
              stopped: verified.stopped,
              evidence: verified.reason,
            };
          } else {
            localProcessProof = {
              checked: false,
              stopped: false,
              evidence: 'MISSING_RUNTIME_DIRECTORY',
            };
          }
        }

        const decision = evaluateRestartMemberRecovery({
          member_name: member.name,
          node_id: member.node_id,
          is_durable_live: isDurableLive,
          session_status: sessionStatus,
          local_process_proof: localProcessProof,
          host_ops_proof: {
            unreconciled_unknown_ops_count: unreconciledOpIds.length,
            unreconciled_op_ids: unreconciledOpIds,
            checkout_busy: checkoutBusy,
            running_commands: runningCommands,
          },
        });

        const nowIso = new Date(this.nowMs()).toISOString();
        if (decision.action === 'keep_durable_reconnecting' && sessionId) {
          this.updateMemberStateAndEmit(
            swarm.id,
            member.name,
            {
              runtime_state: 'reconnecting',
            },
            projectId,
          );
          if (this.ports.checkoutLeases && member.physical_checkout_key) {
            const existingLease = this.ports.checkoutLeases.byPhysicalKey(
              member.physical_checkout_key,
            );
            if (existingLease && existingLease.owner_id === sessionId) {
              this.ports.checkoutLeases.restoreRecovered({
                physical_checkout_key: existingLease.physical_checkout_key,
                project_id: existingLease.project_id,
                checkout_id: existingLease.checkout_id,
                checkout_generation: existingLease.checkout_generation,
                owner_kind: existingLease.owner_kind,
                owner_id: existingLease.owner_id,
                lease_epoch: existingLease.lease_epoch,
              });
            }
          }
          summary.durable_reconnecting.push({
            swarm_id: swarm.id,
            member_name: member.name,
            session_id: sessionId,
          });
          this.emit('swarm.recovery.durable_reconnecting', {
            swarm_id: swarm.id,
            project_id: projectId,
            member_name: member.name,
            session_id: sessionId,
          });
        } else if (decision.action === 'auto_reconcile_stopped') {
          if (sessionId) {
            this.db
              .prepare(
                "UPDATE swarm_member_sessions SET status = 'stopped', updated_at = ? WHERE session_id = ?",
              )
              .run(nowIso, sessionId);
          }
          this.updateMemberStateAndEmit(
            swarm.id,
            member.name,
            {
              member_state: 'stopped',
              runtime_state: 'cold',
              active_session_id: null,
              active_grant_id: null,
              last_error: {
                code: decision.reason,
                message: decision.summary,
                auto_reconciled: true,
              },
            },
            projectId,
          );
          if (this.ports.checkoutLeases && member.physical_checkout_key && sessionId) {
            this.ports.checkoutLeases.completeRelease(member.physical_checkout_key, sessionId, {
              grant_revoked: true,
              host_quiescent: true,
              worker_stopped_or_reconciled: true,
            });
            this.ports.scheduler?.wake();
          }
          summary.auto_reconciled.push({
            swarm_id: swarm.id,
            member_name: member.name,
            decision,
          });
          this.emit('swarm.recovery.auto_reconciled', {
            swarm_id: swarm.id,
            project_id: projectId,
            member_name: member.name,
            reason: decision.reason,
          });
        } else {
          if (sessionId) {
            this.db
              .prepare(
                "UPDATE swarm_member_sessions SET status = 'unknown', updated_at = ? WHERE session_id = ?",
              )
              .run(nowIso, sessionId);
          }
          this.updateMemberStateAndEmit(
            swarm.id,
            member.name,
            {
              member_state: 'unknown',
              runtime_state: 'cold',
              active_session_id: null,
              active_grant_id: null,
              last_error: {
                code: 'STATE_UNKNOWN',
                reason: decision.reason,
                message: decision.summary,
                unreconciled_op_ids: decision.unreconciled_op_ids,
              },
            },
            projectId,
          );
          summary.fenced_unknown.push({
            swarm_id: swarm.id,
            member_name: member.name,
            decision,
          });
          this.emit('swarm.recovery.fenced_unknown', {
            swarm_id: swarm.id,
            project_id: projectId,
            member_name: member.name,
            reason: decision.reason,
            unreconciled_op_ids: decision.unreconciled_op_ids,
          });
        }
      }
    }

    return summary;
  }

  /**
   * Batch D: Start the 0-Token deterministic Host Watchdog loop (default 15s interval).
   */
  startWatchdog(intervalMs = this.ports.watchdogIntervalMs ?? SWARM_WATCHDOG_DEFAULT_INTERVAL_MS): void {
    if (this.closed || this.watchdogTimer) return;
    const ms = Math.max(50, Math.floor(intervalMs));
    this.watchdogTimer = setInterval(() => {
      if (this.closed) return;
      void this.runWatchdogTick().catch((error) => {
        this.emit('swarm.watchdog.error', { error: publicError(error) });
      });
    }, ms);
    this.watchdogTimer.unref();
  }

  stopWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private memberProbes(swarm: SwarmRecord, members: SwarmMemberRecord[]) {
    let host: Host | null = null;
    try {
      host = this.ports.host(swarm.project_id);
    } catch {
      host = null;
    }

    return members.map((m): SwarmWatchdogMemberProbe => {
      const id = m.active_session_id;
      const live = id ? this.ports.sessions.live?.get(id) : undefined;
      const key = this.memberKey(swarm.id, m.name);
      const trackedMs = this.memberActivityMs.get(key) ?? 0;
      const updatedMs = Date.parse(m.updated_at) || 0;
      let sessionLastActivityMs = 0;
      if (m.active_session_id) {
        try {
          const row = this.db
            .prepare('SELECT last_activity_at FROM agent_sessions WHERE id = ?')
            .get(m.active_session_id) as { last_activity_at?: unknown } | undefined;
          if (typeof row?.last_activity_at === 'string') {
            sessionLastActivityMs = Date.parse(row.last_activity_at) || 0;
          }
        } catch {
          /* Table or column may be absent in minimal unit-test DBs. */
        }
      }
      const commands = m.active_grant_id ? host?.runningCommandActivity?.(m.active_grant_id) : undefined;
      const runningCommandsCount = commands?.count ?? 0;
      // A queued mention can touch the roster before the worker receives it.
      const progressMs = Math.max(trackedMs, sessionLastActivityMs, commands?.lastOutputMs ?? 0,
        live?.last_activity_at ? Date.parse(live.last_activity_at) || 0 : 0);
      const lastActivityMs = id && progressMs ? progressMs : Math.max(progressMs, updatedMs);
      let schedulerInfo: SwarmWatchdogSchedulerInfo | undefined;
      if (m.active_session_id && this.ports.scheduler) {
        const sched = this.ports.scheduler.session(m.active_session_id);
        if (sched) {
          schedulerInfo =
            sched.state === 'queued'
              ? {
                  state: 'queued',
                  reason: sched.reason,
                  constraint_source: sched.constraint_source,
                  blocked_by: sched.blocked_by,
                  queued_since_ms: Date.parse(sched.since) || lastActivityMs,
                }
              : {
                  state: 'admitted',
                  reason: sched.reason,
                };
        }
      }
      return {
        member: m,
        activity_phase: live?.activity?.phase ?? null,
        activity_source: live?.activity?.source ?? null,
        waiting_for: live?.waiting_for_approval || live?.waiting_for_input ? 'user'
          : runningCommandsCount ? 'command' : live?.active_tool ? 'tool' : null,
        local_process_alive: id ? live?.localProcessAlive?.() ??
          this.ports.sessions.conversationRuntimes?.localProcessAliveForSession?.(id) ?? null : null,
        last_activity_ms: lastActivityMs,
        running_commands_count: runningCommandsCount,
        ...(schedulerInfo ? { scheduler: schedulerInfo } : {}),
      };
    });
  }

  /**
   * Batch D: Execute one deterministic 0-Token Watchdog pass across all active Swarms.
   */
  async runWatchdogTick(nowMs = this.nowMs()): Promise<SwarmWatchdogTickResult[]> {
    if (this.closed) return [];
    this.reconcileUsageLimitWaits();
    const results: SwarmWatchdogTickResult[] = [];
    const activeSwarms = this.store.listSwarms().filter((s) => s.status === 'active');

    for (const swarm of activeSwarms) {
      const members = this.store.listMembers(swarm.id);
      const watchdogState = this.store.getWatchdogState(swarm.id);
      const latestBoard = this.store.readBoardMessages(swarm.id, { limit: 1 }).messages.at(-1);
      const lastBoardActivityMs = latestBoard ? Date.parse(latestBoard.created_at) || null : null;

      const probes = this.memberProbes(swarm, members);

      const tickResult = evaluateSwarmWatchdogTick({
        swarm,
        members: probes,
        watchdog_state: watchdogState,
        last_board_activity_ms: lastBoardActivityMs,
        now_ms: nowMs,
        thresholds: this.ports.watchdogThresholds,
      });

      if (tickResult.next_watchdog_state !== null) {
        this.store.upsertWatchdogState(swarm.id, tickResult.next_watchdog_state);
      }

      for (const action of tickResult.actions) {
        const fpKey = action.fingerprint.replace(/^sha256:/, '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
        if (action.kind === 'nudge_quiescent_stall') {
          // Deliver quiescent stall nudge silently via in-memory wake injection — NEVER post as a user directive!
          this.pendingWatchdogNudge.set(this.memberKey(swarm.id, action.target_member), action.body);
          const postNudgeFp = computeSwarmStallFingerprint(
            this.store.getSwarm(swarm.id),
            this.store.listMembers(swarm.id),
          );
          this.store.upsertWatchdogState(swarm.id, {
            last_stall_fingerprint: postNudgeFp,
            last_nudge_at: new Date(nowMs).toISOString(),
            unresolved_stall: false,
          });
          this.scheduleWake(swarm.id, action.target_member, null, 0);
          this.emit('swarm.watchdog.nudge', {
            swarm_id: swarm.id,
            project_id: swarm.project_id,
            target_member: action.target_member,
            fingerprint: action.fingerprint,
            idle_ms: action.idle_ms,
          });
        } else if (action.kind === 'mark_stall_unresolved') {
          this.store.setSwarmAttention(swarm.id, action.attention_reason);
          if (
            this.postWatchdogNoticeOnce(swarm.id, {
              idempotency_key: `watchdog_unresolved_${fpKey}`,
              body: action.body,
              mentions: [],
            })
          ) {
            this.emit('swarm.watchdog.stall_unresolved', {
              swarm_id: swarm.id,
              project_id: swarm.project_id,
              attention_reason: action.attention_reason,
              fingerprint: action.fingerprint,
              idle_ms: action.idle_ms,
            });
          }
        } else if (action.kind === 'report_silent_hang') {
          if (
            this.postWatchdogNoticeOnce(swarm.id, {
              idempotency_key: `watchdog_hang_${fpKey}`,
              body: action.body,
              mentions: [action.target_member],
            })
          ) {
            this.scheduleWake(swarm.id, action.target_member, null, 0);
            this.emit('swarm.watchdog.silent_hang', {
              swarm_id: swarm.id,
              project_id: swarm.project_id,
              member_name: action.member_name,
              severity: action.severity,
              silent_ms: action.silent_ms,
            });
          }
        } else if (action.kind === 'report_queue_starvation') {
          if (
            this.postWatchdogNoticeOnce(swarm.id, {
              idempotency_key: `watchdog_queue_${fpKey}`,
              body: action.body,
              mentions: [action.target_member],
            })
          ) {
            this.scheduleWake(swarm.id, action.target_member, null, 0);
            this.emit('swarm.watchdog.queue_starvation', {
              swarm_id: swarm.id,
              project_id: swarm.project_id,
              member_name: action.member_name,
              constraint_source: action.constraint_source,
              queued_ms: action.queued_ms,
            });
          }
        }
      }

      results.push(tickResult);
    }

    return results;
  }

  /**
   * A failed worker neither posts nor continues, and the watchdog leaves it to the owner,
   * so without this its manager keeps waiting for a result that never comes. One notice per
   * assignment: owner retries of the same assignment stay quiet, a new assignment reports again.
   */
  private reportWorkerFailure(
    swarmId: string,
    memberName: string,
    hadToolActivity: boolean,
  ): void {
    if (this.closed) return;
    try {
      const swarm = this.store.getSwarm(swarmId);
      const member = this.store.getMember(swarmId, memberName);
      const waiting = swarmMemberResumeAtMs(member) !== null;
      if (member.role !== 'worker' || (member.member_state !== 'failed' && !waiting)) return;
      if (
        swarm.status === 'completed' ||
        swarm.status === 'cancelled' ||
        swarm.status === 'shutdown'
      ) {
        return;
      }
      const members = this.store.listMembers(swarmId);
      const manager = [member.spawned_by, SWARM_COORDINATOR_NAME].find((name) =>
        members.some(
          (m) =>
            m.name === name &&
            m.name !== memberName &&
            !['killed', 'killing', 'unknown', 'failed'].includes(m.member_state),
        ),
      );
      let agentLabel = member.agent_profile_id;
      try {
        agentLabel = this.ports.profiles.get(member.agent_profile_id).name || agentLabel;
      } catch {
        /* The profile may have been removed; its id still identifies the Agent. */
      }
      const fingerprint = hash(
        canonical({
          member_id: member.member_id,
          assignment_seq: member.pending_wake_seq,
          code: member.last_error?.code ?? null,
        }),
      ).slice(7, 39);
      const idempotencyKey = `worker_${waiting ? 'waiting' : 'failed'}_${fingerprint}`;
      if (this.failureNoticePosted(swarmId, idempotencyKey)) return;
      const routed = this.router.routePost(
        swarmId,
        null,
        {
          idempotency_key: idempotencyKey,
          kind: 'system_fallback',
          priority: 'normal',
          body: buildWorkerFailureNotice({
            member_name: memberName,
            agent_label: agentLabel,
            error: member.last_error,
            had_tool_activity: hadToolActivity,
          }),
          mentions: manager ? [manager] : [],
          artifact_ids: [],
          evidence_op_ids: [],
        },
        { is_user_origin: false },
      );
      this.emit('swarm.board.posted', {
        swarm_id: swarmId,
        project_id: swarm.project_id,
        seq: routed.message.seq,
        sender: null,
        kind: 'system_fallback',
        priority: 'normal',
        epoch: routed.message.epoch,
      });
      for (const receipt of routed.receipts) {
        if (receipt.status === 'deferred_working') {
          this.deferredUncountedWakes.add(this.memberKey(swarmId, receipt.target_name));
        }
      }
      for (const planned of routed.wakes) {
        this.scheduleWake(swarmId, planned.member_name, memberName, 0);
      }
    } catch (error) {
      // The failure itself is already persisted on the member; a lost notice must not hide it.
      this.emit('swarm.worker_failure_notice.error', {
        swarm_id: swarmId,
        member_name: memberName,
        error: publicError(error),
      });
    }
  }

  private failureNoticePosted(swarmId: string, idempotencyKey: string): boolean {
    return Boolean(
      this.db
        .prepare(
          'SELECT 1 FROM swarm_board_messages WHERE swarm_id = ? AND sender_name IS NULL AND idempotency_key = ?',
        )
        .get(swarmId, idempotencyKey),
    );
  }

  private postWatchdogNoticeOnce(
    swarmId: string,
    input: { idempotency_key: string; body: string; mentions: string[] },
  ): boolean {
    try {
      this.router.routePost(
        swarmId,
        null,
        {
          idempotency_key: input.idempotency_key,
          kind: 'system_notice',
          priority: 'normal',
          body: input.body,
          mentions: input.mentions,
          artifact_ids: [],
          evidence_op_ids: [],
        },
        { is_user_origin: false },
      );
      return true;
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        (error as { code?: unknown }).code === 'IDEMPOTENCY_CONFLICT'
      ) {
        // Same watchdog anomaly fingerprint was already posted earlier with an older elapsed-time body.
        return false;
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopWatchdog();
    for (const timer of this.wakeTimers.values()) clearTimeout(timer);
    this.wakeTimers.clear();
    this.wakeOrigin.clear();
    this.authorizedForks.clear();
    this.pendingTransfer.clear();
    this.memberActivityMs.clear();
    this.activeSessionToMember.clear();
    this.pendingMainTurns.clear();
    this.pendingMainTurnAttachments.clear();
    this.pendingMainTurnSlots.clear();
    this.pendingMainTurnTitleHint.clear();
    this.pendingMainTurnSessionId.clear();
    this.hostParentSessionBySwarm.clear();
    this.pendingWatchdogNudge.clear();
    this.mainAttachedSessions.clear();
    this.shuttingDownSwarms.clear();
    this.deferredUncountedWakes.clear();
    this.resumedSessions.clear();
    this.coldFallbackAttempted.clear();
    this.targetedRetryAllowed.clear();
    this.usageLimitHits.clear();
    this.busyRetryCount.clear();
    this.quotaTracker.clear();
  }
}
