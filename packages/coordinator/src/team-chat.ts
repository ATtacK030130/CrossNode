import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { Buffer } from 'node:buffer';
import { hash } from '../../p0-host/src/hash.ts';
import { CrossnodeError } from '../../contracts/src/index.ts';
import type { Host } from '../../p0-host/src/host.ts';
import type { TeamStore } from '../../teams/src/store.ts';
import { teamChatNotice } from './team-chat-notice.ts';
import {
  AssistantOutputStore,
  PROJECTION_HEAD_CODE_POINTS,
  legacyAssistantOutput,
  projectionJsonHead,
} from './assistant-output-store.ts';
import type {
  TeamChatItem,
  TeamChatPage,
  JobRecord,
  TeamReport,
  TeamInterjection,
} from '../../teams/src/contracts.ts';
import {
  projectConversationOutput,
  type ConversationOutputProjection,
} from './conversation-output.ts';

const TEAM_PROJECTION_CACHE_MAX = 128;

interface TeamProjectionCacheEntry {
  sessionId: string;
  cursor: number;
  encodedLength: number;
  encodedHead: string;
  projection: ConversationOutputProjection | null;
}

const sharedTeamProjectionCaches = new WeakMap<
  DatabaseSync,
  Map<string, TeamProjectionCacheEntry>
>();

function getSharedTeamProjectionCache(
  db: DatabaseSync,
): Map<string, TeamProjectionCacheEntry> {
  let map = sharedTeamProjectionCaches.get(db);
  if (!map) {
    map = new Map<string, TeamProjectionCacheEntry>();
    sharedTeamProjectionCaches.set(db, map);
  }
  return map;
}

/** Owner-facing assistant text projection. Raw native events stay in execution details. */
export class TeamChat {
  private db: DatabaseSync;
  private store: TeamStore;
  private host: (projectId: string) => Host;
  private activity?: (sessionId: string) => TeamChatItem['activity'];
  private assistantOutputs: AssistantOutputStore;
  private readonly projectionCache: Map<string, TeamProjectionCacheEntry>;
  private sessionProviderStmt?: StatementSync;
  private projectionMetaStmt?: StatementSync;
  private projectionJsonStmt?: StatementSync;
  private eventsAfterStmt?: StatementSync;
  private saveProjectionStmt?: StatementSync;
  constructor(
    db: DatabaseSync,
    store: TeamStore,
    host: (projectId: string) => Host,
    activity?: (sessionId: string) => TeamChatItem['activity'],
  ) {
    this.db = db;
    this.store = store;
    this.host = host;
    this.activity = activity;
    this.assistantOutputs = new AssistantOutputStore(db);
    this.projectionCache = getSharedTeamProjectionCache(db);
    db.exec(`CREATE TABLE IF NOT EXISTS team_chat_items(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,team_id TEXT NOT NULL,
      payload_json TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS team_chat_team ON team_chat_items(team_id,sequence);
    CREATE TABLE IF NOT EXISTS team_chat_projection(job_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,event_cursor INTEGER NOT NULL,projection_json TEXT NOT NULL);`);
  }
  private touchProjectionCache(jobId: string, entry: TeamProjectionCacheEntry) {
    this.projectionCache.delete(jobId);
    this.projectionCache.set(jobId, entry);
  }
  private setProjectionCache(jobId: string, entry: TeamProjectionCacheEntry) {
    if (this.projectionCache.has(jobId)) this.projectionCache.delete(jobId);
    else if (this.projectionCache.size >= TEAM_PROJECTION_CACHE_MAX) {
      const oldest = this.projectionCache.keys().next().value;
      if (oldest !== undefined) this.projectionCache.delete(oldest);
    }
    this.projectionCache.set(jobId, entry);
  }
  page(teamId: string, before: number | undefined, limit: number): TeamChatPage {
    const team = this.store.get(teamId),
      jobs = this.store.jobs(teamId),
      reports = this.store.reports(teamId);
    const pending = this.pendingApprovals(team.definition.project_id, jobs);
    const inputs: Omit<TeamChatItem, 'sequence'>[] = [];
    inputs.push({
      id: 'goal:' + teamId,
      team_id: teamId,
      role: 'user',
      member_id: null,
      job_id: null,
      session_id: null,
      text: team.definition.goal,
      source: 'goal',
      state: 'completed',
      report_ids: [],
      operation_ids: [],
      truncated: false,
      created_at: team.created_at,
      updated_at: team.created_at,
    });
    const messages = this.db
      .prepare(
        "SELECT m.payload_json FROM team_messages m LEFT JOIN team_jobs j ON j.id=json_extract(m.payload_json,'$.job_id') WHERE m.team_id=? AND (j.kind='supervisor' OR m.id LIKE 'interjection-user-%') AND json_extract(m.payload_json,'$.source')='owner' ORDER BY m.sequence",
      )
      .all(teamId);
    const interjections = new Map(this.db.prepare(
      'SELECT id,status,payload_json FROM team_interjections WHERE team_id=?',
    ).all(teamId).map(row => {
      const entry = { ...JSON.parse(String(row.payload_json)), id: String(row.id), status: String(row.status) } as TeamInterjection;
      const original = jobs.find(job => job.id === entry.job_id);
      entry.stop_status = entry.mode !== 'interrupt' ? 'not_requested' : original?.status === 'unknown'
        ? 'unknown' : original && ['succeeded', 'failed', 'cancelled'].includes(original.status) ? 'stopped' : 'requested';
      return ['interjection-user-' + hash(entry.id).slice(7, 47), entry] as const;
    }));
    const responseTimes = new Map<string, string>();
    for (const row of messages) {
      const message = JSON.parse(String(row.payload_json));
      const job = message.job_id ? jobs.find((j) => j.id === message.job_id) : null;
      const interjection = interjections.get(message.id);
      if (job?.kind !== 'supervisor' && !interjection) continue;
      if (interjection?.delivery_job_id && interjection.member_id === interjection.supervisor_member_id)
        responseTimes.set(interjection.delivery_job_id, message.created_at);
      inputs.push({
        id: 'message:' + message.id,
        team_id: teamId,
        role: 'user',
        member_id: interjection?.member_id ?? null,
        job_id: job?.id ?? null,
        session_id: job?.session_id ?? null,
        text: message.text,
        source: 'owner_message',
        state: interjection ? interjection.status === 'cancelled' ? 'cancelled'
          : interjection.status === 'rejected' ? 'failed' : interjection.status === 'unknown' ? 'unknown'
          : interjection.delivery?.status === 'unknown' ? 'unknown'
          : interjection.delivery?.status === 'rejected' ? 'failed'
          : interjection.delivery?.status === 'accepted' || interjection.status === 'confirmed' ? 'completed' : 'queued'
          : job?.status === 'queued' ? 'queued' : job?.status === 'cancelled' ? 'cancelled' : 'completed',
        ...(interjection ? { interjection: {
          id: interjection.id, status: interjection.status, member_id: interjection.member_id,
          delivery_job_id: interjection.delivery_job_id, stop_status: interjection.stop_status,
          ...(interjection.delivery ? {delivery: interjection.delivery} : {}),
        } } : {}),
        report_ids: [],
        operation_ids: [],
        truncated: false,
        created_at: message.created_at,
        updated_at: interjection?.updated_at ?? message.created_at,
      });
    }
    // A supervisor's dedicated read-only insertion response is also visible in
    // the main chat, without promoting that work job to coordination authority.
    const supervisorResponses = new Set([...interjections.values()]
      .filter(entry => entry.member_id === entry.supervisor_member_id)
      .map(entry => entry.delivery_job_id));
    const replyJobs = jobs.filter(job => job.kind === 'supervisor' || supervisorResponses.has(job.id));
    const projectReply = (job: JobRecord, project = true) => {
      const reply = this.assistant(job, reports, pending, project);
      // The delivery job is enqueued before its owner message is written. Anchor
      // only its chat projection to that message so the reply follows the input.
      const inputTime = responseTimes.get(job.id);
      if (inputTime && reply.created_at < inputTime) reply.created_at = inputTime;
      return reply;
    };
    // Seed stable identities without rereading every historical model event on each poll.
    for (const job of replyJobs) {
      if (!this.db.prepare('SELECT 1 FROM team_chat_items WHERE id=?').get('reply:' + job.id))
        inputs.push(projectReply(job, false));
    }
    inputs.sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) ||
        Number(a.role === 'assistant') - Number(b.role === 'assistant') ||
        a.id.localeCompare(b.id),
    );
    for (const entry of inputs) {
      const value = JSON.stringify(entry);
      // Even a no-op AUTOINCREMENT upsert advances sqlite_sequence. Avoid the
      // write entirely when a goal or owner message has already been projected.
      if (this.db.prepare('SELECT payload_json FROM team_chat_items WHERE id=?').get(entry.id)?.payload_json === value)
        continue;
      this.db
        .prepare(
          'INSERT INTO team_chat_items(id,team_id,payload_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json WHERE payload_json<>excluded.payload_json',
        )
        .run(entry.id, teamId, value);
    }
    const rows = this.db
      .prepare(
        'SELECT sequence,payload_json FROM team_chat_items WHERE team_id=? AND sequence<? ORDER BY sequence DESC LIMIT ?',
      )
      .all(teamId, before ?? Number.MAX_SAFE_INTEGER, limit + 1);
    const hasMore = rows.length > limit;
    const items = rows
      .slice(0, limit)
      .reverse()
      .map((row) => {
        let item = JSON.parse(String(row.payload_json)) as Omit<TeamChatItem, 'sequence'>;
        const job = item.job_id ? jobs.find((entry) => entry.id === item.job_id) : null;
        if (item.role === 'assistant' && job) {
          item = projectReply(job);
          const encoded = JSON.stringify(item);
          if (encoded !== row.payload_json)
            this.db
              .prepare('UPDATE team_chat_items SET payload_json=? WHERE id=?')
              .run(encoded, item.id);
        }
        return { ...item, sequence: Number(row.sequence) } as TeamChatItem;
      });
    // A busy queue can push the last supervisor reply outside this page. Keep its
    // pointer usable without forcing the UI to walk all older chat pages.
    const latestTerminal = replyJobs
      .filter(
        (job) =>
          !['queued', 'starting', 'running'].includes(job.status),
      )
      .at(-1);
    if (
      latestTerminal &&
      !items.some((item) => item.job_id === latestTerminal.id && item.role === 'assistant')
    ) {
      const result = projectReply(latestTerminal);
      const encoded = JSON.stringify(result);
      const existing = this.db
        .prepare('SELECT payload_json FROM team_chat_items WHERE id=?')
        .get(result.id);
      if (existing && existing.payload_json !== encoded)
        this.db
          .prepare('UPDATE team_chat_items SET payload_json=? WHERE id=? AND payload_json<>?')
          .run(encoded, result.id, encoded);
    }
    const latest = this.db
      .prepare(
        `SELECT id,sequence FROM team_chat_items WHERE team_id=?
          AND json_extract(payload_json,'$.role')='assistant'
          AND (json_extract(payload_json,'$.text')<>'' OR EXISTS (
            SELECT 1 FROM json_each(payload_json,'$.assistant_output.images') AS image
            WHERE json_extract(image.value,'$.status')='completed'
              AND json_type(image.value,'$.asset')='object'
              AND json_extract(image.value,'$.asset.artifact_id')<>''
              AND json_extract(image.value,'$.asset.asset_url')<>''
          ))
          AND json_extract(payload_json,'$.state') NOT IN ('running','queued')
          ORDER BY sequence DESC LIMIT 1`,
      )
      .get(teamId);
    return {
      items,
      has_more: hasMore,
      next_before: hasMore ? (items[0]?.sequence ?? null) : null,
      latest_result_id: latest ? String(latest.id) : null,
      latest_result_sequence: latest ? Number(latest.sequence) : null,
      status: team.status,
      attention_reason: team.attention_reason,
      pending_approvals: pending,
    };
  }
  private pendingApprovals(
    projectId: string,
    jobs: JobRecord[],
  ): TeamChatPage['pending_approvals'] {
    const result: TeamChatPage['pending_approvals'] = [];
    if (!jobs.some((job) => job.grant_id)) return result;
    let host: Host;
    try {
      host = this.host(projectId);
    } catch (error) {
      // A deliberately closed project retains history. Broken approval reads
      // must still fail instead of presenting pending work as an empty list.
      if (error instanceof CrossnodeError && error.code === 'PROJECT_CLOSED') return result;
      throw error;
    }
    if (host.closed) return result;
    const approvals = host.store.pendingApprovals();
    const byGrant = new Map<string, typeof approvals>();
    for (const row of approvals) {
      const entries = byGrant.get(row.grant_id);
      if (entries) entries.push(row);
      else byGrant.set(row.grant_id, [row]);
    }
    for (const job of jobs)
      for (const row of job.grant_id ? (byGrant.get(job.grant_id) ?? []) : [])
        result.push({ operation_id: row.operation_id, job_id: job.id, tool: row.tool });
    return result;
  }
  private assistant(
    job: JobRecord,
    reports: TeamReport[],
    pending: TeamChatPage['pending_approvals'],
    project = true,
  ): Omit<TeamChatItem, 'sequence'> {
    let projection: ConversationOutputProjection | null = null;
    if (job.session_id && project) {
      const session = (this.sessionProviderStmt ??= this.db.prepare(
        'SELECT provider FROM agent_sessions WHERE id=?',
      )).get(job.session_id);
      const metaStmt = (this.projectionMetaStmt ??= this.db.prepare(
        `SELECT session_id, event_cursor,
                octet_length(projection_json) AS json_len,
                substr(projection_json, 1, ${PROJECTION_HEAD_CODE_POINTS}) AS json_head
         FROM team_chat_projection WHERE job_id=?`,
      ));
      const jsonStmt = (this.projectionJsonStmt ??= this.db.prepare(
        'SELECT projection_json FROM team_chat_projection WHERE job_id=?',
      ));
      const cachedMeta = metaStmt.get(job.id);
      let cursor = 0;
      let memHit = false;
      let dbLoaded = false;
      let dbEncoded: string | undefined;
      const mem = this.projectionCache.get(job.id);
      if (cachedMeta?.session_id === job.session_id) {
        const dbCursor = Number(cachedMeta.event_cursor);
        const dbJsonLen = Number(cachedMeta.json_len);
        const dbJsonHead = String(cachedMeta.json_head);
        if (
          mem &&
          mem.sessionId === job.session_id &&
          mem.cursor === dbCursor &&
          mem.encodedLength === dbJsonLen &&
          mem.encodedHead === dbJsonHead
        ) {
          projection = mem.projection;
          cursor = mem.cursor;
          memHit = true;
        } else {
          const fullRow = jsonStmt.get(job.id);
          if (typeof fullRow?.projection_json === 'string') {
            dbEncoded = fullRow.projection_json;
            try {
              const parsed = JSON.parse(dbEncoded);
              if (
                parsed === null ||
                (typeof parsed === 'object' &&
                  !Array.isArray(parsed) &&
                  typeof parsed.text === 'string')
              ) {
                projection = parsed;
                cursor = dbCursor;
                dbLoaded = true;
              }
            } catch {
              /* A corrupt team_chat_projection row is rebuilt from session_events. */
            }
          }
        }
      }
      if (session && ['claude', 'codex', 'dsh'].includes(String(session.provider))) {
        // Stream at most 4096 sanitized events per job per refresh; later polls continue from the cursor.
        const events = (this.eventsAfterStmt ??= this.db.prepare(
          'SELECT seq,kind,payload_json FROM session_events WHERE session_id=? AND seq>? ORDER BY seq LIMIT 4096',
        )).iterate(job.session_id, cursor);
        let processed = 0;
        for (const event of events) {
          processed++;
          projection = projectConversationOutput(
            session.provider as 'claude' | 'codex' | 'dsh',
            projection,
            { ...JSON.parse(String(event.payload_json)), kind: String(event.kind) },
          );
          cursor = Number(event.seq);
        }
        if (memHit && processed === 0) {
          this.touchProjectionCache(job.id, mem!);
        } else if (dbLoaded && processed === 0) {
          this.setProjectionCache(job.id, {
            sessionId: job.session_id,
            cursor,
            encodedLength: Number(cachedMeta!.json_len),
            encodedHead: String(cachedMeta!.json_head),
            projection,
          });
        } else {
          const encoded = JSON.stringify(projection);
          if (
            !dbLoaded ||
            Number(cachedMeta!.event_cursor) !== cursor ||
            dbEncoded !== encoded
          ) {
            (this.saveProjectionStmt ??= this.db.prepare(
              'INSERT INTO team_chat_projection VALUES(?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET session_id=excluded.session_id,event_cursor=excluded.event_cursor,projection_json=excluded.projection_json',
            )).run(job.id, job.session_id, cursor, encoded);
          }
          this.setProjectionCache(job.id, {
            sessionId: job.session_id,
            cursor,
            encodedLength: Buffer.byteLength(encoded, 'utf8'),
            encodedHead: projectionJsonHead(encoded),
            projection,
          });
        }
      } else if (memHit) {
        this.touchProjectionCache(job.id, mem!);
      } else if (dbLoaded) {
        this.setProjectionCache(job.id, {
          sessionId: job.session_id,
          cursor,
          encodedLength: Number(cachedMeta!.json_len),
          encodedHead: String(cachedMeta!.json_head),
          projection,
        });
      }
    }
    const own = reports.filter((report) => report.job_id === job.id),
      latest = own.at(-1);
    let state: TeamChatItem['state'] =
      job.status === 'succeeded' ? 'completed' : job.status === 'starting' ? 'running' : job.status;
    if (latest?.reported_status === 'failed') state = 'failed';
    else if (pending.some((p) => p.job_id === job.id) || this.store.completionBlocker(job.id))
      state = 'blocked';
    const body = projection?.text?.trim() ? projection.text : (latest?.summary ?? '');
    let activity: TeamChatItem['activity'] = null;
    if (job.session_id && ['starting', 'running'].includes(job.status)) {
      try {
        activity = this.activity?.(job.session_id) ?? null;
      } catch {
        /* An unavailable runtime has no current activity. */
      }
    }
    const assistantOutput = project && job.session_id
      ? this.assistantOutputs.read(job.session_id, job.status, body, projection?.truncated ?? false)
      : legacyAssistantOutput(body, job.status);
    return {
      id: 'reply:' + job.id,
      team_id: job.team_id,
      role: 'assistant',
      member_id: job.member_id,
      job_id: job.id,
      session_id: job.session_id,
      text: body,
      assistant_output: assistantOutput,
      source: projection?.text?.trim() || assistantOutput.images?.length ? 'assistant_output' : 'supervisor_report',
      state,
      activity,
      notice: teamChatNotice(job),
      report_ids: own.map((report) => report.id),
      operation_ids: [...new Set(own.flatMap((report) => report.operation_ids))],
      truncated: projection?.truncated ?? false,
      created_at: job.created_at,
      updated_at: job.updated_at,
    };
  }
}
