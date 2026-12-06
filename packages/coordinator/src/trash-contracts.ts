import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';

export const trashProcedures = {
  'trash.list': z.object({
    project_id: id,
    tab: z.enum(['archived', 'deleted']),
    limit: z.number().int().min(1).max(100).default(100),
    before: z.string().min(1).optional(),
  }).strict(),
  'trash.count': z.object({ project_id: id }).strict(),
  'trash.clear': z.object({ project_id: id }).strict(),
};

export type TrashKind = 'agent' | 'team';
export interface TrashItem {
  kind: TrashKind;
  id: string;
  project_id: string;
  title: string;
  agent_name: string;
  /** Persisted execution summary, never an authorization or purge eligibility decision. */
  status: string;
  archived_at: string | null;
  deleted_at: string | null;
  revision: number;
}
export interface TrashClearResult {
  deleted: number;
  remaining: number;
  skipped: Array<{ kind: TrashKind; conversation_id: string; reason: string }>;
}
