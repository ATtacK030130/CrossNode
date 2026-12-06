import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useLocale } from './lib-i18n.ts';
import { formatClaudeDuration, formatClaudeTokens } from './lib-claude-spinner.ts';
import {
  HOLLOW_SPIRIT_DUST,
  HOLLOW_SPIRIT_MASK_PIXELS,
  HOLLOW_SPIRIT_SHARDS,
  resolveAntigravitySpinnerText,
  type AntigravityTurnTokens,
} from './lib-antigravity-spinner.ts';
import './styles-antigravity-spinner.css';

const WIPE_MS = 560;
const DWELL_MS = 140;

type ShardStyle = CSSProperties & Record<`--${string}`, string>;

const AntigravitySpiritCrystal = memo(function AntigravitySpiritCrystal() {
  const uid = useId().replace(/:/g, '');
  const dreamGlowId = `ag-dream-glow-${uid}`;
  const voidFlashId = `ag-void-${uid}`;
  const bodyMaskId = `ag-mask-${uid}`;
  const sheenId = `ag-sheen-${uid}`;

  const renderShards = (prefix: string) =>
    HOLLOW_SPIRIT_SHARDS.map((shard) => {
      const style: ShardStyle = {
        '--ox': shard.ox,
        '--oy': shard.oy,
        '--dx': shard.dx,
        '--dy': shard.dy,
        '--dx2': shard.dx2,
        '--dy2': shard.dy2,
        '--rot': shard.rot,
        '--rot2': shard.rot2,
        '--sc': shard.sc,
      };
      return (
        <g
          key={`${prefix}:${shard.seqIdx}`}
          className="ag-px-shard"
          data-seq={shard.seqIdx}
          style={style}
        >
          {shard.pixels.map((p, idx) => (
            <rect key={idx} x={p.x} y={p.y} width="1.06" height="1.06" fill={p.color} />
          ))}
        </g>
      );
    });

  return (
    <span className="ag-gem-stage" aria-hidden="true">
      <svg className="ag-gem-svg" viewBox="0 0 30 30" focusable="false">
        <defs>
          <radialGradient id={dreamGlowId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.62" />
            <stop offset="34%" stopColor="#93d5ff" stopOpacity="0.42" />
            <stop offset="64%" stopColor="#9b82ff" stopOpacity="0.22" />
            <stop offset="84%" stopColor="#ffd770" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={voidFlashId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
            <stop offset="42%" stopColor="#a8e4ff" stopOpacity="0.65" />
            <stop offset="72%" stopColor="#c4a6ff" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
          <mask id={bodyMaskId}>
            {HOLLOW_SPIRIT_MASK_PIXELS.map((p, idx) => (
              <rect key={idx} x={p.x} y={p.y} width="1.08" height="1.08" fill="#fff" />
            ))}
          </mask>
          <linearGradient id={sheenId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="46%" stopColor="#ffffff" stopOpacity="0.96" />
            <stop offset="56%" stopColor="#d8f4ff" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
        </defs>

        <circle className="ag-core-flash" cx="15" cy="15" r="6.8" fill={`url(#${voidFlashId})`} />

        <circle className="ag-gem-dream-blur" cx="15" cy="15" r="10.5" fill={`url(#${dreamGlowId})`} />

        <g shapeRendering="crispEdges">{renderShards('crisp')}</g>

        <g shapeRendering="crispEdges">
          {HOLLOW_SPIRIT_DUST.map((d, idx) => {
            const style: ShardStyle = {
              '--dx': d.dx,
              '--dy': d.dy,
              '--dx2': d.dx2,
              '--dy2': d.dy2,
              '--delay': d.delay,
            };
            return (
              <rect
                key={idx}
                className="ag-px-dust"
                x={d.x}
                y={d.y}
                width="1.1"
                height="1.1"
                fill={d.color}
                style={style}
              />
            );
          })}
        </g>

        <g mask={`url(#${bodyMaskId})`}>
          <polygon className="ag-px-sheen" points="11,3 17,3 11,27 5,27" fill={`url(#${sheenId})`} />
        </g>

        <g className="ag-px-twinkle-1" shapeRendering="crispEdges">
          <rect x="15.05" y="2.4" width="1.1" height="5.2" fill="#ffffff" />
          <rect x="13.0" y="4.45" width="5.2" height="1.1" fill="#ffffff" />
          <rect x="15.05" y="4.45" width="1.1" height="1.1" fill="#fff4b0" />
        </g>
        <g className="ag-px-twinkle-2" shapeRendering="crispEdges">
          <rect x="8.7" y="18.9" width="1" height="3.8" fill="#ffffff" />
          <rect x="7.3" y="20.3" width="3.8" height="1" fill="#ffffff" />
          <rect x="8.7" y="20.3" width="1" height="1" fill="#c7f0ff" />
        </g>
      </svg>
    </span>
  );
});

/**
 * Calm solid label at rest; sweeps a single left-to-right Antigravity rainbow
 * prism glaze across the text only when refreshing to a new status.
 */
function AntigravitySpinnerLabel({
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
  const verbClass = transitioning ? 'ag-spinner-verb ag-spinner-verb--glaze' : 'ag-spinner-verb';

  return (
    <span className="ag-spinner-phrase">
      <span
        className="ag-spinner-stage"
        data-transitioning={transitioning ? '1' : undefined}
        style={stageWidth !== null ? { width: `${stageWidth}px` } : undefined}
      >
        {slot.exiting !== null ? (
          <span
            key={`exit:${slot.id}`}
            className="ag-spinner-layer"
            data-state="exit"
            aria-hidden="true"
          >
            <span className={verbClass}>{slot.exiting}</span>
          </span>
        ) : null}
        <span
          key={`cur:${slot.id}`}
          className="ag-spinner-layer"
          data-state={transitioning ? 'enter' : 'steady'}
        >
          <span ref={currentRef} className={verbClass}>
            {slot.label}
          </span>
        </span>
      </span>
      <span className="ag-spinner-dots" aria-hidden="true">
        <span className="ag-spinner-dot">.</span>
        <span className="ag-spinner-dot">.</span>
        <span className="ag-spinner-dot">.</span>
      </span>
    </span>
  );
}

function useReducedMotion(): boolean {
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

function useAnimatedTokens(target: number, seed: string, reducedMotion: boolean) {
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

export function AntigravityLiveSpinner({
  seed,
  startedAt,
  tokens,
  activity,
  hideElapsed = false,
}: {
  seed: string;
  startedAt?: string | null;
  tokens?: AntigravityTurnTokens;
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

  const verb = resolveAntigravitySpinnerText(seed, activity);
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
    <span className="ag-spinner-tokens" data-updating={tokensUpdating ? '1' : undefined}>
      <span className="ag-spinner-arrow" aria-hidden="true">
        {activeDirection === 'down' ? '↓' : '↑'}
      </span>
      <span>{formatClaudeTokens(shownTokens)} tokens</span>
    </span>
  ) : null;

  return (
    <div className="ag-spinner" role="status" aria-live="polite">
      <AntigravitySpiritCrystal />
      <AntigravitySpinnerLabel text={verb} reducedMotion={reducedMotion} />
      {hideElapsed ? (
        tokenMeta ? <span className="ag-spinner-meta">{tokenMeta}</span> : null
      ) : (
        <span className="ag-spinner-meta">
          ({formatClaudeDuration(elapsedSec)}
          {tokenMeta ? <>{' · '}{tokenMeta}</> : null}
          )
        </span>
      )}
    </div>
  );
}
