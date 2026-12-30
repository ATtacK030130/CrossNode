import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatClaudeDuration, formatClaudeTokens } from './lib-claude-spinner.ts';
import { liveLine, type LiveInfo, type LiveLine, type LiveState } from './lib-live-row.ts';
import { piSpinnerShape, type SpinnerShape } from './lib-provider-spinner.ts';
import { AntigravityCrystal } from './ui-antigravity-crystal.tsx';
import { ClaudeMark } from './ui-claude-mark.tsx';
import { GrokOrbitGlyph, HalftoneWhale, InkPoint, MinimaxWaveGlyph, PiBlocksGlyph } from './ui-provider-spinner.tsx';
import { ZcodeDots } from './ui-zcode-dots.tsx';
import './styles-live-row.css';

/** A run of very short operations changes the words at once, but each shape of the glyph stays this long. */
const SHAPE_MS = 600;
/** How long the old words take to lift away; matches live-word-out. */
const GHOST_MS = 180;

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

/** Smoothly rolls displayed token count toward real API snapshots instead of snapping abruptly. */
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

function useElapsedSeconds(startedAt?: string | null): number {
  const [mountTime] = useState(() => Date.now());
  const startMs = useMemo(() => {
    const parsed = startedAt ? Date.parse(startedAt) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : mountTime;
  }, [startedAt, mountTime]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startMs]);
  return Math.max(0, Math.floor((now - startMs) / 1000));
}

/** Follows a value, but lets each one stand for at least `ms`; what is latest by then wins. */
function useDwell<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const since = useRef(-Infinity);
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const commit = () => {
      since.current = performance.now();
      setShown(value);
    };
    const left = since.current + ms - performance.now();
    if (left <= 0) {
      commit();
      return;
    }
    const timer = window.setTimeout(commit, left);
    return () => window.clearTimeout(timer);
  }, [value, shown, ms]);
  return shown;
}

const SHAPES: Record<LiveState, SpinnerShape> = {
  think: 'think', reply: 'reply', read: 'read', search: 'read', edit: 'edit', compose: 'edit', run: 'run', wait: 'think', pack: 'think',
};

/**
 * Each agent keeps its own glyph, in the shape of what it is doing. `gone` is the moment after the work
 * has settled: the marks of Claude, Antigravity and ZCode leave by themselves, the others fade in the shape they had.
 */
export function AgentIcon({ provider, state, activity }: Pick<LiveInfo, 'provider' | 'activity'> & { state: LiveState | 'gone' }) {
  const still = useReducedMotion();
  const shown = useDwell(state, SHAPE_MS);
  const last = useRef<LiveState>('think');
  if (shown !== 'gone') last.current = shown;
  const shape = SHAPES[last.current];
  // MiniMax, Grok and ZCode do not draw a compaction yet; they think meanwhile.
  const packing = last.current === 'pack', plain = last.current === 'pack' ? 'think' : last.current;
  let glyph: ReactNode;
  switch (provider) {
    case 'claude':
      glyph = <ClaudeMark state={state === 'gone' ? 'gone' : last.current === 'reply' ? 'think' : last.current} still={still} />;
      break;
    case 'antigravity': glyph = <AntigravityCrystal state={shown === 'gone' ? 'gone' : last.current} still={still} />; break;
    case 'zcode': glyph = <ZcodeDots state={state === 'gone' ? 'gone' : plain} still={still} />; break;
    case 'codex': glyph = <InkPoint shape={packing ? 'pack' : shape} reducedMotion={still} />; break;
    case 'dsh': glyph = <HalftoneWhale shape={packing ? 'pack' : shape} reducedMotion={still} />; break;
    case 'minimax': glyph = <MinimaxWaveGlyph shape={shape} reducedMotion={still} />; break;
    case 'grok': glyph = <GrokOrbitGlyph shape={shape} reducedMotion={still} />; break;
    case 'pi': {
      // Pi also draws the two waits it reports itself.
      const own = packing ? 'pack' : piSpinnerShape(activity);
      glyph = <PiBlocksGlyph shape={(own === 'pack' || own === 'retry') && (shape === 'think' || shape === 'reply') ? own : shape} reducedMotion={still} />;
      break;
    }
    default: glyph = <i className="status-dot" data-state="running" />;
  }
  return <span className="live-icon" data-provider={provider} aria-hidden="true">{glyph}</span>;
}

/** The verb; with `wave` its ellipsis is three dots that hop one after the other. */
function VerbText({ line }: { line: LiveLine }) {
  if (!line.wave) return line.verb;
  return <>{line.verb.slice(0, -1)}<span className="live-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></>;
}

/**
 * The words of the live row, swapped in place: the old ones lift away, the new ones rise, a verb that
 * did not change stays where it is, and whatever follows the words glides to its new position.
 */
export function LiveWords({ line }: { line: LiveLine }) {
  const text = line.verb + '\n' + (line.target ?? '');
  const [shown, setShown] = useState({ line, text, words: 0, verb: 0 });
  const [ghost, setGhost] = useState<{ line: LiveLine; id: number; sameVerb: boolean } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const width = useRef(0);
  if (shown.text !== text) {
    const sameVerb = !!line.target && shown.line.verb === line.verb;
    setGhost({ line: shown.line, id: shown.words, sameVerb });
    setShown({ line, text, words: shown.words + 1, verb: shown.verb + (sameVerb ? 0 : 1) });
  }
  useLayoutEffect(() => {
    const node = ref.current!, now = node.offsetWidth, before = width.current;
    width.current = now;
    // The old words keep the width they had, so they lift away exactly as they stood.
    node.style.setProperty('--ghost-width', before + 1 + 'px');
    if (!shown.words || Math.abs(before - now) < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Moving left it would run over the old words, so it waits until they have mostly gone.
    const delay = before > now ? 90 : 0;
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling)
      next.animate([{ translate: `${before - now}px 0` }, { translate: '0 0' }], { duration: 260, delay, fill: 'backwards', easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)' });
  }, [shown.words]);
  useEffect(() => {
    if (!ghost) return;
    const timer = window.setTimeout(() => setGhost(null), GHOST_MS);
    return () => window.clearTimeout(timer);
  }, [ghost]);
  const swapped = shown.words > 0 ? '1' : undefined;
  return <span ref={ref} className="live-words" title={line.full}>
    <span className="live-text" data-shine={line.state === 'wait' ? undefined : '1'}>
      {line.verb ? <span key={'verb:' + shown.verb} className="live-verb" data-swapped={swapped}><VerbText line={line} /></span> : null}
      {line.target ? <span key={'target:' + shown.words} className="live-target" data-swapped={swapped} data-code={line.code ? '1' : undefined}>{line.target}</span> : null}
    </span>
    {ghost ? <span key={'ghost:' + ghost.id} className="live-text live-ghost" aria-hidden="true">
      {ghost.line.verb ? <span className="live-verb" data-same={ghost.sameVerb ? '1' : undefined}><VerbText line={ghost.line} /></span> : null}
      {ghost.line.target ? <span className="live-target" data-code={ghost.line.code ? '1' : undefined}>{ghost.line.target}</span> : null}
    </span> : null}
  </span>;
}

/** Time and tokens. They tick, so they render apart from the words; and they are never cut short. */
export function LiveMeta({ seed, startedAt, tokens, hideElapsed }: LiveInfo) {
  const still = useReducedMotion();
  const elapsed = useElapsedSeconds(startedAt);
  const output = tokens?.outputTokens ?? 0, input = tokens?.inputTokens ?? 0;
  // Output tokens once there are any, otherwise what went in.
  const arrow = output > 0 ? '↓' : input > 0 ? '↑' : null;
  const { displayed } = useAnimatedTokens(output > 0 ? output : input, `${seed}:${arrow ?? 'none'}`, still);
  const meta = [hideElapsed ? null : formatClaudeDuration(elapsed), arrow ? arrow + formatClaudeTokens(displayed) : null].filter(Boolean).join(' · ');
  return meta ? <span className="live-meta">{meta}</span> : null;
}

/** What a screen reader hears: the kind of work, not every file name and never the ticking clock. */
export function LiveStatus({ line }: { line: LiveLine }) {
  return <span className="step-sr" role="status">{(line.verb || line.target || '').replace(/…$/, '')}</span>;
}

/** The live row on its own, where a reply is pending and its steps are not shown. */
export function LiveSpinner(live: LiveInfo) {
  const line = liveLine(live);
  return <div className="turn-steps turn-work" data-provider={live.provider} data-live="1">
    <AgentIcon provider={live.provider} state={line.state} activity={live.activity} />
    <div className="steps-heading"><div className="steps-head"><LiveWords line={line} /><LiveMeta {...live} /></div></div>
    <LiveStatus line={line} />
  </div>;
}
