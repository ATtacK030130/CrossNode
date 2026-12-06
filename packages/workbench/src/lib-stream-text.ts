import { useCallback, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "./lib-hooks.ts";

const SAFETY_DEADLINE_MS = 120;

/** Historical text, first content, corrections and completion are never replayed. */
export function flushStreamText(
  displayed: string,
  incoming: string,
  streaming: boolean,
  reducedMotion: boolean,
  hidden: boolean,
): boolean {
  return (
    !streaming ||
    reducedMotion ||
    hidden ||
    !displayed ||
    !incoming.startsWith(displayed)
  );
}

/**
 * Compute the next UTF-16 slice end for smooth 60fps adaptive reveal.
 * Never splits a UTF-16 surrogate pair (emoji / CJK Extension B).
 */
export function nextStreamTextSlice(
  displayedLength: number,
  target: string,
  dtMs: number,
): number {
  const start = Math.max(0, displayedLength);
  if (start >= target.length) return target.length;
  const backlog = target.length - start;
  if (backlog <= 2) return target.length;
  const dt = Math.min(50, Math.max(8, Number.isFinite(dtMs) ? dtMs : 16.67));
  const windowMs = backlog <= 240 ? 110 : backlog <= 800 ? 70 : 45;
  const step = Math.max(2, Math.ceil((backlog * dt) / windowMs));
  let end = Math.min(target.length, start + step);
  if (end < target.length) {
    const code = target.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end += 1;
    }
  }
  return end;
}

/** Smoothly pace streaming append updates across frames while keeping catch-up low-latency. */
export function useStreamText(text: string, streaming: boolean): string {
  const reducedMotion = useReducedMotion();
  const [hidden, setHidden] = useState(
    () => typeof document === "undefined" || document.hidden,
  );
  const [displayed, setDisplayed] = useState(text);
  const displayedRef = useRef(displayed);
  const latestRef = useRef(text);
  const streamingRef = useRef(streaming);
  const reducedMotionRef = useRef(reducedMotion);
  const hiddenRef = useRef(hidden);
  latestRef.current = text;
  streamingRef.current = streaming;
  reducedMotionRef.current = reducedMotion;
  hiddenRef.current = hidden;

  const frameRef = useRef<number | null>(null);
  const deadlineRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFrameAtRef = useRef(0);

  const cancel = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    if (deadlineRef.current !== null) {
      clearTimeout(deadlineRef.current);
      deadlineRef.current = null;
    }
    lastFrameAtRef.current = 0;
  }, []);

  const flush = useCallback(() => {
    cancel();
    const target = latestRef.current;
    displayedRef.current = target;
    setDisplayed((prev) => (prev === target ? prev : target));
  }, [cancel]);

  const armDeadline = useCallback(() => {
    if (deadlineRef.current !== null) {
      clearTimeout(deadlineRef.current);
    }
    deadlineRef.current = setTimeout(flush, SAFETY_DEADLINE_MS);
  }, [flush]);

  const tick: (now: number) => void = useCallback(
    (now: number) => {
      frameRef.current = null;
      const dt = lastFrameAtRef.current ? now - lastFrameAtRef.current : 16.67;
      lastFrameAtRef.current = now;

      const target = latestRef.current;
      const cur = displayedRef.current;
      if (
        !streamingRef.current ||
        reducedMotionRef.current ||
        hiddenRef.current ||
        !target.startsWith(cur) ||
        cur.length >= target.length
      ) {
        if (deadlineRef.current !== null) {
          clearTimeout(deadlineRef.current);
          deadlineRef.current = null;
        }
        lastFrameAtRef.current = 0;
        if (cur !== target) {
          displayedRef.current = target;
          setDisplayed(target);
        }
        return;
      }

      const nextEnd = nextStreamTextSlice(cur.length, target, dt);
      const nextText = target.slice(0, nextEnd);
      displayedRef.current = nextText;
      setDisplayed(nextText);

      if (nextEnd < target.length) {
        frameRef.current = requestAnimationFrame(tick);
        armDeadline();
      } else {
        if (deadlineRef.current !== null) {
          clearTimeout(deadlineRef.current);
          deadlineRef.current = null;
        }
        lastFrameAtRef.current = 0;
      }
    },
    [armDeadline],
  );

  const schedule = useCallback(() => {
    if (frameRef.current !== null) return;
    if (typeof requestAnimationFrame !== "function") {
      flush();
      return;
    }
    frameRef.current = requestAnimationFrame(tick);
    armDeadline();
  }, [armDeadline, flush, tick]);

  const immediate = flushStreamText(
    displayed,
    text,
    streaming,
    reducedMotion,
    hidden,
  );

  useEffect(() => {
    if (immediate) {
      cancel();
      displayedRef.current = text;
      if (displayed !== text) {
        setDisplayed(text);
      }
      return;
    }
    if (displayed.length < text.length) {
      schedule();
    }
  }, [text, streaming, immediate, displayed, cancel, schedule]);

  useEffect(() => {
    if (typeof document === "undefined") return cancel;
    const visibility = () => {
      const nextHidden = document.hidden;
      hiddenRef.current = nextHidden;
      setHidden(nextHidden);
      if (displayedRef.current !== latestRef.current) {
        flush();
      }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      cancel();
    };
  }, [flush, cancel]);

  return immediate ? text : displayed;
}
