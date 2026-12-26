/**
 * Shared execution plan contract and pure reducer used by coordinator projections,
 * conversation-level cross-turn folding, and workbench timeline/dock rendering.
 *
 * Supported native checklist protocols:
 *  - Claude: TaskCreate / TaskUpdate / TaskList / TaskGet (incremental, session-scoped)
 *            and legacy TodoWrite (whole-list snapshot, turn-scoped).
 *  - Antigravity: update_steps tool_call / tool_call_update (whole-list snapshot, 5 statuses)
 *                 and ACP session/update (sessionUpdate: 'plan').
 *  - MiniMax: todowrite tool_call / tool_call_update (whole-list snapshot, session-scoped,
 *             supports cancelled -> skipped) and ACP session/update (sessionUpdate: 'plan').
 *  - ZCode: TodoWrite / TodoRead tool_call / tool_call_update (whole-list snapshot, session-scoped)
 *           and ACP session/update (sessionUpdate: 'plan').
 *  - DSH (DeepSeek Harness): session.event todo/write (whole-list snapshot, turn-scoped).
 *  - Grok: ACP session/update (sessionUpdate: 'plan').
 *  - Codex: turn/plan/updated (whole-list snapshot with optional explanation).
 *
 * Subagent checklists stay with their subagent.
 */

export type PlanStatus = 'pending' | 'in_progress' | 'completed' | 'skipped' | 'failed';
export type PlanScope = 'session' | 'turn';

export type PlanItem = {
  key: string;
  /** Native task ID for incremental task tools (e.g. Claude TaskCreate/TaskUpdate). */
  taskId?: string;
  text: string;
  activeText?: string;
  status: PlanStatus;
  /** Native task IDs currently blocking this item (Claude Task* blockedBy). */
  blockedBy?: string[];
};

export type PlanItemInput = {
  /** Preserved for in-flight provisional creates (`pending:*`) across projection rehydration. */
  provisionalKey?: string;
  taskId?: string;
  text: string;
  activeText?: string;
  status: PlanStatus;
  blockedBy?: string[];
};

export type PlanMutation =
  | {
      op: 'create';
      taskId?: string;
      text: string;
      activeText?: string;
      status?: PlanStatus;
      blockedBy?: string[];
    }
  | {
      op: 'update';
      taskId: string;
      text?: string;
      activeText?: string;
      status?: PlanStatus;
      addBlockedBy?: string[];
      blockedBy?: string[];
    }
  | {
      op: 'delete';
      taskId: string;
    }
  | {
      op: 'sync';
      items: PlanItemInput[];
    };

export type Plan = {
  id: string;
  /** Event sequence of the first plan update in this turn. */
  sequence: number;
  items: PlanItem[];
  explanation?: string;
  /**
   * 'session': persistent cross-turn task list (Claude TaskCreate/TaskUpdate/TaskList).
   * 'turn': per-request step checklist (Antigravity update_steps, Codex turn/plan/updated, TodoWrite).
   * Absent on legacy snapshots (treated as 'turn').
   */
  scope?: PlanScope;
  /** Incremental mutations applied during this turn, enabling lossless cross-turn folding. */
  mutations?: PlanMutation[];
};

export interface PlanPendingCreate {
  text: string;
  activeText?: string;
  provisionalKey: string;
}

export interface PlanPendingUpdate {
  taskId: string;
  prevItem: PlanItem | null;
  prevIndex: number;
  prevBlockedByMap?: Record<string, string[]>;
  mutationIndex: number;
}

/** Serializable per-turn reducer state persisted inside AssistantOutputProjection. */
export interface PlanReducerState {
  plan: Plan | null;
  pendingCreates?: Record<string, PlanPendingCreate>;
  pendingUpdates?: Record<string, PlanPendingUpdate>;
  pendingReads?: Record<string, 'TaskList' | 'TaskGet'>;
  /** Tracks ACP checklist toolCallId -> toolName when subsequent tool_call_update omits name/title. */
  acpChecklistCalls?: Record<string, string>;
}

export interface ConversationPlanTurnInput {
  id: string;
  sessionId?: string | null;
  contextReset?: boolean;
  plan?: Plan | null;
  /** Session-scoped plan carried across a pagination or sliding-window boundary into this turn. */
  carriedSessionPlan?: Plan | null;
  active?: boolean;
  interrupted?: boolean;
  swarmId?: string | null;
  swarmPhase?: 'dispatch' | 'report' | null;
}

export interface ResolvedConversationPlan {
  sessionId: string;
  plan: Plan;
  live: boolean;
  interrupted: boolean;
}

/** Single source of truth for Claude checklist tools (Task* + legacy TodoWrite). */
export const CLAUDE_CHECKLIST_TOOLS = [
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
] as const;

const CLAUDE_CHECKLIST_TOOL_SET: ReadonlySet<string> = new Set(CLAUDE_CHECKLIST_TOOLS);

export function isClaudeChecklistTool(name: unknown): boolean {
  return typeof name === 'string' && CLAUDE_CHECKLIST_TOOL_SET.has(name);
}

export function isAntigravityChecklistTool(name: unknown): boolean {
  return name === 'update_steps' || name === 'Run update_steps';
}

export function isMinimaxChecklistTool(name: unknown): boolean {
  return typeof name === 'string' && name.trim().toLowerCase() === 'todowrite';
}

export function isZcodeChecklistTool(name: unknown): boolean {
  return name === 'TodoWrite' || name === 'TodoRead';
}

export function isDshChecklistTool(name: unknown): boolean {
  return name === 'todo_write';
}

/** Single source of truth for provider-native checklist tools (no file/shell/network side effects). */
export function isNativeChecklistTool(provider: string, name: unknown): boolean {
  if (provider === 'claude') return isClaudeChecklistTool(name);
  if (provider === 'antigravity') return isAntigravityChecklistTool(name);
  if (provider === 'minimax') return isMinimaxChecklistTool(name);
  if (provider === 'zcode') return isZcodeChecklistTool(name);
  if (provider === 'dsh') return isDshChecklistTool(name);
  return false;
}

const SESSION_PLAN_PROVIDERS: ReadonlySet<string> = new Set(['claude', 'minimax', 'zcode']);

/** Providers whose native checklist can persist across turns (`scope: 'session'`). */
export function isSessionPlanProvider(provider: string): boolean {
  return SESSION_PLAN_PROVIDERS.has(provider);
}

const MAX_PLAN_ITEMS = 500;
const MAX_PLAN_MUTATIONS = 500;
const MAX_PLAN_TEXT_LENGTH = 8192;
const MAX_TASK_ID_LENGTH = 128;

type Rec = Record<string, any>;
const isRec = (value: unknown): value is Rec =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const str = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > MAX_PLAN_TEXT_LENGTH ? trimmed.slice(0, MAX_PLAN_TEXT_LENGTH) : trimmed;
};

const strId = (value: unknown): string => {
  const raw =
    typeof value === 'string'
      ? value.trim()
      : typeof value === 'number' && Number.isFinite(value)
        ? String(value)
        : '';
  return raw.length > MAX_TASK_ID_LENGTH ? raw.slice(0, MAX_TASK_ID_LENGTH) : raw;
};

const strIdList = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const id = strId(entry);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 64) break;
  }
  return out;
};

export function parseStatus(value: unknown): PlanStatus {
  if (value === 'completed' || value === 'done') return 'completed';
  if (value === 'in_progress' || value === 'inProgress') return 'in_progress';
  if (value === 'skipped' || value === 'cancelled' || value === 'canceled') return 'skipped';
  if (value === 'failed') return 'failed';
  return 'pending';
}

export function isPlanItemSettled(status: PlanStatus): boolean {
  return status === 'completed' || status === 'skipped';
}

export function isPlanFinished(plan: Plan): boolean {
  return plan.items.length > 0 && plan.items.every((item) => isPlanItemSettled(item.status));
}

export function planActiveItems(plan: Plan): PlanItem[] {
  return plan.items.filter((item) => item.status === 'in_progress');
}

/** Return blocker task IDs that are still open (neither completed nor skipped) in this plan. */
export function planUnresolvedBlockers(plan: Plan, item: PlanItem): string[] {
  if (!item.blockedBy?.length) return [];
  const byTaskId = new Map<string, PlanStatus>();
  for (const entry of plan.items) {
    if (entry.taskId) byTaskId.set(entry.taskId, entry.status);
  }
  return item.blockedBy.filter((blockerId) => {
    const status = byTaskId.get(blockerId);
    return status === undefined || !isPlanItemSettled(status);
  });
}

function sameStringArray(a?: readonly string[], b?: readonly string[]): boolean {
  const la = a?.length ?? 0;
  const lb = b?.length ?? 0;
  if (la !== lb) return false;
  for (let i = 0; i < la; i++) {
    if (a![i] !== b![i]) return false;
  }
  return true;
}

function mergeUniqueIds(existing: readonly string[] | undefined, added: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of existing ?? []) {
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of added) {
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Keys follow taskId when present, otherwise provisionalKey or text, so rows keep stable identity. */
function normalizeItems(list: ReadonlyArray<PlanItemInput>): PlanItem[] {
  const seen = new Map<string, number>();
  const result: PlanItem[] = [];
  for (const item of list) {
    if (!item.text) continue;
    const baseKey = item.taskId
      ? `task:${item.taskId}`
      : item.provisionalKey?.startsWith('pending:')
        ? item.provisionalKey
        : item.text;
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    const key = count ? `${baseKey}#${count}` : baseKey;
    const blockedBy = item.blockedBy?.length ? mergeUniqueIds(undefined, item.blockedBy) : undefined;
    result.push({
      key,
      ...(item.taskId ? { taskId: item.taskId } : {}),
      text: item.text,
      ...(item.activeText ? { activeText: item.activeText } : {}),
      status: item.status,
      ...(blockedBy?.length ? { blockedBy } : {}),
    });
    if (result.length >= MAX_PLAN_ITEMS) break;
  }
  return result;
}

function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((entry) => (isRec(entry) && typeof entry.text === 'string' ? entry.text : ''))
    .filter(Boolean)
    .join('\n');
}

function clonePlanItem(item: PlanItem): PlanItem {
  return {
    ...item,
    ...(item.blockedBy?.length ? { blockedBy: [...item.blockedBy] } : {}),
  };
}

function clonePlan(plan: Plan): Plan {
  return {
    id: plan.id,
    sequence: plan.sequence,
    items: plan.items.map(clonePlanItem),
    ...(plan.explanation ? { explanation: plan.explanation } : {}),
    ...(plan.scope ? { scope: plan.scope } : {}),
    ...(plan.mutations?.length ? { mutations: plan.mutations.map((m) => structuredClone(m)) } : {}),
  };
}

function pushMutation(
  plan: Plan,
  mutation: PlanMutation,
  pendingUpdates?: Record<string, PlanPendingUpdate>,
): number {
  plan.mutations ??= [];
  if (plan.mutations.length >= MAX_PLAN_MUTATIONS) {
    const keep = MAX_PLAN_MUTATIONS - 1;
    const dropped = plan.mutations.length - keep;
    plan.mutations = plan.mutations.slice(-keep);
    if (pendingUpdates && dropped > 0) {
      for (const pending of Object.values(pendingUpdates)) {
        pending.mutationIndex = pending.mutationIndex >= dropped ? pending.mutationIndex - dropped : -1;
      }
    }
  }
  plan.mutations.push(mutation);
  return plan.mutations.length - 1;
}

function ensureSessionPlan(current: Plan | null, sequence: number): Plan {
  if (current && current.scope === 'session') return current;
  return {
    id: current?.id ?? 'plan:' + sequence,
    sequence: current ? current.sequence : sequence,
    items: [],
    scope: 'session',
    mutations: [],
  };
}

function applySingleMutationToItems(items: PlanItem[], mutation: PlanMutation): PlanItem[] {
  if (mutation.op === 'create') {
    const taskId = mutation.taskId;
    const nextItem: PlanItem = {
      key: taskId ? `task:${taskId}` : mutation.text,
      ...(taskId ? { taskId } : {}),
      text: mutation.text,
      ...(mutation.activeText ? { activeText: mutation.activeText } : {}),
      status: mutation.status ?? 'pending',
      ...(mutation.blockedBy?.length ? { blockedBy: [...mutation.blockedBy] } : {}),
    };
    if (taskId) {
      const idx = items.findIndex((item) => item.taskId === taskId);
      if (idx >= 0) {
        items[idx] = { ...items[idx]!, ...nextItem };
        return items;
      }
    }
    if (items.length < MAX_PLAN_ITEMS) items.push(nextItem);
    return items;
  }
  if (mutation.op === 'update') {
    const idx = items.findIndex((item) => item.taskId === mutation.taskId);
    if (idx < 0) return items;
    const prev = items[idx]!;
    const nextBlockedBy =
      mutation.blockedBy !== undefined
        ? mutation.blockedBy
        : mutation.addBlockedBy?.length
          ? mergeUniqueIds(prev.blockedBy, mutation.addBlockedBy)
          : prev.blockedBy;
    const updated: PlanItem = {
      ...prev,
      ...(mutation.text ? { text: mutation.text } : {}),
      ...(mutation.activeText ? { activeText: mutation.activeText } : {}),
      ...(mutation.status ? { status: mutation.status } : {}),
    };
    if (nextBlockedBy?.length) updated.blockedBy = [...nextBlockedBy];
    else delete updated.blockedBy;
    items[idx] = updated;
    return items;
  }
  if (mutation.op === 'delete') {
    const next: PlanItem[] = [];
    for (const item of items) {
      if (item.taskId === mutation.taskId) continue;
      if (item.blockedBy?.includes(mutation.taskId)) {
        const filtered = item.blockedBy.filter((id) => id !== mutation.taskId);
        const copy: PlanItem = { ...item };
        if (filtered.length) copy.blockedBy = filtered;
        else delete copy.blockedBy;
        next.push(copy);
      } else {
        next.push(item);
      }
    }
    return next;
  }
  if (mutation.op === 'sync') {
    const activeByTaskId = new Map<string, string>();
    for (const item of items) {
      if (item.taskId && item.activeText) activeByTaskId.set(item.taskId, item.activeText);
    }
    const merged = mutation.items.map((entry) => {
      const activeText = entry.activeText || (entry.taskId ? activeByTaskId.get(entry.taskId) : undefined);
      return {
        ...entry,
        ...(activeText ? { activeText } : {}),
      };
    });
    return normalizeItems(merged);
  }
  return items;
}

/**
 * Extract a whole-list plan snapshot from a single provider native event.
 * Kept exported for direct callers; incremental Claude Task* events are handled by `reducePlanEvent`.
 */
export function extractPlanUpdate(
  provider: string,
  native: unknown,
  knownAcpToolName?: string,
): Omit<Plan, 'id' | 'sequence'> | undefined {
  if (!isRec(native)) return undefined;
  if (isRec(native.crossnode) && native.crossnode.replay === true) return undefined;

  if (provider === 'claude' && native.type === 'assistant' && !native.parent_tool_use_id) {
    const content: unknown[] = Array.isArray(native.message?.content) ? native.message.content : [];
    const block = content.findLast(
      (entry): entry is Rec =>
        isRec(entry) &&
        entry.type === 'tool_use' &&
        entry.name === 'TodoWrite' &&
        Array.isArray(entry.input?.todos),
    );
    if (!block) return undefined;
    return {
      items: normalizeItems(
        block.input.todos.filter(isRec).map((todo: Rec) => {
          const activeText = str(todo.activeForm);
          return {
            text: str(todo.content),
            ...(activeText ? { activeText } : {}),
            status: parseStatus(todo.status),
          };
        }),
      ),
    };
  }
  if (provider === 'codex' && native.method === 'turn/plan/updated' && Array.isArray(native.params?.plan)) {
    const explanation = str(native.params.explanation);
    return {
      items: normalizeItems(
        native.params.plan
          .filter(isRec)
          .map((step: Rec) => ({ text: str(step.step), status: parseStatus(step.status) })),
      ),
      ...(explanation ? { explanation } : {}),
    };
  }
  if (provider === 'dsh' && native.method === 'session.event' && isRec(native.params?.event)) {
    const event = native.params.event;
    if (event.type === 'todo/write' && isRec(event.data) && Array.isArray(event.data.todos)) {
      return {
        scope: 'turn',
        items: normalizeItems(
          event.data.todos
            .filter(isRec)
            .map((todo: Rec) => ({ text: str(todo.content), status: parseStatus(todo.status) })),
        ),
      };
    }
    return undefined;
  }
  if (
    (provider === 'antigravity' || provider === 'grok' || provider === 'minimax' || provider === 'zcode') &&
    native.method === 'session/update' &&
    isRec(native.params?.update)
  ) {
    const update = native.params.update;
    if (isSubagentAcpUpdate(update)) return undefined;
    if (update.sessionUpdate === 'plan' && Array.isArray(update.entries)) {
      return {
        items: normalizeItems(
          update.entries
            .filter(isRec)
            .map((entry: Rec) => ({ text: str(entry.content), status: parseStatus(entry.status) })),
        ),
      };
    }
    if (
      (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
      update.status !== 'failed' &&
      update.isError !== true
    ) {
      const toolName = str(update.name) || str(update.title) || str(knownAcpToolName);
      if (provider === 'antigravity' && isAntigravityChecklistTool(toolName)) {
        const rawSteps = Array.isArray(update.rawInput?.steps)
          ? update.rawInput.steps
          : Array.isArray(update.args?.steps)
            ? update.args.steps
            : null;
        if (rawSteps !== null) {
          return {
            items: normalizeItems(
              rawSteps.filter(isRec).map((step: Rec) => ({
                text: str(step.title) || str(step.content) || str(step.step),
                status: parseStatus(step.status),
              })),
            ),
          };
        }
      }
      if (provider === 'minimax' && isMinimaxChecklistTool(toolName)) {
        const rawTodos = extractTodosList(update.rawInput) ?? extractTodosList(update.args);
        if (rawTodos !== null) {
          const itemInputs = rawTodos
            .filter(isRec)
            .map((todo: Rec): PlanItemInput => ({
              text: str(todo.content) || str(todo.title) || str(todo.step),
              status: parseStatus(todo.status),
            }))
            .filter((item) => Boolean(item.text))
            .slice(0, MAX_PLAN_ITEMS);
          return {
            scope: 'session',
            items: normalizeItems(itemInputs),
            mutations: [{ op: 'sync', items: itemInputs }],
          };
        }
      }
      if (provider === 'zcode' && isZcodeChecklistTool(toolName)) {
        const isRead = toolName === 'TodoRead';
        const rawTodos = isRead
          ? update.status === 'completed'
            ? extractTodosList(update.rawOutput)
            : null
          : extractTodosList(update.rawInput) ??
            extractTodosList(update.args) ??
            (update.status === 'completed' ? extractTodosList(update.rawOutput) : null);
        if (rawTodos !== null && (!isRead || rawTodos.length > 0)) {
          const itemInputs = rawTodos
            .filter(isRec)
            .map((todo: Rec): PlanItemInput => {
              const taskId = strId(todo.id);
              const activeText = str(todo.activeForm);
              return {
                ...(taskId ? { taskId } : {}),
                text:
                  str(todo.content) ||
                  str(todo.step) ||
                  str(todo.title) ||
                  str(todo.text) ||
                  activeText,
                ...(activeText ? { activeText } : {}),
                status: parseStatus(todo.status),
              };
            })
            .filter((item) => Boolean(item.text))
            .slice(0, MAX_PLAN_ITEMS);
          return {
            scope: 'session',
            items: normalizeItems(itemInputs),
            mutations: [{ op: 'sync', items: itemInputs }],
          };
        }
      }
    }
  }
  return undefined;
}

function isSubagentAcpUpdate(update: Rec): boolean {
  if (update.source === 'subagent') return true;
  if (str(update.parentToolCallId) || str(update.parentToolUseId)) return true;
  if (isRec(update._meta) && isRec(update._meta.claudeCode) && str(update._meta.claudeCode.parentToolUseId)) {
    return true;
  }
  return false;
}

function extractTodosList(value: unknown): unknown[] | null {
  if (isRec(value)) {
    if (Array.isArray(value.todos)) return value.todos;
    if (typeof value.content === 'string') return extractTodosList(value.content);
    if (isRec(value.result) && Array.isArray(value.result.todos)) return value.result.todos;
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{') || trimmed.length > 262_144) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (isRec(parsed) && Array.isArray(parsed.todos)) return parsed.todos;
    } catch {
      return null;
    }
  }
  return null;
}

export function applyPlanUpdate(
  current: Plan | null | undefined,
  sequence: number,
  update: Omit<Plan, 'id' | 'sequence'>,
): Plan {
  const firstSequence = current ? current.sequence : sequence;
  return {
    id: current?.id ?? 'plan:' + firstSequence,
    sequence: firstSequence,
    items: update.items,
    ...(update.explanation ? { explanation: update.explanation } : {}),
    ...(update.scope ? { scope: update.scope } : {}),
    ...(update.mutations?.length ? { mutations: update.mutations } : {}),
  };
}

/**
 * Pure incremental + snapshot plan reducer.
 * Handles whole-list snapshots (TodoWrite, Codex, Antigravity update_steps / ACP plan) AND
 * incremental session-scoped Claude TaskCreate / TaskUpdate / TaskList / TaskGet streams.
 */
export function reducePlanEvent(
  current: PlanReducerState | undefined,
  provider: string,
  sequence: number,
  native: unknown,
): PlanReducerState {
  const state: PlanReducerState = current
    ? {
        plan: current.plan ? clonePlan(current.plan) : null,
        ...(current.pendingCreates ? { pendingCreates: { ...current.pendingCreates } } : {}),
        ...(current.pendingUpdates ? { pendingUpdates: { ...current.pendingUpdates } } : {}),
        ...(current.pendingReads ? { pendingReads: { ...current.pendingReads } } : {}),
        ...(current.acpChecklistCalls ? { acpChecklistCalls: { ...current.acpChecklistCalls } } : {}),
      }
    : { plan: null };

  if (!isRec(native)) return state;
  if (isRec(native.crossnode) && native.crossnode.replay === true) return state;

  let knownAcpToolName: string | undefined;
  if (
    (provider === 'antigravity' || provider === 'minimax' || provider === 'zcode') &&
    native.method === 'session/update' &&
    isRec(native.params?.update)
  ) {
    const update = native.params.update;
    if (
      !isSubagentAcpUpdate(update) &&
      (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
    ) {
      const callId = strId(update.toolCallId);
      const declared = str(update.name) || str(update.title);
      if (callId && declared && isNativeChecklistTool(provider, declared)) {
        state.acpChecklistCalls ??= {};
        if (Object.keys(state.acpChecklistCalls).length < 128) {
          state.acpChecklistCalls[callId] = declared;
        }
        knownAcpToolName = declared;
      } else if (callId && state.acpChecklistCalls?.[callId]) {
        knownAcpToolName = state.acpChecklistCalls[callId];
      }
    }
  }

  // 1. Whole-list snapshots (TodoWrite, Codex turn/plan/updated, DSH todo/write, Antigravity/MiniMax/ZCode/Grok ACP).
  const snapshot = extractPlanUpdate(provider, native, knownAcpToolName);
  if (snapshot) {
    state.plan = applyPlanUpdate(state.plan, sequence, snapshot);
    delete state.pendingCreates;
    delete state.pendingUpdates;
    delete state.pendingReads;
    return state;
  }

  // 2. Claude incremental session task tools (TaskCreate / TaskUpdate / TaskList / TaskGet).
  if (provider !== 'claude' || native.parent_tool_use_id) return state;

  if (native.type === 'assistant' && Array.isArray(native.message?.content)) {
    for (const block of native.message.content) {
      if (!isRec(block) || block.type !== 'tool_use') continue;
      const name = str(block.name);
      const callId = str(block.id);

      if (name === 'TaskCreate' && isRec(block.input)) {
        const text = str(block.input.subject);
        if (!text) continue;
        const activeText = str(block.input.activeForm) || undefined;
        const plan = ensureSessionPlan(state.plan, sequence);
        state.plan = plan;
        const provisionalKey = callId ? `pending:${callId}` : `pending:${sequence}:${plan.items.length}`;
        if (plan.items.length < MAX_PLAN_ITEMS) {
          plan.items.push({
            key: provisionalKey,
            text,
            ...(activeText ? { activeText } : {}),
            status: 'pending',
          });
        }
        if (callId) {
          state.pendingCreates ??= {};
          state.pendingCreates[callId] = {
            text,
            ...(activeText ? { activeText } : {}),
            provisionalKey,
          };
        } else {
          pushMutation(
            plan,
            {
              op: 'create',
              text,
              ...(activeText ? { activeText } : {}),
              status: 'pending',
            },
            state.pendingUpdates,
          );
        }
        continue;
      }

      if (name === 'TaskUpdate' && isRec(block.input)) {
        const taskId = strId(block.input.taskId);
        if (!taskId) continue;
        const rawStatus = str(block.input.status);
        const text = str(block.input.subject) || undefined;
        const activeText = str(block.input.activeForm) || undefined;
        const addBlockedBy = strIdList(block.input.addBlockedBy);
        const blockedBy = Array.isArray(block.input.blockedBy)
          ? strIdList(block.input.blockedBy)
          : undefined;
        const plan = ensureSessionPlan(state.plan, sequence);
        state.plan = plan;

        const prevIndex = plan.items.findIndex((item) => item.taskId === taskId);
        const prevItem = prevIndex >= 0 ? clonePlanItem(plan.items[prevIndex]!) : null;
        let prevBlockedByMap: Record<string, string[]> | undefined;
        let mutation: PlanMutation;

        if (rawStatus === 'deleted') {
          prevBlockedByMap = {};
          for (const item of plan.items) {
            if (item.taskId && item.blockedBy?.includes(taskId)) {
              prevBlockedByMap[item.taskId] = [...item.blockedBy];
            }
          }
          mutation = { op: 'delete', taskId };
        } else {
          const status = rawStatus ? parseStatus(rawStatus) : undefined;
          mutation = {
            op: 'update',
            taskId,
            ...(text ? { text } : {}),
            ...(activeText ? { activeText } : {}),
            ...(status ? { status } : {}),
            ...(addBlockedBy.length ? { addBlockedBy } : {}),
            ...(blockedBy !== undefined ? { blockedBy } : {}),
          };
        }

        plan.items = applySingleMutationToItems(plan.items, mutation);
        const mutationIndex = pushMutation(plan, mutation, state.pendingUpdates);

        if (callId) {
          state.pendingUpdates ??= {};
          state.pendingUpdates[callId] = {
            taskId,
            prevItem,
            prevIndex,
            ...(prevBlockedByMap && Object.keys(prevBlockedByMap).length ? { prevBlockedByMap } : {}),
            mutationIndex,
          };
        }
        continue;
      }

      if ((name === 'TaskList' || name === 'TaskGet') && callId) {
        state.pendingReads ??= {};
        state.pendingReads[callId] = name;
      }
    }
    return state;
  }

  if (native.type === 'user' && Array.isArray(native.message?.content)) {
    const toolResultBlocks = native.message.content.filter(
      (entry: unknown): entry is Rec => isRec(entry) && entry.type === 'tool_result',
    );
    const singleResult = toolResultBlocks.length === 1;
    const topResult = isRec(native.tool_use_result) ? native.tool_use_result : null;

    for (const block of toolResultBlocks) {
      const toolUseId = str(block.tool_use_id);
      if (!toolUseId) continue;
      const isError = block.is_error === true;
      const structured = singleResult ? topResult : null;

      if (state.pendingCreates?.[toolUseId]) {
        const pending = state.pendingCreates[toolUseId]!;
        delete state.pendingCreates[toolUseId];
        if (!Object.keys(state.pendingCreates).length) delete state.pendingCreates;

        const plan = state.plan;
        if (!plan) continue;

        if (isError) {
          plan.items = plan.items.filter((item) => item.key !== pending.provisionalKey);
          continue;
        }

        let taskId = structured && isRec(structured.task) ? strId(structured.task.id) : '';
        if (!taskId) {
          const textOut = extractToolResultText(block.content);
          const match = /Task\s+#([^\s:]+)\s+created/i.exec(textOut);
          if (match?.[1]) taskId = strId(match[1]);
        }
        const subject =
          (structured && isRec(structured.task) ? str(structured.task.subject) : '') || pending.text;
        const provisionalIdx = plan.items.findIndex((item) => item.key === pending.provisionalKey);
        const finalKey = taskId ? `task:${taskId}` : pending.provisionalKey;

        if (taskId) {
          const existingIdx = plan.items.findIndex(
            (item, idx) => idx !== provisionalIdx && item.taskId === taskId,
          );
          if (existingIdx >= 0 && provisionalIdx >= 0) {
            plan.items.splice(existingIdx, 1);
          }
        }
        const targetIdx = plan.items.findIndex((item) => item.key === pending.provisionalKey);
        const committed: PlanItem = {
          key: finalKey,
          ...(taskId ? { taskId } : {}),
          text: subject,
          ...(pending.activeText ? { activeText: pending.activeText } : {}),
          status: 'pending',
        };
        if (targetIdx >= 0) {
          plan.items[targetIdx] = committed;
        } else if (plan.items.length < MAX_PLAN_ITEMS) {
          plan.items.push(committed);
        }

        pushMutation(
          plan,
          {
            op: 'create',
            ...(taskId ? { taskId } : {}),
            text: subject,
            ...(pending.activeText ? { activeText: pending.activeText } : {}),
            status: 'pending',
          },
          state.pendingUpdates,
        );
        continue;
      }

      if (state.pendingUpdates?.[toolUseId]) {
        const pending = state.pendingUpdates[toolUseId]!;
        delete state.pendingUpdates[toolUseId];
        if (!Object.keys(state.pendingUpdates).length) delete state.pendingUpdates;

        const failed = isError || (structured !== null && structured.success === false);
        const plan = state.plan;
        if (failed && plan) {
          if (pending.prevItem) {
            const currentIdx = plan.items.findIndex((item) => item.taskId === pending.taskId);
            if (currentIdx >= 0) {
              plan.items[currentIdx] = clonePlanItem(pending.prevItem);
            } else {
              const insertAt = Math.min(Math.max(0, pending.prevIndex), plan.items.length);
              plan.items.splice(insertAt, 0, clonePlanItem(pending.prevItem));
            }
          }
          if (pending.prevBlockedByMap) {
            for (const item of plan.items) {
              if (item.taskId && pending.prevBlockedByMap[item.taskId]) {
                item.blockedBy = [...pending.prevBlockedByMap[item.taskId]!];
              }
            }
          }
          if (plan.mutations && pending.mutationIndex >= 0 && pending.mutationIndex < plan.mutations.length) {
            const removedIdx = pending.mutationIndex;
            plan.mutations.splice(removedIdx, 1);
            if (state.pendingUpdates) {
              for (const other of Object.values(state.pendingUpdates)) {
                if (other.mutationIndex > removedIdx) other.mutationIndex -= 1;
              }
            }
          }
        }
        continue;
      }

      if (state.pendingReads?.[toolUseId]) {
        const readKind = state.pendingReads[toolUseId]!;
        delete state.pendingReads[toolUseId];
        if (!Object.keys(state.pendingReads).length) delete state.pendingReads;
        if (isError || !structured) continue;

        if (readKind === 'TaskList' && Array.isArray(structured.tasks)) {
          const plan = ensureSessionPlan(state.plan, sequence);
          state.plan = plan;
          const pendingKeys = new Set(
            Object.values(state.pendingCreates ?? {}).map((entry) => entry.provisionalKey),
          );
          const inFlightCreates = plan.items.filter((item) => pendingKeys.has(item.key));

          const syncedInputs: PlanItemInput[] = [];
          for (const entry of structured.tasks) {
            if (!isRec(entry)) continue;
            const taskId = strId(entry.id);
            const text = str(entry.subject);
            if (!text) continue;
            const blockedBy = strIdList(entry.blockedBy);
            syncedInputs.push({
              ...(taskId ? { taskId } : {}),
              text,
              status: parseStatus(entry.status),
              ...(blockedBy.length ? { blockedBy } : {}),
            });
          }

          const syncMutation: PlanMutation = { op: 'sync', items: syncedInputs };
          const reconciled = applySingleMutationToItems(plan.items, syncMutation);
          for (const inflight of inFlightCreates) {
            if (reconciled.length < MAX_PLAN_ITEMS) reconciled.push(inflight);
          }
          plan.items = reconciled;
          pushMutation(plan, syncMutation, state.pendingUpdates);
          continue;
        }

        if (readKind === 'TaskGet' && isRec(structured.task)) {
          const taskId = strId(structured.task.id);
          const text = str(structured.task.subject);
          if (!taskId || !text) continue;
          const plan = ensureSessionPlan(state.plan, sequence);
          state.plan = plan;
          const blockedBy = strIdList(structured.task.blockedBy);
          const getMutation: PlanMutation = {
            op: 'update',
            taskId,
            text,
            status: parseStatus(structured.task.status),
            blockedBy,
          };
          plan.items = applySingleMutationToItems(plan.items, getMutation);
          pushMutation(plan, getMutation, state.pendingUpdates);
        }
      }
    }
  }

  return state;
}

/** Validate a persisted/cached PlanMutation before rehydrating. */
function sanitizePlanMutation(value: unknown): PlanMutation | null {
  if (!isRec(value)) return null;
  if (value.op === 'create') {
    const text = str(value.text);
    if (!text) return null;
    const taskId = strId(value.taskId);
    const activeText = str(value.activeText);
    const blockedBy = strIdList(value.blockedBy);
    return {
      op: 'create',
      ...(taskId ? { taskId } : {}),
      text,
      ...(activeText ? { activeText } : {}),
      ...(value.status ? { status: parseStatus(value.status) } : {}),
      ...(blockedBy.length ? { blockedBy } : {}),
    };
  }
  if (value.op === 'update') {
    const taskId = strId(value.taskId);
    if (!taskId) return null;
    const text = str(value.text);
    const activeText = str(value.activeText);
    const addBlockedBy = strIdList(value.addBlockedBy);
    const blockedBy = value.blockedBy !== undefined ? strIdList(value.blockedBy) : undefined;
    return {
      op: 'update',
      taskId,
      ...(text ? { text } : {}),
      ...(activeText ? { activeText } : {}),
      ...(value.status ? { status: parseStatus(value.status) } : {}),
      ...(addBlockedBy.length ? { addBlockedBy } : {}),
      ...(blockedBy !== undefined ? { blockedBy } : {}),
    };
  }
  if (value.op === 'delete') {
    const taskId = strId(value.taskId);
    return taskId ? { op: 'delete', taskId } : null;
  }
  if (value.op === 'sync' && Array.isArray(value.items)) {
    const items: PlanItemInput[] = [];
    for (const entry of value.items) {
      if (!isRec(entry)) continue;
      const text = str(entry.text);
      if (!text) continue;
      const taskId = strId(entry.taskId);
      const activeText = str(entry.activeText);
      const blockedBy = strIdList(entry.blockedBy);
      items.push({
        ...(taskId ? { taskId } : {}),
        text,
        ...(activeText ? { activeText } : {}),
        status: parseStatus(entry.status),
        ...(blockedBy.length ? { blockedBy } : {}),
      });
      if (items.length >= MAX_PLAN_ITEMS) break;
    }
    return { op: 'sync', items };
  }
  return null;
}

/** Validate a persisted/cached plan object before rehydrating into a projection. */
export function sanitizePlan(value: unknown): Plan | null {
  if (!isRec(value)) return null;
  const id = str(value.id);
  const sequence =
    typeof value.sequence === 'number' && Number.isSafeInteger(value.sequence) && value.sequence >= 0
      ? value.sequence
      : null;
  if (!id || sequence === null || !Array.isArray(value.items)) return null;
  const items = normalizeItems(
    value.items.filter(isRec).map((item: Rec) => {
      const taskId = strId(item.taskId);
      const rawKey = str(item.key);
      const activeText = str(item.activeText);
      const blockedBy = strIdList(item.blockedBy);
      return {
        ...(!taskId && rawKey.startsWith('pending:') ? { provisionalKey: rawKey } : {}),
        ...(taskId ? { taskId } : {}),
        text: str(item.text),
        ...(activeText ? { activeText } : {}),
        status: parseStatus(item.status),
        ...(blockedBy.length ? { blockedBy } : {}),
      };
    }),
  );
  const explanation = str(value.explanation);
  const scope: PlanScope | undefined =
    value.scope === 'session' || value.scope === 'turn' ? value.scope : undefined;
  const mutations = Array.isArray(value.mutations)
    ? value.mutations
        .map(sanitizePlanMutation)
        .filter((entry): entry is PlanMutation => entry !== null)
        .slice(-MAX_PLAN_MUTATIONS)
    : undefined;
  return {
    id,
    sequence,
    items,
    ...(explanation ? { explanation } : {}),
    ...(scope ? { scope } : {}),
    ...(mutations?.length ? { mutations } : {}),
  };
}

/** Validate a persisted/cached PlanReducerState before rehydrating. */
export function sanitizePlanReducerState(value: unknown): PlanReducerState | undefined {
  if (!isRec(value)) return undefined;
  const plan = sanitizePlan(value.plan);
  const state: PlanReducerState = { plan };
  if (isRec(value.pendingCreates)) {
    const creates: Record<string, PlanPendingCreate> = {};
    for (const [callId, raw] of Object.entries(value.pendingCreates)) {
      if (!isRec(raw)) continue;
      const text = str(raw.text);
      const provisionalKey = str(raw.provisionalKey);
      if (!text || !provisionalKey) continue;
      const activeText = str(raw.activeText);
      creates[callId] = {
        text,
        ...(activeText ? { activeText } : {}),
        provisionalKey,
      };
    }
    if (Object.keys(creates).length) state.pendingCreates = creates;
  }
  if (isRec(value.pendingUpdates)) {
    const updates: Record<string, PlanPendingUpdate> = {};
    for (const [callId, raw] of Object.entries(value.pendingUpdates)) {
      if (!isRec(raw)) continue;
      const taskId = strId(raw.taskId);
      const prevIndex =
        typeof raw.prevIndex === 'number' && Number.isSafeInteger(raw.prevIndex) ? raw.prevIndex : -1;
      const mutationIndex =
        typeof raw.mutationIndex === 'number' && Number.isSafeInteger(raw.mutationIndex)
          ? raw.mutationIndex
          : -1;
      if (!taskId) continue;
      let prevItem: PlanItem | null = null;
      if (isRec(raw.prevItem)) {
        const itemText = str(raw.prevItem.text);
        if (itemText) {
          const itemTaskId = strId(raw.prevItem.taskId);
          const itemKey = str(raw.prevItem.key) || (itemTaskId ? `task:${itemTaskId}` : itemText);
          const itemActiveText = str(raw.prevItem.activeText);
          const itemBlockedBy = strIdList(raw.prevItem.blockedBy);
          prevItem = {
            key: itemKey,
            ...(itemTaskId ? { taskId: itemTaskId } : {}),
            text: itemText,
            ...(itemActiveText ? { activeText: itemActiveText } : {}),
            status: parseStatus(raw.prevItem.status),
            ...(itemBlockedBy.length ? { blockedBy: itemBlockedBy } : {}),
          };
        }
      }
      let prevBlockedByMap: Record<string, string[]> | undefined;
      if (isRec(raw.prevBlockedByMap)) {
        const cleaned: Record<string, string[]> = {};
        for (const [tid, ids] of Object.entries(raw.prevBlockedByMap)) {
          const cleanTid = strId(tid);
          const list = strIdList(ids);
          if (cleanTid && list.length) cleaned[cleanTid] = list;
        }
        if (Object.keys(cleaned).length) prevBlockedByMap = cleaned;
      }
      updates[callId] = {
        taskId,
        prevItem,
        prevIndex,
        ...(prevBlockedByMap ? { prevBlockedByMap } : {}),
        mutationIndex,
      };
    }
    if (Object.keys(updates).length) state.pendingUpdates = updates;
  }
  if (isRec(value.pendingReads)) {
    const reads: Record<string, 'TaskList' | 'TaskGet'> = {};
    for (const [callId, kind] of Object.entries(value.pendingReads)) {
      if (kind === 'TaskList' || kind === 'TaskGet') reads[callId] = kind;
    }
    if (Object.keys(reads).length) state.pendingReads = reads;
  }
  if (isRec(value.acpChecklistCalls)) {
    const calls: Record<string, string> = {};
    let count = 0;
    for (const [callId, toolName] of Object.entries(value.acpChecklistCalls)) {
      const cleanId = strId(callId);
      const cleanName = str(toolName);
      if (cleanId && cleanName) {
        calls[cleanId] = cleanName;
        count++;
        if (count >= 128) break;
      }
    }
    if (count > 0) state.acpChecklistCalls = calls;
  }
  return state;
}

/** Whether a Plan carries displayable items or session-level mutations worth retaining in assistant_output. */
export function hasPlanPayload(plan: Plan | null | undefined): plan is Plan {
  if (!plan) return false;
  return plan.items.length > 0 || (plan.scope === 'session' && (plan.mutations?.length ?? 0) > 0);
}

/** Structural equality so unrelated tool/thinking events do not re-render a docked plan host. */
export function samePlan(a: Plan | null, b: Plan | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.id !== b.id ||
    a.explanation !== b.explanation ||
    a.scope !== b.scope ||
    a.items.length !== b.items.length
  ) {
    return false;
  }
  for (let i = 0; i < a.items.length; i++) {
    const x = a.items[i]!;
    const y = b.items[i]!;
    if (
      x.key !== y.key ||
      x.taskId !== y.taskId ||
      x.text !== y.text ||
      x.activeText !== y.activeText ||
      x.status !== y.status ||
      !sameStringArray(x.blockedBy, y.blockedBy)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Fold a turn's session-scoped plan (and its incremental mutations) on top of the prior
 * resolved session plan. Returns `null` when the session list became empty (all deleted/cleared).
 */
export function foldSessionPlan(base: Plan | null, turnPlan: Plan): Plan | null {
  if (turnPlan.scope !== 'session') {
    return turnPlan.items.length ? clonePlan(turnPlan) : null;
  }
  const onlyProvisional =
    turnPlan.items.length > 0 && turnPlan.items.every((item) => item.key.startsWith('pending:'));
  if (!turnPlan.mutations?.length && !onlyProvisional) {
    return turnPlan.items.length ? clonePlan(turnPlan) : null;
  }
  let items: PlanItem[] =
    base?.scope === 'session' ? base.items.map(clonePlanItem) : [];
  for (const mutation of turnPlan.mutations ?? []) {
    items = applySingleMutationToItems(items, mutation);
  }
  for (const item of turnPlan.items) {
    if (item.key.startsWith('pending:') && !items.some((existing) => existing.key === item.key)) {
      if (items.length < MAX_PLAN_ITEMS) items.push(clonePlanItem(item));
    }
  }
  if (!items.length) return null;
  return {
    id: base?.scope === 'session' ? base.id : turnPlan.id,
    sequence: turnPlan.sequence,
    items,
    scope: 'session',
  };
}

/**
 * Evaluate a turn's events with optional prior session seed, returning both the displayable
 * plan (null when none or empty) and whether this turn explicitly emptied a session task list.
 */
export function buildPlanStateFromEvents(
  provider: string,
  events: ReadonlyArray<{ sequence: number; payload: unknown }>,
  seedPlan?: Plan | null,
): { plan: Plan | null; clearedSession: boolean } {
  let state: PlanReducerState = {
    plan: seedPlan?.scope === 'session' ? { ...clonePlan(seedPlan), mutations: [] } : null,
  };
  let hadItems = (state.plan?.items.length ?? 0) > 0;
  let touched = false;
  for (const event of events) {
    const payload = isRec(event.payload) ? event.payload : {};
    const prevPlan = state.plan;
    const prevMutCount = prevPlan?.mutations?.length ?? 0;
    const prevCreates = state.pendingCreates ? Object.keys(state.pendingCreates).length : 0;
    const next = reducePlanEvent(state, provider, event.sequence, payload.native);
    const nextMutCount = next.plan?.mutations?.length ?? 0;
    const nextCreates = next.pendingCreates ? Object.keys(next.pendingCreates).length : 0;
    if (
      !samePlan(prevPlan, next.plan) ||
      nextMutCount !== prevMutCount ||
      nextCreates !== prevCreates ||
      (prevPlan === null && next.plan !== null)
    ) {
      touched = true;
    }
    if (next.plan?.items.length) hadItems = true;
    state = next;
  }
  if (!touched) return { plan: null, clearedSession: false };
  if (state.plan?.items.length) return { plan: state.plan, clearedSession: false };
  const lastMutation = state.plan?.mutations?.at(-1);
  const explicitEmptySync = lastMutation?.op === 'sync' && lastMutation.items.length === 0;
  return {
    plan: null,
    clearedSession: state.plan?.scope === 'session' && (hadItems || explicitEmptySync),
  };
}

/**
 * The latest plan of these events, or null when the agent wrote none (or cleared it).
 * Pass `seedPlan` (prior turn's session-scoped plan) when building a live turn so
 * incremental Claude TaskUpdate calls immediately reflect existing task titles.
 */
export function buildPlanFromEvents(
  provider: string,
  events: ReadonlyArray<{ sequence: number; payload: unknown }>,
  seedPlan?: Plan | null,
): Plan | null {
  return buildPlanStateFromEvents(provider, events, seedPlan).plan;
}

/**
 * Resolve the conversation's single authoritative task list across visible turns,
 * aligned with Claude Code (session-scoped persistent Task*) and Antigravity/Codex
 * (request-scoped step checklists that step aside on the next turn).
 */
export function resolveConversationPlan(
  turns: ReadonlyArray<ConversationPlanTurnInput>,
  options: {
    active: boolean;
    swarmLive?: boolean;
    activeSwarmId?: string | null;
    liveOverlay?: {
      sessionId: string;
      plan: Plan | null;
      clearedSession?: boolean;
    } | null;
    initialSeedPlan?: Plan | null;
  },
): ResolvedConversationPlan | null {
  if (!turns.length) return null;

  let sessionPlan: Plan | null =
    options.initialSeedPlan?.scope === 'session' && options.initialSeedPlan.items.length
      ? clonePlan(options.initialSeedPlan)
      : null;

  let lastOwner: {
    sessionId: string;
    plan: Plan;
    turnIndex: number;
    interrupted: boolean;
    swarmId: string | null;
  } | null = sessionPlan
    ? {
        sessionId: turns[0]?.sessionId ?? turns[0]!.id,
        plan: sessionPlan,
        turnIndex: -1,
        interrupted: false,
        swarmId: null,
      }
    : null;

  let clearedWithinWindow = false;
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    if (turn.contextReset) {
      sessionPlan = null;
      lastOwner = null;
      clearedWithinWindow = true;
    } else if (
      !sessionPlan &&
      !clearedWithinWindow &&
      turn.carriedSessionPlan?.scope === 'session' &&
      turn.carriedSessionPlan.items.length
    ) {
      sessionPlan = clonePlan(turn.carriedSessionPlan);
      lastOwner = {
        sessionId: turn.sessionId ?? turn.id,
        plan: sessionPlan,
        turnIndex: i - 1,
        interrupted: false,
        swarmId: null,
      };
    }
    const sid = turn.sessionId ?? turn.id;
    const isLiveOverlaid =
      !!options.liveOverlay && !!turn.sessionId && options.liveOverlay.sessionId === turn.sessionId;

    if (isLiveOverlaid && options.liveOverlay!.clearedSession) {
      sessionPlan = null;
      lastOwner = null;
      clearedWithinWindow = true;
      continue;
    }

    const overlayPlan = isLiveOverlaid ? options.liveOverlay!.plan : null;
    const rawPlan: Plan | null = overlayPlan ?? turn.plan ?? null;
    if (!rawPlan) continue;

    if (rawPlan.scope === 'session') {
      const folded = overlayPlan
        ? rawPlan.items.length
          ? clonePlan(rawPlan)
          : null
        : foldSessionPlan(sessionPlan, rawPlan);
      sessionPlan = folded;
      if (!folded) clearedWithinWindow = true;
      lastOwner = folded
        ? {
            sessionId: sid,
            plan: folded,
            turnIndex: i,
            interrupted: !!turn.interrupted,
            swarmId: turn.swarmId ?? null,
          }
        : null;
    } else {
      sessionPlan = null;
      clearedWithinWindow = true;
      lastOwner = rawPlan.items.length
        ? {
            sessionId: sid,
            plan: clonePlan(rawPlan),
            turnIndex: i,
            interrupted: !!turn.interrupted,
            swarmId: turn.swarmId ?? null,
          }
        : null;
    }
  }

  if (!lastOwner || !lastOwner.plan.items.length) return null;

  const lastIndex = turns.length - 1;
  const isFromLatestTurn = lastOwner.turnIndex === lastIndex;
  const sameActiveSwarm =
    !!options.swarmLive &&
    !!options.activeSwarmId &&
    lastOwner.swarmId === options.activeSwarmId;
  const finished = isPlanFinished(lastOwner.plan);

  if (lastOwner.plan.scope === 'session') {
    if (finished && !isFromLatestTurn && !sameActiveSwarm) return null;
  } else {
    if (!isFromLatestTurn && !sameActiveSwarm) return null;
  }

  const live = (isFromLatestTurn && options.active) || sameActiveSwarm;
  return {
    sessionId: lastOwner.sessionId,
    plan: lastOwner.plan,
    live,
    interrupted: !live && lastOwner.interrupted,
  };
}

/**
 * Precompute the accumulated session-scoped plan right BEFORE every turn in `turns` in O(N).
 */
export function computeTurnSeedPlans(
  turns: ReadonlyArray<ConversationPlanTurnInput>,
  initialSeedPlan?: Plan | null,
): Array<Plan | null> {
  let sessionPlan: Plan | null =
    initialSeedPlan?.scope === 'session' && initialSeedPlan.items.length
      ? clonePlan(initialSeedPlan)
      : null;
  let clearedWithinWindow = false;
  const seeds: Array<Plan | null> = new Array(turns.length);
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    if (turn.contextReset) {
      sessionPlan = null;
      clearedWithinWindow = true;
    } else if (
      !sessionPlan &&
      !clearedWithinWindow &&
      turn.carriedSessionPlan?.scope === 'session' &&
      turn.carriedSessionPlan.items.length
    ) {
      sessionPlan = clonePlan(turn.carriedSessionPlan);
    }
    seeds[i] = sessionPlan ? clonePlan(sessionPlan) : null;
    const rawPlan = turn.plan;
    if (!rawPlan) continue;
    if (rawPlan.scope === 'session') {
      sessionPlan = foldSessionPlan(sessionPlan, rawPlan);
      if (!sessionPlan) clearedWithinWindow = true;
    } else {
      sessionPlan = null;
      clearedWithinWindow = true;
    }
  }
  return seeds;
}

/**
 * Compute the accumulated session-scoped plan right BEFORE `targetTurnIndex`,
 * so a live turn or trimmed tail can seed its incremental reducer with prior turns' tasks.
 */
export function seedSessionPlanBeforeTurn(
  turns: ReadonlyArray<ConversationPlanTurnInput>,
  targetTurnIndex: number,
  initialSeedPlan?: Plan | null,
): Plan | null {
  let sessionPlan: Plan | null =
    initialSeedPlan?.scope === 'session' && initialSeedPlan.items.length
      ? clonePlan(initialSeedPlan)
      : null;
  let clearedWithinWindow = false;
  const limit = Math.min(targetTurnIndex, turns.length);
  for (let i = 0; i < limit; i++) {
    const turn = turns[i]!;
    if (turn.contextReset) {
      sessionPlan = null;
      clearedWithinWindow = true;
    } else if (
      !sessionPlan &&
      !clearedWithinWindow &&
      turn.carriedSessionPlan?.scope === 'session' &&
      turn.carriedSessionPlan.items.length
    ) {
      sessionPlan = clonePlan(turn.carriedSessionPlan);
    }
    const rawPlan = turn.plan;
    if (!rawPlan) continue;
    if (rawPlan.scope === 'session') {
      sessionPlan = foldSessionPlan(sessionPlan, rawPlan);
      if (!sessionPlan) clearedWithinWindow = true;
    } else {
      sessionPlan = null;
      clearedWithinWindow = true;
    }
  }
  return sessionPlan;
}
