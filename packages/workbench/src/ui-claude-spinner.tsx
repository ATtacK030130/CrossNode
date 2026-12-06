import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from './lib-i18n.ts';
import {
  formatClaudeDuration,
  formatClaudeTokens,
  resolveClaudeSpinnerText,
  type ClaudeTurnTokens,
} from './lib-claude-spinner.ts';
import { CLAUDE_MARK } from './ui-provider-mark.tsx';
import './styles-claude-spinner.css';

const WIPE_MS = 520;
const DWELL_MS = 140;

// Breathing starburst morph sequence matching Claude Code CLI's · ✢ ✳ ✶ ✻ ✽ ✻ ✶ ✳ ✢ cadence.
const SPARK_SEQUENCE = [0, 1, 2, 3, 4, 5, 4, 3, 2, 1] as const;

function ClaudeSparkGlyph({ reducedMotion }: { reducedMotion: boolean }) {
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (reducedMotion) return;
    const timer = window.setInterval(() => {
      setStep((value) => (value + 1) % SPARK_SEQUENCE.length);
    }, 150);
    return () => window.clearInterval(timer);
  }, [reducedMotion]);

  const frame = reducedMotion ? 5 : SPARK_SEQUENCE[step];
  switch (frame) {
    case 0:
      return (
        <svg className="claude-spinner-mark" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="1.5" fill="currentColor" opacity="0.6" />
        </svg>
      );
    case 1:
      return (
        <svg className="claude-spinner-mark" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 3.2v9.6M3.2 8h9.6"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity="0.82"
          />
        </svg>
      );
    case 2:
      return (
        <svg className="claude-spinner-mark" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 2.6v10.8M2.6 8h10.8M4.3 4.3l7.4 7.4M11.7 4.3l-7.4 7.4"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            opacity="0.92"
          />
        </svg>
      );
    case 3:
      return (
        <svg className="claude-spinner-mark" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 2.2v11.6M3.1 5.1l9.8 5.8M12.9 5.1l-9.8 5.8"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
          />
        </svg>
      );
    case 4:
      return (
        <svg className="claude-spinner-mark" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 2v12M2.8 5l10.4 6M13.2 5L2.8 11"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="8" cy="8" r="1.6" fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg className="claude-spinner-mark" viewBox="0 0 24 24" aria-hidden="true">
          <path d={CLAUDE_MARK} fill="currentColor" />
        </svg>
      );
  }
}

/**
 * Calm solid label at rest; sweeps a single left-to-right warm terracotta glaze
 * across the text only when refreshing to a new status.
 */
function ClaudeSpinnerLabel({
  text,
  reducedMotion,
}: {
  text: string;
  reducedMotion: boolean;
}) {
  const [slot, setSlot] = useState<{ label: string; exiting: string | null; id: number }>({
    label: text,
    exiting: null,
    id: 0,
  });
  const [stageWidth, setStageWidth] = useState<number | null>(null);
  const currentRef = useRef<HTMLSpanElement>(null);
  const latestText = useRef(text);
  latestText.current = text;
  const dwellTimer = useRef<number | null>(null);
  const clearTimer = useRef<number | null>(null);
  const lastCommittedAt = useRef<number>(Date.now());

  useEffect(() => {
    if (text === slot.label) return;
    if (reducedMotion) {
      lastCommittedAt.current = Date.now();
      setSlot((prev) => ({ label: text, exiting: null, id: prev.id + 1 }));
      return;
    }
    if (dwellTimer.current !== null) {
      window.clearTimeout(dwellTimer.current);
      dwellTimer.current = null;
    }
    const elapsed = Date.now() - lastCommittedAt.current;
    const wait = elapsed >= DWELL_MS ? 0 : DWELL_MS - elapsed;
    const commit = () => {
      dwellTimer.current = null;
      const next = latestText.current;
      lastCommittedAt.current = Date.now();
      setSlot((prev) => {
        if (prev.label === next) return prev;
        return { label: next, exiting: prev.label, id: prev.id + 1 };
      });
    };
    if (wait === 0) commit();
    else dwellTimer.current = window.setTimeout(commit, wait);
  }, [text, slot.label, reducedMotion]);

  useEffect(() => {
    if (slot.exiting === null) return;
    if (clearTimer.current !== null) window.clearTimeout(clearTimer.current);
    clearTimer.current = window.setTimeout(() => {
      clearTimer.current = null;
      setSlot((prev) => (prev.exiting === null ? prev : { ...prev, exiting: null }));
    }, WIPE_MS);
    return () => {
      if (clearTimer.current !== null) {
        window.clearTimeout(clearTimer.current);
        clearTimer.current = null;
      }
    };
  }, [slot.id, slot.exiting]);

  useEffect(
    () => () => {
      if (dwellTimer.current !== null) window.clearTimeout(dwellTimer.current);
      if (clearTimer.current !== null) window.clearTimeout(clearTimer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const node = currentRef.current;
    if (!node) return;
    const width = Math.ceil(node.getBoundingClientRect().width) + 1;
    if (width > 1) setStageWidth(width);
  }, [slot.label, slot.id]);

  const transitioning = slot.exiting !== null;
  const verbClass = transitioning
    ? 'claude-spinner-verb claude-spinner-verb--glaze'
    : 'claude-spinner-verb';

  return (
    <span className="claude-spinner-phrase">
      <span
        className="claude-spinner-stage"
        data-transitioning={transitioning ? '1' : undefined}
        style={stageWidth !== null ? { width: `${stageWidth}px` } : undefined}
      >
        {slot.exiting !== null ? (
          <span
            key={`exit:${slot.id}`}
            className="claude-spinner-layer"
            data-state="exit"
            aria-hidden="true"
          >
            <span className={verbClass}>{slot.exiting}</span>
          </span>
        ) : null}
        <span
          key={`cur:${slot.id}`}
          className="claude-spinner-layer"
          data-state={transitioning ? 'enter' : 'steady'}
        >
          <span ref={currentRef} className={verbClass}>
            {slot.label}
          </span>
        </span>
      </span>
      <span className="claude-spinner-dots" aria-hidden="true">
        <span className="claude-spinner-dot">.</span>
        <span className="claude-spinner-dot">.</span>
        <span className="claude-spinner-dot">.</span>
      </span>
    </span>
  );
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/** Smoothly rolls displayed token count toward real API snapshots instead of snapping abruptly. */
export function useAnimatedTokens(target: number, seed: string, reducedMotion: boolean) {
  const [displayed, setDisplayed] = useState(target);
  const [updating, setUpdating] = useState(false);
  const currentRef = useRef(target);
  const lastSeedRef = useRef(seed);

  useEffect(() => {
    if (lastSeedRef.current !== seed) {
      lastSeedRef.current = seed;
      currentRef.current = target;
      setDisplayed(target);
      setUpdating(false);
      return;
    }
    if (reducedMotion || target <= currentRef.current) {
      currentRef.current = target;
      setDisplayed(target);
      setUpdating(false);
      return;
    }
    const from = currentRef.current;
    const delta = target - from;
    const duration = Math.min(620, Math.max(280, Math.log10(delta + 1) * 210));
    const start = performance.now();
    let raf = 0;
    setUpdating(true);

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - progress) ** 3;
      const next = progress >= 1 ? target : Math.round(from + delta * eased);
      if (next !== currentRef.current) {
        currentRef.current = next;
        setDisplayed(next);
      }
      if (progress < 1) {
        raf = window.requestAnimationFrame(tick);
      } else {
        setUpdating(false);
      }
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(raf);
    };
  }, [target, seed, reducedMotion]);

  return { displayed, updating };
}

export function ClaudeLiveSpinner({
  seed,
  startedAt,
  tokens,
  activity,
  hideElapsed = false,
}: {
  seed: string;
  startedAt?: string | null;
  tokens?: ClaudeTurnTokens;
  activity?: { phase?: string | null; label?: string | null; stage?: string | null } | null;
  hideElapsed?: boolean;
}) {
  useLocale();
  const reducedMotion = useReducedMotion();
  const [mountTime] = useState(() => Date.now());
  const startMs = useMemo(() => {
    if (!startedAt) return mountTime;
    const parsed = Date.parse(startedAt);
    return Number.isFinite(parsed) ? parsed : mountTime;
  }, [startedAt, mountTime]);
  const [elapsedSec, setElapsedSec] = useState(() => Math.max(0, Math.floor((Date.now() - startMs) / 1000)));

  useEffect(() => {
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [startMs]);

  // Concrete tool/lifecycle phases display their real status; thinking/waiting keeps one verb per turn.
  const verb = resolveClaudeSpinnerText(seed, activity);
  const outputTokens = tokens?.outputTokens ?? 0;
  const inputTokens = tokens?.inputTokens ?? 0;
  const activeDirection: 'down' | 'up' | null =
    outputTokens > 0 ? 'down' : inputTokens > 0 ? 'up' : null;
  const rawTokenTarget = activeDirection === 'down' ? outputTokens : activeDirection === 'up' ? inputTokens : 0;
  const { displayed: shownTokens, updating: tokensUpdating } = useAnimatedTokens(
    rawTokenTarget,
    `${seed}:${activeDirection ?? 'none'}`,
    reducedMotion,
  );

  const tokenMeta = activeDirection ? (
    <span className="claude-spinner-tokens" data-updating={tokensUpdating ? '1' : undefined}>
      <span className="claude-spinner-arrow" aria-hidden="true">
        {activeDirection === 'down' ? '↓' : '↑'}
      </span>
      <span>{formatClaudeTokens(shownTokens)} tokens</span>
    </span>
  ) : null;

  return (
    <div className="claude-spinner" role="status" aria-live="polite">
      <ClaudeSparkGlyph reducedMotion={reducedMotion} />
      <ClaudeSpinnerLabel text={verb} reducedMotion={reducedMotion} />
      {hideElapsed ? (
        tokenMeta ? <span className="claude-spinner-meta">{tokenMeta}</span> : null
      ) : (
        <span className="claude-spinner-meta">
          ({formatClaudeDuration(elapsedSec)}
          {tokenMeta ? <>{' · '}{tokenMeta}</> : null}
          )
        </span>
      )}
    </div>
  );
}
