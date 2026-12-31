import type {
  DashboardContext,
  DashboardContextBreakdown,
  DashboardContextCategory,
  DashboardSpeed,
  DashboardUpdate,
  DashboardUsageEntry,
} from '../../contracts/src/dashboard.ts';
import { TurnMessageAccumulator } from './context-breakdown-parsers.ts';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;

const MODEL_CONTEXT_FALLBACK: Record<string, number> = {
  'grok-4.7': 256_000,
  'grok-4.6': 256_000,
  'grok-4.5': 256_000,
  'composer-2.5': 200_000,
};

export interface GrokNormalizedUsage {
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  calls: number;
  model?: string;
}

export function extractGrokUsage(payload: unknown): GrokNormalizedUsage | undefined {
  if (!record(payload)) return undefined;
  const meta = record(payload._meta) ? payload._meta : payload;
  // Prefer explicit top-level `usage` (e.g. turn_completed.usage merged alongside prompt `_meta`)
  // before falling back to `_meta.usage` or flat `_meta` fields.
  const nested = record(payload.usage)
    ? payload.usage
    : record(meta.usage)
      ? meta.usage
      : meta;

  const inputRaw =
    count(nested.inputTokens) ?? count(nested.input_tokens) ?? count(meta.inputTokens) ?? 0;
  const cacheRead =
    count(nested.cachedReadTokens) ??
    count(nested.cacheReadTokens) ??
    count(nested.cache_read_input_tokens) ??
    count(nested.cache_read_tokens) ??
    count(meta.cachedReadTokens) ??
    0;
  const cacheWrite =
    count(nested.cacheCreationTokens) ??
    count(nested.cacheWriteTokens) ??
    count(nested.cache_creation_input_tokens) ??
    count(nested.cache_write_tokens) ??
    0;
  const output =
    count(nested.outputTokens) ?? count(nested.output_tokens) ?? count(meta.outputTokens) ?? 0;
  const reasoning =
    count(nested.reasoningTokens) ??
    count(nested.reasoning_tokens) ??
    count(meta.reasoningTokens) ??
    0;
  const total =
    count(nested.totalTokens) ??
    count(nested.total_tokens) ??
    count(meta.totalTokens) ??
    inputRaw + output;
  const calls = Math.max(1, count(nested.modelCalls) ?? count(nested.calls) ?? 1);
  const model =
    typeof meta.modelId === 'string' && meta.modelId.trim()
      ? meta.modelId.trim()
      : typeof nested.model === 'string' && nested.model.trim()
        ? nested.model.trim()
        : undefined;

  if (total === 0 && inputRaw === 0 && output === 0) return undefined;
  // Grok reports inputTokens inclusive of cachedReadTokens in turn_completed; clamp fresh input >= 0.
  const freshInput = inputRaw >= cacheRead ? inputRaw - cacheRead : inputRaw;
  return {
    input_tokens: freshInput,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    output_tokens: output,
    reasoning_tokens: reasoning,
    total_tokens: Math.max(total, freshInput + cacheRead + cacheWrite + output),
    calls,
    ...(model ? { model } : {}),
  };
}

export function grokUsageEntry(
  usage: GrokNormalizedUsage | undefined,
  entryKey: string,
  fallbackModel?: string,
): DashboardUsageEntry | undefined {
  if (!usage) return undefined;
  const model = usage.model ?? fallbackModel;
  return {
    entry_key: entryKey.slice(0, 160),
    ...(model ? { model: model.slice(0, 200) } : {}),
    input_tokens: usage.input_tokens,
    cache_read_tokens: usage.cache_read_tokens,
    cache_write_tokens: usage.cache_write_tokens,
    output_tokens: usage.output_tokens,
    reasoning_tokens: usage.reasoning_tokens,
    total_tokens: usage.total_tokens,
    calls: Math.min(10_000, Math.max(1, usage.calls)),
  };
}

export function grokContextSnapshot(
  usedTokens: number | undefined,
  windowTokens: number | undefined,
  reason?: DashboardContext['reason'],
): DashboardContext | undefined {
  if (usedTokens === undefined && !reason) return undefined;
  const used = usedTokens ?? null;
  const win = positive(windowTokens) ?? null;
  const pct =
    used !== null && win !== null ? Math.min(100, Math.round((used / win) * 1000) / 10) : null;
  return {
    used_tokens: used,
    window_tokens: win,
    used_percent: pct,
    quality: used !== null ? 'reported' : 'unavailable',
    ...(reason ? { reason } : {}),
  };
}

/**
 * Tokens in the window after a turn. `usage` is billed over every model call of the turn, so it
 * only equals the window when there was a single call; `_meta.totalTokens` is the window itself.
 */
export function grokTurnContextTokens(
  payload: unknown,
  usage: GrokNormalizedUsage | undefined,
): number | undefined {
  const meta = record(payload) && record(payload._meta) ? payload._meta : undefined;
  const reported = positive(meta?.totalTokens);
  if (reported !== undefined) return reported;
  if (!usage || usage.calls > 1) return undefined;
  return usage.input_tokens + usage.cache_read_tokens + usage.cache_write_tokens;
}

export interface GrokSessionContext {
  used_tokens: number;
  window_tokens?: number;
  message_tokens: number;
  breakdown?: DashboardContextBreakdown;
}

/** Reads `_x.ai/session/info`: Grok's own window count, split the way its `/context` shows it. */
export function parseGrokSessionContext(payload: unknown): GrokSessionContext | undefined {
  const info = record(payload) && record(payload.result) ? payload.result : payload;
  const context = record(info) && record(info.context) ? info.context : undefined;
  // A session reports 0 until its first model call finishes; that is no reading yet.
  const used = positive(context?.used);
  if (!context || used === undefined) return undefined;
  const window = positive(context.total);
  const messageTokens = count(context.messageTokens) ?? 0;

  const categories: DashboardContextCategory[] = [];
  const add = (id: DashboardContextCategory['id'], tokens: number | undefined) => {
    if (tokens) categories.push({ id, tokens, kind: 'used', quality: 'reported' });
  };
  add('messages', messageTokens);
  add('system_prompt', count(context.systemPromptTokens));
  add('system_tools', count(context.toolDefinitionsTokens));
  let skills: NonNullable<DashboardContextBreakdown['details']>['skills'];
  for (const row of Array.isArray(context.usageCategories) ? context.usageCategories : []) {
    if (!record(row) || typeof row.label !== 'string') continue;
    const label = row.label.trim().toLowerCase();
    const tokens = count(row.tokens);
    if (label === 'skills' && !skills) {
      add('skills', tokens);
      const total = typeof row.detail === 'string' ? Number(/^(\d+) skills?$/.exec(row.detail)?.[1]) : NaN;
      if (tokens && total) skills = { total, included: total, tokens };
    } else if (label === 'mcp servers' && !categories.some((item) => item.id === 'mcp_instructions')) {
      // The server notes only: Grok looks MCP tool definitions up on demand.
      add('mcp_instructions', tokens);
    }
  }
  const known = categories.reduce((sum, item) => sum + item.tokens, 0);
  if (used > known) add('other', used - known);
  return {
    used_tokens: used,
    ...(window !== undefined ? { window_tokens: window } : {}),
    message_tokens: messageTokens,
    // Parts above the total would mean they overlap; the total is still good on its own.
    ...(known > 0 && known <= used
      ? { breakdown: { basis: 'native', categories, ...(skills ? { details: { skills } } : {}) } }
      : {}),
  };
}

/** The text a tool returned. `rawOutput` repeats a file's text several times, so `content` wins. */
export function grokToolOutput(update: ObjectValue): unknown {
  const hasText =
    Array.isArray(update.content) &&
    update.content.some((row) => record(row) && row.type === 'content');
  return hasText ? update.content : (update.rawOutput ?? update.output ?? update.content);
}

export class GrokDashboardCollector {
  private readonly emit: (update: DashboardUpdate) => void;
  private readonly sessionId: () => string | undefined;
  private readonly model: () => string | undefined;
  private readonly contextWindows = new Map<string, number>();
  private readonly messageAcc = new TurnMessageAccumulator();
  private readonly seenToolCallIds = new Set<string>();
  private readonly seenToolResultIds = new Set<string>();
  /** The observed messages are the whole conversation: neither resumed nor compacted. */
  private wholeHistory = true;
  private nativeBreakdownSeen = false;
  private lastSessionId?: string;
  private turnCount = 0;
  private turnStartedAt = 0;
  private firstOutputAt = 0;
  private streamedChars = 0;
  private lastEmitAt = 0;
  private readonly samples: Array<{ tokens_per_second: number; output_tokens: number; at: number }> =
    [];

  constructor(options: {
    emit?: (update: DashboardUpdate) => void;
    sessionId: () => string | undefined;
    model: () => string | undefined;
  }) {
    this.emit = options.emit ?? (() => {});
    this.sessionId = options.sessionId;
    this.model = options.model;
  }

  recordModelWindows(models: unknown): void {
    const list = Array.isArray(models)
      ? models
      : record(models) && Array.isArray(models.availableModels)
        ? models.availableModels
        : [];
    for (const item of list) {
      if (!record(item) || typeof item.modelId !== 'string') continue;
      const meta = record(item._meta) ? item._meta : undefined;
      const win = positive(meta?.totalContextTokens);
      if (win) this.contextWindows.set(item.modelId.trim(), win);
    }
  }

  private resolveWindow(modelId?: string): number | undefined {
    const id = modelId ?? this.model();
    if (!id) return 256_000;
    return this.contextWindows.get(id) ?? MODEL_CONTEXT_FALLBACK[id] ?? 256_000;
  }

  private resetAccumulators(): void {
    this.messageAcc.reset();
    this.seenToolCallIds.clear();
    this.seenToolResultIds.clear();
  }

  private syncSession(): void {
    const sid = this.sessionId();
    if (sid && this.lastSessionId && sid !== this.lastSessionId) {
      this.resetAccumulators();
    }
    if (sid) this.lastSessionId = sid;
  }

  observeUserPrompt(text: string, attachmentCount?: number): void {
    this.syncSession();
    if (text) this.messageAcc.addUserText(text);
    if (attachmentCount && attachmentCount > 0) this.messageAcc.addAttachmentCount(attachmentCount);
  }

  observeToolCall(id: string | undefined, payload: unknown): void {
    this.syncSession();
    if (id) {
      if (this.seenToolCallIds.has(id)) return;
      this.seenToolCallIds.add(id);
    }
    this.messageAcc.addToolCallPayload(payload);
  }

  observeToolResult(id: string | undefined, payload: unknown): void {
    this.syncSession();
    if (id) {
      if (this.seenToolResultIds.has(id)) return;
      this.seenToolResultIds.add(id);
    }
    this.messageAcc.addToolResultPayload(payload);
  }

  onTurnStart(): void {
    this.syncSession();
    this.turnCount += 1;
    this.turnStartedAt = Date.now();
    this.firstOutputAt = 0;
    this.streamedChars = 0;
    this.lastEmitAt = 0;
  }

  onTextDelta(text: string): void {
    if (!text) return;
    this.syncSession();
    this.messageAcc.addAssistantText(text);
    const now = Date.now();
    if (!this.firstOutputAt) this.firstOutputAt = now;
    this.streamedChars += text.length;
    if (now - this.lastEmitAt < 450) return;
    this.lastEmitAt = now;
    const elapsedMs = Math.max(100, now - this.firstOutputAt);
    const estTokens = Math.max(1, Math.round(this.streamedChars / 4));
    const tps = Math.round(((estTokens * 1000) / elapsedMs) * 10) / 10;
    this.publish({
      speed: {
        tokens_per_second: tps,
        output_tokens: estTokens,
        duration_ms: elapsedMs,
        quality: 'estimated',
        phase: 'streaming',
        basis: 'generation',
        ...(this.samples.length ? { samples: this.samples.slice(-24) } : {}),
      },
    });
  }

  /** Earlier messages of a resumed or forked session were never observed here. */
  onHistoryRestored(): void {
    this.wholeHistory = false;
  }

  onCompacting(): void {
    this.resetAccumulators();
    this.wholeHistory = false;
    this.publish({
      context: grokContextSnapshot(undefined, this.resolveWindow(), 'compacting'),
    });
  }

  onCompacted(tokensAfter?: number, tokensBefore?: number): void {
    this.resetAccumulators();
    this.wholeHistory = false;
    // Grok 2.0.25 repeats the old count as `tokens_after`; the real one follows at turn end.
    const after = count(tokensAfter);
    const before = count(tokensBefore);
    const context = grokContextSnapshot(
      after !== undefined && before !== undefined && after >= before ? undefined : after,
      this.resolveWindow(),
      'compacted',
    );
    if (context) this.publish({ context });
  }

  onTurnEnd(result: unknown): GrokNormalizedUsage | undefined {
    this.syncSession();
    const now = Date.now();
    const usage = extractGrokUsage(result);
    const modelId = usage?.model ?? this.model();
    const durationMs = Math.max(1, now - (this.firstOutputAt || this.turnStartedAt || now));
    const outputTokens = usage?.output_tokens ?? Math.round(this.streamedChars / 4);
    const tps =
      outputTokens > 0 ? Math.round(((outputTokens * 1000) / durationMs) * 10) / 10 : null;
    if (tps !== null && outputTokens > 0) {
      this.samples.push({ tokens_per_second: tps, output_tokens: outputTokens, at: now });
      if (this.samples.length > 24) this.samples.shift();
    }
    const speed: DashboardSpeed = {
      tokens_per_second: tps,
      output_tokens: outputTokens,
      duration_ms: durationMs,
      quality: usage ? 'reported' : outputTokens > 0 ? 'estimated' : 'unavailable',
      phase: 'complete',
      basis: this.firstOutputAt ? 'generation' : 'turn',
      ...(this.samples.length ? { samples: this.samples.slice(-24) } : {}),
    };
    const contextUsed = grokTurnContextTokens(result, usage);
    const baseContext = grokContextSnapshot(contextUsed, this.resolveWindow(modelId));
    // Once Grok's own categories are on screen, keep them until the next reading a moment later
    // instead of flashing the local estimate after every turn.
    const breakdown =
      contextUsed !== undefined && contextUsed > 0 && !this.nativeBreakdownSeen
        ? this.messageAcc.toBreakdown()
        : undefined;
    const context = baseContext && breakdown ? { ...baseContext, breakdown } : baseContext;
    const entry = grokUsageEntry(usage, `grok:turn:${this.turnCount}:${now}`, modelId);
    this.publish({
      ...(modelId ? { model: modelId } : {}),
      ...(context ? { context } : {}),
      speed,
      ...(entry ? { usage: { entries: [entry] } } : {}),
    });
    return usage;
  }

  /** Replaces the turn-end estimate with Grok's own count and categories. */
  publishSessionContext(payload: unknown): void {
    const reading = parseGrokSessionContext(payload);
    if (!reading) return;
    const base = grokContextSnapshot(
      reading.used_tokens,
      reading.window_tokens ?? this.resolveWindow(),
    );
    if (!base) return;
    let breakdown = reading.breakdown;
    this.nativeBreakdownSeen = breakdown !== undefined;
    if (!breakdown) {
      breakdown = this.messageAcc.toBreakdown();
    } else if (this.wholeHistory && reading.message_tokens > 0 && this.messageAcc.hasContent()) {
      // Grok gives one number for messages; split it by what this runtime saw.
      const seen = this.messageAcc.snapshot();
      const scale = reading.message_tokens / this.messageAcc.totalTokens();
      const part = (tokens: number) => Math.round(tokens * scale);
      breakdown = {
        ...breakdown,
        details: {
          ...breakdown.details,
          message_breakdown: {
            user_tokens: part(seen.user_tokens),
            assistant_tokens: part(seen.assistant_tokens),
            tool_call_tokens: part(seen.tool_call_tokens),
            tool_result_tokens: part(seen.tool_result_tokens),
            attachment_tokens: part(seen.attachment_tokens),
          },
        },
      };
    }
    this.publish({ context: breakdown ? { ...base, breakdown } : base });
  }

  publishQuota(quota: DashboardUpdate['quota']): void {
    if (!quota) return;
    this.publish({ quota });
  }

  private publish(partial: Omit<DashboardUpdate, 'version' | 'provider' | 'observed_at'>): void {
    const sessionId = this.sessionId();
    const model = partial.model ?? this.model();
    this.emit({
      version: 1,
      provider: 'grok',
      observed_at: new Date().toISOString(),
      ...(sessionId ? { native_session_id: sessionId.slice(0, 200) } : {}),
      ...(model ? { model: model.slice(0, 200) } : {}),
      ...partial,
    });
  }
}
