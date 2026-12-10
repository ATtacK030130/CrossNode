import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  ART,
  CLAUDE_SCALE,
  GLYPH,
  blobData,
  branchShape,
  branches,
  checkpoints,
  claudeLevelCopy,
  claudeRank,
  fractionAt,
  mixTint,
  motionAt,
  pathData,
  pathPoint,
  pointAt,
  restMotion,
  scriptFor,
  slicePath,
  tracePath,
  type Cue,
  type Motion,
  type Script,
} from './lib-claude-effort.ts';
import type { EffortFastToggle, EffortStop } from './ui-effort-slider.tsx';
import { CLAUDE_MARK } from './ui-provider-mark.tsx';
import './styles-claude-effort.css';

export type ClaudeFastToggle = EffortFastToggle & {
  /** The catalog says the selected model has no fast mode of its own. */
  unsupported?: boolean;
};

/** Same contract as EffortControl, so Claude sessions can swap this in directly. */
export type ClaudeEffortProps = {
  stops: EffortStop[];
  /** The explicit choice; null follows the default. */
  value: string | null;
  defaultEffort: string | null;
  modelDefault?: string | null;
  labelOf: (id: string) => string;
  modelName: string;
  placeholder?: string;
  running?: boolean;
  disabled?: boolean;
  busy?: boolean;
  fast?: ClaudeFastToggle | null;
  ultracode?: ClaudeFastToggle | null;
  onOpen?: () => void;
  onChange: (effort: string | null) => void;
  /** Stretches the motion; 1 is the shipped pace. */
  tempo?: number;
};

const DEBOUNCE_MS = 260;
const RULER_W = 360;
/** 360 − 2 × 20 splits into whole 8px tick steps, so every tick renders equally crisp. */
const RULER_PAD = 20;
const OFFSCREEN: CSSProperties = { left: -10000, top: 0 };
const viewportTopInset = () => {
  const bar = document.querySelector<HTMLElement>('.app-titlebar');
  if (!bar) return 8;
  const rect = bar.getBoundingClientRect();
  return rect.height > 0 && rect.bottom > 0 ? Math.ceil(rect.bottom) + 8 : 8;
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Optimistic pick, debounced save and optimistic fast toggle. */
function useEffortChoice({
  stops,
  value,
  defaultEffort,
  modelDefault,
  busy,
  disabled,
  fast,
  ultracode,
  onChange,
}: ClaudeEffortProps) {
  const [selected, setSelected] = useState<{ id: string | null } | null>(null);
  const [fastOverride, setFastOverride] = useState<boolean | null>(null);
  const [ultracodeOverride, setUltracodeOverride] = useState<boolean | null>(null);
  const pending = useRef<{ id: string | null; timer: number } | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  const flush = () => {
    const p = pending.current;
    if (!p) return;
    window.clearTimeout(p.timer);
    pending.current = null;
    latest.current.onChange(p.id);
  };
  const pick = (id: string | null) => {
    if (disabled) return;
    if (pending.current) window.clearTimeout(pending.current.timer);
    if (id === latest.current.value) {
      pending.current = null;
      setSelected(null);
      return;
    }
    setSelected({ id });
    pending.current = { id, timer: window.setTimeout(flush, DEBOUNCE_MS) };
  };
  useEffect(() => () => flush(), []);
  useEffect(() => {
    if (!pending.current && (!busy || selected?.id === value)) setSelected(null);
  }, [value, busy, selected?.id]);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) {
      setFastOverride(null);
      setUltracodeOverride(null);
    }
    wasBusy.current = busy;
  }, [busy]);
  useEffect(() => {
    if (fastOverride === null) return;
    if (fastOverride === fast?.on) {
      setFastOverride(null);
      return;
    }
    if (busy) return;
    const timer = window.setTimeout(() => setFastOverride(null), 1500);
    return () => window.clearTimeout(timer);
  }, [fast?.on, busy, fastOverride]);
  useEffect(() => {
    if (ultracodeOverride === null) return;
    if (ultracodeOverride === ultracode?.on) {
      setUltracodeOverride(null);
      return;
    }
    if (busy) return;
    const timer = window.setTimeout(() => setUltracodeOverride(null), 1500);
    return () => window.clearTimeout(timer);
  }, [ultracode?.on, busy, ultracodeOverride]);
  useEffect(() => {
    if (!disabled) return;
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    setSelected(null);
    setFastOverride(null);
    setUltracodeOverride(null);
  }, [disabled]);

  const effective = selected ? selected.id : value;
  const find = (id: string | null | undefined) =>
    id ? stops.findIndex((stop) => stop.id === id) : -1;
  const found = [effective, defaultEffort, modelDefault].map(find).find((i) => i >= 0);
  const fastOn = fastOverride ?? fast?.on ?? false;
  const ultracodeOn = ultracodeOverride ?? ultracode?.on ?? false;
  return {
    following: !effective,
    /** False when nothing says which level is in effect. */
    known: found !== undefined,
    index: found ?? Math.max(0, Math.floor((stops.length - 1) / 2)),
    defaultIndex: find(defaultEffort ?? modelDefault),
    pick,
    flush,
    fastOn,
    toggleFast() {
      if (!fast || disabled) return;
      setFastOverride(!fastOn);
      flush();
      fast.onToggle(!fastOn);
    },
    ultracodeOn,
    toggleUltracode() {
      if (!ultracode || disabled) return;
      setUltracodeOverride(!ultracodeOn);
      flush();
      ultracode.onToggle(!ultracodeOn);
    },
  };
}
type Choice = ReturnType<typeof useEffortChoice>;

/**
 * Runs the module's motion. A pick glides the knob while the path re-coils, then Claude's spark
 * walks the new path and the answer blooms. A drag follows the pointer exactly and is finished on
 * release. Any new pick takes over from wherever the previous one had got to.
 */
export function useChoreography({
  index,
  pinned,
  scrub,
  rankAt,
  tempo = 1,
  still = false,
}: {
  index: number;
  /** An explicit level is chosen (ink); false while following the default (pencil). */
  pinned: boolean;
  /** Pointer position while dragging. */
  scrub: number | null;
  rankAt: (pos: number) => number;
  tempo?: number;
  still?: boolean;
}): { motion: Motion; replay: () => void } {
  const quiet = still || reducedMotion();
  const [motion, setMotion] = useState<Motion>(() =>
    quiet ? restMotion(index) : motionAt(scriptFor('draw', index, index, rankAt(index)), 0).motion,
  );
  const shown = useRef(motion);
  shown.current = motion;
  const dragged = useRef(index);
  if (scrub !== null) dragged.current = scrub;
  const frame = useRef(0);
  const last = useRef<{ index: number; pinned: boolean; dragging: boolean } | null>(null);

  const play = (cue: Cue, from: number) => {
    cancelAnimationFrame(frame.current);
    const script: Script = scriptFor(cue, from, index, rankAt(index), tempo);
    const started = performance.now();
    const step = (now: number) => {
      const next = motionAt(script, Math.max(0, now - started));
      setMotion(next.motion);
      if (!next.done) frame.current = requestAnimationFrame(step);
    };
    setMotion(motionAt(script, 0).motion);
    frame.current = requestAnimationFrame(step);
  };

  const dragging = scrub !== null;
  useLayoutEffect(() => {
    const was = last.current;
    last.current = { index, pinned, dragging };
    if (quiet || dragging) {
      cancelAnimationFrame(frame.current);
      if (quiet) setMotion(restMotion(index));
    } else if (!was) play('draw', index);
    else if (was.dragging) play('release', dragged.current);
    else if (was.index !== index) play('change', shown.current.pos);
    else if (was.pinned !== pinned) play('draw', index);
  }, [index, pinned, dragging, quiet]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      last.current = null;
    },
    [],
  );

  return {
    motion: scrub !== null ? restMotion(scrub) : quiet ? restMotion(index) : motion,
    replay: () => {
      if (!quiet && scrub === null) play('replay', index);
    },
  };
}

function Spark({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg className={className} style={style} viewBox="0 0 24 24" aria-hidden="true">
      <path d={CLAUDE_MARK} />
    </svg>
  );
}

function Bolt({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 14 14" aria-hidden="true">
      <path d="M8.4 1.2 2.8 8h3.6l-.8 4.8L11.2 6H7.6z" />
    </svg>
  );
}

function WorkflowMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 14 14" aria-hidden="true">
      <path
        d="M3.2 4.4v5.2M3.2 7h3.9c1.1 0 1.9-.7 1.9-1.8v-.8M7.1 7c1.1 0 1.9.7 1.9 1.8v.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="3.2" cy="3.1" r="1.4" fill="currentColor" />
      <circle cx="3.2" cy="10.9" r="1.4" fill="currentColor" />
      <circle cx="9" cy="3.1" r="1.4" fill="currentColor" />
      <circle cx="9" cy="10.9" r="1.4" fill="currentColor" />
    </svg>
  );
}

function ResetIcon() {
  return (
    <svg viewBox="0 0 14 14" aria-hidden="true">
      <path
        d="M3 5.4a4.3 4.3 0 1 1-.2 2.8M3 2.2v3.3h3.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Stagger for text that rises in; stretched by the panel's tempo. */
const delay = (ms: number) => ({ '--d': `${ms}ms` }) as CSSProperties;

// Whether an entrance is immediate (content that changed mid-drag) is decided once, at mount:
// re-timing a finished CSS animation afterwards would play it again.
function Rise({
  quick,
  after,
  className = '',
  children,
}: {
  quick: boolean;
  after: number;
  className?: string;
  children: ReactNode;
}) {
  const [instant] = useState(quick);
  return (
    <span
      className={`ce-rise ${className}`}
      data-quick={instant ? '' : undefined}
      style={delay(after)}
    >
      {children}
    </span>
  );
}

/** Chinese names arrive a character at a time; Latin words stay whole and keep their kerning. */
function LevelName({ text, quick }: { text: string; quick: boolean }) {
  const [instant] = useState(quick);
  const parts = /[㐀-鿿]/.test(text) ? Array.from(text) : [text];
  return (
    <span className="ce-name" data-quick={instant ? '' : undefined}>
      <span className="ce-sr">{text}</span>
      {parts.map((part, i) => (
        <span
          key={i}
          className="ce-letter"
          aria-hidden="true"
          style={{ '--i': i } as CSSProperties}
        >
          {part}
        </span>
      ))}
    </span>
  );
}

/** How far past a mark the pen's wake travels while the mark springs up, and a side road grows. */
const POP_SPAN = 0.28;
const GROW_SPAN = 0.24;

/** Question → thinking → Claude's spark. A pencil sketch while following the default, ink once chosen. */
export function ThinkingPathArt({
  rank,
  pencil = false,
  faint = false,
  running = false,
  fast = false,
  captions = true,
  motion = restMotion(0),
}: {
  rank: number;
  pencil?: boolean;
  /** The level in effect is unknown: the sketch is only a placeholder. */
  faint?: boolean;
  running?: boolean;
  fast?: boolean;
  captions?: boolean;
  motion?: Motion;
}) {
  const r = clamp(rank, 0, 4);
  const line = useMemo(() => tracePath(r, ART), [r]);
  const ghost = useMemo(() => (r > 2.2 ? pathData(r - 0.8, ART, 300, 9, 2.1, 0.8) : null), [r]);
  const sketch = useMemo(() => (pencil ? pathData(r, ART, 440, 4, 0.22, 0.9) : null), [pencil, r]);
  const { pen, wake, seen, fresh, inking, leftover, bloom } = motion;
  const end = ART.x1 + 24;
  const tint = {
    '--ce-tint-l': mixTint(r, false),
    '--ce-tint-d': mixTint(r, true),
  } as CSSProperties;
  const burst = bloom === null ? 0 : Math.sin(Math.PI * bloom);
  const settle = bloom === null ? 0 : 1 - Math.pow(1 - bloom, 3);
  const writing = inking && seen < 1;
  return (
    <svg
      className="ce-art"
      viewBox="0 0 360 148"
      data-pencil={pencil ? '' : undefined}
      data-faint={faint ? '' : undefined}
      aria-hidden="true"
    >
      <path
        className="ce-blob"
        d={blobData(r, 190, 75)}
        style={tint}
        transform={`translate(190 75) scale(${1 + burst * 0.055}) translate(-190 -75)`}
      />
      <g className="ce-trace">
        {ghost ? (
          <path
            className="ce-ghost"
            d={ghost}
            style={{ opacity: clamp((r - 2.2) / 1.2, 0, 1) * 0.3 }}
          />
        ) : null}
        {branches(r).map((b) => {
          const [x, y] = pathPoint(b.t, r, ART);
          const fork = fractionAt(line, b.t);
          const reached = fork <= seen;
          const alpha = reached ? 1 : leftover;
          if (alpha <= 0) return null;
          // The road grows out once the pen has passed its fork.
          const grown =
            reached && fresh && wake !== null ? clamp((wake - fork) / GROW_SPAN, 0, 1) : 1;
          const road = branchShape(x, y, b.dir, b.k * grown);
          const stamp = clamp((grown - 0.72) / 0.28, 0, 1);
          return (
            <g key={b.t} opacity={alpha * b.k}>
              <path className="ce-branch" d={road.d} />
              {stamp > 0 ? (
                <g
                  transform={`translate(${road.x} ${road.y}) scale(${1 + (1 - stamp) * 1.4})`}
                  opacity={stamp}
                >
                  {b.end === 'cross' ? (
                    <path className="ce-cross" d="M-3-3l6 6M3-3l-6 6" />
                  ) : (
                    <circle className="ce-ring" cx="2" r="3.2" />
                  )}
                </g>
              ) : null}
            </g>
          );
        })}
        {sketch ? <path className="ce-sketch" d={sketch} /> : null}
        {writing ? <path className="ce-underlay" d={line.d} /> : null}
        <path className="ce-ink" d={writing ? slicePath(line, 0, seen) : line.d} />
        {pen !== null ? (
          <g className="ce-comet">
            <path d={slicePath(line, pen - 0.24, pen)} strokeWidth="3.4" opacity="0.24" />
            <path d={slicePath(line, pen - 0.14, pen)} strokeWidth="3" opacity="0.52" />
            <path d={slicePath(line, pen - 0.06, pen)} strokeWidth="2.6" />
          </g>
        ) : null}
        {checkpoints(r).map((c, i) => {
          const [x, y] = pathPoint(c.t, r, ART);
          const at = fractionAt(line, c.t);
          const reached = at <= seen;
          const alpha = reached ? 1 : leftover;
          if (alpha <= 0) return null;
          const pop =
            reached && wake !== null && wake - at < POP_SPAN
              ? clamp((wake - at) / POP_SPAN, 0, 1)
              : null;
          // New marks spring out of nothing; marks already on screen only swell.
          const swell =
            pop === null
              ? 1
              : fresh
                ? pop < 0.45
                  ? (pop / 0.45) * 2.2
                  : 2.2 - ((pop - 0.45) / 0.55) * 1.2
                : 1 + Math.sin(Math.PI * pop) * 1.1;
          return (
            <g key={i} opacity={alpha}>
              {pop !== null ? (
                <circle className="ce-pulse" cx={x} cy={y} r={3 + 15 * pop} opacity={1 - pop} />
              ) : null}
              <circle className="ce-check" cx={x} cy={y} r={3.2 * c.k * swell} />
            </g>
          );
        })}
      </g>
      <circle className="ce-start" cx={ART.x0} cy={ART.cy} r="4.5" />
      {bloom !== null ? (
        <g className="ce-ripple">
          {/* The rings leave from beyond the spark's rays, never across them. */}
          <circle cx={end} cy={ART.cy} r={19 + 15 * settle} opacity={burst * 0.9} />
          <circle
            cx={end}
            cy={ART.cy}
            r={19 + 15 * clamp(settle * 1.5 - 0.5, 0, 1)}
            opacity={burst * 0.45}
          />
        </g>
      ) : null}
      {/* The answer stays faint until the pen gets there, then blooms. */}
      <g
        transform={`translate(${end} ${ART.cy}) rotate(${r * 22.5 + 90 * settle}) scale(${(0.95 + r * 0.085) * (1 + burst * 0.5)}) translate(-12 -12)`}
        opacity={seen < 1 ? 0.28 : 1}
      >
        <path className="ce-spark" d={CLAUDE_MARK} />
      </g>
      {pen !== null ? (
        <g className="ce-walker" transform={`translate(${pointAt(line, pen).join(' ')})`}>
          <circle r="9.5" />
          <g transform={`rotate(${pen * 720})`}>
            <path d={CLAUDE_MARK} transform="translate(-6.5 -6.5) scale(0.54)" />
          </g>
        </g>
      ) : null}
      {fast ? (
        <g transform={`translate(${end + 13} ${ART.cy - 17})`}>
          <circle className="ce-badge" r="8" />
          <path
            className="ce-badge-bolt"
            d="M8.4 1.2 2.8 8h3.6l-.8 4.8L11.2 6H7.6z"
            transform="translate(-5.6 -5.6) scale(0.8)"
          />
        </g>
      ) : null}
      {captions ? (
        <>
          <text className="ce-cap" x={ART.x0} y="139" textAnchor="middle">
            {tr('提问', 'Ask')}
          </text>
          <text className="ce-cap" x={end} y="139" textAnchor="middle">
            {tr('回答', 'Answer')}
          </text>
        </>
      ) : null}
      {running && !reducedMotion() ? (
        // While a reply runs, Claude's spark walks the path.
        <g className="ce-walker">
          <animateMotion dur="3.6s" repeatCount="indefinite" path={line.d} />
          <circle r="9" />
          <path d={CLAUDE_MARK} transform="translate(-6.5 -6.5) scale(0.54)" />
        </g>
      ) : null}
    </svg>
  );
}

/** A crescendo ruler with Claude's spark as the knob. */
function EffortRuler({
  stops,
  pos,
  surge,
  index,
  activeIndex,
  defaultIndex,
  pencil,
  unknown,
  locked,
  valueText,
  sliderRef,
  onScrub,
  onCommit,
}: {
  stops: EffortStop[];
  pos: number;
  surge: number;
  index: number;
  /** The level being read out: it lights its label at once, ahead of the travelling knob. */
  activeIndex: number;
  defaultIndex: number;
  pencil: boolean;
  unknown: boolean;
  locked: boolean;
  valueText: string;
  sliderRef: RefObject<HTMLDivElement | null>;
  onScrub: (pos: number | null) => void;
  onCommit: (index: number) => void;
}) {
  const n = stops.length;
  const span = RULER_W - 2 * RULER_PAD;
  const left = (i: number) => ((RULER_PAD + (i / (n - 1)) * span) / RULER_W) * 100 + '%';
  const [dragging, setDragging] = useState(false);
  /** Focus taken by the pointer shows no ring; the first key press brings it back. */
  const [byPointer, setByPointer] = useState(false);
  const drag = useRef<{ x: number; onKnob: boolean; moved: boolean } | null>(null);
  const posAt = (clientX: number, el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    const x = ((clientX - box.left) / box.width) * RULER_W;
    return clamp(((x - RULER_PAD) / span) * (n - 1), 0, n - 1);
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (locked || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setByPointer(true);
    event.currentTarget.focus({ preventScroll: true });
    const p = posAt(event.clientX, event.currentTarget);
    // Touching the knob without moving it changes nothing (and keeps following the default).
    const onKnob = Math.abs(p - index) < (20 / span) * (n - 1);
    drag.current = { x: event.clientX, onKnob, moved: false };
  };
  // The knob only jumps to the pointer once it actually drags; a click travels there instead.
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || (!d.moved && Math.abs(event.clientX - d.x) < 4)) return;
    d.moved = true;
    setDragging(true);
    onScrub(posAt(event.clientX, event.currentTarget));
  };
  const finish = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    if (d.moved) onScrub(null);
    if (commit && (d.moved || !d.onKnob))
      onCommit(Math.round(posAt(event.clientX, event.currentTarget)));
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    setByPointer(false);
    const steps: Record<string, number> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      PageUp: 2,
      PageDown: -2,
    };
    if (locked || !(event.key in steps || event.key === 'Home' || event.key === 'End')) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? n - 1
          : clamp(index + steps[event.key]!, 0, n - 1);
    if (next !== index) onCommit(next);
  };
  const ticks = (n - 1) * 10 + 1;
  return (
    <div className="ce-ruler" data-pencil={pencil ? '' : undefined}>
      <div
        ref={sliderRef}
        className="ce-track"
        role="slider"
        tabIndex={0}
        aria-label={tr('思考深度', 'Thinking effort')}
        aria-valuemin={0}
        aria-valuemax={n - 1}
        aria-valuenow={index}
        aria-valuetext={valueText}
        aria-disabled={locked || undefined}
        data-dragging={dragging ? '' : undefined}
        data-pointer={byPointer ? '' : undefined}
        onBlur={() => setByPointer(false)}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={(event) => finish(event, true)}
        onPointerCancel={(event) => finish(event, false)}
        onKeyDown={key}
      >
        {Array.from({ length: ticks }, (_, k) => {
          const major = k % 10 === 0;
          // A wave rises around the knob while it travels.
          const wave = surge * Math.exp(-(((k / 10 - pos) / 0.26) ** 2));
          return (
            <i
              key={k}
              className="ce-tick"
              data-major={major ? '' : undefined}
              data-lit={!unknown && k / 10 <= pos + 0.02 ? '' : undefined}
              style={{
                left: left(k / 10),
                height:
                  (5 + 17 * Math.pow(k / (ticks - 1), 1.5) + (major ? 5 : 0)) * (1 + wave * 0.95),
              }}
            />
          );
        })}
        <span
          className="ce-knob"
          style={{ left: left(pos), transform: `scale(${1 + surge * 0.16})` }}
        >
          <Spark style={{ rotate: `${pos * 90}deg` }} />
        </span>
      </div>
      <div className="ce-labels">
        {stops.map((stop, i) => (
          <button
            key={stop.id ?? ''}
            type="button"
            tabIndex={-1}
            className="ce-label"
            style={{ left: left(i) }}
            title={i === defaultIndex ? tr('默认档位', 'Default level') : undefined}
            data-active={!unknown && activeIndex === i ? '' : undefined}
            disabled={locked}
            onClick={() => {
              onCommit(i);
              sliderRef.current?.focus({ preventScroll: true });
            }}
          >
            <span>{stop.label}</span>
            {i === defaultIndex ? <small aria-hidden="true">{tr('默认', 'default')}</small> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

function EffortPanel({
  source,
  choice,
  titleId,
  sliderRef,
}: {
  source: ClaudeEffortProps;
  choice: Choice;
  titleId: string;
  sliderRef: RefObject<HTMLDivElement | null>;
}) {
  const { stops, modelName, placeholder, running, disabled, fast, ultracode, tempo = 1 } = source;
  const n = stops.length;
  const sliderOn = n > 1;
  // While a reply runs the panel still opens, to watch the spark walk, but nothing can change.
  const locked = !!disabled || !!running;
  const [scrub, setScrub] = useState<number | null>(null);
  const rankOf = (i: number) => claudeRank(stops[i]?.id, i, n);
  const rankAt = (p: number) => {
    const c = clamp(p, 0, Math.max(0, n - 1));
    const i = Math.floor(c);
    return rankOf(i) + (rankOf(Math.min(n - 1, i + 1)) - rankOf(i)) * (c - i);
  };
  const copyOf = (i: number) => {
    const stop = stops[i];
    return stop
      ? claudeLevelCopy(stop.id ?? '', {
          label: stop.label,
          description: stop.description,
          rank: rankOf(i),
        })
      : null;
  };
  const readIndex = scrub !== null ? Math.round(scrub) : choice.index;
  const stop = stops[readIndex];
  const copy = copyOf(readIndex);
  const pencil = choice.following && scrub === null;
  const unknown = pencil && !choice.known;
  const name = unknown ? tr('默认', 'Default') : (copy?.name ?? '');
  const defaultName = copyOf(choice.defaultIndex)?.name;
  const { motion, replay } = useChoreography({
    index: choice.index,
    pinned: !choice.following,
    scrub,
    rankAt,
    tempo,
    still: running,
  });
  const rank = rankAt(motion.pos);
  const story = unknown
    ? tr(
        '沿用 Claude Code 的默认档位。选一档即可固定。',
        'Uses the Claude Code default. Pick a level to pin it.',
      )
    : (copy?.story ?? '');
  const ledger = [
    [tr('响应', 'Pace'), copy?.pace],
    [tr('思考', 'Depth'), copy?.depth],
    [tr('用量', 'Usage'), copy?.usage],
  ].map(([label, value]) => [label!, unknown ? '—' : (value ?? '')] as const);
  const caption = tr('思考路径 · 示意', 'Thinking path · illustrative');
  const commit = (i: number) => choice.pick(stops[i]?.id ?? null);
  const hotkeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (locked || !sliderOn || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (/^[1-9]$/.test(key) && Number(key) <= n) commit(Number(key) - 1);
    else if (key === 'd' || key === '0') choice.pick(null);
    else if (key === 'f' && fast) choice.toggleFast();
    else if ((key === 'u' || (event.key === 'Tab' && !event.shiftKey && event.target === sliderRef.current)) && ultracode)
      choice.toggleUltracode();
    else return;
    event.preventDefault();
  };
  return (
    <div
      className="ce-panel"
      data-locked={locked ? '' : undefined}
      style={{ '--ce-tempo': tempo } as CSSProperties}
      onKeyDown={hotkeys}
    >
      <div className="ce-head">
        <Spark className="ce-head-mark" />
        <span className="ce-head-title" id={titleId}>
          {tr('思考深度', 'Thinking effort')}
        </span>
        <span className="ce-model" title={modelName}>
          {modelName}
        </span>
      </div>
      {running ? (
        <div className="ce-running" role="status">
          <Spark />
          <span>
            {tr(
              'Claude 正在回复，结束后可以更改',
              'Claude is replying. You can change this when it finishes.',
            )}
          </span>
        </div>
      ) : null}
      {sliderOn && stop && copy ? (
        <>
          {/* Clicking the drawing writes it again. */}
          <div className="ce-stage" data-replay={running ? undefined : ''} onClick={replay}>
            <ThinkingPathArt
              rank={rank}
              pencil={pencil}
              faint={unknown}
              running={running}
              fast={choice.fastOn}
              motion={motion}
            />
            <div className="ce-legend">
              {running ? (
                <span>{caption}</span>
              ) : (
                <button type="button" className="ce-replay" title={tr('重走一遍', 'Walk it again')}>
                  <ResetIcon />
                  {caption}
                </button>
              )}
              <span
                className="ce-keymap"
                aria-hidden="true"
                style={{ opacity: rank > 0.6 ? 1 : 0 }}
              >
                <i />
                {tr('核对', 'check')}
                {rank > 2.5 ? (
                  <>
                    <b>×</b>
                    {tr('弃路', 'dead end')}
                  </>
                ) : null}
              </span>
            </div>
          </div>
          <div className="ce-title">
            <LevelName key={name} text={name} quick={scrub !== null} />
            {unknown ? null : (
              <Rise key={stop.label} quick={scrub !== null} after={20}>
                <code className="ce-id">{stop.label}</code>
              </Rise>
            )}
            <Rise
              key={pencil ? 'follow' : 'chosen'}
              quick={scrub !== null}
              after={40}
              className="ce-side"
            >
              {pencil ? (
                <span className="ce-follow">{tr('跟随默认', 'Following default')}</span>
              ) : !locked && scrub === null ? (
                <button
                  type="button"
                  className="ce-reset"
                  onClick={() => {
                    choice.pick(null);
                    sliderRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <ResetIcon />
                  {defaultName
                    ? tr('恢复默认 · {name}', 'Reset to {name}', { name: defaultName })
                    : tr('恢复默认', 'Reset')}
                </button>
              ) : null}
            </Rise>
          </div>
          <p className="ce-story" aria-live="polite">
            <Rise key={story} quick={scrub !== null} after={28}>
              {story}
            </Rise>
          </p>
          <dl className="ce-ledger">
            {ledger.map(([label, value], i) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <Rise key={value} quick={scrub !== null} after={40 + i * 25}>
                    {value}
                  </Rise>
                  {i === 0 && choice.fastOn ? <Bolt /> : null}
                </dd>
              </div>
            ))}
          </dl>
          <EffortRuler
            stops={stops}
            pos={motion.pos}
            surge={motion.surge}
            activeIndex={readIndex}
            index={choice.index}
            defaultIndex={choice.defaultIndex}
            pencil={pencil}
            unknown={unknown}
            locked={locked}
            valueText={`${name}${unknown ? '' : ` (${stop.label})`}${pencil ? tr('，跟随默认', ', following default') : ''}`}
            sliderRef={sliderRef}
            onScrub={setScrub}
            onCommit={commit}
          />
        </>
      ) : (
        <div className="ce-empty">
          <Spark />
          <p>{placeholder}</p>
        </div>
      )}
      {fast ? (
        <button
          type="button"
          role="switch"
          aria-checked={choice.fastOn}
          className="ce-fast"
          data-warn={fast.unsupported ? '' : undefined}
          disabled={locked}
          onClick={() => choice.toggleFast()}
        >
          <span className="ce-fast-icon" aria-hidden="true">
            <Bolt />
          </span>
          <span className="ce-fast-text">
            <span className="ce-fast-label">
              {fast.label}
              <code>/fast</code>
            </span>
            <span className="ce-fast-desc">
              {fast.unsupported
                ? tr(
                    '当前模型没有快速模式，开启后可能切换到 Opus',
                    'No fast mode on this model; may switch to Opus',
                  )
                : tr(
                    '同一模型，出字更快 · 按更高价格计费',
                    'Same model, faster output · premium pricing',
                  )}
            </span>
          </span>
          <span className="ce-switch" aria-hidden="true" />
        </button>
      ) : null}
      {ultracode ? (
        <button
          type="button"
          role="switch"
          aria-checked={choice.ultracodeOn}
          className="ce-fast ce-ultra"
          data-warn={ultracode.unsupported ? '' : undefined}
          disabled={locked}
          onClick={() => choice.toggleUltracode()}
        >
          <span className="ce-fast-icon" aria-hidden="true">
            <WorkflowMark />
          </span>
          <span className="ce-fast-text">
            <span className="ce-fast-label">
              {ultracode.label}
              <code>/ultracode</code>
            </span>
            <span className="ce-fast-desc">
              {ultracode.unsupported
                ? tr(
                    '当前模型可能不支持 Ultracode 动态工作流',
                    'Selected model may not support Ultracode workflows',
                  )
                : tr(
                    '自动编排并行子代理工作流 · 仅本次会话，Token 消耗较高',
                    'Auto-orchestrate parallel workflow subagents · session-only, higher token use',
                  )}
            </span>
          </span>
          <span className="ce-switch" aria-hidden="true" />
        </button>
      ) : null}
      {sliderOn && !locked ? (
        <div className="ce-keys" aria-hidden="true">
          <span>
            <kbd>←</kbd>
            <kbd>→</kbd>
            {tr('调节', 'adjust')}
          </span>
          <span>
            <kbd>1–{n}</kbd>
            {tr('直达', 'jump')}
          </span>
          <span>
            <kbd>D</kbd>
            {tr('默认', 'default')}
          </span>
          {fast ? (
            <span>
              <kbd>F</kbd>
              {tr('快速', 'fast')}
            </span>
          ) : null}
          {ultracode ? (
            <span>
              <kbd>Tab</kbd>
              Ultracode
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The module laid out in place (settings, previews). */
export function ClaudeEffortCard(props: ClaudeEffortProps) {
  useLocale();
  const choice = useEffortChoice(props);
  const titleId = useId();
  const slider = useRef<HTMLDivElement>(null);
  return (
    <div className="ce-scope ce-card" role="group" aria-labelledby={titleId}>
      <EffortPanel source={props} choice={choice} titleId={titleId} sliderRef={slider} />
    </div>
  );
}

/** The chip's miniature path is written afresh whenever the level changes. */
function ChipGlyph({ rank }: { rank: number }) {
  return (
    <svg className="ce-glyph" viewBox="0 0 30 14" aria-hidden="true">
      <path key={rank} d={pathData(rank, GLYPH, 120)} pathLength={1} />
    </svg>
  );
}

/** Composer chip (miniature thinking path + level name) and the popover that holds the module. */
export function ClaudeEffortControl(props: ClaudeEffortProps) {
  useLocale();
  const { stops, running, disabled, busy, onOpen } = props;
  const choice = useEffortChoice(props);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<CSSProperties>(OFFSCREEN);
  const titleId = useId();
  const chip = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  // A running reply locks the choice but keeps the chip open for viewing.
  const shut = !!disabled && !running;

  const nameOf = (i: number) => {
    const stop = stops[i]!;
    return claudeLevelCopy(stop.id ?? '', {
      label: stop.label,
      description: stop.description,
      rank: claudeRank(stop.id, i, stops.length),
    }).name;
  };
  const stop = stops[choice.index];
  const unknown = !stop || (choice.following && !choice.known);
  const chipName = unknown ? tr('默认', 'Default') : nameOf(choice.index);
  // Every name the chip can show, on any Claude model: it is sized for the longest of them.
  const chipNames = new Set([
    ...CLAUDE_SCALE.map((id, rank) => claudeLevelCopy(id, { label: id, rank }).name),
    ...stops.map((_, i) => nameOf(i)),
    tr('默认', 'Default'),
  ]);
  const title = [
    tr('思考深度：', 'Effort: ') +
      (unknown ? tr('默认', 'Default') : `${nameOf(choice.index)} (${stop.label})`),
    choice.following ? tr('跟随默认', 'following default') : '',
    choice.ultracodeOn ? 'Ultracode' : '',
    choice.fastOn ? tr('快速模式', 'Fast mode') : '',
    running
      ? tr('回复进行中，可查看，结束后可更改', 'Reply in progress; view only until it finishes')
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const close = (restore: boolean) => {
    choice.flush();
    setOpen(false);
    if (restore) chip.current?.focus();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  const show = () => {
    if (shut) return;
    onOpen?.();
    setPlace(OFFSCREEN);
    setOpen(true);
  };
  useEffect(() => {
    if (shut) setOpen(false);
  }, [shut]);

  // Right-aligned above the chip, below when there is more room there.
  useLayoutEffect(() => {
    if (!open) return;
    const content = pop.current?.firstElementChild as HTMLElement | null | undefined;
    const placeIt = () => {
      const anchor = chip.current?.getBoundingClientRect();
      const box = pop.current;
      if (!anchor || !box || !content) return;
      if (anchor.width === 0 && anchor.height === 0) {
        closeRef.current(false);
        return;
      }
      // offsetWidth/Height ignore the entrance transform, so the right edges line up exactly.
      const width = box.offsetWidth;
      const topInset = viewportTopInset();
      const above = Math.max(0, anchor.top - topInset - 8);
      const below = Math.max(0, window.innerHeight - anchor.bottom - 16);
      const up = above >= content.offsetHeight + 2 || above >= below;
      const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
      const maxHeight = Math.max(160, up ? above : below);
      setPlace(
        up
          ? { left, bottom: window.innerHeight - anchor.top + 8, maxHeight }
          : { left, top: anchor.bottom + 8, maxHeight },
      );
    };
    placeIt();
    const watch = new ResizeObserver(placeIt);
    if (content) watch.observe(content);
    if (chip.current) watch.observe(chip.current);
    window.addEventListener('resize', placeIt);
    window.addEventListener('scroll', placeIt, true);
    slider.current?.focus({ preventScroll: true });
    if (!slider.current) pop.current?.focus({ preventScroll: true });
    return () => {
      watch?.disconnect();
      window.removeEventListener('resize', placeIt);
      window.removeEventListener('scroll', placeIt, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      if (!pop.current?.contains(target) && !chip.current?.contains(target)) close(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <button
        ref={chip}
        type="button"
        className="ce-scope ce-chip"
        data-default={choice.following ? '' : undefined}
        data-unknown={unknown ? '' : undefined}
        data-ultracode={choice.ultracodeOn ? '' : undefined}
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={busy || undefined}
        data-running={running ? '' : undefined}
        disabled={shut}
        style={{ '--ce-tempo': props.tempo ?? 1 } as CSSProperties}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={(event) => {
          if (!open && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault();
            show();
          }
        }}
      >
        {/* Hidden names hold the width, so no pick ever moves the controls beside the chip. */}
        <span className="ce-chip-size" aria-hidden="true">
          {[...chipNames].map((name) => (
            <span key={name}>{name}</span>
          ))}
        </span>
        <span className="ce-chip-face" aria-hidden="true">
          <ChipGlyph rank={unknown ? 0 : claudeRank(stop.id, choice.index, stops.length)} />
          <span key={chipName} className="ce-chip-name">
            {chipName}
          </span>
          {/* Active mode indicator takes the chevron's 11px slot so the chip width never changes. */}
          {choice.fastOn ? (
            <Bolt className="ce-chip-mark ce-chip-bolt" />
          ) : choice.ultracodeOn ? (
            <WorkflowMark className="ce-chip-mark ce-chip-ultra" />
          ) : (
            <svg className="ce-chip-mark ce-chip-chev" viewBox="0 0 10 10">
              <path
                d="M2.5 6.2 5 3.7l2.5 2.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </span>
      </button>
      {open
        ? createPortal(
            <div
              ref={pop}
              className="ce-scope ce-pop"
              role="dialog"
              aria-labelledby={titleId}
              tabIndex={-1}
              style={place}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                close(true);
              }}
              onBlur={(event) => {
                const next = event.relatedTarget as Node | null;
                if (next && !pop.current?.contains(next) && !chip.current?.contains(next))
                  close(false);
              }}
            >
              <EffortPanel source={props} choice={choice} titleId={titleId} sliderRef={slider} />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
