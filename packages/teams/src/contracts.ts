import { z } from 'zod';
import { id, visualOriginSchema } from '../../contracts/src/index.ts';
import { inferenceOptionsSchema } from '../../agent-host/src/inference-options.ts';
import { responsibilitiesSchema } from './responsibilities.ts';
import type { AssistantOutput } from '../../contracts/src/assistant-output.ts';
import { approvalTools } from '../../contracts/src/permissions.ts';

const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const uniqueIds = z
  .array(id)
  .max(256)
  .refine((values) => new Set(values).size === values.length, 'IDs must be unique.');
const title = z.string().trim().min(1).max(200);
export const teamScopeSchema = z
  .object({
    permission_mode: z.enum(['read_only', 'ask', 'auto', 'full_access']).optional(),
    modes: z
      .array(z.enum(['read', 'edit', 'execute']))
      .min(1)
      .max(3)
      .refine(
        (v) => new Set(v).size === v.length && v.includes('read'),
        'Modes must be unique and include read for team tools.',
      ),
    command_profiles: uniqueIds.default([]),
    browser_ids: uniqueIds.default([]),
    artifact_ids: uniqueIds.default([]),
    visual_origins: z.array(visualOriginSchema).max(8).default([]),
    approval_tools: z
      .array(z.enum(approvalTools))
      .max(approvalTools.length)
      .refine((v) => new Set(v).size === v.length, 'Approval tools must be unique.')
      .default([]),
    checkout_id: id.optional(),
  })
  .strict();
export const teamMemberSchema = z
  .object({
    id,
    agent_profile_id: id,
    expected_profile_revision: revision,
    role: z.enum(['builder', 'reviewer', 'tester']),
    scope: teamScopeSchema,
    extension_ids: uniqueIds.optional(),
    disabled_extension_ids: uniqueIds.default([]),
    runtime_options: inferenceOptionsSchema.optional(),
  })
  .strict();
export const teamDefinitionSchema = z
  .object({
    id,
    project_id: id,
    task_id: id,
    name: title,
    goal: z.string().trim().min(1).max(20000),
    members: z.array(teamMemberSchema).min(1).max(32),
    supervisor_member_id: id,
    limits: z
      .object({
        max_concurrent: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().default(null),
        max_jobs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().default(null),
        max_supervisor_rounds: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().default(null),
      })
      .strict()
      .default({ max_concurrent: null, max_jobs: null, max_supervisor_rounds: null }),
  })
  .strict()
  .superRefine((team, ctx) => {
    if (new Set(team.members.map((member) => member.id)).size !== team.members.length)
      ctx.addIssue({
        code: 'custom',
        path: ['members'],
        message: 'Member IDs must be unique within a team.',
      });
    if (!team.members.some((member) => member.id === team.supervisor_member_id))
      ctx.addIssue({
        code: 'custom',
        path: ['supervisor_member_id'],
        message: 'The manually assigned supervisor must be a team member.',
      });
  });
export type TeamDefinition = z.infer<typeof teamDefinitionSchema>;
export type TeamMember = z.infer<typeof teamMemberSchema>;
export type TeamScope = z.infer<typeof teamScopeSchema>;
export const teamStatusSchema = z.enum([
  'draft',
  'running',
  'paused',
  'cancelled',
  'review_required',
  'accepted',
  'changes_requested',
  'needs_attention',
]);
export const jobStatusSchema = z.enum([
  'queued',
  'starting',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'unknown',
]);
export type TeamStatus = z.infer<typeof teamStatusSchema>;
export type JobStatus = z.infer<typeof jobStatusSchema>;
export interface TeamRecord {
  latest_review: TeamReview | null;
  definition: TeamDefinition;
  profile_snapshots: Record<string, unknown>;
  revision: number;
  supervisor_term: number;
  status: TeamStatus;
  review_requested: boolean;
  review_job_id: string | null;
  attention_reason: string | null;
  usage: { jobs: number; supervisor_rounds: number; active_jobs: number };
  /** History is cumulative. Explicit owner budgets may be renewed by a fresh message. */
  budget_usage: { epoch: number; jobs: number; supervisor_rounds: number };
  created_at: string;
  updated_at: string;
}
export const teamJobInputSchema = z
  .object({
    id,
    member_id: id,
    title,
    prompt: z.string().trim().min(1).max(100000),
    access: z.enum(['read', 'execute', 'write']),
    kind: z.enum(['supervisor', 'work']),
    responsibilities: responsibilitiesSchema.optional(),
    allocation_reason: z.string().trim().min(1).max(2000).optional(),
    supersedes_job_id: id.optional(),
    depends_on: z
      .array(id)
      .refine((v) => new Set(v).size === v.length, 'Dependencies must be unique.')
      .default([]),
    // Internal scheduler evidence, not a delegation or authorization primitive.
    observed_job_ids: z
      .array(id)
      .refine((v) => new Set(v).size === v.length, 'Observed jobs must be unique.')
      .default([]),
  })
  .strict();
export type TeamJobInput = z.infer<typeof teamJobInputSchema>;
export interface JobRecord extends TeamJobInput {
  team_id: string;
  session_id: string | null;
  grant_id: string | null;
  status: JobStatus;
  cancel_requested: boolean;
  created_by_supervisor_term: number;
  owner_reviewed: boolean;
  owner_review_note: string | null;
  result: unknown;
  created_at: string;
  updated_at: string;
}
export type TeamJob = JobRecord;
export interface TeamReview {
  team_id: string;
  reviewed_revision: number;
  accepted: boolean;
  note: string;
  created_at: string;
}
export const teamActorSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('owner') }).strict(),
  z.object({ type: z.literal('scheduler'), supervisor_term: revision }).strict(),
  z
    .object({ type: z.literal('agent'), member_id: id, job_id: id, supervisor_term: revision })
    .strict(),
]);
export type TeamActor = z.infer<typeof teamActorSchema>;
export const teamMessageInputSchema = z
  .object({
    id,
    to_member_id: id.optional(),
    job_id: id.optional(),
    text: z.string().trim().min(1).max(50000),
  })
  .strict();
export type TeamMessageInput = z.infer<typeof teamMessageInputSchema>;
export interface TeamMessage {
  sequence: number;
  id: string;
  team_id: string;
  from_member_id: string | null;
  to_member_id: string | null;
  job_id: string | null;
  text: string;
  source: 'owner' | 'agent' | 'system';
  supervisor_term: number;
  created_at: string;
}
export const teamReportInputSchema = z
  .object({
    id,
    job_id: id,
    // Optional link back to a user interjection. When present the Store only
    // accepts an acknowledged interjection for this team/member, including a later response job.
    interjection_id: id.optional(),
    summary: z.string().trim().min(1).max(10000),
    reported_status: z.enum(['progress', 'completed', 'blocked', 'failed']).default('progress'),
    operation_ids: z.array(id).max(100).default([]),
    risks: z.array(z.string().max(1000)).max(50).default([]),
  })
  .strict();
export type TeamReportInput = z.infer<typeof teamReportInputSchema>;
export interface TeamReport extends TeamReportInput {
  team_id: string;
  member_id: string;
  supervisor_term: number;
  submitted_by: 'owner' | 'agent';
  model_self_report: true;
  grants_authority: false;
  created_at: string;
}
export const teamInterjectionInputSchema = z
  .object({
    id,
    member_id: id,
    job_id: id.optional(),
    mode: z.enum(['append', 'interrupt']).default('append'),
    text: z.string().trim().min(1).max(50000),
  })
  .strict();
export type TeamInterjectionInput = z.infer<typeof teamInterjectionInputSchema>;
export const interjectionStatusSchema = z.enum(['pending', 'confirmed', 'rejected', 'unknown', 'cancelled']);
export type InterjectionStatus = z.infer<typeof interjectionStatusSchema>;
export const teamInterjectionConfirmSchema = z
  .object({
    interjection_id: id,
    status: z.enum(['confirmed', 'rejected', 'unknown']),
    note: z.string().trim().max(2000).default(''),
  })
  .strict();
export type TeamInterjectionConfirm = z.infer<typeof teamInterjectionConfirmSchema>;
export const teamInterjectionAcknowledgeSchema = z
  .object({
    interjection_id: id,
    phase: z.enum(['notification', 'report']),
  })
  .strict();
export interface TeamDelivery {
  status: 'pending' | 'accepted' | 'rejected' | 'unknown';
  delivery: 'current_turn' | 'native_queue' | 'next_turn';
  native_message_id?: string;
  reason?: string;
}
export interface TeamInterjection extends Omit<TeamInterjectionInput, 'job_id'> {
  job_id: string | null;
  team_id: string;
  delivery_job_id: string | null;
  delivery?: TeamDelivery;
  supervisor_member_id: string;
  supervisor_term: number;
  status: InterjectionStatus;
  stop_status: 'not_requested' | 'requested' | 'stopped' | 'unknown';
  confirmation_note: string | null;
  confirmed_at: string | null;
  reported_at: string | null;
  report_id: string | null;
  supervisor_notified_at: string;
  notification_seen_at: string | null;
  supervisor_acknowledged_at: string | null;
  acknowledged_by_member_id: string | null;
  created_at: string;
  updated_at: string;
}
export interface TeamEvent {
  sequence: number;
  team_id: string;
  kind: string;
  payload: unknown;
  created_at: string;
}
export interface TeamChatItem {
  id: string;
  sequence: number;
  team_id: string;
  role: 'user' | 'assistant';
  member_id: string | null;
  job_id: string | null;
  session_id: string | null;
  text: string;
  assistant_output?: AssistantOutput;
  /** Durable user-input receipt; pending never implies delivery to a running model. */
  interjection?: Pick<TeamInterjection, 'id' | 'status' | 'member_id' | 'delivery_job_id' | 'stop_status' | 'delivery'>;
  source: 'goal' | 'owner_message' | 'assistant_output' | 'supervisor_report';
  state: 'queued' | 'running' | 'completed' | 'blocked' | 'failed' | 'cancelled' | 'unknown';
  activity?: {
    phase: string;
    source: 'lifecycle' | 'native' | 'host';
    updated_at: string;
    tool: string | null;
    command_profile: string | null;
  } | null;
  notice?: {
    kind: 'stopped' | 'connection' | 'authorization' | 'timeout' | 'error' | 'unknown';
    code: string;
    message: string;
  };
  report_ids: string[];
  operation_ids: string[];
  truncated: boolean;
  created_at: string;
  updated_at: string;
}
export interface TeamChatPage {
  items: TeamChatItem[];
  has_more: boolean;
  next_before: number | null;
  latest_result_id: string | null;
  latest_result_sequence: number | null;
  status: TeamStatus;
  attention_reason: string | null;
  pending_approvals: Array<{ operation_id: string; job_id: string; tool: string }>;
}
const teamVersion = z.object({ team_id: id, expected_revision: revision }).strict();
export const teamProcedures = {
  'teams.create': teamDefinitionSchema,
  'teams.get': z.object({ team_id: id }).strict(),
  'teams.chat': z
    .object({
      team_id: id,
      before: z.number().int().positive().optional(),
      limit: z.number().int().min(1).max(100).default(20),
    })
    .strict(),
  'teams.reviews': z
    .object({ team_id: id, limit: z.number().int().min(1).max(200).default(100) })
    .strict(),
  'teams.list': z.object({ project_id: id.optional(), task_id: id.optional() }).strict(),
  'teams.update': teamVersion.extend({ definition: teamDefinitionSchema }),
  'teams.start': teamVersion,
  'teams.pause': teamVersion.extend({ interrupt_running: z.boolean().default(false) }),
  'teams.stop': teamVersion,
  'teams.resume': teamVersion,
  'teams.cancel': teamVersion,
  'teams.set_supervisor': teamVersion.extend({ member_id: id }),
  'teams.enqueue': teamVersion.extend({
    job: teamJobInputSchema.omit({ observed_job_ids: true }),
    idempotency_key: id,
  }),
  'teams.jobs': z.object({ team_id: id }).strict(),
  'teams.get_job': z.object({ job_id: id }).strict(),
  'teams.cancel_job': teamVersion.extend({
    job_id: id,
    idempotency_key: id,
    reason: z.string().trim().min(1).max(2000).default('Owner requested cancellation'),
  }),
  'teams.messages': z
    .object({
      team_id: id,
      after: z.number().int().min(0).default(0),
      before: z.number().int().positive().optional(),
      member_id: id.optional(),
      latest: z.boolean().default(false),
      limit: z.number().int().min(1).max(200).default(100),
    })
    .strict(),
  'teams.post_message': teamVersion.extend({
    message: teamMessageInputSchema,
    idempotency_key: id,
  }),
  'teams.interject': teamVersion.extend({
    interjection: teamInterjectionInputSchema,
    idempotency_key: id,
  }),
  'teams.interjections': z
    .object({
      team_id: id,
      member_id: id.optional(),
      job_id: id.optional(),
      include_resolved: z.boolean().default(true),
      before_id: id.optional(),
      limit: z.number().int().min(1).max(200).default(100),
    })
    .strict(),
  'teams.report': teamVersion.extend({ report: teamReportInputSchema, idempotency_key: id }),
  'teams.request_review': teamVersion.extend({ idempotency_key: id }),
  'teams.review': teamVersion.extend({
    accepted: z.boolean(),
    note: z.string().trim().min(1).max(2000),
  }),
  'teams.reconcile_job': z
    .object({
      job_id: id,
      expected_team_revision: revision,
      note: z.string().trim().max(2000).optional(),
      acknowledge_external_effects: z.literal(true),
      decision: z.literal('keep_unknown'),
    })
    .strict(),
  'teams.events': z
    .object({
      team_id: id,
      after: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(200).default(100),
      latest: z.boolean().default(false),
    })
    .strict(),
} as const;
