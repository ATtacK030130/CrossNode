import type {
  DashboardContext,
  DashboardContextBreakdown,
  DashboardSpeed,
  DashboardUpdate,
} from '../../contracts/src/dashboard.ts';
import {
  PiSessionBreakdownTracker,
  TurnMessageAccumulator,
  estimateContextPayloadTokens,
} from './context-breakdown-parsers.ts';
import { SpeedSamples } from './dashboard-speed-samples.ts';

export type PiDashboardUpdate = Omit<DashboardUpdate, 'provider'> & { provider: 'pi' };

const nonNeg = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

const pos = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null;

const estimateTokens = (text: string): number => Math.max(1, Math.round(text.length / 4));

const breakdownMessagesTokens = (breakdown: DashboardContextBreakdown | undefined): number => {
  if (!breakdown) return 0;
  const cat = breakdown.categories.find((c) => c.id === 'messages');
  return cat ? cat.tokens : 0;
};

const idleSpeed = (phase: DashboardSpeed['phase']): DashboardSpeed => ({
  tokens_per_second: null,
  output_tokens: null,
  duration_ms: null,
  quality: 'unavailable',
  phase,
  basis: 'generation',
});

export class PiDashboardCollector {
  private readonly samples = new SpeedSamples();
  private readonly sessionTracker = new PiSessionBreakdownTracker();
  private readonly messageAcc = new TurnMessageAccumulator();
  private readonly seenToolCallIds = new Set<string>();
  private readonly seenToolResultIds = new Set<string>();
  private readonly emit: (update: DashboardUpdate) => void;
  private readonly model: () => string | undefined;
  private readonly now: () => number;
  private readonly monotonicNow: () => number;
  private sessionId?: string;
  private sessionFile?: string;
  private latestFileBreakdown?: DashboardContextBreakdown;
  private lastContext?: DashboardContext;
  private lastBreakdownKey = '';
  private generation = 0;
  private refreshInFlight = false;
  private refreshPending = false;
  private closed = false;
  private turnCount = 0;
  private messageSeq = 0;
  private streamStartMono?: number;
  private lastChunkMono?: number;
  private streamEstTokens = 0;
  private lastLivePublishMono = -Infinity;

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

  setSession(sessionId: string) {
    if (this.sessionId && this.sessionId !== sessionId) {
      this.resetBreakdownState();
    }
    this.sessionId = sessionId;
  }

  setSessionFile(file: string | undefined) {
    if (file === this.sessionFile) return;
    this.sessionFile = file;
    this.generation++;
    this.sessionTracker.reset();
    this.latestFileBreakdown = undefined;
    this.lastBreakdownKey = '';
    if (file && !this.closed) this.scheduleSessionRefresh();
  }

  observeUserPrompt(text: string, attachmentCount?: number) {
    if (this.closed) return;
    if (text) this.messageAcc.addUserText(text);
    if (attachmentCount && attachmentCount > 0) this.messageAcc.addAttachmentCount(attachmentCount);
  }

  observeToolCall(id: string | undefined, payload: unknown) {
    if (this.closed) return;
    if (id) {
      if (this.seenToolCallIds.has(id)) return;
      this.seenToolCallIds.add(id);
    }
    this.messageAcc.addToolCallPayload(payload);
  }

  observeToolResult(id: string | undefined, payload: unknown) {
    if (this.closed) return;
    if (id) {
      if (this.seenToolResultIds.has(id)) return;
      this.seenToolResultIds.add(id);
    }
    this.messageAcc.addToolResultPayload(payload);
  }

  onCompacted() {
    this.resetBreakdownState();
  }

  private resetBreakdownState() {
    this.generation++;
    this.messageAcc.reset();
    this.sessionTracker.reset();
    this.latestFileBreakdown = undefined;
    this.lastContext = undefined;
    this.lastBreakdownKey = '';
    this.seenToolCallIds.clear();
    this.seenToolResultIds.clear();
  }

  private bestBreakdown(): DashboardContextBreakdown | undefined {
    const fileBd = this.latestFileBreakdown;
    const liveBd = this.messageAcc.toBreakdown();
    if (fileBd && liveBd) {
      return breakdownMessagesTokens(fileBd) >= breakdownMessagesTokens(liveBd) ? fileBd : liveBd;
    }
    return fileBd ?? liveBd;
  }

  private accumulateAssistantMessage(message: Record<string, unknown>) {
    const content = message.content;
    if (typeof content === 'string') {
      this.messageAcc.addAssistantText(content);
      return;
    }
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (typeof block === 'string') {
        this.messageAcc.addAssistantText(block);
        continue;
      }
      if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
      const b = block as Record<string, unknown>;
      const type = typeof b.type === 'string' ? b.type : '';
      if (
        type === 'toolCall' ||
        type === 'tool_use' ||
        type === 'tool_call' ||
        type === 'function_call'
      ) {
        const id =
          typeof b.id === 'string' && b.id
            ? b.id
            : typeof b.toolCallId === 'string' && b.toolCallId
              ? b.toolCallId
              : undefined;
        this.observeToolCall(id, {
          name: b.name,
          arguments: b.arguments ?? b.input,
        });
      } else if (type === 'thinking' || type === 'reasoning') {
        const text =
          typeof b.thinking === 'string'
            ? b.thinking
            : typeof b.text === 'string'
              ? b.text
              : '';
        if (text) this.messageAcc.addAssistantText(text);
      } else if (
        type === 'image' ||
        type === 'input_image' ||
        type === 'image_url' ||
        type === 'document'
      ) {
        this.messageAcc.addAttachmentCount(1);
      } else if (typeof b.text === 'string') {
        this.messageAcc.addAssistantText(b.text);
      } else {
        const est = estimateContextPayloadTokens(b);
        this.messageAcc.addTokens('assistant_tokens', est.textTokens);
        this.messageAcc.addTokens('attachment_tokens', est.attachmentTokens);
      }
    }
  }

  private scheduleSessionRefresh() {
    if (this.closed || !this.sessionFile) return;
    if (this.refreshInFlight) {
      this.refreshPending = true;
      return;
    }
    this.refreshInFlight = true;
    this.refreshPending = false;
    const targetFile = this.sessionFile;
    const gen = this.generation;
    void this.sessionTracker
      .refresh(targetFile)
      .then((parsed) => {
        if (this.closed || gen !== this.generation || targetFile !== this.sessionFile) return;
        if (parsed) this.latestFileBreakdown = parsed;
        if (!this.lastContext || this.lastContext.used_tokens === null) return;
        const breakdown = this.bestBreakdown();
        const key = breakdown ? JSON.stringify(breakdown) : '';
        if (breakdown && key !== this.lastBreakdownKey) {
          this.lastBreakdownKey = key;
          const nextContext: DashboardContext = { ...this.lastContext, breakdown };
          this.lastContext = nextContext;
          this.publish({ context: nextContext });
        }
      })
      .catch(() => {
        /* Best-effort session file parsing must never fail a turn. */
      })
      .finally(() => {
        this.refreshInFlight = false;
        if (this.refreshPending && !this.closed) {
          this.refreshPending = false;
          this.scheduleSessionRefresh();
        }
      });
  }

  beginTurn(sessionId?: string) {
    if (sessionId) this.setSession(sessionId);
    this.turnCount++;
    this.streamStartMono = undefined;
    this.lastChunkMono = undefined;
    this.streamEstTokens = 0;
    this.lastLivePublishMono = -Infinity;
  }

  observeDelta(text: string) {
    if (this.closed || !text) return;
    const mono = this.monotonicNow();
    if (this.streamStartMono === undefined) this.streamStartMono = mono;
    this.lastChunkMono = mono;
    this.streamEstTokens += estimateTokens(text);
    const dur = mono - this.streamStartMono;
    if (dur >= 150 && mono - this.lastLivePublishMono >= 250) {
      this.lastLivePublishMono = mono;
      this.publish({
        speed: {
          tokens_per_second: this.streamEstTokens / (dur / 1000),
          output_tokens: this.streamEstTokens,
          duration_ms: Math.round(dur),
          quality: 'estimated',
          phase: 'streaming',
          basis: 'generation',
        },
      });
    }
  }

  observeAssistantMessageEnd(message: Record<string, unknown>, contextWindow?: number) {
    if (this.closed) return;
    const usage =
      message.usage && typeof message.usage === 'object' && !Array.isArray(message.usage)
        ? (message.usage as Record<string, unknown>)
        : undefined;
    if (!usage) return;

    const input = nonNeg(usage.input) ?? 0;
    const output = nonNeg(usage.output) ?? 0;
    const cacheRead = nonNeg(usage.cacheRead) ?? 0;
    const cacheWrite = nonNeg(usage.cacheWrite) ?? 0;
    const total = nonNeg(usage.totalTokens) ?? input + output + cacheRead + cacheWrite;
    if (total <= 0 && output <= 0) return;

    const mono = this.monotonicNow();
    let speed: DashboardSpeed | undefined;
    if (this.streamStartMono !== undefined && output > 0) {
      const endMono = Math.max(this.lastChunkMono ?? mono, this.streamStartMono + 1);
      const dur = Math.max(1, Math.round(endMono - this.streamStartMono));
      this.samples.add(output, dur, this.now());
      speed = {
        tokens_per_second: output / (dur / 1000),
        output_tokens: output,
        duration_ms: dur,
        quality: 'reported',
        phase: 'complete',
        basis: 'generation',
      };
    }
    this.streamStartMono = undefined;
    this.lastChunkMono = undefined;
    this.streamEstTokens = 0;

    this.accumulateAssistantMessage(message);

    this.messageSeq++;
    const key = `pi:${this.sessionId ?? 'session'}:t${this.turnCount}:m${this.messageSeq}`;
    const usedContext = input + cacheRead + cacheWrite;
    const win = pos(contextWindow);
    const breakdown = usedContext > 0 ? this.bestBreakdown() : undefined;
    const context: DashboardContext | undefined =
      usedContext > 0
        ? {
            used_tokens: usedContext,
            window_tokens: win,
            used_percent: win ? Math.min(100, (usedContext / win) * 100) : null,
            quality: 'reported',
            ...(breakdown ? { breakdown } : {}),
          }
        : undefined;
    if (context) {
      this.lastContext = context;
      this.lastBreakdownKey = breakdown ? JSON.stringify(breakdown) : '';
    }

    this.publish({
      ...(context ? { context } : {}),
      ...(speed ? { speed } : {}),
      usage: {
        entries: [
          {
            entry_key: key,
            input_tokens: input,
            output_tokens: output,
            reasoning_tokens: 0,
            cache_read_tokens: cacheRead,
            cache_write_tokens: cacheWrite,
            total_tokens: total,
            calls: 1,
          },
        ],
      },
    });
    if (context) this.scheduleSessionRefresh();
  }

  observeSessionStats(stats: Record<string, unknown>, afterCompact = false) {
    if (this.closed) return;
    if (afterCompact) this.onCompacted();
    const ctx =
      stats.contextUsage && typeof stats.contextUsage === 'object' && !Array.isArray(stats.contextUsage)
        ? (stats.contextUsage as Record<string, unknown>)
        : undefined;
    if (!ctx) return;

    const used = nonNeg(ctx.tokens);
    const win = pos(ctx.contextWindow);
    const pct =
      typeof ctx.percent === 'number' && Number.isFinite(ctx.percent)
        ? Math.max(0, Math.min(100, ctx.percent))
        : used !== null && win
          ? Math.min(100, (used / win) * 100)
          : null;

    const breakdown = used !== null ? this.bestBreakdown() : undefined;
    const context: DashboardContext = {
      used_tokens: used,
      window_tokens: win,
      used_percent: pct,
      quality: used !== null ? 'estimated' : 'unavailable',
      ...(used === null && afterCompact ? { reason: 'compacted' as const } : {}),
      ...(breakdown ? { breakdown } : {}),
    };
    if (used !== null) {
      this.lastContext = context;
      this.lastBreakdownKey = breakdown ? JSON.stringify(breakdown) : '';
    } else {
      this.lastContext = undefined;
      this.lastBreakdownKey = '';
    }

    this.publish({ context });
    if (used !== null) this.scheduleSessionRefresh();
  }

  finishTurn() {
    if (this.closed) return;
    if (this.streamStartMono !== undefined && this.streamEstTokens > 0) {
      const dur = Math.max(1, Math.round((this.lastChunkMono ?? this.monotonicNow()) - this.streamStartMono));
      this.samples.add(this.streamEstTokens, dur, this.now());
      this.publish({
        speed: {
          tokens_per_second: this.streamEstTokens / (dur / 1000),
          output_tokens: this.streamEstTokens,
          duration_ms: dur,
          quality: 'estimated',
          phase: 'complete',
          basis: 'generation',
        },
      });
    } else if (this.samples.unsent) {
      this.publish({ speed: idleSpeed('complete') });
    }
    this.streamStartMono = undefined;
    this.lastChunkMono = undefined;
    this.streamEstTokens = 0;
  }

  abortTurn() {
    if (this.closed) return;
    this.streamStartMono = undefined;
    this.lastChunkMono = undefined;
    this.streamEstTokens = 0;
    this.publish({ speed: idleSpeed('idle') });
  }

  close() {
    this.closed = true;
    this.refreshPending = false;
  }

  private publish(partial: {
    context?: DashboardContext;
    speed?: DashboardSpeed;
    usage?: DashboardUpdate['usage'];
  }) {
    if (this.closed) return;
    const model = this.model();
    const speed = partial.speed ? this.samples.attach(partial.speed) : undefined;
    this.emit({
      version: 1,
      provider: 'pi',
      observed_at: new Date(this.now()).toISOString(),
      ...(this.sessionId && this.sessionId.length <= 200 ? { native_session_id: this.sessionId } : {}),
      ...(model && model.length <= 200 ? { model } : {}),
      ...(partial.context ? { context: partial.context } : {}),
      ...(speed ? { speed } : {}),
      ...(partial.usage ? { usage: partial.usage } : {}),
    });
  }
}
