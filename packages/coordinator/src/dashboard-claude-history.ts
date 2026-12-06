import type { DatabaseSync } from 'node:sqlite';
import type { DashboardContext } from '../../contracts/src/dashboard.ts';
import { claudeInputTokens, isClaudeErrorMessage, isClaudeSyntheticModel } from '../../agent-host/src/dashboard-claude.ts';

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const parse = (value: unknown): any => {
  try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return undefined; }
};

/** Recover only the known synthetic-model projection bug, never rewrite native history. */
export function repairClaudeDashboardSnapshots(db: DatabaseSync): number {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_events'").get()) return 0;
  const damaged = db.prepare(`SELECT d.session_id,d.project_id,d.payload_json,s.native_session_id
    FROM dashboard_sessions d JOIN agent_sessions s ON s.id=d.session_id AND s.project_id=d.project_id
    WHERE s.provider='claude' AND json_valid(d.payload_json)
      AND json_extract(d.payload_json,'$.model')='<synthetic>' LIMIT 1024`).all();
  let repaired = 0;
  for (const row of damaged) {
    const state = parse(row.payload_json);
    if (!state || !isClaudeSyntheticModel(state.model)) continue;
    // Select numbers and identities only; messages, tool arguments and image bodies are not loaded.
    const events = db.prepare(`SELECT created_at,
      json_extract(payload_json,'$.native.type') AS type,
      json_extract(payload_json,'$.native.subtype') AS subtype,
      json_extract(payload_json,'$.native.session_id') AS native_id,
      json_extract(payload_json,'$.native.parent_tool_use_id') AS parent_id,
      json_extract(payload_json,'$.native.agent_id') AS agent_id,
      json_extract(payload_json,'$.native.error') AS error,
      json_extract(payload_json,'$.native.is_error') AS is_error,
      json_extract(payload_json,'$.native.message.error') AS message_error,
      json_extract(payload_json,'$.native.message.is_error') AS message_is_error,
      json_extract(payload_json,'$.native.message.isApiErrorMessage') AS message_api_error,
      json_extract(payload_json,'$.native.isApiErrorMessage') AS api_error,
      coalesce(json_extract(payload_json,'$.native.message.model'),json_extract(payload_json,'$.native.model')) AS model,
      json_extract(payload_json,'$.native.message.usage') AS usage,
      json_extract(payload_json,'$.native.modelUsage') AS model_usage
      FROM session_events WHERE session_id=? AND kind IN ('native.event','turn.finished') AND json_valid(payload_json)
        AND (json_extract(payload_json,'$.native.type') IN ('assistant','system','result')
          OR json_type(payload_json,'$.native.modelUsage')='object')
      ORDER BY seq DESC LIMIT 256`).all(row.session_id);
    let recovered: { model: string; value: DashboardContext; observed_at: string } | undefined;
    let currentModel: string | undefined;
    const capacities = new Map<string, number>();
    for (const event of events) {
      if (event.parent_id || event.agent_id || (event.native_id && row.native_session_id && event.native_id !== row.native_session_id)) continue;
      if (event.subtype === 'compact_boundary') break;
      const usageByModel = parse(event.model_usage);
      if (usageByModel && typeof usageByModel === 'object') {
        for (const [model, detail] of Object.entries(usageByModel) as Array<[string, any]>) {
          if (positive(detail?.contextWindow)) {
            if (!capacities.has(model)) capacities.set(model, detail.contextWindow);
            const base = model.endsWith('[1m]') ? model.slice(0, -4) : model;
            if (!capacities.has(base)) capacities.set(base, detail.contextWindow);
            if (typeof detail.canonicalModel === 'string') {
              if (!capacities.has(detail.canonicalModel)) capacities.set(detail.canonicalModel, detail.contextWindow);
              const canonicalBase = detail.canonicalModel.endsWith('[1m]') ? detail.canonicalModel.slice(0, -4) : detail.canonicalModel;
              if (!capacities.has(canonicalBase)) capacities.set(canonicalBase, detail.contextWindow);
            }
          }
        }
      }
      if (event.type !== 'assistant' && event.subtype !== 'init') continue;
      const model = event.model;
      if (typeof model !== 'string' || !model || isClaudeErrorMessage({ type: 'assistant', error: parse(event.error) ?? event.error,
        is_error: !!event.is_error, isApiErrorMessage: !!event.api_error,
        message: { model, error: parse(event.message_error) ?? event.message_error,
          is_error: !!event.message_is_error, isApiErrorMessage: !!event.message_api_error } })) continue;
      if (currentModel && currentModel !== model) break;
      currentModel = model;
      const used = claudeInputTokens(parse(event.usage));
      if (used === undefined || !Number.isFinite(Date.parse(String(event.created_at)))) continue;
      // A result's model-matched capacity is evidence; a damaged snapshot's capacity is not.
      const baseModel = model.endsWith('[1m]') ? model.slice(0, -4) : model;
      const capacity = capacities.get(model) ?? capacities.get(baseModel) ?? null;
      recovered = { model, observed_at: String(event.created_at), value: { used_tokens: used,
        window_tokens: capacity, used_percent: capacity === null ? null : Math.min(100, used / capacity * 100), quality: 'reported' } };
      break;
    }
    delete state.model;
    delete state.context;
    delete state.speed;
    if (recovered) {
      state.model = recovered.model;
      state.context = { value: recovered.value, observed_at: recovered.observed_at,
        received_at: recovered.observed_at, updated_at: recovered.observed_at, stale: true };
    }
    const now = new Date().toISOString();
    db.exec('SAVEPOINT dashboard_claude_projection_repair');
    try {
      const event = db.prepare('INSERT INTO dashboard_events(project_id,session_id,created_at) VALUES(?,?,?)').run(row.project_id,row.session_id,now);
      const changed = db.prepare('UPDATE dashboard_sessions SET payload_json=?,revision=?,updated_at=? WHERE session_id=? AND payload_json=?')
        .run(JSON.stringify(state), Number(event.lastInsertRowid), now, row.session_id, row.payload_json);
      db.exec('RELEASE dashboard_claude_projection_repair');
      repaired += Number(changed.changes);
    } catch (error) {
      db.exec('ROLLBACK TO dashboard_claude_projection_repair; RELEASE dashboard_claude_projection_repair');
      throw error;
    }
  }
  return repaired;
}
