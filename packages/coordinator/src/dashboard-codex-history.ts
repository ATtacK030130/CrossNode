import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { CodexDashboardCollector } from '../../agent-host/src/dashboard-codex.ts';
import type { DashboardSpeed } from '../../contracts/src/dashboard.ts';

const MAX_EVENTS_PER_TURN = 20_000;
const MAX_TURN_ITEMS = 1_024;
const MAX_CACHED_TURNS = 64;

type RecoveredSpeed = { value: DashboardSpeed; observed_at: string; received_at: string };
type CachedTurn = { seq: number; nativeId: string; model: string | undefined; speed: RecoveredSpeed | undefined };

const usageFields = [
  'totalTokens', 'inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningOutputTokens',
];
const projectFields = (source: string, fields: string[]) =>
  fields.map(field => "'" + field + "', json_extract(" + source + ", '$." + field + "')").join(', ');

/** Preserve evidence that an item had text without reading its content out of SQLite. */
const projectItem = (source: string) => "json_object(" +
  projectFields(source, ['id', 'type', 'startedAtMs', 'completedAtMs']) +
  ", 'text', CASE WHEN json_type(" + source + ", '$.text')='text'" +
  " AND json_extract(" + source + ", '$.text')<>'' THEN 'x' ELSE '' END)";

const projectUsage = (scope: 'last' | 'total') =>
  "CASE WHEN json_type(params, '$.tokenUsage." + scope + "')='object' THEN json_object(" +
  projectFields("json_extract(params,'$.tokenUsage." + scope + "')", usageFields) + ') END';

/** Owns only bounded, read-only projections of finished Codex turns. */
export class CodexSpeedHistory {
  private readonly db: DatabaseSync;
  private readonly cache = new Map<string, CachedTurn>();
  private latestSequence?: StatementSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  recover(sessionId: string, nativeId: string, model: string | undefined): RecoveredSpeed | undefined {
    if (!nativeId) return;
    let latest;
    try {
      if (!this.latestSequence) {
        if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_events'").get()) return;
        this.latestSequence = this.db.prepare('SELECT seq FROM session_events WHERE session_id=? ORDER BY seq DESC LIMIT 1');
      }
      latest = this.latestSequence.get(sessionId);
    } catch {
      return;
    }
    if (!latest) return;

    const seq = Number(latest.seq);
    const previous = this.cache.get(sessionId);
    if (previous) this.cache.delete(sessionId);
    let cached = previous;
    if (cached?.seq !== seq || cached.nativeId !== nativeId || cached.model !== model) {
      let speed;
      try {
        speed = this.replay(sessionId, seq, nativeId, model);
      } catch {
        // Invalid legacy event data must not hide the rest of the dashboard.
      }
      cached = { seq, nativeId, model, speed };
    }
    this.cache.set(sessionId, cached);
    if (this.cache.size > MAX_CACHED_TURNS) this.cache.delete(this.cache.keys().next().value!);
    return cached.speed;
  }

  private replay(sessionId: string, seq: number, nativeId: string, model: string | undefined): RecoveredSpeed | undefined {
    const beyondLimit = this.db.prepare(
      'SELECT 1 FROM session_events WHERE session_id=? AND seq<=? ORDER BY seq LIMIT 1 OFFSET ?',
    ).get(sessionId, seq, MAX_EVENTS_PER_TURN);
    if (beyondLimit) return;

    const events = this.db.prepare(
      "WITH native_events AS (" +
      " SELECT created_at, seq, json_extract(payload_json,'$.native.method') AS method," +
      " json_extract(payload_json,'$.native.params') AS params" +
      " FROM session_events WHERE session_id=? AND seq<=?" +
      " AND kind IN ('native.event','message.delta','turn.finished','tool.requested','native.goal.turn.finished')" +
      " AND json_valid(payload_json)" +
      ") SELECT created_at, method, json_array_length(params,'$.turn.items') AS turn_items, json_object(" +
      projectFields('params', ['threadId', 'turnId', 'itemId', 'callId', 'toModel', 'startedAtMs', 'completedAtMs']) +
      ", 'threadSettings', json_object('model', json_extract(params,'$.threadSettings.model'))," +
      " 'item', CASE WHEN json_type(params,'$.item')='object' THEN " + projectItem("json_extract(params,'$.item')") + " END," +
      " 'delta', CASE WHEN json_type(params,'$.delta')='text' THEN" +
      " CASE WHEN json_extract(params,'$.delta')<>'' THEN 'x' ELSE '' END END," +
      " 'tokenUsage', json_object('last', " + projectUsage('last') + ", 'total', " + projectUsage('total') + ")," +
      " 'turn', CASE WHEN json_type(params,'$.turn')='object' THEN json_object(" +
      projectFields("json_extract(params,'$.turn')", ['id', 'status']) +
      ", 'items', CASE WHEN json_type(params,'$.turn.items')='array' AND json_array_length(params,'$.turn.items')<=?" +
      " THEN (SELECT json_group_array(" + projectItem('value') +
      ") FROM json_each(params,'$.turn.items')) END) END) AS projected" +
      " FROM native_events WHERE json_extract(params,'$.threadId')=?" +
      " AND (method GLOB 'item/*' OR method IN ('turn/started','turn/completed','model/rerouted'," +
      " 'thread/compacted','thread/settings/updated','thread/tokenUsage/updated')) ORDER BY seq",
    );
    let observedAt = 0;
    let result: RecoveredSpeed | undefined;
    const collector = new CodexDashboardCollector({
      now: () => observedAt,
      emit: ({ speed, model: observedModel, observed_at }) => {
        if (!speed) return;
        result = speed.phase === 'complete' && speed.samples?.length && speed.tokens_per_second !== null &&
          (!model || model === observedModel)
          ? { value: speed, observed_at, received_at: observed_at }
          : undefined;
      },
    });
    try {
      collector.start(nativeId, model);
      for (const event of events.iterate(sessionId, seq, MAX_TURN_ITEMS, nativeId)) {
        if (Number(event.turn_items) > MAX_TURN_ITEMS) return;
        const time = Date.parse(String(event.created_at));
        if (!Number.isFinite(time)) continue;
        observedAt = Math.max(observedAt, time);
        // Host receipt stamps can reflect journal replay or batching. A fixed delta clock
        // makes the collector require the original native item timestamps for this replay.
        collector.observe({ method: event.method, params: JSON.parse(String(event.projected)) }, 0);
      }
      return result;
    } finally {
      collector.dispose();
    }
  }
}
