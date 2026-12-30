import { z } from 'zod';
import { id, idempotencyKeySchema } from './ids.ts';
import { modelIdentifierSchema } from './model-identifier.ts';

export const SWARM_LIMIT_MAX_SPAWN_BATCH = 8;
export const SWARM_LIMIT_MAX_BODY_CHARS = 16_000;
export const SWARM_LIMIT_MAX_BRIEF_CHARS = SWARM_LIMIT_MAX_BODY_CHARS;
export const SWARM_LIMIT_MAX_TASK_CHARS = 4_000;
export const SWARM_LIMIT_MAX_SUMMARY_CHARS = 1_000;
export const SWARM_LIMIT_MAX_DECISIONS = 64;
export const SWARM_LIMIT_MAX_DECISION_CHARS = 1_000;
export const SWARM_LIMIT_MAX_WORKSTREAMS = 64;

export const swarmMemberNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const swarmRoleSchema = z.enum(['coordinator', 'worker']);
export const swarmDepthSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export const swarmPermissionSchema = z.enum(['read_only', 'workspace_full']);
export const swarmWorkspaceModeSchema = z.enum(['inherit', 'worktree', 'target_checkout']);
export const swarmContextModeSchema = z.enum(['fresh', 'fork']);
export const swarmReasoningEffortSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/);
export const swarmPostKindSchema = z.enum([
  'brief',
  'directive',
  'handoff',
  'question',
  'blocker',
  'review_request',
  'result',
  'ack',
  'status_update',
]);
export const swarmPostPrioritySchema = z.enum(['normal', 'urgent']);
export const swarmWorktreeActionSchema = z.enum([
  'require_landed',
  'keep_branch',
  'force_discard',
]);
export const swarmWorkstreamStatusSchema = z.enum([
  'pending',
  'in_progress',
  'review',
  'verified',
  'blocked',
  'landed',
  'failed',
  'cancelled',
]);
export const swarmWorkstreamSchema = z
  .object({
    id,
    title: z.string().trim().min(1).max(200),
    owner: swarmMemberNameSchema.nullable().optional(),
    status: swarmWorkstreamStatusSchema,
    checkout_id: id.nullable().optional(),
    verified_tree_oid: z
      .string()
      .regex(/^(?:sha256:)?[a-fA-F0-9]{7,64}$/)
      .nullable()
      .optional(),
    summary: z.string().trim().max(SWARM_LIMIT_MAX_SUMMARY_CHARS).optional(),
  })
  .strict();

export const swarmGrantSchema = z
  .object({
    swarm_id: id,
    member_id: id,
    member_name: swarmMemberNameSchema,
    role: swarmRoleSchema,
    depth: swarmDepthSchema,
    unattended: z.boolean(),
  })
  .strict();
export type SwarmGrantMetadata = z.infer<typeof swarmGrantSchema>;

const PRIVATE_OR_INTERNAL_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.intranet',
  '.lan',
  '.home',
  '.home.arpa',
  '.corp',
  '.private',
  '.arpa',
];

export function isPublicWebOriginString(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    if (url.username || url.password || !url.hostname) return false;
    if (url.pathname !== '/' || url.search || url.hash) return false;
    if (url.origin !== value) return false;
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (!host || host === 'localhost' || host === '0.0.0.0' || host === '::1' || host === '::') {
      return false;
    }
    if (PRIVATE_OR_INTERNAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
      return false;
    }
    if (
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
      /^0\./.test(host) ||
      /^f[cd][0-9a-f]{2}:/i.test(host) ||
      /^fe[89ab][0-9a-f]:/i.test(host) ||
      /^::ffff:/i.test(host)
    ) {
      return false;
    }
    // Reject single-label hostnames that are not valid IP literals.
    if (!host.includes('.') && !host.includes(':')) return false;
    return true;
  } catch {
    return false;
  }
}

export const swarmPublicWebOriginSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(
    isPublicWebOriginString,
    'Use a public HTTP(S) origin without path, credentials, or local/private address (e.g. https://github.com).',
  );

export const swarmExternalReadDirSchema = z.string().trim().min(1).max(1024);

export const swarmTaskReadGrantSchema = z
  .object({
    external_read_dirs: z.array(swarmExternalReadDirSchema).max(16).optional(),
    public_web_read: z.boolean().optional(),
    public_web_origins: z.array(swarmPublicWebOriginSchema).max(16).optional(),
    workstream_id: id.nullable().optional(),
    granted_at_seq: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SwarmTaskReadGrant = z.infer<typeof swarmTaskReadGrantSchema>;

export const swarmToolNames = [
  'swarm_status',
  'swarm_post',
  'swarm_read_board',
  'swarm_inspect_evidence',
  'swarm_models',
  'swarm_spawn',
  'swarm_switch_model',
  'swarm_cancel_turn',
  'swarm_kill',
  'swarm_overview_update',
  'swarm_land_plan',
  'swarm_land_execute',
] as const;
export type SwarmToolName = (typeof swarmToolNames)[number];

export const SWARM_MUTATING_TOOL_NAMES = [
  'swarm_post',
  'swarm_spawn',
  'swarm_switch_model',
  'swarm_cancel_turn',
  'swarm_kill',
  'swarm_overview_update',
  'swarm_land_execute',
] as const;

export const swarmToolSchemas = {
  swarm_status: z.object({}).strict(),
  swarm_post: z
    .object({
      idempotency_key: idempotencyKeySchema,
      kind: swarmPostKindSchema,
      body: z.string().trim().min(1).max(SWARM_LIMIT_MAX_BODY_CHARS),
      mentions: z.array(swarmMemberNameSchema).max(32).default([]),
      priority: swarmPostPrioritySchema.default('normal'),
      reply_to_seq: z.number().int().positive().optional(),
      evidence_op_ids: z.array(id).max(50).default([]),
      artifact_ids: z.array(id).max(20).default([]),
      interrupt_if_unsteerable: z.boolean().default(false),
      /** Coordinator only: optional per-task read-only grant for mentioned worker(s), automatically
       * reclaimed when the task turn settles (or when task_workstream_id reaches a terminal status).
       * Kept optional without schema defaults so older Hosts accept normal swarm_post calls. */
      external_read_dirs: z.array(swarmExternalReadDirSchema).max(16).optional(),
      public_web_read: z.boolean().optional(),
      public_web_origins: z.array(swarmPublicWebOriginSchema).max(16).optional(),
      task_workstream_id: id.optional(),
      revoke_task_read_grant: z.boolean().optional(),
    })
    .strict(),
  swarm_read_board: z
    .object({
      from_seq: z.number().int().min(0).optional(),
      to_seq: z.number().int().positive().optional(),
      limit: z.number().int().min(1).max(200).default(50),
      sender: swarmMemberNameSchema.optional(),
      mentions_me: z.boolean().optional(),
    })
    .strict()
    .refine(
      (value) =>
        value.from_seq === undefined ||
        value.to_seq === undefined ||
        value.to_seq >= value.from_seq,
      { message: 'to_seq must be greater than or equal to from_seq.' },
    ),
  swarm_inspect_evidence: z
    .object({
      member_name: swarmMemberNameSchema,
      op_id: id.optional(),
      include_output: z.boolean().default(false),
      stdout_offset: z.number().int().min(0).default(0),
      stderr_offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(65536).default(16384),
    })
    .strict(),
  swarm_models: z
    .object({
      target_name: swarmMemberNameSchema.optional(),
    })
    .strict(),
  swarm_spawn: z
    .object({
      idempotency_key: idempotencyKeySchema,
      name: swarmMemberNameSchema,
      brief: z.string().trim().min(1).max(SWARM_LIMIT_MAX_BRIEF_CHARS),
      permission: swarmPermissionSchema,
      /** Optional opt-in for read_only workers to read non-sensitive external files when the host
       * conversation permits external reads (ask/auto/full_access). No schema default for backwards
       * compatibility with Hosts running an earlier build. */
      allow_external_read: z.boolean().optional(),
      /** Optional per-task scoped read-only grants (default off; reclaimed automatically when the
       * task turn settles or when task_workstream_id reaches a terminal status). */
      external_read_dirs: z.array(swarmExternalReadDirSchema).max(16).optional(),
      public_web_read: z.boolean().optional(),
      public_web_origins: z.array(swarmPublicWebOriginSchema).max(16).optional(),
      task_workstream_id: id.optional(),
      workspace: swarmWorkspaceModeSchema.default('inherit'),
      /** Only for workspace="worktree": start from the current content (when omitted), or from the last
       * commit. No schema default: the bridge would add it to every call, and a Host that is still
       * running an earlier build rejects unknown fields. */
      worktree_base: z.enum(['current', 'head']).optional(),
      target_checkout_id: id.optional(),
      authorized_slot_id: id.optional(),
      model: modelIdentifierSchema.optional(),
      reasoning_effort: swarmReasoningEffortSchema.optional(),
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
    .strict()
    .refine((value) => !(value.n !== undefined && value.tasks !== undefined), {
      message: 'Provide at most one of n or tasks.',
    })
    .refine((value) => !(value.workspace === 'target_checkout' && !value.target_checkout_id), {
      message: 'target_checkout_id is required when workspace is target_checkout.',
    }),
  swarm_switch_model: z
    .object({
      idempotency_key: idempotencyKeySchema,
      target_name: swarmMemberNameSchema,
      model: modelIdentifierSchema.optional(),
      reasoning_effort: swarmReasoningEffortSchema.nullable().optional(),
      cancel_active_turn: z.boolean().optional(),
      reason: z.string().trim().min(1).max(2000),
    })
    .strict()
    .refine((value) => value.model !== undefined || value.reasoning_effort !== undefined, {
      message: 'Provide at least one of model or reasoning_effort.',
    }),
  swarm_cancel_turn: z
    .object({
      idempotency_key: idempotencyKeySchema,
      target_name: swarmMemberNameSchema,
      reason: z.string().trim().min(1).max(2000),
    })
    .strict(),
  swarm_kill: z
    .object({
      idempotency_key: idempotencyKeySchema,
      target_name: swarmMemberNameSchema.optional(),
      target_names: z.array(swarmMemberNameSchema).min(1).max(32).optional(),
      worktree_action: swarmWorktreeActionSchema.default('require_landed'),
      reason: z.string().trim().min(1).max(200).optional(),
    })
    .strict()
    .refine((value) => (value.target_name !== undefined) !== (value.target_names !== undefined), {
      message: 'Provide exactly one of target_name or target_names.',
    }),
  swarm_overview_update: z
    .object({
      idempotency_key: idempotencyKeySchema,
      title: z.string().trim().min(1).max(200).optional(),
      goal: z.string().trim().min(1).max(4000).optional(),
      workstreams: z.array(swarmWorkstreamSchema).max(SWARM_LIMIT_MAX_WORKSTREAMS).optional(),
      decisions: z
        .array(z.string().trim().min(1).max(SWARM_LIMIT_MAX_DECISION_CHARS))
        .max(SWARM_LIMIT_MAX_DECISIONS)
        .optional(),
    })
    .strict(),
  swarm_land_plan: z
    .object({
      member_names: z.array(swarmMemberNameSchema).min(1).max(32),
    })
    .strict(),
  swarm_land_execute: z
    .object({
      idempotency_key: idempotencyKeySchema,
      member_names: z.array(swarmMemberNameSchema).min(1).max(32),
      stage_only: z.boolean().default(false),
      allow_stale_verification: z.boolean().default(false),
    })
    .strict(),
} as const;
