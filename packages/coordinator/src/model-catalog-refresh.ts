import type { CatalogProfile } from '../../agent-host/src/model-catalog.ts';

export const MODEL_CATALOG_CHECK_INTERVAL_MS = 5 * 60 * 60 * 1000;
type RefreshOptions<T extends CatalogProfile> = {
  profiles: () => T[];
  identity: (profile: T) => Promise<string>;
  eligible: (profile: T) => boolean | Promise<boolean>;
  refresh: (profile: T) => Promise<unknown>;
  intervalMs?: number;
  startupDelayMs?: number;
};

/** One background sweep per Host launch and every five hours thereafter.
 * Ineligible identities stay due until their normal connection policy allows them.
 * No sweep is awaited by startup, a menu, or a conversation operation. */
export class ModelCatalogRefreshLoop<T extends CatalogProfile = CatalogProfile> {
  private timer?: ReturnType<typeof setTimeout>;
  private wake?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private requested = false;
  private stopped = false;
  private cycle = 0;
  private seen = new Map<string, number>();
  private options: RefreshOptions<T>;
  constructor(options: RefreshOptions<T>) { this.options = options; }
  start() {
    if (this.stopped || this.timer || this.wake) return;
    this.wake = setTimeout(() => {
      this.wake = undefined;
      void this.sweep();
      this.arm();
    }, this.options.startupDelayMs ?? 1500);
    this.wake.unref();
  }
  private arm() {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.cycle++;
      this.seen.clear();
      void this.sweep();
      this.arm();
    }, this.options.intervalMs ?? MODEL_CATALOG_CHECK_INTERVAL_MS);
    this.timer.unref();
  }
  /** A node connected or a relevant profile changed. Does not itself connect it. */
  notify() {
    if (this.stopped) return;
    if (this.running) { this.requested = true; return; }
    if (this.wake) return;
    this.wake = setTimeout(() => { this.wake = undefined; void this.sweep(); }, 0);
    this.wake.unref();
  }
  private sweep(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) { this.requested = true; return this.running; }
    this.running = (async () => {
      do {
        this.requested = false;
        let profiles: T[];
        try { profiles = this.options.profiles(); } catch { return; }
        for (const profile of profiles) {
          if (this.stopped) return;
          try {
            if (!(await this.options.eligible(profile))) continue;
            const cycle = this.cycle;
            const key = await this.options.identity(profile);
            if (this.stopped || !(await this.options.eligible(profile)) || this.seen.get(key) === cycle) continue;
            this.seen.set(key, cycle);
            // Sequential background reads do not fan out startup processes.
            await this.options.refresh(profile);
          } catch { /* The catalogue retains its last good result and error state. */ }
        }
      } while (this.requested && !this.stopped);
    })().finally(() => { this.running = undefined; });
    return this.running;
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.wake);
    this.seen.clear();
  }
  async settled() { await this.running; }
}
