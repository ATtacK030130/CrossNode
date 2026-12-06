import { useEffect, useRef } from 'react';

/** Calls `fn` whenever any dependency changes after the first render (SSE tick → refresh). */
export function useOnChange(fn: () => void, deps: unknown[]) {
  const first = useRef(true);
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    ref.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Light polling only while the tab is visible; used for overview pages without their own stream. */
export function useVisiblePoll(fn: () => void, ms: number) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') ref.current();
    }, ms);
    return () => clearInterval(timer);
  }, [ms]);
}
