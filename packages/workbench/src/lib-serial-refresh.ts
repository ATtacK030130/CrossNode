export type RefreshClock = {
  now: () => number;
  setTimeout: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
};

/** One read at a time. Events during a read retain one trailing refresh. */
export function createSerialRefresh(
  read: () => Promise<void>,
  delay = 80,
  clock: RefreshClock = {
    now: Date.now,
    setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
    clearTimeout: (timer) => clearTimeout(timer),
  },
) {
  let running = false;
  let pending = false;
  let urgent = false;
  let disposed = false;
  let lastStarted = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (disposed || running || !pending) return;
    const wait = urgent ? 0 : Math.max(0, delay - (clock.now() - lastStarted));
    if (timer !== null) {
      if (wait > 0) return;
      clock.clearTimeout(timer);
      timer = null;
    }
    if (wait > 0) timer = clock.setTimeout(start, wait);
    else void start();
  };
  const start = async () => {
    timer = null;
    if (disposed || running || !pending) return;
    running = true;
    pending = false;
    urgent = false;
    lastStarted = clock.now();
    try {
      await read();
    } catch {
      // The resource reports read failures; a failure must not strand the trailing read.
    } finally {
      running = false;
      schedule();
    }
  };
  return {
    request(immediate = false) {
      if (disposed) return;
      pending = true;
      urgent ||= immediate;
      schedule();
    },
    dispose() {
      disposed = true;
      pending = false;
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
    },
  };
}
