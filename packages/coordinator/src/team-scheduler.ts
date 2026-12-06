import { randomUUID } from 'node:crypto';
import { fail, publicError } from '../../contracts/src/index.ts';
import type {
  JobRecord,
  JobStatus,
  TeamActor,
  TeamJobInput,
  TeamMember,
  TeamRecord,
  TeamScope,
} from '../../teams/src/contracts.ts';

const activeJobs = new Set<JobStatus>(['starting', 'running']);
const terminalSessions = new Set(['succeeded', 'failed', 'cancelled', 'unknown']);

/** This interface is implemented by the durable TeamStore, not an in-memory queue. */
export interface TeamSchedulerStore {
  resolveMemberScope?: (team: TeamRecord, member: TeamMember) => TeamScope;
  list(input?: { project_id?: string; task_id?: string }): TeamRecord[];
  get(teamId: string): TeamRecord;
  jobs(teamId: string): JobRecord[];
  getJob(jobId: string): JobRecord;
  dependencySatisfied(jobId: string): boolean;
  completionBlocker(jobId: string): string | null;
  currentBudgetJobIds(teamId: string): string[];
  hasConfirmedOwnerInterruption(jobId: string): boolean;
  claim(teamId: string, jobId: string, sessionId?: string): JobRecord | null;
  bindSession(jobId: string, sessionId: string, grantId?: string): JobRecord;
  finishJob(
    jobId: string,
    outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown',
    result?: unknown,
  ): JobRecord;
  releaseClaim(jobId: string, reason: string): JobRecord;
  needsAttention(teamId: string, reason: string): TeamRecord;
  enqueue(
    teamId: string,
    expectedRevision: number,
    input: TeamJobInput,
    actor: TeamActor,
    intentKey: string,
  ): JobRecord;
}

export interface TeamSessionObservation {
  status: string;
  result?: unknown;
  native_session_id?: string | null;
}

export interface TeamLaunchContext {
  team: TeamRecord;
  member: TeamMember;
  job: JobRecord;
  /** Persisted on the starting job before the launch port is called. */
  session_id: string;
  /** Ports must check this before granting access or submitting a model session. */
  signal: AbortSignal;
}

export type TeamLaunchResult =
  | { kind: 'started'; session_id: string; grant_id: string }
  | { kind: 'deferred'; reason: string }
  | { kind: 'rejected'; error: { code: string; message: string }; model_started: false };

export interface TeamSchedulerPorts {
  teamReady?(teamId: string): boolean;
  /** Includes manual and unrelated sessions, not only this scheduler's teams. */
  availableSlots(): number;
  projectState(projectId: string): { open: boolean; fenced?: boolean; write_busy: boolean };
  /** Optional protection for manual sessions using the same exclusive runtime. */
  profileBusy?(profileId: string): boolean;
  /** null denotes independent processes; omitted retains legacy profile serialization. */
  exclusiveRuntime?(profileId: string): string | null;
  validate(context: TeamLaunchContext): void | Promise<void>;
  /** deferred/rejected require proof that no model session was started. Otherwise throw. */
  launch(context: TeamLaunchContext): Promise<TeamLaunchResult>;
  session(sessionId: string): TeamSessionObservation | null;
  /** Resolve only after the owned session has stopped; uncertain cancellation must throw. */
  cancel(sessionId: string): Promise<void>;
  onError?(error: { code: string; message: string }): void;
}

/** Derive, never expand, the owner's member authorization for a specific job. */
export function narrowTeamScope(
  member: TeamMember,
  job: Pick<JobRecord, 'access' | 'kind'>,
): TeamScope {
  if (job.access === 'read') {
    if (!member.scope.modes.includes('read'))
      fail('SCOPE_DENIED', 'This member was not granted read permission.');
    return {
      ...member.scope,
      permission_mode: 'read_only',
      modes: ['read'],
      command_profiles: [],
      browser_ids: [...member.scope.browser_ids],
      artifact_ids: [...member.scope.artifact_ids],
      visual_origins: [...member.scope.visual_origins],
      approval_tools: [...member.scope.approval_tools],
    };
  }
  if (job.access === 'execute') {
    if (!member.scope.modes.includes('read') || !member.scope.modes.includes('execute'))
      fail('SCOPE_DENIED', 'This member was not granted command execution permission.');
    return {
      ...member.scope,
      // Job access narrows tool categories; it does not replace the Owner's
      // approval policy. Full access execution must not silently become auto.
      permission_mode: member.scope.permission_mode,
      modes: ['read', 'execute'],
      command_profiles: [...member.scope.command_profiles],
      browser_ids: [...member.scope.browser_ids],
      artifact_ids: [...member.scope.artifact_ids],
      visual_origins: [...member.scope.visual_origins],
      approval_tools: [...member.scope.approval_tools],
    };
  }
  if (!member.scope.modes.some((mode) => mode === 'edit' || mode === 'execute'))
    fail('SCOPE_DENIED', 'A write job requires owner-granted edit or execute permission.');
  return {
    ...member.scope,
    modes: [...member.scope.modes],
    command_profiles: [...member.scope.command_profiles],
    browser_ids: [...member.scope.browser_ids],
    artifact_ids: [...member.scope.artifact_ids],
    visual_origins: [...member.scope.visual_origins],
    approval_tools: [...member.scope.approval_tools],
  };
}

function boundedResult(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    const serialized = JSON.stringify(value);
    if (serialized !== undefined && Buffer.byteLength(serialized) <= 65536)
      return JSON.parse(serialized);
  } catch {}
  return {
    omitted: true,
    reason: 'Session result is unavailable or exceeds the team summary limit.',
  };
}

/**
 * Schedules only persisted jobs under owner-approved team membership. A model's
 * suggestion is never a grant, and selecting a team never starts a process.
 */
export class TeamScheduler {
  readonly store: TeamSchedulerStore;
  readonly ports: TeamSchedulerPorts;
  private interval?: ReturnType<typeof setInterval>;
  private processing?: Promise<void>;
  private closing?: Promise<void>;
  private stopped = false;
  private closeSignal = new AbortController();
  private dispatches = new Map<string, { abort: AbortController; promise: Promise<void> }>();
  private cancellations = new Map<string, Promise<void>>();
  private cursor = 0;
  private intervalMs: number;
  private maxDispatch: number;
  last_error: { code: string; message: string } | null = null;

  constructor(
    store: TeamSchedulerStore,
    ports: TeamSchedulerPorts,
    options: { interval_ms?: number; max_dispatch_per_tick?: number; auto_start?: boolean } = {},
  ) {
    this.store = store;
    this.ports = ports;
    this.intervalMs = options.interval_ms ?? 250;
    this.maxDispatch = options.max_dispatch_per_tick ?? 4;
    if (
      !Number.isInteger(this.intervalMs) ||
      this.intervalMs < 50 ||
      this.intervalMs > 5000 ||
      !Number.isInteger(this.maxDispatch) ||
      this.maxDispatch < 1 ||
      !Number.isSafeInteger(this.maxDispatch)
    )
      fail(
        'INVALID_CONFIG',
        'Team scheduler needs a bounded timer and a positive dispatch batch size.',
      );
    if (options.auto_start) this.start();
  }

  start() {
    if (this.stopped) fail('STATE_UNKNOWN', 'This team scheduler has already stopped.');
    if (this.interval) return;
    this.interval = setInterval(() => this.wake(), this.intervalMs);
    this.interval.unref();
    this.wake();
  }

  wake() {
    if (this.stopped) return;
    void this.tick().catch((error) => {
      this.last_error = publicError(error);
      this.ports.onError?.(this.last_error);
    });
  }

  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.processing) return this.processing;
    const processing = Promise.resolve().then(() => this.runTick());
    this.processing = processing;
    void processing.then(
      () => {
        if (this.processing === processing) this.processing = undefined;
      },
      () => {
        if (this.processing === processing) this.processing = undefined;
      },
    );
    return processing;
  }

  private async runTick() {
    for (const team of this.store.list()) {
      for (const job of this.store.jobs(team.definition.id)) {
        if (!activeJobs.has(job.status) || this.stopped) continue;
        await this.reconcile(team, job);
      }
    }
    if (this.stopped) return;
    for (const team of this.store.list().filter((entry) => entry.status === 'running'))
      this.ensureSupervisorRound(team);
    if (this.stopped) return;

    const teams = this.store.list().filter((team) => team.status === 'running');
    if (!teams.length) return;
    const start = this.cursor++ % teams.length;
    const ordered = [...teams.slice(start), ...teams.slice(0, start)];
    const attempted = new Set<string>();
    let dispatched = 0;
    // One opportunity per team per pass prevents one large team consuming every slot.
    for (let pass = 0; pass < this.maxDispatch && dispatched < this.maxDispatch; pass++) {
      let madeProgress = false;
      const projects = new Set<string>();
      for (const original of ordered) {
        if (this.stopped || dispatched >= this.maxDispatch || this.freeSlots() <= 0) return;
        const team = this.store.get(original.definition.id);
        if (projects.has(team.definition.project_id)) continue;
        if (team.status !== 'running') continue;
        const jobs = this.store.jobs(team.definition.id);
        const queued = jobs.filter((job) => job.status === 'queued' && !attempted.has(job.id));
        // Coordination takes priority without permanently occupying a worker slot.
        queued.sort((a, b) => Number(b.kind === 'supervisor') - Number(a.kind === 'supervisor'));
        for (const job of queued) {
          if (!this.canDispatch(team, job, jobs)) continue;
          attempted.add(job.id);
          dispatched++;
          madeProgress = true;
          projects.add(team.definition.project_id);
          await this.dispatch(team, job);
          break;
        }
      }
      if (!madeProgress) break;
    }
  }

  private freeSlots() {
    const slots = this.ports.availableSlots();
    return Number.isFinite(slots) ? Math.max(0, Math.floor(slots)) : 0;
  }

  private canDispatch(team: TeamRecord, job: JobRecord, jobs: JobRecord[]) {
    if (this.ports.teamReady?.(team.definition.id) === false) return false;
    if (team.status !== 'running' || job.cancel_requested) return false;
    if (job.kind === 'supervisor' && job.created_by_supervisor_term !== team.supervisor_term) {
      // TeamStore retires queued jobs atomically when changing the supervisor.
      // An inconsistent old row cannot be promoted into a new authority term.
      this.store.needsAttention(team.definition.id, 'STALE_QUEUED_SUPERVISOR');
      return false;
    }
    if (!job.depends_on.every((dependency) => this.store.dependencySatisfied(dependency)))
      return false;
    if (
      (team.definition.limits.max_concurrent !== null && jobs.filter((entry) => activeJobs.has(entry.status)).length >=
        team.definition.limits.max_concurrent) ||
      jobs.some((entry) => entry.member_id === job.member_id && activeJobs.has(entry.status))
    )
      return false;
    const member = team.definition.members.find((entry) => entry.id === job.member_id);
    if (!member) {
      this.store.needsAttention(team.definition.id, 'TEAM_MEMBER_UNAVAILABLE');
      return false;
    }
    if (this.ports.profileBusy?.(member.agent_profile_id)) return false;
    const exclusive = this.ports.exclusiveRuntime
      ? this.ports.exclusiveRuntime(member.agent_profile_id)
      : member.agent_profile_id;
    // Serialize only shared runtimes. File and command conflict checks belong
    // to the execution Host, not the duration of an entire model conversation.
    for (const otherTeam of this.store.list()) {
      for (const other of this.store.jobs(otherTeam.definition.id)) {
        if (!activeJobs.has(other.status)) continue;
        const otherMember = otherTeam.definition.members.find(
          (entry) => entry.id === other.member_id,
        );
        if (exclusive && otherMember) {
          const otherExclusive = this.ports.exclusiveRuntime
            ? this.ports.exclusiveRuntime(otherMember.agent_profile_id)
            : otherMember.agent_profile_id;
          if (otherExclusive === exclusive) return false;
        }
      }
    }
    let project: ReturnType<TeamSchedulerPorts['projectState']>;
    try {
      project = this.ports.projectState(team.definition.project_id);
    } catch (error) {
      this.store.needsAttention(
        team.definition.id,
        'PROJECT_STATE_UNAVAILABLE:' + publicError(error).code,
      );
      return false;
    }
    if (!project.open) {
      this.store.needsAttention(
        team.definition.id,
        'PROJECT_CLOSED',
      );
      return false;
    }
    return true;
  }

  private dispatch(team: TeamRecord, job: JobRecord): Promise<void> {
    const abort = new AbortController();
    const promise = this.dispatchOne(
      team,
      job,
      AbortSignal.any([abort.signal, this.closeSignal.signal]),
    );
    const entry = { abort, promise };
    this.dispatches.set(job.id, entry);
    void promise.then(
      () => {
        if (this.dispatches.get(job.id) === entry) this.dispatches.delete(job.id);
      },
      () => {
        if (this.dispatches.get(job.id) === entry) this.dispatches.delete(job.id);
      },
    );
    return promise;
  }

  private async dispatchOne(team: TeamRecord, job: JobRecord, signal: AbortSignal) {
    const configured = team.definition.members.find((entry) => entry.id === job.member_id)!;
    const member = {...configured, scope: this.store.resolveMemberScope?.(team, configured) ?? configured.scope};
    const sessionId = job.session_id ?? 'team-session-' + randomUUID();
    const context: TeamLaunchContext = { team, member, job, session_id: sessionId, signal };
    try {
      narrowTeamScope(member, job);
      await this.ports.validate(context);
    } catch (error) {
      if (!signal.aborted)
        this.store.needsAttention(
          team.definition.id,
          'VALIDATION_REJECTED:' + publicError(error).code,
        );
      return;
    }
    if (signal.aborted || this.stopped) return;
    const claimed = this.store.claim(team.definition.id, job.id, sessionId);
    if (!claimed) return;
    context.job = claimed;
    context.team = this.store.get(team.definition.id);
    if (
      claimed.cancel_requested ||
      context.team.status === 'cancelled' ||
      (claimed.kind === 'supervisor' &&
        claimed.created_by_supervisor_term !== context.team.supervisor_term)
    ) {
      this.store.finishJob(job.id, 'cancelled', {
        reason: 'DISPATCH_AUTHORITY_CHANGED',
        model_started: false,
      });
      return;
    }
    try {
      const result = await this.ports.launch(context);
      if (result.kind === 'deferred') {
        this.store.releaseClaim(job.id, result.reason.slice(0, 1000));
        return;
      }
      if (result.kind === 'rejected') {
        this.store.finishJob(job.id, 'failed', { error: result.error, model_started: false });
        this.store.needsAttention(team.definition.id, 'LAUNCH_REJECTED:' + result.error.code);
        return;
      }
      if (result.session_id !== sessionId)
        fail(
          'SESSION_BINDING_MISMATCH',
          'The launch result did not match the persisted session identity.',
        );
      this.store.bindSession(job.id, sessionId, result.grant_id);
      const currentTeam = this.store.get(team.definition.id);
      const currentJob = this.store.getJob(job.id);
      if (
        signal.aborted ||
        this.stopped ||
        currentTeam.status === 'cancelled' ||
        currentJob.cancel_requested ||
        (job.kind === 'supervisor' &&
          currentTeam.supervisor_term !== job.created_by_supervisor_term)
      )
        await this.cancelOwned(currentJob);
    } catch (error) {
      // Only the exact ID persisted before launch is ours to stop. A foreign ID
      // in a malformed response is not authority to kill that session.
      await this.ports.cancel(sessionId).catch(() => {});
      const current = this.store.getJob(job.id);
      if (activeJobs.has(current.status))
        this.store.finishJob(job.id, 'unknown', {
          error: publicError(error),
          model_started: 'unknown',
          automatic_replay: false,
        });
    }
  }

  private async reconcile(team: TeamRecord, job: JobRecord) {
    if (
      job.cancel_requested ||
      team.status === 'cancelled' ||
      (job.kind === 'supervisor' && job.created_by_supervisor_term !== team.supervisor_term)
    ) {
      await this.cancelOwned(job);
      return;
    }
    if (!job.session_id) {
      this.store.finishJob(job.id, 'unknown', {
        error: {
          code: 'SESSION_BINDING_MISSING',
          message: 'An in-flight job has no persisted session identity.',
        },
        automatic_replay: false,
      });
      return;
    }
    let observation: TeamSessionObservation | null;
    try {
      observation = this.ports.session(job.session_id);
    } catch (error) {
      this.store.finishJob(job.id, 'unknown', {
        error: publicError(error),
        automatic_replay: false,
      });
      return;
    }
    if (!observation) {
      this.store.finishJob(job.id, 'unknown', {
        error: {
          code: 'SESSION_STATE_UNKNOWN',
          message: 'The owned session has no confirmed record.',
        },
        automatic_replay: false,
      });
      return;
    }
    if (terminalSessions.has(observation.status))
      this.store.finishJob(
        job.id,
        observation.status as 'succeeded' | 'failed' | 'cancelled' | 'unknown',
        {
          session_id: job.session_id,
          session_result: boundedResult(observation.result),
          model_completion_is_test_evidence: false,
          user_accepted: false,
        },
      );
  }

  private ensureSupervisorRound(team: TeamRecord) {
    if (team.status !== 'running' || team.review_requested) return;
    const jobs = this.store.jobs(team.definition.id);
    const current = jobs.filter(
      (job) => job.kind === 'supervisor' && job.created_by_supervisor_term === team.supervisor_term,
    );
    if (current.some((job) => job.status === 'queued' || activeJobs.has(job.status))) return;
    const budgetJobs = new Set(this.store.currentBudgetJobIds(team.definition.id));
    const work = jobs.filter(
      (job) => budgetJobs.has(job.id) && job.kind === 'work' && terminalSessions.has(job.status) &&
        this.store.completionBlocker(job.id) !== 'AWAITING_APPROVAL',
    );
    const observed = new Set(current.flatMap((job) => job.observed_job_ids));
    const unseen = work.filter((job) => !observed.has(job.id));
    unseen.sort((a, b) => Number(b.status === 'unknown') - Number(a.status === 'unknown'));
    const latestSupervisor = current.at(-1);
    const ownerInterruptedSupervisor =
      latestSupervisor?.status === 'cancelled' &&
      this.store.hasConfirmedOwnerInterruption(latestSupervisor.id);
    if (
      latestSupervisor &&
      ['failed', 'cancelled', 'unknown'].includes(latestSupervisor.status) &&
      !ownerInterruptedSupervisor
    ) {
      this.store.needsAttention(team.definition.id, 'SUPERVISOR_ROUND_NEEDS_OWNER_REVIEW');
      return;
    }
    if (current.length && !unseen.length) return;
    if (
      (team.definition.limits.max_jobs !== null && team.budget_usage.jobs >= team.definition.limits.max_jobs) ||
      (team.definition.limits.max_supervisor_rounds !== null && team.budget_usage.supervisor_rounds >= team.definition.limits.max_supervisor_rounds)
    ) {
      this.store.needsAttention(team.definition.id, 'TEAM_COORDINATION_BUDGET_EXHAUSTED');
      return;
    }
    const ordinal = team.usage.supervisor_rounds + 1;
    const configured = team.definition.members.find(member => member.id === team.definition.supervisor_member_id)!;
    const scope = this.store.resolveMemberScope?.(team, configured) ?? configured.scope;
    try {
      this.ports.projectState(team.definition.project_id);
    } catch (error) {
      this.store.needsAttention(team.definition.id, 'PROJECT_STATE_UNAVAILABLE:' + publicError(error).code);
      return;
    }
    const reviewPrefix = 'Review the current team status and these terminal work jobs: ';
    const reviewSuffix = '. Read their reports and execution evidence through team tools. Workers must call team_report with status "completed" to complete a task or satisfy a dependency. Reply directly to the owner with the actual result, changed files, available validation and unresolved blockers. If blocked or awaiting approval, state what remains and do not submit it as completed work. Delegate a follow-up only when needed; request review only for ready work. Do not poll indefinitely.';
    // Bound by the actual prompt contract, not by an unrelated job-count limit.
    // Only the summaries included here are recorded as observed.
    const summaries: string[] = [];
    const observedIds: string[] = [];
    let promptLength = reviewPrefix.length + reviewSuffix.length + 2;
    for (const job of unseen) {
      const summary = JSON.stringify({
        id: job.id,
        member_id: job.member_id,
        execution_status: job.status,
        reported_complete: this.store.dependencySatisfied(job.id),
        blocker: this.store.completionBlocker(job.id),
      });
      const addedLength = summary.length + (summaries.length ? 1 : 0);
      if (promptLength + addedLength > 100000) break;
      summaries.push(summary);
      observedIds.push(job.id);
      promptLength += addedLength;
    }
    const input: TeamJobInput = {
      id: 'supervisor-' + randomUUID(),
      member_id: team.definition.supervisor_member_id,
      title: current.length || unseen.length ? 'Review completed team work' : 'Plan the team task',
      prompt: current.length || unseen.length
        ? reviewPrefix + '[' + summaries.join(',') + ']' + reviewSuffix
        : 'Coordinate this owner-approved team task: ' +
          team.definition.goal +
          '\nRead team status and work within your current authorization. Delegate useful work to selected members or complete suitable work yourself. Finish when this turn has no further useful work; new results will trigger coordination without polling workers.',
      access: scope.modes.includes('edit') ? 'write' : scope.modes.includes('execute') ? 'execute' : 'read',
      kind: 'supervisor',
      responsibilities: [{ kind: 'coordination', domain: 'general' }],
      depends_on: [],
      observed_job_ids: observedIds,
    };
    try {
      this.store.enqueue(
        team.definition.id,
        team.revision,
        input,
        { type: 'scheduler', supervisor_term: team.supervisor_term },
        `supervisor-term-${team.supervisor_term}-round-${ordinal}`,
      );
    } catch (error) {
      const code = publicError(error).code;
      // A concurrent owner action is not a reason to overwrite its new state.
      if (
        code !== 'VERSION_CONFLICT' &&
        code !== 'SUPERVISOR_TERM_CHANGED' &&
        code !== 'STALE_SUPERVISOR_TERM'
      )
        this.store.needsAttention(team.definition.id, 'SUPERVISOR_ENQUEUE_REJECTED:' + code);
    }
  }

  private cancelOwned(job: JobRecord): Promise<void> {
    const existing = this.cancellations.get(job.id);
    if (existing) return existing;
    const pending = this.cancelOne(job);
    this.cancellations.set(job.id, pending);
    void pending.then(
      () => this.cancellations.delete(job.id),
      () => this.cancellations.delete(job.id),
    );
    return pending;
  }
  private async cancelOne(job: JobRecord) {
    if (!activeJobs.has(this.store.getJob(job.id).status)) return;
    try {
      if (!job.session_id)
        fail('SESSION_BINDING_MISSING', 'The job has no owned session identity.');
      await this.ports.cancel(job.session_id);
      const observation = this.ports.session(job.session_id);
      const current = this.store.getJob(job.id);
      if (!activeJobs.has(current.status)) return;
      if (observation && terminalSessions.has(observation.status))
        this.store.finishJob(
          job.id,
          observation.status as 'succeeded' | 'failed' | 'cancelled' | 'unknown',
          {
            session_id: job.session_id,
            session_result: boundedResult(observation.result),
            cancellation_requested: true,
            model_completion_is_test_evidence: false,
            user_accepted: false,
          },
        );
      else
        this.store.finishJob(job.id, 'unknown', {
          cancellation_requested: true,
          automatic_replay: false,
          error: {
            code: 'CANCELLATION_UNCONFIRMED',
            message: 'The session did not confirm a terminal outcome after cancellation.',
          },
        });
    } catch (error) {
      if (activeJobs.has(this.store.getJob(job.id).status))
        this.store.finishJob(job.id, 'unknown', {
          error: publicError(error),
          cancellation_requested: true,
          automatic_replay: false,
        });
    }
  }

  /** Interrupt one persisted cancellation without waiting for an unrelated dispatch tick. */
  async interruptJob(teamId: string, jobId: string) {
    const job = this.store.getJob(jobId);
    if (job.team_id !== teamId || !job.cancel_requested)
      fail('SCOPE_DENIED', 'A persisted cancellation for this team job is required.');
    this.dispatches.get(jobId)?.abort.abort();
    await this.dispatches.get(jobId)?.promise;
    const current = this.store.getJob(jobId);
    if (activeJobs.has(current.status)) await this.cancelOwned(current);
    this.wake();
  }

  /** Does not change team state; Owner may use it for pause-with-interruption too. */
  async cancelTeam(teamId: string) {
    const jobs = this.store.jobs(teamId).filter((job) => activeJobs.has(job.status));
    for (const job of jobs) this.dispatches.get(job.id)?.abort.abort();
    await Promise.all(
      jobs.map(async (job) => {
        await this.dispatches.get(job.id)?.promise;
        const current = this.store.getJob(job.id);
        if (activeJobs.has(current.status)) await this.cancelOwned(current);
      }),
    );
  }

  async interruptSupersededSupervisor(teamId: string) {
    const team = this.store.get(teamId);
    const stale = this.store
      .jobs(teamId)
      .filter(
        (job) =>
          job.kind === 'supervisor' && job.created_by_supervisor_term !== team.supervisor_term,
      );
    for (const job of stale) {
      if (activeJobs.has(job.status)) {
        this.dispatches.get(job.id)?.abort.abort();
        await this.dispatches.get(job.id)?.promise;
        if (activeJobs.has(this.store.getJob(job.id).status))
          await this.cancelOwned(this.store.getJob(job.id));
      }
    }
    this.wake();
  }

  close(): Promise<void> {
    return (this.closing ??= this.closeOwnedWork());
  }
  private async closeOwnedWork() {
    this.stopped = true;
    clearInterval(this.interval);
    this.closeSignal.abort();
    const teams = this.store.list();
    for (const team of teams)
      if (team.status === 'running')
        this.store.needsAttention(team.definition.id, 'TEAM_SCHEDULER_STOPPED');
    await Promise.all(teams.map((team) => this.cancelTeam(team.definition.id)));
    await this.processing?.catch(() => {});
    await Promise.all([...this.cancellations.values()]);
  }
}
