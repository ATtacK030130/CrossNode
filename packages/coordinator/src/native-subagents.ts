import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { fail } from '../../contracts/src/index.ts';
import {
  nativeSubagentUpdateSchema,
  subagentTerminal,
  type NativeSubagentAttemptSummary,
  type NativeSubagentRecord,
  type NativeSubagentStopState,
  type NativeSubagentUpdate,
  type SeededSubagent,
  type SubagentObservationState,
} from '../../contracts/src/native-subagents.ts';

type Scope = Pick<NativeSubagentRecord, 'project_id' | 'session_id' | 'conversation_id' | 'team_id' | 'member_id' | 'owner_name' | 'execution_node'>;
type Row = Record<string, unknown>;
export type SubagentStopResult = {
  status: 'accepted' | 'rejected' | 'unknown';
  reason?: string;
  attempt_id?: string | null;
  attempt_seq?: number;
  confirmed_terminal?: boolean;
};
type Ports = {
  scope: (sessionId: string) => Scope;
  canControl: (sessionId: string) => boolean;
  stop: (sessionId: string, nativeId: string, requestId: string, expectedAttemptId?: string) => Promise<SubagentStopResult>;
  changed?: (record: NativeSubagentRecord) => void;
};

const CONFIRMED_TERMINAL = new Set<NativeSubagentUpdate['status']>(['completed', 'failed', 'cancelled']);
const ACTIVE_SESSION_STATUSES = new Set(['accepted', 'queued', 'preparing', 'running', 'cancelling', 'cleaning']);

function mergeAliases(nativeId: string, existing?: string[], incoming?: string[]): string[] {
  const out = new Set<string>();
  for (const value of existing ?? []) if (value && value !== nativeId) out.add(value);
  for (const value of incoming ?? []) if (value && value !== nativeId) out.add(value);
  return [...out].slice(0, 32);
}

function attemptKeyOf(attemptId: string | null, attemptSeq: number): string {
  return attemptId ? 'id:' + attemptId : 'seq:' + attemptSeq;
}

function defaultObservationState(status: NativeSubagentUpdate['status']): SubagentObservationState {
  if (!subagentTerminal(status)) return 'live';
  return status === 'unknown' ? 'detached' : 'ended';
}

/** A durable projection of provider receipts. This does not create or schedule agents. */
export class NativeSubagents {
  private db: DatabaseSync;
  private ports: Ports;
  constructor(db: DatabaseSync, ports: Ports) {
    this.db = db;
    this.ports = ports;
    db.exec(`CREATE TABLE IF NOT EXISTS native_subagents(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,
      project_id TEXT NOT NULL,session_id TEXT NOT NULL,conversation_id TEXT,team_id TEXT,
      native_id TEXT NOT NULL,record_json TEXT NOT NULL,task TEXT NOT NULL,output TEXT NOT NULL,
      UNIQUE(session_id,native_id));
      CREATE INDEX IF NOT EXISTS native_subagents_conversation ON native_subagents(project_id,conversation_id,sequence);
      CREATE INDEX IF NOT EXISTS native_subagents_team ON native_subagents(project_id,team_id,sequence);
      CREATE INDEX IF NOT EXISTS native_subagents_session ON native_subagents(session_id);
      CREATE TRIGGER IF NOT EXISTS native_subagents_session_delete AFTER DELETE ON agent_sessions
      BEGIN DELETE FROM native_subagents WHERE session_id=OLD.id; END;
      CREATE TABLE IF NOT EXISTS native_subagent_attempts(
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        subagent_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        attempt_key TEXT NOT NULL,
        attempt_id TEXT,
        attempt_seq INTEGER NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ended_at TEXT,
        activity TEXT NOT NULL DEFAULT '',
        output TEXT NOT NULL DEFAULT '',
        stop_json TEXT,
        UNIQUE(subagent_id,attempt_key)
      );
      CREATE INDEX IF NOT EXISTS native_subagent_attempts_subagent ON native_subagent_attempts(subagent_id,attempt_seq,sequence);
      CREATE INDEX IF NOT EXISTS native_subagent_attempts_session ON native_subagent_attempts(session_id);
      CREATE TRIGGER IF NOT EXISTS native_subagents_attempts_delete AFTER DELETE ON native_subagents
      BEGIN DELETE FROM native_subagent_attempts WHERE subagent_id=OLD.id; END;`);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_events'").get()) {
      db.exec(`CREATE INDEX IF NOT EXISTS session_events_subagent_native_seq
        ON session_events(session_id,json_extract(payload_json,'$.native.params.native_id'),seq)
        WHERE json_extract(payload_json,'$.native.params.native_id') IS NOT NULL;`);
    }
    const hasDurableTurns = !!db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_durable_turns'")
      .get();
    // A host restart cannot turn an unobserved child exit into success,
    // and must not prematurely close children of a recovering or cancelling session.
    for (const row of db.prepare(`SELECT DISTINCT n.session_id, s.status FROM native_subagents n JOIN agent_sessions s ON s.id=n.session_id`).all()) {
      const sessionId = String(row.session_id);
      const sessionStatus = String(row.status);
      if (!ACTIVE_SESSION_STATUSES.has(sessionStatus)) {
        this.finishSession(sessionId, 'unknown', 'HOST_RESTARTED');
        continue;
      }
      if (
        hasDurableTurns &&
        db.prepare("SELECT 1 FROM session_durable_turns WHERE session_id=? AND state IN ('pending','cancel_requested')").get(sessionId)
      ) {
        this.markObservationState(sessionId, 'reconnecting', 'HOST_RESTARTED');
      }
    }
  }

  private normalizeRecord(raw: NativeSubagentRecord): NativeSubagentRecord {
    const attemptSeq = typeof raw.attempt_seq === 'number' && raw.attempt_seq >= 1 ? raw.attempt_seq : 1;
    const attemptId = raw.attempt_id ?? null;
    const aliases = Array.isArray(raw.aliases) ? raw.aliases : [];
    const observationState = raw.observation_state ?? defaultObservationState(raw.status);
    const observationReason = raw.observation_reason ?? null;
    const stopState = raw.stop_state ?? null;
    return {
      ...raw,
      attempt_id: attemptId,
      attempt_seq: attemptSeq,
      aliases,
      observation_state: observationState,
      observation_reason: observationReason,
      stop_state: stopState,
    };
  }

  private record(row: Row, detail = false): NativeSubagentRecord {
    const value = this.normalizeRecord(JSON.parse(String(row.record_json)) as NativeSubagentRecord);
    const liveObservation = value.observation_state !== 'reconnecting' && value.observation_state !== 'disconnected';
    return {
      ...value,
      task: detail ? String(row.task ?? '') : '',
      output: detail ? String(row.output ?? '') : '',
      can_stop:
        value.can_stop &&
        !subagentTerminal(value.status) &&
        liveObservation &&
        this.ports.canControl(value.session_id),
    };
  }

  private ensureInitialAttempt(row: Row, old: NativeSubagentRecord) {
    const count = this.db
      .prepare('SELECT COUNT(*) AS c FROM native_subagent_attempts WHERE subagent_id=?')
      .get(old.id);
    if (Number(count?.c ?? 0) > 0) return;
    const attemptSeq = old.attempt_seq ?? 1;
    const attemptId = old.attempt_id ?? null;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO native_subagent_attempts(
          subagent_id,session_id,attempt_key,attempt_id,attempt_seq,status,started_at,updated_at,ended_at,activity,output,stop_json
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        old.id,
        old.session_id,
        attemptKeyOf(attemptId, attemptSeq),
        attemptId,
        attemptSeq,
        old.status,
        old.started_at,
        old.updated_at,
        old.ended_at,
        old.activity ?? '',
        String(row.output ?? ''),
        old.stop_state ? JSON.stringify(old.stop_state) : null,
      );
  }

  private findExistingRow(sessionId: string, scope: Scope, update: NativeSubagentUpdate): Row | undefined {
    const direct = this.db
      .prepare('SELECT * FROM native_subagents WHERE session_id=? AND native_id=?')
      .get(sessionId, update.native_id);
    if (direct) return direct;
    const incomingIds = new Set([update.native_id, ...(update.aliases ?? [])]);
    const sameSessionRows = this.db.prepare('SELECT * FROM native_subagents WHERE session_id=?').all(sessionId);
    for (const row of sameSessionRows) {
      const parsed = this.normalizeRecord(JSON.parse(String(row.record_json)) as NativeSubagentRecord);
      if (incomingIds.has(parsed.native_id) || (parsed.aliases ?? []).some(alias => incomingIds.has(alias))) {
        return row;
      }
    }
    // Cross-turn continuity: a resumed/reconnected child belonging to the same native root updates the original card.
    if (update.root_native_id && (scope.conversation_id || scope.team_id)) {
      const candidates = scope.conversation_id
        ? this.db
            .prepare('SELECT * FROM native_subagents WHERE project_id=? AND conversation_id=? ORDER BY sequence DESC')
            .all(scope.project_id, scope.conversation_id)
        : this.db
            .prepare('SELECT * FROM native_subagents WHERE project_id=? AND team_id=? ORDER BY sequence DESC')
            .all(scope.project_id, scope.team_id);
      for (const row of candidates) {
        const parsed = this.normalizeRecord(JSON.parse(String(row.record_json)) as NativeSubagentRecord);
        if (parsed.provider !== update.provider || parsed.root_native_id !== update.root_native_id) continue;
        if (incomingIds.has(parsed.native_id) || (parsed.aliases ?? []).some(alias => incomingIds.has(alias))) {
          return row;
        }
      }
    }
    return undefined;
  }

  observe(sessionId: string, kind: string, payload: unknown) {
    if (kind === 'session.runtime_disconnected') {
      this.markObservationState(sessionId, 'reconnecting', 'CNS_DISCONNECTED');
      return;
    }
    if (kind === 'session.runtime_reconnected') {
      this.markObservationState(sessionId, 'live', null);
      return;
    }
    if (['session.succeeded', 'session.failed', 'session.cancelled', 'session.unknown'].includes(kind)) {
      const obj = payload && typeof payload === 'object' ? (payload as Record<string, any>) : null;
      const reason =
        typeof obj?.error?.code === 'string'
          ? obj.error.code
          : typeof obj?.stop_reason === 'string'
            ? obj.stop_reason.toUpperCase()
            : kind === 'session.cancelled'
              ? null
              : 'SESSION_ENDED';
      this.finishSession(sessionId, kind === 'session.cancelled' ? 'cancelled' : 'unknown', reason);
      return;
    }
    const value = payload as { native?: { method?: string; params?: unknown }; method?: string; params?: unknown } | null;
    const native = value?.native ?? value;
    if (native?.method !== 'crossnode/subagent') return;
    const parsed = nativeSubagentUpdateSchema.safeParse(native.params);
    if (!parsed.success) return;
    this.update(sessionId, parsed.data);
  }

  markObservationState(sessionId: string, state: SubagentObservationState, reason: string | null) {
    const now = new Date().toISOString();
    for (const row of this.db.prepare('SELECT * FROM native_subagents WHERE session_id=?').all(sessionId)) {
      const old = this.normalizeRecord(JSON.parse(String(row.record_json)) as NativeSubagentRecord);
      if (subagentTerminal(old.status)) continue;
      if (old.observation_state === state && (old.observation_reason ?? null) === reason) continue;
      const next: NativeSubagentRecord = {
        ...old,
        observation_state: state,
        observation_reason: reason,
        updated_at: now,
      };
      this.db.prepare('UPDATE native_subagents SET record_json=? WHERE id=?').run(JSON.stringify(next), old.id);
      this.ports.changed?.(this.record({ ...row, record_json: JSON.stringify(next) }));
    }
  }

  update(sessionId: string, update: NativeSubagentUpdate) {
    const scope = this.ports.scope(sessionId);
    const previous = this.findExistingRow(sessionId, scope, update);
    const old = previous ? this.normalizeRecord(JSON.parse(String(previous.record_json)) as NativeSubagentRecord) : undefined;
    const now = new Date().toISOString();
    const recordId =
      old?.id ?? 'subagent-' + createHash('sha256').update(JSON.stringify([sessionId, update.native_id])).digest('hex').slice(0, 32);
    if (previous && old) this.ensureInitialAttempt(previous, old);

    const oldAttemptSeq = old?.attempt_seq ?? 0;
    const oldAttemptId = old?.attempt_id ?? null;
    const incomingAttemptId = update.attempt_id ?? null;
    const crossTurn = !!old && old.session_id !== sessionId;

    let targetAttemptSeq = oldAttemptSeq || 1;
    let targetAttemptId = incomingAttemptId ?? oldAttemptId;
    let targetAttemptKey = attemptKeyOf(targetAttemptId, targetAttemptSeq);
    let historicalAttemptRow: Row | undefined;
    let isNewAttempt = !old;

    if (old) {
      if (incomingAttemptId) {
        const existingById = this.db
          .prepare('SELECT * FROM native_subagent_attempts WHERE subagent_id=? AND attempt_key=?')
          .get(recordId, 'id:' + incomingAttemptId);
        if (existingById) {
          const seq = Number(existingById.attempt_seq);
          if (seq < oldAttemptSeq) {
            // Late event for an older attempt: update only historical attempt record, never regress latest card.
            const prevStatus = String(existingById.status) as NativeSubagentUpdate['status'];
            if (CONFIRMED_TERMINAL.has(prevStatus) && !subagentTerminal(update.status)) return;
            const endedAt = subagentTerminal(update.status)
              ? update.ended_at ?? (existingById.ended_at ? String(existingById.ended_at) : now)
              : null;
            this.db
              .prepare(
                `UPDATE native_subagent_attempts SET status=?,updated_at=?,ended_at=?,activity=?,output=? WHERE subagent_id=? AND attempt_key=?`,
              )
              .run(
                update.status,
                now,
                endedAt,
                update.activity ?? String(existingById.activity ?? ''),
                update.output ?? String(existingById.output ?? ''),
                recordId,
                'id:' + incomingAttemptId,
              );
            return;
          }
          targetAttemptSeq = seq;
          targetAttemptId = incomingAttemptId;
          targetAttemptKey = 'id:' + incomingAttemptId;
          historicalAttemptRow = existingById;
          isNewAttempt = false;
        } else if (
          !crossTurn &&
          oldAttemptId === null &&
          !subagentTerminal(old.status) &&
          (update.attempt_seq === undefined || update.attempt_seq === oldAttemptSeq)
        ) {
          // Bind concrete provider attempt_id onto an active blank attempt (e.g. queued Codex turn starting).
          targetAttemptSeq = oldAttemptSeq;
          targetAttemptId = incomingAttemptId;
          targetAttemptKey = 'id:' + incomingAttemptId;
          this.db
            .prepare('UPDATE native_subagent_attempts SET attempt_key=?,attempt_id=? WHERE subagent_id=? AND attempt_key=?')
            .run(targetAttemptKey, targetAttemptId, recordId, attemptKeyOf(null, oldAttemptSeq));
          historicalAttemptRow = this.db
            .prepare('SELECT * FROM native_subagent_attempts WHERE subagent_id=? AND attempt_key=?')
            .get(recordId, targetAttemptKey);
          isNewAttempt = false;
        } else {
          // New attempt on this child!
          targetAttemptSeq = crossTurn
            ? oldAttemptSeq + 1
            : Math.max(oldAttemptSeq + 1, update.attempt_seq ?? oldAttemptSeq + 1);
          targetAttemptId = incomingAttemptId;
          targetAttemptKey = 'id:' + incomingAttemptId;
          isNewAttempt = true;
        }
      } else if (update.attempt_seq !== undefined) {
        const effectiveSeq = crossTurn ? Math.max(oldAttemptSeq + 1, update.attempt_seq) : update.attempt_seq;
        if (!crossTurn && effectiveSeq < oldAttemptSeq) return;
        if (effectiveSeq > oldAttemptSeq) {
          targetAttemptSeq = effectiveSeq;
          targetAttemptId = null;
          targetAttemptKey = attemptKeyOf(null, targetAttemptSeq);
          isNewAttempt = true;
        } else {
          targetAttemptSeq = oldAttemptSeq;
          targetAttemptId = oldAttemptId;
          targetAttemptKey = attemptKeyOf(targetAttemptId, targetAttemptSeq);
          historicalAttemptRow = this.db
            .prepare('SELECT * FROM native_subagent_attempts WHERE subagent_id=? AND attempt_key=?')
            .get(recordId, targetAttemptKey);
          isNewAttempt = false;
        }
      } else if (crossTurn && !subagentTerminal(update.status)) {
        targetAttemptSeq = oldAttemptSeq + 1;
        targetAttemptId = null;
        targetAttemptKey = attemptKeyOf(null, targetAttemptSeq);
        isNewAttempt = true;
      } else {
        targetAttemptSeq = oldAttemptSeq;
        targetAttemptId = oldAttemptId;
        targetAttemptKey = attemptKeyOf(targetAttemptId, targetAttemptSeq);
        historicalAttemptRow = this.db
          .prepare('SELECT * FROM native_subagent_attempts WHERE subagent_id=? AND attempt_key=?')
          .get(recordId, targetAttemptKey);
        isNewAttempt = false;
      }

      // Monotonic guard within the same attempt: never allow completed/failed/cancelled to regress to running.
      if (!isNewAttempt && CONFIRMED_TERMINAL.has(old.status) && !subagentTerminal(update.status)) {
        return;
      }
    } else {
      targetAttemptSeq = update.attempt_seq ?? 1;
      targetAttemptId = incomingAttemptId;
      targetAttemptKey = attemptKeyOf(targetAttemptId, targetAttemptSeq);
    }

    const canonicalNativeId = old?.native_id ?? update.native_id;
    const aliases = mergeAliases(canonicalNativeId, old?.aliases, [
      ...(update.aliases ?? []),
      ...(update.native_id !== canonicalNativeId ? [update.native_id] : []),
    ]);
    const observationState = update.observation_state ?? defaultObservationState(update.status);
    const observationReason =
      update.observation_reason !== undefined
        ? update.observation_reason
        : observationState === 'live' || observationState === 'ended'
          ? null
          : old?.observation_reason ?? null;
    const preservedStopState =
      !isNewAttempt && old?.stop_state && old.stop_state.attempt_seq === targetAttemptSeq
        ? old.stop_state
        : null;
    const attemptStartedAt = isNewAttempt
      ? update.started_at ?? now
      : historicalAttemptRow?.started_at
        ? String(historicalAttemptRow.started_at)
        : old?.started_at ?? update.started_at ?? now;
    const attemptEndedAt = subagentTerminal(update.status)
      ? update.ended_at ?? (isNewAttempt ? now : old?.ended_at ?? now)
      : null;

    const record: NativeSubagentRecord = {
      id: recordId,
      project_id: old?.project_id ?? scope.project_id,
      session_id: sessionId,
      conversation_id: old?.conversation_id ?? scope.conversation_id,
      team_id: old?.team_id ?? scope.team_id,
      member_id: old?.member_id ?? scope.member_id,
      owner_name: scope.owner_name || old?.owner_name || update.provider,
      execution_node: scope.execution_node || old?.execution_node || 'local',
      provider: update.provider,
      ...(update.kind ?? old?.kind ? { kind: update.kind ?? old?.kind } : {}),
      ...(update.workflow_name !== undefined
        ? { workflow_name: update.workflow_name }
        : old?.workflow_name !== undefined
          ? { workflow_name: old.workflow_name }
          : {}),
      native_id: canonicalNativeId,
      parent_native_id: update.parent_native_id === undefined ? old?.parent_native_id ?? null : update.parent_native_id,
      root_native_id: update.root_native_id ?? old?.root_native_id ?? null,
      attempt_id: targetAttemptId,
      attempt_seq: targetAttemptSeq,
      aliases,
      title: update.title?.trim() || old?.title || canonicalNativeId,
      task: '',
      output: '',
      model: update.model === undefined ? old?.model ?? null : update.model,
      status: update.status,
      activity: update.activity !== undefined ? update.activity : isNewAttempt ? '' : old?.activity ?? '',
      started_at: old?.started_at ?? update.started_at ?? now,
      updated_at: now,
      ended_at: attemptEndedAt,
      can_stop: subagentTerminal(update.status) ? false : update.can_stop ?? (isNewAttempt ? false : old?.can_stop ?? false),
      observation_state: observationState,
      observation_reason: observationReason,
      stop_state: preservedStopState,
    };
    const task = update.task ?? String(previous?.task ?? '');
    const output = update.output !== undefined ? update.output : isNewAttempt ? '' : String(previous?.output ?? '');

    if (old) {
      this.db
        .prepare(
          `UPDATE native_subagents SET session_id=?,native_id=?,record_json=?,task=?,output=? WHERE id=?`,
        )
        .run(sessionId, canonicalNativeId, JSON.stringify(record), task, output, recordId);
    } else {
      this.db
        .prepare(
          `INSERT INTO native_subagents(id,project_id,session_id,conversation_id,team_id,native_id,record_json,task,output)
           VALUES(?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          record.id,
          record.project_id,
          sessionId,
          record.conversation_id,
          record.team_id,
          record.native_id,
          JSON.stringify(record),
          task,
          output,
        );
    }
    this.db
      .prepare(
        `INSERT INTO native_subagent_attempts(
          subagent_id,session_id,attempt_key,attempt_id,attempt_seq,status,started_at,updated_at,ended_at,activity,output,stop_json
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(subagent_id,attempt_key) DO UPDATE SET
          session_id=excluded.session_id,
          attempt_id=COALESCE(excluded.attempt_id,native_subagent_attempts.attempt_id),
          attempt_seq=excluded.attempt_seq,
          status=excluded.status,
          updated_at=excluded.updated_at,
          ended_at=excluded.ended_at,
          activity=excluded.activity,
          output=excluded.output,
          stop_json=COALESCE(excluded.stop_json,native_subagent_attempts.stop_json)`,
      )
      .run(
        record.id,
        sessionId,
        targetAttemptKey,
        targetAttemptId,
        targetAttemptSeq,
        record.status,
        attemptStartedAt,
        now,
        attemptEndedAt,
        record.activity,
        output,
        preservedStopState ? JSON.stringify(preservedStopState) : null,
      );
    this.ports.changed?.(this.record({ record_json: JSON.stringify(record), task, output }));
  }

  private finishSession(sessionId: string, status: 'cancelled' | 'unknown', reason: string | null = null) {
    for (const row of this.db.prepare('SELECT record_json FROM native_subagents WHERE session_id=?').all(sessionId)) {
      const old = this.normalizeRecord(JSON.parse(String(row.record_json)) as NativeSubagentRecord);
      if (!subagentTerminal(old.status)) {
        const observationState: SubagentObservationState =
          status === 'cancelled'
            ? 'ended'
            : reason === 'DISCONNECTED' || reason === 'CNS_DISCONNECTED'
              ? 'disconnected'
              : 'detached';
        const activity =
          status === 'cancelled'
            ? '所属运行已停止'
            : reason === 'HOST_RESTARTED'
              ? '宿主已重启，未收到子任务终态'
              : reason === 'DISCONNECTED'
                ? '连接已断开，子任务结果未知'
                : '运行已结束，未收到子任务终态';
        this.update(sessionId, {
          provider: old.provider,
          native_id: old.native_id,
          ...(old.attempt_id ? { attempt_id: old.attempt_id } : {}),
          attempt_seq: old.attempt_seq ?? 1,
          status,
          can_stop: false,
          activity,
          observation_state: observationState,
          observation_reason: status === 'cancelled' ? null : reason ?? 'SUBAGENT_RESULT_UNCONFIRMED',
        });
      }
    }
  }

  listForNativeRoot(
    projectId: string,
    rootNativeId: string,
    scope: { conversation_id?: string | null; team_id?: string | null },
  ): SeededSubagent[] {
    if (!rootNativeId) return [];
    const clauses = ['project_id=?'];
    const values: string[] = [projectId];
    if (scope.conversation_id) { clauses.push('conversation_id=?'); values.push(scope.conversation_id); }
    else if (scope.team_id) { clauses.push('team_id=?'); values.push(scope.team_id); }
    else return [];
    const rows = this.db
      .prepare(`SELECT record_json,task FROM native_subagents WHERE ${clauses.join(' AND ')} ORDER BY sequence`)
      .all(...values);
    const result: SeededSubagent[] = [];
    for (const row of rows) {
      const rec = this.normalizeRecord(JSON.parse(String(row.record_json)) as NativeSubagentRecord);
      if (rec.root_native_id !== rootNativeId) continue;
      result.push({
        ...(rec.kind ? { kind: rec.kind } : {}),
        ...(rec.workflow_name !== undefined ? { workflow_name: rec.workflow_name } : {}),
        native_id: rec.native_id,
        parent_native_id: rec.parent_native_id,
        title: rec.title,
        ...(row.task ? { task: String(row.task).slice(0, 4000) } : {}),
        model: rec.model,
        status: rec.status,
        attempt_id: rec.attempt_id ?? null,
        attempt_seq: rec.attempt_seq ?? 1,
        ...(rec.aliases?.length ? { aliases: rec.aliases } : {}),
      });
      if (result.length >= 256) break;
    }
    return result;
  }

  list(args: { project_id: string; conversation_id?: string; team_id?: string }): NativeSubagentRecord[] {
    const clauses = ['project_id=?'];
    const values = [args.project_id];
    if (args.conversation_id) { clauses.push('conversation_id=?'); values.push(args.conversation_id); }
    if (args.team_id) { clauses.push('team_id=?'); values.push(args.team_id); }
    // Metadata-only reads: polling a hundred tasks never retransmits their transcripts.
    return this.db.prepare(`SELECT record_json FROM native_subagents WHERE ${clauses.join(' AND ')} ORDER BY sequence`).all(...values)
      .map(row => this.record(row));
  }

  get(args: { project_id: string; subagent_id: string; before?: number; after?: number; limit?: number }) {
    const row = this.db.prepare('SELECT * FROM native_subagents WHERE project_id=? AND id=?').get(args.project_id, args.subagent_id);
    if (!row) fail('NOT_FOUND', 'This subagent does not belong to this project.');
    const record = this.record(row, true);
    const limit = args.limit ?? 200;
    const attemptRows = this.db
      .prepare('SELECT * FROM native_subagent_attempts WHERE subagent_id=? ORDER BY attempt_seq ASC, sequence ASC')
      .all(record.id);
    const sessionIds = [...new Set([record.session_id, ...attemptRows.map(a => String(a.session_id))])];
    const nativeIds = [...new Set([record.native_id, ...(record.aliases ?? [])])];

    // Status snapshots already live in the record; left in, they crowd half of each page out.
    const collected = new Map<number, { seq: number; kind: string; payload_json: string; created_at: string }>();
    if (args.after !== undefined) {
      const stmt = this.db.prepare(
        `SELECT seq,kind,payload_json,created_at FROM session_events
         WHERE session_id=?
           AND json_extract(payload_json,'$.native.params.native_id') IS NOT NULL
           AND json_extract(payload_json,'$.native.params.native_id')=?
           AND json_extract(payload_json,'$.native.method') IS NOT 'crossnode/subagent'
           AND seq>?
         ORDER BY seq ASC LIMIT ?`,
      );
      for (const sid of sessionIds) {
        for (const nid of nativeIds) {
          for (const ev of stmt.all(sid, nid, args.after, limit + 1)) {
            const seq = Number(ev.seq);
            if (!collected.has(seq)) {
              collected.set(seq, {
                seq,
                kind: String(ev.kind),
                payload_json: String(ev.payload_json),
                created_at: String(ev.created_at),
              });
            }
          }
        }
      }
      const sorted = [...collected.values()].sort((a, b) => a.seq - b.seq);
      const hasMoreAfter = sorted.length > limit;
      const page = hasMoreAfter ? sorted.slice(0, limit) : sorted;
      return {
        ...record,
        events: page.map(event => ({
          sequence: event.seq,
          kind: event.kind,
          payload: JSON.parse(event.payload_json),
          created_at: event.created_at,
        })),
        next_before: null,
        has_more_after: hasMoreAfter,
        attempts: this.formatAttempts(attemptRows),
      };
    }

    const before = args.before ?? Number.MAX_SAFE_INTEGER;
    const stmt = this.db.prepare(
      `SELECT seq,kind,payload_json,created_at FROM session_events
       WHERE session_id=?
         AND json_extract(payload_json,'$.native.params.native_id') IS NOT NULL
         AND json_extract(payload_json,'$.native.params.native_id')=?
         AND json_extract(payload_json,'$.native.method') IS NOT 'crossnode/subagent'
         AND seq<?
       ORDER BY seq DESC LIMIT ?`,
    );
    for (const sid of sessionIds) {
      for (const nid of nativeIds) {
        for (const ev of stmt.all(sid, nid, before, limit + 1)) {
          const seq = Number(ev.seq);
          if (!collected.has(seq)) {
            collected.set(seq, {
              seq,
              kind: String(ev.kind),
              payload_json: String(ev.payload_json),
              created_at: String(ev.created_at),
            });
          }
        }
      }
    }
    const descending = [...collected.values()].sort((a, b) => b.seq - a.seq);
    const more = descending.length > limit;
    const page = (more ? descending.slice(0, limit) : descending).reverse();
    return {
      ...record,
      events: page.map(event => ({
        sequence: event.seq,
        kind: event.kind,
        payload: JSON.parse(event.payload_json),
        created_at: event.created_at,
      })),
      next_before: more && page.length ? page[0]!.seq : null,
      attempts: this.formatAttempts(attemptRows),
    };
  }

  private formatAttempts(rows: Row[]): NativeSubagentAttemptSummary[] {
    return rows.map(row => ({
      attempt_key: String(row.attempt_key),
      attempt_id: row.attempt_id ? String(row.attempt_id) : null,
      attempt_seq: Number(row.attempt_seq),
      session_id: String(row.session_id),
      status: String(row.status) as NativeSubagentUpdate['status'],
      started_at: String(row.started_at),
      updated_at: String(row.updated_at),
      ended_at: row.ended_at ? String(row.ended_at) : null,
      activity: String(row.activity ?? ''),
      stop_state: row.stop_json ? (JSON.parse(String(row.stop_json)) as NativeSubagentStopState) : null,
    }));
  }

  private persistStopState(subagentId: string, attemptSeq: number, attemptId: string | null, result: SubagentStopResult) {
    const row = this.db.prepare('SELECT * FROM native_subagents WHERE id=?').get(subagentId);
    if (!row) return;
    const current = this.normalizeRecord(JSON.parse(String(row.record_json)) as NativeSubagentRecord);
    const stopState: NativeSubagentStopState = {
      attempt_id: attemptId,
      attempt_seq: attemptSeq,
      status: result.status,
      reason: result.reason ?? null,
      requested_at: new Date().toISOString(),
    };
    this.db
      .prepare('UPDATE native_subagent_attempts SET stop_json=? WHERE subagent_id=? AND attempt_seq=?')
      .run(JSON.stringify(stopState), subagentId, attemptSeq);
    if ((current.attempt_seq ?? 1) === attemptSeq) {
      const updated: NativeSubagentRecord = { ...current, stop_state: stopState };
      this.db.prepare('UPDATE native_subagents SET record_json=? WHERE id=?').run(JSON.stringify(updated), subagentId);
      this.ports.changed?.(this.record({ ...row, record_json: JSON.stringify(updated) }));
    }
  }

  async stop(
    args: { project_id: string; subagent_id: string; attempt_id?: string; attempt_seq?: number },
    requestId: string,
  ): Promise<SubagentStopResult> {
    const row = this.db.prepare('SELECT * FROM native_subagents WHERE project_id=? AND id=?').get(args.project_id, args.subagent_id);
    if (!row) fail('NOT_FOUND', 'This subagent does not belong to this project.');
    const record = this.record(row);
    const attemptSeq = record.attempt_seq ?? 1;
    const attemptId = record.attempt_id ?? null;
    if (record.status === 'unknown') {
      return { status: 'rejected', reason: 'SUBAGENT_STATE_UNKNOWN' };
    }
    if (CONFIRMED_TERMINAL.has(record.status)) {
      return { status: 'rejected', reason: 'ALREADY_TERMINAL', confirmed_terminal: true };
    }
    if (args.attempt_id && attemptId && args.attempt_id !== attemptId) {
      return { status: 'rejected', reason: 'ATTEMPT_MISMATCH' };
    }
    if (args.attempt_seq && args.attempt_seq !== attemptSeq) {
      return { status: 'rejected', reason: 'ATTEMPT_MISMATCH' };
    }
    if (!record.can_stop) {
      return { status: 'rejected', reason: 'UNSUPPORTED_OR_INACTIVE' };
    }
    // Accepted means the native stop request was accepted, not that termination was observed.
    const outcome = await this.ports.stop(record.session_id, record.native_id, requestId, attemptId ?? undefined);
    this.persistStopState(record.id, attemptSeq, attemptId, outcome);
    return outcome;
  }
}
