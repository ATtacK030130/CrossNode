import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';

export const dashboardTargetSchema = z.object({
    project_id: id,
    conversation_id: id.optional(),
    team_conversation_id: id.optional(),
    session_id: id.optional(),
    agent_profile_id: id.optional(),
  }).strict().refine(p => [p.conversation_id, p.team_conversation_id, p.session_id].filter(Boolean).length === 1,
    'Choose exactly one conversation, team conversation, or session.');

export const dashboardProcedures = {
  'dashboard.get': dashboardTargetSchema,
  'dashboard.quota.refresh': dashboardTargetSchema,
  'dashboard.profile_quota': z.object({
    project_id: id,
    agent_profile_id: id,
    refresh: z.boolean().default(false),
  }).strict(),
  'dashboard.capabilities': z.object({}).strict(),
  'dashboard.events': z.object({
    project_id: id,
    after: z.number().int().nonnegative().default(0),
    epoch: z.string().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }).strict(),
} as const;
