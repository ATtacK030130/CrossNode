import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';
import { inferenceOptionsSchema } from '../../agent-host/src/inference-options.ts';
import { teamDefinitionSchema, teamScopeSchema } from '../../teams/src/contracts.ts';

const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const ids = z
  .array(id)
  .max(256)
  .refine((values) => new Set(values).size === values.length, 'IDs must be unique.');
const title = z.string().trim().min(1).max(200);

/** Stable identity and inference preferences only. Project authority belongs to each run. */
export const squadMemberSchema = z
  .object({
    id,
    agent_profile_id: id,
    runtime_options: inferenceOptionsSchema.optional(),
  })
  .strict();
export const squadDefinitionSchema = z
  .object({
    id,
    name: title,
    members: z.array(squadMemberSchema).min(1).max(32),
    supervisor_member_id: id,
  })
  .strict()
  .superRefine((squad, context) => {
    if (new Set(squad.members.map((member) => member.id)).size !== squad.members.length)
      context.addIssue({
        code: 'custom',
        path: ['members'],
        message: 'Squad member IDs must be unique.',
      });
    if (
      new Set(squad.members.map((member) => member.agent_profile_id)).size !== squad.members.length
    )
      context.addIssue({
        code: 'custom',
        path: ['members'],
        message: 'An Agent profile can join a squad only once.',
      });
    if (!squad.members.some((member) => member.id === squad.supervisor_member_id))
      context.addIssue({
        code: 'custom',
        path: ['supervisor_member_id'],
        message: 'The owner-appointed supervisor must be a squad member.',
      });
  });
export type SquadDefinition = z.infer<typeof squadDefinitionSchema>;
export type SquadMember = z.infer<typeof squadMemberSchema>;
export interface SquadRecord {
  definition: SquadDefinition;
  revision: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
}

export const squadRunMemberSchema = z
  .object({
    member_id: id,
    expected_profile_revision: revision,
    scope: teamScopeSchema,
    extension_ids: ids.optional(),
    disabled_extension_ids: ids.default([]),
    runtime_options: inferenceOptionsSchema.optional(),
  })
  .strict();
// The execution Team keeps the explicit, stable `squad-run-` prefix within its 100-char ID limit.
export const squadRunCreateSchema = z
  .object({
    id: id.refine((value) => value.length <= 90, 'Run IDs may contain at most 90 characters.'),
    squad_id: id,
    expected_squad_revision: revision,
    project_id: id,
    task_id: id,
    goal: z.string().trim().min(1).max(20000),
    members: z.array(squadRunMemberSchema).min(1).max(32),
    limits: teamDefinitionSchema.shape.limits,
  })
  .strict()
  .superRefine((run, context) => {
    if (new Set(run.members.map((member) => member.member_id)).size !== run.members.length)
      context.addIssue({
        code: 'custom',
        path: ['members'],
        message: 'Run member IDs must be unique.',
      });
  });
export type SquadRunCreate = z.infer<typeof squadRunCreateSchema>;
export type SquadRunMember = z.infer<typeof squadRunMemberSchema> & { agent_profile_id: string };
export interface SquadRunRecord {
  id: string;
  squad_id: string;
  squad_revision: number;
  squad_snapshot: SquadDefinition;
  project_id: string;
  task_id: string;
  goal: string;
  supervisor_member_id: string;
  members: SquadRunMember[];
  limits: SquadRunCreate['limits'];
  team_id: string;
  binding_state: 'pending' | 'bound';
  created_at: string;
  updated_at: string;
}

const squadVersion = z.object({ squad_id: id, expected_revision: revision }).strict();
export const squadProcedures = {
  'squads.create': squadDefinitionSchema,
  'squads.get': z.object({ squad_id: id }).strict(),
  'squads.list': z.object({ include_archived: z.boolean().default(false) }).strict(),
  'squads.update': squadVersion.extend({ definition: squadDefinitionSchema }),
  'squads.archive': squadVersion,
  'squads.history': z
    .object({ squad_id: id, limit: z.number().int().min(1).max(100).default(20) })
    .strict(),
  'squads.runs.create': squadRunCreateSchema,
  'squads.runs.get': z.object({ run_id: id }).strict(),
  'squads.runs.list': z
    .object({ squad_id: id.optional(), project_id: id.optional(), task_id: id.optional() })
    .strict(),
} as const;
