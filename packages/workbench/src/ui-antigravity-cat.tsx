import { useEffect, useRef, useState } from 'react';
import { catFrames, catPaths, type CatFrame } from './lib-cat-sprite.ts';
import { useReducedMotion } from './lib-hooks.ts';
import './styles-composer-mascot.css';

interface Step {
  pose: (frames: ReturnType<typeof catFrames>) => CatFrame;
  x: number;
  ms: number;
  sparkle?: 0 | 1 | 2;
}

const REST_X = 64;
const GROUND_Y = 42;

const ARRIVAL: readonly Step[] = [
  ...Array.from({ length: 10 }, (_, index): Step => ({
    pose: (f) => f.walk[index % f.walk.length]!,
    x: 28 + Math.round(((REST_X - 28) * (index + 1)) / 10),
    ms: 75,
  })),
  { pose: (f) => f.idle.upright, x: REST_X, ms: 140 },
  { pose: (f) => f.idle.blink, x: REST_X, ms: 120 },
  { pose: (f) => f.idle.upright, x: REST_X, ms: 0 },
];

const CLICK_SEQUENCE: readonly Step[] = [
  { pose: (f) => f.idle.blink, x: REST_X, ms: 100 },
  { pose: (f) => f.idle.tilting, x: REST_X, ms: 110, sparkle: 1 },
  { pose: (f) => f.idle.tilted, x: REST_X, ms: 220, sparkle: 1 },
  { pose: (f) => f.idle.tiltedBlink, x: REST_X, ms: 120, sparkle: 2 },
  { pose: (f) => f.idle.tilted, x: REST_X, ms: 200, sparkle: 2 },
  { pose: (f) => f.idle.tilting, x: REST_X, ms: 110 },
  { pose: (f) => f.idle.upright, x: REST_X, ms: 0 },
];

const SPARKLE_ARMS = [
  [0, -1],
  [-1, 0],
  [1, 0],
  [0, 1],
] as const;

function sparklePath(cx: number, cy: number) {
  return SPARKLE_ARMS.map(([dx, dy]) => `M${cx + dx} ${cy + dy}h1v1h-1z`).join('');
}

/**
 * The Antigravity prism cat on an empty conversation's composer. On arrival it trots in along the
 * top edge, sits and blinks once; clicking its body tilts its head with prism sparkles and returns
 * to rest without taking focus from the message input.
 */
export function AntigravityCat() {
  const reduced = useReducedMotion();
  const frames = catFrames();
  const [current, setCurrent] = useState<{ frame: CatFrame; x: number; sparkle?: 0 | 1 | 2 }>(() =>
    reduced
      ? { frame: frames.idle.upright, x: REST_X }
      : { frame: ARRIVAL[0]!.pose(frames), x: ARRIVAL[0]!.x },
  );
  const timer = useRef<number | undefined>(undefined);

  const runSequence = (steps: readonly Step[]) => {
    window.clearTimeout(timer.current);
    let index = 0;
    const advance = () => {
      const step = steps[index];
      if (!step) return;
      setCurrent({ frame: step.pose(frames), x: step.x, sparkle: step.sparkle });
      index += 1;
      if (index < steps.length && step.ms > 0) {
        timer.current = window.setTimeout(advance, step.ms);
      }
    };
    advance();
  };

  useEffect(() => {
    if (reduced) {
      window.clearTimeout(timer.current);
      setCurrent({ frame: frames.idle.upright, x: REST_X });
      return;
    }
    runSequence(ARRIVAL);
    return () => window.clearTimeout(timer.current);
    // Arrival runs once per mount unless reduced-motion preference changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);

  const paths = catPaths(current.frame, current.x, GROUND_Y);

  return (
    <div className="composer-mascot-slot">
      <button
        type="button"
        className="composer-mascot composer-mascot-cat"
        tabIndex={-1}
        aria-hidden
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!reduced) runSequence(CLICK_SEQUENCE);
        }}
      >
        <svg
          className="composer-mascot-cat-svg"
          width="84"
          height="42"
          viewBox="0 0 84 42"
          shapeRendering="crispEdges"
        >
          {current.sparkle === 1 && (
            <g className="composer-cat-sparkle" data-tone="cyan">
              <path d={sparklePath(current.x - 11, GROUND_Y - 31)} />
              <path className="composer-cat-sparkle-core" d={`M${current.x - 11} ${GROUND_Y - 31}h1v1h-1z`} />
            </g>
          )}
          {current.sparkle === 2 && (
            <g className="composer-cat-sparkle" data-tone="pink">
              <path d={sparklePath(current.x - 13, GROUND_Y - 35)} />
              <path className="composer-cat-sparkle-core" d={`M${current.x - 13} ${GROUND_Y - 35}h1v1h-1z`} />
            </g>
          )}
          {paths.map(([ink, d]) => (
            <path key={ink} className={`dashboard-cat-${ink}`} d={d} />
          ))}
        </svg>
      </button>
    </div>
  );
}
