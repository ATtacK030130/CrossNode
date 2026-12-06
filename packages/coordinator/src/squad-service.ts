import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { fail, id } from '../../contracts/src/index.ts';
import { permissionModeSchema, type PermissionMode } from '../../contracts/src/permissions.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import { SquadStore } from '../../squads/src/store.ts';
import { squadRunCreateSchema } from '../../squads/src/contracts.ts';
import { teamDefinitionSchema } from '../../teams/src/contracts.ts';
import { FeedbackStore, feedbackConfigurationHash } from '../../squads/src/feedback.ts';
import { InferenceOptionsStore } from '../../agent-host/src/inference-options.ts';
import type { FeedbackTargetInput } from '../../squads/src/feedback-contracts.ts';
import type { SquadRunRecord } from '../../squads/src/contracts.ts';
import type { TeamRecord, JobRecord } from '../../teams/src/contracts.ts';
import type { TeamPermissions } from './team-permissions.ts';
import type { Responsibility } from '../../teams/src/responsibilities.ts';
import type { TeamService } from './team-service.ts';
import type { AgentProfiles } from './agent-profiles.ts';
import type { Tasks } from './tasks.ts';
import type { Sessions } from './sessions.ts';

export const squadRunProcedures = {
  'squads.live.get': z.object({
    project_id: id.optional(),
    squad_id: id.optional(),
    include_finished: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(30),
    offset: z.number().int().min(0).max(100000).default(0),
  }).strict(),
  'squads.runs.start': z
    .object({ run_id: id, expected_team_revision: z.number().int().positive().default(1) })
    .strict(),
  'squads.runs.detail': z
    .object({
      run_id: id,
      message_limit: z.number().int().min(1).max(200).default(80),
    })
    .strict(),
  'squads.runs.resolve_team': z.object({ team_id: id }).strict(),
  'squads.runs.stop': z
    .object({
      run_id: id,
      expected_revision: z.number().int().positive().optional(),
    })
    .strict(),
  'squads.runs.set_supervisor': z
    .object({
      run_id: id,
      expected_revision: z.number().int().positive(),
      member_id: id,
    })
    .strict(),
  'squads.runs.permissions': z
    .object({
      run_id: id,
      expected_revision: z.number().int().positive(),
      permission_mode: permissionModeSchema,
      full_access_confirmed: z.boolean().default(false),
    })
    .strict(),
  'squads.runs.contributions': z.object({ run_id: id }).strict(),
} as const;

// Execution snapshots include a session ID. Experience comparability must use
// immutable definitions/catalog only, otherwise every new round looks different.
function extensionExperienceHash(
  extensions?: Array<{ id: string; definition_hash: string }>,
  catalogHash?: string | null,
) {
  if (!extensions || !catalogHash) return null;
  return hash(
    canonical({
      extensions: extensions
        .map(({ id, definition_hash }) => ({ id, definition_hash }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      catalog_hash: catalogHash,
    }),
  );
}

/** A persistent squad reuses existing owner-appointed Team orchestration. No elections. */
export class SquadService {
  readonly store: SquadStore;
  readonly feedback: FeedbackStore;
  readonly teams: TeamService;
  private sessions: Sessions;
  private tasks: Tasks;
  private profiles: AgentProfiles;
  constructor(
    db: DatabaseSync,
    ports: {
      teams: TeamService;
      profiles: AgentProfiles;
      tasks: Tasks;
      sessions: Sessions;
      assertProject(projectId: string): unknown;
      event(kind: string, payload: unknown): void;
      updatePermissions?: TeamPermissions['update'];
    },
  ) {
    this.teams = ports.teams;
    this.tasks = ports.tasks;
    this.sessions = ports.sessions;
    this.profiles = ports.profiles;
    this.store = new SquadStore(db, {
      assertAgentProfile: (profileId, revision) => {
        const profile = ports.profiles.get(profileId);
        if (profile.archived_at)
          fail('SCOPE_DENIED', 'Archived Agent profiles cannot join new squad work.');
        if (revision !== undefined && profile.revision !== revision)
          fail('VERSION_CONFLICT', 'Agent profile changed before task submission.');
      },
    });
    this.feedback = new FeedbackStore(db, {
      assertMember: (squadId, memberId) => {
        this.store.get(squadId);
        if (
          memberId &&
          !db
            .prepare('SELECT 1 FROM squad_member_identities WHERE squad_id=? AND member_id=?')
            .get(squadId, memberId)
        )
          fail('NOT_FOUND', 'Squad member not found.');
      },
      resolveTarget: (input) => this.feedbackTarget(input),
    });
    this.assertProject = ports.assertProject;
    this.event = ports.event;
    this.updatePermissions = ports.updatePermissions;
    ports.teams.ports.allocationContext = (team, memberId) =>
      this.allocationContext(team, memberId);
    ports.teams.ports.validateAssignment = (team, job) => this.validateAssignment(team, job);
  }
  private assertProject: (projectId: string) => unknown;
  private event: (kind: string, payload: unknown) => void;
  private updatePermissions?: TeamPermissions['update'];
  private runForTeam(teamId: string): SquadRunRecord | null {
    const row = this.store.db.prepare('SELECT id FROM squad_runs WHERE team_id=?').get(teamId);
    if (!row) return null;
    const run = this.store.getRun(String(row.id));
    if (run.binding_state !== 'bound') return null;
    this.assertBinding(run, this.teams.store.get(teamId));
    return run;
  }
  private assertBinding(run: SquadRunRecord, team: TeamRecord) {
    if (
      team.definition.project_id !== run.project_id ||
      team.definition.task_id !== run.task_id ||
      team.definition.members.length !== run.members.length ||
      run.members.some(
        (member) =>
          !team.definition.members.some(
            (entry) =>
              entry.id === member.member_id && entry.agent_profile_id === member.agent_profile_id,
          ),
      )
    )
      fail(
        'SCOPE_DENIED',
        'Squad execution identity no longer matches its stable member snapshot.',
      );
  }
  getRun(runId: string) {
    const run = this.store.getRun(runId);
    const exists =
      run.binding_state === 'bound' &&
      this.store.db.prepare('SELECT 1 FROM teams WHERE id=?').get(run.team_id);
    const team = exists ? this.teams.store.get(run.team_id) : null;
    if (team) this.assertBinding(run, team);
    const conversationRow = this.store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='team_conversations'").get()
      ? this.store.db.prepare("SELECT id,payload_json FROM team_conversations WHERE json_extract(payload_json,'$.run_id')=? LIMIT 1").get(run.id)
      : null;
    const conversation = conversationRow ? JSON.parse(String(conversationRow.payload_json)) as {archived_at?: string|null; deleted_at?:string|null} : null;
    return {
      ...run,
      limits: team?.definition.limits ?? run.limits,
      conversation_id: conversationRow ? String(conversationRow.id) : null,
      conversation_archived: !!conversation?.archived_at,
      conversation_deleted: !!conversation?.deleted_at,
      status: team?.status ?? 'draft',
      team_revision: team?.revision ?? null,
      current_supervisor_member_id:
        team?.definition.supervisor_member_id ?? run.supervisor_member_id,
    };
  }
  /** Single-shot atomic snapshot for a squad run so the UI avoids multi-RPC waterfalls. */
  getRunDetail(runId: string, messageLimit = 80) {
    const run = this.getRun(runId);
    let task: ReturnType<Tasks['get']> | null = null;
    try {
      task = this.tasks.get(run.task_id);
    } catch {
      /* Preserve run readability if an older task record is absent. */
    }
    const exists =
      run.binding_state === 'bound' &&
      Boolean(this.store.db.prepare('SELECT 1 FROM teams WHERE id=?').get(run.team_id));
    if (!exists) {
      return {
        run,
        task,
        execution: null as ReturnType<TeamService['get']> | null,
        jobs: [] as JobRecord[],
        reports: [] as ReturnType<TeamService['store']['reports']>,
        messages: [] as ReturnType<TeamService['messages']>,
      };
    }
    const execution = this.teams.get(run.team_id);
    return {
      run,
      task,
      execution,
      jobs: this.teams.store.jobs(run.team_id),
      reports: this.teams.store.reports(run.team_id),
      messages: this.teams.messages(run.team_id, { after: 0, limit: messageLimit, latest: true }),
    };
  }
  /** Resolves legacy #/p/<project>/team/<teamId> bookmarks into unified squad runs or read-only archives. */
  resolveTeam(teamId: string) {
    const bound = this.store.db.prepare('SELECT id FROM squad_runs WHERE team_id=?').get(teamId);
    if (bound) {
      const run = this.store.getRun(String(bound.id));
      return {
        kind: 'squad_run' as const,
        run_id: run.id,
        project_id: run.project_id,
        squad_id: run.squad_id,
      };
    }
    const team = this.teams.get(teamId);
    let taskTitle: string | null = null;
    try {
      taskTitle = this.tasks.get(team.definition.task_id).title;
    } catch {
      /* Historical task optional */
    }
    return {
      kind: 'legacy_team' as const,
      team_id: team.definition.id,
      project_id: team.definition.project_id,
      task_id: team.definition.task_id,
      task_title: taskTitle,
      team,
      jobs: this.teams.store.jobs(teamId),
      reports: this.teams.store.reports(teamId),
    };
  }
  private requireBoundRun(runId: string) {
    const run = this.store.getRun(runId);
    if (
      run.binding_state !== 'bound' ||
      !this.store.db.prepare('SELECT 1 FROM teams WHERE id=?').get(run.team_id)
    )
      fail('INVALID_REQUEST', 'Squad run has not started yet.');
    const team = this.teams.store.get(run.team_id);
    this.assertBinding(run, team);
    return { run, team };
  }
  async stopRun(runId: string, expectedRevision?: number) {
    const { run, team } = this.requireBoundRun(runId);
    return (await this.teams.ownerInvoke('teams.stop', {
      team_id: run.team_id,
      expected_revision: expectedRevision ?? team.revision,
    })) as TeamRecord;
  }
  async setRunSupervisor(runId: string, expectedRevision: number, memberId: string) {
    const { run } = this.requireBoundRun(runId);
    return (await this.teams.ownerInvoke('teams.set_supervisor', {
      team_id: run.team_id,
      expected_revision: expectedRevision,
      member_id: memberId,
    })) as TeamRecord;
  }
  async updateRunPermissions(input: {
    run_id: string;
    expected_revision: number;
    permission_mode: PermissionMode;
    full_access_confirmed: boolean;
  }) {
    const { run } = this.requireBoundRun(input.run_id);
    if (!this.updatePermissions)
      fail('INTERNAL_ERROR', 'Squad permissions service is unavailable.');
    return this.updatePermissions({
      team_id: run.team_id,
      expected_revision: input.expected_revision,
      permission_mode: input.permission_mode,
      full_access_confirmed: input.full_access_confirmed,
    });
  }
  /** Owner-only observation. Reuse the existing system event stream for invalidation. */
  liveSnapshot(input: z.infer<typeof squadRunProcedures['squads.live.get']>) {
    const runs = this.store.listRuns({project_id: input.project_id, squad_id: input.squad_id}).map((run) => this.getRun(run.id))
      .filter((run) => input.include_finished || !['accepted', 'cancelled'].includes(run.status))
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    return {
      observed_at: new Date().toISOString(),
      total: runs.length,
      offset: input.offset,
      has_more: input.offset + input.limit < runs.length,
      runs: runs.slice(input.offset, input.offset + input.limit).map((run) => {
        const live = run.binding_state === 'bound' ? this.teams.presence(run.team_id) : null;
        return {
          run_id: run.id, squad_id: run.squad_id, squad_name: run.squad_snapshot.name,
          project_id: run.project_id, task_id: run.task_id, team_id: run.team_id,
          title: this.tasks.get(run.task_id).title,
          binding_state: run.binding_state, status: run.status, team_revision: run.team_revision,
          supervisor_member_id: run.current_supervisor_member_id,
          members: live?.members ?? run.members.map((member) => ({
            member_id: member.member_id, agent_profile_id: member.agent_profile_id,
            name: this.profiles.get(member.agent_profile_id).name,
            presence: null, appearance: null, last_activity_at: null,
          })),
        };
      }),
    };
  }
  async ownerInvoke(method: string, p: any): Promise<unknown> {
    let result: unknown;
    let mutation = true;
    switch (method) {
      case 'squads.live.get':
        return this.liveSnapshot(p);
      case 'squads.create':
        result = this.store.create(p);
        break;
      case 'squads.update':
        result = this.store.update(p.squad_id, p.expected_revision, p.definition);
        break;
      case 'squads.archive':
        result = this.store.archive(p.squad_id, p.expected_revision);
        break;
      case 'squads.get':
        return this.store.get(p.squad_id);
      case 'squads.list':
        return this.store.list(p);
      case 'squads.history':
        return this.store.history(p.squad_id, p.limit);
      case 'squads.runs.create': {
        // Preserve retry recognition before checking mutable project/task state.
        const prior = this.store.db.prepare('SELECT 1 FROM squad_runs WHERE id=?').get(p.id);
        if (!prior) {
          if (this.store.db.prepare('SELECT 1 FROM teams WHERE id=?').get('squad-run-' + p.id))
            fail('VERSION_CONFLICT', 'Run execution identity is already occupied.');
          this.assertProject(p.project_id);
          const task = this.tasks.get(p.task_id);
          if (task.project_id !== p.project_id || task.status === 'accepted')
            fail('SCOPE_DENIED', 'Submit squad work to an open task in this project.');
          const request = squadRunCreateSchema.parse(p);
          const squad = this.store.get(request.squad_id);
          if (squad.revision !== request.expected_squad_revision)
            fail('VERSION_CONFLICT', 'Squad changed before task submission.');
          const members = request.members
            .map((member) => {
              const selected = squad.definition.members.find(
                (entry) => entry.id === member.member_id,
              );
              if (!selected) fail('SCOPE_DENIED', 'Run participant is outside this squad.');
              return {
                id: member.member_id,
                agent_profile_id: selected.agent_profile_id,
                role: 'reviewer',
                ...member,
                runtime_options: member.runtime_options ?? selected.runtime_options,
              };
            })
            .map(({ member_id: _memberId, ...member }) => member);
          await this.teams.prepareDefinition(
            teamDefinitionSchema.parse({
              id: 'squad-run-' + request.id,
              name: squad.definition.name,
              project_id: request.project_id,
              task_id: request.task_id,
              goal: request.goal,
              members,
              supervisor_member_id: squad.definition.supervisor_member_id,
              limits: request.limits,
            }),
          );
        }
        result = this.store.createRun(p);
        break;
      }
      case 'squads.runs.get':
        return this.getRun(p.run_id);
      case 'squads.runs.detail':
        return this.getRunDetail(p.run_id, p.message_limit);
      case 'squads.runs.resolve_team':
        return this.resolveTeam(p.team_id);
      case 'squads.runs.list':
        return this.store.listRuns(p).map((run) => this.getRun(run.id));
      case 'squads.runs.start':
        result = await this.startRun(p.run_id, p.expected_team_revision);
        break;
      case 'squads.runs.stop':
        result = await this.stopRun(p.run_id, p.expected_revision);
        break;
      case 'squads.runs.set_supervisor':
        result = await this.setRunSupervisor(p.run_id, p.expected_revision, p.member_id);
        break;
      case 'squads.runs.permissions':
        result = await this.updateRunPermissions(p);
        break;
      case 'squads.runs.contributions':
        return this.contributions(p.run_id);
      case 'squads.taxonomy':
        return this.feedback.taxonomy();
      case 'squads.feedback.record':
        result = await this.feedback.record(p);
        break;
      case 'squads.feedback.revise':
        result = this.feedback.revise(p);
        break;
      case 'squads.feedback.withdraw':
        result = this.feedback.withdraw(p);
        break;
      case 'squads.feedback.get':
        return this.feedback.get(p);
      case 'squads.feedback.history':
        return this.feedback.history(p);
      case 'squads.feedback.list':
        return this.feedback.list(p);
      case 'squads.attributes.get':
        return this.feedback.attributes(p);
      case 'squads.allocation_context.get':
        return this.feedback.context(p);
      case 'squads.preferences.get':
        return this.feedback.preferencesGet(p);
      case 'squads.preferences.set':
        result = this.feedback.preferencesSet(p);
        break;
      case 'squads.conventions.list':
        return this.feedback.conventionsList(p);
      case 'squads.conventions.save':
        result = this.feedback.conventionsSave(p);
        break;
      case 'squads.conventions.archive':
        result = this.feedback.conventionsArchive(p);
        break;
      default:
        mutation = false;
        fail('INVALID_REQUEST', 'Unknown squad procedure.');
    }
    if (mutation)
      this.event(method, {
        squad_id: p.squad_id ?? null,
        run_id: p.run_id ?? null,
        id: p.id ?? null,
      });
    return result;
  }
  private async startRun(runId: string, expectedRevision: number) {
    const run = this.store.getRun(runId);
    this.assertProject(run.project_id);
    const existing = this.store.db.prepare('SELECT 1 FROM teams WHERE id=?').get(run.team_id);
    if (!existing) {
      if (expectedRevision !== 1)
        fail('VERSION_CONFLICT', 'A new execution Team starts at revision 1.');
      const prepared = await this.teams.prepareDefinition(this.store.teamDefinition(runId));
      // The coordinator serializes Owner mutations. Store and binding share a savepoint.
      this.store.db.exec('SAVEPOINT squad_activate');
      try {
        this.teams.store.create(prepared.definition, prepared.snapshots);
        this.store.bindRun(runId, run.team_id);
        this.store.db.exec('RELEASE squad_activate');
      } catch (error) {
        this.store.db.exec('ROLLBACK TO squad_activate');
        this.store.db.exec('RELEASE squad_activate');
        throw error;
      }
    } else {
      // A user-created Team cannot claim a pending squad run's deterministic identity.
      const team = this.teams.store.get(run.team_id);
      this.assertBinding(run, team);
      if (
        run.binding_state !== 'bound' ||
        team.definition.project_id !== run.project_id ||
        team.definition.task_id !== run.task_id
      )
        fail('VERSION_CONFLICT', 'Execution Team identity belongs to another request.');
    }
    const team = this.teams.store.get(run.team_id);
    if (team.status === 'draft') {
      await this.teams.ownerInvoke('teams.start', {
        team_id: run.team_id,
        expected_revision: expectedRevision,
      });
    }
    return this.getRun(runId);
  }
  allocationContext(team: TeamRecord, memberId?: string) {
    const run = this.runForTeam(team.definition.id);
    if (!run) return null;
    // Only the appointed coordinator receives team-wide experience. Workers receive their own.
    const own =
      memberId && memberId !== team.definition.supervisor_member_id ? memberId : undefined;
    const members = team.definition.members
      .filter((member) => !own || member.id === own)
      .map((member) => {
        const profile = this.profiles.get(member.agent_profile_id);
        const override = new InferenceOptionsStore(this.store.db).get(
          'team',
          team.definition.id + '/' + member.id,
        );
        const options = override.revision ? override.options : (member.runtime_options ?? {});
        const runtime = team.profile_snapshots[member.id] as {
          extension_definitions?: Array<{ id: string; definition_hash: string }>;
          catalog_hash?: string;
        };
        const configuration = {
          requested_model: options.model === undefined ? (profile.model ?? null) : options.model,
          model_provider:
            options.model_provider === undefined
              ? (profile.model_provider ?? null)
              : options.model_provider,
          reasoning_effort:
            options.reasoning_effort === undefined
              ? (profile.reasoning_effort ?? null)
              : options.reasoning_effort,
          extensions_hash: extensionExperienceHash(
            runtime.extension_definitions,
            runtime.catalog_hash,
          ),
        };
        const context = this.feedback.context({
          squad_id: run.squad_id,
          project_id: run.project_id,
          member_id: member.id,
          current_configuration_hash: feedbackConfigurationHash(configuration),
        });
        return {
          member_id: member.id,
          ...context,
          items: context.items.slice(0, 7),
          preferences: context.preferences.slice(0, 12),
          conventions: context.conventions.slice(0, 5),
          omitted: {
            attributes: Math.max(0, context.items.length - 7),
            preferences: Math.max(0, context.preferences.length - 12),
            conventions: Math.max(0, context.conventions.length - 5),
          },
        };
      });
    const included: typeof members = [];
    let size = 0;
    for (const member of members) {
      const bytes = JSON.stringify(member).length;
      if (size + bytes > 14000) continue;
      included.push(member);
      size += bytes;
    }
    return {
      squad_id: run.squad_id,
      run_id: run.id,
      scope: 'current_project',
      members: included,
      omitted_member_contexts: members.length - included.length,
      history_is_advisory: true,
      supervisor_appointed_by_owner: true,
    };
  }
  validateAssignment(
    team: TeamRecord,
    job: Pick<JobRecord, 'member_id' | 'kind' | 'responsibilities'>,
  ) {
    const run = this.runForTeam(team.definition.id);
    if (!run) return;
    const responsibilities: Responsibility[] =
      job.kind === 'supervisor'
        ? [{ kind: 'coordination', domain: 'general' }]
        : (job.responsibilities ?? []);
    if (!responsibilities.length)
      fail('INVALID_REQUEST', 'Squad work requires explicit responsibilities (kind and domain).');
    const policies = this.feedback.preferencesGet({
      squad_id: run.squad_id,
      member_id: job.member_id,
      project_id: run.project_id,
    });
    for (const responsibility of responsibilities) {
      if (
        policies.some(
          (policy) =>
            policy.preference === 'forbid' &&
            policy.kind === responsibility.kind &&
            policy.domain === responsibility.domain,
        )
      )
        fail('SCOPE_DENIED', 'The owner excluded this responsibility for this squad member.');
    }
  }
  contributions(runId: string) {
    const run = this.store.getRun(runId);
    const exists =
      run.binding_state === 'bound' &&
      this.store.db.prepare('SELECT 1 FROM teams WHERE id=?').get(run.team_id);
    if (!exists)
      return { run_id: runId, episode_id: run.project_id + '/' + run.task_id, items: [] };
    this.assertBinding(run, this.teams.store.get(run.team_id));
    const grouped = new Map<
      string,
      {
        member_id: string;
        kind: Responsibility['kind'];
        domain: string;
        job_ids: string[];
        session_ids: string[];
        configurations: unknown[];
      }
    >();
    for (const job of this.teams.store.jobs(run.team_id)) {
      if ((job.result as { model_started?: boolean } | null)?.model_started === false) continue;
      if (!['succeeded', 'failed', 'cancelled'].includes(job.status) || !job.session_id) continue;
      const row = this.store.db
        .prepare('SELECT extension_catalog_json FROM agent_sessions WHERE id=?')
        .get(job.session_id);
      if (!row) continue;
      const session = this.sessions.get(job.session_id);
      if (
        !['succeeded', 'failed', 'cancelled'].includes(session.status) ||
        session.project_id !== run.project_id
      )
        continue;
      if (session.result?.model_started === false) continue;
      const member = run.members.find((entry) => entry.member_id === job.member_id);
      if (
        !member ||
        session.agent_profile?.profile_id !== member.agent_profile_id ||
        !job.grant_id ||
        session.grant_id !== job.grant_id
      )
        continue;
      const responsibilities: Responsibility[] =
        job.kind === 'supervisor'
          ? [{ kind: 'coordination', domain: 'general' }]
          : (job.responsibilities ?? []);
      for (const responsibility of responsibilities) {
        const key = canonical([job.member_id, responsibility.kind, responsibility.domain]);
        const item = grouped.get(key) ?? {
          ...responsibility,
          member_id: job.member_id,
          job_ids: [],
          session_ids: [],
          configurations: [],
        };
        item.job_ids.push(job.id);
        item.session_ids.push(session.id);
        item.configurations.push({
          requested_model: session.agent_profile?.model ?? null,
          model_provider: session.agent_profile?.runtime.model_provider ?? null,
          reasoning_effort: session.agent_profile?.runtime.reasoning_effort ?? null,
          profile_revision: session.agent_profile?.profile_revision ?? null,
          extensions_hash: extensionExperienceHash(
            session.extensions?.extensions,
            row.extension_catalog_json
              ? JSON.parse(String(row.extension_catalog_json)).catalog_hash
              : null,
          ),
          confirmed: false,
          actual_model: null,
        });
        grouped.set(key, item);
      }
    }
    return {
      run_id: runId,
      episode_id: run.project_id + '/' + run.task_id,
      items: [...grouped.values()],
      feedback_is_optional: true,
      model_completion_is_test_evidence: false,
    };
  }
  private feedbackTarget(input: FeedbackTargetInput) {
    const run = this.store.getRun(input.run_id);
    if (run.squad_id !== input.squad_id) fail('SCOPE_DENIED', 'Feedback belongs to another squad.');
    const item = this.contributions(input.run_id).items.find(
      (entry) =>
        entry.member_id === input.member_id &&
        entry.kind === input.kind &&
        entry.domain === input.domain,
    );
    if (!item)
      fail('SCOPE_DENIED', 'Feedback requires an actual completed responsibility contribution.');
    const configs = item.configurations;
    const identical = configs.every((config) => canonical(config) === canonical(configs[0]));
    return {
      episode_id: run.project_id + '/' + run.task_id,
      project_id: run.project_id,
      member_id: input.member_id,
      configuration: identical ? configs[0] : { confirmed: false },
      configurations: configs,
      evidence: {
        job_ids: item.job_ids,
        session_ids: item.session_ids,
        assignment_ids: item.job_ids,
      },
    };
  }
}
