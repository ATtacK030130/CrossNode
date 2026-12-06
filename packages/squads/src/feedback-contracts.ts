import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';
import { responsibilityKindSchema } from '../../teams/src/responsibilities.ts';

export const feedbackRatingSchema = z.enum(['positive', 'needs_improvement']);
export const feedbackReasonSchema = z.enum([
  'correctness',
  'requirements',
  'style',
  'verification',
  'efficiency',
  'collaboration',
  'environment',
  'other',
]);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const expected = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const note = z.string().trim().max(2000);
const target = z
  .object({
    squad_id: id,
    run_id: id,
    member_id: id,
    kind: responsibilityKindSchema,
    domain: id,
  })
  .strict();
export const feedbackRecordSchema = target
  .extend({
    id,
    rating: feedbackRatingSchema,
    reason: feedbackReasonSchema.optional(),
    comment: note.default(''),
    idempotency_key: id,
  })
  .strict();
export const feedbackReviseSchema = z
  .object({
    id,
    expected_revision: revision,
    rating: feedbackRatingSchema,
    reason: feedbackReasonSchema.nullable().default(null),
    comment: note.default(''),
    idempotency_key: id,
  })
  .strict();
export const feedbackWithdrawSchema = z
  .object({
    id,
    expected_revision: revision,
    idempotency_key: id,
  })
  .strict();
const filter = z
  .object({
    squad_id: id,
    member_id: id.optional(),
    project_id: id.optional(),
    kind: responsibilityKindSchema.optional(),
    domain: id.optional(),
  })
  .strict();
export const preferenceSetSchema = z
  .object({
    squad_id: id,
    member_id: id,
    kind: responsibilityKindSchema,
    domain: id,
    project_id: id.optional(),
    expected_revision: expected,
    preference: z.enum(['prefer', 'avoid', 'forbid', 'develop']).nullable(),
    note: note.default(''),
    idempotency_key: id,
  })
  .strict();
export const conventionSaveSchema = z
  .object({
    id,
    squad_id: id,
    member_id: id.optional(),
    project_id: id.optional(),
    kind: responsibilityKindSchema.optional(),
    domain: id.optional(),
    expected_revision: expected,
    text: z.string().trim().min(1).max(2000),
    idempotency_key: id,
  })
  .strict();
export const feedbackProcedures = {
  'squads.taxonomy': z.object({}).strict(),
  'squads.feedback.record': feedbackRecordSchema,
  'squads.feedback.revise': feedbackReviseSchema,
  'squads.feedback.withdraw': feedbackWithdrawSchema,
  'squads.feedback.get': z.object({ id }).strict(),
  'squads.feedback.history': z
    .object({ id, limit: z.number().int().min(1).max(200).default(100) })
    .strict(),
  'squads.feedback.list': filter
    .extend({
      include_withdrawn: z.boolean().default(false),
      before: z.number().int().positive().optional(),
      limit: z.number().int().min(1).max(200).default(100),
    })
    .strict(),
  'squads.attributes.get': filter
    .extend({
      current_configuration_hash: z
        .string()
        .regex(/^sha256:[a-f0-9]{64}$/)
        .optional(),
    })
    .strict(),
  'squads.allocation_context.get': z
    .object({
      squad_id: id,
      project_id: id,
      member_id: id.optional(),
      kind: responsibilityKindSchema.optional(),
      domain: id.optional(),
      current_configuration_hash: z
        .string()
        .regex(/^sha256:[a-f0-9]{64}$/)
        .optional(),
    })
    .strict(),
  'squads.preferences.get': filter,
  'squads.preferences.set': preferenceSetSchema,
  'squads.conventions.list': filter,
  'squads.conventions.save': conventionSaveSchema,
  'squads.conventions.archive': z
    .object({ id, expected_revision: revision, idempotency_key: id })
    .strict(),
} as const;

export type FeedbackTargetInput = z.infer<typeof target>;
export type FeedbackRecordInput = z.infer<typeof feedbackRecordSchema>;
export type FeedbackRating = z.infer<typeof feedbackRatingSchema>;
export type FeedbackReason = z.infer<typeof feedbackReasonSchema>;
