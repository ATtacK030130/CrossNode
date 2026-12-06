import type { DatabaseSync } from 'node:sqlite';
import { fail, id } from '../../contracts/src/index.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import { teamDefinitionSchema } from '../../teams/src/contracts.ts';
import type { TeamDefinition } from '../../teams/src/contracts.ts';
import { squadDefinitionSchema, squadProcedures, squadRunCreateSchema } from './contracts.ts';
import type { SquadDefinition, SquadRecord, SquadRunRecord } from './contracts.ts';

type Options = {
  assertAgentProfile?: (profileId: string, expectedRevision?: number) => void;
  now?: () => string;
};

/** Long-lived owner configuration. This store never starts a model or issues an execution grant. */
export class SquadStore {
  readonly db: DatabaseSync;
  private readonly options: Options;
  private savepoint = 0;
  constructor(db: DatabaseSync, options: Options = {}) {
    this.db = db;
    this.options = options;
    db.exec(`CREATE TABLE IF NOT EXISTS squads(
      id TEXT PRIMARY KEY, definition_json TEXT NOT NULL, revision INTEGER NOT NULL,
      archived INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS squad_revisions(
      squad_id TEXT NOT NULL, revision INTEGER NOT NULL, record_json TEXT NOT NULL,
      PRIMARY KEY(squad_id,revision)
    ); CREATE TABLE IF NOT EXISTS squad_member_identities(
      squad_id TEXT NOT NULL, member_id TEXT NOT NULL, agent_profile_id TEXT NOT NULL,
      PRIMARY KEY(squad_id,member_id), UNIQUE(squad_id,agent_profile_id)
    ); CREATE TABLE IF NOT EXISTS squad_runs(
      id TEXT PRIMARY KEY, squad_id TEXT NOT NULL, project_id TEXT NOT NULL, task_id TEXT NOT NULL,
      team_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, record_json TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS squad_runs_scope ON squad_runs(squad_id,project_id,task_id);`);
  }

  private now() {
    return this.options.now?.() ?? new Date().toISOString();
  }
  private transaction<T>(work: () => T): T {
    const savepoint = `squad_store_${++this.savepoint}`;
    this.db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = work();
      this.db.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.db.exec(`ROLLBACK TO ${savepoint}`);
      this.db.exec(`RELEASE ${savepoint}`);
      throw error;
    }
  }
  private identities(definition: SquadDefinition) {
    for (const member of definition.members) {
      const prior = this.db
        .prepare(
          'SELECT agent_profile_id FROM squad_member_identities WHERE squad_id=? AND member_id=?',
        )
        .get(definition.id, member.id);
      if (prior && prior.agent_profile_id !== member.agent_profile_id)
        fail('SCOPE_DENIED', 'A stable squad member cannot be rebound to another Agent profile.');
      const sameProfile = this.db
        .prepare(
          'SELECT member_id FROM squad_member_identities WHERE squad_id=? AND agent_profile_id=?',
        )
        .get(definition.id, member.agent_profile_id);
      if (sameProfile && sameProfile.member_id !== member.id)
        fail(
          'SCOPE_DENIED',
          'Rejoining an Agent profile must restore its original squad member identity.',
        );
      this.options.assertAgentProfile?.(member.agent_profile_id);
      this.db
        .prepare('INSERT OR IGNORE INTO squad_member_identities VALUES(?,?,?)')
        .run(definition.id, member.id, member.agent_profile_id);
    }
  }
  private recordRevision(record: SquadRecord) {
    this.db
      .prepare('INSERT INTO squad_revisions VALUES(?,?,?)')
      .run(record.definition.id, record.revision, JSON.stringify(record));
  }
  create(input: unknown): SquadRecord {
    const definition = squadDefinitionSchema.parse(input);
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM squads WHERE id=?').get(definition.id))
        fail('VERSION_CONFLICT', 'Squad ID already exists.');
      this.identities(definition);
      const now = this.now();
      this.db
        .prepare('INSERT INTO squads VALUES(?,?,1,0,?,?)')
        .run(definition.id, JSON.stringify(definition), now, now);
      const record = this.get(definition.id);
      this.recordRevision(record);
      return record;
    });
  }
  get(squadId: string): SquadRecord {
    id.parse(squadId);
    const row = this.db.prepare('SELECT * FROM squads WHERE id=?').get(squadId);
    if (!row) fail('NOT_FOUND', 'Squad not found.');
    return {
      definition: squadDefinitionSchema.parse(JSON.parse(String(row.definition_json))),
      revision: Number(row.revision),
      archived: Boolean(row.archived),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }
  list(input: { include_archived?: boolean } = {}): SquadRecord[] {
    const p = squadProcedures['squads.list'].parse(input);
    return this.db
      .prepare(
        `SELECT id FROM squads ${p.include_archived ? '' : 'WHERE archived=0'} ORDER BY created_at,id`,
      )
      .all()
      .map((row) => this.get(String(row.id)));
  }
  update(squadId: string, expectedRevision: number, input: unknown): SquadRecord {
    const p = squadProcedures['squads.update'].parse({
      squad_id: squadId,
      expected_revision: expectedRevision,
      definition: input,
    });
    return this.transaction(() => {
      const before = this.get(p.squad_id);
      if (before.revision !== p.expected_revision)
        fail('VERSION_CONFLICT', 'Squad changed. Reload before saving.');
      if (before.archived) fail('SQUAD_ARCHIVED', 'Archived squads cannot be edited.');
      if (p.definition.id !== p.squad_id) fail('SCOPE_DENIED', 'Squad identity cannot be changed.');
      this.identities(p.definition);
      this.db
        .prepare('UPDATE squads SET definition_json=?,revision=revision+1,updated_at=? WHERE id=?')
        .run(JSON.stringify(p.definition), this.now(), p.squad_id);
      const record = this.get(p.squad_id);
      this.recordRevision(record);
      return record;
    });
  }
  archive(squadId: string, expectedRevision: number): SquadRecord {
    const p = squadProcedures['squads.archive'].parse({
      squad_id: squadId,
      expected_revision: expectedRevision,
    });
    return this.transaction(() => {
      const before = this.get(p.squad_id);
      if (before.revision !== p.expected_revision)
        fail('VERSION_CONFLICT', 'Squad changed. Reload before archiving.');
      if (before.archived) return before;
      this.db
        .prepare('UPDATE squads SET archived=1,revision=revision+1,updated_at=? WHERE id=?')
        .run(this.now(), p.squad_id);
      const record = this.get(p.squad_id);
      this.recordRevision(record);
      return record;
    });
  }
  history(squadId: string, limit = 20): SquadRecord[] {
    const p = squadProcedures['squads.history'].parse({ squad_id: squadId, limit });
    this.get(p.squad_id);
    return this.db
      .prepare(
        'SELECT record_json FROM squad_revisions WHERE squad_id=? ORDER BY revision DESC LIMIT ?',
      )
      .all(p.squad_id, p.limit)
      .map((row) => JSON.parse(String(row.record_json)));
  }

  createRun(input: unknown): SquadRunRecord {
    const p = squadRunCreateSchema.parse(input);
    const requestHash = hash(canonical(p));
    return this.transaction(() => {
      // Retry recognition precedes live profile, archived-state and current-squad checks.
      const existing = this.db.prepare('SELECT request_hash FROM squad_runs WHERE id=?').get(p.id);
      if (existing) {
        if (existing.request_hash !== requestHash)
          fail('IDEMPOTENCY_CONFLICT', 'Run ID already belongs to a different request.');
        return this.getRun(p.id);
      }
      const squad = this.get(p.squad_id);
      if (squad.archived) fail('SQUAD_ARCHIVED', 'Archived squads cannot create new runs.');
      if (squad.revision !== p.expected_squad_revision)
        fail('VERSION_CONFLICT', 'Squad changed before run creation.');
      const selected = p.members.map((member) => {
        const source = squad.definition.members.find((item) => item.id === member.member_id);
        if (!source)
          fail('SCOPE_DENIED', 'Run participants must belong to the selected squad revision.');
        this.options.assertAgentProfile?.(
          source.agent_profile_id,
          member.expected_profile_revision,
        );
        return {
          ...member,
          agent_profile_id: source.agent_profile_id,
          runtime_options: member.runtime_options ?? source.runtime_options,
        };
      });
      if (!selected.some((member) => member.member_id === squad.definition.supervisor_member_id))
        fail('SCOPE_DENIED', 'Run participants must include the owner-appointed supervisor.');
      const now = this.now();
      const record: SquadRunRecord = {
        id: p.id,
        squad_id: p.squad_id,
        squad_revision: squad.revision,
        squad_snapshot: squad.definition,
        project_id: p.project_id,
        task_id: p.task_id,
        goal: p.goal,
        supervisor_member_id: squad.definition.supervisor_member_id,
        members: selected,
        limits: p.limits,
        team_id: 'squad-run-' + p.id,
        binding_state: 'pending',
        created_at: now,
        updated_at: now,
      };
      this.db
        .prepare('INSERT INTO squad_runs VALUES(?,?,?,?,?,?,?)')
        .run(
          p.id,
          p.squad_id,
          p.project_id,
          p.task_id,
          record.team_id,
          requestHash,
          JSON.stringify(record),
        );
      return this.getRun(p.id);
    });
  }
  getRun(runId: string): SquadRunRecord {
    id.parse(runId);
    const row = this.db.prepare('SELECT record_json FROM squad_runs WHERE id=?').get(runId);
    if (!row) fail('NOT_FOUND', 'Squad run not found.');
    return JSON.parse(String(row.record_json));
  }
  listRuns(
    input: { squad_id?: string; project_id?: string; task_id?: string } = {},
  ): SquadRunRecord[] {
    const p = squadProcedures['squads.runs.list'].parse(input);
    const clauses: string[] = [],
      values: string[] = [];
    for (const key of ['squad_id', 'project_id', 'task_id'] as const)
      if (p[key]) {
        clauses.push(key + '=?');
        values.push(p[key]!);
      }
    return this.db
      .prepare(
        'SELECT record_json FROM squad_runs' +
          (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') +
          ' ORDER BY id',
      )
      .all(...values)
      .map((row) => JSON.parse(String(row.record_json)));
  }
  bindRun(runId: string, teamId: string): SquadRunRecord {
    id.parse(teamId);
    return this.transaction(() => {
      const record = this.getRun(runId);
      if (record.team_id !== teamId)
        fail('SCOPE_DENIED', 'A run can bind only its own deterministic execution Team.');
      if (record.binding_state === 'bound') return record;
      record.binding_state = 'bound';
      record.updated_at = this.now();
      this.db
        .prepare('UPDATE squad_runs SET record_json=? WHERE id=?')
        .run(JSON.stringify(record), runId);
      return record;
    });
  }
  /** A compatibility projection. Assignments, not this legacy role, describe actual work. */
  teamDefinition(runId: string): TeamDefinition {
    const run = this.getRun(runId);
    return teamDefinitionSchema.parse({
      id: run.team_id,
      project_id: run.project_id,
      task_id: run.task_id,
      name: run.squad_snapshot.name,
      goal: run.goal,
      supervisor_member_id: run.supervisor_member_id,
      members: run.members.map(({ member_id, agent_profile_id, ...member }) => ({
        id: member_id,
        agent_profile_id,
        role: 'reviewer',
        ...member,
      })),
      limits: run.limits,
    });
  }
}
