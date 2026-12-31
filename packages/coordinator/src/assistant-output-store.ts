import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { Buffer } from 'node:buffer';
import type { AssistantOutput } from '../../contracts/src/assistant-output.ts';
import { hasPlanPayload, sanitizePlan, type Plan } from '../../contracts/src/plan.ts';
import { assistantOutputView, projectAssistantOutput } from './assistant-output.ts';
import type { AssistantOutputProjection } from './assistant-output.ts';

type Provider = 'claude' | 'codex' | 'dsh' | 'antigravity' | 'minimax' | 'zcode' | 'grok' | 'pi';
// Version 7 retains Claude record UUIDs and applies explicit retractions.
// Codex 8 also projects native plan items previously ignored after the cursor.
// Claude 9 merges a per-block text snapshot into its stream instead of duplicating it.
// Claude 10 preserves text when a later per-block snapshot carries only non-text blocks.
// Version 11 (Claude, Codex, Antigravity) materializes execution plans in assistant_output.plan;
// Version 12 (Codex) preserves async delivery and structured questions on `request_user_input_async` items;
// Version 13 (Claude, Codex, Antigravity, Grok) adds incremental Claude TaskCreate/TaskUpdate/TaskList/TaskGet
// session plans, Antigravity update_steps + 5 statuses (done/skipped/failed), and ACP replay filtering;
// Version 14 (MiniMax, ZCode) adds native todowrite / TodoWrite / TodoRead session plans (with cancelled -> skipped);
// Version 10 (DSH) adds native todo/write turn-scoped checklist plans.
const DSH_CACHE_VERSION = 10;
const PLAN_CACHE_VERSION = 13;
const EXTENDED_PLAN_CACHE_VERSION = 14;
const CODEX_CACHE_VERSION = 13;
const PAGE_SIZE = 4096;
const LEGACY_CHARACTERS = 200_000;
const active = new Set(['accepted', 'preparing', 'running', 'starting', 'queued', 'cancelling']);

function legacyPrefix(text: string): string {
  // UTF-16 length is an upper bound on code points. Longer transcripts only
  // need traversal up to the retained prefix, without expanding the tail.
  let end = text.length;
  if (end > LEGACY_CHARACTERS) {
    end = 0;
    let characters = 0;
    for (const character of text) {
      if (characters === LEGACY_CHARACTERS) break;
      end += character.length;
      characters++;
    }
  }
  // Copy the retained code units: a V8 substring can otherwise keep its entire
  // source alive. UTF-16 also preserves lone surrogates, unlike UTF-8 encoding.
  return Buffer.from(text.slice(0, end), 'utf16le').toString('utf16le');
}

/** Legacy text stays readable when source events were not retained. */
export function legacyAssistantOutput(text: string, status: string, truncated = false): AssistantOutput {
  const running = active.has(status);
  const partial = ['failed', 'cancelled', 'unknown'].includes(status);
  const limited = legacyPrefix(text);
  return {
    version: 1,
    messages: limited ? [{ id: 'legacy', text: limited, channel: 'unclassified',
      status: running ? 'streaming' : partial ? 'partial' : 'complete', basis: 'legacy' }] : [],
    final_message_id: null,
    status: running ? 'streaming' : partial ? 'interrupted' : 'unknown',
    truncated: truncated || limited.length < text.length,
  };
}

const MEM_CACHE_MAX = 64;
const PLAN_MEM_CACHE_MAX = 2048;
interface PlanMemCacheEntry {
  provider: Provider;
  cacheVersion: number;
  cursor: number;
  plan: Plan | null;
}
interface MemCacheEntry {
  provider: Provider;
  cacheVersion: number;
  cursor: number;
  incomplete: number;
  // Keep the last persisted checkpoint separate from a newer, replayable
  // in-memory suffix. A replaced or invalidated SQLite row wins on every read.
  encoded: string;
  checkpointCursor: number;
  checkpointAt: number;
  projection: AssistantOutputProjection;
}

/** Rebuildable display cache. Source events and the legacy transcript are never overwritten. */
export class AssistantOutputStore {
  private readonly db: DatabaseSync;
  private readonly memCache = new Map<string, MemCacheEntry>();
  private readonly planCache = new Map<string, PlanMemCacheEntry>();
  private provider?: StatementSync;
  private cachedView?: StatementSync;
  private cachedPlanMeta?: StatementSync;
  private cachedPlanJson?: StatementSync;
  private hasNewerEvent?: StatementSync;
  private eventsAfter?: StatementSync;
  private saveView?: StatementSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS assistant_output_views(
      session_id TEXT PRIMARY KEY,provider TEXT NOT NULL,cache_version INTEGER NOT NULL,
      event_cursor INTEGER NOT NULL,projection_json TEXT NOT NULL,incomplete INTEGER NOT NULL DEFAULT 0
    );`);
  }

  private cacheProjection(sessionId: string, entry: MemCacheEntry) {
    if (this.memCache.has(sessionId)) this.memCache.delete(sessionId);
    else if (this.memCache.size >= MEM_CACHE_MAX) {
      const oldest = this.memCache.keys().next().value;
      if (oldest !== undefined) this.memCache.delete(oldest);
    }
    this.memCache.set(sessionId, entry);
    const sanitized = sanitizePlan(entry.projection.plan);
    this.cachePlan(sessionId, {
      provider: entry.provider,
      cacheVersion: entry.cacheVersion,
      cursor: entry.cursor,
      plan: hasPlanPayload(sanitized) ? sanitized : null,
    });
  }

  private cachePlan(sessionId: string, entry: PlanMemCacheEntry) {
    if (this.planCache.has(sessionId)) this.planCache.delete(sessionId);
    else if (this.planCache.size >= PLAN_MEM_CACHE_MAX) {
      const oldest = this.planCache.keys().next().value;
      if (oldest !== undefined) this.planCache.delete(oldest);
    }
    this.planCache.set(sessionId, entry);
  }

  /**
   * Lightweight plan-only read used for cross-turn session plan folding.
   * Reads only metadata / `$.plan` JSON without deserializing full reply text or thrashing `memCache`.
   */
  readPlan(sessionId: string, status: string): Plan | null {
    const provider = (this.provider ??= this.db.prepare('SELECT provider FROM agent_sessions WHERE id=?')).get(sessionId)?.provider;
    if (
      provider !== 'claude' &&
      provider !== 'codex' &&
      provider !== 'antigravity' &&
      provider !== 'grok' &&
      provider !== 'minimax' &&
      provider !== 'zcode' &&
      provider !== 'dsh'
    )
      return null;
    const cacheVersion =
      provider === 'dsh'
        ? DSH_CACHE_VERSION
        : provider === 'codex'
          ? CODEX_CACHE_VERSION
          : provider === 'minimax' || provider === 'zcode'
            ? EXTENDED_PLAN_CACHE_VERSION
            : PLAN_CACHE_VERSION;
    const meta = (this.cachedPlanMeta ??= this.db.prepare(
      'SELECT provider,cache_version,event_cursor,incomplete FROM assistant_output_views WHERE session_id=?',
    )).get(sessionId);

    if (
      meta &&
      meta.provider === provider &&
      meta.cache_version === cacheVersion &&
      Number(meta.incomplete) === 0
    ) {
      const dbCursor = Number(meta.event_cursor);
      const newer = (this.hasNewerEvent ??= this.db.prepare(
        'SELECT 1 FROM session_events WHERE session_id=? AND seq>? LIMIT 1',
      )).get(sessionId, dbCursor);
      if (!newer) {
        const hit = this.planCache.get(sessionId);
        if (
          hit &&
          hit.provider === provider &&
          hit.cacheVersion === cacheVersion &&
          hit.cursor === dbCursor
        ) {
          return hit.plan;
        }
        const row = (this.cachedPlanJson ??= this.db.prepare(
          "SELECT json_extract(projection_json, '$.plan') AS plan_json FROM assistant_output_views WHERE session_id=?",
        )).get(sessionId);
        let plan: Plan | null = null;
        if (typeof row?.plan_json === 'string') {
          try {
            const parsed = sanitizePlan(JSON.parse(row.plan_json));
            plan = hasPlanPayload(parsed) ? parsed : null;
          } catch {
            plan = null;
          }
        }
        this.cachePlan(sessionId, { provider, cacheVersion, cursor: dbCursor, plan });
        return plan;
      }
    } else if (!meta && !active.has(status)) {
      const hasAny = (this.hasNewerEvent ??= this.db.prepare(
        'SELECT 1 FROM session_events WHERE session_id=? AND seq>? LIMIT 1',
      )).get(sessionId, 0);
      if (!hasAny) {
        const hit = this.planCache.get(sessionId);
        if (hit && hit.provider === provider && hit.cacheVersion === cacheVersion && hit.cursor === 0) {
          return hit.plan;
        }
        this.cachePlan(sessionId, { provider, cacheVersion, cursor: 0, plan: null });
        return null;
      }
    }
    const full = this.read(sessionId, status, '', false);
    return full.plan ?? null;
  }

  read(sessionId: string, status: string, legacyText: string, truncated = false): AssistantOutput {
    // Reuse SQL compilation, never query results. Preparing on first use also
    // preserves construction before the source session tables are initialized.
    const provider = (this.provider ??= this.db.prepare('SELECT provider FROM agent_sessions WHERE id=?')).get(sessionId)?.provider;
    if (provider !== 'claude' && provider !== 'codex' && provider !== 'dsh' && provider !== 'antigravity' && provider !== 'minimax' && provider !== 'zcode' && provider !== 'grok' && provider !== 'pi')
      return legacyAssistantOutput(legacyText, status, truncated);
    const cacheVersion =
      provider === 'dsh'
        ? DSH_CACHE_VERSION
        : provider === 'codex'
          ? CODEX_CACHE_VERSION
          : provider === 'minimax' || provider === 'zcode'
            ? EXTENDED_PLAN_CACHE_VERSION
            : PLAN_CACHE_VERSION;
    const cached = (this.cachedView ??= this.db.prepare('SELECT * FROM assistant_output_views WHERE session_id=?')).get(sessionId);
    let cursor = 0;
    let projection: AssistantOutputProjection | undefined;
    let memHit = false;
    const mem = this.memCache.get(sessionId);
    if (cached?.cache_version === cacheVersion && cached.provider === provider) {
      const dbCursor = Number(cached.event_cursor);
      const dbIncomplete = Number(cached.incomplete);
      const dbEncoded = String(cached.projection_json);
      if (
        mem &&
        mem.provider === provider &&
        mem.cacheVersion === cacheVersion &&
        mem.checkpointCursor === dbCursor &&
        mem.incomplete === dbIncomplete &&
        mem.encoded === dbEncoded
      ) {
        projection = mem.projection;
        cursor = mem.cursor;
        memHit = true;
      } else {
        try {
          const parsed = JSON.parse(dbEncoded);
          if (parsed?.version === 1 && Array.isArray(parsed.messages)) {
            projection = projectAssistantOutput(provider, parsed, {});
            cursor = dbCursor;
          }
        } catch { /* A corrupt display cache is rebuilt from authoritative events. */ }
      }
    }
    const events = (this.eventsAfter ??= this.db.prepare(
      'SELECT seq,kind,payload_json FROM session_events WHERE session_id=? AND seq>? ORDER BY seq LIMIT ?',
    )).iterate(sessionId, cursor, PAGE_SIZE + 1);
    let processed = 0;
    let rebuilding = false;
    let onlyDeltas = true;
    let malformed = cursor > 0 && cached?.incomplete === 1;
    let pendingActivity: Record<string, unknown> | undefined;
    const flushActivity = () => {
      if (!pendingActivity) return;
      const activity = pendingActivity;
      pendingActivity = undefined;
      try {
        projection = projectAssistantOutput(provider, projection, activity);
      } catch {
        malformed = true;
      }
    };
    // Stream potentially large tool results. The lookahead belongs to the next
    // page and must never advance the cursor or affect this page's checkpoint.
    for (const event of events) {
      if (processed === PAGE_SIZE) {
        rebuilding = true;
        break;
      }
      processed++;
      if (event.kind !== 'message.delta' && event.kind !== 'stream.event' && event.kind !== 'reasoning.delta')
        onlyDeltas = false;
      try {
        const payload = JSON.parse(String(event.payload_json));
        const frame = {
          ...payload, kind: String(event.kind), event_seq: Number(event.seq),
        };
        // With no native envelope, session.activity only normalizes the current
        // projection and advances its receipt. Ordered adjacent receipts can
        // share that work; native-bearing activity still follows the full reducer.
        if (event.kind === 'session.activity' && !Object.hasOwn(frame, 'native')) {
          pendingActivity = frame;
        } else {
          flushActivity();
          projection = projectAssistantOutput(provider, projection, frame);
        }
      } catch {
        malformed = true;
      }
      cursor = Number(event.seq);
    }
    flushActivity();
    let projectionChanged = !memHit || processed > 0;
    // Runtime teardown is distinct from the protocol's final-answer signal. Never
    // manufacture a successful final answer from a process exit or a job status.
    if (!rebuilding && projection && !active.has(status) &&
      (projection.status === 'streaming' || ['failed', 'cancelled', 'unknown'].includes(status) ||
        projection.images?.some((image) => image.status === 'generating'))) {
      projection = projectAssistantOutput(provider as Provider, projection, {
        kind: status === 'failed' || status === 'cancelled' ? 'session.' + status :
          status === 'succeeded' ? 'session.succeeded' : 'session.unknown',
      });
      projectionChanged = true;
    }
    if (projection) {
      const dirty = memHit && mem && mem.cursor !== mem.checkpointCursor;
      const now = performance.now();
      // Keep first paint, cache migrations, rebuilds and all boundary events
      // durable. The source journal already contains every streaming delta.
      if (memHit && mem && !rebuilding && !malformed && active.has(status) &&
          now - mem.checkpointAt < 1000 && !this.db.isTransaction && onlyDeltas) {
        if (projectionChanged) this.cacheProjection(sessionId, { ...mem, projection, cursor });
      } else if (projectionChanged || dirty) {
        const encoded = JSON.stringify(projection);
        if (cached?.event_cursor !== cursor || cached?.projection_json !== encoded || cached?.cache_version !== cacheVersion || cached?.incomplete !== Number(malformed))
          (this.saveView ??= this.db.prepare(`INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)
            ON CONFLICT(session_id) DO UPDATE SET provider=excluded.provider,cache_version=excluded.cache_version,
            event_cursor=excluded.event_cursor,projection_json=excluded.projection_json,incomplete=excluded.incomplete`)).run(
            sessionId, provider, cacheVersion, cursor, encoded, Number(malformed),
          );
        this.cacheProjection(sessionId, {
          provider,
          cacheVersion,
          cursor,
          incomplete: Number(malformed),
          checkpointCursor: cursor,
          checkpointAt: now,
          encoded,
          projection,
        });
      }
    } else {
      this.memCache.delete(sessionId);
    }
    if (rebuilding || malformed || !projection?.messages.some((message) => message.text.trim())) {
      const fallback = legacyAssistantOutput(legacyText, status, truncated);
      const projected = projection ? assistantOutputView(projection) : undefined;
      if (projected?.images?.length) fallback.images = projected.images;
      if (projected?.reply_images?.length) fallback.reply_images = projected.reply_images;
      if (projected?.plan) fallback.plan = projected.plan;
      if (rebuilding) fallback.rebuilding = true;
      // The unstructured legacy text can still contain an explicitly retracted
      // draft. Do not resurrect it when that draft was the only visible text,
      // including while a later page is rebuilding or an unrelated row is bad.
      if (projected && projection?.claude_retracted_uuids?.length) {
        if (rebuilding) projected.rebuilding = true;
        if (malformed) { projected.status = 'unknown'; projected.final_message_id = null; }
        return projected;
      }
      // An empty or whitespace-only confirmed turn may legitimately have no natural-language reply.
      return !legacyText.trim() && projected && !rebuilding && !malformed ? projected : fallback;
    }
    return assistantOutputView(projection);
  }

  cursor(sessionId: string): number {
    const mem = this.memCache.get(sessionId);
    if (mem) return mem.cursor;
    const row = (this.cachedView ??= this.db.prepare('SELECT * FROM assistant_output_views WHERE session_id=?')).get(sessionId);
    return typeof row?.event_cursor === 'number' ? row.event_cursor : 0;
  }
}
