import {
  buildPlanFromEvents,
  buildPlanStateFromEvents,
  computeTurnSeedPlans,
  isPlanFinished,
  isPlanItemSettled,
  planActiveItems,
  planUnresolvedBlockers,
  resolveConversationPlan,
  samePlan,
  seedSessionPlanBeforeTurn,
  type ConversationPlanTurnInput,
  type Plan,
  type PlanItem,
  type PlanScope,
  type PlanStatus,
  type ResolvedConversationPlan,
} from '../../contracts/src/plan.ts';
import type { StepEvent } from './lib-steps.ts';

/**
 * The agent's task checklist, read from the same session events as the steps:
 *  - Claude: `TaskCreate` / `TaskUpdate` / `TaskList` / `TaskGet` (session-scoped)
 *            and legacy `TodoWrite` (turn-scoped snapshot).
 *  - Antigravity: `update_steps` tool calls and ACP `session/update` (`sessionUpdate: 'plan'`).
 *  - Grok: ACP `session/update` (`sessionUpdate: 'plan'`).
 *  - Codex: `turn/plan/updated` notifications.
 * Subagent checklists stay with their subagent.
 */

export {
  computeTurnSeedPlans,
  isPlanFinished,
  isPlanItemSettled,
  planActiveItems,
  planUnresolvedBlockers,
  resolveConversationPlan,
  samePlan,
  seedSessionPlanBeforeTurn,
  type ConversationPlanTurnInput,
  type Plan,
  type PlanItem,
  type PlanScope,
  type PlanStatus,
  type ResolvedConversationPlan,
};

/** The latest plan of these events, or null when the agent wrote none (or cleared it). */
export function buildPlan(
  provider: string,
  events: StepEvent[],
  seedPlan?: Plan | null,
): Plan | null {
  return buildPlanFromEvents(provider, events, seedPlan);
}

/** Build both the latest plan and whether this turn explicitly emptied a session task list. */
export function buildPlanState(
  provider: string,
  events: StepEvent[],
  seedPlan?: Plan | null,
): { plan: Plan | null; clearedSession: boolean } {
  return buildPlanStateFromEvents(provider, events, seedPlan);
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

const PLAN_UI_PREF_LIMIT = 80;
export type PlanOpenPref = { open: boolean; whileLive: boolean };
const planOpenPrefs = new Map<string, PlanOpenPref>();
const planDismissedKeys = new Map<string, string>();

export function getPlanOpenPref(conversationId: string): PlanOpenPref | null {
  return planOpenPrefs.get(conversationId) ?? null;
}

export function setPlanOpenPref(conversationId: string, pref: PlanOpenPref | null): void {
  planOpenPrefs.delete(conversationId);
  if (pref === null) return;
  planOpenPrefs.set(conversationId, pref);
  if (planOpenPrefs.size > PLAN_UI_PREF_LIMIT) {
    const oldest = planOpenPrefs.keys().next().value;
    if (oldest !== undefined) planOpenPrefs.delete(oldest);
  }
}

export function getPlanDismissedKey(conversationId: string): string | null {
  return planDismissedKeys.get(conversationId) ?? null;
}

export function setPlanDismissedKey(conversationId: string, key: string | null): void {
  planDismissedKeys.delete(conversationId);
  if (!key) return;
  planDismissedKeys.set(conversationId, key);
  if (planDismissedKeys.size > PLAN_UI_PREF_LIMIT) {
    const oldest = planDismissedKeys.keys().next().value;
    if (oldest !== undefined) planDismissedKeys.delete(oldest);
  }
}

/** Stable snapshot fingerprint so dismissing an idle tray reappears on any subsequent update. */
export function planSignature(sessionId: string, plan: Plan): string {
  return (
    sessionId +
    ':' +
    plan.id +
    ':' +
    (plan.scope ?? 'turn') +
    ':' +
    plan.items
      .map((item) => `${item.key}=${item.status}:${item.text}:${item.blockedBy?.join(',') ?? ''}`)
      .join('|')
  );
}
