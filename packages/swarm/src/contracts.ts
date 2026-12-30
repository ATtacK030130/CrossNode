import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';
import {
  SWARM_LIMIT_MAX_BODY_CHARS,
  SWARM_LIMIT_MAX_BRIEF_CHARS,
  SWARM_LIMIT_MAX_DECISIONS,
  SWARM_LIMIT_MAX_DECISION_CHARS,
  SWARM_LIMIT_MAX_SPAWN_BATCH,
  SWARM_LIMIT_MAX_SUMMARY_CHARS,
  SWARM_LIMIT_MAX_TASK_CHARS,
  SWARM_LIMIT_MAX_WORKSTREAMS,
  swarmExternalReadDirSchema,
  swarmPublicWebOriginSchema,
  swarmTaskReadGrantSchema,
} from '../../contracts/src/swarm-tools.ts';
import type { SwarmTaskReadGrant } from '../../contracts/src/swarm-tools.ts';

export {
  SWARM_LIMIT_MAX_BODY_CHARS,
  SWARM_LIMIT_MAX_BRIEF_CHARS,
  SWARM_LIMIT_MAX_DECISIONS,
  SWARM_LIMIT_MAX_DECISION_CHARS,
  SWARM_LIMIT_MAX_SPAWN_BATCH,
  SWARM_LIMIT_MAX_SUMMARY_CHARS,
  SWARM_LIMIT_MAX_TASK_CHARS,
  SWARM_LIMIT_MAX_WORKSTREAMS,
  swarmExternalReadDirSchema,
  swarmPublicWebOriginSchema,
  swarmTaskReadGrantSchema,
};
export type { SwarmTaskReadGrant };

export const SWARM_COORDINATOR_NAME = 'coordinator' as const;
export const SWARM_MAX_BODY_CHARS = SWARM_LIMIT_MAX_BODY_CHARS;
export const SWARM_DELTA_MAX_CHARS = 16_000;
export const SWARM_DELTA_MAX_POSTS = 20;
export const SWARM_DELTA_KEEP_RECENT_POSTS = 5;
export const SWARM_SOFT_ROSTER_WORKER_LIMIT = 16;
export const SWARM_DEFAULT_PAIR_HARD_CAP = 28;
export const SWARM_TEXT_ONLY_SOFT_WARN_HOP = 7;
export const SWARM_TEXT_ONLY_HARD_PAUSE_HOP = 9;
export const SWARM_OSCILLATION_WINDOW_K = 4;
export const SWARM_FAIL_CMD_STREAK_LIMIT = 4;
export const SWARM_RATE_LIMIT_WINDOW_MS = 60_000;
export const SWARM_RATE_LIMIT_MAX_WAKES = 12;
export const SWARM_PEER_WAKE_DEBOUNCE_MS = 350;

export const swarmStatusSchema = z.enum([
  'active',
  'paused',
  'needs_attention',
  'completed',
  'cancelled',
  'shutdown',
]);
export type SwarmStatus = z.infer<typeof swarmStatusSchema>;

export const swarmPermissionSchema = z.enum(['read_only', 'workspace_full']);
export type SwarmPermission = z.infer<typeof swarmPermissionSchema>;

export const SWARM_PERMISSION_RANK: Readonly<Record<SwarmPermission, number>> = Object.freeze({
  read_only: 0,
  workspace_full: 1,
});

export function swarmPermissionRank(permission: SwarmPermission): number {
  return SWARM_PERMISSION_RANK[permission];
}

export const swarmWorkspaceModeSchema = z.enum(['inherit', 'worktree', 'target_checkout']);
export type SwarmWorkspaceMode = z.infer<typeof swarmWorkspaceModeSchema>;

export const swarmProviderSchema = z.enum(['claude', 'codex', 'antigravity', 'dsh', 'minimax', 'zcode', 'grok', 'pi']);
export type SwarmProvider = z.infer<typeof swarmProviderSchema>;

export const swarmMemberRoleSchema = z.enum(['coordinator', 'worker']);
export type SwarmMemberRole = z.infer<typeof swarmMemberRoleSchema>;

export const swarmMemberDepthSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type SwarmMemberDepth = z.infer<typeof swarmMemberDepthSchema>;

export const swarmMemberOriginSchema = z.enum([
  'host_conversation',
  'user_specified',
  'autonomous_spawn',
]);
export type SwarmMemberOrigin = z.infer<typeof swarmMemberOriginSchema>;

export const swarmMemberStateSchema = z.enum([
  'spawning',
  'queued',
  'working',
  'waiting',
  'waiting_for_user',
  'stopped',
  'failed',
  'unknown',
  'killing',
  'killed',
]);
export type SwarmMemberState = z.infer<typeof swarmMemberStateSchema>;

export const swarmRuntimeStateSchema = z.enum(['warm', 'cold', 'active', 'reconnecting']);
export type SwarmRuntimeState = z.infer<typeof swarmRuntimeStateSchema>;

export const swarmBoardKindSchema = z.enum([
  'brief',
  'directive',
  'handoff',
  'question',
  'blocker',
  'review_request',
  'result',
  'ack',
  'status_update',
  'system_notice',
  'system_fallback',
  'circuit_breaker',
  'member_event',
]);
export type SwarmBoardKind = z.infer<typeof swarmBoardKindSchema>;

export const SWARM_NON_WAKING_KINDS: ReadonlySet<SwarmBoardKind> = new Set<SwarmBoardKind>([
  'ack',
  'status_update',
]);

export const swarmMessagePrioritySchema = z.enum(['normal', 'urgent']);
export type SwarmMessagePriority = z.infer<typeof swarmMessagePrioritySchema>;

export const swarmWorktreeActionSchema = z.enum([
  'require_landed',
  'keep_branch',
  'force_discard',
]);
export type SwarmWorktreeAction = z.infer<typeof swarmWorktreeActionSchema>;

export const swarmContextModeSchema = z.enum(['fresh', 'fork']);
export type SwarmContextMode = z.infer<typeof swarmContextModeSchema>;

export const swarmBaseModeSchema = z.enum(['head', 'snapshot_patch']);
export type SwarmBaseMode = z.infer<typeof swarmBaseModeSchema>;

export const swarmLandingStatusSchema = z.enum([
  'planning',
  'staging',
  'conflict',
  'verifying',
  'landed',
  'held_for_user',
  'failed',
  'aborted',
]);
export type SwarmLandingStatus = z.infer<typeof swarmLandingStatusSchema>;

export const swarmDeliveryStatusSchema = z.enum([
  'queued',
  'deferred_working',
  'skipped_unknown_fenced',
  'skipped_killed',
  'skipped_non_waking',
  'skipped_circuit_breaker',
  'skipped_budget_exhausted',
  'skipped_rate_limited',
  'skipped_not_found',
  'skipped_self',
]);
export type SwarmDeliveryStatus = z.infer<typeof swarmDeliveryStatusSchema>;

export const swarmMemberNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Member name must match ^[a-z0-9][a-z0-9_-]{0,63}$.')
  .refine((value) => value !== 'all', 'Member name "all" is reserved.');
export type SwarmMemberName = z.infer<typeof swarmMemberNameSchema>;

export const swarmMentionTargetSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Mention target must match ^[a-z0-9][a-z0-9_-]{0,63}$.');
export type SwarmMentionTarget = z.infer<typeof swarmMentionTargetSchema>;

export const swarmWorkstreamStatusSchema = z.enum([
  'pending',
  'in_progress',
  'review',
  'verified',
  'landed',
  'blocked',
  'failed',
  'cancelled',
]);
export type SwarmWorkstreamStatus = z.infer<typeof swarmWorkstreamStatusSchema>;

export const swarmWorkstreamSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(200),
    owner: swarmMemberNameSchema.nullable().optional(),
    status: swarmWorkstreamStatusSchema.default('pending'),
    checkout_id: id.nullable().optional(),
    verified_tree_oid: z.string().trim().min(1).max(128).nullable().optional(),
    summary: z.string().trim().max(SWARM_LIMIT_MAX_SUMMARY_CHARS).optional(),
  })
  .strict();
export type SwarmWorkstream = z.infer<typeof swarmWorkstreamSchema>;

export const swarmOverviewSchema = z
  .object({
    goal: z.string().trim().max(4000).default(''),
    workstreams: z.array(swarmWorkstreamSchema).max(SWARM_LIMIT_MAX_WORKSTREAMS).default([]),
    decisions: z
      .array(z.string().trim().min(1).max(SWARM_LIMIT_MAX_DECISION_CHARS))
      .max(SWARM_LIMIT_MAX_DECISIONS)
      .default([]),
  })
  .strict();
export type SwarmOverview = z.infer<typeof swarmOverviewSchema>;

const swarmModelProviderSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);

export const authorizedSlotInputSchema = z
  .object({
    slot_id: id.optional(),
    agent_profile_id: id,
    provider: swarmProviderSchema,
    node_id: id,
    model: z.string().trim().min(1).max(200).nullable().optional(),
    model_provider: swarmModelProviderSchema.nullable().optional(),
    reasoning_effort: z.string().trim().min(1).max(64).nullable().optional(),
    // Legacy input; a positive value authorizes the slot without limiting spawns.
    max_instances: z.number().int().min(1).default(1),
    display_label: z.string().trim().min(1).max(200),
  })
  .strict();
export type AuthorizedSlotInput = z.input<typeof authorizedSlotInputSchema>;
export type ParsedAuthorizedSlotInput = z.infer<typeof authorizedSlotInputSchema>;

export const swarmAttestedOperationSchema = z
  .object({
    op_id: id,
    tool: z.string().trim().min(1).max(100),
    status: z.string().trim().min(1).max(64),
    exit_code: z.number().int().nullable().optional(),
    timed_out: z.boolean().optional(),
    cancelled: z.boolean().optional(),
    reconciled: z.boolean().optional(),
  })
  .strict();
export type SwarmAttestedOperation = z.infer<typeof swarmAttestedOperationSchema>;

export const swarmAttestedEvidenceSchema = z
  .object({
    checkout_id: id.nullable().optional(),
    head_oid: z.string().trim().min(1).max(128).nullable().optional(),
    tree_oid: z.string().trim().min(1).max(128).nullable().optional(),
    changed_paths: z.array(z.string().min(1).max(4096)).max(500).default([]),
    operations: z.array(swarmAttestedOperationSchema).max(100).default([]),
    stale_against_current_tree: z.boolean().default(false),
    captured_at: z.string().optional(),
  })
  .strict();
export type SwarmAttestedEvidence = z.infer<typeof swarmAttestedEvidenceSchema>;

export const swarmDeliveryReceiptSchema = z
  .object({
    target_name: z.string().min(1).max(64),
    status: swarmDeliveryStatusSchema,
    reason: z.string().max(500).optional(),
    wake_seq: z.number().int().positive().optional(),
  })
  .strict();
export type SwarmDeliveryReceipt = z.infer<typeof swarmDeliveryReceiptSchema>;

export const swarmCoordinatorBootstrapSchema = z
  .object({
    member_id: id.optional(),
    agent_profile_id: id,
    provider: swarmProviderSchema,
    node_id: id,
    model: z.string().trim().min(1).max(200).nullable().optional(),
    model_provider: swarmModelProviderSchema.nullable().optional(),
    reasoning_effort: z.string().trim().min(1).max(64).nullable().optional(),
    checkout_id: id,
    physical_checkout_key: z.string().trim().min(1).max(512).nullable().optional(),
    ephemeral_dsh_home: z.string().trim().min(1).max(1024).nullable().optional(),
    native_session_id: z.string().trim().min(1).max(256).nullable().optional(),
  })
  .strict();
export type SwarmCoordinatorBootstrap = z.input<typeof swarmCoordinatorBootstrapSchema>;

export const swarmAttachmentRefSchema = z.object({ artifact_id: id }).strict();
export const swarmAttachmentsSchema = z
  .array(swarmAttachmentRefSchema)
  .max(1500)
  .refine((items) => new Set(items.map((item) => item.artifact_id)).size === items.length, {
    message: 'An attachment can only be included once per message.',
  })
  .default([]);
export type SwarmAttachmentRef = z.infer<typeof swarmAttachmentRefSchema>;

export const swarmCreateInputSchema = z
  .object({
    swarm_id: id.optional(),
    project_id: id,
    host_conversation_id: id,
    title: z.string().trim().min(1).max(200).nullable().optional(),
    goal: z.string().trim().min(1).max(4000).nullable().optional(),
    initial_prompt: z.string().trim().max(SWARM_MAX_BODY_CHARS).default(''),
    attachments: swarmAttachmentsSchema,
    permission_ceiling: swarmPermissionSchema,
    write_ceiling_confirmed: z.boolean().optional(),
    base_oid: z.string().trim().min(1).max(128).nullable().optional(),
    base_mode: swarmBaseModeSchema.default('head'),
    // Legacy input; Swarm no longer caps concurrent active workers.
    max_active_workers: z.number().int().min(1).max(32).nullable().optional(),
    coordinator: swarmCoordinatorBootstrapSchema,
    authorized_slots: z.array(authorizedSlotInputSchema).max(16).default([]),
    idempotency_key: id.optional(),
  })
  .strict()
  .refine((value) => value.initial_prompt.length > 0 || value.attachments.length > 0, {
    message: 'Provide an initial prompt or attach at least one file.',
    path: ['initial_prompt'],
  });
export type SwarmCreateInput = z.input<typeof swarmCreateInputSchema>;

export const swarmSpawnInputSchema = z
  .object({
    idempotency_key: id,
    name: swarmMemberNameSchema,
    brief: z.string().trim().min(1).max(SWARM_LIMIT_MAX_BRIEF_CHARS),
    permission: swarmPermissionSchema,
    allow_external_read: z.boolean().optional(),
    external_read_dirs: z.array(swarmExternalReadDirSchema).max(16).optional(),
    public_web_read: z.boolean().optional(),
    public_web_origins: z.array(swarmPublicWebOriginSchema).max(16).optional(),
    task_workstream_id: id.optional(),
    workspace: swarmWorkspaceModeSchema.default('inherit'),
    target_checkout_id: id.optional(),
    authorized_slot_id: id.optional(),
    model: z.string().trim().min(1).max(200).nullable().optional(),
    reasoning_effort: z.string().trim().min(1).max(64).nullable().optional(),
    context_mode: swarmContextModeSchema.default('fresh'),
    fork_from: swarmMemberNameSchema.optional(),
    n: z.number().int().min(1).max(SWARM_LIMIT_MAX_SPAWN_BATCH).optional(),
    tasks: z
      .array(z.string().trim().min(1).max(SWARM_LIMIT_MAX_TASK_CHARS))
      .min(1)
      .max(SWARM_LIMIT_MAX_SPAWN_BATCH)
      .optional(),
    artifact_ids: z.array(id).max(32).default([]),
  })
  .strict();
export type SwarmSpawnInput = z.input<typeof swarmSpawnInputSchema>;

export const swarmBoardPostInputSchema = z
  .object({
    idempotency_key: id,
    kind: swarmBoardKindSchema,
    body: z.string().min(1).max(SWARM_MAX_BODY_CHARS),
    mentions: z.array(swarmMentionTargetSchema).max(32).default([]),
    priority: swarmMessagePrioritySchema.default('normal'),
    reply_to_seq: z.number().int().positive().nullable().optional(),
    artifact_ids: z.array(id).max(1500).default([]),
    evidence_op_ids: z.array(id).max(64).default([]),
    attested_evidence: swarmAttestedEvidenceSchema.nullable().optional(),
    interrupt_if_unsteerable: z.boolean().optional(),
  })
  .strict();
export type SwarmBoardPostInput = z.input<typeof swarmBoardPostInputSchema>;

export const swarmBoardReadQuerySchema = z
  .object({
    from_seq: z.number().int().min(1).optional(),
    after_seq: z.number().int().min(0).optional(),
    to_seq: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(200).default(50),
    sender: swarmMemberNameSchema.optional(),
    mentions_me: z.boolean().optional(),
    viewer_name: swarmMemberNameSchema.optional(),
  })
  .strict();
export type SwarmBoardReadQuery = z.input<typeof swarmBoardReadQuerySchema>;

export const swarmOverviewUpdateSchema = z
  .object({
    idempotency_key: id,
    title: z.string().trim().min(1).max(200).nullable().optional(),
    goal: z.string().trim().max(4000).optional(),
    workstreams: z.array(swarmWorkstreamSchema).max(SWARM_LIMIT_MAX_WORKSTREAMS).optional(),
    decisions: z
      .array(z.string().trim().min(1).max(SWARM_LIMIT_MAX_DECISION_CHARS))
      .max(SWARM_LIMIT_MAX_DECISIONS)
      .optional(),
  })
  .strict();
export type SwarmOverviewUpdateInput = z.input<typeof swarmOverviewUpdateSchema>;

export const swarmKillInputSchema = z
  .object({
    idempotency_key: id,
    worktree_action: swarmWorktreeActionSchema.default('require_landed'),
    has_unlanded_changes: z.boolean().default(false),
  })
  .strict();
export type SwarmKillInput = z.input<typeof swarmKillInputSchema>;

export const swarmPendingModelSwitchSchema = z
  .object({
    model: z.string().trim().min(1).max(200).nullable(),
    model_provider: swarmModelProviderSchema.nullable().optional(),
    reasoning_effort: z.string().trim().min(1).max(64).nullable(),
    reason: z.string().trim().min(1).max(2000),
    requested_by: z.string().trim().min(1).max(64).nullable(),
    requested_at: z.string().trim().min(1).max(64),
  })
  .strict();
export type SwarmPendingModelSwitch = z.infer<typeof swarmPendingModelSwitchSchema>;

export const swarmMemberStatePatchSchema = z
  .object({
    member_state: swarmMemberStateSchema.optional(),
    runtime_state: swarmRuntimeStateSchema.optional(),
    model: z.string().trim().min(1).max(200).nullable().optional(),
    model_provider: swarmModelProviderSchema.nullable().optional(),
    reasoning_effort: z.string().trim().min(1).max(64).nullable().optional(),
    pending_model_switch: swarmPendingModelSwitchSchema.nullable().optional(),
    task_read_grant: swarmTaskReadGrantSchema.nullable().optional(),
    checkout_id: id.optional(),
    physical_checkout_key: z.string().trim().min(1).max(512).nullable().optional(),
    ephemeral_dsh_home: z.string().trim().min(1).max(1024).nullable().optional(),
    member_epoch: z.number().int().min(1).optional(),
    native_session_id: z.string().trim().min(1).max(256).nullable().optional(),
    active_session_id: id.nullable().optional(),
    active_grant_id: id.nullable().optional(),
    delivered_seq: z.number().int().min(0).optional(),
    acked_seq: z.number().int().min(0).optional(),
    pending_wake_seq: z.number().int().min(0).optional(),
    verified_tree_oid: z.string().trim().min(1).max(128).nullable().optional(),
    last_error: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();
export type SwarmMemberStatePatch = z.input<typeof swarmMemberStatePatchSchema>;

export const swarmCreateLandingInputSchema = z
  .object({
    idempotency_key: id,
    member_names: z.array(swarmMemberNameSchema).max(64),
    request_hash: z.string().trim().min(1).max(256),
    status: swarmLandingStatusSchema.optional(),
    staging_checkout_id: id.nullable().optional(),
    staging_tree_oid: z.string().trim().min(1).max(128).nullable().optional(),
    verified_tree_oid: z.string().trim().min(1).max(128).nullable().optional(),
    conflict_files: z.array(z.string().min(1).max(1024)).max(512).nullable().optional(),
    landed_commit_oid: z.string().trim().min(1).max(128).nullable().optional(),
    error: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();

export interface SwarmCreateLandingInput {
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
}

export const swarmUpdateLandingPatchSchema = z
  .object({
    staging_checkout_id: id.nullable().optional(),
    staging_tree_oid: z.string().trim().min(1).max(128).nullable().optional(),
    verified_tree_oid: z.string().trim().min(1).max(128).nullable().optional(),
    status: swarmLandingStatusSchema.optional(),
    conflict_files: z.array(z.string().min(1).max(1024)).max(512).nullable().optional(),
    landed_commit_oid: z.string().trim().min(1).max(128).nullable().optional(),
    error: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();

export interface SwarmUpdateLandingPatch {
  staging_checkout_id?: string | null;
  staging_tree_oid?: string | null;
  verified_tree_oid?: string | null;
  status?: SwarmLandingStatus;
  conflict_files?: string[] | null;
  landed_commit_oid?: string | null;
  error?: Record<string, unknown> | null;
}

export interface SwarmRecord {
  id: string;
  project_id: string;
  host_conversation_id: string;
  title: string | null;
  goal: string | null;
  status: SwarmStatus;
  attention_reason: string | null;
  permission_ceiling: SwarmPermission;
  write_ceiling_confirmed: boolean;
  base_oid: string | null;
  base_mode: SwarmBaseMode;
  epoch: number;
  epoch_wake_count: number;
  epoch_wake_limit: number;
  overview: SwarmOverview;
  board_head_seq: number;
  created_at: string;
  updated_at: string;
}

export interface SwarmMemberRecord {
  swarm_id: string;
  name: string;
  member_id: string;
  role: SwarmMemberRole;
  depth: SwarmMemberDepth;
  spawned_by: string | null;
  origin: SwarmMemberOrigin;
  agent_profile_id: string;
  provider: SwarmProvider;
  node_id: string;
  model: string | null;
  model_provider?: string | null;
  reasoning_effort: string | null;
  pending_model_switch: SwarmPendingModelSwitch | null;
  permission: SwarmPermission;
  allow_external_read?: boolean;
  task_read_grant?: SwarmTaskReadGrant;
  workspace_mode: SwarmWorkspaceMode;
  checkout_id: string;
  physical_checkout_key: string | null;
  ephemeral_dsh_home: string | null;
  member_epoch: number;
  conversation_id: string;
  native_session_id: string | null;
  active_session_id: string | null;
  active_grant_id: string | null;
  member_state: SwarmMemberState;
  runtime_state: SwarmRuntimeState;
  delivered_seq: number;
  acked_seq: number;
  pending_wake_seq: number;
  verified_tree_oid: string | null;
  last_error: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface SwarmBoardMessage {
  swarm_id: string;
  seq: number;
  id: string;
  idempotency_key: string;
  request_hash: string;
  epoch: number;
  sender_name: string | null;
  sender_provider: SwarmProvider | null;
  sender_depth: SwarmMemberDepth | null;
  kind: SwarmBoardKind;
  priority: SwarmMessagePriority;
  mentions: string[];
  reply_to_seq: number | null;
  body: string;
  artifact_ids: string[];
  attested_evidence: SwarmAttestedEvidence | null;
  delivery_receipts: SwarmDeliveryReceipt[] | null;
  created_at: string;
}

export interface SwarmLoopEdge {
  swarm_id: string;
  epoch: number;
  pair_key: string;
  text_only_streak: number;
  total_pair_hops: number;
  paused: boolean;
  pause_reason: string | null;
  updated_at: string;
}

export interface SwarmOscillationRecord {
  swarm_id: string;
  member_name: string;
  turn_seq: number;
  tree_hash: string | null;
  fail_cmd_signature: string | null;
  had_external_evidence: boolean;
  created_at: string;
}

export interface SwarmLandingRecord {
  id: string;
  swarm_id: string;
  idempotency_key: string;
  member_names: string[];
  staging_checkout_id: string | null;
  staging_tree_oid: string | null;
  verified_tree_oid: string | null;
  status: SwarmLandingStatus;
  conflict_files: string[] | null;
  landed_commit_oid: string | null;
  error: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface SwarmWatchdogState {
  swarm_id: string;
  last_stall_fingerprint: string | null;
  last_nudge_at: string | null;
  unresolved_stall: boolean;
}

export interface SwarmAuthorizedSlotRecord {
  slot_id: string;
  swarm_id: string;
  epoch: number;
  agent_profile_id: string;
  provider: SwarmProvider;
  node_id: string;
  model: string | null;
  model_provider?: string | null;
  reasoning_effort: string | null;
  /** Legacy field: positive means authorized; zero means retired. Not a quota. */
  max_instances: number;
  /** Total workers spawned from this slot, for audit only. */
  spawned_count: number;
  display_label: string;
  created_at: string;
}

export interface SwarmBudgetSummary {
  epoch: number;
  wake_count: number;
  wake_limit: number;
  remaining: number;
  utilization_ratio: number;
  warning_80pct: boolean;
  exhausted: boolean;
}

export type SwarmHostPermissionMode = 'read_only' | 'ask' | 'auto' | 'full_access';

/** Extracts the effective host conversation permission mode from an authorization object. */
export function resolveSwarmHostPermissionMode(
  authorization?: { permission_mode?: string; modes?: string[] } | null,
): SwarmHostPermissionMode | null {
  if (
    authorization?.permission_mode === 'read_only' ||
    authorization?.permission_mode === 'ask' ||
    authorization?.permission_mode === 'auto' ||
    authorization?.permission_mode === 'full_access'
  ) {
    return authorization.permission_mode;
  }
  if (Array.isArray(authorization?.modes) && authorization.modes.length > 0) {
    return authorization.modes.every((mode) => mode === 'read') ? 'read_only' : 'ask';
  }
  return null;
}

/**
 * Single source of truth for whether a Swarm member must be workspace-jailed.
 * A write worker (`workspace_full`) follows the host conversation's permission mode when the host
 * is writable (`ask`, `auto`, or `full_access`), keeping external-write protection via Host grant
 * rules and native-tool lockdown on non-`full_access` modes.
 * Fail-closed: `read_only` workers and unknown/omitted or `read_only` host modes stay jailed.
 */
export function isSwarmWorkerWorkspaceJailed(
  member: Pick<SwarmMemberRecord, 'role' | 'permission'>,
  hostPermissionMode?: SwarmHostPermissionMode | null,
): boolean {
  if (member.role !== 'worker') return false;
  if (member.permission !== 'workspace_full') return true;
  return (
    hostPermissionMode !== 'full_access' &&
    hostPermissionMode !== 'auto' &&
    hostPermissionMode !== 'ask'
  );
}

export interface SwarmMemberAccessScope {
  /** Effective Crossnode filesystem boundary: jailed or project-only members stay in project scope. */
  filesystem_scope: 'project' | 'execution_node';
  write_access: boolean;
  command_execution: boolean;
  external_dirs: 'denied' | 'read_only' | 'scoped_read_only' | 'host_policy';
  task_browser: 'unavailable' | 'public_read_only' | 'host_policy';
  task_browser_reason: 'swarm_worker_isolated' | 'read_only' | 'task_public_read_only' | null;
  /** Populated only when a task-scoped directory allowlist is active on this member. */
  external_read_dirs?: string[];
  /** Populated only when a task-scoped public web origin allowlist is active on this member. */
  public_web_origins?: string[];
  /** Optional workstream binding for an active task-scoped read-only grant. */
  task_grant_workstream_id?: string | null;
}

export function normalizeSwarmTaskReadGrant(
  input?: {
    external_read_dirs?: string[];
    public_web_read?: boolean;
    public_web_origins?: string[];
    workstream_id?: string | null;
    granted_at_seq?: number;
  } | null,
): SwarmTaskReadGrant | null {
  if (!input) return null;
  const dirs = [...new Set((input.external_read_dirs ?? []).map((d) => d.trim()).filter(Boolean))];
  const origins = [...new Set((input.public_web_origins ?? []).map((o) => o.trim()).filter(Boolean))];
  const webRead = input.public_web_read === true || origins.length > 0;
  if (dirs.length === 0 && !webRead) return null;
  return {
    ...(dirs.length > 0 ? { external_read_dirs: dirs } : {}),
    ...(webRead ? { public_web_read: true } : {}),
    ...(origins.length > 0 ? { public_web_origins: origins } : {}),
    ...(input.workstream_id !== undefined ? { workstream_id: input.workstream_id } : {}),
    ...(input.granted_at_seq !== undefined ? { granted_at_seq: input.granted_at_seq } : {}),
  };
}

/** Single-source capability summary derived from Swarm role/permission and host permission mode. */
export function deriveSwarmMemberAccessScope(
  member: Pick<SwarmMemberRecord, 'role' | 'permission' | 'allow_external_read' | 'task_read_grant'>,
  options?: { hostPermissionMode?: SwarmHostPermissionMode | null; hostWebEnabled?: boolean },
): SwarmMemberAccessScope {
  const isWorker = member.role === 'worker';
  const hostMode = options?.hostPermissionMode ?? null;
  const canWrite = member.permission === 'workspace_full' && hostMode !== 'read_only';
  const hostAllowsExternalRead =
    hostMode === 'full_access' || hostMode === 'auto' || hostMode === 'ask';
  if (!isWorker) {
    return {
      filesystem_scope: canWrite ? 'execution_node' : 'project',
      write_access: canWrite,
      command_execution: canWrite,
      external_dirs: canWrite ? 'host_policy' : 'denied',
      task_browser: 'host_policy',
      task_browser_reason: canWrite ? null : 'read_only',
    };
  }
  const workerJailed = isSwarmWorkerWorkspaceJailed(
    { role: member.role, permission: canWrite ? 'workspace_full' : 'read_only' },
    hostMode,
  );
  const externalReadOnly = !canWrite && Boolean(member.allow_external_read) && hostAllowsExternalRead;
  const taskGrant = normalizeSwarmTaskReadGrant(member.task_read_grant);
  const taskScopedDirs =
    hostAllowsExternalRead && taskGrant?.external_read_dirs?.length
      ? taskGrant.external_read_dirs
      : undefined;
  const taskPublicWeb =
    options?.hostWebEnabled !== false && Boolean(taskGrant?.public_web_read);
  const taskBrowserFields: Pick<SwarmMemberAccessScope, 'task_browser' | 'task_browser_reason'> &
    Partial<Pick<SwarmMemberAccessScope, 'public_web_origins'>> = taskPublicWeb
    ? {
        task_browser: 'public_read_only',
        task_browser_reason: 'task_public_read_only',
        ...(taskGrant?.public_web_origins?.length
          ? { public_web_origins: [...taskGrant.public_web_origins] }
          : {}),
      }
    : {
        task_browser: 'unavailable',
        task_browser_reason: 'swarm_worker_isolated',
      };
  const workstreamField =
    (taskScopedDirs || taskPublicWeb) && taskGrant?.workstream_id !== undefined
      ? { task_grant_workstream_id: taskGrant.workstream_id ?? null }
      : {};
  if (canWrite && !workerJailed) {
    return {
      filesystem_scope: 'execution_node',
      write_access: true,
      command_execution: true,
      external_dirs: hostMode === 'full_access' ? 'host_policy' : 'read_only',
      ...taskBrowserFields,
      ...workstreamField,
    };
  }
  if (externalReadOnly) {
    return {
      filesystem_scope: 'execution_node',
      write_access: false,
      command_execution: false,
      external_dirs: 'read_only',
      ...taskBrowserFields,
      ...workstreamField,
    };
  }
  if (taskScopedDirs) {
    return {
      filesystem_scope: 'project',
      write_access: canWrite,
      command_execution: canWrite,
      external_dirs: 'scoped_read_only',
      external_read_dirs: [...taskScopedDirs],
      ...taskBrowserFields,
      ...workstreamField,
    };
  }
  return {
    filesystem_scope: 'project',
    write_access: canWrite,
    command_execution: canWrite,
    external_dirs: 'denied',
    ...taskBrowserFields,
    ...workstreamField,
  };
}

export interface SwarmMemberActivitySummary {
  brief_excerpt: string | null;
  active_workstream_id: string | null;
  active_workstream_title: string | null;
  last_activity_at: string;
  access_scope: SwarmMemberAccessScope;
}

export interface SwarmSnapshot {
  swarm: SwarmRecord;
  members: SwarmMemberRecord[];
  member_summaries: Record<string, SwarmMemberActivitySummary>;
  authorized_slots: SwarmAuthorizedSlotRecord[];
  active_loop_edges: SwarmLoopEdge[];
  recent_messages: SwarmBoardMessage[];
  landings: SwarmLandingRecord[];
  watchdog: SwarmWatchdogState | null;
  budget: SwarmBudgetSummary;
}

export const swarmOwnerProcedures = {
  'swarm.start': z
    .object({
      project_id: id,
      host_conversation_id: id,
      title: z.string().trim().min(1).max(200).optional(),
      goal: z.string().trim().min(1).max(4000).optional(),
      prompt: z.string().trim().max(SWARM_MAX_BODY_CHARS).default(''),
      attachments: swarmAttachmentsSchema,
      permission_ceiling: swarmPermissionSchema,
      write_ceiling_confirmed: z.boolean().optional(),
      base_mode: swarmBaseModeSchema.default('head'),
      // Legacy input; Swarm no longer caps concurrent active workers.
      max_active_workers: z.number().int().min(1).max(32).nullable().optional(),
      authorized_slots: z.array(authorizedSlotInputSchema).max(16).default([]),
      idempotency_key: id.optional(),
    })
    .strict()
    .refine((value) => value.prompt.length > 0 || value.attachments.length > 0, {
      message: 'Write a prompt or attach at least one file.',
      path: ['prompt'],
    }),
  'swarm.send': z
    .object({
      swarm_id: id,
      text: z.string().trim().max(SWARM_MAX_BODY_CHARS).default(''),
      attachments: swarmAttachmentsSchema,
      priority: swarmMessagePrioritySchema.default('normal'),
      interrupt_if_unsteerable: z.boolean().default(false),
      authorized_slots: z.array(authorizedSlotInputSchema).max(16).default([]),
      from_main_chat: z.boolean().optional(),
      await_dispatch: z.boolean().optional(),
      idempotency_key: id,
    })
    .strict()
    .refine((value) => value.text.length > 0 || value.attachments.length > 0, {
      message: 'Write a message or attach at least one file.',
      path: ['text'],
    }),
  'swarm.snapshot': z
    .object({
      swarm_id: id,
      recent_messages_limit: z.number().int().min(0).max(200).default(50),
    })
    .strict(),
  'swarm.list': z
    .object({
      project_id: id.optional(),
      host_conversation_id: id.optional(),
      include_closed: z.boolean().default(true),
    })
    .strict(),
  'swarm.pause': z
    .object({
      swarm_id: id,
      reason: z.string().trim().min(1).max(1000).optional(),
    })
    .strict(),
  'swarm.resume': z
    .object({
      swarm_id: id,
      open_new_epoch: z.boolean().default(false),
      extra_budget: z.number().int().min(1).max(200).optional(),
    })
    .strict(),
  'swarm.refill_budget': z
    .object({
      swarm_id: id,
      extra_wakes: z.number().int().min(1).max(200).optional(),
      open_new_epoch: z.boolean().default(true),
    })
    .strict(),
  'swarm.reconcile_unknown': z
    .object({
      swarm_id: id,
      member_name: swarmMemberNameSchema,
      resolution: z.enum(['stopped', 'failed', 'kill']),
      worktree_action: swarmWorktreeActionSchema.default('keep_branch'),
      note: z.string().trim().max(2000).optional(),
      idempotency_key: id,
    })
    .strict(),
  'swarm.landing_confirm': z
    .object({
      project_id: id,
      swarm_id: id,
      landing_id: id,
      overwrite_primary_conflicts: z.boolean().default(false),
      idempotency_key: id,
    })
    .strict(),
  'swarm.landing_abort': z
    .object({
      project_id: id,
      swarm_id: id,
      landing_id: id,
      idempotency_key: id,
    })
    .strict(),
  'swarm.shutdown': z
    .object({
      swarm_id: id,
      reason: z.string().trim().min(1).max(1000).optional(),
      worktree_actions: z.record(swarmMemberNameSchema, swarmWorktreeActionSchema).optional(),
      force: z.boolean().default(false),
      idempotency_key: id,
    })
    .strict(),
  'swarm.member_cancel': z
    .object({
      swarm_id: id,
      target_name: swarmMemberNameSchema,
      expected_session_id: id.optional(),
      reason: z.string().trim().min(1).max(2000).default('Cancelled by owner.'),
      idempotency_key: id,
    })
    .strict(),
  'swarm.member_retry': z
    .object({
      swarm_id: id,
      target_name: swarmMemberNameSchema,
      idempotency_key: id,
    })
    .strict(),
  'swarm.member_kill': z
    .object({
      swarm_id: id,
      target_name: swarmMemberNameSchema,
      worktree_action: swarmWorktreeActionSchema.default('require_landed'),
      idempotency_key: id,
    })
    .strict(),
  'swarm.member_switch_model': z
    .object({
      swarm_id: id,
      target_name: swarmMemberNameSchema,
      model: z.string().trim().min(1).max(200).optional(),
      reasoning_effort: z.string().trim().min(1).max(64).nullable().optional(),
      cancel_active_turn: z.boolean().optional(),
      reason: z.string().trim().min(1).max(2000).default('Switched by owner.'),
      idempotency_key: id,
    })
    .strict()
    .refine((value) => value.model !== undefined || value.reasoning_effort !== undefined, {
      message: 'Provide at least one of model or reasoning_effort.',
    }),
  'swarm.land_plan': z
    .object({
      swarm_id: id,
      member_names: z.array(swarmMemberNameSchema).min(1).max(32),
    })
    .strict(),
  'swarm.land_execute': z
    .object({
      swarm_id: id,
      member_names: z.array(swarmMemberNameSchema).min(1).max(32),
      stage_only: z.boolean().default(false),
      allow_stale_verification: z.boolean().default(false),
      idempotency_key: id,
    })
    .strict(),
  'swarm.board_read': z
    .object({
      swarm_id: id,
      from_seq: z.number().int().min(1).optional(),
      after_seq: z.number().int().min(0).optional(),
      to_seq: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(200).default(50),
      sender: swarmMemberNameSchema.optional(),
      mentions_me: z.boolean().optional(),
    })
    .strict(),
  'swarm.inspect_evidence': z
    .object({
      swarm_id: id,
      member_name: swarmMemberNameSchema,
      op_id: id.optional(),
      include_output: z.boolean().default(false),
      stdout_offset: z.number().int().min(0).default(0),
      stderr_offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(65536).default(16384),
    })
    .strict(),
  'swarm.member_sessions': z
    .object({
      swarm_id: id,
      member_name: swarmMemberNameSchema,
      limit: z.number().int().min(1).max(100).default(30),
    })
    .strict(),
  'swarm.member_message': z
    .object({
      swarm_id: id,
      member_name: swarmMemberNameSchema,
      text: z.string().trim().max(SWARM_MAX_BODY_CHARS).default(''),
      attachments: swarmAttachmentsSchema,
      priority: swarmMessagePrioritySchema.default('urgent'),
      interrupt_if_unsteerable: z.boolean().default(false),
      idempotency_key: id,
    })
    .strict()
    .refine((value) => value.text.length > 0 || value.attachments.length > 0, {
      message: 'Write a message or attach at least one file.',
      path: ['text'],
    }),
} as const;

export type SwarmOwnerProcedureName = keyof typeof swarmOwnerProcedures;

export const SWARM_TERMINAL_WORKSTREAM_STATUSES: ReadonlySet<SwarmWorkstreamStatus> = new Set([
  'verified',
  'landed',
  'cancelled',
]);

const SWARM_CURRENT_ROUND_ACTIVE_STATES: ReadonlySet<string> = new Set([
  'working',
  'queued',
  'spawning',
  'killing',
  'failed',
  'unknown',
]);

export interface SwarmScopeMemberLike {
  name: string;
  role: string;
  depth: number;
  spawned_by: string | null;
  member_state: string;
  checkout_id: string;
}

export interface SwarmScopeWorkstreamLike {
  owner?: string | null;
  checkout_id?: string | null;
}

/**
 * Partition Swarm members into 3 explicit views based on current Overview workstreams:
 * - `current`: coordinator, busy/attention members, all non-killed members when no workstreams
 *   are planned yet, members referenced by any current workstream, and depth-2 helpers whose
 *   parent is in `current`.
 * - `standby`: non-killed idle (`waiting`/`stopped`) prior-round workers not in `current`.
 * - `retired`: `killed` members.
 */
export function partitionSwarmMembersByScope<T extends SwarmScopeMemberLike>(
  members: readonly T[],
  workstreams: readonly SwarmScopeWorkstreamLike[],
): { current: T[]; standby: T[]; retired: T[] } {
  const retired: T[] = [];
  const live: T[] = [];
  for (const m of members) {
    if (m.member_state === 'killed') retired.push(m);
    else live.push(m);
  }
  if (workstreams.length === 0) {
    return { current: live, standby: [], retired };
  }

  const wsOwners = new Set<string>();
  const wsNonPrimaryCheckouts = new Set<string>();
  for (const ws of workstreams) {
    if (ws.owner) wsOwners.add(ws.owner);
    if (ws.checkout_id && ws.checkout_id !== 'primary') {
      wsNonPrimaryCheckouts.add(ws.checkout_id);
    }
  }

  const currentNames = new Set<string>();
  for (const m of live) {
    if (
      m.role === 'coordinator' ||
      m.depth === 0 ||
      SWARM_CURRENT_ROUND_ACTIVE_STATES.has(m.member_state) ||
      wsOwners.has(m.name) ||
      (m.checkout_id !== 'primary' && wsNonPrimaryCheckouts.has(m.checkout_id))
    ) {
      currentNames.add(m.name);
    }
  }
  for (const m of live) {
    if (m.depth === 2 && m.spawned_by && currentNames.has(m.spawned_by)) {
      currentNames.add(m.name);
    }
  }

  const current: T[] = [];
  const standby: T[] = [];
  for (const m of live) {
    if (currentNames.has(m.name)) current.push(m);
    else standby.push(m);
  }
  return { current, standby, retired };
}

/**
 * True when an `@all` board post was actually delivered to `memberName`
 * according to recorded `delivery_receipts` (`queued` or `deferred_working`).
 * Legacy messages with `delivery_receipts === null` fall back to `true`.
 */
export function isSwarmBroadcastDeliveredTo(
  msg: { delivery_receipts: readonly SwarmDeliveryReceipt[] | null },
  memberName: string,
): boolean {
  if (!msg.delivery_receipts) return true;
  return msg.delivery_receipts.some(
    (r) =>
      r.target_name === memberName &&
      (r.status === 'queued' || r.status === 'deferred_working'),
  );
}
