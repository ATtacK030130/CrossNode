import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type {
  DashboardContext,
  DashboardContextBreakdown,
  DashboardContextCategory,
  DashboardContextCategoryId,
  DashboardQuota,
  DashboardUpdate,
  DashboardUsageEntry,
} from '../../contracts/src/dashboard.ts';
import { normalizeClaudeQuota } from '../../contracts/src/claude-quota.ts';
import { SpeedSamples } from './dashboard-speed-samples.ts';

const object = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= Number.MAX_SAFE_INTEGER;
const positive = (value: unknown): value is number => count(value) && value > 0;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200;

export function isClaudeSyntheticModel(model: unknown): boolean {
  return typeof model === 'string' && model.trim().toLowerCase() === '<synthetic>';
}

const stripClaudeContextSuffix = (model: string): string =>
  model.endsWith('[1m]') ? model.slice(0, -4) : model;

/** CLI error placeholders are assistant-shaped, but carry no model telemetry. */
export function isClaudeErrorMessage(value: unknown): boolean {
  if (!object(value)) return false;
  const message = object(value.message) ? value.message : value;
  const hasError = (record: Record<string, any>) =>
    record.is_error === true ||
    record.isApiErrorMessage === true ||
    (typeof record.error === 'string' && record.error.length > 0) ||
    object(record.error);
  return hasError(value) || hasError(message) || isClaudeSyntheticModel(message.model);
}

/** Cache counters are additive; omitted counters are zero, including on older CLIs. */
export function claudeInputTokens(value: unknown): number | undefined {
  if (!object(value) || !count(value.input_tokens)) return;
  const cacheRead = value.cache_read_input_tokens === undefined ? 0 : value.cache_read_input_tokens;
  const cacheCreation =
    value.cache_creation_input_tokens === undefined ? 0 : value.cache_creation_input_tokens;
  if (!count(cacheRead) || !count(cacheCreation)) return;
  const input = value.input_tokens + cacheRead + cacheCreation;
  return count(input) ? input : undefined;
}

function claudeUsageParts(value: unknown): {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
} | undefined {
  if (!object(value)) return;
  const input = count(value.input_tokens) ? value.input_tokens : 0;
  const cacheRead = count(value.cache_read_input_tokens) ? value.cache_read_input_tokens : 0;
  const cacheWrite = count(value.cache_creation_input_tokens) ? value.cache_creation_input_tokens : 0;
  const output = count(value.output_tokens) ? value.output_tokens : 0;
  if (input === 0 && cacheRead === 0 && cacheWrite === 0 && output === 0) return;
  return { input, cacheRead, cacheWrite, output };
}

// Agent SDK 0.3.257's changelog explicitly pairs summary support with CLI 2.1.257.
export function claudeSupportsContextSummary(version: unknown): boolean {
  if (typeof version !== 'string') return false;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[^\s]+)?$/.exec(version.trim());
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 257)));
}

const CLAUDE_CATEGORY_ID_MAP: Record<string, DashboardContextCategoryId> = {
  system_prompt: 'system_prompt',
  system_tools: 'system_tools',
  mcp_tools: 'mcp_tools',
  mcp_instructions: 'mcp_instructions',
  skills: 'skills',
  memory_files: 'memory',
  messages: 'messages',
  autocompact_buffer: 'autocompact_buffer',
  compact_buffer: 'autocompact_buffer',
  free_space: 'free',
  mcp_tools_deferred: 'deferred_mcp_tools',
  system_tools_deferred: 'deferred_system_tools',
  custom_agents: 'other',
};

function mapClaudeCategoryId(raw: Record<string, any>): DashboardContextCategoryId {
  if (typeof raw.id === 'string' && Object.hasOwn(CLAUDE_CATEGORY_ID_MAP, raw.id)) {
    return CLAUDE_CATEGORY_ID_MAP[raw.id]!;
  }
  const kind = raw.kind;
  const name = typeof raw.name === 'string' ? raw.name.toLowerCase() : '';
  if (kind === 'free' || name.includes('free')) return 'free';
  if (kind === 'buffer' || name.includes('compact')) return 'autocompact_buffer';
  if (kind === 'deferred' || raw.isDeferred === true) {
    return name.includes('mcp') ? 'deferred_mcp_tools' : 'deferred_system_tools';
  }
  if (name.includes('system prompt')) return 'system_prompt';
  if (name.includes('system tool')) return 'system_tools';
  if (name.includes('mcp') && name.includes('instruction')) return 'mcp_instructions';
  if (name.includes('mcp')) return 'mcp_tools';
  if (name.includes('skill')) return 'skills';
  if (name.includes('memory')) return 'memory';
  if (name.includes('message')) return 'messages';
  return 'other';
}

function mapClaudeBreakdown(value: Record<string, any>): DashboardContextBreakdown | undefined {
  if (!Array.isArray(value.categories) || value.categories.length === 0) return undefined;
  const categories: DashboardContextCategory[] = [];
  for (const raw of value.categories) {
    if (!object(raw) || !count(raw.tokens)) continue;
    const kind: DashboardContextCategory['kind'] =
      raw.kind === 'free' || raw.kind === 'buffer' || raw.kind === 'deferred'
        ? raw.kind
        : raw.isDeferred === true
          ? 'deferred'
          : 'used';
    const id = mapClaudeCategoryId(raw);
    const label = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : undefined;
    categories.push({
      id,
      ...(label ? { label } : {}),
      tokens: Math.round(raw.tokens),
      kind,
      // Claude Code reports these categories itself; only Crossnode-derived rows are estimates.
      quality: 'reported',
    });
    if (categories.length >= 32) break;
  }
  if (!categories.length) return undefined;

  const details: NonNullable<DashboardContextBreakdown['details']> = {};
  if (Array.isArray(value.mcpTools) && value.mcpTools.length > 0) {
    const mcpTools = value.mcpTools
      .filter((t: unknown) => object(t) && typeof t.name === 'string' && count(t.tokens))
      .slice(0, 128)
      .map((t: Record<string, any>) => ({
        server: typeof t.serverName === 'string' ? t.serverName.slice(0, 120) : 'mcp',
        name: String(t.name).slice(0, 160),
        tokens: Math.round(t.tokens as number),
        ...(t.isLoaded === false ? { deferred: true } : {}),
      }));
    if (mcpTools.length) details.mcp_tools = mcpTools;
  }
  if (Array.isArray(value.memoryFiles) && value.memoryFiles.length > 0) {
    const memoryFiles = value.memoryFiles
      .filter((f: unknown) => object(f) && typeof f.path === 'string' && count(f.tokens))
      .slice(0, 64)
      .map((f: Record<string, any>) => ({
        path: String(f.path).slice(0, 400),
        tokens: Math.round(f.tokens as number),
      }));
    if (memoryFiles.length) details.memory_files = memoryFiles;
  }
  if (object(value.skills) && count(value.skills.tokens)) {
    details.skills = {
      total: count(value.skills.totalSkills) ? Math.round(value.skills.totalSkills) : 0,
      included: count(value.skills.includedSkills) ? Math.round(value.skills.includedSkills) : 0,
      tokens: Math.round(value.skills.tokens),
    };
  }
  if (object(value.messageBreakdown)) {
    const mb = value.messageBreakdown;
    if (
      count(mb.toolCallTokens) &&
      count(mb.toolResultTokens) &&
      count(mb.attachmentTokens) &&
      count(mb.assistantMessageTokens) &&
      count(mb.userMessageTokens)
    ) {
      details.message_breakdown = {
        tool_call_tokens: Math.round(mb.toolCallTokens),
        tool_result_tokens: Math.round(mb.toolResultTokens),
        attachment_tokens: Math.round(mb.attachmentTokens),
        assistant_tokens: Math.round(mb.assistantMessageTokens),
        user_tokens: Math.round(mb.userMessageTokens),
      };
    }
  }
  const hasDetails = Object.keys(details).length > 0;
  const autoCompact =
    typeof value.isAutoCompactEnabled === 'boolean' || positive(value.autoCompactThreshold)
      ? {
          enabled: value.isAutoCompactEnabled !== false,
          threshold_tokens: positive(value.autoCompactThreshold) ? Math.round(value.autoCompactThreshold) : null,
          source: 'native' as const,
        }
      : undefined;

  return {
    basis: 'native',
    categories,
    ...(hasDetails ? { details } : {}),
    ...(autoCompact ? { auto_compact: autoCompact } : {}),
  };
}

function syncBreakdownTotals(
  breakdown: DashboardContextBreakdown,
  usedTokens: number,
  windowTokens: number | null,
): DashboardContextBreakdown {
  let fixedUsed = 0;
  for (const cat of breakdown.categories) {
    if (cat.kind === 'used' && cat.id !== 'messages') fixedUsed += cat.tokens;
  }
  const nextMessages = Math.max(0, Math.round(usedTokens - fixedUsed));
  const bufferTokens = breakdown.categories
    .filter((c) => c.kind === 'buffer')
    .reduce((sum, c) => sum + c.tokens, 0);
  const nextFree =
    windowTokens !== null ? Math.max(0, Math.round(windowTokens - usedTokens - bufferTokens)) : null;
  let sawMessages = false;
  const categories = breakdown.categories.map((cat) => {
    if (cat.id === 'messages' && cat.kind === 'used') {
      sawMessages = true;
      // A recomputed remainder is Crossnode's estimate, not the provider's own number.
      return nextMessages === cat.tokens
        ? cat
        : { ...cat, tokens: nextMessages, quality: 'estimated' as const };
    }
    if (cat.id === 'free' && cat.kind === 'free' && nextFree !== null) {
      return { ...cat, tokens: nextFree };
    }
    return cat;
  });
  if (!sawMessages && nextMessages > 0) {
    categories.push({ id: 'messages', tokens: nextMessages, kind: 'used', quality: 'estimated' });
  }
  return { ...breakdown, categories };
}

export function claudeContextSummary(value: unknown): DashboardContext | undefined {
  if (!object(value) || !count(value.totalTokens) || !positive(value.maxTokens)) return;
  const breakdown = mapClaudeBreakdown(value);
  return {
    used_tokens: value.totalTokens,
    window_tokens: value.maxTokens,
    used_percent: Math.min(100, (value.totalTokens / value.maxTokens) * 100),
    quality: 'estimated',
    ...(breakdown ? { breakdown } : {}),
  };
}

interface Attempt {
  id: string;
  first?: number;
  finish?: number;
  output?: number;
  stopReason?: string;
}

export type ClaudeContextReading = DashboardContext & { observed_at: string; model?: string };

/** Numeric telemetry stays out of prompts, agent tools, and persisted assistant messages. */
export class ClaudeDashboardCollector {
  private emit: (update: DashboardUpdate) => void;
  private now: () => number;
  private model?: string;
  private sessionId?: string;
  private window: number | null = null;
  private input: number | null = null;
  private inputQuality: 'reported' | 'estimated' = 'reported';
  private attempts = new Map<string, Attempt>();
  private streamId?: string;
  private output = 0;
  private duration = 0;
  private turnEnded = true;
  private completed = new Set<string>();
  private epoch = 0;
  private modelEpoch = 0;
  private modelConfirmed = false;
  private supportsSummary = false;
  private summaryDisabled = false;
  /** A slow reply backs off instead of disabling the breakdown for the rest of the runtime. */
  private summaryTimeouts = 0;
  private summaryBackoffUntil = 0;
  private closed = false;
  private pending?: { id: string; epoch: number; timer: ReturnType<typeof setTimeout>; done: Promise<void>; resolve: () => void };
  private windowPending?: { id: string; modelEpoch: number; timer: ReturnType<typeof setTimeout> };
  private lastContextReading?: ClaudeContextReading;
  private lastBreakdown?: DashboardContextBreakdown;
  private compactBoundary = false;
  private compactCompleted = false;
  private quotaWindows = new Map<string, DashboardQuota['windows'][number]>();
  private accountKey: string | undefined;
  private contextTimer?: ReturnType<typeof setTimeout>;
  private pendingContext?: DashboardContext;
  private lastContextAt = 0;
  private speedPhase?: string;
  private samples = new SpeedSamples();
  private turnUsage = new Map<string, DashboardUsageEntry>();
  private fallbackUsageSeq = 0;

  constructor(
    emit: (update: DashboardUpdate) => void,
    model?: string,
    now: () => number = () => performance.now(),
  ) {
    this.emit = emit;
    this.model = isClaudeSyntheticModel(model) ? undefined : model;
    this.now = now;
  }
  private publish(fields: Pick<DashboardUpdate, 'context' | 'speed' | 'quota' | 'usage'>, force = false) {
    if (this.closed) return;
    if (fields.speed && fields.speed.phase !== 'complete') {
      // A repeated phase is still news when a model call finished in between.
      if (this.speedPhase === fields.speed.phase && !fields.context && !fields.quota && !fields.usage && !this.samples.unsent) return;
      this.speedPhase = fields.speed.phase;
    }
    if (fields.context) {
      clearTimeout(this.contextTimer);
      this.pendingContext = undefined;
      if (
        !force &&
        fields.context.quality !== 'unavailable' &&
        Date.now() - this.lastContextAt < 300
      ) {
        this.pendingContext = fields.context;
        this.contextTimer = setTimeout(
          () => {
            const context = this.pendingContext;
            this.pendingContext = undefined;
            if (context) this.publish({ context }, true);
          },
          300 - (Date.now() - this.lastContextAt),
        );
        this.contextTimer.unref?.();
        return;
      }
      this.lastContextAt = Date.now();
    }
    const observedAt = new Date().toISOString();
    if (fields.speed) fields = { ...fields, speed: this.samples.attach(fields.speed) };
    if (fields.context) {
      this.lastContextReading = fields.context.used_tokens !== null && fields.context.quality !== 'unavailable'
        ? { ...fields.context, observed_at: observedAt, ...(this.model ? { model: this.model } : {}) }
        : undefined;
    }
    try {
      this.emit({
        version: 1,
        provider: 'claude',
        observed_at: observedAt,
        ...(this.sessionId ? { native_session_id: this.sessionId } : {}),
        ...(this.model ? { model: this.model } : {}),
        ...fields,
      });
    } catch {
      /* A dashboard consumer is never part of inference success. */
    }
  }
  private invalidateRead() {
    this.epoch++;
    clearTimeout(this.pending?.timer);
    this.pending?.resolve();
    this.pending = undefined;
  }
  private invalidateWindowProbe() {
    clearTimeout(this.windowPending?.timer);
    this.windowPending = undefined;
  }
  private speedSnapshot(phase: 'streaming' | 'idle' | 'complete') {
    const available = this.duration > 0 && positive(this.output) && count(this.duration);
    return {
      tokens_per_second: available ? this.output / (this.duration / 1000) : null,
      output_tokens: available ? this.output : null,
      duration_ms: available ? this.duration : null,
      quality: available ? ('estimated' as const) : ('unavailable' as const),
      phase,
      basis: 'generation' as const,
    };
  }
  /** Seed verified capacity read before the first turn (e.g. SDK prewarm initial context). */
  seedContextWindow(windowTokens: number, model?: string) {
    if (this.closed || !positive(windowTokens)) return;
    if (
      model &&
      !isClaudeSyntheticModel(model) &&
      this.model &&
      this.modelConfirmed &&
      stripClaudeContextSuffix(model) !== stripClaudeContextSuffix(this.model)
    )
      return;
    if (this.window === null) {
      this.window = windowTokens;
      if (this.input !== null) this.publishContext(true);
    }
  }
  beginTurn(nativeSessionId?: string) {
    this.invalidateRead();
    clearTimeout(this.contextTimer);
    this.pendingContext = undefined;
    this.lastContextReading = undefined;
    this.compactBoundary = false;
    this.compactCompleted = false;
    if (identifier(nativeSessionId)) this.sessionId = nativeSessionId;
    this.attempts.clear();
    this.completed.clear();
    this.streamId = undefined;
    this.output = 0;
    this.duration = 0;
    this.turnEnded = false;
    this.speedPhase = undefined;
    this.turnUsage.clear();
    this.publish({
      speed: this.speedSnapshot('streaming'),
    });
    if (this.pruneQuota() || !this.quotaWindows.size) this.publishQuota();
  }
  private usage(value: unknown) {
    const input = claudeInputTokens(value);
    if (input === undefined) return;
    this.invalidateRead();
    this.input = input;
    this.inputQuality = 'reported';
    this.publishContext();
  }
  private publishContext(force = false) {
    const syncedBreakdown =
      this.lastBreakdown && this.input !== null
        ? syncBreakdownTotals(this.lastBreakdown, this.input, this.window)
        : undefined;
    this.publish(
      {
        context: {
          used_tokens: this.input,
          window_tokens: this.window,
          used_percent:
            this.input !== null && this.window !== null
              ? Math.min(100, (this.input / this.window) * 100)
              : null,
          quality: this.input === null ? 'unavailable' : this.inputQuality,
          ...(this.input === null ? { reason: this.compactCompleted ? 'compacted' as const : 'not_reported' as const } : {}),
          ...(syncedBreakdown ? { breakdown: syncedBreakdown } : {}),
        },
      },
      force,
    );
  }
  private setModel(value: unknown, source: 'init' | 'message' = 'message') {
    if (!identifier(value) || isClaudeSyntheticModel(value)) return;
    if (this.model === value) {
      this.modelConfirmed = true;
      return;
    }
    // API message frames omit the native [1m] context selector advertised by
    // options/init. Keep the suffixed identifier stable so neither this
    // collector nor the coordinator treats a wire ID as a model switch.
    if (
      this.model !== undefined &&
      source === 'message' &&
      stripClaudeContextSuffix(this.model) === value
    ) {
      this.modelConfirmed = true;
      return;
    }
    // The first native model frame resolves any configured alias (e.g. "opus"
    // -> "claude-opus-5-5") rather than switching away from a prior model.
    if (this.model !== undefined && this.modelConfirmed) {
      this.modelEpoch++;
      this.window = null;
      this.input = null;
      this.lastBreakdown = undefined;
      this.invalidateRead();
      this.invalidateWindowProbe();
      this.publish({
        context: {
          used_tokens: null,
          window_tokens: null,
          used_percent: null,
          quality: 'unavailable',
          reason: 'model_changed',
        },
      });
    }
    this.model = value;
    this.modelConfirmed = true;
  }
  private settle(id: string) {
    if (this.completed.has(id)) return;
    const attempt = this.attempts.get(id);
    this.attempts.delete(id);
    this.completed.add(id);
    if (this.completed.size > 1024) {
      this.completed.clear();
    }
    if (
      !attempt ||
      attempt.first === undefined ||
      attempt.finish === undefined ||
      !positive(attempt.output) ||
      attempt.finish <= attempt.first
    ) {
      return;
    }
    this.output += attempt.output;
    this.duration += attempt.finish - attempt.first;
    this.samples.add(attempt.output, attempt.finish - attempt.first);
  }
  private pruneQuota() {
    let changed = false;
    for (const [id, window] of this.quotaWindows) {
      if (window.resets_at && Date.parse(window.resets_at) <= Date.now()) {
        this.quotaWindows.delete(id);
        changed = true;
      }
    }
    return changed;
  }
  setAccountKey(key: string | undefined) {
    this.accountKey =
      typeof key === 'string' && /^[a-z0-9:_-]{1,160}$/i.test(key) ? key : undefined;
  }
  private publishQuota() {
    this.publish({
      quota: this.quotaWindows.size
        ? normalizeClaudeQuota({
            status: 'available' as const,
            provider_label: 'Claude',
            windows: [...this.quotaWindows.values()],
            ...(this.accountKey ? { account_key: this.accountKey } : {}),
          })
        : {
            status: 'unavailable',
            windows: [],
            reason: 'not_reported',
            ...(this.accountKey ? { account_key: this.accountKey } : {}),
          },
    });
  }
  private quota(value: unknown) {
    if (!object(value)) return;
    const labels: Record<string, string> = {
      five_hour: '5小时额度',
      seven_day: '每周额度',
      seven_day_opus: 'Opus 每周额度',
      seven_day_sonnet: 'Sonnet 每周额度',
      seven_day_oauth_apps: 'OAuth 应用每周额度',
      seven_day_cowork: 'Cowork 每周额度',
      seven_day_overage_included: 'Fable 每周额度',
      overage: '额外付费用量',
    };
    // Model/product scope is separate from the time period so the UI can localize
    // the period instead of parsing a provider-owned label.
    const scopes: Record<string, string> = {
      seven_day_opus: 'Opus',
      seven_day_sonnet: 'Sonnet',
      seven_day_oauth_apps: 'OAuth',
      seven_day_cowork: 'Cowork',
      seven_day_overage_included: 'Fable',
    };
    const kindOf = (kind: unknown) =>
      typeof kind === 'string' && /^[a-z][a-z0-9_]{0,49}$/i.test(kind) ? kind : undefined;
    const selected = kindOf(value.rateLimitType);
    let changed = this.pruneQuota();
    const keep = (kind: string | undefined, sample: Record<string, any>, status: unknown) => {
      const known = kind && Object.hasOwn(labels, kind) ? kind : undefined;
      const id = known === 'seven_day_overage_included' ? 'seven_day_fable' : known === 'overage' ? 'extra_usage' :
        known ??
        (kind
          ? 'reported_limit:' + createHash('sha256').update(kind).digest('hex').slice(0, 16)
          : 'reported_limit');
      const previous = this.quotaWindows.get(id);
      const utilization =
        count(sample.utilization) && sample.utilization <= 1 ? sample.utilization * 100 : undefined;
      let resets: string | undefined;
      if (count(sample.resetsAt) && sample.resetsAt * 1000 <= 8640000000000000) {
        if (sample.resetsAt * 1000 <= Date.now()) {
          changed = this.quotaWindows.delete(id) || changed;
          return true;
        }
        resets = new Date(sample.resetsAt * 1000).toISOString();
      }
      // A fresh allowance below its cap, or an explicit allowed status, clears
      // a prior rejection. Send false as evidence through downstream merges.
      const limited =
        status === 'rejected'
          ? true
          : status === 'allowed' ||
              status === 'allowed_warning' ||
              (utilization !== undefined && utilization < 100)
            ? false
            : previous?.limited;
      if (
        utilization === undefined &&
        resets === undefined &&
        status !== 'rejected' &&
        status !== 'allowed' &&
        status !== 'allowed_warning'
      )
        return false;
      if (!previous && this.quotaWindows.size >= 20)
        this.quotaWindows.delete(this.quotaWindows.keys().next().value!);
      this.quotaWindows.set(id, {
        id,
        ...(known ? { label: labels[known] } : {}),
        ...(known && scopes[known] ? { scope: scopes[known] } : {}),
        unit: 'percent',
        used_percent: utilization ?? previous?.used_percent ?? null,
        resets_at: resets ?? previous?.resets_at ?? null,
        ...(id === 'extra_usage' && typeof value.overageEnabled === 'boolean' ? { enabled: value.overageEnabled } : {}),
        ...(limited !== undefined ? { limited } : {}),
        ...(id === 'five_hour'
          ? { window_minutes: 300 }
          : id.startsWith('seven_day')
            ? { window_minutes: 10080 }
            : {}),
      });
      changed = true;
      return true;
    };
    let selectedReported = false;
    if (object(value.unifiedWindows)) {
      for (const [rawKind, sample] of Object.entries(value.unifiedWindows)) {
        const kind = kindOf(rawKind);
        if (!kind || !object(sample)) continue;
        const kept = keep(kind, sample, kind === selected ? value.status : sample.status);
        if (kind === selected && kept) selectedReported = true;
      }
    }
    // Older CLI versions report just the triggering window at the top level.
    if (!selectedReported && (selected || !object(value.unifiedWindows)))
      keep(selected, value, value.status);
    if (changed) this.publishQuota();
  }
  private recordMessageUsage(messageId: string | undefined, rawModel: unknown, rawUsage: unknown) {
    const parts = claudeUsageParts(rawUsage);
    if (!parts) return;
    const key = messageId ? `claude:${messageId.slice(0, 140)}` : `claude:anon:${++this.fallbackUsageSeq}`;
    const existing = this.turnUsage.get(key);
    const model =
      identifier(rawModel) && !isClaudeSyntheticModel(rawModel)
        ? rawModel
        : existing?.model ?? this.model;
    const input = Math.max(existing?.input_tokens ?? 0, parts.input);
    const cacheRead = Math.max(existing?.cache_read_tokens ?? 0, parts.cacheRead);
    const cacheWrite = Math.max(existing?.cache_write_tokens ?? 0, parts.cacheWrite);
    const output = Math.max(existing?.output_tokens ?? 0, parts.output);
    const total = input + cacheRead + cacheWrite + output;
    if (!count(total) || total <= 0) return;
    this.turnUsage.set(key, {
      entry_key: key,
      ...(model ? { model } : {}),
      input_tokens: input,
      cache_read_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      output_tokens: output,
      reasoning_tokens: 0,
      total_tokens: total,
      calls: 1,
    });
  }
  private updateStreamOutputUsage(messageId: string | undefined, outputTokens: number) {
    if (!messageId) return;
    const key = `claude:${messageId.slice(0, 140)}`;
    const existing = this.turnUsage.get(key);
    if (!existing || outputTokens <= existing.output_tokens) return;
    const total =
      existing.input_tokens + existing.cache_read_tokens + existing.cache_write_tokens + outputTokens;
    if (!count(total)) return;
    this.turnUsage.set(key, { ...existing, output_tokens: outputTokens, total_tokens: total });
  }
  private takeUsageBatches(fallbackUsage?: unknown, resultUuid?: unknown): DashboardUsageEntry[][] {
    let entries = [...this.turnUsage.values()].filter((entry) => entry.total_tokens > 0);
    this.turnUsage.clear();
    if (!entries.length && fallbackUsage) {
      const parts = claudeUsageParts(fallbackUsage);
      if (parts) {
        const total = parts.input + parts.cacheRead + parts.cacheWrite + parts.output;
        if (count(total) && total > 0) {
          const key = identifier(resultUuid)
            ? `claude:result:${resultUuid.slice(0, 130)}`
            : `claude:result:${++this.fallbackUsageSeq}`;
          entries = [
            {
              entry_key: key,
              ...(this.model ? { model: this.model } : {}),
              input_tokens: parts.input,
              cache_read_tokens: parts.cacheRead,
              cache_write_tokens: parts.cacheWrite,
              output_tokens: parts.output,
              reasoning_tokens: 0,
              total_tokens: total,
              calls: 1,
            },
          ];
        }
      }
    }
    const batches: DashboardUsageEntry[][] = [];
    for (let i = 0; i < entries.length; i += 64) batches.push(entries.slice(i, i + 64));
    return batches;
  }
  observe(value: Record<string, any>) {
    if (this.closed) return;
    // Child agents own different context windows and generation intervals;
    // their init/compact/quota records must not adopt the parent's identity,
    // while their token consumption still belongs to this turn's accounting.
    if (value.parent_tool_use_id || value.agent_id) {
      if (
        (!identifier(value.session_id) || !this.sessionId || value.session_id === this.sessionId) &&
        value.type === 'assistant' &&
        object(value.message) &&
        !isClaudeErrorMessage(value)
      ) {
        this.recordMessageUsage(
          identifier(value.message.id) ? value.message.id : undefined,
          value.message.model,
          value.message.usage,
        );
      }
      return;
    }
    if (identifier(value.session_id)) {
      if (this.sessionId && value.session_id !== this.sessionId) return;
      this.sessionId = value.session_id;
    }
    if (value.type === 'rate_limit_event') {
      this.quota(value.rate_limit_info);
      return;
    }
    if (value.type === 'system' && value.subtype === 'init') {
      this.supportsSummary = claudeSupportsContextSummary(value.claude_code_version);
      this.setModel(value.model, 'init');
      return;
    }
    if (value.type === 'system' && value.subtype === 'compact_boundary') {
      this.invalidateRead();
      this.compactBoundary = true;
      this.lastBreakdown = undefined;
      const postTokens = value.compact_metadata?.post_tokens;
      this.input = Number.isSafeInteger(postTokens) && postTokens >= 0 ? postTokens : null;
      this.inputQuality = 'reported';
      if (this.input !== null) {
        this.publishContext(true);
        return;
      }
      this.publish({
        context: {
          used_tokens: null,
          window_tokens: this.window,
          used_percent: null,
          quality: 'unavailable',
          reason: 'compacting',
        },
      });
      return;
    }
    if (value.type === 'tool_progress')
      this.publish({
        speed: this.speedSnapshot('idle'),
      });
    if (value.type === 'stream_event' && object(value.event)) {
      const event = value.event;
      if (event.type === 'message_start' && object(event.message) && identifier(event.message.id)) {
        if (isClaudeErrorMessage(event) || isClaudeErrorMessage(value)) {
          this.streamId = undefined;
          return;
        }
        this.setModel(event.message.model, 'message');
        this.input = null;
        this.usage(event.message.usage);
        this.recordMessageUsage(event.message.id, event.message.model, event.message.usage);
        if (this.attempts.size >= 64) {
          this.attempts.clear();
        }
        this.streamId = event.message.id;
        if (!this.completed.has(this.streamId))
          this.attempts.set(this.streamId, { id: this.streamId });
        this.publish({
          speed: this.speedSnapshot('streaming'),
        });
      }
      const attempt = this.streamId ? this.attempts.get(this.streamId) : undefined;
      if (
        attempt &&
        event.type === 'content_block_delta' &&
        object(event.delta) &&
        ['text_delta', 'thinking_delta', 'input_json_delta', 'signature_delta', 'citations_delta'].includes(
          event.delta.type,
        )
      ) {
        attempt.first ??= this.now();
      }
      if (attempt && event.type === 'message_delta') {
        if (object(event.usage) && count(event.usage.output_tokens)) {
          attempt.output = event.usage.output_tokens;
          this.updateStreamOutputUsage(attempt.id, event.usage.output_tokens);
        }
        if (event.delta?.stop_reason) {
          attempt.finish = this.now();
          attempt.stopReason = event.delta.stop_reason;
        }
      }
      if (attempt && event.type === 'message_stop') {
        attempt.finish ??= this.now();
        this.settle(attempt.id);
        if (attempt.stopReason === 'tool_use' || this.samples.unsent)
          this.publish({
            speed: this.speedSnapshot(attempt.stopReason === 'tool_use' ? 'idle' : 'streaming'),
          });
        this.streamId = undefined;
      }
    }
    if (value.type === 'assistant' && object(value.message)) {
      if (isClaudeErrorMessage(value)) return;
      const message = value.message;
      this.setModel(message.model, 'message');
      this.usage(message.usage);
      this.recordMessageUsage(
        identifier(message.id) ? message.id : undefined,
        message.model,
        message.usage,
      );
      if (identifier(message.id) && !this.completed.has(message.id)) {
        const attempt = this.attempts.get(message.id);
        if (attempt && object(message.usage) && count(message.usage.output_tokens)) {
          attempt.output = message.usage.output_tokens;
          if (message.stop_reason) {
            attempt.finish ??= this.now();
            attempt.stopReason = message.stop_reason;
          }
        }
      }
    }
    if (value.type === 'result') {
      this.turnEnded = true;
      this.compactCompleted = (this.compactBoundary || value.local_command === 'compact') &&
        value.subtype === 'success' && value.is_error !== true;
      // Recent CLIs can confirm /compact without emitting compact_boundary.
      // The previous turn's counters cannot become a post-compaction reading.
      if (value.local_command === 'compact' && value.subtype === 'success' && value.is_error !== true && !this.compactBoundary) {
        this.invalidateRead();
        this.input = null;
        this.publish({ context: { used_tokens: null, window_tokens: this.window, used_percent: null,
          quality: 'unavailable', reason: 'compacted' } }, true);
      }
      if (!isClaudeErrorMessage(value) && object(value.modelUsage)) {
        const entries = Object.entries(value.modelUsage);
        const baseModel = this.model ? stripClaudeContextSuffix(this.model) : undefined;
        const match =
          entries.find(
            ([key, detail]) =>
              key === this.model || (object(detail) && detail.canonicalModel === this.model),
          ) ??
          (baseModel
            ? entries.find(
                ([key, detail]) =>
                  stripClaudeContextSuffix(key) === baseModel ||
                  (object(detail) &&
                    typeof detail.canonicalModel === 'string' &&
                    stripClaudeContextSuffix(detail.canonicalModel) === baseModel),
              )
            : undefined);
        const detail = match?.[1] ?? (entries.length === 1 ? entries[0][1] : undefined);
        if (object(detail) && positive(detail.contextWindow)) {
          this.window = detail.contextWindow;
          this.publishContext(true);
        }
      }
      if (this.pendingContext) this.publish({ context: this.pendingContext }, true);
      for (const id of this.attempts.keys()) this.settle(id);
      const usageBatches = !isClaudeErrorMessage(value)
        ? this.takeUsageBatches(value.usage, value.uuid)
        : (this.turnUsage.clear(), []);
      for (let i = 0; i < usageBatches.length - 1; i++) {
        this.publish({ usage: { entries: usageBatches[i] } });
      }
      const tailUsage = usageBatches.at(-1);
      this.publish({
        speed: this.speedSnapshot('complete'),
        ...(tailUsage ? { usage: { entries: tailUsage } } : {}),
      });
    }
  }
  /** Passive capacity probe when window_tokens is still unknown on a fresh session. */
  refreshContextWindow(send: (request: Record<string, any>) => void) {
    if (
      this.closed ||
      this.window !== null ||
      !this.sessionId ||
      !this.supportsSummary ||
      this.summaryDisabled ||
      this.pending ||
      this.windowPending
    )
      return;
    const id = 'crossnode-dashboard-window-' + randomUUID();
    const timer = setTimeout(() => {
      if (this.windowPending?.id === id) this.windowPending = undefined;
    }, 1500);
    timer.unref?.();
    this.windowPending = { id, modelEpoch: this.modelEpoch, timer };
    try {
      send({
        type: 'control_request',
        request_id: id,
        request: { subtype: 'get_context_usage', detail: 'summary' },
      });
    } catch {
      clearTimeout(timer);
      this.windowPending = undefined;
    }
  }
  /** Background-only and no token-count API calls. Unsupported versions never receive the request. */
  async refreshContext(send: (request: Record<string, any>) => void): Promise<ClaudeContextReading | undefined> {
    if (this.pending) {
      await this.pending.done;
      return this.closed ? undefined : this.lastContextReading;
    }
    if (
      this.closed ||
      !this.sessionId ||
      !this.supportsSummary ||
      this.summaryDisabled ||
      Date.now() < this.summaryBackoffUntil
    )
      return this.closed ? undefined : this.lastContextReading;
    const id = 'crossnode-dashboard-' + randomUUID();
    let resolve!: () => void;
    const done = new Promise<void>(finish => { resolve = finish; });
    const timer = setTimeout(() => {
      if (this.pending?.id === id) {
        this.pending = undefined;
        // A busy runtime can answer slowly: back off (2s, 4s, … up to 60s), never disable.
        this.backOffSummary();
        resolve();
      }
    }, 1500);
    timer.unref?.();
    this.pending = { id, epoch: this.epoch, timer, done, resolve };
    try {
      send({
        type: 'control_request',
        request_id: id,
        request: { subtype: 'get_context_usage', detail: 'summary' },
      });
    } catch {
      clearTimeout(timer);
      this.pending = undefined;
      this.backOffSummary();
      resolve();
    }
    await done;
    return this.closed ? undefined : this.lastContextReading;
  }
  private backOffSummary() {
    this.summaryTimeouts += 1;
    this.summaryBackoffUntil =
      Date.now() + Math.min(60_000, 2_000 * 2 ** Math.min(5, this.summaryTimeouts - 1));
  }
  receiveControl(value: Record<string, any>): boolean {
    if (
      value.type !== 'control_response' ||
      !object(value.response) ||
      typeof value.response.request_id !== 'string' ||
      !value.response.request_id.startsWith('crossnode-dashboard-')
    )
      return false;
    if (this.windowPending && this.windowPending.id === value.response.request_id) {
      const pending = this.windowPending;
      clearTimeout(pending.timer);
      this.windowPending = undefined;
      if (this.closed || pending.modelEpoch !== this.modelEpoch) return true;
      const context =
        value.response.subtype === 'success'
          ? claudeContextSummary(value.response.response)
          : undefined;
      if (!context) {
        if (value.response.subtype === 'error') this.summaryDisabled = true;
        return true;
      }
      if (context.breakdown) this.lastBreakdown = context.breakdown;
      if (this.window === null) {
        this.window = context.window_tokens;
        if (this.input !== null) {
          this.publishContext(true);
        } else if (!this.compactBoundary && !this.compactCompleted) {
          this.input = context.used_tokens;
          this.inputQuality = 'estimated';
          this.publish({ context }, true);
        }
      } else if (context.breakdown && this.input !== null) {
        this.publishContext(true);
      }
      return true;
    }
    const pending = this.pending;
    if (!pending || pending.id !== value.response.request_id) return true;
    clearTimeout(pending.timer);
    this.pending = undefined;
    pending.resolve();
    if (this.closed || pending.epoch !== this.epoch) return true;
    const context =
      value.response.subtype === 'success'
        ? claudeContextSummary(value.response.response)
        : undefined;
    if (!context) this.summaryDisabled = true;
    else {
      this.summaryTimeouts = 0;
      this.summaryBackoffUntil = 0;
      this.input = context.used_tokens;
      this.inputQuality = context.quality === 'estimated' ? 'estimated' : 'reported';
      this.window = context.window_tokens;
      if (context.breakdown) this.lastBreakdown = context.breakdown;
      this.publish({ context }, true);
    }
    return true;
  }
  close() {
    if (!this.turnEnded) {
      const usageBatches = this.takeUsageBatches();
      for (let i = 0; i < usageBatches.length - 1; i++) {
        this.publish({ usage: { entries: usageBatches[i] } });
      }
      const tailUsage = usageBatches.at(-1);
      this.publish({
        speed: this.speedSnapshot('idle'),
        ...(tailUsage ? { usage: { entries: tailUsage } } : {}),
      });
    }
    this.closed = true;
    this.invalidateRead();
    this.invalidateWindowProbe();
    clearTimeout(this.contextTimer);
    this.pendingContext = undefined;
    this.attempts.clear();
    this.quotaWindows.clear();
    this.turnUsage.clear();
  }
}
