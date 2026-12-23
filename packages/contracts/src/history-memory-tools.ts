import { z } from 'zod';
import { id, idempotencyKeySchema } from './ids.ts';

export const MEMORY_SCOPE_KINDS = ['project', 'profile', 'global'] as const;
export type MemoryScopeKind = (typeof MEMORY_SCOPE_KINDS)[number];

export const memoryScopeKindSchema = z.enum(MEMORY_SCOPE_KINDS);
export const memorySlugSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const memoryOwnerRequestedSchema = z
  .boolean()
  .optional()
  .describe(
    'Set to true only when the user explicitly asked in this conversation to modify this user-authored (manual) entry.',
  );

export const historyMemoryToolNames = [
  'history_search',
  'history_read',
  'memory_list',
  'memory_read',
  'memory_upsert',
  'memory_archive',
  'memory_revert',
] as const;
export type HistoryMemoryToolName = (typeof historyMemoryToolNames)[number];

export const HISTORY_MEMORY_READ_TOOL_NAMES = [
  'history_search',
  'history_read',
  'memory_list',
  'memory_read',
] as const;

export const HISTORY_MEMORY_MUTATING_TOOL_NAMES = [
  'memory_upsert',
  'memory_archive',
  'memory_revert',
] as const;

export const historyMemoryToolSchemas = {
  history_search: z
    .object({
      project_id: id.optional(),
      all_projects: z.boolean().default(true),
      query: z.string().trim().max(400).optional(),
      conversation_id: id.optional(),
      scope: z.enum(['all', 'conversations', 'swarms', 'decisions']).default('all'),
      include_archived: z.boolean().default(true),
      limit: z.number().int().min(1).max(30).default(10),
      offset: z.number().int().min(0).max(500).default(0),
    })
    .strict(),
  history_read: z
    .object({
      project_id: id.optional(),
      doc_id: z.string().trim().min(1).max(200).optional(),
      conversation_id: id.optional(),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(32768).default(8192),
    })
    .strict(),
  memory_list: z
    .object({
      scope_kind: memoryScopeKindSchema.optional(),
      include_archived: z.boolean().default(false),
      query: z.string().trim().max(200).optional(),
      limit: z.number().int().min(1).max(100).default(50),
    })
    .strict(),
  memory_read: z
    .object({
      scope_kind: memoryScopeKindSchema,
      slug: memorySlugSchema,
    })
    .strict(),
  memory_upsert: z
    .object({
      idempotency_key: idempotencyKeySchema,
      scope_kind: memoryScopeKindSchema.default('project'),
      slug: memorySlugSchema,
      title: z.string().trim().min(1).max(160),
      summary: z.string().trim().min(1).max(300),
      content: z.string().trim().min(1).max(16_000),
      tags: z.array(z.string().trim().min(1).max(48)).max(16).default([]),
      reason: z.string().trim().max(400).optional(),
      expected_rev: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          'Expected current_rev from memory_list/memory_read. Required when updating an existing entry (including archived); omit or pass 0 only to create a new entry.',
        ),
      owner_requested: memoryOwnerRequestedSchema,
    })
    .strict(),
  memory_archive: z
    .object({
      idempotency_key: idempotencyKeySchema,
      scope_kind: memoryScopeKindSchema.default('project'),
      slug: memorySlugSchema,
      expected_rev: z
        .number()
        .int()
        .min(1)
        .describe('Current revision (current_rev) from memory_list or memory_read.'),
      reason: z.string().trim().max(400).optional(),
      owner_requested: memoryOwnerRequestedSchema,
    })
    .strict(),
  memory_revert: z
    .object({
      idempotency_key: idempotencyKeySchema,
      scope_kind: memoryScopeKindSchema.default('project'),
      slug: memorySlugSchema,
      expected_rev: z
        .number()
        .int()
        .min(1)
        .describe('Current revision (current_rev) from memory_list or memory_read.'),
      target_rev: z.number().int().min(1).optional(),
      reason: z.string().trim().max(400).optional(),
      owner_requested: memoryOwnerRequestedSchema,
    })
    .strict(),
} as const;
