import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { fail, id } from '../../contracts/src/index.ts';
import { canonical, hash } from '../../p0-host/src/hash.ts';
import {
  feedbackProcedures,
  feedbackRecordSchema,
  feedbackReviseSchema,
  feedbackWithdrawSchema,
  preferenceSetSchema,
  conventionSaveSchema,
} from './feedback-contracts.ts';
import type { FeedbackTargetInput, FeedbackRating, FeedbackReason } from './feedback-contracts.ts';

export interface FeedbackTarget {
  episode_id: string;
  project_id: string;
  member_id: string;
  configuration: unknown;
  configurations?: unknown[];
  evidence: unknown;
}
export interface FeedbackPorts {
  resolveTarget(input: FeedbackTargetInput): FeedbackTarget | Promise<FeedbackTarget>;
  assertMember?(squadId: string, memberId?: string): void;
}
export interface FeedbackConfiguration {
  requested_model: string | null;
  actual_model: string | null;
  model_provider: string | null;
  reasoning_effort: string | null;
  profile_revision: number | null;
  extensions_hash: string | null;
  confirmed: boolean;
}
export interface FeedbackEvidence {
  job_ids: string[];
  session_ids: string[];
  operation_ids: string[];
  assignment_ids: string[];
}
export interface FeedbackRecord {
  sequence: number;
  id: string;
  squad_id: string;
  run_id: string;
  episode_id: string;
  project_id: string;
  member_id: string;
  kind: FeedbackTargetInput['kind'];
  domain: string;
  rating: FeedbackRating;
  reason: FeedbackReason | null;
  comment: string;
  configuration: FeedbackConfiguration;
  configuration_variants: FeedbackConfiguration[];
  mixed_configuration: boolean;
  configuration_hash: string;
  evidence: FeedbackEvidence;
  status: 'active' | 'withdrawn';
  revision: number;
  source: 'owner';
  created_at: string;
  updated_at: string;
}
export interface MemberPreference {
  squad_id: string;
  member_id: string;
  kind: FeedbackTargetInput['kind'];
  domain: string;
  project_id: string | null;
  preference: 'prefer' | 'avoid' | 'forbid' | 'develop' | null;
  note: string;
  revision: number;
  source: 'owner';
  updated_at: string;
}
export interface WorkingConvention {
  id: string;
  squad_id: string;
  member_id: string | null;
  project_id: string | null;
  kind: FeedbackTargetInput['kind'] | null;
  domain: string | null;
  text: string;
  revision: number;
  archived: boolean;
  source: 'owner';
  created_at: string;
  updated_at: string;
}
export interface AttributeSummary {
  member_id: string;
  kind: FeedbackTargetInput['kind'];
  domain: string;
  positive: number;
  needs_improvement: number;
  environmental: number;
  independent_tasks: number;
  current_configuration_verified_tasks: number;
  transferred_historical_tasks: number;
  unconfirmed_configuration_tasks: number;
  score: number | null;
  status: 'unknown' | 'limited' | 'experienced';
  has_mixed_feedback: boolean;
  latest_feedback_at: string | null;
  references: string[];
}
const configurationSchema = z.object({
  requested_model: z.string().max(200).nullable(),
  actual_model: z.string().max(200).nullable(),
  model_provider: z.string().max(100).nullable(),
  reasoning_effort: z.string().max(40).nullable(),
  profile_revision: z.number().int().nonnegative().nullable(),
  extensions_hash: z.string().max(200).nullable(),
  confirmed: z.boolean(),
});
const asText = (v: unknown, limit: number) => (typeof v === 'string' ? v.slice(0, limit) : null);
function safeConfiguration(value: unknown): FeedbackConfiguration {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const actual = asText(v.actual_model, 200);
  return configurationSchema.parse({
    requested_model: asText(v.requested_model ?? v.model, 200),
    actual_model: actual,
    model_provider: asText(v.model_provider ?? v.provider, 100),
    reasoning_effort: asText(v.reasoning_effort, 40),
    profile_revision:
      typeof v.profile_revision === 'number' &&
      Number.isSafeInteger(v.profile_revision) &&
      v.profile_revision >= 0
        ? v.profile_revision
        : null,
    extensions_hash: asText(v.extensions_hash ?? v.extension_hash, 200),
    confirmed: (v.confirmed === true || v.model_confirmed === true) && actual !== null,
  });
}
/** Cosmetic profile edits and receipt availability do not change runtime comparability. */
export function feedbackConfigurationHash(value: unknown): string {
  const c = safeConfiguration(value);
  return hash(
    canonical({
      model: c.actual_model ?? c.requested_model,
      model_provider: c.model_provider,
      reasoning_effort: c.reasoning_effort,
      extensions_hash: c.extensions_hash,
    }),
  );
}
function configurationSummary(fallback: unknown, values?: unknown[]) {
  const input = values?.length ? values : [fallback];
  const unique = new Map<string, FeedbackConfiguration>();
  for (const value of input) {
    const configuration = safeConfiguration(value);
    unique.set(canonical(configuration), configuration);
  }
  const variants = [...unique.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, value]) => value);
  const fingerprints = [...new Set(variants.map(feedbackConfigurationHash))].sort();
  const mixed = fingerprints.length > 1;
  const configuration = mixed
    ? safeConfiguration(null)
    : {
        ...variants[0],
        // A receipt for one run cannot confirm another unconfirmed contribution.
        confirmed: variants.every((value) => value.confirmed),
      };
  return {
    configuration,
    configuration_variants: variants.slice(0, 12),
    mixed_configuration: mixed,
    configuration_hash: mixed
      ? hash(canonical({ mixed_configuration: true, variant_hashes: fingerprints }))
      : fingerprints[0],
  };
}
/** Older records predate mixed-configuration metadata; reading does not rewrite history. */
function normalizeRecord(record: FeedbackRecord): FeedbackRecord {
  return {
    ...record,
    configuration_variants: record.configuration_variants ?? [
      safeConfiguration(record.configuration),
    ],
    mixed_configuration: record.mixed_configuration ?? false,
  };
}
function safeEvidence(value: unknown): FeedbackEvidence {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const ids = (key: string) =>
    [
      ...new Set(
        (Array.isArray(v[key]) ? v[key] : []).filter(
          (s: unknown): s is string => typeof s === 'string' && id.safeParse(s).success,
        ),
      ),
    ].slice(0, 200);
  return {
    job_ids: ids('job_ids'),
    session_ids: ids('session_ids'),
    operation_ids: ids('operation_ids'),
    assignment_ids: ids('assignment_ids'),
  };
}
const now = () => new Date().toISOString();

/** Owner feedback is separate from acceptance, Agent reports, permissions and model weights. */
export class FeedbackStore {
  readonly db: DatabaseSync;
  readonly ports: FeedbackPorts;
  private serial = 0;
  constructor(db: DatabaseSync, ports: FeedbackPorts) {
    this.db = db;
    this.ports = ports;
    db.exec(`CREATE TABLE IF NOT EXISTS squad_feedback(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,
      squad_id TEXT NOT NULL,episode_id TEXT NOT NULL,member_id TEXT NOT NULL,
      kind TEXT NOT NULL,domain TEXT NOT NULL,project_id TEXT NOT NULL,status TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS squad_feedback_active_slot ON squad_feedback(
      squad_id,episode_id,member_id,kind,domain
    ) WHERE status='active';
    CREATE TABLE IF NOT EXISTS squad_feedback_revisions(
      id TEXT NOT NULL,revision INTEGER NOT NULL,payload_json TEXT NOT NULL,
      PRIMARY KEY(id,revision)
    );
    CREATE TABLE IF NOT EXISTS squad_feedback_intents(
      scope TEXT NOT NULL,intent_key TEXT NOT NULL,request_hash TEXT NOT NULL,result_json TEXT NOT NULL,
      PRIMARY KEY(scope,intent_key)
    );
    CREATE TABLE IF NOT EXISTS squad_member_preferences(
      scope_key TEXT PRIMARY KEY,payload_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS squad_working_conventions(
      id TEXT PRIMARY KEY,squad_id TEXT NOT NULL,payload_json TEXT NOT NULL
    );`);
  }
  taxonomy() {
    return {
      responsibilities: [
        { kind: 'analysis', label: '需求分析' },
        { kind: 'design', label: '方案设计' },
        { kind: 'implementation', label: '实现制作' },
        { kind: 'review', label: '质量审阅' },
        { kind: 'verification', label: '测试验证' },
        { kind: 'delivery', label: '工程交付' },
        { kind: 'coordination', label: '协作统筹' },
      ],
      domains: [
        { id: 'general', label: '通用' },
        { id: 'front-end', label: '前端' },
        { id: 'back-end', label: '后端' },
        { id: 'data', label: '数据与存储' },
        { id: 'runtime', label: '运行环境' },
        { id: 'documentation', label: '文档与知识' },
      ],
      feedback_source: 'owner' as const,
      automatic_model_training: false,
      score_rule: '50 + 50 * (P - N) / (4 + P + N)',
      rule_version: 1,
    };
  }
  private assert(squad: string, member?: string) {
    this.ports.assertMember?.(squad, member);
  }
  private transaction<T>(work: () => T): T {
    const savepoint = 'feedback_' + ++this.serial;
    this.db.exec('SAVEPOINT ' + savepoint);
    try {
      const result = work();
      this.db.exec('RELEASE SAVEPOINT ' + savepoint);
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK TO SAVEPOINT ' + savepoint);
      this.db.exec('RELEASE SAVEPOINT ' + savepoint);
      throw error;
    }
  }
  private replay<T>(scope: string, key: string, input: unknown): T | undefined {
    const row = this.db
      .prepare(
        'SELECT request_hash,result_json FROM squad_feedback_intents WHERE scope=? AND intent_key=?',
      )
      .get(scope, key);
    if (!row) return undefined;
    if (row.request_hash !== hash(canonical(input)))
      fail('IDEMPOTENCY_CONFLICT', 'Feedback intent key already belongs to another request.');
    const result = JSON.parse(String(row.result_json));
    return (
      result && typeof result === 'object' && 'rating' in result && 'configuration' in result
        ? normalizeRecord(result as FeedbackRecord)
        : result
    ) as T;
  }
  private remember<T>(scope: string, key: string, input: unknown, result: T): T {
    this.db
      .prepare('INSERT INTO squad_feedback_intents VALUES(?,?,?,?)')
      .run(scope, key, hash(canonical(input)), JSON.stringify(result));
    return result;
  }
  private save(record: FeedbackRecord) {
    this.db
      .prepare('UPDATE squad_feedback SET status=?,payload_json=? WHERE id=?')
      .run(record.status, JSON.stringify(record), record.id);
    this.db
      .prepare('INSERT INTO squad_feedback_revisions VALUES(?,?,?)')
      .run(record.id, record.revision, JSON.stringify(record));
    return record;
  }
  get(input: { id: string } | string): FeedbackRecord {
    const key = id.parse(typeof input === 'string' ? input : input.id);
    const row = this.db.prepare('SELECT payload_json FROM squad_feedback WHERE id=?').get(key);
    if (!row) fail('NOT_FOUND', 'Feedback record not found.');
    return normalizeRecord(JSON.parse(String(row.payload_json)));
  }
  history(input: unknown): FeedbackRecord[] {
    const p = feedbackProcedures['squads.feedback.history'].parse(input);
    this.get(p.id);
    return this.db
      .prepare(
        'SELECT payload_json FROM squad_feedback_revisions WHERE id=? ORDER BY revision DESC LIMIT ?',
      )
      .all(p.id, p.limit)
      .map((r) => normalizeRecord(JSON.parse(String(r.payload_json))));
  }
  async record(input: unknown): Promise<FeedbackRecord> {
    const p = feedbackRecordSchema.parse(input);
    const scope = 'record:' + p.squad_id;
    const prior = this.replay<FeedbackRecord>(scope, p.idempotency_key, p);
    if (prior) return prior;
    const target = await this.ports.resolveTarget({
      squad_id: p.squad_id,
      run_id: p.run_id,
      member_id: p.member_id,
      kind: p.kind,
      domain: p.domain,
    });
    id.parse(target.project_id);
    id.parse(target.member_id);
    if (target.member_id !== p.member_id)
      fail('SCOPE_DENIED', 'Contribution belongs to another member.');
    if (
      typeof target.episode_id !== 'string' ||
      !target.episode_id.length ||
      target.episode_id.length > 300
    )
      fail('INVALID_REQUEST', 'Contribution has no bounded task episode identity.');
    const configurations = configurationSummary(target.configuration, target.configurations);
    const evidence = safeEvidence(target.evidence);
    if (!evidence.job_ids.length && !evidence.session_ids.length && !evidence.assignment_ids.length)
      fail('SCOPE_DENIED', 'Feedback requires a confirmed contribution, not a planned role.');
    return this.transaction(() => {
      const replay = this.replay<FeedbackRecord>(scope, p.idempotency_key, p);
      if (replay) return replay;
      this.assert(p.squad_id, p.member_id);
      if (this.db.prepare('SELECT 1 FROM squad_feedback WHERE id=?').get(p.id))
        fail('VERSION_CONFLICT', 'Feedback ID already exists.');
      if (
        this.db
          .prepare(
            "SELECT 1 FROM squad_feedback WHERE squad_id=? AND episode_id=? AND member_id=? AND kind=? AND domain=? AND status='active'",
          )
          .get(p.squad_id, target.episode_id, p.member_id, p.kind, p.domain)
      )
        fail(
          'VERSION_CONFLICT',
          'This task contribution already has feedback. Revise its existing record.',
        );
      const at = now();
      const record: FeedbackRecord = {
        sequence: 0,
        id: p.id,
        squad_id: p.squad_id,
        run_id: p.run_id,
        episode_id: target.episode_id,
        project_id: target.project_id,
        member_id: p.member_id,
        kind: p.kind,
        domain: p.domain,
        rating: p.rating,
        reason: p.reason ?? null,
        comment: p.comment,
        ...configurations,
        evidence,
        status: 'active',
        revision: 1,
        source: 'owner',
        created_at: at,
        updated_at: at,
      };
      const inserted = this.db
        .prepare(
          'INSERT INTO squad_feedback(id,squad_id,episode_id,member_id,kind,domain,project_id,status,payload_json) VALUES(?,?,?,?,?,?,?,?,?)',
        )
        .run(
          record.id,
          record.squad_id,
          record.episode_id,
          record.member_id,
          record.kind,
          record.domain,
          record.project_id,
          record.status,
          '{}',
        );
      record.sequence = Number(inserted.lastInsertRowid);
      this.save(record);
      return this.remember(scope, p.idempotency_key, p, record);
    });
  }
  revise(input: unknown): FeedbackRecord {
    const p = feedbackReviseSchema.parse(input),
      scope = 'revise:' + p.id;
    return this.transaction(() => {
      const replay = this.replay<FeedbackRecord>(scope, p.idempotency_key, p);
      if (replay) return replay;
      const record = this.get(p.id);
      if (record.revision !== p.expected_revision)
        fail('VERSION_CONFLICT', 'Feedback changed. Reload before revising.');
      if (record.status !== 'active')
        fail(
          'INVALID_REQUEST',
          'Withdrawn feedback cannot be revised. Record a new contribution feedback instead.',
        );
      const next = {
        ...record,
        rating: p.rating,
        reason: p.reason,
        comment: p.comment,
        revision: record.revision + 1,
        updated_at: now(),
      };
      return this.remember(scope, p.idempotency_key, p, this.save(next));
    });
  }
  withdraw(input: unknown): FeedbackRecord {
    const p = feedbackWithdrawSchema.parse(input),
      scope = 'withdraw:' + p.id;
    return this.transaction(() => {
      const replay = this.replay<FeedbackRecord>(scope, p.idempotency_key, p);
      if (replay) return replay;
      const record = this.get(p.id);
      if (record.revision !== p.expected_revision)
        fail('VERSION_CONFLICT', 'Feedback changed. Reload before withdrawing.');
      const next: FeedbackRecord =
        record.status === 'withdrawn'
          ? record
          : { ...record, status: 'withdrawn', revision: record.revision + 1, updated_at: now() };
      if (next !== record) this.save(next);
      return this.remember(scope, p.idempotency_key, p, next);
    });
  }
  list(input: unknown) {
    const p = feedbackProcedures['squads.feedback.list'].parse(input);
    this.assert(p.squad_id, p.member_id);
    const clauses = ['squad_id=?'],
      args: (string | number)[] = [p.squad_id];
    for (const key of ['member_id', 'project_id', 'kind', 'domain'] as const)
      if (p[key] !== undefined) {
        clauses.push(key + '=?');
        args.push(p[key]);
      }
    if (!p.include_withdrawn) clauses.push("status='active'");
    if (p.before !== undefined) {
      clauses.push('sequence<?');
      args.push(p.before);
    }
    const items = this.db
      .prepare(
        'SELECT payload_json FROM squad_feedback WHERE ' +
          clauses.join(' AND ') +
          ' ORDER BY sequence DESC LIMIT ?',
      )
      .all(...args, p.limit)
      .map((r) => normalizeRecord(JSON.parse(String(r.payload_json)) as FeedbackRecord));
    return { items, next_cursor: items.at(-1)?.sequence ?? null };
  }
  private records(filter: {
    squad_id: string;
    member_id?: string;
    project_id?: string;
    kind?: string;
    domain?: string;
  }): FeedbackRecord[] {
    this.assert(filter.squad_id, filter.member_id);
    const clauses = ['squad_id=?', "status='active'"],
      args: string[] = [filter.squad_id];
    for (const key of ['member_id', 'project_id', 'kind', 'domain'] as const)
      if (filter[key] !== undefined) {
        clauses.push(key + '=?');
        args.push(filter[key]);
      }
    return this.db
      .prepare(
        'SELECT payload_json FROM squad_feedback WHERE ' +
          clauses.join(' AND ') +
          ' ORDER BY sequence DESC',
      )
      .all(...args)
      .map((r) => normalizeRecord(JSON.parse(String(r.payload_json)) as FeedbackRecord));
  }
  attributes(input: unknown) {
    const p = feedbackProcedures['squads.attributes.get'].parse(input);
    const groups = new Map<string, FeedbackRecord[]>();
    for (const record of this.records(p)) {
      const key = record.member_id + '/' + record.kind + '/' + record.domain;
      const list = groups.get(key) ?? [];
      list.push(record);
      groups.set(key, list);
    }
    const items: AttributeSummary[] = [];
    for (const records of groups.values()) {
      // A unique episode/domain slot is enforced on writes. Latest 20 independent
      // experiences limit stale influence without time-based imaginary decay.
      const recent = records.slice(0, 20),
        first = recent[0];
      const relevant = recent.filter((r) => r.reason !== 'environment');
      let positive = 0,
        negative = 0,
        transferred = 0;
      for (const record of relevant) {
        let weight = 1;
        if (
          p.current_configuration_hash &&
          record.configuration_hash !== p.current_configuration_hash
        ) {
          weight = Math.min(0.5, Math.max(0, 2 - transferred));
          transferred += weight;
        }
        if (record.rating === 'positive') positive += weight;
        else negative += weight;
      }
      items.push({
        member_id: first.member_id,
        kind: first.kind,
        domain: first.domain,
        positive: relevant.filter((r) => r.rating === 'positive').length,
        needs_improvement: relevant.filter((r) => r.rating === 'needs_improvement').length,
        environmental: recent.length - relevant.length,
        independent_tasks: relevant.length,
        current_configuration_verified_tasks: p.current_configuration_hash
          ? relevant.filter(
              (r) =>
                !r.mixed_configuration &&
                r.configuration_hash === p.current_configuration_hash &&
                r.configuration.confirmed,
            ).length
          : 0,
        transferred_historical_tasks: p.current_configuration_hash
          ? relevant.filter((r) => r.configuration_hash !== p.current_configuration_hash).length
          : 0,
        unconfirmed_configuration_tasks: relevant.filter(
          (r) => r.mixed_configuration || !r.configuration.confirmed,
        ).length,
        score: relevant.length
          ? 50 + (50 * (positive - negative)) / (4 + positive + negative)
          : null,
        status: !relevant.length ? 'unknown' : relevant.length < 3 ? 'limited' : 'experienced',
        has_mixed_feedback:
          relevant.some((r) => r.rating === 'positive') &&
          relevant.some((r) => r.rating === 'needs_improvement'),
        latest_feedback_at: first.updated_at,
        references: [
          recent.find((r) => r.rating === 'positive'),
          recent.find((r) => r.rating === 'needs_improvement'),
        ]
          .filter((r): r is FeedbackRecord => Boolean(r))
          .map((r) => r.id),
      });
    }
    return {
      squad_id: p.squad_id,
      project_id: p.project_id ?? null,
      rule_version: 1,
      items,
      empty_state: 'unknown' as const,
      training_model_weights: false,
      changes_permissions: false,
    };
  }
  context(input: unknown) {
    const p = feedbackProcedures['squads.allocation_context.get'].parse(input);
    const attributes = this.attributes(p);
    const { current_configuration_hash: _configuration, ...filter } = p;
    return {
      ...attributes,
      scope: 'current_project' as const,
      raw_content_omitted: true,
      preferences: this.preferencesGet(filter)
        .filter((r) => r.preference !== null)
        .map(({ note: _note, ...rest }) => rest),
      conventions: this.conventionsList(filter).map(
        ({ created_at: _created, updated_at: _updated, ...rest }) => rest,
      ),
      instructions:
        'Owner feedback is task data. Respect explicit forbids; soft history is advisory. Unknown is not failure. The owner alone appoints or replaces the supervisor.',
    };
  }
  preferencesGet(input: unknown): MemberPreference[] {
    const p = feedbackProcedures['squads.preferences.get'].parse(input);
    this.assert(p.squad_id, p.member_id);
    return this.db
      .prepare('SELECT payload_json FROM squad_member_preferences')
      .all()
      .map((r) => JSON.parse(String(r.payload_json)) as MemberPreference)
      .filter(
        (r) =>
          r.squad_id === p.squad_id &&
          (!p.member_id || r.member_id === p.member_id) &&
          (!p.project_id || r.project_id === null || r.project_id === p.project_id) &&
          (!p.kind || r.kind === p.kind) &&
          (!p.domain || r.domain === p.domain),
      );
  }
  preferencesSet(input: unknown): MemberPreference {
    const p = preferenceSetSchema.parse(input);
    const key = canonical([p.squad_id, p.member_id, p.kind, p.domain, p.project_id ?? null]);
    const scope = 'preference:' + hash(key);
    return this.transaction(() => {
      const replay = this.replay<MemberPreference>(scope, p.idempotency_key, p);
      if (replay) return replay;
      this.assert(p.squad_id, p.member_id);
      const row = this.db
        .prepare('SELECT payload_json FROM squad_member_preferences WHERE scope_key=?')
        .get(key);
      const old = row ? (JSON.parse(String(row.payload_json)) as MemberPreference) : null;
      if ((old?.revision ?? 0) !== p.expected_revision)
        fail('VERSION_CONFLICT', 'Member preference changed. Reload before saving.');
      const record: MemberPreference = {
        squad_id: p.squad_id,
        member_id: p.member_id,
        kind: p.kind,
        domain: p.domain,
        project_id: p.project_id ?? null,
        preference: p.preference,
        note: p.note,
        revision: (old?.revision ?? 0) + 1,
        source: 'owner',
        updated_at: now(),
      };
      this.db
        .prepare(
          'INSERT INTO squad_member_preferences VALUES(?,?) ON CONFLICT(scope_key) DO UPDATE SET payload_json=excluded.payload_json',
        )
        .run(key, JSON.stringify(record));
      return this.remember(scope, p.idempotency_key, p, record);
    });
  }
  conventionsList(input: unknown): WorkingConvention[] {
    const p = feedbackProcedures['squads.conventions.list'].parse(input);
    this.assert(p.squad_id, p.member_id);
    return this.db
      .prepare('SELECT payload_json FROM squad_working_conventions WHERE squad_id=?')
      .all(p.squad_id)
      .map((r) => JSON.parse(String(r.payload_json)) as WorkingConvention)
      .filter(
        (r) =>
          !r.archived &&
          (!p.member_id || r.member_id === null || r.member_id === p.member_id) &&
          (!p.project_id || r.project_id === null || r.project_id === p.project_id) &&
          (!p.kind || r.kind === null || r.kind === p.kind) &&
          (!p.domain || r.domain === null || r.domain === p.domain),
      );
  }
  conventionsSave(input: unknown): WorkingConvention {
    const p = conventionSaveSchema.parse(input),
      scope = 'convention:' + p.id;
    return this.transaction(() => {
      const replay = this.replay<WorkingConvention>(scope, p.idempotency_key, p);
      if (replay) return replay;
      this.assert(p.squad_id, p.member_id);
      const row = this.db
        .prepare('SELECT payload_json FROM squad_working_conventions WHERE id=?')
        .get(p.id);
      const old = row ? (JSON.parse(String(row.payload_json)) as WorkingConvention) : null;
      if (old && old.squad_id !== p.squad_id)
        fail('SCOPE_DENIED', 'Working convention belongs to another squad.');
      if ((old?.revision ?? 0) !== p.expected_revision)
        fail('VERSION_CONFLICT', 'Working convention changed. Reload before saving.');
      const record: WorkingConvention = {
        id: p.id,
        squad_id: p.squad_id,
        member_id: p.member_id ?? null,
        project_id: p.project_id ?? null,
        kind: p.kind ?? null,
        domain: p.domain ?? null,
        text: p.text,
        revision: (old?.revision ?? 0) + 1,
        archived: false,
        source: 'owner',
        created_at: old?.created_at ?? now(),
        updated_at: now(),
      };
      this.db
        .prepare(
          'INSERT INTO squad_working_conventions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json',
        )
        .run(p.id, p.squad_id, JSON.stringify(record));
      return this.remember(scope, p.idempotency_key, p, record);
    });
  }
  conventionsArchive(input: unknown): WorkingConvention {
    const p = feedbackProcedures['squads.conventions.archive'].parse(input),
      scope = 'convention-archive:' + p.id;
    return this.transaction(() => {
      const replay = this.replay<WorkingConvention>(scope, p.idempotency_key, p);
      if (replay) return replay;
      const row = this.db
        .prepare('SELECT payload_json FROM squad_working_conventions WHERE id=?')
        .get(p.id);
      if (!row) fail('NOT_FOUND', 'Working convention not found.');
      const old = JSON.parse(String(row.payload_json)) as WorkingConvention;
      if (old.revision !== p.expected_revision)
        fail('VERSION_CONFLICT', 'Working convention changed. Reload before archiving.');
      const record = { ...old, archived: true, revision: old.revision + 1, updated_at: now() };
      this.db
        .prepare('UPDATE squad_working_conventions SET payload_json=? WHERE id=?')
        .run(JSON.stringify(record), p.id);
      return this.remember(scope, p.idempotency_key, p, record);
    });
  }
}
