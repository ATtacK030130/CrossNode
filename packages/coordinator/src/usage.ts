import type { DatabaseSync } from 'node:sqlite';
import { dashboardUpdateSchema } from '../../contracts/src/dashboard.ts';
import { isClaudeSyntheticModel } from '../../agent-host/src/dashboard-claude.ts';
import type { UsageRange, UsageSummaryInput } from './usage-contracts.ts';
export type { UsageRange, UsageSummaryInput } from './usage-contracts.ts';

export interface TokenTotals {
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  calls: number;
  sessions: number;
}

export interface UsageProviderRow extends TokenTotals {
  provider: string;
}

export interface UsageModelRow extends TokenTotals {
  provider: string;
  model: string;
}

export interface UsageNodeRow extends TokenTotals {
  node_id: string;
  node_name: string;
  is_local: boolean;
}

export interface UsageBreakdownRow extends TokenTotals {
  provider: string;
  model: string;
  node_id: string;
  node_name: string;
  is_local: boolean;
  last_used_at: string;
}

export interface UsageTimeseriesPoint {
  bucket: string;
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  total_tokens: number;
  calls: number;
}

/** One time bucket for one provider/model pair (feeds the per-model punch card). */
export interface UsageModelTimeseriesPoint extends Omit<UsageTimeseriesPoint, 'bucket'> {
  bucket: string;
  provider: string;
  model: string;
}

export interface UsageSummary {
  schema_version: 1;
  range: UsageRange;
  granularity: 'hour' | 'day';
  from: string | null;
  to: string;
  totals: TokenTotals;
  by_provider: UsageProviderRow[];
  by_model: UsageModelRow[];
  by_node: UsageNodeRow[];
  breakdown: UsageBreakdownRow[];
  timeseries: UsageTimeseriesPoint[];
  /** Same buckets as `timeseries`, split by provider/model. Optional for older backends. */
  timeseries_by_model?: UsageModelTimeseriesPoint[];
  facets: {
    providers: string[];
    models: Array<{ provider: string; model: string }>;
    nodes: Array<{ node_id: string; node_name: string; is_local: boolean }>;
  };
}

const RANGE_MS: Record<Exclude<UsageRange, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
};

const num = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

const emptyTotals = (): TokenTotals => ({
  input_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  output_tokens: 0,
  reasoning_tokens: 0,
  total_tokens: 0,
  calls: 0,
  sessions: 0,
});

function toTotals(row: Record<string, unknown> | undefined): TokenTotals {
  if (!row) return emptyTotals();
  return {
    input_tokens: num(row.input_tokens),
    cache_read_tokens: num(row.cache_read_tokens),
    cache_write_tokens: num(row.cache_write_tokens),
    output_tokens: num(row.output_tokens),
    reasoning_tokens: num(row.reasoning_tokens),
    total_tokens: num(row.total_tokens),
    calls: num(row.calls),
    sessions: num(row.sessions),
  };
}

function parseJsonObject(raw: unknown): Record<string, any> | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, any>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Durable per-call / per-turn token accounting across providers, models, and execution nodes.
 * Idempotent on (session_id, entry_key) so replays or streaming updates never double-count.
 */
export class TokenUsageStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS token_usage_entries(
      session_id TEXT NOT NULL,
      entry_key TEXT NOT NULL,
      project_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      node_name TEXT NOT NULL,
      provider TEXT NOT NULL,
      model_provider TEXT,
      model TEXT NOT NULL,
      agent_profile_id TEXT,
      input_tokens INTEGER NOT NULL,
      cache_read_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      reasoning_tokens INTEGER NOT NULL,
      total_tokens INTEGER NOT NULL,
      calls INTEGER NOT NULL DEFAULT 1,
      observed_at TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (session_id, entry_key)
    );
    CREATE INDEX IF NOT EXISTS token_usage_observed_at ON token_usage_entries(observed_at DESC);
    CREATE INDEX IF NOT EXISTS token_usage_dims ON token_usage_entries(provider, model, node_id, observed_at DESC);
    CREATE INDEX IF NOT EXISTS token_usage_project ON token_usage_entries(project_id, observed_at DESC);`);
  }

  private resolveNodeName(nodeId: string, snapshotRaw: unknown): string {
    if (nodeId === 'local') return 'local';
    const snapshot = parseJsonObject(snapshotRaw);
    if (typeof snapshot?.name === 'string' && snapshot.name.trim()) return snapshot.name.trim();
    try {
      const row = this.db.prepare('SELECT config_json FROM nodes WHERE id=?').get(nodeId);
      const config = parseJsonObject(row?.config_json);
      if (typeof config?.name === 'string' && config.name.trim()) return config.name.trim();
    } catch {
      /* nodes table may not exist in minimal unit-test databases */
    }
    return nodeId;
  }

  private liveNodeNames(): Map<string, string> {
    const names = new Map<string, string>();
    try {
      const rows = this.db.prepare('SELECT id, config_json FROM nodes').all();
      for (const row of rows) {
        const config = parseJsonObject(row.config_json);
        if (typeof config?.name === 'string' && config.name.trim()) {
          names.set(String(row.id), config.name.trim());
        }
      }
    } catch {
      /* nodes table may not exist in isolated test databases */
    }
    return names;
  }

  observe(sessionId: string, input: unknown, receivedAt = new Date().toISOString()): boolean {
    const parsed = dashboardUpdateSchema.safeParse(input);
    if (!parsed.success || !Number.isFinite(Date.parse(receivedAt))) return false;
    const update = parsed.data;
    if (!update.usage?.entries.length) return false;
    if (update.provider === 'claude' && isClaudeSyntheticModel(update.model)) return false;

    const row = this.db
      .prepare(
        `SELECT id,project_id,node_id,provider,native_session_id,agent_profile_json,request_json,node_snapshot_json
         FROM agent_sessions WHERE id=?`,
      )
      .get(sessionId);
    if (!row) return false;

    const sessionProvider = String(row.provider);
    const sessionNativeId = row.native_session_id ? String(row.native_session_id) : null;
    if (
      sessionProvider !== update.provider ||
      (sessionNativeId && update.native_session_id && sessionNativeId !== update.native_session_id)
    ) {
      return false;
    }

    const request = parseJsonObject(row.request_json);
    const profile = parseJsonObject(row.agent_profile_json);
    const projectId = String(row.project_id);
    const nodeId = String(row.node_id);
    const nodeName = this.resolveNodeName(nodeId, row.node_snapshot_json);
    const profileId =
      typeof profile?.profile_id === 'string'
        ? profile.profile_id
        : typeof request?.agent_profile_id === 'string'
          ? request.agent_profile_id
          : null;
    const fallbackModel =
      (typeof request?.model === 'string' && request.model.trim()) ||
      (typeof profile?.model === 'string' && profile.model.trim()) ||
      (typeof profile?.runtime?.model === 'string' && profile.runtime.model.trim()) ||
      null;
    const modelProvider =
      typeof profile?.runtime?.model_provider === 'string' && profile.runtime.model_provider.trim()
        ? profile.runtime.model_provider.trim()
        : null;

    const sourceTime = Date.parse(update.observed_at);
    const receiptTime = Date.parse(receivedAt);
    const observedAt =
      !Number.isFinite(sourceTime) || sourceTime > receiptTime || receiptTime - sourceTime > 300_000
        ? receivedAt
        : update.observed_at;

    const upsert = this.db.prepare(
      `INSERT INTO token_usage_entries(
        session_id, entry_key, project_id, node_id, node_name, provider, model_provider, model,
        agent_profile_id, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens,
        reasoning_tokens, total_tokens, calls, observed_at, recorded_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(session_id, entry_key) DO UPDATE SET
        model=excluded.model,
        node_name=excluded.node_name,
        input_tokens=excluded.input_tokens,
        cache_read_tokens=excluded.cache_read_tokens,
        cache_write_tokens=excluded.cache_write_tokens,
        output_tokens=excluded.output_tokens,
        reasoning_tokens=excluded.reasoning_tokens,
        total_tokens=excluded.total_tokens,
        calls=excluded.calls,
        observed_at=excluded.observed_at`,
    );

    let recorded = false;
    for (const entry of update.usage.entries) {
      const candidateModel = entry.model ?? update.model ?? fallbackModel ?? 'unknown';
      if (update.provider === 'claude' && isClaudeSyntheticModel(candidateModel)) continue;
      if (entry.total_tokens <= 0) continue;
      upsert.run(
        sessionId,
        entry.entry_key,
        projectId,
        nodeId,
        nodeName,
        update.provider,
        modelProvider,
        candidateModel.slice(0, 200),
        profileId,
        Math.round(entry.input_tokens),
        Math.round(entry.cache_read_tokens),
        Math.round(entry.cache_write_tokens),
        Math.round(entry.output_tokens),
        Math.round(entry.reasoning_tokens),
        Math.round(entry.total_tokens),
        entry.calls,
        observedAt,
        receivedAt,
      );
      recorded = true;
    }
    return recorded;
  }

  summary(input: UsageSummaryInput, now = Date.now()): UsageSummary {
    const toMs = input.to ? Date.parse(input.to) : now;
    const toIso = new Date(Number.isFinite(toMs) ? toMs : now).toISOString();
    const fromIso = input.from
      ? new Date(Date.parse(input.from)).toISOString()
      : input.range === 'all'
        ? null
        : new Date((Number.isFinite(toMs) ? toMs : now) - RANGE_MS[input.range]).toISOString();

    const baseClauses: string[] = ['observed_at <= ?'];
    const baseArgs: Array<string | number> = [toIso];
    if (fromIso) {
      baseClauses.push('observed_at >= ?');
      baseArgs.push(fromIso);
    }
    if (input.project_id) {
      baseClauses.push('project_id = ?');
      baseArgs.push(input.project_id);
    }

    const filterClauses = [...baseClauses];
    const filterArgs = [...baseArgs];
    if (input.provider) {
      filterClauses.push('provider = ?');
      filterArgs.push(input.provider);
    }
    if (input.model) {
      filterClauses.push('model = ?');
      filterArgs.push(input.model);
    }
    if (input.node_id) {
      filterClauses.push('node_id = ?');
      filterArgs.push(input.node_id);
    }

    const baseWhere = baseClauses.join(' AND ');
    const filterWhere = filterClauses.join(' AND ');
    const sumCols = `
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COALESCE(SUM(calls), 0) AS calls,
      COUNT(DISTINCT session_id) AS sessions
    `;

    const nodeNames = this.liveNodeNames();
    const displayNodeName = (nodeId: string, recordedName: string) =>
      nodeId === 'local' ? 'local' : (nodeNames.get(nodeId) ?? recordedName);

    const totalsRow = this.db
      .prepare(`SELECT ${sumCols} FROM token_usage_entries WHERE ${filterWhere}`)
      .get(...filterArgs) as Record<string, unknown> | undefined;

    const byProvider = this.db
      .prepare(
        `SELECT provider, ${sumCols}
         FROM token_usage_entries
         WHERE ${filterWhere}
         GROUP BY provider
         ORDER BY total_tokens DESC, provider ASC`,
      )
      .all(...filterArgs)
      .map((row) => ({
        provider: String(row.provider),
        ...toTotals(row as Record<string, unknown>),
      }));

    const byModel = this.db
      .prepare(
        `SELECT provider, model, ${sumCols}
         FROM token_usage_entries
         WHERE ${filterWhere}
         GROUP BY provider, model
         ORDER BY total_tokens DESC, provider ASC, model ASC
         LIMIT 100`,
      )
      .all(...filterArgs)
      .map((row) => ({
        provider: String(row.provider),
        model: String(row.model),
        ...toTotals(row as Record<string, unknown>),
      }));

    const byNode = this.db
      .prepare(
        `SELECT node_id, MAX(node_name) AS node_name, ${sumCols}
         FROM token_usage_entries
         WHERE ${filterWhere}
         GROUP BY node_id
         ORDER BY total_tokens DESC, node_id ASC`,
      )
      .all(...filterArgs)
      .map((row) => {
        const nodeId = String(row.node_id);
        return {
          node_id: nodeId,
          node_name: displayNodeName(nodeId, String(row.node_name ?? nodeId)),
          is_local: nodeId === 'local',
          ...toTotals(row as Record<string, unknown>),
        };
      });

    const breakdown = this.db
      .prepare(
        `SELECT provider, model, node_id, MAX(node_name) AS node_name,
                MAX(observed_at) AS last_used_at, ${sumCols}
         FROM token_usage_entries
         WHERE ${filterWhere}
         GROUP BY provider, model, node_id
         ORDER BY total_tokens DESC, last_used_at DESC
         LIMIT 200`,
      )
      .all(...filterArgs)
      .map((row) => {
        const nodeId = String(row.node_id);
        return {
          provider: String(row.provider),
          model: String(row.model),
          node_id: nodeId,
          node_name: displayNodeName(nodeId, String(row.node_name ?? nodeId)),
          is_local: nodeId === 'local',
          last_used_at: String(row.last_used_at),
          ...toTotals(row as Record<string, unknown>),
        };
      });

    const spanMs = fromIso ? Date.parse(toIso) - Date.parse(fromIso) : Infinity;
    const granularity: 'hour' | 'day' =
      input.range === '24h' || (Number.isFinite(spanMs) && spanMs <= 48 * 60 * 60 * 1000)
        ? 'hour'
        : 'day';
    const shiftMinutes = -input.tz_offset_minutes;
    const shiftModifier = `${shiftMinutes >= 0 ? '+' : ''}${shiftMinutes} minutes`;
    const format = granularity === 'hour' ? '%Y-%m-%d %H:00' : '%Y-%m-%d';

    const timeseries = this.db
      .prepare(
        `SELECT strftime('${format}', datetime(observed_at, ?)) AS bucket,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
                COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(SUM(calls), 0) AS calls
         FROM token_usage_entries
         WHERE ${filterWhere}
         GROUP BY bucket
         ORDER BY bucket ASC`,
      )
      .all(shiftModifier, ...filterArgs)
      .filter((row) => typeof row.bucket === 'string' && row.bucket.length > 0)
      .map((row) => ({
        bucket: String(row.bucket),
        input_tokens: num(row.input_tokens),
        cache_read_tokens: num(row.cache_read_tokens),
        cache_write_tokens: num(row.cache_write_tokens),
        output_tokens: num(row.output_tokens),
        total_tokens: num(row.total_tokens),
        calls: num(row.calls),
      }));

    const timeseriesByModel = this.db
      .prepare(
        `SELECT strftime('${format}', datetime(observed_at, ?)) AS bucket, provider, model,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
                COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(SUM(calls), 0) AS calls
         FROM token_usage_entries
         WHERE ${filterWhere}
         GROUP BY bucket, provider, model
         ORDER BY bucket ASC, total_tokens DESC`,
      )
      .all(shiftModifier, ...filterArgs)
      .filter((row) => typeof row.bucket === 'string' && row.bucket.length > 0)
      .map((row) => ({
        bucket: String(row.bucket),
        provider: String(row.provider),
        model: String(row.model),
        input_tokens: num(row.input_tokens),
        cache_read_tokens: num(row.cache_read_tokens),
        cache_write_tokens: num(row.cache_write_tokens),
        output_tokens: num(row.output_tokens),
        total_tokens: num(row.total_tokens),
        calls: num(row.calls),
      }));

    const facetProviders = this.db
      .prepare(
        `SELECT provider FROM token_usage_entries WHERE ${baseWhere}
         GROUP BY provider ORDER BY SUM(total_tokens) DESC, provider ASC`,
      )
      .all(...baseArgs)
      .map((row) => String(row.provider));

    const facetModels = this.db
      .prepare(
        `SELECT provider, model FROM token_usage_entries WHERE ${baseWhere}
         GROUP BY provider, model ORDER BY SUM(total_tokens) DESC, provider ASC, model ASC LIMIT 100`,
      )
      .all(...baseArgs)
      .map((row) => ({ provider: String(row.provider), model: String(row.model) }));

    const facetNodes = this.db
      .prepare(
        `SELECT node_id, MAX(node_name) AS node_name FROM token_usage_entries WHERE ${baseWhere}
         GROUP BY node_id ORDER BY SUM(total_tokens) DESC, node_id ASC`,
      )
      .all(...baseArgs)
      .map((row) => {
        const nodeId = String(row.node_id);
        return {
          node_id: nodeId,
          node_name: displayNodeName(nodeId, String(row.node_name ?? nodeId)),
          is_local: nodeId === 'local',
        };
      });

    return {
      schema_version: 1,
      range: input.range,
      granularity,
      from: fromIso,
      to: toIso,
      totals: toTotals(totalsRow),
      by_provider: byProvider,
      by_model: byModel,
      by_node: byNode,
      breakdown,
      timeseries,
      timeseries_by_model: timeseriesByModel,
      facets: {
        providers: facetProviders,
        models: facetModels,
        nodes: facetNodes,
      },
    };
  }
}
