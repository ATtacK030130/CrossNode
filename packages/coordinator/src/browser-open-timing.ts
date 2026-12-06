import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

type IntervalHistogram = ReturnType<typeof monitorEventLoopDelay>;

/**
 * Per-open stage timing for task browsers. Records only stage names and
 * milliseconds; never URLs, paths or page content, so it is safe to return to
 * the Owner and Agent and to keep in the browser event ring.
 */
export type BrowserOpenPrewarmOutcome = 'hit' | 'miss' | 'stale';

export interface BrowserOpenTimingReport {
  total_ms: number;
  /** Milliseconds per stage, in the order the stages first completed. */
  stages: Record<string, number>;
  /** Whether a prewarmed standby page was claimed, missed, or discarded as stale. */
  prewarm?: BrowserOpenPrewarmOutcome;
  /** Optional desktop-side breakdown of the native WebView2 creation. */
  native?: Record<string, number>;
  /** Host event-loop delay sampled while this open was in flight. */
  event_loop?: { p50_ms: number; p99_ms: number; max_ms: number };
}

const round = (value: number) => Math.round(value * 10) / 10;
const nsToMs = (value: number) => (Number.isFinite(value) ? round(value / 1e6) : 0);

export class BrowserOpenTiming {
  private readonly started = performance.now();
  private last = this.started;
  private readonly stages: Record<string, number> = {};
  private prewarm?: BrowserOpenPrewarmOutcome;
  private native?: Record<string, number>;
  private loop?: IntervalHistogram;
  private finished?: BrowserOpenTimingReport;

  constructor() {
    try {
      this.loop = monitorEventLoopDelay({ resolution: 10 });
      this.loop.enable();
    } catch {
      this.loop = undefined;
    }
  }

  /** Attribute the time since the previous mark to `stage`. Repeated stages accumulate. */
  mark(stage: string) {
    if (this.finished) return;
    const now = performance.now();
    this.stages[stage] = round((this.stages[stage] ?? 0) + (now - this.last));
    this.last = now;
  }

  /** Record whether a prewarmed standby page was used, missed, or discarded as stale. */
  setPrewarm(outcome: BrowserOpenPrewarmOutcome) {
    if (this.finished) return;
    this.prewarm = outcome;
  }

  /** Desktop-reported breakdown; only finite non-negative numbers are kept. */
  setNative(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const accepted: Record<string, number> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, 16))
      if (/^[a-z][a-z0-9_]{0,39}$/.test(key) && typeof raw === 'number' && Number.isFinite(raw) && raw >= 0)
        accepted[key] = round(raw);
    this.native = accepted;
  }

  /** Freeze the report and stop sampling. Later calls return the same report. */
  finish(): BrowserOpenTimingReport {
    if (this.finished) return this.finished;
    const loop = this.loop;
    this.loop = undefined;
    loop?.disable();
    this.finished = {
      total_ms: round(performance.now() - this.started),
      stages: { ...this.stages },
      ...(this.prewarm ? { prewarm: this.prewarm } : {}),
      ...(this.native ? { native: { ...this.native } } : {}),
      ...(loop && loop.count > 0
        ? { event_loop: { p50_ms: nsToMs(loop.percentile(50)), p99_ms: nsToMs(loop.percentile(99)), max_ms: nsToMs(loop.max) } }
        : {}),
    };
    return this.finished;
  }

  /** Release the event-loop sampler when an open fails before finishing. */
  dispose() {
    if (!this.finished) this.finish();
  }
}
