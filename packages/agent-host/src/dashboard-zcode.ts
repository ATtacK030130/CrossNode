import type {
  DashboardContext,
  DashboardContextBreakdown,
  DashboardSpeed,
  DashboardUpdate,
  DashboardUsageEntry,
} from '../../contracts/src/dashboard.ts';
import { performance } from 'node:perf_hooks';
import { SpeedSamples } from './dashboard-speed-samples.ts';
import {
  TurnMessageAccumulator,
  ZcodeRolloutBreakdownTracker,
} from './context-breakdown-parsers.ts';

export type ZcodeDashboardUpdate = Omit<DashboardUpdate, 'provider'> & { provider: 'zcode' };

const object = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= Number.MAX_SAFE_INTEGER;
const positive = (value: unknown): value is number => count(value) && value > 0;

/** Context accounting from ZCode contextUsage or translated usage_update events. */
export function zcodeContextSnapshot(update: unknown): DashboardContext | undefined {
  if (!object(update)) return;
  const used =
    count(update.used)
      ? update.used
      : count(update.usedTokens)
        ? update.usedTokens
        : count(update.contextTokens)
          ? update.contextTokens
          : null;
  const window =
    positive(update.size)
      ? update.size
      : positive(update.contextWindow)
        ? update.contextWindow
        : positive(update.maxTokens)
          ? update.maxTokens
          : null;
  if (used === null && window === null) return;
  return {
    used_tokens: used,
    window_tokens: window,
    used_percent: used !== null && window !== null ? Math.min(100, (used / window) * 100) : null,
    quality: used === null ? 'unavailable' : 'reported',
    ...(used === null ? { reason: 'not_reported' as const } : {}),
  };
}

function extractUsageObject(source: unknown): Record<string, any> | undefined {
  if (!object(source)) return undefined;
  if (object(source.usage)) return source.usage;
  if (
    count(source.inputTokens) ||
    count(source.outputTokens) ||
    count(source.totalTokens) ||
    count(source.promptTokens) ||
    count(source.completionTokens)
  ) {
    return source;
  }
  return undefined;
}

export function zcodeOutputTokens(result: unknown): number | undefined {
  const u = extractUsageObject(result);
  if (!u) return undefined;
  if (count(u.outputTokens)) return u.outputTokens;
  if (count(u.completionTokens)) return u.completionTokens;
  return undefined;
}

export function zcodeUsageEntry(
  result: unknown,
  entryKey: string,
  model?: string,
): DashboardUsageEntry | undefined {
  const u = extractUsageObject(result);
  if (!u) return undefined;
  const rawInput = count(u.inputTokens)
    ? u.inputTokens
    : count(u.promptTokens)
      ? u.promptTokens
      : 0;
  const cacheRead = count(u.cacheReadTokens)
    ? u.cacheReadTokens
    : count(u.cachedReadTokens)
      ? u.cachedReadTokens
      : count(u.cachedInputTokens)
        ? u.cachedInputTokens
        : 0;
  const cacheWrite = count(u.cacheWriteTokens)
    ? u.cacheWriteTokens
    : count(u.cachedWriteTokens)
      ? u.cachedWriteTokens
      : count(u.cacheCreationInputTokens)
        ? u.cacheCreationInputTokens
        : 0;
  const output = count(u.outputTokens)
    ? u.outputTokens
    : count(u.completionTokens)
      ? u.completionTokens
      : 0;
  const rawReasoning = count(u.reasoningTokens)
    ? u.reasoningTokens
    : count(u.thoughtTokens)
      ? u.thoughtTokens
      : 0;
  const reasoning = rawReasoning > 0 ? Math.min(rawReasoning, output || rawReasoning) : 0;
  const rawTotal = count(u.totalTokens) ? u.totalTokens : null;
  let input: number;
  if (rawTotal !== null && rawInput + cacheRead + cacheWrite + output === rawTotal) {
    input = rawInput;
  } else {
    input = Math.max(0, rawInput - cacheRead - cacheWrite);
  }
  const sum = input + cacheRead + cacheWrite + output;
  const total = rawTotal !== null && rawTotal >= sum ? rawTotal : sum;
  if (!count(total) || total <= 0) return undefined;
  return {
    entry_key: entryKey.slice(0, 160),
    ...(model && model.length <= 200 ? { model } : {}),
    input_tokens: input,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    output_tokens: output,
    reasoning_tokens: reasoning,
    total_tokens: total,
    calls: 1,
  };
}

const idle = (phase: DashboardSpeed['phase']): DashboardSpeed => ({
  tokens_per_second: null,
  output_tokens: null,
  duration_ms: null,
  quality: 'unavailable',
  phase,
  basis: 'generation',
});

/**
 * Fast, dependency-free token estimator for mid-turn ZCode speed previews.
 * Never retains or emits input text; calibrated at turn end against real ZCode usage.
 */
export function estimateZcodeTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  let whitespace = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      whitespace++;
    } else {
      other++;
    }
  }
  return cjk * 0.75 + other * 0.30 + whitespace * 0.12;
}

/** Bounded numeric token estimator for tool_call input/args. Never emits raw payload content. */
export function estimateZcodePayloadTokens(value: unknown, charBudget = 262_144): number {
  const budget = { remaining: charBudget };
  const walk = (node: unknown, depth: number): number => {
    if (node === null || node === undefined || depth > 12 || budget.remaining <= 0) return 0;
    if (typeof node === 'string') {
      if (!node.length) return 0;
      const sampleLen = Math.min(node.length, budget.remaining);
      budget.remaining -= sampleLen;
      if (sampleLen === node.length) return estimateZcodeTextTokens(node);
      const sampled = estimateZcodeTextTokens(node.slice(0, sampleLen));
      return sampled + (node.length - sampleLen) * 0.28;
    }
    if (typeof node === 'number' || typeof node === 'boolean') {
      budget.remaining -= 4;
      return 1;
    }
    if (Array.isArray(node)) {
      let total = 0.5;
      for (let i = 0; i < node.length && budget.remaining > 0; i++) {
        total += walk(node[i], depth + 1) + 0.25;
      }
      return total;
    }
    if (typeof node === 'object') {
      let total = 1;
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (budget.remaining <= 0) break;
        const kLen = Math.min(k.length, budget.remaining);
        budget.remaining -= kLen;
        total += kLen * 0.25 + 0.5 + walk(v, depth + 1);
      }
      return total;
    }
    return 0;
  };
  return walk(value, 0);
}

const STREAMING_KEEPALIVE_MS = 2_000;
const LIVE_PUBLISH_INTERVAL_MS = 250;
const LIVE_MIN_DURATION_MS = 250;
const LIVE_MIN_ESTIMATED_TOKENS = 4;
const SEGMENT_MIN_TOKENS = 2;
const PURE_TOOL_MIN_TOKENS = 4;
const PURE_TOOL_MIN_DURATION_MS = 100;
const CALIBRATION_MIN_OFFICIAL_TOKENS = 15;
const CALIBRATION_MIN_ESTIMATED_TOKENS = 10;
const CALIBRATION_MIN_FACTOR = 0.3;
const CALIBRATION_MAX_FACTOR = 3.0;
const CALIBRATION_EWMA_ALPHA = 0.35;

interface ActiveSegment {
  startMono: number;
  lastChunkMono: number;
  chunkCount: number;
  rawTokens: number;
  sampleAt?: number;
}

interface CompletedSegment {
  durationMs: number;
  rawEstimatedTokens: number;
  estimatedTokens: number;
  sampleAt?: number;
  pureTool?: boolean;
}

const roundTokens = (value: number): number => Math.max(1, Math.round(value));

function chunkText(update: Record<string, any>): string {
  if (typeof update.text === 'string') return update.text;
  if (object(update.content) && typeof update.content.text === 'string') return update.content.text;
  return '';
}

function toolCallRawTokens(update: Record<string, any>): number {
  let total = 0;
  if (typeof update.name === 'string' && update.name) {
    total += estimateZcodeTextTokens(update.name) + 2;
  } else if (typeof update.title === 'string' && update.title) {
    total += estimateZcodeTextTokens(update.title) + 2;
  }
  if (update.rawInput !== undefined) {
    total += estimateZcodePayloadTokens(update.rawInput);
  }
  return total;
}

export class ZcodeDashboardCollector {
  private readonly samples = new SpeedSamples();
  private readonly rolloutTracker = new ZcodeRolloutBreakdownTracker();
  private readonly messageAcc = new TurnMessageAccumulator();
  private dataBaseDir?: string;
  private sessionId?: string;
  private lastContext?: string;
  private latestRolloutBreakdown?: DashboardContextBreakdown;
  private lastPublishedContext?: DashboardContext;
  private lastPublishedContextSessionId?: string;
  private lastBreakdownKey?: string;
  private rolloutRefreshing = false;
  private rolloutRefreshAgain = false;
  private activeSegment?: ActiveSegment;
  private turnSegments: CompletedSegment[] = [];
  private duration = 0;
  private estimatedOutput = 0;
  private activeTools = new Set<string>();
  private seenToolTokens = new Map<string, number>();
  private idleSinceMono?: number;
  private fallbackToolDuration = 0;
  private inTurn = false;
  private speedPhase?: DashboardSpeed['phase'];
  private lastStreamingPublishAt = -Infinity;
  private lastLivePublishMono = -Infinity;
  private calibrationFactor = 1;
  private calibrationModel?: string;
  private turnCount = 0;
  private modelCallCount = 0;
  private turnUsageEntries = 0;
  private closed = false;
  private readonly emit: (update: DashboardUpdate) => void;
  private readonly model: () => string | undefined;
  private readonly now: () => number;
  private readonly monotonicNow: () => number;

  constructor(
    emit: (update: DashboardUpdate) => void,
    model: () => string | undefined,
    now = () => Date.now(),
    monotonicNow = () => performance.now(),
  ) {
    this.emit = emit;
    this.model = model;
    this.now = now;
    this.monotonicNow = monotonicNow;
  }

  private publish(partial: {
    context?: DashboardContext;
    speed?: DashboardSpeed;
    usage?: DashboardUpdate['usage'];
  }) {
    if (this.closed) return;
    const model = this.model();
    const speed = partial.speed ? this.samples.attach(partial.speed) : undefined;
    if (speed) {
      this.speedPhase = speed.phase;
      if (speed.phase === 'streaming') this.lastStreamingPublishAt = this.monotonicNow();
    }
    this.emit({
      version: 1,
      provider: 'zcode' as DashboardUpdate['provider'],
      observed_at: new Date(this.now()).toISOString(),
      ...(this.sessionId && this.sessionId.length <= 200
        ? { native_session_id: this.sessionId }
        : {}),
      ...(model && model.length <= 200 ? { model } : {}),
      ...(partial.context ? { context: partial.context } : {}),
      ...(speed ? { speed } : {}),
      ...(partial.usage ? { usage: partial.usage } : {}),
    });
  }

  private currentProgressSpeed(
    phase: DashboardSpeed['phase'],
    liveEstTokens = 0,
    liveDurationMs = 0,
  ): DashboardSpeed {
    const totalEst = this.estimatedOutput + liveEstTokens;
    const totalDur = this.duration + liveDurationMs;
    if (totalEst > 0 && totalDur > 0) {
      const tokens = roundTokens(totalEst);
      return {
        tokens_per_second: tokens / (totalDur / 1000),
        output_tokens: tokens,
        duration_ms: totalDur,
        quality: 'estimated',
        phase,
        basis: 'generation',
      };
    }
    return idle(phase);
  }

  private upsertSegmentSample(
    existingAt: number | undefined,
    estTokens: number,
    durationMs: number,
  ): number | undefined {
    const rounded = roundTokens(estTokens);
    if (existingAt !== undefined) {
      this.samples.update(existingAt, rounded, durationMs);
      return existingAt;
    }
    return this.samples.add(rounded, durationMs, this.now());
  }

  private closeActiveSegment(endMono: number, isTurnEnd: boolean): boolean {
    const seg = this.activeSegment;
    if (!seg) return false;
    this.activeSegment = undefined;
    const endPoint = isTurnEnd ? seg.lastChunkMono : Math.max(seg.lastChunkMono, endMono);
    const dur = Math.max(0, endPoint - seg.startMono);
    const est = seg.rawTokens * this.calibrationFactor;
    if (dur > 0 && est >= SEGMENT_MIN_TOKENS) {
      this.duration += dur;
      this.estimatedOutput += est;
      const sampleAt = this.upsertSegmentSample(seg.sampleAt, est, dur);
      this.turnSegments.push({
        durationMs: dur,
        rawEstimatedTokens: seg.rawTokens,
        estimatedTokens: est,
        sampleAt,
      });
      return sampleAt !== undefined;
    }
    if (seg.sampleAt !== undefined && dur > 0 && est > 0) {
      this.samples.update(seg.sampleAt, roundTokens(est), dur);
      return true;
    }
    return false;
  }

  private measureToolCallDelta(update: Record<string, any>): number {
    const total = toolCallRawTokens(update);
    const id =
      typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined;
    if (!id) return total;
    const prev = this.seenToolTokens.get(id) ?? 0;
    if (total <= prev) return 0;
    this.seenToolTokens.set(id, total);
    return total - prev;
  }

  private foldIntoLatestSegment(deltaRaw: number): boolean {
    if (deltaRaw <= 0 || this.turnSegments.length === 0) return false;
    const latest = this.turnSegments[this.turnSegments.length - 1]!;
    const deltaEst = deltaRaw * this.calibrationFactor;
    latest.rawEstimatedTokens += deltaRaw;
    latest.estimatedTokens += deltaEst;
    this.estimatedOutput += deltaEst;
    if (latest.durationMs > 0) {
      latest.sampleAt = this.upsertSegmentSample(
        latest.sampleAt,
        latest.estimatedTokens,
        latest.durationMs,
      );
      return latest.sampleAt !== undefined;
    }
    return false;
  }

  private calibrateWithOfficialOutput(officialOutput: number, totalDurationMs: number): void {
    const totalRaw = this.turnSegments.reduce((acc, s) => acc + s.rawEstimatedTokens, 0);
    const totalEst = this.turnSegments.reduce((acc, s) => acc + s.estimatedTokens, 0);
    if (
      officialOutput >= CALIBRATION_MIN_OFFICIAL_TOKENS &&
      totalRaw >= CALIBRATION_MIN_ESTIMATED_TOKENS
    ) {
      const ratio = officialOutput / totalRaw;
      const clamped = Math.max(CALIBRATION_MIN_FACTOR, Math.min(CALIBRATION_MAX_FACTOR, ratio));
      this.calibrationFactor =
        this.calibrationFactor * (1 - CALIBRATION_EWMA_ALPHA) + clamped * CALIBRATION_EWMA_ALPHA;
    }
    if (this.turnSegments.length === 0) {
      if (officialOutput > 0 && totalDurationMs > 0) {
        this.samples.add(officialOutput, totalDurationMs, this.now());
      }
      return;
    }
    const scale = totalEst > 0 ? officialOutput / totalEst : 0;
    let allocated = 0;
    let calibratedCount = 0;
    for (let i = 0; i < this.turnSegments.length; i++) {
      const seg = this.turnSegments[i]!;
      if (seg.durationMs <= 0) continue;
      const isLast = i === this.turnSegments.length - 1;
      const segTokens = isLast
        ? Math.max(1, officialOutput - allocated)
        : Math.max(1, Math.round(seg.estimatedTokens * scale));
      allocated += segTokens;
      seg.sampleAt = this.upsertSegmentSample(seg.sampleAt, segTokens, seg.durationMs);
      if (seg.sampleAt !== undefined) calibratedCount++;
    }
    if (calibratedCount === 0 && officialOutput > 0 && totalDurationMs > 0) {
      this.samples.add(officialOutput, totalDurationMs, this.now());
    }
  }

  setDataBaseDir(dir: string | undefined) {
    this.dataBaseDir = typeof dir === 'string' && dir.trim() ? dir : undefined;
  }

  observeUserPrompt(text: string, attachmentCount?: number) {
    if (this.closed) return;
    if (text) this.messageAcc.addUserText(text);
    if (attachmentCount && attachmentCount > 0) {
      this.messageAcc.addAttachmentCount(attachmentCount);
    }
  }

  onCompacted() {
    this.rolloutTracker.reset();
    this.messageAcc.reset();
    this.latestRolloutBreakdown = undefined;
    this.lastPublishedContext = undefined;
    this.lastPublishedContextSessionId = undefined;
    this.lastBreakdownKey = undefined;
    this.lastContext = undefined;
  }

  setSession(sessionId: string | undefined) {
    if (!sessionId) return;
    const changed = this.sessionId !== undefined && this.sessionId !== sessionId;
    this.sessionId = sessionId;
    if (changed) {
      this.rolloutTracker.reset();
      this.messageAcc.reset();
      this.latestRolloutBreakdown = undefined;
      this.lastPublishedContext = undefined;
      this.lastPublishedContextSessionId = undefined;
      this.lastBreakdownKey = undefined;
      this.lastContext = undefined;
    }
  }

  private currentBreakdown(): DashboardContextBreakdown | undefined {
    const rollout = this.latestRolloutBreakdown;
    const live = this.messageAcc.toBreakdown();
    if (!rollout) return live;
    if (!live) return rollout;
    const rolloutHasMessages = rollout.categories.some((c) => c.id === 'messages' && c.tokens > 0);
    if (rolloutHasMessages) return rollout;
    const liveMsg = live.categories.find((c) => c.id === 'messages');
    if (!liveMsg || liveMsg.tokens <= 0) return rollout;
    return {
      basis: 'parsed',
      categories: [...rollout.categories, liveMsg],
      details: {
        ...(rollout.details ?? {}),
        ...(live.details?.message_breakdown ? { message_breakdown: live.details.message_breakdown } : {}),
      },
    };
  }

  private prepareContextUpdate(context: DashboardContext | undefined): {
    contextToPublish?: DashboardContext;
    shouldRefreshRollout: boolean;
  } {
    if (!context) return { shouldRefreshRollout: false };
    if (context.used_tokens !== null) {
      const breakdown = this.currentBreakdown();
      const enriched: DashboardContext = breakdown ? { ...context, breakdown } : context;
      this.lastPublishedContext = context;
      this.lastPublishedContextSessionId = this.sessionId;
      const key = JSON.stringify(enriched);
      if (key !== this.lastContext) {
        this.lastContext = key;
        this.lastBreakdownKey = breakdown ? JSON.stringify(breakdown) : undefined;
        return { contextToPublish: enriched, shouldRefreshRollout: true };
      }
      return { shouldRefreshRollout: true };
    }
    this.lastPublishedContext = undefined;
    this.lastPublishedContextSessionId = undefined;
    this.lastBreakdownKey = undefined;
    const key = JSON.stringify(context);
    if (key !== this.lastContext) {
      this.lastContext = key;
      return { contextToPublish: context, shouldRefreshRollout: false };
    }
    return { shouldRefreshRollout: false };
  }

  private scheduleRolloutRefresh() {
    if (this.closed || !this.dataBaseDir || !this.sessionId) return;
    if (this.rolloutRefreshing) {
      this.rolloutRefreshAgain = true;
      return;
    }
    this.rolloutRefreshing = true;
    void (async () => {
      try {
        while (!this.closed) {
          this.rolloutRefreshAgain = false;
          const dataBaseDir = this.dataBaseDir;
          const sessionId = this.sessionId;
          if (!dataBaseDir || !sessionId) break;
          const breakdown = await this.rolloutTracker.refresh(dataBaseDir, sessionId);
          if (!this.closed && breakdown && this.sessionId === sessionId) {
            this.latestRolloutBreakdown = breakdown;
            const combined = this.currentBreakdown();
            if (
              combined &&
              this.lastPublishedContext &&
              this.lastPublishedContext.used_tokens !== null &&
              this.lastPublishedContextSessionId === sessionId
            ) {
              const key = JSON.stringify(combined);
              if (key !== this.lastBreakdownKey) {
                this.lastBreakdownKey = key;
                const nextContext: DashboardContext = {
                  ...this.lastPublishedContext,
                  breakdown: combined,
                };
                this.lastContext = JSON.stringify(nextContext);
                this.publish({ context: nextContext });
              }
            }
          }
          if (!this.rolloutRefreshAgain) break;
        }
      } catch {
        /* Rollout parsing is best-effort and must never interrupt the runtime. */
      } finally {
        this.rolloutRefreshing = false;
        if (this.rolloutRefreshAgain && !this.closed) {
          this.rolloutRefreshAgain = false;
          this.scheduleRolloutRefresh();
        }
      }
    })();
  }

  beginTurn(sessionId: string | undefined) {
    this.setSession(sessionId);
    const model = this.model();
    if (model && this.calibrationModel && model !== this.calibrationModel) {
      this.calibrationFactor = 1;
    }
    if (model) this.calibrationModel = model;
    this.turnCount++;
    this.turnUsageEntries = 0;
    this.activeSegment = undefined;
    this.turnSegments = [];
    this.duration = 0;
    this.estimatedOutput = 0;
    this.activeTools.clear();
    this.seenToolTokens.clear();
    this.idleSinceMono = this.monotonicNow();
    this.fallbackToolDuration = 0;
    this.inTurn = true;
    this.speedPhase = undefined;
    this.lastStreamingPublishAt = -Infinity;
    this.lastLivePublishMono = -Infinity;
    this.publish({ speed: idle('streaming') });
  }

  /** Observe a ZCode `model_request_completed` event carrying real provider token/latency metrics. */
  observeModelRequestCompleted(payload: unknown) {
    if (this.closed || !object(payload)) return;
    this.modelCallCount++;
    const entry = zcodeUsageEntry(
      payload,
      `zcode:call:${this.turnCount}:${this.modelCallCount}`,
      this.model(),
    );
    const context = zcodeContextSnapshot(payload);
    const { contextToPublish, shouldRefreshRollout } = this.prepareContextUpdate(context);
    const output = zcodeOutputTokens(payload);
    const rawDuration = positive(payload.durationMs)
      ? payload.durationMs
      : positive(payload.duration)
        ? payload.duration
        : undefined;
    const ttft = count(payload.timeToFirstContentMs) ? payload.timeToFirstContentMs : 0;
    const generationMs =
      rawDuration !== undefined
        ? Math.max(1, rawDuration > ttft ? rawDuration - ttft : rawDuration)
        : undefined;

    let speed: DashboardSpeed | undefined;
    if (output && output > 0 && generationMs && generationMs > 0) {
      this.samples.add(output, generationMs, this.now());
      speed = {
        tokens_per_second: output / (generationMs / 1000),
        output_tokens: output,
        duration_ms: generationMs,
        quality: 'reported',
        phase: this.inTurn ? 'streaming' : 'complete',
        basis: 'generation',
      };
    }

    if (entry) this.turnUsageEntries++;
    if (contextToPublish || speed || entry) {
      this.publish({
        ...(contextToPublish ? { context: contextToPublish } : {}),
        ...(speed ? { speed } : {}),
        ...(entry ? { usage: { entries: [entry] } } : {}),
      });
    }
    if (shouldRefreshRollout) {
      this.scheduleRolloutRefresh();
    }
  }

  /** Observes one translated ACP-shaped session/update payload. */
  observe(update: unknown) {
    if (this.closed || !object(update)) return;
    const kind = update.sessionUpdate;
    if (kind === 'usage_update') {
      const context = zcodeContextSnapshot(update);
      const { contextToPublish, shouldRefreshRollout } = this.prepareContextUpdate(context);
      if (contextToPublish) {
        this.publish({ context: contextToPublish });
      }
      if (shouldRefreshRollout) {
        this.scheduleRolloutRefresh();
      }
      return;
    }
    if (!this.inTurn) return;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const mono = this.monotonicNow();
      const text = chunkText(update);
      if (text) this.messageAcc.addAssistantText(text);
      const rawDelta = estimateZcodeTextTokens(text);
      if (!this.activeSegment) {
        this.activeSegment = {
          startMono: mono,
          lastChunkMono: mono,
          chunkCount: 1,
          rawTokens: rawDelta,
        };
      } else {
        this.activeSegment.lastChunkMono = mono;
        this.activeSegment.chunkCount++;
        this.activeSegment.rawTokens += rawDelta;
      }
      const segDuration = Math.max(0, mono - this.activeSegment.startMono);
      const segEst = this.activeSegment.rawTokens * this.calibrationFactor;
      if (segDuration >= LIVE_MIN_DURATION_MS && segEst >= LIVE_MIN_ESTIMATED_TOKENS) {
        if (
          this.activeSegment.sampleAt === undefined ||
          this.speedPhase !== 'streaming' ||
          mono - this.lastLivePublishMono >= LIVE_PUBLISH_INTERVAL_MS
        ) {
          this.activeSegment.sampleAt = this.upsertSegmentSample(
            this.activeSegment.sampleAt,
            segEst,
            segDuration,
          );
          this.lastLivePublishMono = mono;
          this.publish({ speed: this.currentProgressSpeed('streaming', segEst, segDuration) });
        }
      } else if (
        this.speedPhase !== 'streaming' ||
        mono - this.lastStreamingPublishAt >= STREAMING_KEEPALIVE_MS
      ) {
        this.publish({ speed: this.currentProgressSpeed('streaming') });
      }
    } else if (kind === 'tool_call') {
      const mono = this.monotonicNow();
      const toolCallId =
        typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined;
      const terminal =
        update.status === 'completed' ||
        update.status === 'failed' ||
        update.status === 'cancelled';
      const wasToolsIdle = this.activeTools.size === 0;
      const toolRawDelta = this.measureToolCallDelta(update);
      this.messageAcc.addToolCallPayload({
        ...(typeof update.name === 'string' && update.name
          ? { name: update.name }
          : typeof update.title === 'string' && update.title
            ? { name: update.title }
            : {}),
        ...(update.rawInput !== undefined ? { input: update.rawInput } : {}),
      });
      if (update.rawOutput !== undefined) {
        this.messageAcc.addToolResultPayload(update.rawOutput);
      } else if (update.output !== undefined) {
        this.messageAcc.addToolResultPayload(update.output);
      }
      let sampleUpdated = false;
      if (this.activeSegment) {
        this.activeSegment.rawTokens += toolRawDelta;
        sampleUpdated = this.closeActiveSegment(mono, false);
      } else if (toolRawDelta > 0) {
        if (!wasToolsIdle && this.turnSegments.length > 0) {
          sampleUpdated = this.foldIntoLatestSegment(toolRawDelta);
        } else if (wasToolsIdle) {
          const gapMs =
            this.idleSinceMono !== undefined ? Math.max(0, mono - this.idleSinceMono) : 0;
          const estTool = toolRawDelta * this.calibrationFactor;
          if (estTool >= PURE_TOOL_MIN_TOKENS && gapMs >= PURE_TOOL_MIN_DURATION_MS) {
            this.duration += gapMs;
            this.estimatedOutput += estTool;
            const sampleAt = this.upsertSegmentSample(undefined, estTool, gapMs);
            this.turnSegments.push({
              durationMs: gapMs,
              rawEstimatedTokens: toolRawDelta,
              estimatedTokens: estTool,
              sampleAt,
              pureTool: true,
            });
            sampleUpdated = sampleAt !== undefined;
          } else if (gapMs > 0) {
            this.fallbackToolDuration += gapMs;
          }
        }
      }
      if (toolCallId) {
        if (terminal) {
          this.activeTools.delete(toolCallId);
          if (this.activeTools.size === 0) this.idleSinceMono = mono;
        } else {
          this.activeTools.add(toolCallId);
        }
      }
      if (sampleUpdated || this.samples.unsent || this.speedPhase !== 'idle') {
        this.publish({ speed: this.currentProgressSpeed('idle') });
      }
    } else if (kind === 'tool_call_update') {
      const mono = this.monotonicNow();
      const toolCallId =
        typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined;
      const toolRawDelta = this.measureToolCallDelta(update);
      if (toolRawDelta > 0) {
        this.messageAcc.addTokens('tool_call_tokens', toolRawDelta);
      }
      const isTerminal =
        update.status === 'completed' ||
        update.status === 'failed' ||
        update.status === 'cancelled';
      const toolOutput = update.rawOutput !== undefined ? update.rawOutput : update.output;
      if (toolOutput !== undefined && (isTerminal || update.status === undefined)) {
        this.messageAcc.addToolResultPayload(toolOutput);
      }
      let sampleUpdated = false;
      if (toolRawDelta > 0) {
        if (this.activeSegment) {
          this.activeSegment.rawTokens += toolRawDelta;
        } else if (
          toolCallId &&
          this.activeTools.has(toolCallId) &&
          this.turnSegments.length > 0
        ) {
          sampleUpdated = this.foldIntoLatestSegment(toolRawDelta);
        }
      }
      if (
        toolCallId &&
        (update.status === 'completed' ||
          update.status === 'failed' ||
          update.status === 'cancelled')
      ) {
        this.activeTools.delete(toolCallId);
        if (this.activeTools.size === 0) this.idleSinceMono = mono;
      }
      if (sampleUpdated) {
        this.publish({ speed: this.currentProgressSpeed(this.speedPhase ?? 'idle') });
      }
    }
  }

  private settleTurn(result: unknown, phase: 'complete' | 'idle') {
    if (!this.inTurn) return;
    this.inTurn = false;
    this.closeActiveSegment(this.monotonicNow(), true);
    const output = zcodeOutputTokens(result);
    const resultDuration =
      object(result) && positive(result.durationMs)
        ? result.durationMs
        : object(result) && positive(result.duration)
          ? result.duration
          : undefined;
    let totalDuration = this.duration;
    if (totalDuration <= 0 && output !== undefined && output > 0) {
      if (this.fallbackToolDuration > 0) totalDuration = this.fallbackToolDuration;
      else if (resultDuration !== undefined) totalDuration = resultDuration;
    }
    const officialAvailable = output !== undefined && output > 0 && totalDuration > 0;
    // Avoid double-counting usage when per-call `model_request_completed` entries were already emitted.
    const usageEntry =
      this.turnUsageEntries === 0
        ? zcodeUsageEntry(result, `zcode:turn:${this.turnCount}`, this.model())
        : undefined;
    const context = zcodeContextSnapshot(result);
    const { contextToPublish, shouldRefreshRollout } = this.prepareContextUpdate(context);

    if (officialAvailable) {
      this.calibrateWithOfficialOutput(output, totalDuration);
      this.publish({
        ...(contextToPublish ? { context: contextToPublish } : {}),
        speed: {
          tokens_per_second: output / (totalDuration / 1000),
          output_tokens: output,
          duration_ms: totalDuration,
          quality: 'reported',
          phase,
          basis: 'generation',
        },
        ...(usageEntry ? { usage: { entries: [usageEntry] } } : {}),
      });
      if (shouldRefreshRollout || (this.lastPublishedContext && this.lastPublishedContext.used_tokens !== null)) {
        this.scheduleRolloutRefresh();
      }
      return;
    }
    if (this.estimatedOutput > 0 && totalDuration > 0) {
      if (!this.turnSegments.some((seg) => seg.sampleAt !== undefined)) {
        this.samples.add(roundTokens(this.estimatedOutput), totalDuration, this.now());
      }
      this.publish({
        ...(contextToPublish ? { context: contextToPublish } : {}),
        speed: this.currentProgressSpeed(phase),
        ...(usageEntry ? { usage: { entries: [usageEntry] } } : {}),
      });
      if (shouldRefreshRollout || (this.lastPublishedContext && this.lastPublishedContext.used_tokens !== null)) {
        this.scheduleRolloutRefresh();
      }
      return;
    }
    this.publish({
      ...(contextToPublish ? { context: contextToPublish } : {}),
      speed: idle(phase),
      ...(usageEntry ? { usage: { entries: [usageEntry] } } : {}),
    });
    if (shouldRefreshRollout || (this.lastPublishedContext && this.lastPublishedContext.used_tokens !== null)) {
      this.scheduleRolloutRefresh();
    }
  }

  finishTurn(result: unknown) {
    this.settleTurn(result, 'complete');
  }

  abortTurn(result?: unknown) {
    this.settleTurn(result, 'idle');
  }

  close() {
    this.abortTurn();
    this.closed = true;
    this.rolloutRefreshAgain = false;
    this.lastPublishedContext = undefined;
    this.lastPublishedContextSessionId = undefined;
  }
}
