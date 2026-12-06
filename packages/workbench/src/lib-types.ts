import type { Data } from './lib-api.ts';
import type { PresenceState } from '../../teams/src/presence.ts';

export type { PresenceState };
export type ProjectSandboxMode = 'host_contained' | 'workspace_sandbox' | 'strict_offline';
export type Project = Data<'projects.list'>[number] & {
  sandbox_mode?: ProjectSandboxMode | null;
  allow_project_env_files?: boolean;
};
export type Team = Data<'teams.get'>;
export type RosterMember = Team['roster'][number];
export type Presence = RosterMember['presence'];
export type AppearanceRecord = NonNullable<RosterMember['appearance']>;
export type Appearance = AppearanceRecord['appearance'];
export type Job = Data<'teams.jobs'>[number];
export type Report = Data<'teams.reports'>[number];
export type Message = Data<'teams.messages'>[number];
export type Task = Data<'tasks.list'>[number];
export type Profile = Data<'agent_profiles.list'>[number];
export type Session = Data<'sessions.get'>;
export type NodeRecord = Data<'nodes.list'>[number] & { pending_trust?: boolean };
export type OperationSummary = Data<'operations.page'>['operations'][number];

/** Kept local so the UI owns its ordering; checked against the backend union below. */
export const PRESENCE_STATES = [
  'working',
  'starting',
  'waiting_approval',
  'waiting_dependency',
  'queued',
  'standby',
  'stale',
  'blocked',
  'disconnected',
  'paused',
  'completed',
  'failed',
  'cancelled',
  'unknown',
] as const satisfies readonly PresenceState[];
type Missing = Exclude<PresenceState, (typeof PRESENCE_STATES)[number]>;
const exhaustive: Missing extends never ? true : never = true;
void exhaustive;
