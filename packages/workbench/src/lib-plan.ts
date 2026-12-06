import {
  buildPlanFromEvents,
  samePlan,
  type Plan,
  type PlanItem,
  type PlanStatus,
} from '../../contracts/src/plan.ts';
import type { StepEvent } from './lib-steps.ts';

/**
 * The agent's own checklist for a turn, read from the same session events as the steps:
 *  - Claude: `TodoWrite` tool_use blocks, each carrying the whole list.
 *  - Codex: `turn/plan/updated` notifications, each carrying the whole plan.
 *  - Antigravity: ACP `session/update` notifications with `sessionUpdate: 'plan'`, each carrying `entries`.
 * Every update replaces the previous one, so the turn shows a single card at the point the
 * plan was first written, kept current in place. Subagent plans stay with their subagent.
 */

export { samePlan, type Plan, type PlanItem, type PlanStatus };

/** The latest plan of these events, or null when the agent wrote none (or cleared it). */
export function buildPlan(provider: string, events: StepEvent[]): Plan | null {
  return buildPlanFromEvents(provider, events);
}

const PLAN_CACHE_LIMIT = 80;
const planCache = new Map<string, Plan | null>();

/** Read the cached plan for a session (`undefined` = cache miss, `null` = confirmed no/cleared plan). */
export function getCachedPlan(sessionId: string): Plan | null | undefined {
  return planCache.get(sessionId);
}

/** Store or refresh a session's cached plan with bounded LRU eviction. */
export function setCachedPlan(sessionId: string, plan: Plan | null): void {
  planCache.delete(sessionId);
  planCache.set(sessionId, plan);
  if (planCache.size > PLAN_CACHE_LIMIT) {
    const oldest = planCache.keys().next().value;
    if (oldest !== undefined) planCache.delete(oldest);
  }
}

export function clearPlanCache(): void {
  planCache.clear();
}
