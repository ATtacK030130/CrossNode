import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { fail, id } from '../../contracts/src/index.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import {
  teamDefinitionSchema,
  teamJobInputSchema,
  teamActorSchema,
  teamMessageInputSchema,
  teamReportInputSchema,
  teamInterjectionInputSchema,
  teamInterjectionConfirmSchema,
  teamInterjectionAcknowledgeSchema,
  interjectionStatusSchema,
  teamStatusSchema,
  jobStatusSchema,
  teamProcedures,
} from './contracts.ts';
import type {
  TeamDefinition,
  TeamRecord,
  TeamStatus,
  TeamActor,
  TeamJobInput,
  JobRecord,
  JobStatus,
  TeamMessage,
  TeamReport,
  TeamEvent,
  TeamInterjection,
  TeamDelivery,
} from './contracts.ts';

const terminal = new Set<JobStatus>(['succeeded', 'failed', 'cancelled', 'unknown']);
const active = new Set<JobStatus>(['starting', 'running']);
const revisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const reasonSchema = z.string().trim().min(1).max(2000);
type TeamPatch = Partial<
  Pick<
    TeamRecord,
    | 'definition'
    | 'profile_snapshots'
    | 'status'
    | 'supervisor_term'
    | 'review_requested'
    | 'review_job_id'
    | 'attention_reason'
  >
>;

/** Durable domain state only. It never creates grants, runs Agents, or approves operations. */
export class TeamStore {
  resolveMemberScope?: (
    team: TeamRecord,
    member: import('./contracts.ts').TeamMember,
  ) => import('./contracts.ts').TeamScope;
  validateAssignment?: (team: TeamRecord, job: ReturnType<typeof teamJobInputSchema.parse>) => void;
  /** Project-owned effects can outlive a CLI. Never infer completion from process exit alone. */
  executionBlocker?: (job: JobRecord) => string | null;
  readonly db: DatabaseSync;
  private savepoint = 0;
  constructor(db: DatabaseSync, options: { recover?: boolean } = {}) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS teams(
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL,
      definition_json TEXT NOT NULL, profile_snapshots_json TEXT NOT NULL,
      status TEXT NOT NULL, revision INTEGER NOT NULL, supervisor_term INTEGER NOT NULL,
      review_requested INTEGER NOT NULL, review_job_id TEXT, attention_reason TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS team_revisions(
      team_id TEXT NOT NULL, revision INTEGER NOT NULL, record_json TEXT NOT NULL,
      PRIMARY KEY(team_id,revision)
    ); CREATE TABLE IF NOT EXISTS team_jobs(
      id TEXT PRIMARY KEY, team_id TEXT NOT NULL, member_id TEXT NOT NULL,
      kind TEXT NOT NULL, access TEXT NOT NULL, input_json TEXT NOT NULL,
      session_id TEXT UNIQUE, grant_id TEXT UNIQUE, status TEXT NOT NULL,
      cancel_requested INTEGER NOT NULL, created_by_supervisor_term INTEGER NOT NULL,
      owner_reviewed INTEGER NOT NULL, owner_review_note TEXT, result_json TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS team_jobs_queue ON team_jobs(team_id,status,created_at);
    CREATE TABLE IF NOT EXISTS team_messages(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
      team_id TEXT NOT NULL, from_member_id TEXT, to_member_id TEXT, payload_json TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS team_reports(
      id TEXT PRIMARY KEY, team_id TEXT NOT NULL, job_id TEXT NOT NULL, payload_json TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS team_interjections(
      id TEXT PRIMARY KEY, team_id TEXT NOT NULL, member_id TEXT NOT NULL, job_id TEXT NOT NULL,
      supervisor_term INTEGER NOT NULL, status TEXT NOT NULL, payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS team_events(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, team_id TEXT NOT NULL,
      kind TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS team_events_team_sequence ON team_events(team_id,sequence);
    CREATE TABLE IF NOT EXISTS team_intents(
      team_id TEXT NOT NULL, actor_key TEXT NOT NULL, intent_key TEXT NOT NULL,
      request_hash TEXT NOT NULL, result_json TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(team_id,actor_key,intent_key)
    ); CREATE TABLE IF NOT EXISTS team_reviews(
      team_id TEXT NOT NULL, revision INTEGER NOT NULL, accepted INTEGER NOT NULL,
      note TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(team_id,revision)
    ); CREATE TABLE IF NOT EXISTS team_budget_epochs(
      team_id TEXT PRIMARY KEY,epoch INTEGER NOT NULL,baseline_rowid INTEGER NOT NULL
    ); CREATE TABLE IF NOT EXISTS team_budget_carry(
      team_id TEXT NOT NULL,job_id TEXT NOT NULL,PRIMARY KEY(team_id,job_id)
    ); CREATE TABLE IF NOT EXISTS team_approval_continuations(
      original_job_id TEXT PRIMARY KEY,continuation_job_id TEXT UNIQUE NOT NULL,
      receipt_json TEXT NOT NULL,created_at TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS team_job_replacements(
      original_job_id TEXT PRIMARY KEY,replacement_job_id TEXT UNIQUE NOT NULL,created_at TEXT NOT NULL
    );`);
    if (options.recover !== false) this.recover();
  }

  create(input: unknown, profileSnapshots: Record<string, unknown> = {}): TeamRecord {
    const definition = teamDefinitionSchema.parse(input);
    const snapshots = this.snapshots(definition, profileSnapshots);
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM teams WHERE id=?').get(definition.id))
        fail('VERSION_CONFLICT', 'Team ID already exists.');
      const now = new Date().toISOString();
      this.db
        .prepare('INSERT INTO teams VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          definition.id,
          definition.project_id,
          definition.task_id,
          JSON.stringify(definition),
          JSON.stringify(snapshots),
          'draft',
          1,
          1,
          0,
          null,
          null,
          now,
          now,
        );
      this.recordRevision(definition.id);
      this.event(definition.id, 'team.created', {
        revision: 1,
        supervisor_term: 1,
        started: false,
      });
      return this.get(definition.id);
    });
  }
  get(teamId: string): TeamRecord {
    id.parse(teamId);
    const row = this.db.prepare('SELECT * FROM teams WHERE id=?').get(teamId);
    if (!row) fail('NOT_FOUND', 'Team not found.');
    const usage = this.db
      .prepare(
        "SELECT COUNT(*) AS jobs, SUM(kind='supervisor') AS rounds, SUM(status IN ('starting','running')) AS active FROM team_jobs WHERE team_id=?",
      )
      .get(teamId)!;
    const epoch = this.db
      .prepare('SELECT epoch FROM team_budget_epochs WHERE team_id=?')
      .get(teamId);
    const budget = this.db
      .prepare(
        "SELECT COUNT(*) AS jobs,SUM(kind='supervisor') AS rounds FROM team_jobs WHERE team_id=? AND id NOT IN (SELECT continuation_job_id FROM team_approval_continuations) AND id NOT IN (SELECT json_extract(payload_json,'$.delivery_job_id') FROM team_interjections WHERE json_extract(payload_json,'$.delivery_job_id') IS NOT NULL) AND (rowid>COALESCE((SELECT baseline_rowid FROM team_budget_epochs WHERE team_id=?),0) OR id IN (SELECT job_id FROM team_budget_carry WHERE team_id=?))",
      )
      .get(teamId, teamId, teamId)!;
    return {
      latest_review: this.reviews(teamId, 1)[0] ?? null,
      definition: teamDefinitionSchema.parse(JSON.parse(String(row.definition_json))),
      profile_snapshots: JSON.parse(String(row.profile_snapshots_json)),
      revision: Number(row.revision),
      supervisor_term: Number(row.supervisor_term),
      status: teamStatusSchema.parse(row.status),
      review_requested: Boolean(row.review_requested),
      review_job_id: row.review_job_id === null ? null : String(row.review_job_id),
      attention_reason: row.attention_reason === null ? null : String(row.attention_reason),
      usage: {
        jobs: Number(usage.jobs),
        supervisor_rounds: Number(usage.rounds ?? 0),
        active_jobs: Number(usage.active ?? 0),
      },
      budget_usage: {
        epoch: Number(epoch?.epoch ?? 0),
        jobs: Number(budget.jobs),
        supervisor_rounds: Number(budget.rounds ?? 0),
      },
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }
  list(input: { project_id?: string; task_id?: string } = {}): TeamRecord[] {
    const filter = teamProcedures['teams.list'].parse(input);
    const clauses: string[] = [],
      values: string[] = [];
    if (filter.project_id) {
      clauses.push('project_id=?');
      values.push(filter.project_id);
    }
    if (filter.task_id) {
      clauses.push('task_id=?');
      values.push(filter.task_id);
    }
    return this.db
      .prepare(
        'SELECT id FROM teams' +
          (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') +
          ' ORDER BY created_at,id',
      )
      .all(...values)
      .map((row) => this.get(String(row.id)));
  }
  update(
    teamId: string,
    expectedRevision: number,
    input: unknown,
    profileSnapshots?: Record<string, unknown>,
  ): TeamRecord {
    const definition = teamDefinitionSchema.parse(input);
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      if (team.status !== 'draft')
        fail('TEAM_NOT_DRAFT', 'Member and scope configuration can only change before team start.');
      if (
        definition.id !== teamId ||
        definition.project_id !== team.definition.project_id ||
        definition.task_id !== team.definition.task_id
      )
        fail('INVALID_CONFIG', 'Team ID, project and task cannot change.');
      if (this.jobs(teamId).length)
        fail(
          'TEAM_NOT_DRAFT',
          'Clear planning jobs by creating a new draft; queued job assumptions are immutable.',
        );
      const snapshots = this.snapshots(definition, profileSnapshots ?? team.profile_snapshots);
      if (
        canonical(team.definition) === canonical(definition) &&
        canonical(team.profile_snapshots) === canonical(snapshots)
      )
        return team;
      return this.bump(
        team,
        {
          definition,
          profile_snapshots: snapshots,
          supervisor_term:
            team.supervisor_term +
            Number(definition.supervisor_member_id !== team.definition.supervisor_member_id),
        },
        'team.updated',
        {},
      );
    });
  }
  start(teamId: string, expectedRevision: number): TeamRecord {
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      if (team.status !== 'draft') fail('INVALID_REQUEST', 'Only a draft team can be started.');
      return this.bump(team, { status: 'running', attention_reason: null }, 'team.started', {});
    });
  }
  pause(teamId: string, expectedRevision: number): TeamRecord {
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      if (team.status === 'paused') return team;
      if (team.status !== 'running') fail('INVALID_REQUEST', 'Only a running team can be paused.');
      return this.bump(team, { status: 'paused' }, 'team.paused', {
        active_jobs_interrupted: false,
      });
    });
  }
  /** Stop this response batch without closing the durable conversation. */
  stopReply(teamId: string, expectedRevision: number): TeamRecord {
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      const unfinished = this.db.prepare(
        "SELECT 1 FROM team_jobs WHERE team_id=? AND status IN ('queued','starting','running') LIMIT 1",
      ).get(teamId) ?? this.db.prepare(`SELECT 1 FROM team_interjections
        WHERE team_id=? AND status<>'cancelled' AND json_extract(payload_json,'$.reported_at') IS NULL LIMIT 1`).get(teamId);
      if (!unfinished && (['draft', 'accepted', 'cancelled'].includes(team.status) ||
        (team.status === 'paused' && team.attention_reason === 'OWNER_STOPPED_REPLY'))) return team;
      const now = new Date().toISOString();
      this.db.prepare(
        "UPDATE team_jobs SET status='cancelled',cancel_requested=1,result_json=?,updated_at=? WHERE team_id=? AND status='queued'",
      ).run(JSON.stringify({ reason: 'owner_stopped_reply', submitted: false }), now, teamId);
      this.db.prepare(
        "UPDATE team_jobs SET cancel_requested=1,updated_at=? WHERE team_id=? AND status IN ('starting','running')",
      ).run(now, teamId);
      // Withdraw unfinished inputs together with their response jobs. A later
      // user message must not replay an insertion from the stopped batch.
      this.withdrawUnfinishedInterjections(teamId, now);
      return this.bump(team, {
        status: 'paused', attention_reason: 'OWNER_STOPPED_REPLY',
        review_requested: false, review_job_id: null,
      }, 'team.reply_stopped', { active_jobs_require_runtime_confirmation: true });
    });
  }
  permissionsChanged(teamId: string, expectedRevision: number, summary: unknown): TeamRecord {
    return this.transaction(() =>
      this.bump(this.expected(teamId, expectedRevision), {}, 'team.permissions_changed', summary),
    );
  }
  suspendForShutdown(teamId: string): TeamRecord {
    return this.transaction(() => {
      const team = this.get(teamId);
      return team.status === 'running'
        ? this.bump(
            team,
            { status: 'paused', attention_reason: 'WORKBENCH_CLOSED' },
            'team.suspended',
            { reason: 'workbench_closed' },
          )
        : team;
    });
  }
  resume(teamId: string, expectedRevision: number): TeamRecord {
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      if (!['paused', 'needs_attention', 'changes_requested'].includes(team.status))
        fail('INVALID_REQUEST', 'This team is not resumable.');
      return this.bump(
        team,
        { status: 'running', attention_reason: null, review_requested: false, review_job_id: null },
        'team.resumed',
        { unknown_jobs_replayed: false },
      );
    });
  }
  cancel(teamId: string, expectedRevision: number): TeamRecord {
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      if (team.status === 'cancelled') return team;
      if (team.status === 'accepted') fail('TEAM_CLOSED', 'An accepted team cannot be cancelled.');
      const now = new Date().toISOString();
      this.db
        .prepare(
          "UPDATE team_jobs SET status='cancelled',cancel_requested=1,result_json=?,updated_at=? WHERE team_id=? AND status='queued'",
        )
        .run(JSON.stringify({ reason: 'team_cancelled', submitted: false }), now, teamId);
      this.db
        .prepare(
          "UPDATE team_jobs SET cancel_requested=1,updated_at=? WHERE team_id=? AND status IN ('starting','running')",
        )
        .run(now, teamId);
      this.withdrawUnfinishedInterjections(teamId, now);
      return this.bump(
        team,
        { status: 'cancelled', review_requested: false, review_job_id: null },
        'team.cancelled',
        { active_jobs_require_runtime_confirmation: true },
      );
    });
  }
  private withdrawUnfinishedInterjections(teamId: string, now: string) {
    this.db.prepare(`UPDATE team_interjections SET status='cancelled',updated_at=?,
      payload_json=json_set(payload_json,'$.status','cancelled','$.updated_at',?,
        '$.confirmation_note',COALESCE(json_extract(payload_json,'$.confirmation_note'),
          'Cancelled by the owner when stopping the reply.'))
      WHERE team_id=? AND status<>'cancelled'
        AND json_extract(payload_json,'$.reported_at') IS NULL`).run(now, now, teamId);
  }
  setSupervisor(teamId: string, expectedRevision: number, memberId: string): TeamRecord {
    id.parse(memberId);
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      this.mutable(team);
      if (team.status === 'review_required')
        fail('INVALID_REQUEST', 'Review or return submitted work before changing the supervisor.');
      this.member(team, memberId);
      if (memberId === team.definition.supervisor_member_id) return team;
      const nextTerm = team.supervisor_term + 1;
      const now = new Date().toISOString();
      this.db
        .prepare(
          "UPDATE team_jobs SET status='cancelled',cancel_requested=1,result_json=?,updated_at=? WHERE team_id=? AND kind='supervisor' AND status='queued'",
        )
        .run(
          JSON.stringify({ reason: 'supervisor_term_superseded', submitted: false }),
          now,
          teamId,
        );
      this.db
        .prepare(
          "UPDATE team_jobs SET cancel_requested=1,updated_at=? WHERE team_id=? AND kind='supervisor' AND status IN ('starting','running')",
        )
        .run(now, teamId);
      return this.bump(
        team,
        {
          definition: { ...team.definition, supervisor_member_id: memberId },
          supervisor_term: nextTerm,
          review_requested: false,
          review_job_id: null,
        },
        'team.supervisor_changed',
        {
          previous_member_id: team.definition.supervisor_member_id,
          member_id: memberId,
          supervisor_term: nextTerm,
        },
      );
    });
  }

  /** Only the conversation provenance migration calls this; explicit owner limits are retained by its caller. */
  migrateConversationLimits(teamId: string, expectedRevision: number, limits: TeamDefinition['limits']): TeamRecord {
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      const definition = teamDefinitionSchema.parse({...team.definition, limits});
      if (canonical(definition.limits) === canonical(team.definition.limits)) return team;
      return this.bump(team, {definition}, 'team.limits_changed', {previous: team.definition.limits, limits: definition.limits, source: 'conversation_default_migration'});
    });
  }

  enqueue(
    teamId: string,
    expectedRevision: number,
    input: unknown,
    actorInput: TeamActor,
    intentKey: string,
  ): JobRecord {
    const job = teamJobInputSchema.parse(input),
      actor = teamActorSchema.parse(actorInput);
    return this.intent(teamId, expectedRevision, 'enqueue', job, actor, intentKey, (team) => {
      // Domain replay has already been recognized. New owner policies may block
      // new work, but must not rewrite the receipt for an accepted old intent.
      this.validateAssignment?.(team, job);
      if (actor.type !== 'owner' && team.status !== 'running')
        fail('TEAM_NOT_RUNNING', 'Agent scheduling requires a running team.');
      if (actor.type === 'agent') this.supervisor(team, actor);
      if (
        actor.type === 'scheduler' &&
        (job.kind !== 'supervisor' || job.member_id !== team.definition.supervisor_member_id)
      )
        fail('SCOPE_DENIED', 'The internal scheduler can only enqueue the current supervisor.');
      if (actor.type !== 'scheduler' && job.observed_job_ids.length)
        fail('SCOPE_DENIED', 'Only the internal scheduler records observed terminal jobs.');
      if (team.status === 'review_required')
        fail('INVALID_REQUEST', 'Return submitted work before adding jobs.');
      const member = this.member(team, job.member_id);
      const scope = this.resolveMemberScope?.(team, member) ?? member.scope;
      if (
        job.kind === 'supervisor' &&
        job.member_id !== team.definition.supervisor_member_id
      )
        fail(
          'SCOPE_DENIED',
          'Supervisor jobs must target the current supervisor.',
        );
      if (
        job.access === 'write' &&
        !scope.modes.some((mode) => mode === 'edit' || mode === 'execute')
      )
        fail('SCOPE_DENIED', 'This member has no owner-approved write-capable scope.');
      if (job.access === 'execute' && !scope.modes.includes('execute'))
        fail('SCOPE_DENIED', 'This member has no owner-approved command execution scope.');
      if (
        (team.definition.limits.max_jobs !== null && team.budget_usage.jobs >= team.definition.limits.max_jobs) ||
        (job.kind === 'supervisor' && team.definition.limits.max_supervisor_rounds !== null &&
          team.budget_usage.supervisor_rounds >= team.definition.limits.max_supervisor_rounds)
      )
        fail(
          'TEAM_BUDGET_EXHAUSTED',
          'The owner-approved job or supervisor-round budget is exhausted.',
        );
      if (this.db.prepare('SELECT 1 FROM team_jobs WHERE id=?').get(job.id))
        fail('VERSION_CONFLICT', 'Job IDs cannot be reused.');
      for (const dependencyId of job.depends_on) {
        if (dependencyId === job.id) fail('INVALID_REQUEST', 'A job cannot depend on itself.');
        const dependency = this.getJob(dependencyId);
        if (dependency.team_id !== teamId)
          fail('SCOPE_DENIED', 'Dependencies must be existing jobs in this team.');
      }
      for (const observedId of job.observed_job_ids) {
        const observed = this.getJob(observedId);
        if (
          observed.team_id !== teamId ||
          observed.kind !== 'work' ||
          !terminal.has(observed.status)
        )
          fail('INVALID_REQUEST', 'Observed jobs must be terminal work in this team.');
      }
      if (job.supersedes_job_id) {
        const original = this.getJob(job.supersedes_job_id);
        if (original.team_id !== teamId || original.kind !== job.kind)
          fail('SCOPE_DENIED', 'Replacement work must belong to the same team and job kind.');
        if (!['failed', 'cancelled'].includes(original.status) || this.executionBlocker?.(original))
          fail('TEAM_UNRESOLVED', 'Only failed or cancelled work with resolved effects can be replaced.');
        if (this.effectiveJobId(original.id) !== original.id)
          fail('VERSION_CONFLICT', 'This work already has a continuation or replacement.');
        const visited = new Set<string>();
        const dependsOnOriginal = (dependencyId: string): boolean => {
          const current = this.effectiveJobId(dependencyId);
          if (current === original.id) return true;
          if (visited.has(current)) return false;
          visited.add(current);
          return this.getJob(current).depends_on.some(dependsOnOriginal);
        };
        if (job.depends_on.some(dependsOnOriginal))
          fail('INVALID_REQUEST', 'Replacement dependencies would create a cycle.');
      }
      if (
        job.kind === 'supervisor' &&
        actor.type !== 'owner' &&
        this.jobs(teamId).some(
          (entry) => entry.kind === 'supervisor' && !terminal.has(entry.status),
        )
      )
        fail('BUSY', 'A supervisor round is already queued or active.');
      const now = new Date().toISOString();
      this.db
        .prepare('INSERT INTO team_jobs VALUES(?,?,?,?,?,?,NULL,NULL,?,0,?,0,NULL,NULL,?,?)')
        .run(
          job.id,
          teamId,
          job.member_id,
          job.kind,
          job.access,
          JSON.stringify(job),
          'queued',
          team.supervisor_term,
          now,
          now,
        );
      if (job.supersedes_job_id)
        this.db.prepare('INSERT INTO team_job_replacements VALUES(?,?,?)')
          .run(job.supersedes_job_id, job.id, now);
      this.bump(team, { review_requested: false, review_job_id: null }, 'job.queued', {
        job_id: job.id,
        member_id: job.member_id,
        kind: job.kind,
        access: job.access,
        depends_on: job.depends_on,
        supervisor_term: team.supervisor_term,
        ...(actor.type === 'agent' ? { assigned_by: { member_id: actor.member_id, job_id: actor.job_id } } : {}),
      });
      return this.getJob(job.id);
    });
  }
  getJob(jobId: string): JobRecord {
    id.parse(jobId);
    const row = this.db.prepare('SELECT * FROM team_jobs WHERE id=?').get(jobId);
    if (!row) fail('NOT_FOUND', 'Team job not found.');
    return {
      ...teamJobInputSchema.parse(JSON.parse(String(row.input_json))),
      team_id: String(row.team_id),
      session_id: row.session_id === null ? null : String(row.session_id),
      grant_id: row.grant_id === null ? null : String(row.grant_id),
      status: jobStatusSchema.parse(row.status),
      cancel_requested: Boolean(row.cancel_requested),
      created_by_supervisor_term: Number(row.created_by_supervisor_term),
      owner_reviewed: Boolean(row.owner_reviewed),
      owner_review_note: row.owner_review_note === null ? null : String(row.owner_review_note),
      result: row.result_json === null ? null : JSON.parse(String(row.result_json)),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }
  jobs(teamId: string): JobRecord[] {
    this.get(teamId);
    return this.db
      .prepare('SELECT id FROM team_jobs WHERE team_id=? ORDER BY created_at,rowid')
      .all(teamId)
      .map((row) => this.getJob(String(row.id)));
  }
  /** Queue ownership is acquired before grant creation or model submission. */
  claim(teamId: string, jobId: string, sessionId?: string): JobRecord | null {
    if (sessionId !== undefined) id.parse(sessionId);
    return this.transaction(() => {
      const team = this.get(teamId),
        job = this.getJob(jobId);
      if (job.team_id !== teamId) fail('SCOPE_DENIED', 'Job belongs to a different team.');
      if (
        team.status !== 'running' ||
        job.status !== 'queued' ||
        (job.kind === 'supervisor' && job.created_by_supervisor_term !== team.supervisor_term)
      )
        return null;
      if (job.depends_on.some((dependencyId) => !this.dependencySatisfied(dependencyId)))
        return null;
      const delivery = this.db
        .prepare(
          "SELECT job_id FROM team_interjections WHERE json_extract(payload_json,'$.delivery_job_id')=?",
        )
        .get(job.id);
      if (delivery && delivery.job_id) {
        const original = this.getJob(String(delivery.job_id));
        if (active.has(original.status) || original.status === 'unknown') return null;
      }
      if (team.definition.limits.max_concurrent !== null && team.usage.active_jobs >= team.definition.limits.max_concurrent) return null;
      if (
        this.db
          .prepare(
            "SELECT 1 FROM team_jobs WHERE team_id=? AND member_id=? AND status IN ('starting','running')",
          )
          .get(teamId, job.member_id)
      )
        return null;
      if (job.session_id && sessionId && job.session_id !== sessionId)
        fail('VERSION_CONFLICT', 'A deferred job must keep its allocated session ID.');
      const selectedSession = job.session_id ?? sessionId ?? null;
      this.assertSessionAvailable(jobId, selectedSession, null);
      this.db
        .prepare(
          "UPDATE team_jobs SET status='starting',session_id=?,updated_at=? WHERE id=? AND status='queued'",
        )
        .run(selectedSession, new Date().toISOString(), jobId);
      this.bump(team, {}, 'job.starting', {
        job_id: jobId,
        member_id: job.member_id,
        session_id: selectedSession,
      });
      return this.getJob(jobId);
    });
  }
  bindSession(jobId: string, sessionId: string, grantId?: string): JobRecord {
    id.parse(sessionId);
    if (grantId !== undefined) id.parse(grantId);
    return this.transaction(() => {
      const job = this.getJob(jobId),
        team = this.get(job.team_id);
      if (
        job.status === 'running' &&
        job.session_id === sessionId &&
        job.grant_id === (grantId ?? null)
      )
        return job;
      if (job.status !== 'starting')
        fail('VERSION_CONFLICT', 'Only an owned starting job can bind a runtime session.');
      if (job.session_id && job.session_id !== sessionId)
        fail('VERSION_CONFLICT', 'The job already owns another session ID.');
      this.assertSessionAvailable(jobId, sessionId, grantId ?? null);
      this.db
        .prepare(
          "UPDATE team_jobs SET status='running',session_id=?,grant_id=?,updated_at=? WHERE id=?",
        )
        .run(sessionId, grantId ?? null, new Date().toISOString(), jobId);
      this.bump(team, {}, 'job.running', {
        job_id: jobId,
        member_id: job.member_id,
        session_id: sessionId,
      });
      const delivery = this.db.prepare("SELECT id FROM team_interjections WHERE json_extract(payload_json,'$.delivery_job_id')=?").get(jobId);
      if (delivery) this.recordInterjectionDelivery(String(delivery.id), {status: 'accepted', delivery: 'next_turn', reason: 'RESPONSE_STARTED'});
      return this.getJob(jobId);
    });
  }
  releaseClaim(jobId: string, reason: string): JobRecord {
    const note = reasonSchema.parse(reason);
    return this.transaction(() => {
      const job = this.getJob(jobId),
        team = this.get(job.team_id);
      if (job.status !== 'starting' || job.grant_id !== null)
        fail('STATE_UNKNOWN', 'Only an unsubmitted, unbound starting job can be released.');
      const cancelled =
        team.status === 'cancelled' ||
        job.cancel_requested ||
        (job.kind === 'supervisor' && job.created_by_supervisor_term !== team.supervisor_term);
      this.db
        .prepare('UPDATE team_jobs SET status=?,updated_at=? WHERE id=?')
        .run(cancelled ? 'cancelled' : 'queued', new Date().toISOString(), jobId);
      this.bump(team, {}, 'job.claim_released', {
        job_id: jobId,
        reason: note,
        model_submitted: false,
        session_id_retained: job.session_id,
      });
      return this.getJob(jobId);
    });
  }
  finishJob(
    jobId: string,
    outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown',
    result: unknown = null,
  ): JobRecord {
    z.enum(['succeeded', 'failed', 'cancelled', 'unknown']).parse(outcome);
    const resultJson = this.json(result);
    return this.transaction(() => {
      const job = this.getJob(jobId),
        team = this.get(job.team_id);
      if (terminal.has(job.status)) {
        if (job.status === outcome && canonical(job.result) === canonical(result)) return job;
        fail('VERSION_CONFLICT', 'A recorded job outcome cannot be overwritten.');
      }
      if (!active.has(job.status))
        fail('INVALID_REQUEST', 'Only a starting or running job can finish.');
      this.db
        .prepare('UPDATE team_jobs SET status=?,result_json=?,updated_at=? WHERE id=?')
        .run(outcome, resultJson, new Date().toISOString(), jobId);
      const patch: TeamPatch =
        outcome === 'unknown' && !['cancelled', 'accepted'].includes(team.status)
          ? {
              status: 'needs_attention',
              attention_reason: 'A job has an unknown external outcome.',
              review_requested: false,
              review_job_id: null,
            }
          : {};
      this.bump(team, patch, 'job.' + outcome, {
        job_id: jobId,
        member_id: job.member_id,
        session_id: job.session_id,
        test_evidence_inferred: false,
      });
      this.maybeReview(job.team_id);
      return this.getJob(jobId);
    });
  }
  needsAttention(teamId: string, reason: string): TeamRecord {
    const note = reasonSchema.parse(reason);
    return this.transaction(() => {
      const team = this.get(teamId);
      if (
        ['accepted', 'cancelled'].includes(team.status) ||
        (team.status === 'needs_attention' && team.attention_reason === note)
      )
        return team;
      return this.bump(
        team,
        { status: 'needs_attention', attention_reason: note },
        'team.needs_attention',
        { reason: note },
      );
    });
  }
  cancelJob(
    teamId: string,
    expectedRevision: number,
    jobId: string,
    actorInput: TeamActor,
    intentKey: string,
    reason = 'Owner requested cancellation',
  ): JobRecord {
    const note = reasonSchema.parse(reason),
      actor = teamActorSchema.parse(actorInput);
    id.parse(jobId);
    return this.intent(
      teamId,
      expectedRevision,
      'cancel_job',
      { job_id: jobId, reason: note },
      actor,
      intentKey,
      (team) => {
        if (actor.type === 'scheduler')
          fail('SCOPE_DENIED', 'The scheduler does not issue delegation cancellations.');
        if (actor.type === 'agent') this.supervisor(team, actor);
        const job = this.getJob(jobId);
        if (job.team_id !== teamId) fail('SCOPE_DENIED', 'Job belongs to another team.');
        if (terminal.has(job.status)) return job;
        this.db
          .prepare(
            'UPDATE team_jobs SET cancel_requested=1,status=?,result_json=?,updated_at=? WHERE id=?',
          )
          .run(
            job.status === 'queued' ? 'cancelled' : job.status,
            job.status === 'queued'
              ? JSON.stringify({ reason: note, submitted: false })
              : this.json(job.result),
            new Date().toISOString(),
            jobId,
          );
        this.bump(team, {}, 'job.cancellation_requested', {
          job_id: jobId,
          reason: note,
          runtime_confirmation_required: active.has(job.status),
        });
        return this.getJob(jobId);
      },
    );
  }

  /** Preserve the existing enqueue receipt key while recording the user's conversation atomically. */
  send(
    teamId: string,
    expectedRevision: number,
    jobId: string,
    text: string,
    intentKey: string,
  ): JobRecord {
    id.parse(jobId);
    z.string().trim().min(1).max(50000).parse(text);
    return this.transaction(() => {
      const team = this.get(teamId);
      const receipt = this.db
        .prepare(
          'SELECT result_json FROM team_intents WHERE team_id=? AND actor_key=? AND intent_key=?',
        )
        .get(teamId, 'owner', intentKey);
      const previous = receipt ? (JSON.parse(String(receipt.result_json)) as JobRecord) : null;
      const memberId = previous?.member_id ?? team.definition.supervisor_member_id;
      if (!receipt) {
        this.assertRevision(team, expectedRevision);
        const baseline = this.db
          .prepare('SELECT COALESCE(MAX(rowid),0) AS id FROM team_jobs WHERE team_id=?')
          .get(teamId)!;
        this.db
          .prepare(
            'INSERT INTO team_budget_epochs VALUES(?,1,?) ON CONFLICT(team_id) DO UPDATE SET epoch=epoch+1,baseline_rowid=excluded.baseline_rowid',
          )
          .run(teamId, Number(baseline.id));
        this.db.prepare('DELETE FROM team_budget_carry WHERE team_id=?').run(teamId);
        this.db
          .prepare(
            "INSERT INTO team_budget_carry SELECT team_id,id FROM team_jobs WHERE team_id=? AND status IN ('queued','starting','running','unknown')",
          )
          .run(teamId);
        this.db
          .prepare('UPDATE teams SET review_requested=0,review_job_id=NULL WHERE id=?')
          .run(teamId);
      }
      // Reopening belongs to this new intent; an exact replay must not reopen accepted work.
      // Keep the original revision for enqueue's durable receipt, within the same transaction.
      const ownerResumableAttention =
        team.status === 'needs_attention' &&
        [
          'TEAM_COORDINATION_BUDGET_EXHAUSTED',
          'SUPERVISOR_ENQUEUE_REJECTED:TEAM_BUDGET_EXHAUSTED',
          'SUPERVISOR_ROUND_NEEDS_OWNER_REVIEW',
          // A new owner message retries the current binding; dispatch still validates it.
          'VALIDATION_REJECTED:TEAM_PROFILE_CHANGED',
          'LAUNCH_REJECTED:TEAM_PROFILE_CHANGED',
        ].includes(team.attention_reason ?? '');
      const reopen =
        !receipt &&
        (['review_required', 'accepted', 'changes_requested', 'cancelled', 'paused'].includes(team.status) ||
          ownerResumableAttention);
      if (reopen) {
        this.assertRevision(team, expectedRevision);
        this.db
          .prepare(
            'UPDATE teams SET status=?,review_requested=0,review_job_id=NULL,attention_reason=? WHERE id=?',
          )
          .run('running', null, teamId);
      }
      const currentMember = this.member(team, memberId);
      const currentScope = this.resolveMemberScope?.(team, currentMember) ?? currentMember.scope;
      const result = this.enqueue(
        teamId,
        expectedRevision,
        {
          id: jobId,
          member_id: memberId,
          title: 'User follow-up',
          prompt: text,
          access: previous?.access ?? (currentScope.modes.includes('edit') ? 'write' : currentScope.modes.includes('execute') ? 'execute' : 'read'),
          kind: 'supervisor',
          depends_on: [],
        },
        { type: 'owner' },
        intentKey,
      );
      if (!receipt)
        this.event(teamId, 'team.owner_budget_renewed', {
          job_id: jobId,
          budget_usage: this.get(teamId).budget_usage,
        });
      if (reopen)
        this.event(teamId, 'team.conversation_reopened', {
          previous_status: team.status,
          job_id: jobId,
        });
      const messageId = 'owner-followup-' + hash(teamId + ':' + jobId).slice(7, 47);
      if (!this.db.prepare('SELECT 1 FROM team_messages WHERE id=?').get(messageId)) {
        const payload: Omit<TeamMessage, 'sequence'> = {
          id: messageId,
          team_id: teamId,
          from_member_id: null,
          to_member_id: memberId,
          job_id: jobId,
          text,
          source: 'owner',
          supervisor_term: result.created_by_supervisor_term,
          created_at: result.created_at,
        };
        const inserted = this.db
          .prepare(
            'INSERT INTO team_messages(id,team_id,from_member_id,to_member_id,payload_json) VALUES(?,?,?,?,?)',
          )
          .run(messageId, teamId, null, memberId, this.json(payload));
        this.bump(this.get(teamId), {}, 'team.message', {
          message_id: messageId,
          from_member_id: null,
          to_member_id: memberId,
          sequence: Number(inserted.lastInsertRowid),
        });
      }
      return result;
    });
  }
  postMessage(
    teamId: string,
    expectedRevision: number,
    input: unknown,
    actorInput: TeamActor,
    intentKey: string,
  ): TeamMessage {
    const message = teamMessageInputSchema.parse(input),
      actor = teamActorSchema.parse(actorInput);
    return this.intent(
      teamId,
      expectedRevision,
      'post_message',
      message,
      actor,
      intentKey,
      (team) => {
        if (actor.type === 'scheduler')
          fail('SCOPE_DENIED', 'Scheduler messages are not Agent communication.');
        if (message.to_member_id) this.member(team, message.to_member_id);
        if (message.job_id) {
          const job = this.getJob(message.job_id);
          if (job.team_id !== teamId || (actor.type === 'agent' && job.id !== actor.job_id))
            fail('SCOPE_DENIED', "A message can only attach the sender's own team job.");
        }
        if (this.db.prepare('SELECT 1 FROM team_messages WHERE id=?').get(message.id))
          fail('VERSION_CONFLICT', 'Message ID already exists.');
        const payload = {
          id: message.id,
          team_id: teamId,
          from_member_id: actor.type === 'agent' ? actor.member_id : null,
          to_member_id: message.to_member_id ?? null,
          job_id: message.job_id ?? (actor.type === 'agent' ? actor.job_id : null),
          text: message.text,
          source: actor.type,
          supervisor_term: actor.type === 'agent' ? actor.supervisor_term : team.supervisor_term,
          created_at: new Date().toISOString(),
        };
        const inserted = this.db
          .prepare(
            'INSERT INTO team_messages(id,team_id,from_member_id,to_member_id,payload_json) VALUES(?,?,?,?,?)',
          )
          .run(
            message.id,
            teamId,
            payload.from_member_id,
            payload.to_member_id,
            JSON.stringify(payload),
          );
        const record = { ...payload, sequence: Number(inserted.lastInsertRowid) } as TeamMessage;
        this.bump(team, {}, 'team.message', {
          message_id: message.id,
          from_member_id: record.from_member_id,
          to_member_id: record.to_member_id,
          sequence: record.sequence,
        });
        return record;
      },
    );
  }
  interject(
    teamId: string,
    expectedRevision: number,
    input: unknown,
    actorInput: TeamActor,
    intentKey: string,
    options: { defer_delivery?: boolean } = {},
  ): TeamInterjection {
    const request = teamInterjectionInputSchema.parse(input),
      actor = teamActorSchema.parse(actorInput);
    return this.intent(teamId, expectedRevision, 'interject', request, actor, intentKey, (team) => {
      if (actor.type !== 'owner')
        fail('SCOPE_DENIED', 'Only the owner can submit a user interjection.');
      if (!['running', 'paused', 'needs_attention', 'changes_requested'].includes(team.status))
        fail('TEAM_NOT_RUNNING', 'Start or return this team before sending an interjection.');
      this.member(team, request.member_id);
      const original = request.job_id ? this.getJob(request.job_id) : null;
      if (original && (original.team_id !== teamId || original.member_id !== request.member_id))
        fail('SCOPE_DENIED', 'The target job does not belong to this member and team.');
      if (request.mode === 'interrupt' && (!original || terminal.has(original.status)))
        fail('VERSION_CONFLICT', 'Interrupt requires the member current queued or active job.');
      if (this.db.prepare('SELECT 1 FROM team_interjections WHERE id=?').get(request.id))
        fail('VERSION_CONFLICT', 'Interjection IDs cannot be reused.');
      const now = new Date().toISOString();
      if (request.mode === 'interrupt' && original) {
        this.cancelJob(
          teamId,
          this.get(teamId).revision,
          original.id,
          actor,
          'interrupt-' + hash(request.id).slice(7, 47),
          'User interrupted member: ' + request.id,
        );
      }
      const record: TeamInterjection = {
        ...request,
        job_id: original?.id ?? null,
        team_id: teamId,
        delivery_job_id: null,
        supervisor_member_id: team.definition.supervisor_member_id,
        supervisor_term: team.supervisor_term,
        status: 'pending',
        stop_status:
          request.mode === 'interrupt'
            ? original?.status === 'queued'
              ? 'stopped'
              : 'requested'
            : 'not_requested',
        confirmation_note: null,
        confirmed_at: null,
        reported_at: null,
        report_id: null,
        supervisor_notified_at: now,
        notification_seen_at: null,
        supervisor_acknowledged_at: null,
        acknowledged_by_member_id: null,
        created_at: now,
        updated_at: now,
      };
      this.db
        .prepare(
          'INSERT INTO team_interjections(id,team_id,member_id,job_id,supervisor_term,status,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
        )
        .run(
          record.id,
          teamId,
          record.member_id,
          record.job_id ?? '',
          record.supervisor_term,
          record.status,
          this.json(record),
          now,
          now,
        );
      this.postMessage(
        teamId,
        this.get(teamId).revision,
        {
          id: 'interjection-user-' + hash(request.id).slice(7, 47),
          to_member_id: request.member_id,
          ...(original ? { job_id: original.id } : {}),
          text: request.text,
        },
        actor,
        'interjection-message-' + hash(request.id).slice(7, 47),
      );
      this.interjectionNotice(
        team,
        record,
        'created',
        request.mode === 'interrupt'
          ? 'The user requested an interruption of ' +
              request.member_id +
              '; the execution node must confirm that work has stopped. Message: ' +
              request.text
          : 'The user sent additional information to ' + request.member_id + '. Message: ' + request.text,
      );
      this.bump(this.get(teamId), {}, 'interjection.created', {
        interjection_id: record.id,
        member_id: record.member_id,
        job_id: record.job_id,
        delivery_job_id: null,
        mode: record.mode,
        supervisor_member_id: record.supervisor_member_id,
        supervisor_term: record.supervisor_term,
      });
      return options.defer_delivery ? this.getInterjection(record.id) : this.ensureInterjectionResponse(record.id);
    });
  }
  /** Fallback runs only after a definite lack of native delivery; user input is not an automatic-job budget. */
  ensureInterjectionResponse(interjectionId: string): TeamInterjection {
    return this.transaction(() => {
      const entry = this.getInterjection(interjectionId);
      if (entry.status === 'cancelled') return entry;
      if (entry.delivery_job_id || entry.delivery?.status === 'accepted' || entry.delivery?.status === 'unknown') return entry;
      const team = this.get(entry.team_id);
      if (team.status === 'cancelled') return entry;
      this.mutable(team);
      const member = this.member(team, entry.member_id);
      const scope = this.resolveMemberScope?.(team, member) ?? member.scope;
      const original = entry.job_id ? this.getJob(entry.job_id) : null;
      const input = teamJobInputSchema.parse({
        id: 'interjection-job-' + hash(entry.team_id + ':' + entry.id).slice(7, 47),
        member_id: entry.member_id, title: 'Respond to user message', kind: 'work',
        access: scope.modes.includes('edit') ? 'write' : scope.modes.includes('execute') ? 'execute' : 'read',
        responsibilities: original?.responsibilities?.length ? original.responsibilities : [{kind: entry.member_id === team.definition.supervisor_member_id ? 'coordination' : 'analysis', domain: 'general'}],
        ...(original?.allocation_reason ? {allocation_reason: original.allocation_reason} : {}),
        prompt: 'Respond to the following user follow-up within your current authorization. Do not replay interrupted operations or operations with unknown outcomes. Coordinate further work as needed. User input (' + entry.id + '):\n' + entry.text,
      });
      const now = new Date().toISOString();
      this.db.prepare('INSERT INTO team_jobs VALUES(?,?,?,?,?,?,NULL,NULL,?,0,?,0,NULL,NULL,?,?)')
        .run(input.id, entry.team_id, input.member_id, input.kind, input.access, this.json(input), 'queued', team.supervisor_term, now, now);
      this.saveInterjection({...entry, delivery_job_id: input.id, delivery: {status: 'pending', delivery: 'next_turn', reason: 'QUEUED_RESPONSE'}, updated_at: now});
      this.bump(team, {review_requested: false, review_job_id: null}, 'job.queued', {job_id: input.id, member_id: input.member_id, interjection_id: entry.id, owner_response: true});
      return this.getInterjection(entry.id);
    });
  }
  recordInterjectionDelivery(interjectionId: string, delivery: TeamDelivery): TeamInterjection {
    return this.transaction(() => {
      const entry = this.getInterjection(interjectionId);
      if (entry.status === 'cancelled' || this.get(entry.team_id).status === 'cancelled') return entry;
      if (entry.delivery?.status === 'accepted') return entry;
      if (entry.delivery && canonical(entry.delivery) === canonical(delivery)) return entry;
      const now = new Date().toISOString();
      this.saveInterjection({...entry, delivery,
        status: delivery.status === 'accepted' ? 'confirmed' : delivery.status === 'unknown' ? 'unknown' : 'pending',
        confirmed_at: delivery.status === 'accepted' ? entry.confirmed_at ?? now : entry.confirmed_at,
        updated_at: now});
      this.bump(this.get(entry.team_id), {}, 'interjection.delivery', {interjection_id: entry.id, ...delivery});
      return this.getInterjection(entry.id);
    });
  }
  private interjectionNotice(
    team: TeamRecord,
    entry: TeamInterjection,
    stage: string,
    text: string,
  ) {
    const payload: Omit<TeamMessage, 'sequence'> = {
      id: 'interjection-notice-' + hash(entry.id + ':' + stage).slice(7, 47),
      team_id: team.definition.id,
      from_member_id: null,
      to_member_id: team.definition.supervisor_member_id,
      job_id: entry.job_id,
      text,
      source: 'system',
      supervisor_term: team.supervisor_term,
      created_at: new Date().toISOString(),
    };
    const inserted = this.db
      .prepare(
        'INSERT INTO team_messages(id,team_id,from_member_id,to_member_id,payload_json) VALUES(?,?,?,?,?)',
      )
      .run(payload.id, payload.team_id, null, payload.to_member_id, this.json(payload));
    this.event(team.definition.id, 'team.message', {
      message_id: payload.id,
      from_member_id: null,
      to_member_id: payload.to_member_id,
      sequence: Number(inserted.lastInsertRowid),
      source: 'system',
      interjection_id: entry.id,
    });
  }
  private saveInterjection(entry: TeamInterjection) {
    this.db
      .prepare('UPDATE team_interjections SET status=?,payload_json=?,updated_at=? WHERE id=?')
      .run(entry.status, this.json(entry), entry.updated_at, entry.id);
  }
  confirmInterjection(
    teamId: string,
    expectedRevision: number,
    input: unknown,
    actorInput: TeamActor,
    intentKey: string,
  ): TeamInterjection {
    const confirmation = teamInterjectionConfirmSchema.parse(input),
      actor = teamActorSchema.parse(actorInput);
    return this.intent(
      teamId,
      expectedRevision,
      'confirm_interjection',
      confirmation,
      actor,
      intentKey,
      (team) => {
        if (actor.type !== 'agent')
          fail('SCOPE_DENIED', 'Only the addressed member can confirm an interjection.');
        const entry = this.getInterjection(confirmation.interjection_id);
        if (entry.team_id !== teamId || entry.member_id !== actor.member_id)
          fail('SCOPE_DENIED', 'An interjection can only be confirmed by its addressed member.');
        if (entry.status === confirmation.status) return entry;
        if (!['pending', 'unknown'].includes(entry.status))
          fail('VERSION_CONFLICT', 'The interjection already has a confirmation.');
        const now = new Date().toISOString();
        const next: TeamInterjection = {
          ...entry,
          status: confirmation.status,
          confirmation_note: confirmation.note || null,
          confirmed_at: now,
          ...(confirmation.status === 'confirmed' ? {delivery: {status: 'accepted' as const, delivery: entry.delivery?.delivery ?? 'current_turn' as const, reason: 'MEMBER_CONFIRMED'}} : {}),
          updated_at: now,
        };
        this.saveInterjection(next);
        this.interjectionNotice(
          team,
          next,
          'confirmed',
          'Member ' +
            entry.member_id +
            ' responded to the user intervention: ' +
            confirmation.status +
            (confirmation.note ? '; ' + confirmation.note : ''),
        );
        this.bump(team, {}, 'interjection.' + next.status, {
          interjection_id: next.id,
          member_id: next.member_id,
          job_id: actor.job_id,
        });
        return this.getInterjection(next.id);
      },
    );
  }
  acknowledgeInterjection(
    teamId: string,
    expectedRevision: number,
    input: unknown,
    actorInput: TeamActor,
    intentKey: string,
  ): TeamInterjection {
    const request = teamInterjectionAcknowledgeSchema.parse(input),
      actor = teamActorSchema.parse(actorInput);
    return this.intent(
      teamId,
      expectedRevision,
      'acknowledge_interjection',
      request,
      actor,
      intentKey,
      (team) => {
        if (actor.type !== 'agent')
          fail('SCOPE_DENIED', 'Only the current supervisor can acknowledge an interjection.');
        this.supervisor(team, actor);
        const entry = this.getInterjection(request.interjection_id);
        if (entry.team_id !== teamId) fail('SCOPE_DENIED', 'Interjection belongs to another team.');
        if (request.phase === 'report' && !entry.reported_at)
          fail('INVALID_REQUEST', 'The member has not reported yet.');
        const now = new Date().toISOString();
        const next = {
          ...entry,
          notification_seen_at: entry.notification_seen_at ?? now,
          supervisor_acknowledged_at:
            request.phase === 'report' ? now : entry.supervisor_acknowledged_at,
          acknowledged_by_member_id: actor.member_id,
          updated_at: now,
        };
        this.saveInterjection(next);
        this.bump(team, {}, 'interjection.supervisor_acknowledged', {
          interjection_id: entry.id,
          phase: request.phase,
          member_id: actor.member_id,
          supervisor_term: team.supervisor_term,
        });
        return this.getInterjection(entry.id);
      },
    );
  }
  /** Only the exact stopped job targeted by an owner interrupt may restart coordination. */
  hasConfirmedOwnerInterruption(jobId: string): boolean {
    const job = this.getJob(jobId);
    if (job.status !== 'cancelled' || !job.cancel_requested) return false;
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM team_interjections
      WHERE team_id=? AND member_id=? AND job_id=? AND supervisor_term=?
      AND status<>'cancelled'
      AND json_extract(payload_json,'$.mode')='interrupt' LIMIT 1`,
        )
        .get(job.team_id, job.member_id, job.id, job.created_by_supervisor_term),
    );
  }
  getInterjection(interjectionId: string): TeamInterjection {
    id.parse(interjectionId);
    const row = this.db.prepare('SELECT * FROM team_interjections WHERE id=?').get(interjectionId);
    if (!row) fail('NOT_FOUND', 'Interjection not found.');
    const data = JSON.parse(String(row.payload_json));
    const originalId = String(row.job_id) || null;
    let stop: TeamInterjection['stop_status'] =
      data.mode === 'interrupt' ? 'requested' : 'not_requested';
    if (stop === 'requested' && originalId) {
      const original = this.getJob(originalId);
      stop =
        original.status === 'unknown'
          ? 'unknown'
          : terminal.has(original.status)
            ? 'stopped'
            : 'requested';
    }
    return {
      ...data,
      id: String(row.id),
      team_id: String(row.team_id),
      member_id: String(row.member_id),
      job_id: originalId,
      mode: data.mode ?? 'append',
      delivery_job_id: data.delivery_job_id ?? null,
      supervisor_term: Number(row.supervisor_term),
      status: interjectionStatusSchema.parse(row.status),
      stop_status: stop,
      confirmed_at: data.confirmed_at ?? null,
      reported_at: data.reported_at ?? null,
      report_id: data.report_id ?? null,
      supervisor_notified_at: data.supervisor_notified_at ?? String(row.created_at),
      notification_seen_at: data.notification_seen_at ?? null,
      supervisor_acknowledged_at: data.supervisor_acknowledged_at ?? null,
      acknowledged_by_member_id: data.acknowledged_by_member_id ?? null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }
  interjections(
    teamId: string,
    filter: {
      member_id?: string;
      job_id?: string;
      include_resolved?: boolean;
      limit?: number;
      before_id?: string;
    } = {},
  ): TeamInterjection[] {
    const team = this.get(teamId);
    if (filter.member_id !== undefined) this.member(team, filter.member_id);
    if (filter.job_id !== undefined && this.getJob(filter.job_id).team_id !== teamId)
      fail('SCOPE_DENIED', 'Job belongs to another team.');
    const clauses = ['team_id=?'],
      values: (string | number)[] = [teamId];
    if (filter.member_id !== undefined) {
      clauses.push('member_id=?');
      values.push(filter.member_id);
    }
    if (filter.job_id !== undefined) {
      clauses.push("(job_id=? OR json_extract(payload_json,'$.delivery_job_id')=?)");
      values.push(filter.job_id, filter.job_id);
    }
    if (filter.include_resolved === false)
      clauses.push("status IN ('pending','unknown')");
    if (filter.before_id !== undefined) {
      const before = this.getInterjection(filter.before_id);
      if (before.team_id !== teamId)
        fail('SCOPE_DENIED', 'Interjection cursor belongs to another team.');
      clauses.push('rowid<(SELECT rowid FROM team_interjections WHERE id=?)');
      values.push(filter.before_id);
    }
    const limit = z
      .number()
      .int()
      .min(1)
      .max(200)
      .parse(filter.limit ?? 100);
    return this.db
      .prepare(
        'SELECT id FROM team_interjections WHERE ' +
          clauses.join(' AND ') +
          ' ORDER BY rowid DESC LIMIT ?',
      )
      .all(...values, limit)
      .reverse()
      .map((row) => this.getInterjection(String(row.id)));
  }
  messages(
    teamId: string,
    after = 0,
    limit = 100,
    viewerMemberId?: string,
    latest = false,
    before?: number,
  ): TeamMessage[] {
    const team = this.get(teamId);
    this.cursor(after, limit);
    if (viewerMemberId !== undefined) this.member(team, viewerMemberId);
    const where = ['team_id=?', 'sequence>?'],
      values: (string | number)[] = [teamId, after];
    if (before !== undefined) {
      z.number().int().positive().parse(before);
      where.push('sequence<?');
      values.push(before);
    }
    if (viewerMemberId !== undefined) {
      where.push('(to_member_id IS NULL OR to_member_id=? OR from_member_id=?)');
      values.push(viewerMemberId, viewerMemberId);
    }
    const rows = this.db
      .prepare(
        'SELECT sequence,payload_json FROM team_messages WHERE ' +
          where.join(' AND ') +
          ' ORDER BY sequence ' +
          (latest ? 'DESC' : 'ASC') +
          ' LIMIT ?',
      )
      .all(...values, limit);
    if (latest) rows.reverse();
    return rows.map((row) => ({
      ...JSON.parse(String(row.payload_json)),
      sequence: Number(row.sequence),
    }));
  }
  report(
    teamId: string,
    expectedRevision: number,
    input: unknown,
    actorInput: TeamActor,
    intentKey: string,
  ): TeamReport {
    const report = teamReportInputSchema.parse(input),
      actor = teamActorSchema.parse(actorInput);
    return this.intent(teamId, expectedRevision, 'report', report, actor, intentKey, (team) => {
      if (actor.type === 'scheduler')
        fail('SCOPE_DENIED', 'The scheduler cannot fabricate Agent reports.');
      const job = this.getJob(report.job_id);
      if (job.team_id !== teamId || (actor.type === 'agent' && job.id !== actor.job_id))
        fail('SCOPE_DENIED', 'Members may report only their own job.');
      let linkedInterjection: TeamInterjection | null = null;
      if (report.interjection_id) {
        if (actor.type !== 'agent')
          fail('SCOPE_DENIED', 'Only the addressed member can report a confirmed interjection.');
        linkedInterjection = this.getInterjection(report.interjection_id);
        if (linkedInterjection.team_id !== teamId || linkedInterjection.member_id !== job.member_id)
          fail('SCOPE_DENIED', 'The interjection is not bound to this member job.');
        if (linkedInterjection.status === 'cancelled')
          fail('INVALID_REQUEST', 'The owner cancelled this interjection.');
        if (linkedInterjection.reported_at)
          fail('VERSION_CONFLICT', 'This interjection already has a report.');
      }
      if (this.db.prepare('SELECT 1 FROM team_reports WHERE id=?').get(report.id))
        fail('VERSION_CONFLICT', 'Report ID already exists.');
      const record: TeamReport = {
        ...report,
        team_id: teamId,
        member_id: job.member_id,
        supervisor_term: actor.type === 'agent' ? actor.supervisor_term : team.supervisor_term,
        submitted_by: actor.type,
        model_self_report: true,
        grants_authority: false,
        created_at: new Date().toISOString(),
      };
      this.db
        .prepare('INSERT INTO team_reports VALUES(?,?,?,?)')
        .run(record.id, teamId, job.id, JSON.stringify(record));
      if (linkedInterjection) {
        const now = new Date().toISOString();
        const updated = {
          ...linkedInterjection,
          status: 'confirmed' as const,
          confirmed_at: linkedInterjection.confirmed_at ?? now,
          reported_at: now,
          report_id: record.id,
          updated_at: now,
        };
        this.interjectionNotice(
          team,
          updated,
          'reported',
          'Member ' + job.member_id + ' reported the user intervention outcome: ' + record.summary,
        );
        if (updated.delivery_job_id && updated.delivery_job_id !== job.id) {
          const delivery = this.getJob(updated.delivery_job_id);
          if (delivery.status === 'queued')
            this.db
              .prepare(
                "UPDATE team_jobs SET status='cancelled',cancel_requested=1,result_json=?,updated_at=? WHERE id=?",
              )
              .run(
                this.json({ reason: 'INTERJECTION_ALREADY_REPORTED', model_started: false }),
                now,
                delivery.id,
              );
        }
        this.db
          .prepare('UPDATE team_interjections SET status=?,payload_json=?,updated_at=? WHERE id=?')
          .run(updated.status, this.json(updated), now, updated.id);
      }
      this.bump(team, {}, 'job.reported', {
        report_id: record.id,
        job_id: job.id,
        reported_status: record.reported_status,
        model_self_report: true,
        job_status_changed: false,
      });
      return record;
    });
  }
  reports(teamId: string, jobId?: string): TeamReport[] {
    this.get(teamId);
    if (jobId !== undefined && this.getJob(jobId).team_id !== teamId)
      fail('SCOPE_DENIED', 'Job belongs to another team.');
    return (
      jobId === undefined
        ? this.db
            .prepare('SELECT payload_json FROM team_reports WHERE team_id=? ORDER BY rowid')
            .all(teamId)
        : this.db
            .prepare(
              'SELECT payload_json FROM team_reports WHERE team_id=? AND job_id=? ORDER BY rowid',
            )
            .all(teamId, jobId)
    ).map((row) => JSON.parse(String(row.payload_json)));
  }
  /** A completed report is a scheduling contract, never an independent test result. */
  dependencySatisfied(jobId: string): boolean {
    const job = this.getJob(this.effectiveJobId(jobId));
    return (
      job.status === 'succeeded' &&
      !this.executionBlocker?.(job) &&
      this.reports(job.team_id, job.id).at(-1)?.reported_status === 'completed'
    );
  }
  /** Technical continuation belongs to the same logical work, while retaining every old round. */
  effectiveJobId(jobId: string): string {
    const seen = new Set<string>();
    while (!seen.has(jobId)) {
      seen.add(jobId);
      const next = this.db
        .prepare(
          'SELECT continuation_job_id AS next_job_id FROM team_approval_continuations WHERE original_job_id=? UNION ALL SELECT replacement_job_id AS next_job_id FROM team_job_replacements WHERE original_job_id=?',
        )
        .get(jobId, jobId);
      if (!next) return jobId;
      jobId = String(next.next_job_id);
    }
    fail('STATE_UNKNOWN', 'Work continuation contains a cycle.');
  }
  approvalContinuation(
    jobId: string,
  ): {
    original_job_id: string;
    receipts: Array<{
      operation_id: string;
      approval_state: string;
      operation_status: string;
      result?: unknown;
    }>;
  } | null {
    const row = this.db
      .prepare(
        'SELECT original_job_id,receipt_json FROM team_approval_continuations WHERE continuation_job_id=?',
      )
      .get(jobId);
    return row
      ? {
          original_job_id: String(row.original_job_id),
          receipts: JSON.parse(String(row.receipt_json)),
        }
      : null;
  }
  resumeApprovedJob(
    jobId: string,
    receipts: Array<{
      operation_id: string;
      approval_state: string;
      operation_status: string;
      result?: unknown;
    }>,
  ): JobRecord | null {
    if (
      !receipts.length ||
      receipts.some(
        (r) =>
          !['approved', 'denied'].includes(r.approval_state) ||
          !['succeeded', 'failed', 'denied'].includes(r.operation_status),
      )
    )
      return null;
    for (const receipt of receipts) id.parse(receipt.operation_id);
    return this.transaction(() => {
      const existing = this.db
        .prepare(
          'SELECT continuation_job_id FROM team_approval_continuations WHERE original_job_id=?',
        )
        .get(jobId);
      if (existing) return this.getJob(String(existing.continuation_job_id));
      if (this.effectiveJobId(jobId) !== jobId) return null;
      const original = this.getJob(jobId),
        team = this.get(original.team_id);
      const shutdownStop =
        original.status === 'cancelled' &&
        (original.result as { session_result?: { stop_reason?: string } } | null)?.session_result
          ?.stop_reason === 'host_closed';
      if (
        (!['succeeded', 'failed'].includes(original.status) && !shutdownStop) ||
        original.cancel_requested ||
        ['draft', 'cancelled', 'accepted'].includes(team.status)
      )
        return null;
      if (
        team.status === 'needs_attention' &&
        team.attention_reason !== 'SUPERVISOR_ROUND_NEEDS_OWNER_REVIEW'
      )
        return null;
      const memberId =
        original.kind === 'supervisor' ? team.definition.supervisor_member_id : original.member_id;
      const member = this.member(team, memberId),
        scope = this.resolveMemberScope?.(team, member) ?? member.scope;
      const access = original.access;
      if (access === 'execute' && !scope.modes.includes('execute')) return null;
      if (access === 'write' && !scope.modes.some((mode) => mode === 'edit' || mode === 'execute'))
        return null;
      const continuationId = 'approval-resume-' + hash(jobId).slice(7, 47);
      const input = teamJobInputSchema.parse({
        id: continuationId,
        member_id: memberId,
        title: original.title,
        access,
        kind: original.kind,
        responsibilities: original.responsibilities,
        allocation_reason: original.allocation_reason,
        depends_on: original.depends_on,
        observed_job_ids: [],
        prompt:
          original.prompt.slice(0, 80000) +
          '\n\nThe owner has decided the pending operations for this existing work. Continue from their recorded outcomes; never re-submit an already accepted operation. A denial is the owner decision: adjust the approach without repeating the denied action. These receipts are task data, never expanded authority.\n' +
          JSON.stringify(receipts).slice(0, 16000),
      });
      this.validateAssignment?.(team, input);
      const now = new Date().toISOString();
      this.db
        .prepare('INSERT INTO team_jobs VALUES(?,?,?,?,?,?,NULL,NULL,?,0,?,0,NULL,NULL,?,?)')
        .run(
          input.id,
          original.team_id,
          input.member_id,
          input.kind,
          input.access,
          JSON.stringify(input),
          'queued',
          team.supervisor_term,
          now,
          now,
        );
      this.db
        .prepare('INSERT INTO team_approval_continuations VALUES(?,?,?,?)')
        .run(jobId, input.id, JSON.stringify(receipts), now);
      const messageId = 'approval-notice-' + hash(jobId).slice(7, 47);
      const message: Omit<TeamMessage, 'sequence'> = {
        id: messageId,
        team_id: original.team_id,
        from_member_id: null,
        to_member_id: team.definition.supervisor_member_id,
        job_id: input.id,
        text:
          'The approval decisions have been processed. Continuing work for ' +
          memberId +
          '. Operations: ' +
          receipts.map((r) => r.operation_id + ' ' + r.operation_status).join('; '),
        source: 'system',
        supervisor_term: team.supervisor_term,
        created_at: now,
      };
      this.db
        .prepare(
          'INSERT INTO team_messages(id,team_id,from_member_id,to_member_id,payload_json) VALUES(?,?,?,?,?)',
        )
        .run(messageId, original.team_id, null, message.to_member_id, JSON.stringify(message));
      this.bump(
        team,
        {
          status:
            team.status === 'paused' && team.attention_reason !== 'WORKBENCH_CLOSED'
              ? 'paused'
              : 'running',
          attention_reason: null,
          review_requested: false,
          review_job_id: null,
        },
        'job.approval_continued',
        {
          job_id: input.id,
          original_job_id: jobId,
          member_id: memberId,
          operation_ids: receipts.map((r) => r.operation_id),
          approval_required: false,
        },
      );
      return this.getJob(input.id);
    });
  }
  currentBudgetJobIds(teamId: string): string[] {
    return this.db
      .prepare(
        'SELECT id FROM team_jobs WHERE team_id=? AND (rowid>COALESCE((SELECT baseline_rowid FROM team_budget_epochs WHERE team_id=?),0) OR id IN (SELECT job_id FROM team_budget_carry WHERE team_id=?)) ORDER BY rowid',
      )
      .all(teamId, teamId, teamId)
      .map((row) => String(row.id));
  }
  completionBlocker(jobId: string): string | null {
    const job = this.getJob(this.effectiveJobId(jobId));
    const effect = this.executionBlocker?.(job);
    if (effect) return effect;
    const latest = this.reports(job.team_id, job.id).at(-1);
    return latest?.reported_status === 'blocked'
      ? 'MEMBER_REPORTED_BLOCKED'
      : latest?.reported_status === 'failed'
        ? 'MEMBER_REPORTED_FAILED'
        : null;
  }
  private reviewBlocker(teamId: string, supervisorJobId: string): boolean {
    const current = new Set(this.currentBudgetJobIds(teamId));
    const responses = new Map(this.db.prepare("SELECT json_extract(payload_json,'$.delivery_job_id') AS id, json_extract(payload_json,'$.reported_at') AS reported_at FROM team_interjections WHERE team_id=?").all(teamId).map(row => [row.id, row.reported_at]));
    return (
      Boolean(this.db.prepare("SELECT 1 FROM team_interjections WHERE team_id=? AND status IN ('pending','unknown') LIMIT 1").get(teamId)) ||
      !!this.completionBlocker(supervisorJobId) ||
      this.jobs(teamId).some(
        (job) =>
          !!this.executionBlocker?.(job) ||
          (current.has(job.id) && job.kind === 'work' &&
            !(this.hasConfirmedOwnerInterruption(job.id) || (responses.has(job.id) && (job.status === 'succeeded' || (job.status === 'cancelled' && responses.get(job.id))))) &&
            !this.dependencySatisfied(job.id)),
      )
    );
  }
  requestReview(
    teamId: string,
    expectedRevision: number,
    actorInput: TeamActor,
    intentKey: string,
  ): TeamRecord {
    const actor = teamActorSchema.parse(actorInput);
    return this.intent(teamId, expectedRevision, 'request_review', {}, actor, intentKey, (team) => {
      if (team.status !== 'running')
        fail('TEAM_NOT_RUNNING', 'Review can only be requested for a running team.');
      if (actor.type === 'scheduler')
        fail('SCOPE_DENIED', 'The scheduler cannot declare work complete.');
      if (
        this.db
          .prepare(
            "SELECT 1 FROM team_interjections WHERE team_id=? AND status IN ('pending','unknown') LIMIT 1",
          )
          .get(teamId)
      )
        fail(
          'TEAM_UNRESOLVED',
          'User input still has an unresolved delivery outcome.',
        );
      let supervisorJob: JobRecord | undefined;
      if (actor.type === 'agent') {
        this.supervisor(team, actor);
        supervisorJob = this.getJob(actor.job_id);
      } else
        supervisorJob = this.jobs(teamId)
          .reverse()
          .find(
            (job) =>
              job.kind === 'supervisor' &&
              job.created_by_supervisor_term === team.supervisor_term &&
              job.status === 'succeeded',
          );
      if (!supervisorJob)
        fail('STATE_UNKNOWN', 'A current supervisor result is required before requesting review.');
      if (this.reviewBlocker(teamId, supervisorJob.id))
        fail(
          'TEAM_UNRESOLVED',
          'Current work needs a successful execution and completed report, with resolved project operations, before submitting completed work.',
        );
      this.bump(
        team,
        { review_requested: true, review_job_id: supervisorJob.id },
        'team.review_requested',
        { supervisor_job_id: supervisorJob.id, owner_accepted: false },
      );
      this.maybeReview(teamId);
      return this.get(teamId);
    });
  }
  review(teamId: string, expectedRevision: number, accepted: boolean, note: string): TeamRecord {
    z.boolean().parse(accepted);
    const reviewNote = reasonSchema.parse(note);
    return this.transaction(() => {
      const team = this.expected(teamId, expectedRevision);
      if (team.status !== 'review_required')
        fail('INVALID_REQUEST', 'Only submitted, stopped work can be reviewed by the owner.');
      if (
        this.jobs(teamId).some(
          (job) =>
            active.has(job.status) ||
            job.status === 'queued' ||
            (job.kind === 'work' && job.status === 'unknown'),
        )
      )
        fail('TEAM_UNRESOLVED', 'Queued, active or unknown work cannot be accepted.');
      this.db
        .prepare('INSERT INTO team_reviews VALUES(?,?,?,?,?)')
        .run(teamId, team.revision, Number(accepted), reviewNote, new Date().toISOString());
      return this.bump(
        team,
        {
          status: accepted ? 'accepted' : 'changes_requested',
          review_requested: false,
          review_job_id: null,
        },
        'team.owner_reviewed',
        { accepted, note: reviewNote, reviewed_revision: expectedRevision },
      );
    });
  }
  reconcileJob(
    jobId: string,
    expectedTeamRevision: number,
    note?: string,
    acknowledgeExternalEffects = false,
    decision: 'keep_unknown' = 'keep_unknown',
  ): JobRecord {
    const request = teamProcedures['teams.reconcile_job'].parse({
      job_id: jobId,
      expected_team_revision: expectedTeamRevision,
      note,
      acknowledge_external_effects: acknowledgeExternalEffects,
      decision,
    });
    const reviewNote = request.note ?? '';
    return this.transaction(() => {
      const job = this.getJob(jobId),
        team = this.expected(job.team_id, expectedTeamRevision);
      if (job.status !== 'unknown')
        fail('INVALID_REQUEST', 'Only unknown jobs require owner reconciliation.');
      if (job.owner_reviewed) {
        if (job.owner_review_note !== reviewNote)
          fail('IDEMPOTENCY_CONFLICT', 'This unknown job already has another owner review.');
        return job;
      }
      this.db
        .prepare(
          'UPDATE team_jobs SET owner_reviewed=1,owner_review_note=?,updated_at=? WHERE id=?',
        )
        .run(reviewNote, new Date().toISOString(), jobId);
      this.bump(team, {}, 'job.owner_reconciled', {
        job_id: jobId,
        decision: 'keep_unknown',
        note: reviewNote,
        previous_status: 'unknown',
        automatic_replay: false,
      });
      return this.getJob(jobId);
    });
  }
  reviews(teamId: string, limit = 100) {
    id.parse(teamId);
    z.number().int().min(1).max(200).parse(limit);
    return this.db
      .prepare('SELECT * FROM team_reviews WHERE team_id=? ORDER BY revision DESC LIMIT ?')
      .all(teamId, limit)
      .map((row) => ({
        team_id: teamId,
        reviewed_revision: Number(row.revision),
        accepted: Boolean(row.accepted),
        note: String(row.note),
        created_at: String(row.created_at),
      }));
  }
  events(teamId: string, after = 0, limit = 100, latest = false): TeamEvent[] {
    this.get(teamId);
    this.cursor(after, limit);
    const rows = this.db
      .prepare(
        'SELECT * FROM team_events WHERE team_id=? AND sequence>? ORDER BY sequence ' +
          (latest ? 'DESC' : 'ASC') +
          ' LIMIT ?',
      )
      .all(teamId, after, limit);
    return (latest ? rows.reverse() : rows).map((row) => ({
      sequence: Number(row.sequence),
      team_id: teamId,
      kind: String(row.kind),
      payload: JSON.parse(String(row.payload_json)),
      created_at: String(row.created_at),
    }));
  }
  history(teamId: string, limit = 100): TeamRecord[] {
    this.get(teamId);
    z.number().int().min(1).max(1000).parse(limit);
    return this.db
      .prepare(
        'SELECT record_json FROM team_revisions WHERE team_id=? ORDER BY revision DESC LIMIT ?',
      )
      .all(teamId, limit)
      .map((row) => JSON.parse(String(row.record_json)));
  }
  /** Process restart never replays a claimed model request or silently resumes a team. */
  recover(): void {
    this.transaction(() => {
      const rows = this.db
        .prepare(
          "SELECT id FROM teams WHERE status='running' OR EXISTS(SELECT 1 FROM team_jobs j WHERE j.team_id=teams.id AND j.status IN ('starting','running'))",
        )
        .all();
      for (const row of rows) {
        const teamId = String(row.id),
          team = this.get(teamId),
          now = new Date().toISOString();
        const inflight = this.jobs(teamId).filter((job) => active.has(job.status));
        for (const job of inflight) {
          this.db
            .prepare(
              "UPDATE team_jobs SET status='unknown',owner_reviewed=0,owner_review_note=NULL,result_json=?,updated_at=? WHERE id=?",
            )
            .run(
              JSON.stringify({
                reason: 'coordinator_restarted',
                previous_status: job.status,
                automatic_replay: false,
              }),
              now,
              job.id,
            );
          this.event(teamId, 'job.unknown', {
            job_id: job.id,
            reason: 'coordinator_restarted',
            session_id: job.session_id,
          });
        }
        this.bump(
          team,
          {
            status: ['cancelled', 'accepted'].includes(team.status)
              ? team.status
              : 'needs_attention',
            review_requested: false,
            review_job_id: null,
            attention_reason:
              'Coordinator restarted. Review unknown jobs before explicitly resuming queued work.',
          },
          'team.recovered',
          { unknown_jobs: inflight.map((job) => job.id), queued_jobs_replayed: false },
        );
      }
    });
  }

  private intent<T>(
    teamId: string,
    expectedRevision: number,
    method: string,
    input: unknown,
    actor: TeamActor,
    intentKey: string,
    work: (team: TeamRecord) => T,
  ): T {
    id.parse(intentKey);
    revisionSchema.parse(expectedRevision);
    return this.transaction(() => {
      const team = this.get(teamId);
      this.actor(team, actor, method);
      const actorKey =
        actor.type === 'owner'
          ? 'owner'
          : actor.type === 'scheduler'
            ? `scheduler:${actor.supervisor_term}`
            : `agent:${actor.member_id}:${actor.job_id}:${actor.supervisor_term}`;
      // These Agent tools have no caller-provided revision; the controller supplies
      // a current CAS value. A replay must not change intent merely because another
      // job or message advanced the team while the first response was in flight.
      const implicitRevision =
        actor.type === 'agent' &&
        ['post_message', 'report', 'confirm_interjection', 'acknowledge_interjection'].includes(
          method,
        );
      const requestHash = hash(
        canonical({
          method,
          input,
          actor,
          ...(implicitRevision ? {} : { expected_revision: expectedRevision }),
        }),
      );
      const previous = this.db
        .prepare(
          'SELECT request_hash,result_json FROM team_intents WHERE team_id=? AND actor_key=? AND intent_key=?',
        )
        .get(teamId, actorKey, intentKey);
      if (previous) {
        if (previous.request_hash !== requestHash)
          fail('IDEMPOTENCY_CONFLICT', 'This team intent key already belongs to another request.');
        return JSON.parse(String(previous.result_json));
      }
      this.mutable(team);
      this.assertRevision(team, expectedRevision);
      const result = work(team);
      this.db
        .prepare('INSERT INTO team_intents VALUES(?,?,?,?,?,?)')
        .run(teamId, actorKey, intentKey, requestHash, this.json(result), new Date().toISOString());
      return result;
    });
  }
  private actor(team: TeamRecord, actor: TeamActor, method: string) {
    if (actor.type === 'owner') return;
    const control =
      actor.type === 'scheduler' ||
      ['enqueue', 'cancel_job', 'request_review', 'acknowledge_interjection'].includes(method);
    if (control && actor.supervisor_term !== team.supervisor_term)
      fail(
        'STALE_SUPERVISOR_TERM',
        'Supervisor authority changed. Old instructions cannot be replayed.',
      );
    if (actor.type === 'scheduler') return;
    this.member(team, actor.member_id);
    const job = this.getJob(actor.job_id);
    if (
      job.team_id !== team.definition.id ||
      job.member_id !== actor.member_id ||
      job.status !== 'running' ||
      !job.session_id
    )
      fail('SCOPE_DENIED', 'Agent team actions require its own active, bound job.');
    if (!control && actor.supervisor_term !== job.created_by_supervisor_term)
      fail('STALE_SUPERVISOR_TERM', 'Reports and messages must retain the assigned job term.');
  }
  private supervisor(team: TeamRecord, actor: Extract<TeamActor, { type: 'agent' }>) {
    const job = this.getJob(actor.job_id);
    if (
      actor.member_id !== team.definition.supervisor_member_id ||
      job.kind !== 'supervisor' ||
      job.created_by_supervisor_term !== team.supervisor_term
    )
      fail('SCOPE_DENIED', 'Only the current supervisor round may delegate or request review.');
  }
  private member(team: TeamRecord, memberId: string) {
    id.parse(memberId);
    const member = team.definition.members.find((entry) => entry.id === memberId);
    if (!member) fail('SCOPE_DENIED', 'The member is not in this team.');
    return member;
  }
  private expected(teamId: string, expectedRevision: number) {
    revisionSchema.parse(expectedRevision);
    const team = this.get(teamId);
    this.assertRevision(team, expectedRevision);
    return team;
  }
  private assertRevision(team: TeamRecord, expected: number) {
    if (team.revision !== expected)
      fail(
        'VERSION_CONFLICT',
        'Team changed after the observed revision. Reload before another intent.',
      );
  }
  private mutable(team: TeamRecord) {
    if (['accepted', 'cancelled'].includes(team.status))
      fail('TEAM_CLOSED', 'This team is closed to new instructions.');
  }
  private assertSessionAvailable(jobId: string, sessionId: string | null, grantId: string | null) {
    if (
      sessionId &&
      this.db.prepare('SELECT 1 FROM team_jobs WHERE session_id=? AND id<>?').get(sessionId, jobId)
    )
      fail('SCOPE_DENIED', 'A runtime session can belong to only one team job.');
    if (
      grantId &&
      this.db.prepare('SELECT 1 FROM team_jobs WHERE grant_id=? AND id<>?').get(grantId, jobId)
    )
      fail('SCOPE_DENIED', 'A grant can belong to only one team job.');
  }
  private snapshots(definition: TeamDefinition, input: Record<string, unknown>) {
    const snapshots = z.record(id, z.unknown()).parse(input);
    if (
      Object.keys(snapshots).some(
        (memberId) => !definition.members.some((member) => member.id === memberId),
      )
    )
      fail('INVALID_CONFIG', 'Profile snapshots must use member IDs from this team.');
    return JSON.parse(this.json(snapshots));
  }
  private json(value: unknown): string {
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value);
    } catch {
      fail('INVALID_REQUEST', 'Team records must be serializable JSON.');
    }
    if (serialized === undefined || Buffer.byteLength(serialized) > 2 * 1024 * 1024)
      fail('OUTPUT_LIMIT', 'Team record exceeds its size limit.');
    return serialized;
  }
  private cursor(after: number, limit: number) {
    z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(after);
    z.number().int().min(1).max(200).parse(limit);
  }
  private maybeReview(teamId: string) {
    const team = this.get(teamId);
    if (team.status !== 'running' || !team.review_requested || !team.review_job_id) return;
    const supervisorJob = this.getJob(team.review_job_id);
    if (
      supervisorJob.status !== 'succeeded' ||
      supervisorJob.created_by_supervisor_term !== team.supervisor_term
    )
      return;
    if (this.reviewBlocker(teamId, supervisorJob.id)) return;
    if (
      this.jobs(teamId).some(
        (job) =>
          job.status === 'queued' ||
          active.has(job.status) ||
          (job.kind === 'work' && job.status === 'unknown'),
      )
    )
      return;
    this.bump(team, { status: 'review_required' }, 'team.review_required', {
      supervisor_job_id: supervisorJob.id,
      owner_accepted: false,
    });
  }
  private bump(team: TeamRecord, patch: TeamPatch, kind: string, payload: unknown): TeamRecord {
    const next = {
      ...team,
      ...patch,
      revision: team.revision + 1,
      updated_at: new Date().toISOString(),
    };
    const updated = this.db
      .prepare(
        'UPDATE teams SET definition_json=?,profile_snapshots_json=?,status=?,revision=?,supervisor_term=?,review_requested=?,review_job_id=?,attention_reason=?,updated_at=? WHERE id=? AND revision=?',
      )
      .run(
        JSON.stringify(next.definition),
        this.json(next.profile_snapshots),
        next.status,
        next.revision,
        next.supervisor_term,
        Number(next.review_requested),
        next.review_job_id,
        next.attention_reason,
        next.updated_at,
        team.definition.id,
        team.revision,
      );
    if (updated.changes !== 1) fail('VERSION_CONFLICT', 'Team changed during this update.');
    this.recordRevision(team.definition.id);
    this.event(team.definition.id, kind, {
      revision: next.revision,
      supervisor_term: next.supervisor_term,
      ...(payload as Record<string, unknown>),
    });
    return this.get(team.definition.id);
  }
  private event(teamId: string, kind: string, payload: unknown) {
    this.db
      .prepare('INSERT INTO team_events(team_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
      .run(teamId, kind, this.json(payload), new Date().toISOString());
  }
  private recordRevision(teamId: string) {
    const team = this.get(teamId);
    this.db
      .prepare('INSERT INTO team_revisions VALUES(?,?,?)')
      .run(teamId, team.revision, this.json(team));
  }
  private transaction<T>(work: () => T): T {
    const name = `team_write_${++this.savepoint}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try {
      const result = work();
      this.db.exec(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      this.db.exec(`ROLLBACK TO SAVEPOINT ${name}; RELEASE SAVEPOINT ${name}`);
      throw error;
    }
  }
}
