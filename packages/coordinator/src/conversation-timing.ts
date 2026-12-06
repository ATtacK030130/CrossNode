import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite';

export interface ConversationTiming {
  accepted_at: string;
  started_at: string | null;
  first_response_at: string | null;
  response_completed_at: string | null;
  finished_at: string | null;
  elapsed_ms: number | null;
  queue_ms: number | null;
  first_response_ms: number | null;
  cleanup_pending: boolean;
  response_status: 'completed' | 'failed' | 'cancelled' | null;
}

const terminal = new Set(['succeeded', 'failed', 'cancelled']);
const timestamp = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
const duration = (start: string | null, end: string | null) =>
  start && end ? Math.max(0, Date.parse(end) - Date.parse(start)) : null;

const MAX_CACHED_IDS = 1000;

/** Response completion and owned runtime cleanup are separate durable facts. */
export class ConversationTimings {
  private readonly db: DatabaseSync;
  private readonly ensuredIds = new Set<string>();
  private readonly firstResponseRecordedIds = new Set<string>();
  private readonly hasRowStmt: StatementSync;
  private readonly insertEnsureStmt: StatementSync;
  private readonly setFirstResponseStmt: StatementSync;
  private readonly setResponseCompletedStmt: StatementSync;
  private readonly setColumnStmts: Record<'started_at' | 'queued_at' | 'finished_at', StatementSync>;
  private readonly getRowStmt: StatementSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_turn_timing(
      session_id TEXT PRIMARY KEY,started_at TEXT,first_response_at TEXT,
      response_completed_at TEXT,response_status TEXT,finished_at TEXT,queued_at TEXT);
      CREATE INDEX IF NOT EXISTS session_events_session_kind_time
      ON session_events(session_id,kind,created_at);`);
    this.hasRowStmt = db.prepare('SELECT 1 FROM conversation_turn_timing WHERE session_id=?');
    this.insertEnsureStmt = db.prepare(`INSERT OR IGNORE INTO conversation_turn_timing
      (session_id,started_at,first_response_at,response_completed_at,response_status,finished_at,queued_at)
      SELECT ?,
        MIN(CASE WHEN kind IN ('session.preparing','session.running') THEN created_at END),
        MIN(CASE WHEN kind='message.delta' AND length(json_extract(payload_json,'$.text'))>0 THEN created_at END),
        MIN(CASE WHEN kind='turn.finished' AND json_extract(payload_json,'$.status') IN ('completed','failed','cancelled') THEN created_at END),
        (SELECT json_extract(payload_json,'$.status') FROM session_events WHERE session_id=? AND kind='turn.finished'
          AND json_extract(payload_json,'$.status') IN ('completed','failed','cancelled') ORDER BY seq LIMIT 1),
        MIN(CASE WHEN kind='session.cleaned_up' THEN created_at END),
        MIN(CASE WHEN kind='session.queued' THEN created_at END)
      FROM session_events WHERE session_id=?`);
    this.setFirstResponseStmt = db.prepare(
      'UPDATE conversation_turn_timing SET first_response_at=COALESCE(first_response_at,?) WHERE session_id=?',
    );
    this.setResponseCompletedStmt = db.prepare(`UPDATE conversation_turn_timing SET response_completed_at=COALESCE(response_completed_at,?),
        response_status=COALESCE(response_status,?) WHERE session_id=?`);
    this.setColumnStmts = {
      started_at: db.prepare('UPDATE conversation_turn_timing SET started_at=COALESCE(started_at,?) WHERE session_id=?'),
      queued_at: db.prepare('UPDATE conversation_turn_timing SET queued_at=COALESCE(queued_at,?) WHERE session_id=?'),
      finished_at: db.prepare('UPDATE conversation_turn_timing SET finished_at=COALESCE(finished_at,?) WHERE session_id=?'),
    };
    this.getRowStmt = db.prepare('SELECT * FROM conversation_turn_timing WHERE session_id=?');
  }

  private remember(set: Set<string>, id: string) {
    if (set.size >= MAX_CACHED_IDS) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    set.add(id);
  }

  private ensure(id: string) {
    if (this.ensuredIds.has(id)) return;
    if (!this.hasRowStmt.get(id)) {
      // Historical records are hydrated once from persisted events, never from browser refresh time.
      this.insertEnsureStmt.run(id, id, id);
    }
    this.remember(this.ensuredIds, id);
  }

  observe(id: string, kind: string, payload: Record<string, unknown>, visibleText: boolean, now: string) {
    this.ensure(id);
    const column =
      kind === 'session.preparing' || kind === 'session.running' ? 'started_at' :
      kind === 'session.queued' ? 'queued_at' :
      kind === 'session.cleaned_up' ? 'finished_at' : null;
    if (column)
      this.setColumnStmts[column].run(now, id);
    if (visibleText && !this.firstResponseRecordedIds.has(id)) {
      this.setFirstResponseStmt.run(now, id);
      this.remember(this.firstResponseRecordedIds, id);
    }
    if (kind === 'turn.finished' && ['completed', 'failed', 'cancelled'].includes(String(payload.status)))
      this.setResponseCompletedStmt.run(now, String(payload.status), id);
  }

  loadRows(ids: string[]): Map<string, Record<string, SQLOutputValue>> {
    const map = new Map<string, Record<string, SQLOutputValue>>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      const rows = this.db
        .prepare(`SELECT * FROM conversation_turn_timing WHERE session_id IN (${chunk.map(() => '?').join(',')})`)
        .all(...chunk);
      for (const row of rows) map.set(String(row.session_id), row);
    }
    return map;
  }

  fromRow(
    row: Record<string, SQLOutputValue>,
    accepted: string,
    status: string,
    updated: string,
    live: boolean,
    now = new Date().toISOString(),
  ): ConversationTiming {
    const started = timestamp(row.started_at);
    const first = timestamp(row.first_response_at);
    const response = timestamp(row.response_completed_at);
    const finished = timestamp(row.finished_at) ?? (!live && terminal.has(status) ? timestamp(updated) : null);
    const active = live || ['preparing', 'accepted', 'running', 'cancelling'].includes(status);
    const rawStatus = String(row.response_status);
    return {
      accepted_at: accepted,
      started_at: started,
      first_response_at: first,
      response_completed_at: response,
      finished_at: finished,
      elapsed_ms: duration(timestamp(accepted), response ?? finished ?? (active ? now : null)),
      queue_ms: duration(timestamp(row.queued_at), started ?? finished ?? (active ? now : null)),
      first_response_ms: duration(timestamp(accepted), first),
      cleanup_pending: !!response && active,
      response_status: rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'cancelled' ? rawStatus : null,
    };
  }

  get(id: string, accepted: string, status: string, updated: string, live: boolean, now = new Date().toISOString()): ConversationTiming {
    this.ensure(id);
    const row = this.getRowStmt.get(id)!;
    return this.fromRow(row, accepted, status, updated, live, now);
  }
}
