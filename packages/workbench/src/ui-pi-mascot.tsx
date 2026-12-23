import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useReducedMotion } from './lib-hooks.ts';
import './styles-composer-mascot.css';

/**
 * The Pi companions on an empty Pi conversation's composer: the official block mark come alive. The coral and
 * blue pieces lock into a big "P" with two eyes and the mark's own hole for a mouth; the gold piece is little "i".
 *
 * - Arrival: the three pieces drop in and lock, then the eyes open.
 * - Idle: every 7-15s one action at random (never the same twice in a row).
 * - Clicking: a random reaction without taking focus from the message input; four quick clicks knock it to pieces.
 * - Both look at a nearby pointer, and down at the text while you type.
 *
 * Nothing loops at rest: every action is a one-shot animation, since a looping transform makes small art soft at 1x.
 * Eye changes swap shapes instead.
 */

export type PiMascotAction = 'glance' | 'bounce' | 'hide' | 'stretch' | 'doze' | 'hop' | 'turn' | 'swap' | 'scatter';
export type PiMascotPace = 'normal' | 'demo';
type Eyes = 'open' | 'shut' | 'happy';
type Gaze = { x: number; y: number };

/** Length of each action and the eye shapes it switches to along the way. CSS holds the motion. */
const ACTIONS: Record<PiMascotAction, { ms: number; eyes?: ReadonlyArray<readonly [number, Eyes]> }> = {
  glance: { ms: 1800 },
  bounce: { ms: 1300 },
  hide: { ms: 2400, eyes: [[1900, 'happy'], [2300, 'open']] },
  stretch: { ms: 1300, eyes: [[120, 'shut'], [900, 'open']] },
  doze: { ms: 4200, eyes: [[300, 'shut'], [3900, 'open']] },
  hop: { ms: 1000, eyes: [[0, 'happy'], [900, 'open']] },
  turn: { ms: 1050 },
  swap: { ms: 1100, eyes: [[0, 'happy'], [1000, 'open']] },
  scatter: { ms: 1100, eyes: [[0, 'shut'], [900, 'open']] },
};
const IDLE_POOL: readonly PiMascotAction[] = ['glance', 'glance', 'bounce', 'hide', 'stretch', 'doze'];
const CLICK_POOL: readonly PiMascotAction[] = ['hop', 'turn', 'swap'];
const PACE: Record<PiMascotPace, readonly [number, number]> = { normal: [7000, 15000], demo: [1800, 3200] };
const ARRIVE_MS = 980;
/** Beyond this many CSS pixels they stop following the pointer. */
const TRACK_RADIUS = 340;
const REST: Gaze = { x: 0, y: 0 };
const AT_TEXT: Gaze = { x: -1.6, y: 1.6 };

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const pick = (pool: readonly PiMascotAction[], exclude: PiMascotAction | null) => {
  const options = pool.filter((name) => name !== exclude);
  return options[Math.floor(Math.random() * options.length)]!;
};

export function PiMascot({ pace = 'normal', cue }: {
  pace?: PiMascotPace;
  /** Optional preview hook: plays the named action whenever `n` changes. */
  cue?: { name: PiMascotAction; n: number };
} = {}) {
  const reduced = useReducedMotion();
  const slotRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<SVGPathElement>(null);
  const [phase, setPhase] = useState<'arrive' | 'idle'>(() => (reduced ? 'idle' : 'arrive'));
  const [action, setAction] = useState<PiMascotAction | null>(null);
  const [take, setTake] = useState(0);
  const [eyes, setEyes] = useState<Eyes>('open');
  const [shut, setShut] = useState(false);
  const [gaze, setGaze] = useState<Gaze>(REST);
  const [nudge, setNudge] = useState(0);
  const lastRef = useRef<PiMascotAction | null>(null);
  const timersRef = useRef<number[]>([]);
  const clicksRef = useRef<number[]>([]);
  const typingUntilRef = useRef(0);
  const gazeRef = useRef<Gaze>(REST);
  const cueSeenRef = useRef(cue?.n);

  const look = useCallback((next: Gaze) => {
    const prev = gazeRef.current;
    if (Math.abs(prev.x - next.x) < 0.2 && Math.abs(prev.y - next.y) < 0.2) return;
    gazeRef.current = next;
    setGaze(next);
  }, []);

  const clearTimers = () => {
    timersRef.current.forEach((timer) => window.clearTimeout(timer));
    timersRef.current = [];
  };

  const play = useCallback(
    (name: PiMascotAction) => {
      if (reduced) return;
      clearTimers();
      const steps = ACTIONS[name].eyes ?? [];
      lastRef.current = name;
      setPhase('idle');
      setAction(name);
      setTake((value) => value + 1);
      setShut(false);
      setEyes(steps.find(([at]) => at === 0)?.[1] ?? 'open');
      for (const [at, next] of steps) {
        if (at > 0) timersRef.current.push(window.setTimeout(() => setEyes(next), at));
      }
      timersRef.current.push(
        window.setTimeout(() => {
          setAction(null);
          setEyes('open');
        }, ACTIONS[name].ms),
      );
    },
    [reduced],
  );

  useEffect(() => () => clearTimers(), []);

  useEffect(() => {
    if (reduced) {
      setPhase('idle');
      return;
    }
    const timer = window.setTimeout(() => setPhase('idle'), ARRIVE_MS);
    return () => window.clearTimeout(timer);
  }, [reduced]);

  // Daily actions: one at a time, at random intervals, skipped while you type, point at them, or the tab is hidden.
  useEffect(() => {
    if (reduced || phase !== 'idle' || action) return;
    const [min, max] = PACE[pace];
    const timer = window.setTimeout(() => {
      const box = bodyRef.current?.getBoundingClientRect();
      const looking = gazeRef.current.x !== 0 || gazeRef.current.y !== 0;
      if (document.hidden || !box?.width || looking || Date.now() < typingUntilRef.current) {
        setNudge((value) => value + 1);
        return;
      }
      play(pick(IDLE_POOL, lastRef.current));
    }, rand(min, max));
    return () => window.clearTimeout(timer);
  }, [phase, action, pace, reduced, play, nudge]);

  // Blinks at uneven intervals.
  useEffect(() => {
    if (reduced || phase !== 'idle' || action) return;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        setShut(true);
        timer = window.setTimeout(() => {
          setShut(false);
          schedule();
        }, 130);
      }, rand(2600, 6800));
    };
    schedule();
    return () => {
      window.clearTimeout(timer);
      setShut(false);
    };
  }, [phase, action, reduced]);

  // Eyes follow a nearby pointer.
  useEffect(() => {
    if (reduced) return;
    let frame = 0;
    let px = 0;
    let py = 0;
    const update = () => {
      frame = 0;
      const box = bodyRef.current?.getBoundingClientRect();
      if (!box?.width || Date.now() < typingUntilRef.current) return;
      const dx = px - (box.left + box.width / 2);
      const dy = py - (box.top + box.height / 2);
      const dist = Math.hypot(dx, dy);
      if (dist > TRACK_RADIUS || dist < 12) look(REST);
      else look({ x: Math.round((dx / dist) * 20) / 10, y: Math.round((dy / dist) * 18) / 10 });
    };
    const onMove = (event: PointerEvent) => {
      px = event.clientX;
      py = event.clientY;
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onLeave = () => look(REST);
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, [reduced, look]);

  // While you type, they look down at the text.
  useEffect(() => {
    if (reduced) return;
    const composer = slotRef.current?.closest('.chat-composer');
    if (!composer) return;
    let timer = 0;
    const onInput = () => {
      typingUntilRef.current = Date.now() + 1600;
      look(AT_TEXT);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => look(REST), 1600);
    };
    composer.addEventListener('input', onInput);
    return () => {
      composer.removeEventListener('input', onInput);
      window.clearTimeout(timer);
    };
  }, [reduced, look]);

  useEffect(() => {
    if (!cue || cue.n === cueSeenRef.current) return;
    cueSeenRef.current = cue.n;
    play(cue.name);
  }, [cue, play]);

  const poke = () => {
    if (reduced) return;
    const now = Date.now();
    clicksRef.current = [...clicksRef.current.filter((at) => now - at < 2200), now];
    if (clicksRef.current.length >= 4) {
      clicksRef.current = [];
      play('scatter');
    } else {
      play(pick(CLICK_POOL, lastRef.current));
    }
  };

  const looking = { transform: `translate(${gaze.x}px, ${gaze.y}px)` };
  return (
    <div ref={slotRef} className="composer-mascot-slot">
      <button
        type="button"
        className="composer-mascot composer-mascot-pi"
        data-phase={phase}
        data-action={action ?? undefined}
        data-eyes={shut && eyes === 'open' ? 'shut' : eyes}
        data-reduced={reduced ? '1' : undefined}
        tabIndex={-1}
        aria-hidden
        onMouseDown={(event) => event.preventDefault()}
        onClick={poke}
      >
        <svg key={action ? `${action}-${take}` : 'rest'} className="composer-mascot-pi-svg" width="96" height="70" viewBox="0 -6 96 70">
          <g className="composer-pi-all">
            <g className="composer-pi-big">
              <path className="composer-pi-blue composer-pi-hit" d="M24 28H36V40H48V52H36V64H24Z" />
              <g className="composer-pi-top">
                <path ref={bodyRef} className="composer-pi-coral composer-pi-hit" d="M24 16H60V40H48V28H24Z" />
                <g className="composer-pi-gaze" style={looking}>
                  <g className="composer-pi-look">
                    <Eye x={34} y={22} w={4} h={7} />
                    <Eye x={50} y={22} w={4} h={7} />
                  </g>
                </g>
              </g>
            </g>
            <g className="composer-pi-small">
              <path className="composer-pi-gold composer-pi-hit" d="M60 40H72V64H60Z" />
              <g className="composer-pi-gaze" style={looking}>
                <g className="composer-pi-look">
                  <Eye x={63.8} y={47} w={2.4} h={4.6} />
                  <Eye x={68.6} y={47} w={2.4} h={4.6} />
                </g>
              </g>
            </g>
          </g>
          {action === 'doze' ? (
            <g>
              {[0, 1, 2].map((i) => (
                <path key={i} className="composer-pi-z" style={{ '--i': i } as CSSProperties}
                  d={`M${66 + i * 7} ${26 - i * 9}h6v2l-3.4 3h3.4v2h-6v-2l3.4-3h-3.4z`} />
              ))}
            </g>
          ) : null}
        </svg>
      </button>
    </div>
  );
}

/** Every eye shape is drawn once, centred on (x, y); CSS shows the one named by data-eyes. */
function Eye({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  return (
    <>
      <rect className="composer-pi-eye composer-pi-eye-open" x={x - w / 2} y={y - h / 2} width={w} height={h} />
      <rect className="composer-pi-eye composer-pi-eye-shut" x={x - w * 0.65} y={y - 0.9} width={w * 1.3} height="1.8" />
      <path className="composer-pi-eye composer-pi-eye-happy" strokeWidth={Math.max(1.5, w * 0.5)}
        d={`M${x - w * 0.8} ${y + h * 0.22}L${x} ${y - h * 0.24}L${x + w * 0.8} ${y + h * 0.22}`} />
    </>
  );
}
