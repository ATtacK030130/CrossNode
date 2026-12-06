import type { DashboardSpeed } from '../../contracts/src/dashboard.ts';

export const SPEED_SAMPLE_LIMIT = 24;
type SpeedSample = NonNullable<DashboardSpeed['samples']>[number];

/**
 * Speeds of recently completed model calls, kept across the turns of one
 * runtime. Every speed update carries the whole ring, so a polling reader that
 * misses an update still sees each call, and a repeated update is idempotent.
 */
export class SpeedSamples {
  private values: SpeedSample[] = [];
  private version = 0;
  private sent = 0;
  private lastAt = 0;
  /** Only a generation interval with output becomes a sample; tool waits never do. */
  add(outputTokens: number, durationMs: number, now = Date.now()): number | undefined {
    if (!(outputTokens > 0) || !(durationMs > 0) || !Number.isFinite(outputTokens / durationMs)) return undefined;
    // Strictly increasing, so two calls settling in one millisecond stay distinct.
    this.lastAt = Math.max(Math.round(now), this.lastAt + 1);
    this.values.push({ tokens_per_second: outputTokens / (durationMs / 1000), output_tokens: outputTokens, at: this.lastAt });
    if (this.values.length > SPEED_SAMPLE_LIMIT) this.values.shift();
    this.version++;
    return this.lastAt;
  }
  /** Update an existing sample in place by its `at` timestamp (for live refreshes and calibration). */
  update(at: number, outputTokens: number, durationMs: number): boolean {
    if (!(outputTokens > 0) || !(durationMs > 0) || !Number.isFinite(outputTokens / durationMs)) return false;
    const target = this.values.find(sample => sample.at === at);
    if (!target) return false;
    target.tokens_per_second = outputTokens / (durationMs / 1000);
    target.output_tokens = outputTokens;
    this.version++;
    return true;
  }
  /** True while the ring holds calls that no published update has carried yet. */
  get unsent() {
    return this.version !== this.sent;
  }
  attach<T extends DashboardSpeed>(speed: T): T {
    this.sent = this.version;
    return this.values.length ? { ...speed, samples: this.values.map(sample => ({ ...sample })) } : speed;
  }
}
