import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  allLevelNames,
  elementOf,
  elementTagline,
  levelCopy,
  litLines,
  orbitalOf,
  spectrumAt,
  wavelengthColor,
  type ElementIdentity,
  type Orbital,
} from './lib-antigravity-effort.ts';
import {
  createOrbitalCloud,
  type CloudTarget,
  type OrbitalCloud,
  type Photon,
} from './lib-antigravity-orbital.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import type { EffortStop } from './ui-effort-slider.tsx';
import './styles-antigravity-effort.css';

/** The contract of EffortControl (Antigravity has no fast mode), so sessions can swap this in. */
export type AntigravityEffortProps = {
  stops: EffortStop[];
  /** The explicit choice; null follows the default. */
  value: string | null;
  defaultEffort: string | null;
  modelDefault?: string | null;
  labelOf: (id: string) => string;
  modelName: string;
  /** Helps pick the element when the display name does not say it. */
  modelId?: string | null;
  placeholder?: string;
  running?: boolean;
  disabled?: boolean;
  busy?: boolean;
  onOpen?: () => void;
  onChange: (effort: string | null) => void;
  /** Stretches the motion; 1 is the shipped pace. */
  tempo?: number;
};

const DEBOUNCE_MS = 260;
const OFFSCREEN: CSSProperties = { left: -10000, top: 0 };
const viewportTopInset = () => {
  const bar = document.querySelector<HTMLElement>('.app-titlebar');
  if (!bar) return 8;
  const rect = bar.getBoundingClientRect();
  return rect.height > 0 && rect.bottom > 0 ? Math.ceil(rect.bottom) + 8 : 8;
};
const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Optimistic pick with a debounced save. */
function useLevelChoice({
  stops,
  value,
  defaultEffort,
  modelDefault,
  busy,
  disabled,
  onChange,
}: AntigravityEffortProps) {
  const [selected, setSelected] = useState<{ id: string | null } | null>(null);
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
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const pick = (id: string | null) => {
    if (disabled) return;
    if (pending.current) window.clearTimeout(pending.current.timer);
    if (id === latest.current.value) {
      pending.current = null;
      setSelected(null);
      return;
    }
    setSelected({ id });
    pending.current = { id, timer: window.setTimeout(() => flushRef.current(), DEBOUNCE_MS) };
  };
  useEffect(() => () => flushRef.current(), []);
  useEffect(() => {
    if (!pending.current && (!busy || selected?.id === value)) setSelected(null);
  }, [value, busy, selected?.id]);
  useEffect(() => {
    if (!disabled) return;
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    setSelected(null);
  }, [disabled]);

  const effective = selected ? selected.id : value;
  const find = (id: string | null | undefined) =>
    id ? stops.findIndex((stop) => stop.id === id) : -1;
  const found = [effective, defaultEffort, modelDefault].map(find).find((i) => i >= 0);
  return {
    following: !effective,
    /** False when nothing says which level is in effect. */
    known: found !== undefined,
    index: found ?? Math.max(0, Math.floor((stops.length - 1) / 2)),
    defaultIndex: find(defaultEffort ?? modelDefault),
    pick,
    flush,
  };
}
type Choice = ReturnType<typeof useLevelChoice>;

/** Level facts shared by the panel and the chip. */
function levelsOf(stops: EffortStop[]) {
  const orbital = (i: number): Orbital => orbitalOf(stops[i]?.id, i, stops.length);
  const copy = (i: number) => {
    const stop = stops[i];
    return stop
      ? levelCopy(stop.id ?? '', {
          label: stop.label,
          description: stop.description,
          orbital: orbital(i),
        })
      : null;
  };
  return { orbital, copy };
}

const identify = (props: AntigravityEffortProps) =>
  elementOf([props.modelId, props.modelName].filter(Boolean).join(' '));

/* ---------- marks ---------- */

const PETAL_WIDTH = [0, 5.4, 4.1, 3, 2.35];
const PETAL_START = [0, 45, 45, 30, 0];

/** The orbital in miniature: a sphere, then two, four, six petals. */
export function OrbitalGlyph({ l, className = '' }: { l: number; className?: string }) {
  const level = clamp(l, 0, 4);
  const w = PETAL_WIDTH[level]!;
  return (
    <svg className={`ge-glyph ${className}`} viewBox="-11 -11 22 22" aria-hidden="true">
      {level === 0 ? (
        <>
          <circle r="7.4" className="ge-glyph-shell" />
          <circle r="3.4" />
        </>
      ) : (
        <>
          {Array.from({ length: level * 2 }, (_, i) => (
            <path
              key={i}
              d={`M0 0C${w} -2.6 ${w * 1.15} -8.6 0 -9.8C${-w * 1.15} -8.6 ${-w} -2.6 0 0Z`}
              transform={`rotate(${PETAL_START[level]! + (i * 180) / level})`}
              data-minor={i % 2 ? '' : undefined}
            />
          ))}
          <circle r="1.5" className="ge-glyph-core" />
        </>
      )}
    </svg>
  );
}

const SPARKLE = 'M0-50C3-18 18-3 50 0 18 3 3 18 0 50-3 18-18 3-50 0-18-3-3-18 0-50Z';

function Sparkle({ className = '' }: { className?: string }) {
  const id = 'ge-spark' + useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg className={`ge-sparkle ${className}`} viewBox="-50 -50 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="-50" y1="50" x2="50" y2="-50">
          <stop offset="0" className="ge-spark-1" />
          <stop offset=".52" className="ge-spark-2" />
          <stop offset="1" className="ge-spark-3" />
        </linearGradient>
      </defs>
      <path d={SPARKLE} fill={`url(#${id})`} />
    </svg>
  );
}

/** The Antigravity arch, for models that are not an element. */
function Arch() {
  return (
    <svg viewBox="20 20 140 140" aria-hidden="true">
      <path d="M144.248 149.062C151.748 154.688 162.998 150.938 152.685 140.625C121.748 110.625 128.31 28.125 89.8727 28.125C51.4352 28.125 57.9977 110.625 27.0602 140.625C15.8102 151.875 27.9977 154.688 35.4977 149.062C64.5602 129.375 62.6852 94.6875 89.8727 94.6875C117.06 94.6875 115.185 129.375 144.248 149.062Z" />
    </svg>
  );
}

/** The model as a periodic-table cell. */
function ElementCell({ element }: { element: ElementIdentity }) {
  const { atom } = element;
  return (
    <div className="ge-cell" aria-hidden="true">
      {atom ? (
        <>
          <span className="ge-cell-z">{atom.z}</span>
          <b>{atom.symbol}</b>
          <span className="ge-cell-name">{atom.name}</span>
          <span className="ge-cell-mass">{atom.mass}</span>
        </>
      ) : element.key === 'gemini' ? (
        <Sparkle />
      ) : (
        <Arch />
      )}
    </div>
  );
}

/** Graphene: carbon's own lattice. */
function Lattice() {
  const id = 'ge-hex' + useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg className="ge-scenery ge-lattice" viewBox="0 0 200 160" aria-hidden="true">
      <defs>
        <pattern id={id} width="24" height="41.57" patternUnits="userSpaceOnUse">
          <path d="M12 0 24 6.93V20.78L12 27.71 0 20.78V6.93ZM12 27.71v13.86" />
        </pattern>
      </defs>
      <rect width="200" height="160" fill={`url(#${id})`} />
    </svg>
  );
}

/** The backdrop of each element's launch art. */
function Scenery({ element }: { element: ElementIdentity }) {
  switch (element.key) {
    case 'H':
      return (
        <div className="ge-scenery" aria-hidden="true">
          {[
            [9, 62],
            [22, 36],
            [31, 78],
            [68, 24],
            [79, 66],
            [91, 47],
            [56, 82],
          ].map(([x, y], i) => (
            <i key={i} style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${-i * 0.9}s` }}>
              4
            </i>
          ))}
        </div>
      );
    case 'C':
      return <Lattice />;
    case 'Ne':
      // The standoffs and leads that hold a neon sign to its wall.
      return (
        <svg
          className="ge-scenery ge-mounts"
          viewBox="0 0 400 206"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d="M214 0v13M288 0c0 14-6 18-6 30M44 206c0-22 20-20 22-46" />
          <circle cx="214" cy="16" r="3" />
          <circle cx="282" cy="33" r="3" />
          <circle cx="66" cy="157" r="3" />
          <circle cx="346" cy="128" r="3" />
        </svg>
      );
    case 'Ar':
      return (
        <div className="ge-scenery ge-four" aria-hidden="true">
          4
        </div>
      );
    default:
      return <div className="ge-scenery ge-dashes" aria-hidden="true" />;
  }
}

/** Counts theme changes, so the canvas can read its inks again. */
function useThemeTick() {
  const [tick, setTick] = useState(0);
  // A layout effect: attached before an ancestor's own layout effect can set the theme.
  useLayoutEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const root = new MutationObserver(bump);
    root.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener('change', bump);
    return () => {
      root.disconnect();
      media?.removeEventListener('change', bump);
    };
  }, []);
  return tick;
}

/** Reads the inks the stylesheet gives this element and theme. */
export function inkOf(el: Element) {
  const style = getComputedStyle(el);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return {
    a: read('--ge-ink-a') || '#3186ff',
    b: read('--ge-ink-b') || '#9b72cb',
    core: read('--ge-ink-core') || '#ffffff',
    additive: read('--ge-additive') === '1',
  };
}

/** The hero: the level as an orbital cloud in the element's own scene. */
function OrbitalStage({
  element,
  modelName,
  target,
  orbital,
  running,
  tempo,
  replayPath,
}: {
  element: ElementIdentity;
  modelName: string;
  target: CloudTarget;
  orbital: Orbital;
  running: boolean;
  tempo: number;
  /** The orbitals climbed through on replay, ending at the current one. */
  replayPath: CloudTarget[];
}) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cloud = useRef<OrbitalCloud | null>(null);
  const lastL = useRef<number | null>(null);
  const [flash, setFlash] = useState<{ line: number; key: number } | null>(null);
  const drag = useRef<{ x: number; y: number; lastX: number; vx: number; moved: boolean } | null>(
    null,
  );
  const theme = useThemeTick();
  const lit = target.superposed ? 0 : litLines(element.lines.length, target.l);

  useLayoutEffect(() => {
    const engine = createOrbitalCloud(canvas.current!, { still: reducedMotion() });
    cloud.current = engine;
    return () => {
      engine.destroy();
      cloud.current = null;
      lastL.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    cloud.current?.ink(inkOf(stage.current!));
  }, [element.key, theme]);
  useLayoutEffect(() => {
    cloud.current?.tempo(tempo);
  }, [tempo]);
  useLayoutEffect(() => {
    const before = lastL.current;
    lastL.current = target.l;
    // A step down gives off light at one of the element's own wavelengths.
    let photon: Photon | null = null;
    if (before !== null && target.l < before && !target.superposed) {
      const line = Math.min(element.lines.length - 1, before);
      const board = canvas.current!.getBoundingClientRect();
      const mark = stage.current!.querySelector(`[data-line="${line}"]`)?.getBoundingClientRect();
      const color = line >= 0 ? wavelengthColor(element.lines[line]!) : inkOf(stage.current!).a;
      photon = {
        color,
        x: mark ? mark.left + mark.width / 2 - board.left : board.width * 0.78,
        y: mark ? mark.top + mark.height / 2 - board.top : board.height - 16,
      };
      if (line >= 0) setFlash((last) => ({ line, key: (last?.key ?? 0) + 1 }));
    }
    cloud.current?.show(target, { photon });
  }, [target.l, target.size, target.observed, target.superposed]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    cloud.current?.running(running);
  }, [running]);

  const local = (event: PointerEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top] as const;
  };
  const replay = () => {
    if (!running) cloud.current?.replay(replayPath);
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      lastX: event.clientX,
      vx: 0,
      moved: false,
    };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    // Always where the hand is, so the field makes way at the right spot once a drag ends.
    cloud.current?.pointer(...local(event));
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 4) return;
    d.moved = true;
    d.vx = event.clientX - d.lastX;
    cloud.current?.drag(event.clientX - d.lastX, event.clientY - d.y);
    d.lastX = event.clientX;
    d.y = event.clientY;
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) cloud.current?.release(d.vx);
    else replay();
  };

  return (
    <div
      ref={stage}
      className="ge-stage"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        drag.current = null;
        cloud.current?.release();
      }}
      onPointerLeave={() => cloud.current?.pointer(null)}
    >
      <Scenery element={element} />
      <canvas ref={canvas} className="ge-canvas" aria-hidden="true" />
      <div className="ge-brand">
        <span className="ge-brand-line">
          <Sparkle />
          <span className="ge-brand-name" title={modelName}>
            {modelName}
          </span>
        </span>
        <span className="ge-tagline">{elementTagline(element.key)}</span>
      </div>
      <ElementCell element={element} />
      <div className="ge-foot">
        {target.superposed ? (
          // No level to name: every orbital at once.
          <span className="ge-replay ge-tag">{tr('叠加态', 'Superposition')}</span>
        ) : (
          <button
            type="button"
            className="ge-replay"
            title={tr('从 1s 起重播', 'Replay from 1s')}
            disabled={running}
            onClick={replay}
          >
            <svg viewBox="0 0 14 14" aria-hidden="true">
              <path d="M3 5.4a4.3 4.3 0 1 1-.2 2.8M3 2.2v3.3h3.3" />
            </svg>
            <b>{orbital.code}</b>
            <span>
              n={orbital.n} l={orbital.l}
            </span>
          </button>
        )}
        {element.lines.length ? (
          <span className="ge-spectrum" aria-hidden="true">
            <span className="ge-band">
              {element.lines.map((nm, i) => (
                <i
                  key={`${element.key}-${nm}`}
                  data-line={i}
                  data-lit={i < lit ? '' : undefined}
                  style={
                    {
                      left: `${3 + spectrumAt(nm) * 94}%`,
                      '--c': wavelengthColor(nm),
                    } as CSSProperties
                  }
                >
                  {flash?.line === i ? <b key={flash.key} /> : null}
                </i>
              ))}
            </span>
            <span className="ge-series">{element.series}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** Text that rises into place; immediate while a drag is passing over it. */
function Rise({ quick, children }: { quick: boolean; children: ReactNode }) {
  const [instant] = useState(quick);
  return (
    <span className="ge-rise" data-quick={instant ? '' : undefined}>
      {children}
    </span>
  );
}

function Meter({
  label,
  word,
  bars,
  quick,
}: {
  label: string;
  word: string;
  bars: number;
  quick: boolean;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <Rise key={word} quick={quick}>
          {word}
        </Rise>
        <span className="ge-bars" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <i
              key={i}
              data-on={i < bars ? '' : undefined}
              style={{ transitionDelay: `${i * 30}ms` }}
            />
          ))}
        </span>
      </dd>
    </div>
  );
}

/** One tile per level; the chosen one lifts off the floor. */
function LevelTiles({
  stops,
  index,
  defaultIndex,
  following,
  unknown,
  locked,
  labelledBy,
  rowRef,
  onScrub,
  onCommit,
}: {
  stops: EffortStop[];
  index: number;
  defaultIndex: number;
  following: boolean;
  unknown: boolean;
  locked: boolean;
  labelledBy: string;
  rowRef: RefObject<HTMLDivElement | null>;
  onScrub: (index: number | null) => void;
  onCommit: (index: number) => void;
}) {
  const n = stops.length;
  const { orbital, copy } = levelsOf(stops);
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const at = (clientX: number) => {
    const box = rowRef.current!.getBoundingClientRect();
    return clamp(Math.floor(((clientX - box.left) / box.width) * n), 0, n - 1);
  };
  const focus = (i: number) =>
    rowRef.current?.querySelectorAll<HTMLButtonElement>('.ge-level')[i]?.focus({
      preventScroll: true,
    });
  const finish = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    setDragging(false);
    onScrub(null);
    if (commit) {
      const i = at(event.clientX);
      onCommit(i);
      focus(i);
    }
  };
  return (
    <div
      ref={rowRef}
      className="ge-levels"
      role="radiogroup"
      aria-labelledby={labelledBy}
      data-following={following ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-dense={n > 4 ? '' : undefined}
      style={{ '--n': n, '--i': index } as CSSProperties}
      onPointerDown={(event) => {
        if (!locked && event.button === 0) drag.current = { x: event.clientX, moved: false };
      }}
      onPointerMove={(event) => {
        const d = drag.current;
        if (!d || (!d.moved && Math.abs(event.clientX - d.x) < 6)) return;
        if (!d.moved) {
          d.moved = true;
          setDragging(true);
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        onScrub(at(event.clientX));
      }}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
    >
      {unknown ? null : <span className="ge-thumb" aria-hidden="true" />}
      {stops.map((stop, i) => {
        const name = copy(i)!.name;
        const on = !unknown && i === index;
        return (
          <button
            key={stop.id ?? ''}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={name + (i === defaultIndex ? tr('（默认）', ' (default)') : '')}
            tabIndex={i === index ? 0 : -1}
            className="ge-level"
            data-on={on ? '' : undefined}
            disabled={locked}
            onClick={() => {
              onCommit(i);
              focus(i);
            }}
          >
            <OrbitalGlyph l={orbital(i).l} />
            <span className="ge-level-name">{name}</span>
            <span className="ge-level-code" aria-hidden="true">
              {orbital(i).code}
            </span>
            {i === defaultIndex ? (
              <span className="ge-level-default" aria-hidden="true">
                {tr('默认', 'default')}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function EffortPanel({
  source,
  choice,
  titleId,
  rowRef,
}: {
  source: AntigravityEffortProps;
  choice: Choice;
  titleId: string;
  rowRef: RefObject<HTMLDivElement | null>;
}) {
  const { stops, modelName, placeholder, running = false, disabled, tempo = 1 } = source;
  const n = stops.length;
  const locked = !!disabled;
  const [scrub, setScrub] = useState<number | null>(null);
  const element = identify(source);
  const { orbital, copy } = levelsOf(stops);
  const read = scrub ?? choice.index;
  const stop = stops[read];
  const level = copy(read);
  const following = choice.following && scrub === null;
  const unknown = !stop || (following && !choice.known);
  const shown = orbital(read);
  const name = unknown ? tr('默认', 'Default') : level!.name;
  const defaultName = copy(choice.defaultIndex)?.name;
  const quick = scrub !== null;
  const story = unknown
    ? tr(
        '沿用 Antigravity 的默认级别。选一档即可固定。',
        'Uses the Antigravity default. Pick a level to pin it.',
      )
    : level!.story;
  const target: CloudTarget = {
    l: unknown ? 0 : shown.l,
    size: unknown ? 1 : shown.size,
    observed: !following,
    superposed: unknown,
  };
  const replayPath = unknown
    ? []
    : stops
        .slice(0, read + 1)
        .map((_, i) => ({ ...target, l: orbital(i).l, size: orbital(i).size }));
  const commit = (i: number) => choice.pick(stops[i]?.id ?? null);
  const focusTile = (i: number) =>
    rowRef.current?.querySelectorAll<HTMLButtonElement>('.ge-level')[i]?.focus({
      preventScroll: true,
    });
  /** Back to following the default; focus goes where the selection goes. */
  const follow = () => {
    choice.pick(null);
    focusTile(choice.defaultIndex >= 0 ? choice.defaultIndex : choice.index);
  };
  const hotkeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (locked || !n || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();
    // Up means more energy, like the cloud it drives.
    const step: Record<string, number> = {
      arrowright: 1,
      arrowup: 1,
      arrowleft: -1,
      arrowdown: -1,
    };
    let next: number | null = null;
    if (key in step) next = clamp(choice.index + step[key]!, 0, n - 1);
    else if (key === 'home') next = 0;
    else if (key === 'end') next = n - 1;
    else if (/^[1-9]$/.test(key) && Number(key) <= n) next = Number(key) - 1;
    else if (key !== 'd' && key !== '0') return;
    event.preventDefault();
    if (next === null) {
      follow();
      return;
    }
    commit(next);
    focusTile(next);
  };

  return (
    <div
      className="ge-panel"
      data-locked={locked ? '' : undefined}
      style={{ '--ge-tempo': tempo } as CSSProperties}
      onKeyDown={hotkeys}
    >
      <OrbitalStage
        element={element}
        modelName={modelName}
        target={target}
        orbital={shown}
        running={running}
        tempo={tempo}
        replayPath={replayPath}
      />
      <div className="ge-body">
        {running ? (
          <div className="ge-running" role="status">
            <Sparkle />
            {tr(
              'Antigravity 正在回复，结束后可以更改',
              'Antigravity is replying. You can change this when it finishes.',
            )}
          </div>
        ) : null}
        <div className="ge-eyebrow">
          <span id={titleId}>{tr('思考级别', 'Thinking level')}</span>
          {!n ? null : following ? (
            <span className="ge-follow">{tr('跟随默认', 'Following default')}</span>
          ) : !locked && scrub === null ? (
            <button type="button" className="ge-reset" onClick={follow}>
              {choice.index === choice.defaultIndex
                ? tr('改为跟随默认', 'Follow default')
                : defaultName
                  ? tr('恢复默认 · {name}', 'Reset to {name}', { name: defaultName })
                  : tr('恢复默认', 'Reset')}
            </button>
          ) : null}
        </div>
        {n && level ? (
          <>
            <div className="ge-title">
              <Rise key={name} quick={quick}>
                <span className="ge-name">{name}</span>
              </Rise>
              {unknown ? null : <code className="ge-id">{stop!.id}</code>}
            </div>
            <p className="ge-story" aria-live="polite">
              <Rise key={story} quick={quick}>
                {story}
              </Rise>
            </p>
            <dl className="ge-meters">
              <Meter
                label={tr('耗时', 'Time')}
                word={unknown ? '—' : level.time.word}
                bars={unknown ? 0 : level.time.bars}
                quick={quick}
              />
              <Meter
                label={tr('推理', 'Depth')}
                word={unknown ? '—' : level.depth.word}
                bars={unknown ? 0 : level.depth.bars}
                quick={quick}
              />
              <Meter
                label={tr('额度', 'Quota')}
                word={unknown ? '—' : level.quota.word}
                bars={unknown ? 0 : level.quota.bars}
                quick={quick}
              />
            </dl>
            <LevelTiles
              stops={stops}
              index={read}
              defaultIndex={choice.defaultIndex}
              following={following}
              unknown={unknown}
              locked={locked}
              labelledBy={titleId}
              rowRef={rowRef}
              onScrub={setScrub}
              onCommit={commit}
            />
          </>
        ) : (
          <p className="ge-empty">{placeholder}</p>
        )}
      </div>
      {n > 1 && !locked ? (
        <div className="ge-keys" aria-hidden="true">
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
          <span className="ge-keys-hint">
            {tr('拖动电子云可旋转', 'Drag the cloud to turn it')}
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** The module laid out in place (settings, previews). */
export function AntigravityEffortCard(props: AntigravityEffortProps) {
  useLocale();
  const choice = useLevelChoice(props);
  const titleId = useId();
  const row = useRef<HTMLDivElement>(null);
  return (
    <div
      className="ge-scope ge-card"
      data-element={identify(props).key}
      role="group"
      aria-labelledby={titleId}
    >
      <EffortPanel source={props} choice={choice} titleId={titleId} rowRef={row} />
    </div>
  );
}

/** Composer chip (the orbital in miniature + level name) and the popover that holds the module. */
export function AntigravityEffortControl(props: AntigravityEffortProps) {
  useLocale();
  const { stops, running, disabled, busy, onOpen } = props;
  const choice = useLevelChoice(props);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<CSSProperties>(OFFSCREEN);
  const titleId = useId();
  const chip = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);

  // A running reply locks the choice but keeps the chip open for viewing, as Claude's does.
  const shut = !!disabled && !running;

  const element = identify(props);
  const { orbital, copy } = levelsOf(stops);
  const stop = stops[choice.index];
  // Before the model list is read there are no stops; the saved or default level is still known.
  const lone = stops.length ? null : (props.value ?? props.defaultEffort ?? props.modelDefault);
  const loneOrbital = lone ? orbitalOf(lone, 0, 1) : null;
  const unknown = !lone && (!stop || (choice.following && !choice.known));
  const glyph = loneOrbital ?? (unknown ? null : orbital(choice.index));
  const chipName =
    lone && loneOrbital
      ? levelCopy(lone, { label: props.labelOf(lone), orbital: loneOrbital }).name
      : unknown
        ? tr('默认', 'Default')
        : copy(choice.index)!.name;
  // Every name the chip can show on any model: it is sized for the longest of them.
  const chipNames = new Set([
    ...allLevelNames(),
    ...stops.map((_, i) => copy(i)!.name),
    tr('默认', 'Default'),
    chipName,
  ]);
  const title = [
    tr('思考级别：', 'Thinking level: ') + chipName,
    choice.following ? tr('跟随默认', 'following default') : '',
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
    const first = row.current?.querySelector<HTMLButtonElement>('.ge-level[tabindex="0"]');
    (first ?? pop.current)?.focus({ preventScroll: true });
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
      if (!pop.current?.contains(target) && !chip.current?.contains(target))
        closeRef.current(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return (
    <>
      <button
        ref={chip}
        type="button"
        className="ge-scope ge-chip"
        data-element={element.key}
        data-default={choice.following ? '' : undefined}
        data-unknown={unknown ? '' : undefined}
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={busy || undefined}
        data-running={running ? '' : undefined}
        disabled={shut}
        style={{ '--ge-tempo': props.tempo ?? 1 } as CSSProperties}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={(event) => {
          if (!open && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault();
            show();
          }
        }}
      >
        {/* Hidden names hold the width, so no pick ever moves the controls beside the chip. */}
        <span className="ge-chip-size" aria-hidden="true">
          {[...chipNames].map((name) => (
            <span key={name}>{name}</span>
          ))}
        </span>
        <span className="ge-chip-face" aria-hidden="true">
          <span key={glyph?.code ?? 'u'} className="ge-chip-orbital">
            <OrbitalGlyph l={glyph?.l ?? 0} />
          </span>
          <span key={chipName} className="ge-chip-name">
            {chipName}
          </span>
          <svg className="ge-chip-chev" viewBox="0 0 10 10">
            <path d="M2.5 6.2 5 3.7l2.5 2.5" />
          </svg>
        </span>
      </button>
      {open
        ? createPortal(
            <div
              ref={pop}
              className="ge-scope ge-pop"
              data-element={element.key}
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
              <EffortPanel source={props} choice={choice} titleId={titleId} rowRef={row} />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
