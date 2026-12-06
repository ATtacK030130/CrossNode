import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import { fail, id } from '../../contracts/src/index.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';

export const MEMORY_MAX_ACTIVE_PER_SCOPE = 64;
export const MEMORY_MAX_TITLE_CHARS = 160;
export const MEMORY_MAX_SUMMARY_CHARS = 300;
export const MEMORY_MAX_CONTENT_CHARS = 16_000;
export const MEMORY_MAX_INDEX_CHARS = 3_200;
export const MEMORY_PROMPT_MAX_CHARS = 2_500;
export const MEMORY_PROMPT_MARKER = '[Crossnode persistent memory]';

export const memoryScopeKindSchema = z.enum(['project', 'profile', 'global']);
export type MemoryScopeKind = z.infer<typeof memoryScopeKindSchema>;

export const memorySlugSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export type MemorySlug = z.infer<typeof memorySlugSchema>;

export const memoryStatusSchema = z.enum(['active', 'archived']);
export type MemoryStatus = z.infer<typeof memoryStatusSchema>;

export const memorySourceKindSchema = z.enum(['manual', 'agent_auto', 'swarm_decision']);
export type MemorySourceKind = z.infer<typeof memorySourceKindSchema>;

export const memoryRevisionActionSchema = z.enum([
  'created',
  'updated',
  'archived',
  'restored',
  'reverted',
  'reverted_create',
]);
export type MemoryRevisionAction = z.infer<typeof memoryRevisionActionSchema>;

export const memoryOwnerProcedures = {
  'memory.list': z
    .object({
      scope_kind: memoryScopeKindSchema.optional(),
      scope_id: id.optional(),
      project_id: id.optional(),
      agent_profile_id: id.optional(),
      include_archived: z.boolean().default(false),
      query: z.string().trim().max(200).optional(),
      limit: z.number().int().min(1).max(200).default(100),
    })
    .strict(),
  'memory.get': z
    .object({
      id: id.optional(),
      scope_kind: memoryScopeKindSchema.optional(),
      scope_id: id.optional(),
      slug: memorySlugSchema.optional(),
    })
    .strict()
    .refine(
      (value) =>
        Boolean(value.id) ||
        Boolean(
          value.scope_kind && value.slug && (value.scope_kind === 'global' || value.scope_id),
        ),
      'Provide either id or (scope_kind, scope_id, slug).',
    ),
  'memory.revisions': z
    .object({
      entry_id: id,
      limit: z.number().int().min(1).max(100).default(30),
    })
    .strict(),
  'memory.upsert': z
    .object({
      scope_kind: memoryScopeKindSchema,
      scope_id: id.optional(),
      slug: memorySlugSchema,
      title: z.string().trim().min(1).max(MEMORY_MAX_TITLE_CHARS),
      summary: z.string().trim().min(1).max(MEMORY_MAX_SUMMARY_CHARS),
      content: z.string().trim().min(1).max(MEMORY_MAX_CONTENT_CHARS),
      tags: z.array(z.string().trim().min(1).max(48)).max(16).default([]),
      reason: z.string().trim().max(400).optional(),
      source_kind: memorySourceKindSchema.optional(),
      source_conversation_id: id.optional(),
      source_swarm_id: id.optional(),
      idempotency_key: id.optional(),
    })
    .strict(),
  'memory.archive': z
    .object({
      entry_id: id,
      reason: z.string().trim().max(400).optional(),
      idempotency_key: id.optional(),
    })
    .strict(),
  'memory.restore': z
    .object({
      entry_id: id,
      reason: z.string().trim().max(400).optional(),
      idempotency_key: id.optional(),
    })
    .strict(),
  'memory.revert': z
    .object({
      entry_id: id.optional(),
      scope_kind: memoryScopeKindSchema.optional(),
      scope_id: id.optional(),
      slug: memorySlugSchema.optional(),
      target_rev: z.number().int().min(1).optional(),
      reason: z.string().trim().max(400).optional(),
      idempotency_key: id.optional(),
    })
    .strict()
    .refine(
      (value) =>
        Boolean(value.entry_id) ||
        Boolean(
          value.scope_kind && value.slug && (value.scope_kind === 'global' || value.scope_id),
        ),
      'Provide either entry_id or (scope_kind, scope_id, slug).',
    ),
  'memory.delete': z
    .object({
      entry_id: id,
      idempotency_key: id.optional(),
    })
    .strict(),
  'memory.promote_swarm_decisions': z
    .object({
      project_id: id,
      swarm_id: id,
      swarm_title: z.string().trim().max(200).optional(),
      decisions: z.array(z.string().trim().min(1).max(2000)).min(1).max(64),
      slug: memorySlugSchema.optional(),
      title: z.string().trim().min(1).max(MEMORY_MAX_TITLE_CHARS).optional(),
      idempotency_key: id.optional(),
    })
    .strict(),
} as const;

export type MemoryOwnerProcedureName = keyof typeof memoryOwnerProcedures;

export type MemoryListInput = z.input<(typeof memoryOwnerProcedures)['memory.list']>;
export type MemoryGetInput = z.input<(typeof memoryOwnerProcedures)['memory.get']>;
export type MemoryUpsertInput = z.input<(typeof memoryOwnerProcedures)['memory.upsert']>;
export type MemoryArchiveInput = z.input<(typeof memoryOwnerProcedures)['memory.archive']>;
export type MemoryRestoreInput = z.input<(typeof memoryOwnerProcedures)['memory.restore']>;
export type MemoryRevertInput = z.input<(typeof memoryOwnerProcedures)['memory.revert']>;
export type MemoryDeleteInput = z.input<(typeof memoryOwnerProcedures)['memory.delete']>;
export type MemoryPromoteSwarmDecisionsInput = z.input<
  (typeof memoryOwnerProcedures)['memory.promote_swarm_decisions']
>;

export interface MemoryEntryRecord {
  id: string;
  scope_kind: MemoryScopeKind;
  scope_id: string;
  slug: string;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  status: MemoryStatus;
  current_rev: number;
  source_kind: MemorySourceKind;
  source_conversation_id: string | null;
  source_swarm_id: string | null;
  source_session_id: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface MemoryRevisionRecord {
  entry_id: string;
  rev: number;
  action: MemoryRevisionAction;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  status: MemoryStatus;
  actor: string | null;
  reason: string | null;
  source_conversation_id: string | null;
  source_swarm_id: string | null;
  source_session_id: string | null;
  created_at: string;
}

export interface MemoryMutationMeta {
  actor?: string | null;
  caller_key?: string | null;
  source_kind?: MemorySourceKind;
  source_conversation_id?: string | null;
  source_swarm_id?: string | null;
  source_session_id?: string | null;
  reason?: string | null;
}

export interface MemoryStoreOptions {
  stateDir?: string | null;
  onChange?: (entry: MemoryEntryRecord) => void;
  now?: () => string;
}

export interface MemoryUpsertResult {
  entry: MemoryEntryRecord;
  created: boolean;
  replayed: boolean;
}

export interface MemoryStatusChangeResult {
  entry: MemoryEntryRecord;
  changed: boolean;
  replayed: boolean;
}

export interface MemoryRevertResult {
  entry: MemoryEntryRecord;
  reverted_from_rev: number;
  reverted_to_rev: number;
  archived_by_undo: boolean;
  replayed: boolean;
}

export interface MemoryDeleteResult {
  entry: MemoryEntryRecord;
  deleted: boolean;
  replayed: boolean;
}

export interface MemoryPromoteSwarmDecisionsResult {
  entry: MemoryEntryRecord;
  created: boolean;
  decision_count: number;
  replayed: boolean;
}

export interface MemoryPromptContextInput {
  project_id: string;
  agent_profile_id?: string | null;
  read_only?: boolean;
  swarm_role?: 'none' | 'coordinator' | 'worker';
  max_chars?: number;
}

type SqlRow = Record<string, SQLOutputValue>;

const GLOBAL_SCOPE_ID = 'owner';
const SCOPE_DIR_MAP: Readonly<Record<MemoryScopeKind, string>> = Object.freeze({
  project: 'projects',
  profile: 'profiles',
  global: 'global',
});

const READ_ONLY_PROMPT_GUIDANCE =
  'Use memory_read(scope_kind, slug) to inspect full details when relevant. Memory is read-only in this turn; report durable lessons to @coordinator.';
const WRITABLE_PROMPT_GUIDANCE =
  'Use memory_read(scope_kind, slug) to inspect full topic details on demand. Durable project conventions, architectural decisions, or profile preferences can be saved automatically via memory_upsert (revisioned and undoable via memory_revert).';

function asString(value: SQLOutputValue | undefined): string {
  return String(value ?? '');
}

function asNullableString(value: SQLOutputValue | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

function asNumber(value: SQLOutputValue | undefined): number {
  return Number(value ?? 0);
}

function parseTagsJson(raw: SQLOutputValue | undefined): string[] {
  if (raw === null || raw === undefined) return [];
  try {
    const parsed = JSON.parse(String(raw)) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeSingleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 3).trimEnd()}...`;
}

function stableRequestHash(payload: unknown): string {
  const normalized = JSON.parse(JSON.stringify(payload)) as unknown;
  return hash(canonical(normalized));
}

function parseWithInvalidRequest<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const message = issue
      ? `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`
      : 'Request does not match the memory schema.';
    fail('INVALID_REQUEST', message);
  }
  return parsed.data;
}

function assertSafeScopeId(scopeId: string): string {
  if (
    scopeId.length === 0 ||
    scopeId.includes('..') ||
    scopeId.includes('/') ||
    scopeId.includes('\\') ||
    scopeId.includes('\0') ||
    !id.safeParse(scopeId).success
  ) {
    fail('INVALID_REQUEST', 'Invalid scope_id for memory scope.');
  }
  return scopeId;
}

function normalizeScope(
  scopeKind: MemoryScopeKind,
  scopeId?: string | null,
): { scope_kind: MemoryScopeKind; scope_id: string } {
  const parsedKind = parseWithInvalidRequest(memoryScopeKindSchema, scopeKind);
  if (parsedKind === 'global') {
    return { scope_kind: 'global', scope_id: GLOBAL_SCOPE_ID };
  }
  const trimmed = (scopeId ?? '').trim();
  if (trimmed.length === 0) {
    fail('INVALID_REQUEST', `scope_id is required for ${parsedKind} memory scope.`);
  }
  return { scope_kind: parsedKind, scope_id: assertSafeScopeId(trimmed) };
}

function resolveCallerKey(meta: MemoryMutationMeta): string {
  return (
    normalizeOptionalText(meta.caller_key) ??
    normalizeOptionalText(meta.actor) ??
    normalizeOptionalText(meta.source_session_id) ??
    'owner'
  );
}

function renderScopeIndexMarkdown(
  scopeKind: MemoryScopeKind,
  scopeId: string,
  activeEntries: ReadonlyArray<Pick<MemoryEntryRecord, 'slug' | 'title' | 'summary'>>,
): string {
  const header = `# Crossnode Memory (${scopeKind}: ${scopeId})\n`;
  if (activeEntries.length === 0) {
    return `${header}\n(No active memory entries.)\n`;
  }
  const lines = activeEntries.map(
    (entry) =>
      `- [${entry.slug}] **${normalizeSingleLine(entry.title)}**: ${normalizeSingleLine(entry.summary)}`,
  );
  return `${header}\n${lines.join('\n')}\n`;
}

function renderTopicMarkdown(entry: MemoryEntryRecord): string {
  const metadataLines = [
    '---',
    `id: ${entry.id}`,
    `scope_kind: ${entry.scope_kind}`,
    `scope_id: ${entry.scope_id}`,
    `slug: ${entry.slug}`,
    `title: ${JSON.stringify(normalizeSingleLine(entry.title))}`,
    `summary: ${JSON.stringify(normalizeSingleLine(entry.summary))}`,
    `status: ${entry.status}`,
    `current_rev: ${entry.current_rev}`,
    `source_kind: ${entry.source_kind}`,
    `tags: ${JSON.stringify(entry.tags)}`,
  ];
  if (entry.source_conversation_id) {
    metadataLines.push(`source_conversation_id: ${entry.source_conversation_id}`);
  }
  if (entry.source_swarm_id) {
    metadataLines.push(`source_swarm_id: ${entry.source_swarm_id}`);
  }
  if (entry.source_session_id) {
    metadataLines.push(`source_session_id: ${entry.source_session_id}`);
  }
  if (entry.updated_by) {
    metadataLines.push(`updated_by: ${JSON.stringify(entry.updated_by)}`);
  }
  metadataLines.push(`created_at: ${entry.created_at}`);
  metadataLines.push(`updated_at: ${entry.updated_at}`);
  metadataLines.push('---');
  return `${metadataLines.join('\n')}\n\n${entry.content}\n`;
}

function writeFileAtomicSync(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.writeFileSync(tempPath, content, 'utf8');
    try {
      fs.renameSync(tempPath, filePath);
    } catch {
      try {
        fs.rmSync(filePath, { force: true });
        fs.renameSync(tempPath, filePath);
      } catch {
        fs.writeFileSync(filePath, content, 'utf8');
        try {
          fs.rmSync(tempPath, { force: true });
        } catch {
          // Best-effort cleanup of temp file after fallback direct write.
        }
      }
    }
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup error while propagating original write error.
    }
    throw error;
  }
}

function formatPromptEntryLine(
  entry: Pick<MemoryEntryRecord, 'scope_kind' | 'slug' | 'title' | 'summary'>,
): string {
  return JSON.stringify({
    scope: entry.scope_kind,
    slug: entry.slug,
    title: normalizeSingleLine(entry.title),
    summary: normalizeSingleLine(entry.summary),
  });
}

function formatPromptOmissionLine(remainingCount: number): string {
  return `... (${remainingCount} more ${remainingCount === 1 ? 'entry' : 'entries'}; use memory_list to browse)`;
}

export class MemoryStore {
  readonly db: DatabaseSync;
  private readonly stateDir: string | null;
  private readonly onChange?: (entry: MemoryEntryRecord) => void;
  private readonly now: () => string;
  private savepoint = 0;

  constructor(db: DatabaseSync, options: MemoryStoreOptions = {}) {
    this.db = db;
    this.stateDir = options.stateDir ? path.resolve(options.stateDir) : null;
    this.onChange = options.onChange;
    this.now = options.now ?? (() => new Date().toISOString());

    db.exec(`PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS memory_entries (
        id TEXT PRIMARY KEY,
        scope_kind TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        current_rev INTEGER NOT NULL DEFAULT 1,
        source_kind TEXT NOT NULL DEFAULT 'manual',
        source_conversation_id TEXT,
        source_swarm_id TEXT,
        source_session_id TEXT,
        updated_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(scope_kind, scope_id, slug)
      );
      CREATE INDEX IF NOT EXISTS memory_entries_scope_idx
        ON memory_entries(scope_kind, scope_id, status, updated_at DESC);

      CREATE TABLE IF NOT EXISTS memory_revisions (
        entry_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
        rev INTEGER NOT NULL,
        action TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        actor TEXT,
        reason TEXT,
        source_conversation_id TEXT,
        source_swarm_id TEXT,
        source_session_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY(entry_id, rev)
      );

      CREATE TABLE IF NOT EXISTS memory_intents (
        caller_key TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        operation TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(caller_key, idempotency_key)
      );`);
  }

  resolveScopeDir(scopeKind: MemoryScopeKind, scopeId?: string | null): string | null {
    const normalized = normalizeScope(scopeKind, scopeId);
    if (!this.stateDir) return null;
    const scopeDir = SCOPE_DIR_MAP[normalized.scope_kind];
    const baseDir = path.resolve(this.stateDir, 'memory', scopeDir);
    const resolved = path.resolve(baseDir, normalized.scope_id);
    const relative = path.relative(baseDir, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      fail('INVALID_REQUEST', 'Resolved memory scope directory escapes the state directory.');
    }
    return resolved;
  }

  list(input: MemoryListInput = {}): MemoryEntryRecord[] {
    const parsed = parseWithInvalidRequest(memoryOwnerProcedures['memory.list'], input);
    const whereClauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (!parsed.include_archived) {
      whereClauses.push(`status = 'active'`);
    }

    if (parsed.scope_kind) {
      if (parsed.scope_kind === 'global') {
        whereClauses.push(`(scope_kind = 'global' AND scope_id = ?)`);
        params.push(GLOBAL_SCOPE_ID);
      } else {
        const effectiveScopeId =
          parsed.scope_id ??
          (parsed.scope_kind === 'project' ? parsed.project_id : parsed.agent_profile_id);
        if (effectiveScopeId) {
          const normalized = normalizeScope(parsed.scope_kind, effectiveScopeId);
          whereClauses.push(`(scope_kind = ? AND scope_id = ?)`);
          params.push(normalized.scope_kind, normalized.scope_id);
        } else {
          whereClauses.push(`scope_kind = ?`);
          params.push(parsed.scope_kind);
        }
      }
    } else if (parsed.project_id || parsed.agent_profile_id) {
      const scopeClauses: string[] = [];
      if (parsed.project_id) {
        const normalizedProject = normalizeScope('project', parsed.project_id);
        scopeClauses.push(`(scope_kind = 'project' AND scope_id = ?)`);
        params.push(normalizedProject.scope_id);
      }
      if (parsed.agent_profile_id) {
        const normalizedProfile = normalizeScope('profile', parsed.agent_profile_id);
        scopeClauses.push(`(scope_kind = 'profile' AND scope_id = ?)`);
        params.push(normalizedProfile.scope_id);
      }
      scopeClauses.push(`(scope_kind = 'global' AND scope_id = ?)`);
      params.push(GLOBAL_SCOPE_ID);
      whereClauses.push(`(${scopeClauses.join(' OR ')})`);
    } else if (parsed.scope_id) {
      whereClauses.push(`scope_id = ?`);
      params.push(assertSafeScopeId(parsed.scope_id));
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const queryLower = parsed.query ? parsed.query.toLowerCase() : '';

    if (queryLower.length === 0) {
      const rows = this.db
        .prepare(
          `SELECT * FROM memory_entries ${whereSql} ORDER BY updated_at DESC, slug ASC LIMIT ?`,
        )
        .all(...params, parsed.limit) as SqlRow[];
      return rows.map((row) => this.mapEntryRow(row));
    }

    const rows = this.db
      .prepare(`SELECT * FROM memory_entries ${whereSql} ORDER BY updated_at DESC, slug ASC`)
      .all(...params) as SqlRow[];
    const matches: MemoryEntryRecord[] = [];
    for (const row of rows) {
      const entry = this.mapEntryRow(row);
      const haystackMatches =
        entry.slug.toLowerCase().includes(queryLower) ||
        entry.title.toLowerCase().includes(queryLower) ||
        entry.summary.toLowerCase().includes(queryLower) ||
        entry.content.toLowerCase().includes(queryLower) ||
        entry.tags.some((tag) => tag.toLowerCase().includes(queryLower));
      if (haystackMatches) {
        matches.push(entry);
        if (matches.length >= parsed.limit) break;
      }
    }
    return matches;
  }

  get(input: MemoryGetInput): MemoryEntryRecord | null {
    const parsed = parseWithInvalidRequest(memoryOwnerProcedures['memory.get'], input);
    if (parsed.id) {
      const entry = this.findEntryByIdInTx(parsed.id);
      if (!entry) return null;
      if (parsed.scope_kind) {
        const normalized = normalizeScope(parsed.scope_kind, parsed.scope_id);
        if (entry.scope_kind !== normalized.scope_kind || entry.scope_id !== normalized.scope_id) {
          return null;
        }
      }
      if (parsed.slug && entry.slug !== parsed.slug) {
        return null;
      }
      return entry;
    }
    if (!parsed.scope_kind || !parsed.slug) {
      fail('INVALID_REQUEST', 'Provide either id or (scope_kind, scope_id, slug).');
    }
    const normalized = normalizeScope(parsed.scope_kind, parsed.scope_id);
    return this.findEntryByScopeSlugInTx(normalized.scope_kind, normalized.scope_id, parsed.slug);
  }

  revisions(entryId: string, limit = 30): MemoryRevisionRecord[] {
    const parsed = parseWithInvalidRequest(memoryOwnerProcedures['memory.revisions'], {
      entry_id: entryId,
      limit,
    });
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_revisions
         WHERE entry_id = ?
         ORDER BY rev DESC
         LIMIT ?`,
      )
      .all(parsed.entry_id, parsed.limit) as SqlRow[];
    return rows.map((row) => this.mapRevisionRow(row));
  }

  upsert(input: MemoryUpsertInput, meta: MemoryMutationMeta = {}): MemoryUpsertResult {
    const parsed = parseWithInvalidRequest(memoryOwnerProcedures['memory.upsert'], input);
    const normalizedScope = normalizeScope(parsed.scope_kind, parsed.scope_id);
    const tags = normalizeTags(parsed.tags);
    const sourceKind = parsed.source_kind ?? meta.source_kind ?? 'manual';
    const sourceConversationId =
      normalizeOptionalText(parsed.source_conversation_id ?? meta.source_conversation_id) ?? null;
    const sourceSwarmId =
      normalizeOptionalText(parsed.source_swarm_id ?? meta.source_swarm_id) ?? null;
    const sourceSessionId = normalizeOptionalText(meta.source_session_id) ?? null;
    const actor = normalizeOptionalText(meta.actor) ?? null;
    const reason = normalizeOptionalText(parsed.reason ?? meta.reason) ?? null;
    const callerKey = resolveCallerKey(meta);
    const operation = 'memory.upsert';
    const requestHash = parsed.idempotency_key
      ? stableRequestHash({
          operation,
          scope_kind: normalizedScope.scope_kind,
          scope_id: normalizedScope.scope_id,
          slug: parsed.slug,
          title: parsed.title,
          summary: parsed.summary,
          content: parsed.content,
          tags,
          reason,
          source_kind: sourceKind,
          source_conversation_id: sourceConversationId,
          source_swarm_id: sourceSwarmId,
        })
      : null;

    const txResult = this.runInSavepoint('upsert', () => {
      if (parsed.idempotency_key && requestHash) {
        const replayed = this.checkIntentInTx<MemoryUpsertResult>(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
        );
        if (replayed) {
          return { ...replayed, replayed: true };
        }
      }

      const now = this.now();
      const { entry, created } = this.upsertInTx(
        {
          scope_kind: normalizedScope.scope_kind,
          scope_id: normalizedScope.scope_id,
          slug: parsed.slug,
          title: parsed.title,
          summary: parsed.summary,
          content: parsed.content,
          tags,
          reason,
          source_kind: sourceKind,
          source_conversation_id: sourceConversationId,
          source_swarm_id: sourceSwarmId,
          source_session_id: sourceSessionId,
          actor,
        },
        now,
      );

      const result: MemoryUpsertResult = { entry, created, replayed: false };
      if (parsed.idempotency_key && requestHash) {
        this.recordIntentInTx(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
          result,
          now,
        );
      }
      return result;
    });

    if (!txResult.replayed) {
      this.syncScopeMutationFiles(txResult.entry.scope_kind, txResult.entry.scope_id, {
        updatedEntry: txResult.entry,
      });
      this.onChange?.(txResult.entry);
    }
    return txResult;
  }

  archive(input: MemoryArchiveInput, meta: MemoryMutationMeta = {}): MemoryStatusChangeResult {
    const parsed = parseWithInvalidRequest(memoryOwnerProcedures['memory.archive'], input);
    const actor = normalizeOptionalText(meta.actor) ?? null;
    const reason = normalizeOptionalText(parsed.reason ?? meta.reason) ?? null;
    const sourceConversationId = normalizeOptionalText(meta.source_conversation_id) ?? null;
    const sourceSwarmId = normalizeOptionalText(meta.source_swarm_id) ?? null;
    const sourceSessionId = normalizeOptionalText(meta.source_session_id) ?? null;
    const callerKey = resolveCallerKey(meta);
    const operation = 'memory.archive';
    const requestHash = parsed.idempotency_key
      ? stableRequestHash({
          operation,
          entry_id: parsed.entry_id,
          reason,
        })
      : null;

    const txResult = this.runInSavepoint('archive', () => {
      if (parsed.idempotency_key && requestHash) {
        const replayed = this.checkIntentInTx<MemoryStatusChangeResult>(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
        );
        if (replayed) {
          return { ...replayed, replayed: true };
        }
      }

      const existing = this.findEntryByIdInTx(parsed.entry_id);
      if (!existing) {
        fail('NOT_FOUND', `Memory entry not found: ${parsed.entry_id}`);
      }

      const now = this.now();
      let result: MemoryStatusChangeResult;
      if (existing.status === 'archived') {
        result = { entry: existing, changed: false, replayed: false };
      } else {
        const nextRev = existing.current_rev + 1;
        this.db
          .prepare(
            `UPDATE memory_entries
             SET status = 'archived',
                 current_rev = ?,
                 updated_by = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(nextRev, actor, now, existing.id);

        this.insertRevisionInTx({
          entry_id: existing.id,
          rev: nextRev,
          action: 'archived',
          title: existing.title,
          summary: existing.summary,
          content: existing.content,
          tags: existing.tags,
          status: 'archived',
          actor,
          reason,
          source_conversation_id: sourceConversationId,
          source_swarm_id: sourceSwarmId,
          source_session_id: sourceSessionId,
          created_at: now,
        });

        const updated = this.requireEntryByIdInTx(existing.id);
        result = { entry: updated, changed: true, replayed: false };
      }

      if (parsed.idempotency_key && requestHash) {
        this.recordIntentInTx(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
          result,
          now,
        );
      }
      return result;
    });

    if (!txResult.replayed && txResult.changed) {
      this.syncScopeMutationFiles(txResult.entry.scope_kind, txResult.entry.scope_id, {
        updatedEntry: txResult.entry,
      });
      this.onChange?.(txResult.entry);
    }
    return txResult;
  }

  restore(input: MemoryRestoreInput, meta: MemoryMutationMeta = {}): MemoryStatusChangeResult {
    const parsed = parseWithInvalidRequest(memoryOwnerProcedures['memory.restore'], input);
    const actor = normalizeOptionalText(meta.actor) ?? null;
    const reason = normalizeOptionalText(parsed.reason ?? meta.reason) ?? null;
    const sourceConversationId = normalizeOptionalText(meta.source_conversation_id) ?? null;
    const sourceSwarmId = normalizeOptionalText(meta.source_swarm_id) ?? null;
    const sourceSessionId = normalizeOptionalText(meta.source_session_id) ?? null;
    const callerKey = resolveCallerKey(meta);
    const operation = 'memory.restore';
    const requestHash = parsed.idempotency_key
      ? stableRequestHash({
          operation,
          entry_id: parsed.entry_id,
          reason,
        })
      : null;

    const txResult = this.runInSavepoint('restore', () => {
      if (parsed.idempotency_key && requestHash) {
        const replayed = this.checkIntentInTx<MemoryStatusChangeResult>(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
        );
        if (replayed) {
          return { ...replayed, replayed: true };
        }
      }

      const existing = this.findEntryByIdInTx(parsed.entry_id);
      if (!existing) {
        fail('NOT_FOUND', `Memory entry not found: ${parsed.entry_id}`);
      }

      const now = this.now();
      let result: MemoryStatusChangeResult;
      if (existing.status === 'active') {
        result = { entry: existing, changed: false, replayed: false };
      } else {
        this.assertActiveScopeBudgetInTx(existing.scope_kind, existing.scope_id, {
          id: existing.id,
          slug: existing.slug,
          title: existing.title,
          summary: existing.summary,
          updated_at: now,
        });

        const nextRev = existing.current_rev + 1;
        this.db
          .prepare(
            `UPDATE memory_entries
             SET status = 'active',
                 current_rev = ?,
                 updated_by = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(nextRev, actor, now, existing.id);

        this.insertRevisionInTx({
          entry_id: existing.id,
          rev: nextRev,
          action: 'restored',
          title: existing.title,
          summary: existing.summary,
          content: existing.content,
          tags: existing.tags,
          status: 'active',
          actor,
          reason,
          source_conversation_id: sourceConversationId,
          source_swarm_id: sourceSwarmId,
          source_session_id: sourceSessionId,
          created_at: now,
        });

        const updated = this.requireEntryByIdInTx(existing.id);
        result = { entry: updated, changed: true, replayed: false };
      }

      if (parsed.idempotency_key && requestHash) {
        this.recordIntentInTx(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
          result,
          now,
        );
      }
      return result;
    });

    if (!txResult.replayed && txResult.changed) {
      this.syncScopeMutationFiles(txResult.entry.scope_kind, txResult.entry.scope_id, {
        updatedEntry: txResult.entry,
      });
      this.onChange?.(txResult.entry);
    }
    return txResult;
  }

  revert(input: MemoryRevertInput, meta: MemoryMutationMeta = {}): MemoryRevertResult {
    const parsed = parseWithInvalidRequest(memoryOwnerProcedures['memory.revert'], input);
    const normalizedScope = parsed.scope_kind
      ? normalizeScope(parsed.scope_kind, parsed.scope_id)
      : null;
    const actor = normalizeOptionalText(meta.actor) ?? null;
    const reason = normalizeOptionalText(parsed.reason ?? meta.reason) ?? null;
    const sourceConversationId = normalizeOptionalText(meta.source_conversation_id) ?? null;
    const sourceSwarmId = normalizeOptionalText(meta.source_swarm_id) ?? null;
    const sourceSessionId = normalizeOptionalText(meta.source_session_id) ?? null;
    const callerKey = resolveCallerKey(meta);
    const operation = 'memory.revert';
    const requestHash = parsed.idempotency_key
      ? stableRequestHash({
          operation,
          entry_id: parsed.entry_id ?? null,
          scope_kind: normalizedScope?.scope_kind ?? null,
          scope_id: normalizedScope?.scope_id ?? null,
          slug: parsed.slug ?? null,
          target_rev: parsed.target_rev ?? null,
          reason,
        })
      : null;

    const txResult = this.runInSavepoint('revert', () => {
      if (parsed.idempotency_key && requestHash) {
        const replayed = this.checkIntentInTx<MemoryRevertResult>(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
        );
        if (replayed) {
          return { ...replayed, replayed: true };
        }
      }

      const existing = this.resolveEntryForRevertInTx(
        parsed.entry_id,
        normalizedScope,
        parsed.slug,
      );
      if (!existing) {
        fail('NOT_FOUND', 'Memory entry not found.');
      }

      const now = this.now();
      let result: MemoryRevertResult;

      if (existing.current_rev === 1 && parsed.target_rev === undefined) {
        const nextRev = 2;
        this.db
          .prepare(
            `UPDATE memory_entries
             SET status = 'archived',
                 current_rev = ?,
                 updated_by = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(nextRev, actor, now, existing.id);

        this.insertRevisionInTx({
          entry_id: existing.id,
          rev: nextRev,
          action: 'reverted_create',
          title: existing.title,
          summary: existing.summary,
          content: existing.content,
          tags: existing.tags,
          status: 'archived',
          actor,
          reason,
          source_conversation_id: sourceConversationId,
          source_swarm_id: sourceSwarmId,
          source_session_id: sourceSessionId,
          created_at: now,
        });

        const updated = this.requireEntryByIdInTx(existing.id);
        result = {
          entry: updated,
          reverted_from_rev: 1,
          reverted_to_rev: 0,
          archived_by_undo: true,
          replayed: false,
        };
      } else {
        const targetRev = parsed.target_rev ?? existing.current_rev - 1;
        if (targetRev < 1 || targetRev >= existing.current_rev) {
          fail(
            'INVALID_REQUEST',
            existing.current_rev <= 1
              ? 'Entry is at revision 1; omit target_rev to undo initial creation.'
              : `target_rev must be between 1 and ${existing.current_rev - 1}.`,
          );
        }

        const targetRow = this.db
          .prepare(`SELECT * FROM memory_revisions WHERE entry_id = ? AND rev = ?`)
          .get(existing.id, targetRev) as SqlRow | undefined;
        if (!targetRow) {
          fail('NOT_FOUND', `Memory revision ${targetRev} not found for entry ${existing.id}.`);
        }

        const targetRevision = this.mapRevisionRow(targetRow);
        if (targetRevision.status === 'active') {
          this.assertActiveScopeBudgetInTx(existing.scope_kind, existing.scope_id, {
            id: existing.id,
            slug: existing.slug,
            title: targetRevision.title,
            summary: targetRevision.summary,
            updated_at: now,
          });
        }

        const nextRev = existing.current_rev + 1;
        this.db
          .prepare(
            `UPDATE memory_entries
             SET title = ?,
                 summary = ?,
                 content = ?,
                 tags_json = ?,
                 status = ?,
                 current_rev = ?,
                 updated_by = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            targetRevision.title,
            targetRevision.summary,
            targetRevision.content,
            JSON.stringify(targetRevision.tags),
            targetRevision.status,
            nextRev,
            actor,
            now,
            existing.id,
          );

        this.insertRevisionInTx({
          entry_id: existing.id,
          rev: nextRev,
          action: 'reverted',
          title: targetRevision.title,
          summary: targetRevision.summary,
          content: targetRevision.content,
          tags: targetRevision.tags,
          status: targetRevision.status,
          actor,
          reason,
          source_conversation_id: sourceConversationId,
          source_swarm_id: sourceSwarmId,
          source_session_id: sourceSessionId,
          created_at: now,
        });

        const updated = this.requireEntryByIdInTx(existing.id);
        result = {
          entry: updated,
          reverted_from_rev: existing.current_rev,
          reverted_to_rev: targetRev,
          archived_by_undo: false,
          replayed: false,
        };
      }

      if (parsed.idempotency_key && requestHash) {
        this.recordIntentInTx(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
          result,
          now,
        );
      }
      return result;
    });

    if (!txResult.replayed) {
      this.syncScopeMutationFiles(txResult.entry.scope_kind, txResult.entry.scope_id, {
        updatedEntry: txResult.entry,
      });
      this.onChange?.(txResult.entry);
    }
    return txResult;
  }

  delete(input: MemoryDeleteInput, meta: MemoryMutationMeta = {}): MemoryDeleteResult {
    const parsed = parseWithInvalidRequest(memoryOwnerProcedures['memory.delete'], input);
    const callerKey = resolveCallerKey(meta);
    const operation = 'memory.delete';
    const requestHash = parsed.idempotency_key
      ? stableRequestHash({
          operation,
          entry_id: parsed.entry_id,
        })
      : null;

    const txResult = this.runInSavepoint('delete', () => {
      if (parsed.idempotency_key && requestHash) {
        const replayed = this.checkIntentInTx<MemoryDeleteResult>(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
        );
        if (replayed) {
          return { ...replayed, replayed: true };
        }
      }

      const existing = this.findEntryByIdInTx(parsed.entry_id);
      if (!existing) {
        fail('NOT_FOUND', `Memory entry not found: ${parsed.entry_id}`);
      }

      this.db.prepare(`DELETE FROM memory_entries WHERE id = ?`).run(existing.id);
      const result: MemoryDeleteResult = { entry: existing, deleted: true, replayed: false };

      if (parsed.idempotency_key && requestHash) {
        this.recordIntentInTx(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
          result,
          this.now(),
        );
      }
      return result;
    });

    if (!txResult.replayed) {
      this.syncScopeMutationFiles(txResult.entry.scope_kind, txResult.entry.scope_id, {
        deletedSlug: txResult.entry.slug,
      });
      this.onChange?.(txResult.entry);
    }
    return txResult;
  }

  promoteSwarmDecisions(
    input: MemoryPromoteSwarmDecisionsInput,
    meta: MemoryMutationMeta = {},
  ): MemoryPromoteSwarmDecisionsResult {
    const parsed = parseWithInvalidRequest(
      memoryOwnerProcedures['memory.promote_swarm_decisions'],
      input,
    );
    const normalizedProject = normalizeScope('project', parsed.project_id);
    const slug =
      parsed.slug ??
      `swarm-${parsed.swarm_id
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-')
        .slice(0, 48)}`;
    parseWithInvalidRequest(memorySlugSchema, slug);

    const swarmTitle = normalizeOptionalText(parsed.swarm_title);
    const title = truncateText(
      parsed.title ??
        (swarmTitle
          ? `Swarm decisions: ${swarmTitle}`
          : `Swarm decisions (${parsed.swarm_id})`),
      MEMORY_MAX_TITLE_CHARS,
    );

    const normalizedDecisions = parsed.decisions.map((decision) => decision.trim());
    const summaryRaw =
      normalizedDecisions.length === 1
        ? normalizeSingleLine(normalizedDecisions[0] ?? '')
        : `${normalizedDecisions.length} swarm decisions: ${normalizedDecisions.map(normalizeSingleLine).join('; ')}`;
    const summary = truncateText(summaryRaw, Math.min(MEMORY_MAX_SUMMARY_CHARS, 240));

    const header = swarmTitle
      ? `# ${swarmTitle}\n\nSwarm ID: \`${parsed.swarm_id}\`\n\n## Decisions\n\n`
      : `# Swarm Decisions\n\nSwarm ID: \`${parsed.swarm_id}\`\n\n## Decisions\n\n`;
    const bullets = normalizedDecisions.map((decision) => `- ${decision}`).join('\n');
    let content = `${header}${bullets}`;
    if (content.length > MEMORY_MAX_CONTENT_CHARS) {
      content = `${content.slice(0, MEMORY_MAX_CONTENT_CHARS - 20).trimEnd()}\n- ... (truncated)`;
    }

    const tags = ['swarm', 'decisions'];
    const actor = normalizeOptionalText(meta.actor) ?? null;
    const reason =
      normalizeOptionalText(meta.reason) ??
      `Promoted ${normalizedDecisions.length} decision(s) from swarm ${parsed.swarm_id}.`;
    const sourceConversationId = normalizeOptionalText(meta.source_conversation_id) ?? null;
    const sourceSessionId = normalizeOptionalText(meta.source_session_id) ?? null;
    const callerKey = resolveCallerKey(meta);
    const operation = 'memory.promote_swarm_decisions';
    const requestHash = parsed.idempotency_key
      ? stableRequestHash({
          operation,
          project_id: normalizedProject.scope_id,
          swarm_id: parsed.swarm_id,
          swarm_title: swarmTitle,
          decisions: normalizedDecisions,
          slug,
          title,
        })
      : null;

    const txResult = this.runInSavepoint('promote_swarm_decisions', () => {
      if (parsed.idempotency_key && requestHash) {
        const replayed = this.checkIntentInTx<MemoryPromoteSwarmDecisionsResult>(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
        );
        if (replayed) {
          return { ...replayed, replayed: true };
        }
      }

      const now = this.now();
      const { entry, created } = this.upsertInTx(
        {
          scope_kind: 'project',
          scope_id: normalizedProject.scope_id,
          slug,
          title,
          summary,
          content,
          tags,
          reason,
          source_kind: 'swarm_decision',
          source_conversation_id: sourceConversationId,
          source_swarm_id: parsed.swarm_id,
          source_session_id: sourceSessionId,
          actor,
        },
        now,
      );

      const result: MemoryPromoteSwarmDecisionsResult = {
        entry,
        created,
        decision_count: normalizedDecisions.length,
        replayed: false,
      };
      if (parsed.idempotency_key && requestHash) {
        this.recordIntentInTx(
          callerKey,
          parsed.idempotency_key,
          operation,
          requestHash,
          result,
          now,
        );
      }
      return result;
    });

    if (!txResult.replayed) {
      this.syncScopeMutationFiles(txResult.entry.scope_kind, txResult.entry.scope_id, {
        updatedEntry: txResult.entry,
      });
      this.onChange?.(txResult.entry);
    }
    return txResult;
  }

  syncScopeFiles(scopeKind: MemoryScopeKind, scopeId?: string | null): void {
    const scopeRoot = this.resolveScopeDir(scopeKind, scopeId);
    if (!scopeRoot) return;

    const normalized = normalizeScope(scopeKind, scopeId);
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_entries
         WHERE scope_kind = ? AND scope_id = ?
         ORDER BY updated_at DESC, slug ASC`,
      )
      .all(normalized.scope_kind, normalized.scope_id) as SqlRow[];
    const entries = rows.map((row) => this.mapEntryRow(row));
    const activeEntries = entries.filter((entry) => entry.status === 'active');

    const indexPath = path.join(scopeRoot, 'MEMORY.md');
    writeFileAtomicSync(
      indexPath,
      renderScopeIndexMarkdown(normalized.scope_kind, normalized.scope_id, activeEntries),
    );

    const topicsDir = path.join(scopeRoot, 'topics');
    fs.mkdirSync(topicsDir, { recursive: true });

    const activeTopicFilenames = new Set<string>();
    for (const entry of entries) {
      const topicPath = this.resolveTopicFilePath(topicsDir, entry.slug);
      activeTopicFilenames.add(`${entry.slug}.md`);
      writeFileAtomicSync(topicPath, renderTopicMarkdown(entry));
    }

    for (const dirent of fs.readdirSync(topicsDir, { withFileTypes: true })) {
      if (!dirent.isFile() || !dirent.name.endsWith('.md')) continue;
      if (!activeTopicFilenames.has(dirent.name)) {
        fs.rmSync(path.join(topicsDir, dirent.name), { force: true });
      }
    }
  }

  private syncScopeMutationFiles(
    scopeKind: MemoryScopeKind,
    scopeId: string,
    change: { updatedEntry?: MemoryEntryRecord; deletedSlug?: string },
  ): void {
    const scopeRoot = this.resolveScopeDir(scopeKind, scopeId);
    if (!scopeRoot) return;

    const normalized = normalizeScope(scopeKind, scopeId);
    const activeEntries = this.listActiveByScopeInTx(normalized.scope_kind, normalized.scope_id);
    const indexPath = path.join(scopeRoot, 'MEMORY.md');
    writeFileAtomicSync(
      indexPath,
      renderScopeIndexMarkdown(normalized.scope_kind, normalized.scope_id, activeEntries),
    );

    const topicsDir = path.join(scopeRoot, 'topics');
    if (change.updatedEntry) {
      const topicPath = this.resolveTopicFilePath(topicsDir, change.updatedEntry.slug);
      writeFileAtomicSync(topicPath, renderTopicMarkdown(change.updatedEntry));
    }
    if (change.deletedSlug) {
      const topicPath = this.resolveTopicFilePath(topicsDir, change.deletedSlug);
      fs.rmSync(topicPath, { force: true });
    }
  }

  private resolveTopicFilePath(topicsDir: string, slug: string): string {
    parseWithInvalidRequest(memorySlugSchema, slug);
    const topicPath = path.resolve(topicsDir, `${slug}.md`);
    const rel = path.relative(topicsDir, topicPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      fail('INVALID_REQUEST', `Unsafe memory slug path: ${slug}`);
    }
    return topicPath;
  }

  buildPromptContext(input: MemoryPromptContextInput): string {
    const maxChars = Math.max(1, Math.floor(input.max_chars ?? MEMORY_PROMPT_MAX_CHARS));
    const entries: MemoryEntryRecord[] = [];

    const projectId = normalizeOptionalText(input.project_id);
    if (projectId) {
      const normalizedProject = normalizeScope('project', projectId);
      entries.push(...this.listActiveByScopeInTx('project', normalizedProject.scope_id));
    }

    const profileId = normalizeOptionalText(input.agent_profile_id);
    if (profileId) {
      const normalizedProfile = normalizeScope('profile', profileId);
      entries.push(...this.listActiveByScopeInTx('profile', normalizedProfile.scope_id));
    }

    entries.push(...this.listActiveByScopeInTx('global', GLOBAL_SCOPE_ID));

    if (entries.length === 0) {
      return '';
    }

    const prefix = `\n\n${MEMORY_PROMPT_MARKER}\n`;
    const guidance =
      input.read_only || input.swarm_role === 'worker'
        ? READ_ONLY_PROMPT_GUIDANCE
        : WRITABLE_PROMPT_GUIDANCE;
    const suffix = `\n${guidance}\n`;
    const availableBodyChars = maxChars - prefix.length - suffix.length;

    if (availableBodyChars <= 0) {
      return `${prefix}${guidance}\n`.slice(0, maxChars);
    }

    const includedLines: string[] = [];
    let usedBodyChars = 0;

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      const line = formatPromptEntryLine(entry);
      const separator = includedLines.length > 0 ? 1 : 0;
      const remainingAfterThis = entries.length - (index + 1);
      const omissionReserve =
        remainingAfterThis > 0 ? 1 + formatPromptOmissionLine(remainingAfterThis).length : 0;

      if (usedBodyChars + separator + line.length + omissionReserve <= availableBodyChars) {
        includedLines.push(line);
        usedBodyChars += separator + line.length;
        continue;
      }

      if (includedLines.length === 0) {
        const remainingIfTruncated = entries.length - 1;
        const reserve =
          remainingIfTruncated > 0 ? 1 + formatPromptOmissionLine(remainingIfTruncated).length : 0;
        const singleBudget = availableBodyChars - reserve;
        if (singleBudget > 0) {
          const fitted = this.fitSinglePromptEntryLine(entry, singleBudget);
          if (fitted) {
            includedLines.push(fitted);
            usedBodyChars = fitted.length;
          }
        }
      }
      break;
    }

    const omittedCount = entries.length - includedLines.length;
    if (omittedCount > 0) {
      const omissionLine = formatPromptOmissionLine(omittedCount);
      const separator = includedLines.length > 0 ? 1 : 0;
      if (usedBodyChars + separator + omissionLine.length <= availableBodyChars) {
        includedLines.push(omissionLine);
      } else if (includedLines.length > 1) {
        while (includedLines.length > 1) {
          includedLines.pop();
          const newOmitted = entries.length - includedLines.length;
          const nextOmission = formatPromptOmissionLine(newOmitted);
          const candidateBody = `${includedLines.join('\n')}\n${nextOmission}`;
          if (candidateBody.length <= availableBodyChars) {
            includedLines.push(nextOmission);
            break;
          }
        }
      }
    }

    const rendered = `${prefix}${includedLines.join('\n')}${suffix}`;
    return rendered.length <= maxChars ? rendered : rendered.slice(0, maxChars);
  }

  private fitSinglePromptEntryLine(entry: MemoryEntryRecord, budget: number): string | null {
    const cleanTitle = normalizeSingleLine(entry.title);
    const cleanSummary = normalizeSingleLine(entry.summary);

    const emptyLine = JSON.stringify({
      scope: entry.scope_kind,
      slug: entry.slug,
      title: cleanTitle,
      summary: '',
    });
    if (emptyLine.length <= budget) {
      const summaryRoom = budget - emptyLine.length;
      const truncatedSummary = truncateText(cleanSummary, summaryRoom);
      const candidate = JSON.stringify({
        scope: entry.scope_kind,
        slug: entry.slug,
        title: cleanTitle,
        summary: truncatedSummary,
      });
      if (candidate.length <= budget) return candidate;
    }

    const minimalLine = JSON.stringify({
      scope: entry.scope_kind,
      slug: entry.slug,
      title: '',
      summary: '',
    });
    if (minimalLine.length <= budget) {
      const titleRoom = budget - minimalLine.length;
      const candidate = JSON.stringify({
        scope: entry.scope_kind,
        slug: entry.slug,
        title: truncateText(cleanTitle, titleRoom),
        summary: '',
      });
      if (candidate.length <= budget) return candidate;
    }

    return null;
  }

  private runInSavepoint<T>(name: string, work: () => T): T {
    const safePrefix = name.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40) || 'sp';
    const sp = `memory_${safePrefix}_${++this.savepoint}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const result = work();
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (error) {
      this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      throw error;
    }
  }

  private checkIntentInTx<T>(
    callerKey: string,
    idempotencyKey: string,
    operation: string,
    requestHash: string,
  ): T | null {
    const row = this.db
      .prepare(
        `SELECT operation, request_hash, result_json
         FROM memory_intents
         WHERE caller_key = ? AND idempotency_key = ?`,
      )
      .get(callerKey, idempotencyKey) as SqlRow | undefined;
    if (!row) return null;
    if (asString(row.operation) !== operation || asString(row.request_hash) !== requestHash) {
      fail(
        'IDEMPOTENCY_CONFLICT',
        `Idempotency key "${idempotencyKey}" was already used for a different memory request.`,
      );
    }
    return JSON.parse(asString(row.result_json)) as T;
  }

  private recordIntentInTx(
    callerKey: string,
    idempotencyKey: string,
    operation: string,
    requestHash: string,
    result: unknown,
    now: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO memory_intents (
           caller_key, idempotency_key, operation, request_hash, result_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(callerKey, idempotencyKey, operation, requestHash, JSON.stringify(result), now);
  }

  private upsertInTx(
    params: {
      scope_kind: MemoryScopeKind;
      scope_id: string;
      slug: string;
      title: string;
      summary: string;
      content: string;
      tags: string[];
      reason: string | null;
      source_kind: MemorySourceKind;
      source_conversation_id: string | null;
      source_swarm_id: string | null;
      source_session_id: string | null;
      actor: string | null;
    },
    now: string,
  ): { entry: MemoryEntryRecord; created: boolean } {
    const existing = this.findEntryByScopeSlugInTx(
      params.scope_kind,
      params.scope_id,
      params.slug,
    );

    this.assertActiveScopeBudgetInTx(params.scope_kind, params.scope_id, {
      id: existing?.id ?? null,
      slug: params.slug,
      title: params.title,
      summary: params.summary,
      updated_at: now,
    });

    const tagsJson = JSON.stringify(params.tags);
    if (!existing) {
      const entryId = `mem_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      this.db
        .prepare(
          `INSERT INTO memory_entries (
             id, scope_kind, scope_id, slug, title, summary, content, tags_json,
             status, current_rev, source_kind, source_conversation_id,
             source_swarm_id, source_session_id, updated_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entryId,
          params.scope_kind,
          params.scope_id,
          params.slug,
          params.title,
          params.summary,
          params.content,
          tagsJson,
          params.source_kind,
          params.source_conversation_id,
          params.source_swarm_id,
          params.source_session_id,
          params.actor,
          now,
          now,
        );

      this.insertRevisionInTx({
        entry_id: entryId,
        rev: 1,
        action: 'created',
        title: params.title,
        summary: params.summary,
        content: params.content,
        tags: params.tags,
        status: 'active',
        actor: params.actor,
        reason: params.reason,
        source_conversation_id: params.source_conversation_id,
        source_swarm_id: params.source_swarm_id,
        source_session_id: params.source_session_id,
        created_at: now,
      });

      return { entry: this.requireEntryByIdInTx(entryId), created: true };
    }

    const nextRev = existing.current_rev + 1;
    this.db
      .prepare(
        `UPDATE memory_entries
         SET title = ?,
             summary = ?,
             content = ?,
             tags_json = ?,
             status = 'active',
             current_rev = ?,
             source_kind = ?,
             source_conversation_id = ?,
             source_swarm_id = ?,
             source_session_id = ?,
             updated_by = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        params.title,
        params.summary,
        params.content,
        tagsJson,
        nextRev,
        params.source_kind,
        params.source_conversation_id,
        params.source_swarm_id,
        params.source_session_id,
        params.actor,
        now,
        existing.id,
      );

    this.insertRevisionInTx({
      entry_id: existing.id,
      rev: nextRev,
      action: 'updated',
      title: params.title,
      summary: params.summary,
      content: params.content,
      tags: params.tags,
      status: 'active',
      actor: params.actor,
      reason: params.reason,
      source_conversation_id: params.source_conversation_id,
      source_swarm_id: params.source_swarm_id,
      source_session_id: params.source_session_id,
      created_at: now,
    });

    return { entry: this.requireEntryByIdInTx(existing.id), created: false };
  }

  private assertActiveScopeBudgetInTx(
    scopeKind: MemoryScopeKind,
    scopeId: string,
    candidate: {
      id: string | null;
      slug: string;
      title: string;
      summary: string;
      updated_at: string;
    },
  ): void {
    const existingActive = this.listActiveByScopeInTx(scopeKind, scopeId).filter((entry) =>
      candidate.id ? entry.id !== candidate.id : entry.slug !== candidate.slug,
    );

    if (existingActive.length + 1 > MEMORY_MAX_ACTIVE_PER_SCOPE) {
      fail(
        'MEMORY_ACTIVE_LIMIT_EXCEEDED',
        `Scope already has ${MEMORY_MAX_ACTIVE_PER_SCOPE} active memory entries; archive or consolidate older entries first.`,
      );
    }

    const nextActive = [
      ...existingActive.map((entry) => ({
        slug: entry.slug,
        title: entry.title,
        summary: entry.summary,
        updated_at: entry.updated_at,
      })),
      {
        slug: candidate.slug,
        title: candidate.title,
        summary: candidate.summary,
        updated_at: candidate.updated_at,
      },
    ].sort((a, b) => {
      if (a.updated_at !== b.updated_at) return b.updated_at.localeCompare(a.updated_at);
      return a.slug.localeCompare(b.slug);
    });

    const rendered = renderScopeIndexMarkdown(scopeKind, scopeId, nextActive);
    if (rendered.length > MEMORY_MAX_INDEX_CHARS) {
      fail(
        'MEMORY_INDEX_BUDGET_EXCEEDED',
        'Memory index budget exceeded; archive or consolidate older entries first.',
      );
    }
  }

  private insertRevisionInTx(record: MemoryRevisionRecord): void {
    this.db
      .prepare(
        `INSERT INTO memory_revisions (
           entry_id, rev, action, title, summary, content, tags_json, status,
           actor, reason, source_conversation_id, source_swarm_id, source_session_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.entry_id,
        record.rev,
        record.action,
        record.title,
        record.summary,
        record.content,
        JSON.stringify(record.tags),
        record.status,
        record.actor,
        record.reason,
        record.source_conversation_id,
        record.source_swarm_id,
        record.source_session_id,
        record.created_at,
      );
  }

  private resolveEntryForRevertInTx(
    entryId: string | undefined,
    normalizedScope: { scope_kind: MemoryScopeKind; scope_id: string } | null,
    slug: string | undefined,
  ): MemoryEntryRecord | null {
    if (entryId) {
      const found = this.findEntryByIdInTx(entryId);
      if (!found) return null;
      if (
        normalizedScope &&
        (found.scope_kind !== normalizedScope.scope_kind ||
          found.scope_id !== normalizedScope.scope_id)
      ) {
        return null;
      }
      if (slug && found.slug !== slug) return null;
      return found;
    }
    if (!normalizedScope || !slug) {
      fail('INVALID_REQUEST', 'Provide either entry_id or (scope_kind, scope_id, slug).');
    }
    return this.findEntryByScopeSlugInTx(
      normalizedScope.scope_kind,
      normalizedScope.scope_id,
      slug,
    );
  }

  private listActiveByScopeInTx(scopeKind: MemoryScopeKind, scopeId: string): MemoryEntryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_entries
         WHERE scope_kind = ? AND scope_id = ? AND status = 'active'
         ORDER BY updated_at DESC, slug ASC`,
      )
      .all(scopeKind, scopeId) as SqlRow[];
    return rows.map((row) => this.mapEntryRow(row));
  }

  private findEntryByIdInTx(entryId: string): MemoryEntryRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM memory_entries WHERE id = ?`)
      .get(entryId) as SqlRow | undefined;
    return row ? this.mapEntryRow(row) : null;
  }

  private requireEntryByIdInTx(entryId: string): MemoryEntryRecord {
    const entry = this.findEntryByIdInTx(entryId);
    if (!entry) {
      fail('NOT_FOUND', `Memory entry not found: ${entryId}`);
    }
    return entry;
  }

  private findEntryByScopeSlugInTx(
    scopeKind: MemoryScopeKind,
    scopeId: string,
    slug: string,
  ): MemoryEntryRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM memory_entries
         WHERE scope_kind = ? AND scope_id = ? AND slug = ?`,
      )
      .get(scopeKind, scopeId, slug) as SqlRow | undefined;
    return row ? this.mapEntryRow(row) : null;
  }

  private mapEntryRow(row: SqlRow): MemoryEntryRecord {
    return {
      id: asString(row.id),
      scope_kind: memoryScopeKindSchema.parse(asString(row.scope_kind)),
      scope_id: asString(row.scope_id),
      slug: asString(row.slug),
      title: asString(row.title),
      summary: asString(row.summary),
      content: asString(row.content),
      tags: parseTagsJson(row.tags_json),
      status: memoryStatusSchema.parse(asString(row.status)),
      current_rev: asNumber(row.current_rev),
      source_kind: memorySourceKindSchema.parse(asString(row.source_kind)),
      source_conversation_id: asNullableString(row.source_conversation_id),
      source_swarm_id: asNullableString(row.source_swarm_id),
      source_session_id: asNullableString(row.source_session_id),
      updated_by: asNullableString(row.updated_by),
      created_at: asString(row.created_at),
      updated_at: asString(row.updated_at),
    };
  }

  private mapRevisionRow(row: SqlRow): MemoryRevisionRecord {
    return {
      entry_id: asString(row.entry_id),
      rev: asNumber(row.rev),
      action: memoryRevisionActionSchema.parse(asString(row.action)),
      title: asString(row.title),
      summary: asString(row.summary),
      content: asString(row.content),
      tags: parseTagsJson(row.tags_json),
      status: memoryStatusSchema.parse(asString(row.status)),
      actor: asNullableString(row.actor),
      reason: asNullableString(row.reason),
      source_conversation_id: asNullableString(row.source_conversation_id),
      source_swarm_id: asNullableString(row.source_swarm_id),
      source_session_id: asNullableString(row.source_session_id),
      created_at: asString(row.created_at),
    };
  }
}
