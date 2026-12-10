import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';

const dashboardTargetFields = {
  project_id: id,
  conversation_id: id.optional(),
  team_conversation_id: id.optional(),
  session_id: id.optional(),
  agent_profile_id: id.optional(),
  swarm_id: id.optional(),
  swarm_member_name: z.string().min(1).max(64).optional(),
};

type DashboardTarget = {
  conversation_id?: string;
  team_conversation_id?: string;
  session_id?: string;
  swarm_id?: string;
  swarm_member_name?: string;
};
const oneTarget = (p: DashboardTarget) =>
  [p.conversation_id, p.team_conversation_id, p.session_id, p.swarm_id].filter(Boolean).length === 1;
const swarmMemberNamed = (p: DashboardTarget) => !p.swarm_id || !!p.swarm_member_name;

export const dashboardTargetSchema = z.object(dashboardTargetFields).strict().refine(
    oneTarget,
    'Choose exactly one conversation, team conversation, swarm, or session.',
  ).refine(
    swarmMemberNamed,
    'swarm_member_name is required when targeting a swarm.',
  );

/**
 * `trigger: 'popover_open'` marks a read caused by the owner opening a usage popover. It may
 * refresh a stale account reading once (rate-limit safe); ordinary polls never do for Claude.
 */
export const dashboardGetSchema = z.object({
  ...dashboardTargetFields,
  trigger: z.enum(['popover_open']).optional(),
}).strict().refine(
    oneTarget,
    'Choose exactly one conversation, team conversation, swarm, or session.',
  ).refine(
    swarmMemberNamed,
    'swarm_member_name is required when targeting a swarm.',
  );

export const dashboardProcedures = {
  'dashboard.get': dashboardGetSchema,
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
