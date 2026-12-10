import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { useReducedMotion } from './lib-hooks.ts';
import './styles-composer-mascot.css';

/**
 * The Grok Bot companion on an empty Grok conversation's composer: a flat white ball with two slanted
 * pill eyes sitting on the top-right edge.
 *
 * It is never the same twice:
 * - Arrival: usually pops straight up; about one time in three it peeks over the edge first and looks around.
 * - Idle: every 7-15s it picks one weighted daily action at random (never the same twice in a row).
 *   Late at night (23:00-06:00) it dozes off much more.
 * - Clicking: picks a random reaction without taking focus from the message input. Four quick clicks make
 *   it dizzy; six make it sulk behind the composer for a moment.
 * - Its eyes follow a nearby pointer, level out to face you on hover, and drop to the text while you type.
 *   Typing, approaching, or poking it while it dozes startles it awake.
 *
 * Nothing loops at rest: every action is a one-shot animation and the doll is completely still in between,
 * since a looping transform at rest makes small art look soft at 1x. Eye changes swap shapes instead.
 */

export type GrokBotAction =
  | 'glance'
  | 'lookaround'
  | 'wobble'
  | 'stretch'
  | 'sink'
  | 'doze'
  | 'stargaze'
  | 'hop'
  | 'spin'
  | 'squish'
  | 'surprise'
  | 'happy'
  | 'dizzy'
  | 'sulk';
export type GrokBotPace = 'normal' | 'demo';
type Eyes = 'open' | 'shut' | 'round' | 'happy' | 'x' | 'flat' | 'grump';
/** Where the eye pair sits (x, y) and how far it has turned towards you (r, degrees). */
type Gaze = { x: number; y: number; r: number };

const BALL = { cx: 48, cy: 46, r: 23 };
/** Upper right of the ball, slanted the same way. Local coords: centre, width, length. */
const EYES = [
  { cx: 49.9, cy: 38.6, w: 6, l: 12 },
  { cx: 60.2, cy: 34.3, w: 5.2, l: 11 },
];
const TILT = -25;
/** The gaze moves the eyes' midpoint around the ball's centre. */
const EYE_MID = { x: (EYES[0].cx + EYES[1].cx) / 2, y: (EYES[0].cy + EYES[1].cy) / 2 };
const LOOK_REACH = 9;
/** Beyond this many CSS pixels from the ball it stops following the pointer. */
const TRACK_RADIUS = 340;
const round1 = (value: number) => Math.round(value * 10) / 10;
/** The resting look direction, from the ball's centre out through the eyes. */
const REST_DIR = (() => {
  const dx = EYE_MID.x - BALL.cx;
  const dy = EYE_MID.y - BALL.cy;
  const len = Math.hypot(dx, dy);
  return { x: dx / len, y: dy / len };
})();
/** At rest the right eye sits higher because the face is turned up and away. Turning to face you levels the
 *  pair: rotate it about its midpoint by the angle between the eyes, about 22 degrees. */
const FACE_TURN = 22;
const gazeToward = (ux: number, uy: number): Gaze => ({
  x: round1(BALL.cx + ux * LOOK_REACH - EYE_MID.x),
  y: round1(BALL.cy + uy * LOOK_REACH - EYE_MID.y),
  r: round1((FACE_TURN * (1 - (ux * REST_DIR.x + uy * REST_DIR.y))) / 2),
});
const REST: Gaze = { x: 0, y: 0, r: 0 };
const AT_YOU: Gaze = { x: round1(BALL.cx - EYE_MID.x), y: round1(BALL.cy - EYE_MID.y), r: FACE_TURN };
const AT_TEXT = gazeToward(-0.8, 0.6);
const isRest = (gaze: Gaze) => gaze.x === 0 && gaze.y === 0 && gaze.r === 0;

/** Length of each action and the eye shapes it switches to along the way. CSS holds the motion. */
const ACTIONS: Record<GrokBotAction, { ms: number; eyes?: ReadonlyArray<readonly [number, Eyes]> }> = {
  glance: { ms: 1800 },
  lookaround: { ms: 2400, eyes: [[1150, 'shut'], [1280, 'open']] },
  wobble: { ms: 1300 },
  stretch: { ms: 1900, eyes: [[250, 'shut'], [1500, 'open']] },
  sink: { ms: 2600 },
  doze: { ms: 4600, eyes: [[700, 'flat'], [1300, 'shut'], [3700, 'round'], [4400, 'open']] },
  stargaze: { ms: 2800, eyes: [[2000, 'happy'], [2600, 'open']] },
  hop: { ms: 1500, eyes: [[900, 'shut'], [1020, 'open']] },
  spin: { ms: 1300 },
  squish: { ms: 1200, eyes: [[80, 'shut'], [700, 'happy'], [1100, 'open']] },
  surprise: { ms: 1400, eyes: [[0, 'round'], [1150, 'open']] },
  happy: { ms: 1500, eyes: [[0, 'happy'], [1350, 'open']] },
  dizzy: { ms: 2200, eyes: [[0, 'x'], [1900, 'open']] },
  sulk: { ms: 3600, eyes: [[0, 'grump'], [3300, 'open']] },
};

const IDLE_POOL: ReadonlyArray<readonly [GrokBotAction, number]> = [
  ['glance', 3],
  ['lookaround', 2],
  ['wobble', 2],
  ['stretch', 1.4],
  ['sink', 1],
  ['doze', 0.8],
  ['stargaze', 1],
];
const CLICK_POOL: ReadonlyArray<readonly [GrokBotAction, number]> = [
  ['hop', 1],
  ['spin', 1],
  ['squish', 1],
  ['surprise', 1],
  ['happy', 1],
];
/** Wait between daily actions, in ms. */
const PACE: Record<GrokBotPace, readonly [number, number]> = { normal: [7000, 15000], demo: [2200, 4200] };
const ARRIVE_MS = { rise: 1150, peek: 2100 } as const;

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const isNight = () => {
  const hour = new Date().getHours();
  return hour >= 23 || hour < 6;
};

function pickWeighted(pool: ReadonlyArray<readonly [GrokBotAction, number]>, exclude: GrokBotAction | null) {
  const options = pool.filter(([name]) => name !== exclude);
  let roll = Math.random() * options.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [name, weight] of options) {
    roll -= weight;
    if (roll <= 0) return name;
  }
  return options[options.length - 1][0];
}

/** A four-point star, centred on (x, y). */
const star = (x: number, y: number, r: number) =>
  `M${x} ${y - r}Q${x + r * 0.18} ${y - r * 0.18} ${x + r} ${y}Q${x + r * 0.18} ${y + r * 0.18} ${x} ${y + r}` +
  `Q${x - r * 0.18} ${y + r * 0.18} ${x - r} ${y}Q${x - r * 0.18} ${y - r * 0.18} ${x} ${y - r}Z`;

export function GrokMascot({
  pace = 'normal',
  cue,
}: {
  pace?: GrokBotPace;
  /** Optional preview hook: plays the named action whenever `n` changes. */
  cue?: { name: GrokBotAction; n: number };
} = {}) {
  const reduced = useReducedMotion();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const clipId = `composer-gb-clip-${uid}`;
  const slotRef = useRef<HTMLDivElement>(null);
  const ballRef = useRef<SVGCircleElement>(null);
  const [arrival] = useState<'rise' | 'peek'>(() => (Math.random() < 0.35 ? 'peek' : 'rise'));
  const [phase, setPhase] = useState<'arrive' | 'idle'>(() => (reduced ? 'idle' : 'arrive'));
  const [action, setAction] = useState<GrokBotAction | null>(null);
  const [take, setTake] = useState(0);
  const [eyes, setEyes] = useState<Eyes>('open');
  const [shut, setShut] = useState(false);
  const [gaze, setGaze] = useState<Gaze>(REST);
  const [nudge, setNudge] = useState(0);
  const actionRef = useRef<GrokBotAction | null>(null);
  const lastRef = useRef<GrokBotAction | null>(null);
  const timersRef = useRef<number[]>([]);
  const clicksRef = useRef<number[]>([]);
  const typingUntilRef = useRef(0);
  const gazeRef = useRef<Gaze>(REST);
  const cueSeenRef = useRef(cue?.n);

  const look = useCallback((next: Gaze) => {
    const prev = gazeRef.current;
    if (Math.abs(prev.x - next.x) < 0.3 && Math.abs(prev.y - next.y) < 0.3 && Math.abs(prev.r - next.r) < 0.5) return;
    gazeRef.current = next;
    setGaze(next);
  }, []);

  const clearTimers = () => {
    timersRef.current.forEach((timer) => window.clearTimeout(timer));
    timersRef.current = [];
  };

  const play = useCallback(
    (name: GrokBotAction) => {
      if (reduced) return;
      clearTimers();
      const steps = ACTIONS[name].eyes ?? [];
      actionRef.current = name;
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
          actionRef.current = null;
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
    const timer = window.setTimeout(() => setPhase('idle'), ARRIVE_MS[arrival]);
    return () => window.clearTimeout(timer);
  }, [reduced, arrival]);

  // Daily actions: one at a time, at random intervals, skipped while you type, point at it, or the tab is hidden.
  useEffect(() => {
    if (reduced || phase !== 'idle' || action) return;
    const [min, max] = PACE[pace];
    const timer = window.setTimeout(() => {
      const box = ballRef.current?.getBoundingClientRect();
      const hidden = !box || box.width <= 0 || box.height <= 0;
      const busy = document.hidden || hidden || Date.now() < typingUntilRef.current || !isRest(gazeRef.current);
      if (busy) {
        setNudge((value) => value + 1);
        return;
      }
      const pool = isNight()
        ? IDLE_POOL.map(([name, weight]) => [name, name === 'doze' ? weight * 4 : weight] as const)
        : IDLE_POOL;
      play(pickWeighted(pool, lastRef.current));
    }, rand(min, max));
    return () => window.clearTimeout(timer);
  }, [phase, action, pace, reduced, play, nudge]);

  // Blinks at uneven intervals, sometimes twice in a row.
  useEffect(() => {
    if (reduced || phase !== 'idle' || action) return;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(blink, rand(2600, 6800));
    };
    const blink = () => {
      setShut(true);
      timer = window.setTimeout(() => {
        setShut(false);
        if (Math.random() < 0.2) {
          timer = window.setTimeout(() => {
            setShut(true);
            timer = window.setTimeout(() => {
              setShut(false);
              schedule();
            }, 120);
          }, 160);
        } else {
          schedule();
        }
      }, 130);
    };
    schedule();
    return () => {
      window.clearTimeout(timer);
      setShut(false);
    };
  }, [phase, action, reduced]);

  // Eyes follow a nearby pointer and look straight at you when it is on the ball.
  useEffect(() => {
    if (reduced) return;
    let frame = 0;
    let px = 0;
    let py = 0;
    const update = () => {
      frame = 0;
      const ball = ballRef.current;
      if (!ball || Date.now() < typingUntilRef.current) return;
      const box = ball.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return;
      const dx = px - (box.left + box.width / 2);
      const dy = py - (box.top + box.height / 2);
      const dist = Math.hypot(dx, dy);
      if (actionRef.current === 'doze' && dist < 140) {
        play('surprise');
        return;
      }
      if (dist > TRACK_RADIUS) look(REST);
      else if (dist < box.width / 2) look(AT_YOU);
      else look(gazeToward(dx / dist, dy / dist));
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
  }, [reduced, look, play]);

  // While you type, it looks down at the text.
  useEffect(() => {
    if (reduced) return;
    const composer = slotRef.current?.closest('.chat-composer');
    if (!composer) return;
    let timer = 0;
    const onInput = () => {
      typingUntilRef.current = Date.now() + 1600;
      if (actionRef.current === 'doze') play('surprise');
      look(AT_TEXT);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => look(REST), 1600);
    };
    composer.addEventListener('input', onInput);
    return () => {
      composer.removeEventListener('input', onInput);
      window.clearTimeout(timer);
    };
  }, [reduced, look, play]);

  useEffect(() => {
    if (!cue || cue.n === cueSeenRef.current) return;
    cueSeenRef.current = cue.n;
    play(cue.name);
  }, [cue, play]);

  const poke = () => {
    if (reduced || actionRef.current === 'sulk') return;
    const now = Date.now();
    clicksRef.current = [...clicksRef.current.filter((at) => now - at < 2500), now];
    const count = clicksRef.current.length;
    if (count >= 6) {
      clicksRef.current = [];
      play('sulk');
    } else if (count >= 4 && lastRef.current !== 'dizzy') {
      play('dizzy');
    } else if (actionRef.current === 'doze') {
      play('surprise');
    } else {
      play(pickWeighted(CLICK_POOL, lastRef.current));
    }
  };

  return (
    <div ref={slotRef} className="composer-mascot-slot">
      <button
        type="button"
        className="composer-mascot composer-mascot-grok"
        data-phase={phase}
        data-arrival={arrival}
        data-action={action ?? undefined}
        data-eyes={eyes}
        data-blink={shut ? '1' : undefined}
        data-reduced={reduced ? '1' : undefined}
        tabIndex={-1}
        aria-hidden
        onMouseDown={(event) => event.preventDefault()}
        onClick={poke}
      >
        <svg
          key={action ? `${action}-${take}` : 'rest'}
          className="composer-mascot-grok-svg"
          width="96"
          height="70"
          viewBox="0 -6 96 70"
        >
          <defs>
            <clipPath id={clipId}>
              <circle cx={BALL.cx} cy={BALL.cy} r={BALL.r} />
            </clipPath>
          </defs>
          <g className="composer-gb-ball">
            <circle ref={ballRef} className="composer-gb-body composer-gb-hit" cx={BALL.cx} cy={BALL.cy} r={BALL.r} />
            <g clipPath={`url(#${clipId})`}>
              <g className="composer-gb-gaze" style={{ transform: `translate(${gaze.x}px, ${gaze.y}px) rotate(${gaze.r}deg)` }}>
                <g className="composer-gb-look">
                  {EYES.map((eye, side) => (
                    <EyeSet key={eye.cx} {...eye} side={side} />
                  ))}
                </g>
              </g>
            </g>
          </g>
          <Extras action={action} />
        </svg>
      </button>
    </div>
  );
}

/** The lower part of the pill under a straight lid running from (left, topL) to (right, topR). */
const lidded = (cx: number, cy: number, w: number, l: number, topL: number, topR: number) => {
  const r = w / 2;
  const bottom = round1(cy + l / 2 - r);
  return `M${round1(cx - r)} ${round1(topL)}L${round1(cx + r)} ${round1(topR)}V${bottom}A${r} ${r} 0 0 1 ${round1(cx - r)} ${bottom}Z`;
};

/**
 * Every eye shape is drawn once; CSS shows the one named by data-eyes. All of them share the pill's tilt and
 * weight, so switching expressions never makes the eyes look thinner or straighter than the open ones.
 */
function EyeSet({ cx, cy, w, l, side }: { cx: number; cy: number; w: number; l: number; side: number }) {
  const r = w / 2;
  const arc = round1(w * 0.66);
  // Grumpy lids slope down towards the middle of the face: the right edge of the left eye, the left edge of the right one.
  const inner = side === 0 ? [cy - 1.8, cy + 1.6] : [cy + 1.6, cy - 1.8];
  return (
    <g transform={`rotate(${TILT} ${cx} ${cy})`}>
      <rect className="composer-gb-e composer-gb-e-open" x={cx - r} y={cy - l / 2} width={w} height={l} rx={r} />
      <rect className="composer-gb-e composer-gb-e-shut" x={cx - r} y={cy - 1.3} width={w} height="2.6" rx="1.3" />
      <circle className="composer-gb-e composer-gb-e-round" cx={cx} cy={cy} r={round1(w * 0.75)} />
      <path
        className="composer-gb-e composer-gb-e-happy composer-gb-stroke"
        strokeWidth={arc}
        d={`M${round1(cx - 3.3)} ${round1(cy + 2.4)}Q${cx} ${round1(cy - 4.2)} ${round1(cx + 3.3)} ${round1(cy + 2.4)}`}
      />
      <path
        className="composer-gb-e composer-gb-e-x composer-gb-stroke"
        strokeWidth="2.8"
        d={`M${round1(cx - 2.7)} ${round1(cy - 2.7)}L${round1(cx + 2.7)} ${round1(cy + 2.7)}M${round1(cx + 2.7)} ${round1(cy - 2.7)}L${round1(cx - 2.7)} ${round1(cy + 2.7)}`}
      />
      <path className="composer-gb-e composer-gb-e-flat composer-gb-lid" d={lidded(cx, cy, w, l, cy + 0.6, cy + 0.6)} />
      <path className="composer-gb-e composer-gb-e-grump composer-gb-lid" d={lidded(cx, cy, w, l, inner[0], inner[1])} />
    </g>
  );
}

const spark = (x: number, y: number, r: number, i: number) => (
  <path key={i} className="composer-gb-spark" style={{ '--i': i } as CSSProperties} d={star(x, y, r)} />
);

/** Props that only exist during one action: z's, a star, an exclamation mark, sparkles. */
function Extras({ action }: { action: GrokBotAction | null }) {
  switch (action) {
    case 'doze':
      return (
        <g className="composer-gb-extras composer-gb-zzz">
          <text className="composer-gb-z" x="70" y="24" fontSize="7" style={{ '--i': 0 } as CSSProperties}>z</text>
          <text className="composer-gb-z" x="77" y="15" fontSize="8.5" style={{ '--i': 1 } as CSSProperties}>z</text>
          <text className="composer-gb-z" x="85" y="5" fontSize="10" style={{ '--i': 2 } as CSSProperties}>Z</text>
        </g>
      );
    case 'stargaze':
      return (
        <g className="composer-gb-extras">
          <path className="composer-gb-polaris" d={star(84, 3, 3.8)} />
        </g>
      );
    case 'surprise':
      return (
        <g className="composer-gb-extras">
          <text className="composer-gb-bang" x="77" y="22">
            !
          </text>
        </g>
      );
    case 'happy':
      return <g className="composer-gb-extras">{[spark(22, 28, 2.8, 0), spark(76, 12, 3.4, 1), spark(82, 34, 2.4, 2)]}</g>;
    case 'dizzy':
      return (
        <g className="composer-gb-extras composer-gb-dizzy-stars">
          {[spark(30, 17, 2.6, 0), spark(48, 10, 3, 1), spark(66, 17, 2.6, 2)]}
        </g>
      );
    default:
      return null;
  }
}
