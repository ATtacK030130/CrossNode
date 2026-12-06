import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { CrossnodeError, fail, id, publicError } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import { teamScopeSchema, type TeamDefinition } from '../../teams/src/contracts.ts';
import type { SquadService } from './squad-service.ts';
import type { Tasks } from './tasks.ts';
import type { AgentProfiles } from './agent-profiles.ts';
import type { Host } from '../../p0-host/src/host.ts';
import type { SquadDefinition, SquadRunMember } from '../../squads/src/contracts.ts';
import { permissionModeSchema, permissionAuthorization, type PermissionMode } from '../../contracts/src/permissions.ts';
import type { TeamPermissions } from './team-permissions.ts';
import { ConversationChanges, type ChangeSession } from './conversation-changes.ts';

const version = z.number().int().positive();
export const teamConversationProcedures = {
  'team_conversations.create': z
    .object({
      id,
      project_id: id,
      squad_id: id,
      expected_squad_revision: version,
      authorization: z.enum(['project', 'read']).default('project'),
      permission_mode: permissionModeSchema.optional(),
      full_access_confirmed: z.boolean().optional(),
    })
    .strict(),
  'team_conversations.get': z.object({ conversation_id: id }).strict(),
  'team_conversations.mark_read': z.object({ conversation_id: id }).strict(),
  'team_conversations.changes_summary': z.object({ conversation_id: id, session_id: id.optional() }).strict(),
  'team_conversations.changes_detail': z.object({ conversation_id: id, session_id: id.optional(), file_id: id }).strict(),
  'team_conversations.from_run': z.object({ run_id: id }).strict(),
  'team_conversations.archive': z.object({conversation_id: id, expected_revision: version, archived: z.boolean()}).strict(),
  'team_conversations.delete': z.object({conversation_id: id, expected_revision: version}).strict(),
  'team_conversations.restore': z.object({conversation_id: id, expected_revision: version}).strict(),
  'team_conversations.purge': z.object({conversation_id: id, expected_revision: version}).strict(),
  'team_conversations.permissions': z.object({conversation_id:id,expected_revision:version,permission_mode:permissionModeSchema,full_access_confirmed:z.boolean().default(false)}).strict(),
  'team_conversations.list': z
    .object({
      project_id: id,
      limit: z.number().int().min(1).max(100).default(100),
      before: id.optional(),
      include_archived: z.boolean().default(false),
    })
    .strict(),
  'team_conversations.list_deleted': z
    .object({
      project_id: id,
      limit: z.number().int().min(1).max(100).default(100),
      before: id.optional(),
    })
    .strict(),
  'team_conversations.list_archived': z
    .object({
      project_id: id.optional(),
      limit: z.number().int().min(1).max(100).default(100),
      before: id.optional(),
    })
    .strict(),
  'team_conversations.update': z
    .object({
      conversation_id: id,
      expected_revision: version,
      title: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[^\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+$/),
    })
    .strict(),
  'team_conversations.send': z
    .object({
      conversation_id: id,
      expected_revision: version,
      id,
      text: z.string().trim().min(1).max(20000),
      idempotency_key: id,
      expected_team_revision: version.optional(),
    })
    .strict(),
} as const;
type Create = z.infer<(typeof teamConversationProcedures)['team_conversations.create']>;
type Send = z.infer<(typeof teamConversationProcedures)['team_conversations.send']>;
interface StoredChat {
  id: string;
  project_id: string;
  squad_id: string;
  squad_revision: number;
  squad_snapshot: SquadDefinition;
  members: SquadRunMember[];
  authorization: 'project' | 'read';
  permission_mode?:PermissionMode;
  title: string;
  revision: number;
  title_source: 'default' | 'message' | 'manual';
  task_id: string | null;
  run_id: string | null;
  phase: 'empty' | 'preparing' | 'ready' | 'needs_attention';
  created_at: string;
  updated_at: string;
  archived_at?: string | null;
  deleted_at?: string | null;
}
type SendStage =
  | 'recorded'
  | 'task_bound'
  | 'run_created'
  | 'start_requested'
  | 'send_requested'
  | 'committed'
  | 'rejected'
  | 'legacy';
interface SendPlan {
  kind: 'first' | 'followup';
  task_id: string;
  run_id: string;
  title: string;
  team_id?: string;
  expected_team_revision?: number;
  legacy?: boolean;
  limits?: TeamDefinition['limits'];
}
const conversationLimits: TeamDefinition['limits'] = {
  max_concurrent: null, max_jobs: null, max_supervisor_rounds: null,
};
function legacyConversationLimits(limits: TeamDefinition['limits']) {
  return limits.max_concurrent === 2 && limits.max_jobs === 80 && limits.max_supervisor_rounds === 16;
}
interface SendJournal {
  request_hash: string;
  state: 'pending' | 'succeeded' | 'rejected';
  stage: SendStage;
  request: Send | null;
  plan: SendPlan | null;
  error: { code: string; message: string } | null;
}

/** An empty Team conversation does not create a task, grant, session or model request. */
export class TeamConversations {
  permissionsService?:TeamPermissions;
  private changes?: ConversationChanges;
  private inflight = new Map<string, Promise<ReturnType<TeamConversations['get']>>>();
  private db: DatabaseSync;
  private squads: SquadService;
  private tasks: Tasks;
  private profiles: AgentProfiles;
  private ports: { host(id: string): Host; event(kind: string, payload: unknown): void };
  private savepoint = 0;
  constructor(
    db: DatabaseSync,
    squads: SquadService,
    tasks: Tasks,
    profiles: AgentProfiles,
    ports: { host(id: string): Host; event(kind: string, payload: unknown): void },
  ) {
    this.db = db;
    this.squads = squads;
    this.tasks = tasks;
    this.profiles = profiles;
    this.ports = ports;
    db.exec(`CREATE TABLE IF NOT EXISTS team_conversations(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS team_conversations_run ON team_conversations(json_extract(payload_json,'$.run_id'));
      CREATE INDEX IF NOT EXISTS team_conversations_project_deleted ON team_conversations(project_id,json_extract(payload_json,'$.deleted_at') DESC,id DESC)
      WHERE json_extract(payload_json,'$.deleted_at') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS team_conversations_project_archived ON team_conversations(project_id,json_extract(payload_json,'$.archived_at') DESC,id DESC)
      WHERE json_extract(payload_json,'$.archived_at') IS NOT NULL AND json_extract(payload_json,'$.deleted_at') IS NULL;
      CREATE INDEX IF NOT EXISTS team_conversations_archived ON team_conversations(json_extract(payload_json,'$.archived_at') DESC,id DESC)
      WHERE json_extract(payload_json,'$.archived_at') IS NOT NULL AND json_extract(payload_json,'$.deleted_at') IS NULL;
      CREATE TABLE IF NOT EXISTS team_conversation_auto_resume_boundaries(
      conversation_id TEXT NOT NULL,team_id TEXT NOT NULL,job_id TEXT NOT NULL,restored_at TEXT NOT NULL,
      PRIMARY KEY(conversation_id,job_id));
      CREATE INDEX IF NOT EXISTS team_conversation_auto_resume_jobs ON team_conversation_auto_resume_boundaries(team_id,job_id);
      CREATE TABLE IF NOT EXISTS team_conversation_sends(conversation_id TEXT NOT NULL,intent_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(conversation_id,intent_key));
      CREATE TABLE IF NOT EXISTS team_conversation_purges(conversation_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,purged_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_reads(conversation_id TEXT PRIMARY KEY,read_at TEXT NOT NULL);`);
    db.prepare(
      `INSERT OR IGNORE INTO conversation_reads(conversation_id,read_at)
       SELECT id,? FROM team_conversations`,
    ).run(new Date().toISOString());
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(team_conversation_sends)')
        .all()
        .map((row) => String(row.name)),
    );
    for (const [name, definition] of Object.entries({
      request_json: 'TEXT',
      plan_json: 'TEXT',
      stage: "TEXT NOT NULL DEFAULT 'legacy'",
      error_json: 'TEXT',
    }))
      if (!columns.has(name))
        db.exec(`ALTER TABLE team_conversation_sends ADD COLUMN ${name} ${definition}`);
    // An interrupted launch is observable; never relaunch it merely because the process restarted.
    for (const row of db.prepare('SELECT id,payload_json FROM team_conversations').all()) {
      const value = JSON.parse(String(row.payload_json)) as StoredChat;
      if (value.phase === 'preparing') this.save({ ...value, phase: 'needs_attention' });
    }
    this.migrateLegacyLimits();
  }
  /** Only the original generated send proves these limits were implicit, not owner-selected. */
  private migrateLegacyLimits(conversationId?: string) {
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('teams','squad_runs')").all();
    if (tables.length !== 2) return;
    const rows = this.db.prepare(`SELECT c.id,c.payload_json,s.plan_json,r.id AS run_id,r.team_id
      FROM team_conversations c JOIN team_conversation_sends s ON s.conversation_id=c.id
      JOIN squad_runs r ON r.id=json_extract(s.plan_json,'$.run_id')
      JOIN teams t ON t.id=r.team_id
      WHERE json_extract(s.plan_json,'$.kind')='first'
        AND json_type(s.plan_json,'$.limits') IS NULL
        AND NOT EXISTS (SELECT 1 FROM team_conversation_sends pending
          WHERE pending.conversation_id=c.id AND pending.state='pending')
        ${conversationId ? 'AND c.id=?' : ''}`).all(...(conversationId ? [conversationId] : []));
    for (const row of rows) {
      const record = JSON.parse(String(row.payload_json)) as StoredChat;
      const plan = JSON.parse(String(row.plan_json)) as SendPlan;
      const suffix = hash(record.id).slice(7, 39);
      if (plan.run_id !== 'teamchat-run-' + suffix || plan.task_id !== 'teamchat-task-' + suffix ||
        (record.run_id !== null && record.run_id !== plan.run_id)) continue;
      const run = this.squads.store.getRun(String(row.run_id));
      const team = this.squads.teams.store.get(String(row.team_id));
      // An unfinished first start still owns revision 1; migrate after its explicit recovery.
      if (team.status === 'draft') continue;
      if (run.project_id !== record.project_id || run.task_id !== plan.task_id ||
        team.definition.project_id !== record.project_id || team.definition.task_id !== plan.task_id ||
        !legacyConversationLimits(run.limits) || !legacyConversationLimits(team.definition.limits)) continue;
      // A manually edited draft is ambiguous even when its numbers happen to match old defaults.
      if (this.db.prepare("SELECT 1 FROM team_events WHERE team_id=? AND kind IN ('team.updated','team.limits_changed') LIMIT 1").get(run.team_id)) continue;
      this.squads.teams.store.migrateConversationLimits(run.team_id, team.revision, conversationLimits);
    }
  }

  private firstRunLimits(plan: SendPlan) {
    if (plan.limits !== undefined) return plan.limits;
    // A pre-upgrade create may have committed before its send journal advanced.
    // Replay its original creation snapshot, not the now-effective Team limits.
    return this.db.prepare('SELECT 1 FROM squad_runs WHERE id=?').get(plan.run_id)
      ? this.squads.store.getRun(plan.run_id).limits
      : conversationLimits;
  }
  private parseStored(payloadJson: string): StoredChat {
    const value = JSON.parse(payloadJson) as StoredChat;
    value.archived_at ??= null;
    value.deleted_at ??= null;
    // Older records did not mark manual names. Preserve every non-default name.
    value.title_source ??=
      value.title === '与' + (value.squad_snapshot?.name ?? '') + '的会话' ? 'default' : 'manual';
    return value;
  }
  private stored(chatId: string): StoredChat {
    const row = this.db
      .prepare('SELECT payload_json FROM team_conversations WHERE id=?')
      .get(chatId);
    if (!row) fail('NOT_FOUND', 'Team conversation not found.');
    return this.parseStored(String(row.payload_json));
  }
  private save(value: StoredChat, notify = true) {
    value.updated_at = new Date().toISOString();
    this.db
      .prepare('UPDATE team_conversations SET payload_json=?,updated_at=? WHERE id=?')
      .run(JSON.stringify(value), value.updated_at, value.id);
    if (notify)
      this.notify('team_conversation.updated', {
        conversation_id: value.id,
        project_id: value.project_id,
      });
  }
  private notify(kind: string, payload: unknown) {
    // UI invalidation is not part of the mutation acknowledgement. Reads recover a missed event.
    try {
      this.ports.event(kind, payload);
    } catch {}
  }
  private transaction<T>(work: () => T): T {
    const name = 'team_conversation_write_' + ++this.savepoint;
    this.db.exec('SAVEPOINT ' + name);
    try {
      const result = work();
      this.db.exec('RELEASE ' + name);
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK TO ' + name);
      this.db.exec('RELEASE ' + name);
      throw error;
    }
  }
  private journal(chatId: string, key: string): SendJournal | null {
    const row = this.db
      .prepare('SELECT * FROM team_conversation_sends WHERE conversation_id=? AND intent_key=?')
      .get(chatId, key);
    return row
      ? {
          request_hash: String(row.request_hash),
          state: row.state as SendJournal['state'],
          stage: row.stage as SendStage,
          request: row.request_json ? JSON.parse(String(row.request_json)) : null,
          plan: row.plan_json ? JSON.parse(String(row.plan_json)) : null,
          error: row.error_json ? JSON.parse(String(row.error_json)) : null,
        }
      : null;
  }
  private stage(input: Send, stage: SendStage) {
    this.db
      .prepare(
        'UPDATE team_conversation_sends SET stage=?,error_json=NULL WHERE conversation_id=? AND intent_key=?',
      )
      .run(stage, input.conversation_id, input.idempotency_key);
  }
  get(chatId: string) {
    const value = this.stored(chatId);
    const run = value.run_id ? this.squads.getRun(value.run_id) : null;
    const pending = this.db
      .prepare(
        "SELECT intent_key,stage,request_json,error_json FROM team_conversation_sends WHERE conversation_id=? AND state='pending' ORDER BY rowid LIMIT 1",
      )
      .get(chatId);
    const status = run?.status ?? (value.phase === 'needs_attention' ? 'needs_attention' : 'draft');
    const readAt = this.db
      .prepare('SELECT read_at FROM conversation_reads WHERE conversation_id=?')
      .get(chatId)?.read_at;
    const unread =
      !value.deleted_at &&
      !value.archived_at &&
      ['succeeded', 'failed'].includes(String(status)) &&
      String(value.updated_at) > String(readAt ?? value.created_at);
    return {
      ...value,
      archived: !!value.archived_at,
      deleted: !!value.deleted_at,
      unread,
      attention: status === 'needs_attention' ? ('input' as const) : ('none' as const),
      permission_mode: run?.binding_state==='bound' && this.permissionsService ? this.permissionsService.mode(this.squads.teams.store.get(run.team_id)) : value.permission_mode,
      permissions: run?.binding_state==='bound' && this.permissionsService ? this.permissionsService.view(this.squads.teams.store.get(run.team_id)) : {mode:value.permission_mode ?? 'legacy',scope:value.permission_mode==='full_access'?'execution_node' as const:'project' as const,pending_effect:false,execution_node_id:''},
      run,
      status,
      pending_send: pending
        ? {
            idempotency_key: String(pending.intent_key),
            stage: String(pending.stage),
            request: pending.request_json
              ? (JSON.parse(String(pending.request_json)) as Send)
              : null,
            error: pending.error_json
              ? (JSON.parse(String(pending.error_json)) as { code: string; message: string })
              : null,
          }
        : null,
    };
  }
  private changeSessions(conversationId: string, sessionId?: string) {
    const chat = this.stored(conversationId);
    let sessions: ChangeSession[] = [];
    if (chat.run_id) {
      const run = this.squads.store.getRun(chat.run_id);
      if (run.project_id !== chat.project_id)
        fail('SCOPE_DENIED', 'This execution run belongs to another project.');
      // Jobs preserve the execution identity; contributions may repeat it for each responsibility.
      const unique = new Map<string, ChangeSession>();
      for (const job of this.squads.teams.store.jobs(run.team_id))
        if (job.session_id) unique.set(job.session_id, {id: job.session_id, member_id: job.member_id});
      sessions = [...unique.values()];
    }
    if (sessionId && !sessions.some(session => session.id === sessionId))
      fail('SCOPE_DENIED', 'This execution does not belong to the team conversation.');
    return {projectId: chat.project_id, sessions};
  }
  changesSummary(input: unknown) {
    const {conversation_id, session_id} = teamConversationProcedures['team_conversations.changes_summary'].parse(input);
    const {projectId, sessions} = this.changeSessions(conversation_id, session_id);
    this.changes ??= new ConversationChanges(this.db, this.ports.host);
    return this.changes.summary(projectId, sessions, session_id);
  }
  changesDetail(input: unknown) {
    const {conversation_id, session_id, file_id} = teamConversationProcedures['team_conversations.changes_detail'].parse(input);
    const {projectId, sessions} = this.changeSessions(conversation_id, session_id);
    this.changes ??= new ConversationChanges(this.db, this.ports.host);
    return this.changes.detail(projectId, sessions, file_id, session_id);
  }
  releaseChangeCache(projectId?: string) {
    this.changes?.release(projectId);
  }
  markRead(input: unknown): { read_at: string } {
    const { conversation_id } = teamConversationProcedures['team_conversations.mark_read'].parse(input);
    this.stored(conversation_id);
    const read_at = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO conversation_reads(conversation_id,read_at) VALUES(?,?)
         ON CONFLICT(conversation_id) DO UPDATE SET read_at=excluded.read_at`,
      )
      .run(conversation_id, read_at);
    return { read_at };
  }
  private forEachChunk<T>(items: T[], size: number, fn: (chunk: T[]) => void): void {
    for (let i = 0; i < items.length; i += size) fn(items.slice(i, i + size));
  }
  private hydrateMany(rows: Array<Record<string, unknown>>) {
    if (!rows.length) return [];
    const stored = rows.map((row) => this.parseStored(String(row.payload_json)));
    const ids = stored.map((item) => item.id);
    const pendingById = new Map<string, Record<string, unknown>>();
    const readAtById = new Map<string, string>();
    this.forEachChunk(ids, 200, (chunk) => {
      const placeholders = chunk.map(() => '?').join(',');
      for (const row of this.db
        .prepare(
          `SELECT conversation_id,intent_key,stage,request_json,error_json FROM team_conversation_sends WHERE conversation_id IN (${placeholders}) AND state='pending' ORDER BY rowid`,
        )
        .all(...chunk)) {
        const convId = String(row.conversation_id);
        if (!pendingById.has(convId)) pendingById.set(convId, row);
      }
      for (const row of this.db
        .prepare(`SELECT conversation_id,read_at FROM conversation_reads WHERE conversation_id IN (${placeholders})`)
        .all(...chunk)) {
        if (row.read_at != null) readAtById.set(String(row.conversation_id), String(row.read_at));
      }
    });
    const teamCache = new Map<string, ReturnType<SquadService['teams']['store']['get']>>();
    const getTeam = (teamId: string) => {
      let cached = teamCache.get(teamId);
      if (!cached) {
        cached = this.squads.teams.store.get(teamId);
        teamCache.set(teamId, cached);
      }
      return cached;
    };
    return stored.map((value) => {
      const run = value.run_id ? this.squads.getRun(value.run_id) : null;
      const pending = pendingById.get(value.id);
      const status = run?.status ?? (value.phase === 'needs_attention' ? 'needs_attention' : 'draft');
      const readAt = readAtById.get(value.id);
      const unread =
        !value.deleted_at &&
        !value.archived_at &&
        ['succeeded', 'failed'].includes(String(status)) &&
        String(value.updated_at) > String(readAt ?? value.created_at);
      const boundTeam = run?.binding_state === 'bound' && this.permissionsService ? getTeam(run.team_id) : null;
      return {
        ...value,
        archived: !!value.archived_at,
        deleted: !!value.deleted_at,
        unread,
        attention: status === 'needs_attention' ? ('input' as const) : ('none' as const),
        permission_mode: boundTeam ? this.permissionsService!.mode(boundTeam) : value.permission_mode,
        permissions: boundTeam
          ? this.permissionsService!.view(boundTeam)
          : {
              mode: value.permission_mode ?? 'legacy',
              scope: value.permission_mode === 'full_access' ? ('execution_node' as const) : ('project' as const),
              pending_effect: false,
              execution_node_id: '',
            },
        run,
        status,
        pending_send: pending
          ? {
              idempotency_key: String(pending.intent_key),
              stage: String(pending.stage),
              request: pending.request_json
                ? (JSON.parse(String(pending.request_json)) as Send)
                : null,
              error: pending.error_json
                ? (JSON.parse(String(pending.error_json)) as { code: string; message: string })
                : null,
            }
          : null,
      };
    });
  }
  unreadCounts(): Array<{ project_id: string; unread: number; attention: number }> {
    const rows = this.db
      .prepare(
        "SELECT payload_json FROM team_conversations WHERE json_extract(payload_json,'$.deleted_at') IS NULL AND json_extract(payload_json,'$.archived_at') IS NULL",
      )
      .all();
    if (!rows.length) return [];
    const stored = rows.map((row) => this.parseStored(String(row.payload_json)));
    const readAtById = new Map<string, string>();
    this.forEachChunk(
      stored.map((item) => item.id),
      200,
      (chunk) => {
        for (const row of this.db
          .prepare(`SELECT conversation_id,read_at FROM conversation_reads WHERE conversation_id IN (${chunk.map(() => '?').join(',')})`)
          .all(...chunk)) {
          if (row.read_at != null) readAtById.set(String(row.conversation_id), String(row.read_at));
        }
      },
    );
    const counts = new Map<string, { unread: number; attention: number }>();
    for (const value of stored) {
      const run = value.run_id ? this.squads.getRun(value.run_id) : null;
      const status = run?.status ?? (value.phase === 'needs_attention' ? 'needs_attention' : 'draft');
      const readAt = readAtById.get(value.id);
      const unread =
        ['succeeded', 'failed'].includes(String(status)) &&
        String(value.updated_at) > String(readAt ?? value.created_at);
      const attention = status === 'needs_attention' ? 'input' : 'none';
      if (!unread && attention === 'none') continue;
      const count = counts.get(value.project_id) ?? { unread: 0, attention: 0 };
      if (unread) count.unread++;
      if (attention !== 'none') count.attention++;
      counts.set(value.project_id, count);
    }
    return [...counts].map(([project_id, count]) => ({ project_id, ...count }));
  }
  list(input: z.infer<(typeof teamConversationProcedures)['team_conversations.list']>) {
    const params: (string | number)[] = [input.project_id];
    let where = "project_id=? AND json_extract(payload_json,'$.deleted_at') IS NULL";
    if (!input.include_archived) where += " AND json_extract(payload_json,'$.archived_at') IS NULL";
    if (input.before) {
      const before = this.stored(input.before);
      if (before.project_id !== input.project_id)
        fail('SCOPE_DENIED', 'Conversation cursor belongs to another project.');
      where += ' AND (created_at<? OR (created_at=? AND id<?))';
      params.push(before.created_at, before.created_at, before.id);
    }
    const rows = this.db
      .prepare(
        'SELECT payload_json FROM team_conversations WHERE ' +
          where +
          ' ORDER BY created_at DESC,id DESC LIMIT ?',
      )
      .all(...params, input.limit);
    return this.hydrateMany(rows);
  }
  listDeleted(input: unknown) {
    const args = teamConversationProcedures['team_conversations.list_deleted'].parse(input);
    const params: (string | number)[] = [args.project_id];
    let where = "project_id=? AND json_extract(payload_json,'$.deleted_at') IS NOT NULL";
    if (args.before) {
      const cursor = this.stored(args.before);
      if (cursor.project_id !== args.project_id)
        fail('SCOPE_DENIED', 'Conversation cursor belongs to another project.');
      if (!cursor.deleted_at)
        fail('INVALID_CURSOR', 'This recycle-bin cursor has been restored. Reload the deleted conversation list.');
      where += " AND (json_extract(payload_json,'$.deleted_at')<? OR (json_extract(payload_json,'$.deleted_at')=? AND id<?))";
      params.push(cursor.deleted_at, cursor.deleted_at, cursor.id);
    }
    const rows = this.db
      .prepare('SELECT payload_json FROM team_conversations WHERE ' + where + " ORDER BY json_extract(payload_json,'$.deleted_at') DESC,id DESC LIMIT ?")
      .all(...params, args.limit);
    return this.hydrateMany(rows);
  }
  listArchived(input: unknown) {
    const args = teamConversationProcedures['team_conversations.list_archived'].parse(input);
    const params: (string | number)[] = [];
    let where = "json_extract(payload_json,'$.archived_at') IS NOT NULL AND json_extract(payload_json,'$.deleted_at') IS NULL";
    if (args.project_id) {
      where += ' AND project_id=?';
      params.push(args.project_id);
    }
    if (args.before) {
      const row = this.db.prepare('SELECT payload_json FROM team_conversations WHERE id=?').get(args.before);
      if (!row) fail('INVALID_CURSOR', 'This archived conversation no longer exists. Reload the archive list.');
      const cursor = JSON.parse(String(row.payload_json)) as StoredChat;
      if (args.project_id && cursor.project_id !== args.project_id)
        fail('SCOPE_DENIED', 'Conversation cursor belongs to another project.');
      if (!cursor.archived_at || cursor.deleted_at)
        fail('INVALID_CURSOR', 'This conversation is no longer in the archive list. Reload the archive list.');
      where += " AND (json_extract(payload_json,'$.archived_at')<? OR (json_extract(payload_json,'$.archived_at')=? AND id<?))";
      params.push(cursor.archived_at, cursor.archived_at, cursor.id);
    }
    const rows = this.db
      .prepare('SELECT payload_json FROM team_conversations WHERE ' + where + " ORDER BY json_extract(payload_json,'$.archived_at') DESC,id DESC LIMIT ?")
      .all(...params, args.limit);
    return this.hydrateMany(rows);
  }
  create(input: Create) {
    const digest = hash(canonical(input));
    const prior = this.db
      .prepare('SELECT request_hash FROM team_conversations WHERE id=?')
      .get(input.id);
    if (prior) {
      if (prior.request_hash !== digest)
        fail('VERSION_CONFLICT', 'Conversation ID belongs to a different selection.');
      return this.get(input.id);
    }
    const host = this.ports.host(input.project_id),
      squad = this.squads.store.get(input.squad_id);
    if (squad.archived || squad.revision !== input.expected_squad_revision)
      fail('VERSION_CONFLICT', 'Squad changed; reload before creating the conversation.');
    const scope = teamScopeSchema.parse(
      input.permission_mode ? permissionAuthorization(input.permission_mode,host.config.command_profiles.map(p=>p.id)) : input.authorization === 'project'
        ? {
            modes: ['read', 'edit', 'execute'],
            command_profiles: host.config.command_profiles.map((item) => item.id),
            approval_tools: [],
          }
        : { modes: ['read'], command_profiles: [], approval_tools: [] },
    );
    const members = squad.definition.members.map((member) => {
      const profile = this.profiles.get(member.agent_profile_id);
      if (profile.archived_at)
        fail('SCOPE_DENIED', 'Archived profiles cannot join new conversations.');
      return {
        member_id: member.id,
        agent_profile_id: profile.id,
        expected_profile_revision: profile.revision,
        scope,
        runtime_options: member.runtime_options,
        disabled_extension_ids: [],
      };
    });
    const now = new Date().toISOString();
    const record: StoredChat = {
      id: input.id,
      project_id: input.project_id,
      squad_id: input.squad_id,
      squad_revision: squad.revision,
      squad_snapshot: squad.definition,
      members,
      authorization: input.authorization,
      ...(input.permission_mode?{permission_mode:input.permission_mode}:{}),
      title: '与' + squad.definition.name + '的会话',
      revision: 1,
      title_source: 'default',
      task_id: null,
      run_id: null,
      phase: 'empty',
      created_at: now,
      updated_at: now,
    };
    this.db
      .prepare('INSERT INTO team_conversations VALUES(?,?,?,?,?,?)')
      .run(record.id, record.project_id, digest, JSON.stringify(record), now, now);
    this.db
      .prepare('INSERT OR IGNORE INTO conversation_reads(conversation_id,read_at) VALUES(?,?)')
      .run(record.id, now);
    this.notify('team_conversation.created', {
      conversation_id: record.id,
      project_id: record.project_id,
    });
    return this.get(record.id);
  }
  update(input: z.infer<(typeof teamConversationProcedures)['team_conversations.update']>) {
    const record = this.stored(input.conversation_id);
    this.assertWritable(record);
    if (record.revision !== input.expected_revision)
      fail('VERSION_CONFLICT', 'Conversation changed.');
    this.save({
      ...record,
      title: input.title,
      title_source: 'manual',
      revision: record.revision + 1,
    });
    return this.get(record.id);
  }
  async setPermissions(input:z.infer<(typeof teamConversationProcedures)['team_conversations.permissions']>) {
    const record=this.stored(input.conversation_id);
    this.assertWritable(record);
    if(record.revision!==input.expected_revision)fail('VERSION_CONFLICT','Conversation changed; reload before changing permissions.');
    if(['preparing','needs_attention'].includes(record.phase))fail('STATE_UNKNOWN','Resolve the original send before changing permissions.');
    const host=this.ports.host(record.project_id);
    if(record.run_id) {
      if(!this.permissionsService)fail('UNSUPPORTED','Team permission service is unavailable.');
      const run=this.squads.getRun(record.run_id);
      if(run.binding_state!=='bound')fail('BUSY','Finish binding the team before changing its permissions.');
      await this.permissionsService.update({team_id:run.team_id,expected_revision:run.team_revision!,permission_mode:input.permission_mode,full_access_confirmed:input.full_access_confirmed});
    }
    const current=this.stored(record.id);
    this.save({...current,permission_mode:input.permission_mode,authorization:input.permission_mode==='read_only'?'read':'project',
      members:current.run_id?current.members:current.members.map(member=>({...member,scope:{...member.scope,...permissionAuthorization(input.permission_mode,host.config.command_profiles.map(p=>p.id))}})),revision:current.revision+1});
    return this.get(record.id);
  }
  async send(input: Send) {
    this.assertWritable(this.stored(input.conversation_id));
    const key = JSON.stringify([input.conversation_id, input.idempotency_key]);
    const digest = hash(canonical(input));
    const prior = this.journal(input.conversation_id, input.idempotency_key);
    if (prior) {
      if (prior.request_hash !== digest)
        fail('IDEMPOTENCY_CONFLICT', 'The original send payload must be reused.');
      if (prior.state === 'succeeded') return this.get(input.conversation_id);
      if (prior.state === 'rejected') {
        const error = new CrossnodeError(
          prior.error?.code ?? 'INVALID_REQUEST',
          prior.error?.message ?? 'This send was rejected.',
        );
        markRequestRejected(error);
        throw error;
      }
      if (this.inflight.has(key)) return this.inflight.get(key)!;
      // The original explicit retry repairs journal bookkeeping. Restart alone never launches work.
      if (!prior.plan || !prior.request) this.upgradeLegacy(input);
    } else {
      const record = this.stored(input.conversation_id);
      if (record.revision !== input.expected_revision)
        fail('VERSION_CONFLICT', 'Conversation changed.');
      if (
        record.phase === 'preparing' ||
        record.phase === 'needs_attention' ||
        this.db
          .prepare(
            "SELECT 1 FROM team_conversation_sends WHERE conversation_id=? AND state='pending'",
          )
          .get(record.id)
      )
        fail(
          'STATE_UNKNOWN',
          'Recover the previous send with its original request before starting another round.',
        );
      this.ports.host(record.project_id);
      const plan = this.plan(record, input);
      this.transaction(() => {
        this.db
          .prepare(
            'INSERT INTO team_conversation_sends(conversation_id,intent_key,request_hash,state,request_json,plan_json,stage) VALUES(?,?,?,?,?,?,?)',
          )
          .run(
            record.id,
            input.idempotency_key,
            digest,
            'pending',
            JSON.stringify(input),
            JSON.stringify(plan),
            'recorded',
          );
        this.save({ ...record, phase: 'preparing', revision: record.revision + 1 }, false);
      });
      this.notify('team_conversation.updated', {
        conversation_id: record.id,
        project_id: record.project_id,
      });
    }
    const promise = this.performSend(input)
      .catch((error) => this.sendFailed(input, error))
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }
  /** Attach an existing run to a conversation without issuing grants or starting work. */
  fromRun(runId: string) {
    const prior = this.db.prepare("SELECT id FROM team_conversations WHERE json_extract(payload_json,'$.run_id')=? LIMIT 1").get(runId);
    if (prior) return this.get(String(prior.id));
    const run = this.squads.getRun(runId);
    const conversationId = 'teamchat-import-' + hash(runId).replace(/^sha256:/, '').slice(0, 48);
    const now = new Date().toISOString();
    const record: StoredChat = {
      id: conversationId, project_id: run.project_id, squad_id: run.squad_id,
      squad_revision: run.squad_revision, squad_snapshot: run.squad_snapshot,
      members: run.members, authorization: 'project',
      title: this.tasks.get(run.task_id).title, title_source: 'message', revision: 1,
      task_id: run.task_id, run_id: run.id, phase: 'ready',
      created_at: run.created_at, updated_at: now, archived_at: null, deleted_at: null,
    };
    this.db.prepare('INSERT INTO team_conversations VALUES(?,?,?,?,?,?)')
      .run(record.id, record.project_id, hash(canonical({run_id: runId})), JSON.stringify(record), record.created_at, now);
    this.notify('team_conversation.created', {conversation_id: record.id, project_id: record.project_id});
    return this.get(record.id);
  }
  private assertWritable(record: StoredChat) {
    if (record.deleted_at) fail('CONVERSATION_DELETED', 'This team conversation has been deleted.');
    if (record.archived_at) fail('CONVERSATION_ARCHIVED', 'Restore this team conversation before changing it.');
  }
  /** Conversation visibility cannot authorize replay of historical approval outcomes. */
  canAutoResumeJob(teamId: string, jobId: string): boolean {
    const chats = this.db.prepare(`SELECT c.payload_json FROM team_conversations c
      JOIN squad_runs r ON r.id=json_extract(c.payload_json,'$.run_id') WHERE r.team_id=?`).all(teamId);
    // Teams created outside the conversation workflow retain their existing behavior.
    if (!chats.length) return true;
    for (const row of chats) {
      const chat = JSON.parse(String(row.payload_json)) as StoredChat;
      if (chat.deleted_at || chat.archived_at) return false;
    }
    return !this.db.prepare('SELECT 1 FROM team_conversation_auto_resume_boundaries WHERE team_id=? AND job_id=? LIMIT 1')
      .get(teamId, jobId);
  }
  private assertInactive(record: StoredChat, allowUnresolved = false) {
    const pending = this.db.prepare("SELECT 1 FROM team_conversation_sends WHERE conversation_id=? AND state='pending'").get(record.id);
    if (pending || record.phase === 'preparing' || (!allowUnresolved && record.phase === 'needs_attention'))
      fail('CONVERSATION_BUSY', 'Resolve the current send before archiving or deleting this conversation.');
    if (!record.run_id) return;
    const run = this.squads.getRun(record.run_id);
    if (run.status === 'running' || (run.binding_state !== 'bound' && run.status !== 'draft'))
      fail('CONVERSATION_BUSY', '请先停止小队，再归档或删除会话。');
    // An untouched legacy draft has no Team or runtime to stop.
    if (run.binding_state !== 'bound') return;
    const jobs = this.squads.teams.store.jobs(run.team_id);
    const blockedJobStates = allowUnresolved ? ['queued', 'starting', 'running'] : ['queued', 'starting', 'running', 'unknown'];
    if (jobs.some(job => blockedJobStates.includes(job.status)))
      fail('CONVERSATION_BUSY', '请先停止排队或执行中的工作，并核对结果未知的回合。');
    const blockedSessionStates = allowUnresolved
      ? ['accepted', 'preparing', 'running', 'cancelling']
      : ['accepted', 'preparing', 'running', 'cancelling', 'unknown'];
    for (const job of jobs) {
      if (!job.session_id) continue;
      const sessions = this.squads.teams.ports.sessions;
      if (sessions.live.has(job.session_id))
        fail('CONVERSATION_BUSY', '回合仍在执行或清理资源，请稍后再归档或删除。');
      const session = sessions.get(job.session_id);
      if (blockedSessionStates.includes(session.status))
        fail('CONVERSATION_BUSY', '请先停止会话并核对执行结果，再归档或删除。');
    }
  }
  archive(input: z.infer<(typeof teamConversationProcedures)['team_conversations.archive']>) {
    let conversationId: string;
    try {
      const record = this.stored(input.conversation_id);
      conversationId = record.id;
      if (record.deleted_at) fail('CONVERSATION_DELETED', 'Restore this conversation from the recycle bin before changing its archive state.');
      const same = !!record.archived_at === input.archived;
      if (record.revision !== input.expected_revision && !(same && record.revision === input.expected_revision + 1))
        fail('VERSION_CONFLICT', 'Conversation changed.');
      if (same) return this.get(record.id);
      if (input.archived) this.assertInactive(record, false);
      this.save({...record, archived_at: input.archived ? new Date().toISOString() : null, revision: record.revision + 1});
      this.notify(input.archived ? 'team_conversation.archived' : 'team_conversation.restored', {conversation_id: record.id, project_id: record.project_id});
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
    return this.get(conversationId);
  }
  delete(input: z.infer<(typeof teamConversationProcedures)['team_conversations.delete']>) {
    let conversationId: string;
    try {
      const record = this.stored(input.conversation_id);
      conversationId = record.id;
      if (record.revision !== input.expected_revision && !(record.deleted_at && record.revision === input.expected_revision + 1))
        fail('VERSION_CONFLICT', 'Conversation changed.');
      if (record.deleted_at) return this.get(record.id);
      this.assertInactive(record, true);
      this.save({...record, deleted_at: new Date().toISOString(), revision: record.revision + 1});
      this.notify('team_conversation.deleted', {conversation_id: record.id, project_id: record.project_id});
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
    return this.get(conversationId);
  }
  /** Reopen a tombstone without changing the associated run, grants or archive flag. */
  restore(input: unknown) {
    const args = teamConversationProcedures['team_conversations.restore'].parse(input);
    let record: StoredChat;
    try {
      record = this.stored(args.conversation_id);
      if (record.revision !== args.expected_revision &&
        !(!record.deleted_at && record.revision === args.expected_revision + 1))
        fail('VERSION_CONFLICT', 'Conversation changed. Reload before restoring it.');
      if (record.deleted_at) {
        this.transaction(() => {
          const run = record.run_id
            ? this.db.prepare('SELECT team_id FROM squad_runs WHERE id=?').get(record.run_id)
            : null;
          if (run) {
            this.db.prepare(`INSERT INTO team_conversation_auto_resume_boundaries(conversation_id,team_id,job_id,restored_at)
              SELECT ?,team_id,id,? FROM team_jobs WHERE team_id=?
              ON CONFLICT(conversation_id,job_id) DO NOTHING`)
              .run(record.id, new Date().toISOString(), String(run.team_id));
          }
          this.save({ ...record, deleted_at: null, revision: record.revision + 1 }, false);
        });
        this.notify('team_conversation.updated', { conversation_id: record.id, project_id: record.project_id });
        this.notify('team_conversation.restored', { conversation_id: record.id, project_id: record.project_id });
      }
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
    return this.get(record.id);
  }
  purge(input: unknown): { id: string; purged: true } {
    let id = '';
    let projectId = '';
    try {
      const args = teamConversationProcedures['team_conversations.purge'].parse(input);
      if (this.db.prepare('SELECT 1 FROM team_conversation_purges WHERE conversation_id=?').get(args.conversation_id))
        return { id: args.conversation_id, purged: true };
      const record = this.stored(args.conversation_id);
      if (!record.deleted_at)
        fail('CONVERSATION_NOT_DELETED', 'Move the conversation to Trash before deleting it permanently.');
      if (record.revision !== args.expected_revision)
        fail('VERSION_CONFLICT', 'Conversation changed. Reload before deleting it permanently.');
      this.assertInactive(record, true);
      id = record.id;
      projectId = record.project_id;
      this.transaction(() => {
        this.db.prepare('DELETE FROM team_conversation_sends WHERE conversation_id=?').run(id);
        this.db.prepare('DELETE FROM team_conversation_auto_resume_boundaries WHERE conversation_id=?').run(id);
        this.db.prepare('DELETE FROM team_conversations WHERE id=?').run(id);
        this.db.prepare('DELETE FROM conversation_reads WHERE conversation_id=?').run(id);
        this.db.prepare('INSERT INTO team_conversation_purges VALUES(?,?,?)')
          .run(id, projectId, new Date().toISOString());
      });
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
    this.notify('team_conversation.purged', { conversation_id: id, project_id: projectId });
    this.releaseChangeCache(projectId);
    return { id, purged: true };
  }
  private plan(record: StoredChat, input: Send, first = false): SendPlan {
    const suffix = hash(record.id).slice(7, 39);
    const title =
      input.text
        .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .trim()
        .slice(0, 80) || '小队会话';
    if (record.run_id && !first) {
      const run = this.squads.getRun(record.run_id);
      return {
        kind: 'followup',
        task_id: run.task_id,
        run_id: run.id,
        title,
        team_id: run.team_id,
        expected_team_revision: input.expected_team_revision ?? run.team_revision ?? undefined,
      };
    }
    return {
      kind: 'first',
      task_id: 'teamchat-task-' + suffix,
      run_id: 'teamchat-run-' + suffix,
      title,
      limits: conversationLimits,
    };
  }
  private upgradeLegacy(input: Send) {
    const record = this.stored(input.conversation_id);
    const earliest = this.db
      .prepare(
        'SELECT intent_key FROM team_conversation_sends WHERE conversation_id=? ORDER BY rowid LIMIT 1',
      )
      .get(record.id);
    const plan = {
      ...this.plan(record, input, earliest?.intent_key === input.idempotency_key),
      legacy: true,
    };
    if (plan.kind === 'first') delete plan.limits;
    if (
      plan.kind === 'followup' &&
      input.expected_team_revision === undefined &&
      this.followupReceipt(input, plan)
    ) {
      const event = this.db
        .prepare(
          "SELECT payload_json FROM team_events WHERE team_id=? AND kind='job.queued' AND json_extract(payload_json,'$.job_id')=? ORDER BY sequence LIMIT 1",
        )
        .get(plan.team_id!, input.id);
      if (!event)
        fail('STATE_UNKNOWN', 'The old accepted send has no durable original team revision.');
      plan.expected_team_revision = Number(JSON.parse(String(event.payload_json)).revision) - 1;
    }
    this.db
      .prepare(
        'UPDATE team_conversation_sends SET request_json=?,plan_json=?,stage=? WHERE conversation_id=? AND intent_key=?',
      )
      .run(
        JSON.stringify(input),
        JSON.stringify(plan),
        'recorded',
        record.id,
        input.idempotency_key,
      );
  }
  private followupArgs(input: Send, plan: SendPlan) {
    return {
      team_id: plan.team_id!,
      expected_revision: plan.expected_team_revision!,
      id: input.id,
      text: input.text,
      idempotency_key: input.idempotency_key,
    };
  }
  private followupReceipt(input: Send, plan: SendPlan) {
    return (
      plan.team_id &&
      this.db
        .prepare(
          "SELECT 1 FROM team_intents WHERE team_id=? AND actor_key='owner' AND intent_key=?",
        )
        .get(plan.team_id, input.idempotency_key)
    );
  }
  private async performSend(input: Send) {
    const journal = this.journal(input.conversation_id, input.idempotency_key)!;
    const plan = journal.plan!,
      record = this.stored(input.conversation_id);
    if (plan.kind === 'followup') {
      this.stage(input, 'send_requested');
      const args = this.followupArgs(input, plan);
      if (this.followupReceipt(input, plan)) {
        // Receipt replay validates the original request and cannot launch or enqueue a second job.
        this.squads.teams.store.send(
          args.team_id,
          args.expected_revision,
          args.id,
          args.text,
          args.idempotency_key,
        );
      } else await this.squads.teams.ownerInvoke('teams.send', args);
    } else {
      if (journal.stage === 'recorded' || journal.stage === 'legacy')
        this.bindTask(input, plan, record);
      let stage = this.journal(record.id, input.idempotency_key)!.stage;
      if (stage === 'task_bound') {
        // createRun recognizes its original request before inspecting live configurations.
        await this.squads.ownerInvoke('squads.runs.create', {
          id: plan.run_id,
          squad_id: record.squad_id,
          expected_squad_revision: record.squad_revision,
          project_id: record.project_id,
          task_id: plan.task_id,
          goal: input.text,
          members: record.members.map(({ agent_profile_id, ...member }) => member),
          limits: this.firstRunLimits(plan),
        });
        this.transaction(() => {
          const current = this.stored(record.id);
          this.save(
            {
              ...current,
              task_id: plan.task_id,
              run_id: plan.run_id,
              ...(current.title_source === 'default'
                ? { title: plan.title, title_source: 'message' as const }
                : {}),
            },
            false,
          );
          this.stage(input, 'run_created');
        });
        stage = 'run_created';
      }
      if (stage === 'run_created' || stage === 'start_requested') {
        this.stage(input, 'start_requested');
        const run = this.squads.getRun(plan.run_id);
        // In particular, recovered needs_attention/unknown runs are never restarted here.
        if (run.status === 'draft')
          await this.squads.ownerInvoke('squads.runs.start', {
            run_id: plan.run_id,
            expected_team_revision: 1,
          });
      }
    }
    this.transaction(() => {
      this.save({ ...this.stored(record.id), phase: 'ready' }, false);
      this.db
        .prepare(
          "UPDATE team_conversation_sends SET state='succeeded',stage='committed',error_json=NULL WHERE conversation_id=? AND intent_key=?",
        )
        .run(record.id, input.idempotency_key);
      // Pending sends keep their original optimistic revision until their receipt is resolved.
      this.migrateLegacyLimits(record.id);
    });
    this.notify('team_conversation.updated', {
      conversation_id: record.id,
      project_id: record.project_id,
    });
    return this.get(record.id);
  }
  private bindTask(input: Send, plan: SendPlan, record: StoredChat) {
    this.transaction(() => {
      const existing = this.db
        .prepare('SELECT project_id,title,description FROM tasks WHERE id=?')
        .get(plan.task_id);
      if (existing) {
        const owned = record.task_id === plan.task_id || plan.legacy;
        if (
          !owned ||
          existing.project_id !== record.project_id ||
          existing.title !== plan.title ||
          existing.description !== input.text.slice(0, 10000)
        )
          fail('VERSION_CONFLICT', 'Conversation task identity belongs to another request.');
      } else
        this.tasks.create({
          id: plan.task_id,
          project_id: record.project_id,
          title: plan.title,
          description: input.text.slice(0, 10000),
        });
      this.save({ ...this.stored(record.id), task_id: plan.task_id }, false);
      this.stage(input, 'task_bound');
    });
  }
  private sendFailed(input: Send, error: unknown): never {
    const journal = this.journal(input.conversation_id, input.idempotency_key)!;
    // A post-commit observer/read failure cannot turn a succeeded mutation into an unknown one.
    if (journal.state === 'succeeded') throw error;
    const plan = journal.plan!,
      safe = publicError(error);
    let receiptConflict = false;
    if (
      plan.kind === 'followup' &&
      error instanceof CrossnodeError &&
      error.code === 'IDEMPOTENCY_CONFLICT' &&
      this.followupReceipt(input, plan)
    ) {
      const args = this.followupArgs(input, plan);
      try {
        this.squads.teams.store.send(
          args.team_id,
          args.expected_revision,
          args.id,
          args.text,
          args.idempotency_key,
        );
      } catch (validation) {
        receiptConflict =
          validation instanceof CrossnodeError && validation.code === 'IDEMPOTENCY_CONFLICT';
      }
    }
    const rejected =
      plan.kind === 'followup' &&
      (!this.followupReceipt(input, plan) || receiptConflict) &&
      error instanceof CrossnodeError &&
      !['INTERNAL_ERROR', 'STATE_UNKNOWN', 'OUTPUT_LIMIT'].includes(error.code);
    this.transaction(() => {
      this.db
        .prepare(
          'UPDATE team_conversation_sends SET state=?,stage=?,error_json=? WHERE conversation_id=? AND intent_key=?',
        )
        .run(
          rejected ? 'rejected' : 'pending',
          rejected ? 'rejected' : journal.stage,
          JSON.stringify(safe),
          input.conversation_id,
          input.idempotency_key,
        );
      this.save(
        { ...this.stored(input.conversation_id), phase: rejected ? 'ready' : 'needs_attention' },
        false,
      );
    });
    this.notify('team_conversation.updated', { conversation_id: input.conversation_id });
    if (rejected) markRequestRejected(error);
    throw error;
  }
}
