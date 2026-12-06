// UI clocks only. Transport heartbeats and recovery polling retain their own lifecycle.
const clocks = new Map<number, ReturnType<typeof createClock>>();

function createClock(ms: number) {
  let now = Date.now();
  let timer: ReturnType<typeof setInterval> | undefined;
  const listeners = new Set<() => void>();
  const tick = () => {
    now = Date.now();
    for (const listener of listeners) listener();
  };
  const visibility = () => {
    clearInterval(timer);
    timer = undefined;
    if (!document.hidden && listeners.size) {
      tick();
      timer = setInterval(tick, ms);
    }
  };
  return {
    getSnapshot: () => now,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        document.addEventListener('visibilitychange', visibility);
        visibility();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          clearInterval(timer);
          timer = undefined;
          document.removeEventListener('visibilitychange', visibility);
        }
      };
    },
  };
}

/** One timer per cadence used by the UI, regardless of mounted consumer count. */
export function sharedClock(ms: number) {
  let clock = clocks.get(ms);
  if (!clock) {
    clock = createClock(ms);
    clocks.set(ms, clock);
  }
  return clock;
}

export const noClockSubscription = () => () => {};
export const serverClockSnapshot = () => 0;
