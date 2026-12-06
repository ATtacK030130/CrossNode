import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import { fail, id } from '../../contracts/src/index.ts';
import { stripCrossnodePromptContext } from '../../agent-host/src/native-title.ts';
import { openSqliteDatabase } from '../../platform/src/sqlite.ts';

type Row = Record<string, SQLOutputValue>;

export const historySourceKindSchema = z.enum([
  'conversation_turn',
  'swarm_board',
  'swarm_decision',
]);

export type HistorySourceKind = z.infer<typeof historySourceKindSchema>;

export const historyOwnerProcedures = {
  'history.search': z
    .object({
      project_id: id.optional(),
      query: z.string().trim().min(1).max(400),
      kinds: z.array(historySourceKindSchema).max(3).optional(),
      include_archived: z.boolean().default(true),
      limit: z.number().int().min(1).max(50).default(20),
      offset: z.number().int().min(0).max(5000).default(0),
    })
    .strict(),
  'history.get': z
    .object({
      project_id: id.optional(),
      doc_id: z.string().trim().min(1).max(200),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(32768).default(8192),
    })
    .strict(),
} as const;

export interface HistorySearchHit {
  doc_id: string;
  project_id: string;
  project_name: string | null;
  source_kind: HistorySourceKind;
  conversation_id: string | null;
  swarm_id: string | null;
  turn_id: string | null;
  board_seq: number | null;
  title: string;
  author: string | null;
  snippet: string;
  created_at: string;
  archived: boolean;
}

export interface HistorySearchResult {
  project_id: string | null;
  query: string;
  total_returned: number;
  next_offset: number | null;
  hits: HistorySearchHit[];
}

export interface HistoryDocumentResult {
  doc_id: string;
  project_id: string;
  project_name: string | null;
  source_kind: HistorySourceKind;
  conversation_id: string | null;
  swarm_id: string | null;
  turn_id: string | null;
  board_seq: number | null;
  title: string;
  author: string | null;
  created_at: string;
  archived: boolean;
  text: string;
  offset: number;
  next_offset: number | null;
  total_chars: number;
  truncated: boolean;
  notice: 'historical_record_verify_against_current_code';
}

export interface HistorySearchOptions {
  indexPath: string;
  debounceMs?: number;
  batchSize?: number;
}

export interface HistorySearchQueryInput {
  project_id?: string | undefined;
  query?: string;
  conversation_id?: string;
  kinds?: HistorySourceKind[];
  include_archived?: boolean;
  limit?: number;
  offset?: number;
  exclude_conversation_id?: string;
  exclude_swarm_id?: string;
}

export interface HistoryReadDocumentInput {
  project_id?: string | undefined;
  doc_id?: string;
  conversation_id?: string;
  offset?: number;
  limit?: number;
}

export interface HistoryBackfillCounts {
  turns: number;
  swarm_posts: number;
  swarm_decisions: number;
}

const DEFAULT_MAX_BODY_CHARS = 12_000;
const DEFAULT_DEBOUNCE_MS = 150;
const DEFAULT_BATCH_SIZE = 200;
const BACKFILL_TICK_MS = 40;
const BACKFILL_IN_MEMORY_TICK_MS = 10;
const DEFAULT_PERSISTENT_BACKFILL_DELAY_MS = 2000;
const SKIPPED_SWARM_BOARD_KINDS = new Set(['ack', 'status_update']);
const DATA_URI_BASE64_PATTERN = /data:[^;\s]+;base64,[A-Za-z0-9+/=]{64,}/gi;

const CURSOR_CONVERSATION_TURNS = 'conversation_turns';
const CURSOR_CONVERSATIONS_META = 'conversations_meta';
const CURSOR_SWARM_BOARD_MESSAGES = 'swarm_board_messages';
const CURSOR_SWARMS_OVERVIEW = 'swarms_overview';

interface CompositeCursor {
  updated_at: string;
  id: string;
}

function asString(value: SQLOutputValue | undefined): string {
  return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
}

function asOptionalString(value: SQLOutputValue | undefined): string | null {
  if (value === null || value === undefined) return null;
  const str = String(value);
  return str.length > 0 ? str : null;
}

function asOptionalNumber(value: SQLOutputValue | undefined): number | null {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function truncateCleanly(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  let end = maxChars;
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

export function sanitizeHistoryBody(raw: string, maxChars = DEFAULT_MAX_BODY_CHARS): string {
  if (!raw || maxChars <= 0) return '';
  let text = stripCrossnodePromptContext(raw);
  text = text.replace(/\r\n?/g, '\n');
  text = text.replace(DATA_URI_BASE64_PATTERN, '[embedded-media]');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  return truncateCleanly(text, maxChars);
}

function composeTurnBody(
  userText: string,
  assistantText: string,
  maxChars = DEFAULT_MAX_BODY_CHARS,
): string {
  const cleanUser = sanitizeHistoryBody(userText, maxChars);
  const cleanAssistant = sanitizeHistoryBody(assistantText, maxChars);
  if (!cleanUser && !cleanAssistant) return '';
  if (!cleanAssistant) return cleanUser;
  if (!cleanUser) return cleanAssistant;
  const separator = '\n\n';
  if (cleanUser.length + separator.length + cleanAssistant.length <= maxChars) {
    return `${cleanUser}${separator}${cleanAssistant}`;
  }
  const halfBudget = Math.max(0, Math.floor((maxChars - separator.length) / 2));
  let userPart = cleanUser;
  let assistantPart = cleanAssistant;
  if (userPart.length > halfBudget && assistantPart.length > halfBudget) {
    userPart = truncateCleanly(userPart, halfBudget);
    assistantPart = truncateCleanly(assistantPart, maxChars - separator.length - userPart.length);
  } else if (userPart.length > halfBudget) {
    userPart = truncateCleanly(userPart, maxChars - separator.length - assistantPart.length);
  } else {
    assistantPart = truncateCleanly(assistantPart, maxChars - separator.length - userPart.length);
  }
  return `${userPart}${separator}${assistantPart}`;
}

function sanitizeTitle(raw: string, fallback = ''): string {
  const cleaned = stripCrossnodePromptContext(raw).replace(/\s+/g, ' ').trim();
  return cleaned || raw.replace(/\s+/g, ' ').trim() || fallback;
}

function hasTable(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return row !== undefined;
}

function getTableColumns(db: DatabaseSync, table: string): Set<string> {
  if (!hasTable(db, table)) return new Set();
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
  return new Set(rows.map((row) => asString(row.name)));
}

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function codePointLength(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .split(/\s+/u)
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
}

function buildHighlightedSnippet(title: string, bodyText: string, terms: readonly string[]): string {
  const normalizedBody = bodyText.replace(/\s+/gu, ' ').trim();
  const normalizedTitle = title.replace(/\s+/gu, ' ').trim();
  const uniqueTerms = [...new Set(terms.filter((t) => t.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  if (uniqueTerms.length === 0) {
    return truncateCleanly(normalizedBody || normalizedTitle, 200);
  }

  const lowerTerms = uniqueTerms.map((t) => t.toLowerCase());
  const findFirstMatch = (source: string): number => {
    const lower = source.toLowerCase();
    let earliest = -1;
    for (const term of lowerTerms) {
      const idx = lower.indexOf(term);
      if (idx >= 0 && (earliest < 0 || idx < earliest)) {
        earliest = idx;
      }
    }
    return earliest;
  };

  let source = normalizedBody;
  let firstIdx = findFirstMatch(source);
  if (firstIdx < 0 && normalizedTitle.length > 0) {
    const titleIdx = findFirstMatch(normalizedTitle);
    if (titleIdx >= 0) {
      source = normalizedTitle;
      firstIdx = titleIdx;
    }
  }
  if (!source) {
    source = normalizedTitle;
  }
  if (!source) return '';

  const maxWindow = 200;
  let start = firstIdx >= 0 ? Math.max(0, firstIdx - 60) : 0;
  let end = Math.min(source.length, start + maxWindow);
  if (start > 0 && end - start < maxWindow) {
    start = Math.max(0, end - maxWindow);
  }
  if (start > 0 && isLowSurrogate(source.charCodeAt(start))) {
    start += 1;
  }
  if (end < source.length && end > start && isHighSurrogate(source.charCodeAt(end - 1))) {
    end -= 1;
  }

  const windowText = source.slice(start, end);
  const pattern = new RegExp(uniqueTerms.map(escapeRegExp).join('|'), 'giu');
  const highlighted = windowText.replace(pattern, (match) => `[[${match}]]`);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < source.length ? '…' : '';
  return `${prefix}${highlighted}${suffix}`;
}

function parseDecisionsFromOverview(overviewJson: string): Array<{ index: number; text: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(overviewJson);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const decisions = (parsed as { decisions?: unknown }).decisions;
  if (!Array.isArray(decisions)) return [];
  const results: Array<{ index: number; text: string }> = [];
  for (let i = 0; i < decisions.length; i += 1) {
    const entry = decisions[i];
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    results.push({ index: i, text: trimmed });
  }
  return results;
}

function parseCompositeCursor(raw: string | null): CompositeCursor {
  if (!raw) return { updated_at: '', id: '' };
  try {
    const parsed = JSON.parse(raw) as Partial<CompositeCursor>;
    return {
      updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : '',
      id: typeof parsed.id === 'string' ? parsed.id : '',
    };
  } catch {
    return { updated_at: '', id: '' };
  }
}

export class HistorySearch {
  private readonly mainDb: DatabaseSync;
  private readonly indexDb: DatabaseSync;
  private readonly debounceMs: number;
  private readonly batchSize: number;
  private readonly persistentIndex: boolean;

  private readonly pendingTurns = new Set<string>();
  private readonly pendingConversations = new Set<string>();
  private readonly pendingPurges = new Set<string>();
  private readonly pendingSwarmPosts = new Map<string, { swarmId: string; seq: number }>();
  private readonly pendingSwarmOverviews = new Set<string>();

  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private backfillTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private txDepth = 0;
  private savepointSeq = 0;

  constructor(mainDb: DatabaseSync, options: HistorySearchOptions) {
    this.mainDb = mainDb;
    this.debounceMs = Math.max(0, Math.trunc(options.debounceMs ?? DEFAULT_DEBOUNCE_MS));
    this.batchSize = Math.max(1, Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE));
    this.persistentIndex = options.indexPath !== ':memory:' && options.indexPath !== '';

    if (this.persistentIndex) {
      fs.mkdirSync(path.dirname(options.indexPath), { recursive: true });
    }
    this.indexDb = openSqliteDatabase(options.indexPath, { profile: 'cache' });
    this.initSchema();
  }

  private initSchema(): void {
    this.indexDb.exec(`
      CREATE TABLE IF NOT EXISTS history_docs (
        rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        conversation_id TEXT,
        swarm_id TEXT,
        turn_id TEXT,
        board_seq INTEGER,
        title TEXT NOT NULL,
        author TEXT,
        body_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS history_docs_scope_idx
        ON history_docs(project_id, deleted, archived, source_kind, created_at DESC);
      CREATE INDEX IF NOT EXISTS history_docs_global_idx
        ON history_docs(deleted, archived, source_kind, created_at DESC);
      CREATE INDEX IF NOT EXISTS history_docs_conversation_idx
        ON history_docs(conversation_id);
      CREATE INDEX IF NOT EXISTS history_docs_swarm_idx
        ON history_docs(swarm_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS history_docs_fts USING fts5(
        title,
        body_text,
        content='history_docs',
        content_rowid='rowid',
        tokenize='trigram'
      );

      CREATE TRIGGER IF NOT EXISTS history_docs_ai AFTER INSERT ON history_docs BEGIN
        INSERT INTO history_docs_fts(rowid, title, body_text)
        VALUES (new.rowid, new.title, new.body_text);
      END;

      CREATE TRIGGER IF NOT EXISTS history_docs_ad AFTER DELETE ON history_docs BEGIN
        INSERT INTO history_docs_fts(history_docs_fts, rowid, title, body_text)
        VALUES ('delete', old.rowid, old.title, old.body_text);
      END;

      CREATE TRIGGER IF NOT EXISTS history_docs_au AFTER UPDATE ON history_docs BEGIN
        INSERT INTO history_docs_fts(history_docs_fts, rowid, title, body_text)
        VALUES ('delete', old.rowid, old.title, old.body_text);
        INSERT INTO history_docs_fts(rowid, title, body_text)
        VALUES (new.rowid, new.title, new.body_text);
      END;

      CREATE TABLE IF NOT EXISTS sync_cursors (
        source TEXT PRIMARY KEY,
        cursor_value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  private withIndexTransaction<T>(fn: () => T): T {
    if (this.txDepth === 0) {
      this.txDepth = 1;
      this.indexDb.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        this.indexDb.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this.indexDb.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw error;
      } finally {
        this.txDepth = 0;
      }
    }
    const sp = `hs_sp_${++this.savepointSeq}`;
    this.txDepth += 1;
    this.indexDb.exec(`SAVEPOINT ${sp}`);
    try {
      const result = fn();
      this.indexDb.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (error) {
      try {
        this.indexDb.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        this.indexDb.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        // ignore rollback error
      }
      throw error;
    } finally {
      this.txDepth -= 1;
    }
  }

  private upsertDoc(doc: {
    doc_id: string;
    project_id: string;
    source_kind: HistorySourceKind;
    conversation_id: string | null;
    swarm_id: string | null;
    turn_id: string | null;
    board_seq: number | null;
    title: string;
    author: string | null;
    body_text: string;
    created_at: string;
    updated_at: string;
    archived: number;
    deleted: number;
  }): void {
    this.indexDb
      .prepare(
        `INSERT INTO history_docs (
          doc_id, project_id, source_kind, conversation_id, swarm_id, turn_id, board_seq,
          title, author, body_text, created_at, updated_at, archived, deleted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(doc_id) DO UPDATE SET
          project_id = excluded.project_id,
          source_kind = excluded.source_kind,
          conversation_id = excluded.conversation_id,
          swarm_id = excluded.swarm_id,
          turn_id = excluded.turn_id,
          board_seq = excluded.board_seq,
          title = excluded.title,
          author = excluded.author,
          body_text = excluded.body_text,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          archived = excluded.archived,
          deleted = excluded.deleted`,
      )
      .run(
        doc.doc_id,
        doc.project_id,
        doc.source_kind,
        doc.conversation_id,
        doc.swarm_id,
        doc.turn_id,
        doc.board_seq,
        doc.title,
        doc.author,
        doc.body_text,
        doc.created_at,
        doc.updated_at,
        doc.archived,
        doc.deleted,
      );
  }

  private deleteDoc(docId: string): void {
    this.indexDb.prepare('DELETE FROM history_docs WHERE doc_id = ?').run(docId);
  }

  private getCursor(source: string): string | null {
    const row = this.indexDb
      .prepare('SELECT cursor_value FROM sync_cursors WHERE source = ?')
      .get(source) as Row | undefined;
    return row ? asString(row.cursor_value) : null;
  }

  private setCursor(source: string, cursorValue: string): void {
    this.indexDb
      .prepare(
        `INSERT INTO sync_cursors (source, cursor_value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(source) DO UPDATE SET
           cursor_value = excluded.cursor_value,
           updated_at = excluded.updated_at`,
      )
      .run(source, cursorValue, new Date().toISOString());
  }

  private indexConversationTurnInternal(turnId: string): boolean {
    if (!hasTable(this.mainDb, 'conversation_turns') || !hasTable(this.mainDb, 'conversations')) {
      return false;
    }
    const convCols = getTableColumns(this.mainDb, 'conversations');
    const archivedExpr = convCols.has('archived_at') ? 'c.archived_at' : 'NULL AS archived_at';
    const deletedExpr = convCols.has('deleted_at') ? 'c.deleted_at' : 'NULL AS deleted_at';
    const sidecarExpr = convCols.has('sidecar_of') ? 'c.sidecar_of' : 'NULL AS sidecar_of';

    const row = this.mainDb
      .prepare(
        `SELECT
           t.id AS turn_id,
           t.conversation_id,
           t.text,
           t.assistant_text,
           t.created_at,
           t.updated_at,
           c.project_id,
           c.title,
           ${archivedExpr},
           ${deletedExpr},
           ${sidecarExpr}
         FROM conversation_turns t
         JOIN conversations c ON c.id = t.conversation_id
         WHERE t.id = ?`,
      )
      .get(turnId) as Row | undefined;

    const docId = `turn:${turnId}`;
    if (!row || asOptionalString(row.sidecar_of) !== null) {
      this.deleteDoc(docId);
      return false;
    }

    const bodyText = composeTurnBody(asString(row.text), asString(row.assistant_text));
    const title = sanitizeTitle(asString(row.title), asString(row.conversation_id));
    this.upsertDoc({
      doc_id: docId,
      project_id: asString(row.project_id),
      source_kind: 'conversation_turn',
      conversation_id: asString(row.conversation_id),
      swarm_id: null,
      turn_id: asString(row.turn_id),
      board_seq: null,
      title,
      author: null,
      body_text: bodyText,
      created_at: asString(row.created_at),
      updated_at: asString(row.updated_at) || asString(row.created_at),
      archived: asOptionalString(row.archived_at) !== null ? 1 : 0,
      deleted: asOptionalString(row.deleted_at) !== null ? 1 : 0,
    });
    return true;
  }

  indexConversationTurn(turnId: string): void {
    if (this.closed) return;
    this.indexConversationTurnInternal(turnId);
  }

  syncConversationMetadata(conversationId: string): void {
    if (this.closed) return;
    this.syncConversationMetadataInternal(conversationId);
  }

  purgeConversation(conversationId: string): void {
    if (this.closed) return;
    this.indexDb
      .prepare(
        "DELETE FROM history_docs WHERE conversation_id = ? AND source_kind = 'conversation_turn'",
      )
      .run(conversationId);
  }

  private indexSwarmPostInternal(swarmId: string, seq: number): boolean {
    if (!hasTable(this.mainDb, 'swarm_board_messages') || !hasTable(this.mainDb, 'swarms')) {
      return false;
    }
    const row = this.mainDb
      .prepare(
        `SELECT
           m.swarm_id,
           m.seq,
           m.sender_name,
           m.kind,
           m.body,
           m.created_at,
           s.project_id,
           s.host_conversation_id,
           s.title AS swarm_title,
           s.goal AS swarm_goal
         FROM swarm_board_messages m
         JOIN swarms s ON s.id = m.swarm_id
         WHERE m.swarm_id = ? AND m.seq = ?`,
      )
      .get(swarmId, seq) as Row | undefined;

    const docId = `swarm_post:${swarmId}:${seq}`;
    if (!row || SKIPPED_SWARM_BOARD_KINDS.has(asString(row.kind))) {
      this.deleteDoc(docId);
      return false;
    }

    const rawTitle = asOptionalString(row.swarm_title) ?? asOptionalString(row.swarm_goal) ?? swarmId;
    const title = sanitizeTitle(rawTitle, swarmId);
    const bodyText = sanitizeHistoryBody(asString(row.body));
    const createdAt = asString(row.created_at);

    this.upsertDoc({
      doc_id: docId,
      project_id: asString(row.project_id),
      source_kind: 'swarm_board',
      conversation_id: asOptionalString(row.host_conversation_id),
      swarm_id: swarmId,
      turn_id: null,
      board_seq: Number(row.seq),
      title,
      author: asOptionalString(row.sender_name),
      body_text: bodyText,
      created_at: createdAt,
      updated_at: createdAt,
      archived: 0,
      deleted: 0,
    });
    return true;
  }

  indexSwarmPost(swarmId: string, seq: number): void {
    if (this.closed) return;
    this.indexSwarmPostInternal(swarmId, seq);
  }

  private indexSwarmOverviewInternal(swarmId: string): number {
    if (!hasTable(this.mainDb, 'swarms')) return 0;

    const row = this.mainDb
      .prepare(
        `SELECT id, project_id, host_conversation_id, title, goal, overview_json, created_at, updated_at
         FROM swarms
         WHERE id = ?`,
      )
      .get(swarmId) as Row | undefined;

    return this.withIndexTransaction(() => {
      if (!row) {
        this.indexDb
          .prepare("DELETE FROM history_docs WHERE swarm_id = ? AND source_kind = 'swarm_decision'")
          .run(swarmId);
        return 0;
      }

      const decisions = parseDecisionsFromOverview(asString(row.overview_json));
      const rawTitle = asOptionalString(row.title) ?? asOptionalString(row.goal) ?? swarmId;
      const title = sanitizeTitle(rawTitle, swarmId);
      const projectId = asString(row.project_id);
      const hostConversationId = asOptionalString(row.host_conversation_id);
      const createdAt = asString(row.created_at);
      const updatedAt = asString(row.updated_at) || createdAt;

      const keepDocIds = new Set<string>();
      for (const decision of decisions) {
        const docId = `swarm_decision:${swarmId}:${decision.index}`;
        keepDocIds.add(docId);
        this.upsertDoc({
          doc_id: docId,
          project_id: projectId,
          source_kind: 'swarm_decision',
          conversation_id: hostConversationId,
          swarm_id: swarmId,
          turn_id: null,
          board_seq: null,
          title,
          author: null,
          body_text: sanitizeHistoryBody(decision.text),
          created_at: createdAt,
          updated_at: updatedAt,
          archived: 0,
          deleted: 0,
        });
      }

      const existing = this.indexDb
        .prepare("SELECT doc_id FROM history_docs WHERE swarm_id = ? AND source_kind = 'swarm_decision'")
        .all(swarmId) as Row[];
      for (const item of existing) {
        const docId = asString(item.doc_id);
        if (!keepDocIds.has(docId)) {
          this.deleteDoc(docId);
        }
      }

      return decisions.length;
    });
  }

  indexSwarmOverview(swarmId: string): void {
    if (this.closed) return;
    this.indexSwarmOverviewInternal(swarmId);
  }

  private scheduleFlush(): void {
    if (this.closed || this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (!this.closed) {
        this.flush();
      }
    }, this.debounceMs);
    this.flushTimer.unref?.();
  }

  enqueueTurn(turnId: string): void {
    if (this.closed) return;
    this.pendingTurns.add(turnId);
    this.scheduleFlush();
  }

  enqueueConversation(conversationId: string): void {
    if (this.closed) return;
    this.pendingConversations.add(conversationId);
    this.scheduleFlush();
  }

  enqueuePurgeConversation(conversationId: string): void {
    if (this.closed) return;
    this.pendingPurges.add(conversationId);
    this.scheduleFlush();
  }

  enqueueSwarmPost(swarmId: string, seq: number): void {
    if (this.closed) return;
    this.pendingSwarmPosts.set(`${swarmId}:${seq}`, { swarmId, seq });
    this.scheduleFlush();
  }

  enqueueSwarmOverview(swarmId: string): void {
    if (this.closed) return;
    this.pendingSwarmOverviews.add(swarmId);
    this.scheduleFlush();
  }

  private flushPending(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (
      this.pendingTurns.size === 0 &&
      this.pendingConversations.size === 0 &&
      this.pendingPurges.size === 0 &&
      this.pendingSwarmPosts.size === 0 &&
      this.pendingSwarmOverviews.size === 0
    ) {
      return;
    }

    const turns = [...this.pendingTurns];
    const conversations = [...this.pendingConversations];
    const purges = [...this.pendingPurges];
    const purgeSet = new Set(purges);
    const swarmPosts = [...this.pendingSwarmPosts.values()];
    const swarmOverviews = [...this.pendingSwarmOverviews];

    this.pendingTurns.clear();
    this.pendingConversations.clear();
    this.pendingPurges.clear();
    this.pendingSwarmPosts.clear();
    this.pendingSwarmOverviews.clear();

    this.withIndexTransaction(() => {
      for (const turnId of turns) {
        this.indexConversationTurnInternal(turnId);
      }
      for (const conversationId of conversations) {
        if (!purgeSet.has(conversationId)) {
          this.syncConversationMetadataInternal(conversationId);
        }
      }
      for (const conversationId of purges) {
        this.indexDb
          .prepare(
            "DELETE FROM history_docs WHERE conversation_id = ? AND source_kind = 'conversation_turn'",
          )
          .run(conversationId);
      }
      for (const post of swarmPosts) {
        this.indexSwarmPostInternal(post.swarmId, post.seq);
      }
      for (const swarmId of swarmOverviews) {
        this.indexSwarmOverviewInternal(swarmId);
      }
    });
  }

  private syncConversationMetadataInternal(conversationId: string): void {
    if (!hasTable(this.mainDb, 'conversations')) return;

    const convCols = getTableColumns(this.mainDb, 'conversations');
    const updatedExpr = convCols.has('updated_at') ? 'updated_at' : 'NULL AS updated_at';
    const archivedExpr = convCols.has('archived_at') ? 'archived_at' : 'NULL AS archived_at';
    const deletedExpr = convCols.has('deleted_at') ? 'deleted_at' : 'NULL AS deleted_at';
    const sidecarExpr = convCols.has('sidecar_of') ? 'sidecar_of' : 'NULL AS sidecar_of';

    const row = this.mainDb
      .prepare(
        `SELECT id, title, ${updatedExpr}, ${archivedExpr}, ${deletedExpr}, ${sidecarExpr}
         FROM conversations
         WHERE id = ?`,
      )
      .get(conversationId) as Row | undefined;

    if (!row || asOptionalString(row.sidecar_of) !== null) {
      this.indexDb
        .prepare(
          "DELETE FROM history_docs WHERE conversation_id = ? AND source_kind = 'conversation_turn'",
        )
        .run(conversationId);
      return;
    }

    const title = sanitizeTitle(asString(row.title), conversationId);
    const archived = asOptionalString(row.archived_at) !== null ? 1 : 0;
    const deleted = asOptionalString(row.deleted_at) !== null ? 1 : 0;
    const updatedAt = asString(row.updated_at) || new Date().toISOString();

    this.indexDb
      .prepare(
        `UPDATE history_docs
         SET title = ?, archived = ?, deleted = ?, updated_at = ?
         WHERE conversation_id = ?
           AND source_kind = 'conversation_turn'
           AND (title != ? OR archived != ? OR deleted != ?)`,
      )
      .run(title, archived, deleted, updatedAt, conversationId, title, archived, deleted);
  }

  flush(): void {
    if (this.closed) return;
    this.flushPending();
  }

  private backfillChunk(limit: number): HistoryBackfillCounts & { hasMore: boolean } {
    const counts: HistoryBackfillCounts = {
      turns: 0,
      swarm_posts: 0,
      swarm_decisions: 0,
    };
    let remaining = Math.max(1, limit);

    if (
      remaining > 0 &&
      hasTable(this.mainDb, 'conversation_turns') &&
      hasTable(this.mainDb, 'conversations')
    ) {
      const lastSeq = Number(this.getCursor(CURSOR_CONVERSATION_TURNS) ?? '0') || 0;
      const rows = this.mainDb
        .prepare(
          `SELECT sequence, id
           FROM conversation_turns
           WHERE sequence > ?
           ORDER BY sequence ASC
           LIMIT ?`,
        )
        .all(lastSeq, remaining) as Row[];

      if (rows.length > 0) {
        this.withIndexTransaction(() => {
          let maxSeq = lastSeq;
          for (const row of rows) {
            const seq = Number(row.sequence);
            if (this.indexConversationTurnInternal(asString(row.id))) {
              counts.turns += 1;
            }
            if (seq > maxSeq) maxSeq = seq;
          }
          this.setCursor(CURSOR_CONVERSATION_TURNS, String(maxSeq));
        });
        remaining -= rows.length;
        if (remaining <= 0) {
          return { ...counts, hasMore: true };
        }
      }
    }

    if (remaining > 0 && hasTable(this.mainDb, 'conversations') && getTableColumns(this.mainDb, 'conversations').has('updated_at')) {
      const convCursor = parseCompositeCursor(this.getCursor(CURSOR_CONVERSATIONS_META));
      const rows = this.mainDb
        .prepare(
          `SELECT id, updated_at
           FROM conversations
           WHERE updated_at > ? OR (updated_at = ? AND id > ?)
           ORDER BY updated_at ASC, id ASC
           LIMIT ?`,
        )
        .all(convCursor.updated_at, convCursor.updated_at, convCursor.id, remaining) as Row[];

      if (rows.length > 0) {
        this.withIndexTransaction(() => {
          let lastRow = convCursor;
          for (const row of rows) {
            const convId = asString(row.id);
            this.syncConversationMetadataInternal(convId);
            lastRow = { updated_at: asString(row.updated_at), id: convId };
          }
          this.setCursor(CURSOR_CONVERSATIONS_META, JSON.stringify(lastRow));
        });
        remaining -= rows.length;
        if (remaining <= 0) {
          return { ...counts, hasMore: true };
        }
      }
    }

    if (
      remaining > 0 &&
      hasTable(this.mainDb, 'swarm_board_messages') &&
      hasTable(this.mainDb, 'swarms')
    ) {
      const lastRowId = Number(this.getCursor(CURSOR_SWARM_BOARD_MESSAGES) ?? '0') || 0;
      const rows = this.mainDb
        .prepare(
          `SELECT rowid, swarm_id, seq
           FROM swarm_board_messages
           WHERE rowid > ?
           ORDER BY rowid ASC
           LIMIT ?`,
        )
        .all(lastRowId, remaining) as Row[];

      if (rows.length > 0) {
        this.withIndexTransaction(() => {
          let maxRowId = lastRowId;
          for (const row of rows) {
            const rowId = Number(row.rowid);
            if (this.indexSwarmPostInternal(asString(row.swarm_id), Number(row.seq))) {
              counts.swarm_posts += 1;
            }
            if (rowId > maxRowId) maxRowId = rowId;
          }
          this.setCursor(CURSOR_SWARM_BOARD_MESSAGES, String(maxRowId));
        });
        remaining -= rows.length;
        if (remaining <= 0) {
          return { ...counts, hasMore: true };
        }
      }
    }

    if (remaining > 0 && hasTable(this.mainDb, 'swarms')) {
      const swarmCursor = parseCompositeCursor(this.getCursor(CURSOR_SWARMS_OVERVIEW));
      const rows = this.mainDb
        .prepare(
          `SELECT id, updated_at
           FROM swarms
           WHERE updated_at > ? OR (updated_at = ? AND id > ?)
           ORDER BY updated_at ASC, id ASC
           LIMIT ?`,
        )
        .all(swarmCursor.updated_at, swarmCursor.updated_at, swarmCursor.id, remaining) as Row[];

      if (rows.length > 0) {
        this.withIndexTransaction(() => {
          let lastRow = swarmCursor;
          for (const row of rows) {
            const swarmId = asString(row.id);
            counts.swarm_decisions += this.indexSwarmOverviewInternal(swarmId);
            lastRow = { updated_at: asString(row.updated_at), id: swarmId };
          }
          this.setCursor(CURSOR_SWARMS_OVERVIEW, JSON.stringify(lastRow));
        });
        remaining -= rows.length;
        if (remaining <= 0) {
          return { ...counts, hasMore: true };
        }
      }
    }

    return { ...counts, hasMore: false };
  }

  backfillSync(): HistoryBackfillCounts {
    const totals: HistoryBackfillCounts = {
      turns: 0,
      swarm_posts: 0,
      swarm_decisions: 0,
    };
    if (this.closed) return totals;

    while (!this.closed) {
      const chunk = this.backfillChunk(this.batchSize);
      totals.turns += chunk.turns;
      totals.swarm_posts += chunk.swarm_posts;
      totals.swarm_decisions += chunk.swarm_decisions;
      if (!chunk.hasMore) break;
    }
    return totals;
  }

  startBackgroundBackfill(initialDelayMs?: number): void {
    if (this.closed || this.backfillTimer !== null) return;
    const tickMs = this.persistentIndex ? BACKFILL_TICK_MS : BACKFILL_IN_MEMORY_TICK_MS;
    const firstDelayMs =
      initialDelayMs !== undefined
        ? Math.max(0, Math.trunc(initialDelayMs))
        : this.persistentIndex
          ? DEFAULT_PERSISTENT_BACKFILL_DELAY_MS
          : tickMs;
    const scheduleNext = (delayMs: number): void => {
      if (this.closed) return;
      this.backfillTimer = setTimeout(() => {
        this.backfillTimer = null;
        if (this.closed) return;
        const chunk = this.backfillChunk(this.batchSize);
        if (chunk.hasMore && !this.closed) {
          scheduleNext(tickMs);
        }
      }, delayMs);
      this.backfillTimer.unref?.();
    };
    scheduleNext(firstDelayMs);
  }

  search(input: HistorySearchQueryInput): HistorySearchResult {
    const projectId = input.project_id?.trim() || undefined;
    const query = (input.query ?? '').trim();
    const conversationId = input.conversation_id?.trim() || undefined;
    const includeArchived = input.include_archived ?? true;
    const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? 20)));
    const offset = Math.max(0, Math.min(5000, Math.trunc(input.offset ?? 0)));
    const kinds =
      input.kinds && input.kinds.length > 0 ? [...new Set(input.kinds)] : undefined;

    const terms = tokenizeQuery(query);
    if (terms.length === 0) {
      if (conversationId) {
        return this.listConversationTurns({
          project_id: projectId,
          conversation_id: conversationId,
          includeArchived,
          limit,
          offset,
        });
      }
      return this.listProjectConversations({
        project_id: projectId,
        includeArchived,
        limit,
        offset,
        excludeConversationId: input.exclude_conversation_id,
      });
    }

    const directConversationHit =
      offset === 0 &&
      !conversationId &&
      (!kinds || kinds.includes('conversation_turn'))
        ? this.lookupDirectConversationHit(projectId, query, includeArchived)
        : null;

    const useTrigramFts = terms.every((term) => codePointLength(term) >= 3);
    let result: HistorySearchResult | null = null;
    if (useTrigramFts) {
      try {
        result = this.searchViaFts({
          project_id: projectId,
          query,
          terms,
          conversationId,
          kinds,
          includeArchived,
          limit,
          offset,
          excludeConversationId: input.exclude_conversation_id,
          excludeSwarmId: input.exclude_swarm_id,
        });
      } catch {
        // Fall back safely to LIKE search if FTS5 rejects any unusual query syntax.
      }
    }

    result ??= this.searchViaLike({
      project_id: projectId,
      query,
      terms,
      conversationId,
      kinds,
      includeArchived,
      limit,
      offset,
      excludeConversationId: input.exclude_conversation_id,
      excludeSwarmId: input.exclude_swarm_id,
    });

    if (directConversationHit) {
      const merged = [
        directConversationHit,
        ...result.hits.filter((hit) => hit.doc_id !== directConversationHit.doc_id),
      ].slice(0, limit);
      return {
        ...result,
        total_returned: merged.length,
        hits: merged,
      };
    }

    return result;
  }

  private lookupProjectName(projectId: string): string | null {
    if (!projectId || !hasTable(this.mainDb, 'projects')) return null;
    const row = this.mainDb
      .prepare('SELECT name FROM projects WHERE id = ?')
      .get(projectId) as Row | undefined;
    return asOptionalString(row?.name);
  }

  private lookupProjectNames(projectIds: Iterable<string>): Map<string, string> {
    const map = new Map<string, string>();
    if (!hasTable(this.mainDb, 'projects')) return map;
    const unique = [...new Set([...projectIds].filter(Boolean))];
    if (unique.length === 0) return map;
    const rows = this.mainDb
      .prepare(`SELECT id, name FROM projects WHERE id IN (${unique.map(() => '?').join(', ')})`)
      .all(...unique) as Row[];
    for (const row of rows) {
      const pid = asString(row.id);
      const name = asOptionalString(row.name);
      if (pid && name) map.set(pid, name);
    }
    return map;
  }

  private buildScopeFilters(params: {
    project_id?: string | undefined;
    conversationId?: string | undefined;
    kinds: HistorySourceKind[] | undefined;
    includeArchived: boolean;
    excludeConversationId: string | undefined;
    excludeSwarmId: string | undefined;
  }): { clauses: string[]; values: SQLInputValue[] } {
    const clauses: string[] = ['d.deleted = 0'];
    const values: SQLInputValue[] = [];
    if (params.project_id) {
      clauses.push('d.project_id = ?');
      values.push(params.project_id);
    }

    if (!params.includeArchived) {
      clauses.push('d.archived = 0');
    }
    if (params.conversationId) {
      clauses.push('d.conversation_id = ?');
      values.push(params.conversationId);
    }
    if (params.kinds && params.kinds.length > 0) {
      clauses.push(`d.source_kind IN (${params.kinds.map(() => '?').join(', ')})`);
      values.push(...params.kinds);
    }
    if (params.excludeConversationId) {
      clauses.push('(d.conversation_id IS NULL OR d.conversation_id != ?)');
      values.push(params.excludeConversationId);
    }
    if (params.excludeSwarmId) {
      clauses.push('(d.swarm_id IS NULL OR d.swarm_id != ?)');
      values.push(params.excludeSwarmId);
    }
    return { clauses, values };
  }

  private lookupConversationRow(
    projectId: string | undefined,
    conversationId: string,
    includeArchived: boolean,
  ): Row | null {
    if (!hasTable(this.mainDb, 'conversations')) return null;
    const cols = getTableColumns(this.mainDb, 'conversations');
    const selectCols = [
      'id',
      'project_id',
      'title',
      'created_at',
      'updated_at',
      cols.has('archived_at') ? 'archived_at' : 'NULL AS archived_at',
      cols.has('deleted_at') ? 'deleted_at' : 'NULL AS deleted_at',
      cols.has('sidecar_of') ? 'sidecar_of' : 'NULL AS sidecar_of',
    ];
    const row = projectId
      ? (this.mainDb
          .prepare(`SELECT ${selectCols.join(', ')} FROM conversations WHERE id = ? AND project_id = ?`)
          .get(conversationId, projectId) as Row | undefined)
      : (this.mainDb
          .prepare(`SELECT ${selectCols.join(', ')} FROM conversations WHERE id = ?`)
          .get(conversationId) as Row | undefined);
    if (!row) return null;
    if (asOptionalString(row.deleted_at) !== null) return null;
    if (asOptionalString(row.sidecar_of) !== null) return null;
    if (!includeArchived && asOptionalString(row.archived_at) !== null) return null;
    return row;
  }

  private buildConversationSummaryHit(row: Row, projectNames?: Map<string, string>): HistorySearchHit {
    const convId = asString(row.id);
    const projectId = asString(row.project_id);
    const projectName = projectNames
      ? (projectNames.get(projectId) ?? null)
      : this.lookupProjectName(projectId);
    const title = sanitizeTitle(asString(row.title), convId);
    let turnCount = 0;
    let latestPreview = '';
    if (hasTable(this.mainDb, 'conversation_turns')) {
      const countRow = this.mainDb
        .prepare('SELECT COUNT(*) AS cnt FROM conversation_turns WHERE conversation_id = ?')
        .get(convId) as Row | undefined;
      turnCount = Number(countRow?.cnt ?? 0);
      const latestRow = this.mainDb
        .prepare(
          'SELECT text, assistant_text FROM conversation_turns WHERE conversation_id = ? ORDER BY sequence DESC LIMIT 1',
        )
        .get(convId) as Row | undefined;
      if (latestRow) {
        latestPreview = composeTurnBody(
          asString(latestRow.text),
          asString(latestRow.assistant_text),
          180,
        ).replace(/\s+/g, ' ');
      }
    }
    const snippet = latestPreview
      ? `${turnCount} turn(s) — ${latestPreview}`
      : `${turnCount} turn(s)`;
    return {
      doc_id: `conversation:${convId}`,
      project_id: projectId,
      project_name: projectName,
      source_kind: 'conversation_turn',
      conversation_id: convId,
      swarm_id: null,
      turn_id: null,
      board_seq: null,
      title,
      author: null,
      snippet,
      created_at: asString(row.updated_at || row.created_at),
      archived: asOptionalString(row.archived_at) !== null,
    };
  }

  private lookupDirectConversationHit(
    projectId: string | undefined,
    rawQuery: string,
    includeArchived: boolean,
  ): HistorySearchHit | null {
    const candidate = rawQuery.startsWith('conversation:')
      ? rawQuery.slice('conversation:'.length).trim()
      : rawQuery;
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(candidate)) return null;
    const row = this.lookupConversationRow(projectId, candidate, includeArchived);
    return row ? this.buildConversationSummaryHit(row) : null;
  }

  private listProjectConversations(params: {
    project_id?: string | undefined;
    includeArchived: boolean;
    limit: number;
    offset: number;
    excludeConversationId?: string | undefined;
  }): HistorySearchResult {
    if (!hasTable(this.mainDb, 'conversations')) {
      return {
        project_id: params.project_id ?? null,
        query: '',
        total_returned: 0,
        next_offset: null,
        hits: [],
      };
    }
    const cols = getTableColumns(this.mainDb, 'conversations');
    const selectCols = [
      'id',
      'project_id',
      'title',
      'created_at',
      'updated_at',
      cols.has('archived_at') ? 'archived_at' : 'NULL AS archived_at',
    ];
    const where: string[] = [];
    const values: SQLInputValue[] = [];
    if (params.project_id) {
      where.push('project_id = ?');
      values.push(params.project_id);
    }
    if (cols.has('deleted_at')) where.push('deleted_at IS NULL');
    if (cols.has('sidecar_of')) where.push('sidecar_of IS NULL');
    if (!params.includeArchived && cols.has('archived_at')) where.push('archived_at IS NULL');
    if (params.excludeConversationId) {
      where.push('id != ?');
      values.push(params.excludeConversationId);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.mainDb
      .prepare(
        `SELECT ${selectCols.join(', ')}
         FROM conversations
         ${whereSql}
         ORDER BY updated_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...values, params.limit + 1, params.offset) as Row[];
    const hasMore = rows.length > params.limit;
    const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
    const projectNames = this.lookupProjectNames(pageRows.map((row) => asString(row.project_id)));
    const hits = pageRows.map((row) => this.buildConversationSummaryHit(row, projectNames));
    return {
      project_id: params.project_id ?? null,
      query: '',
      total_returned: hits.length,
      next_offset: hasMore ? params.offset + hits.length : null,
      hits,
    };
  }

  private listConversationTurns(params: {
    project_id?: string | undefined;
    conversation_id: string;
    includeArchived: boolean;
    limit: number;
    offset: number;
  }): HistorySearchResult {
    const convRow = this.lookupConversationRow(
      params.project_id,
      params.conversation_id,
      params.includeArchived,
    );
    if (!convRow || !hasTable(this.mainDb, 'conversation_turns')) {
      return {
        project_id: params.project_id ?? null,
        query: '',
        total_returned: 0,
        next_offset: null,
        hits: [],
      };
    }
    const convProjectId = asString(convRow.project_id);
    const convProjectName = this.lookupProjectName(convProjectId);
    const title = sanitizeTitle(asString(convRow.title), params.conversation_id);
    const archived = asOptionalString(convRow.archived_at) !== null;
    const rows = this.mainDb
      .prepare(
        `SELECT id, text, assistant_text, created_at
         FROM conversation_turns
         WHERE conversation_id = ?
         ORDER BY sequence ASC
         LIMIT ? OFFSET ?`,
      )
      .all(params.conversation_id, params.limit + 1, params.offset) as Row[];
    const hasMore = rows.length > params.limit;
    const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
    const hits: HistorySearchHit[] = pageRows.map((row) => {
      const turnId = asString(row.id);
      const snippet = composeTurnBody(
        asString(row.text),
        asString(row.assistant_text),
        220,
      ).replace(/\s+/g, ' ');
      return {
        doc_id: `turn:${turnId}`,
        project_id: convProjectId,
        project_name: convProjectName,
        source_kind: 'conversation_turn',
        conversation_id: params.conversation_id,
        swarm_id: null,
        turn_id: turnId,
        board_seq: null,
        title,
        author: null,
        snippet,
        created_at: asString(row.created_at),
        archived,
      };
    });
    return {
      project_id: params.project_id ?? convProjectId,
      query: '',
      total_returned: hits.length,
      next_offset: hasMore ? params.offset + hits.length : null,
      hits,
    };
  }

  private searchViaFts(params: {
    project_id?: string | undefined;
    query: string;
    terms: string[];
    conversationId?: string | undefined;
    kinds: HistorySourceKind[] | undefined;
    includeArchived: boolean;
    limit: number;
    offset: number;
    excludeConversationId: string | undefined;
    excludeSwarmId: string | undefined;
  }): HistorySearchResult {
    const ftsQuery = params.terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' ');
    const scope = this.buildScopeFilters(params);
    const sql = `
      SELECT
        d.doc_id,
        d.project_id,
        d.source_kind,
        d.conversation_id,
        d.swarm_id,
        d.turn_id,
        d.board_seq,
        d.title,
        d.author,
        d.body_text,
        d.created_at,
        d.archived,
        snippet(history_docs_fts, 1, '[[', ']]', '…', 24) AS fts_snippet
      FROM history_docs_fts
      JOIN history_docs d ON d.rowid = history_docs_fts.rowid
      WHERE history_docs_fts MATCH ?
        AND ${scope.clauses.join(' AND ')}
      ORDER BY bm25(history_docs_fts, 2.0, 1.0) ASC, d.created_at DESC, d.doc_id DESC
      LIMIT ? OFFSET ?
    `;

    const rows = this.indexDb
      .prepare(sql)
      .all(ftsQuery, ...scope.values, params.limit + 1, params.offset) as Row[];

    const hasMore = rows.length > params.limit;
    const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
    const projectNames = this.lookupProjectNames(pageRows.map((row) => asString(row.project_id)));
    const hits: HistorySearchHit[] = pageRows.map((row) => {
      const title = asString(row.title);
      const bodyText = asString(row.body_text);
      const ftsSnippet = asString(row.fts_snippet);
      const snippet = ftsSnippet.includes('[[')
        ? ftsSnippet
        : buildHighlightedSnippet(title, bodyText, params.terms);
      const hitProjectId = asString(row.project_id);
      return {
        doc_id: asString(row.doc_id),
        project_id: hitProjectId,
        project_name: projectNames.get(hitProjectId) ?? null,
        source_kind: asString(row.source_kind) as HistorySourceKind,
        conversation_id: asOptionalString(row.conversation_id),
        swarm_id: asOptionalString(row.swarm_id),
        turn_id: asOptionalString(row.turn_id),
        board_seq: asOptionalNumber(row.board_seq),
        title,
        author: asOptionalString(row.author),
        snippet,
        created_at: asString(row.created_at),
        archived: Number(row.archived) !== 0,
      };
    });

    return {
      project_id: params.project_id ?? null,
      query: params.query,
      total_returned: hits.length,
      next_offset: hasMore ? params.offset + hits.length : null,
      hits,
    };
  }

  private searchViaLike(params: {
    project_id?: string | undefined;
    query: string;
    terms: string[];
    conversationId?: string | undefined;
    kinds: HistorySourceKind[] | undefined;
    includeArchived: boolean;
    limit: number;
    offset: number;
    excludeConversationId: string | undefined;
    excludeSwarmId: string | undefined;
  }): HistorySearchResult {
    const scope = this.buildScopeFilters(params);
    const termClauses: string[] = [];
    const termValues: SQLInputValue[] = [];
    for (const term of params.terms) {
      const pattern = `%${escapeLike(term)}%`;
      termClauses.push("(d.title LIKE ? ESCAPE '\\' OR d.body_text LIKE ? ESCAPE '\\')");
      termValues.push(pattern, pattern);
    }

    const sql = `
      SELECT
        d.doc_id,
        d.project_id,
        d.source_kind,
        d.conversation_id,
        d.swarm_id,
        d.turn_id,
        d.board_seq,
        d.title,
        d.author,
        d.body_text,
        d.created_at,
        d.archived
      FROM history_docs d
      WHERE ${scope.clauses.join(' AND ')}
        AND ${termClauses.join(' AND ')}
      ORDER BY d.created_at DESC, d.doc_id DESC
      LIMIT ? OFFSET ?
    `;

    const rows = this.indexDb
      .prepare(sql)
      .all(...scope.values, ...termValues, params.limit + 1, params.offset) as Row[];

    const hasMore = rows.length > params.limit;
    const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
    const projectNames = this.lookupProjectNames(pageRows.map((row) => asString(row.project_id)));
    const hits: HistorySearchHit[] = pageRows.map((row) => {
      const title = asString(row.title);
      const bodyText = asString(row.body_text);
      const hitProjectId = asString(row.project_id);
      return {
        doc_id: asString(row.doc_id),
        project_id: hitProjectId,
        project_name: projectNames.get(hitProjectId) ?? null,
        source_kind: asString(row.source_kind) as HistorySourceKind,
        conversation_id: asOptionalString(row.conversation_id),
        swarm_id: asOptionalString(row.swarm_id),
        turn_id: asOptionalString(row.turn_id),
        board_seq: asOptionalNumber(row.board_seq),
        title,
        author: asOptionalString(row.author),
        snippet: buildHighlightedSnippet(title, bodyText, params.terms),
        created_at: asString(row.created_at),
        archived: Number(row.archived) !== 0,
      };
    });

    return {
      project_id: params.project_id ?? null,
      query: params.query,
      total_returned: hits.length,
      next_offset: hasMore ? params.offset + hits.length : null,
      hits,
    };
  }

  private loadAuthoritativeText(row: Row): string {
    const fallback = asString(row.body_text);
    const sourceKind = asString(row.source_kind) as HistorySourceKind;
    const docId = asString(row.doc_id);

    if (sourceKind === 'conversation_turn') {
      const turnId = asOptionalString(row.turn_id) ?? (docId.startsWith('turn:') ? docId.slice(5) : null);
      if (turnId && hasTable(this.mainDb, 'conversation_turns')) {
        const turnRow = this.mainDb
          .prepare('SELECT text, assistant_text FROM conversation_turns WHERE id = ?')
          .get(turnId) as Row | undefined;
        if (turnRow) {
          const cleanedUser = stripCrossnodePromptContext(asString(turnRow.text)).trim();
          const assistantText = asString(turnRow.assistant_text);
          return `User:\n${cleanedUser}\n\nAssistant:\n${assistantText}`;
        }
      }
      return fallback;
    }

    if (sourceKind === 'swarm_board') {
      const swarmId = asOptionalString(row.swarm_id);
      const boardSeq = asOptionalNumber(row.board_seq);
      if (swarmId !== null && boardSeq !== null && hasTable(this.mainDb, 'swarm_board_messages')) {
        const postRow = this.mainDb
          .prepare(
            'SELECT seq, sender_name, kind, body FROM swarm_board_messages WHERE swarm_id = ? AND seq = ?',
          )
          .get(swarmId, boardSeq) as Row | undefined;
        if (postRow) {
          const seq = Number(postRow.seq);
          const sender = asOptionalString(postRow.sender_name) ?? 'system';
          const kind = asString(postRow.kind);
          const body = asString(postRow.body);
          return `[#${seq} @${sender} (${kind})]\n${body}`;
        }
      }
      return fallback;
    }

    if (sourceKind === 'swarm_decision') {
      const swarmId = asOptionalString(row.swarm_id);
      const lastColon = docId.lastIndexOf(':');
      const idx = lastColon >= 0 ? Number(docId.slice(lastColon + 1)) : NaN;
      if (swarmId !== null && Number.isInteger(idx) && idx >= 0 && hasTable(this.mainDb, 'swarms')) {
        const swarmRow = this.mainDb
          .prepare('SELECT overview_json FROM swarms WHERE id = ?')
          .get(swarmId) as Row | undefined;
        if (swarmRow) {
          const decisions = parseDecisionsFromOverview(asString(swarmRow.overview_json));
          const matched = decisions.find((entry) => entry.index === idx);
          if (matched) {
            return matched.text;
          }
        }
      }
      return fallback;
    }

    return fallback;
  }

  private readConversationTranscript(
    projectId: string | undefined,
    conversationId: string,
    offset?: number,
    limit?: number,
  ): HistoryDocumentResult {
    const convRow = this.lookupConversationRow(projectId, conversationId, true);
    if (!convRow) {
      fail(
        'NOT_FOUND',
        projectId
          ? `Conversation not found in this project: ${conversationId}`
          : `Conversation not found: ${conversationId}`,
      );
    }
    const convProjectId = asString(convRow.project_id);
    const title = sanitizeTitle(asString(convRow.title), conversationId);
    const archived = asOptionalString(convRow.archived_at) !== null;
    const createdAt = asString(convRow.updated_at || convRow.created_at);
    const sections: string[] = [`# ${title} (${conversationId})`];
    if (hasTable(this.mainDb, 'conversation_turns')) {
      const turns = this.mainDb
        .prepare(
          `SELECT id, sequence, text, assistant_text, status, created_at
           FROM conversation_turns
           WHERE conversation_id = ?
           ORDER BY sequence ASC`,
        )
        .all(conversationId) as Row[];
      for (let i = 0; i < turns.length; i += 1) {
        const turn = turns[i];
        const cleanUser = stripCrossnodePromptContext(asString(turn.text))
          .replace(/\r\n?/g, '\n')
          .replace(DATA_URI_BASE64_PATTERN, '[embedded-media]')
          .trim();
        const cleanAssistant = asString(turn.assistant_text)
          .replace(/\r\n?/g, '\n')
          .replace(DATA_URI_BASE64_PATTERN, '[embedded-media]')
          .trim();
        const ts = asString(turn.created_at);
        const turnId = asString(turn.id);
        const status = asString(turn.status);
        sections.push(
          `--- Turn ${i + 1} (${turnId}, ${status}, ${ts}) ---\nUser:\n${cleanUser}\n\nAssistant:\n${cleanAssistant}`,
        );
      }
    }
    const fullText = sections.join('\n\n');
    const totalChars = fullText.length;
    const requestedOffset = Math.max(0, Math.trunc(offset ?? 0));
    const boundedLimit = Math.max(1, Math.min(32768, Math.trunc(limit ?? 8192)));
    const clampedOffset = Math.min(requestedOffset, totalChars);
    const end = Math.min(clampedOffset + boundedLimit, totalChars);
    const text = fullText.slice(clampedOffset, end);
    const truncated = end < totalChars;
    return {
      doc_id: `conversation:${conversationId}`,
      project_id: convProjectId,
      project_name: this.lookupProjectName(convProjectId),
      source_kind: 'conversation_turn',
      conversation_id: conversationId,
      swarm_id: null,
      turn_id: null,
      board_seq: null,
      title,
      author: null,
      created_at: createdAt,
      archived,
      text,
      offset: clampedOffset,
      next_offset: truncated ? end : null,
      total_chars: totalChars,
      truncated,
      notice: 'historical_record_verify_against_current_code',
    };
  }

  readDocument(input: HistoryReadDocumentInput): HistoryDocumentResult {
    const projectId = input.project_id?.trim() || undefined;
    const requestedConvId = input.conversation_id?.trim() || null;
    if (requestedConvId) {
      return this.readConversationTranscript(
        projectId,
        requestedConvId,
        input.offset,
        input.limit,
      );
    }

    const docId = input.doc_id?.trim() || '';
    if (!docId) {
      fail('INVALID_REQUEST', 'Provide either doc_id or conversation_id.');
    }
    if (docId.startsWith('conversation:')) {
      const convId = docId.slice('conversation:'.length).trim();
      return this.readConversationTranscript(projectId, convId, input.offset, input.limit);
    }

    const row = this.indexDb
      .prepare(
        `SELECT
           doc_id, project_id, source_kind, conversation_id, swarm_id, turn_id, board_seq,
           title, author, body_text, created_at, archived, deleted
         FROM history_docs
         WHERE doc_id = ?`,
      )
      .get(docId) as Row | undefined;

    if (
      !row ||
      (projectId && asString(row.project_id) !== projectId) ||
      Number(row.deleted) !== 0
    ) {
      if (this.lookupConversationRow(projectId, docId, true)) {
        return this.readConversationTranscript(projectId, docId, input.offset, input.limit);
      }
      fail('NOT_FOUND', `Historical document not found: ${docId}`);
    }

    const fullText = this.loadAuthoritativeText(row);
    const totalChars = fullText.length;
    const requestedOffset = Math.max(0, Math.trunc(input.offset ?? 0));
    const limit = Math.max(1, Math.min(32768, Math.trunc(input.limit ?? 8192)));
    const clampedOffset = Math.min(requestedOffset, totalChars);
    const end = Math.min(clampedOffset + limit, totalChars);
    const text = fullText.slice(clampedOffset, end);
    const truncated = end < totalChars;
    const nextOffset = truncated ? end : null;
    const docProjectId = asString(row.project_id);

    return {
      doc_id: asString(row.doc_id),
      project_id: docProjectId,
      project_name: this.lookupProjectName(docProjectId),
      source_kind: asString(row.source_kind) as HistorySourceKind,
      conversation_id: asOptionalString(row.conversation_id),
      swarm_id: asOptionalString(row.swarm_id),
      turn_id: asOptionalString(row.turn_id),
      board_seq: asOptionalNumber(row.board_seq),
      title: asString(row.title),
      author: asOptionalString(row.author),
      created_at: asString(row.created_at),
      archived: Number(row.archived) !== 0,
      text,
      offset: clampedOffset,
      next_offset: nextOffset,
      total_chars: totalChars,
      truncated,
      notice: 'historical_record_verify_against_current_code',
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.backfillTimer !== null) {
      clearTimeout(this.backfillTimer);
      this.backfillTimer = null;
    }
    try {
      this.flushPending();
    } catch {
      // Best-effort flush on shutdown.
    }
    try {
      this.indexDb.close();
    } catch {
      // Ignore close errors on shutdown.
    }
  }
}
