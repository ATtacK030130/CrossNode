import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { useReducedMotion } from './lib-hooks.ts';
import './styles-composer-mascot.css';

type DollPhase = 'arrive' | 'idle' | 'sing';

/** Sound bars either side of the headphones, left to right. `ring` 0 is the inner pair. */
const BARS: ReadonlyArray<{ x: number; width: number; height: number; ring: 0 | 1 }> = [
  { x: 6.5, width: 4, height: 10, ring: 1 },
  { x: 14, width: 4.6, height: 17, ring: 0 },
  { x: 77.4, width: 4.6, height: 17, ring: 0 },
  { x: 85.5, width: 4, height: 10, ring: 1 },
];
const BAR_MIDDLE = 48;
/** Runs well below the composer edge so a hop never shows a gap under the body. */
const BODY = 'M27 80V45C27 33.4 36.4 25 48 25s21 8.4 21 20v35Z';
const HEADBAND = 'M26.5 47C26.5 33.4 35.6 24.2 48 24.2s21.5 9.2 21.5 22.8';
/** The brand waveform cut for 100% scaling: 2px strokes, 2px gaps. The full mark's hairlines smear here. */
const PATCH = 'M40 36V34a2 2 0 0 1 4 0v4a2 2 0 0 0 4 0v-8a2 2 0 0 1 4 0v8a2 2 0 0 0 4 0v-5';
const ARRIVE_MS = 1180;
const SING_MS = 1000;
const BLINK_EVERY_MS = 4200;
const BLINK_MS = 140;

/**
 * The MiniMax doll on an empty conversation's composer: a rose-to-orange dumpling in headphones with
 * the brand waveform on its forehead. Its paws hook over the edge, it pops up from behind the box and
 * holds still, blinking now and then; clicking it makes it hop and sing without taking focus away from
 * the message input.
 *
 * Nothing animates at rest: a looping transform keeps a part on its own GPU layer, which is resampled
 * and looks soft. The blink swaps shapes instead.
 */
export function MinimaxWaveMascot() {
  const reduced = useReducedMotion();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const skinId = `mm-doll-skin-${uid}`;
  const shadeId = `mm-doll-shade-${uid}`;
  const [phase, setPhase] = useState<DollPhase>(() => (reduced ? 'idle' : 'arrive'));
  const [take, setTake] = useState(0);
  const [shut, setShut] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    window.clearTimeout(timerRef.current);
    if (reduced) {
      setPhase('idle');
      return;
    }
    setPhase('arrive');
    timerRef.current = window.setTimeout(() => setPhase('idle'), ARRIVE_MS);
    return () => window.clearTimeout(timerRef.current);
  }, [reduced]);

  useEffect(() => {
    if (reduced || phase !== 'idle') return;
    let timer = 0;
    const close = () => {
      setShut(true);
      timer = window.setTimeout(open, BLINK_MS);
    };
    const open = () => {
      setShut(false);
      timer = window.setTimeout(close, BLINK_EVERY_MS);
    };
    timer = window.setTimeout(close, BLINK_EVERY_MS);
    return () => {
      window.clearTimeout(timer);
      setShut(false);
    };
  }, [phase, reduced]);

  const sing = () => {
    if (reduced) return;
    window.clearTimeout(timerRef.current);
    setTake((value) => value + 1);
    setPhase('sing');
    timerRef.current = window.setTimeout(() => setPhase('idle'), SING_MS);
  };

  return (
    <div className="composer-mascot-slot">
      <button
        type="button"
        className="composer-mascot composer-mascot-minimax"
        data-phase={phase}
        data-blink={shut ? '1' : undefined}
        data-reduced={reduced ? '1' : undefined}
        tabIndex={-1}
        aria-hidden
        onMouseDown={(event) => event.preventDefault()}
        onClick={sing}
      >
        <svg
          key={phase === 'sing' ? `sing-${take}` : 'rest'}
          className="composer-mascot-minimax-svg"
          width="96"
          height="70"
          viewBox="0 -6 96 70"
        >
          <defs>
            <linearGradient id={skinId} gradientUnits="userSpaceOnUse" x1="27" y1="0" x2="69" y2="0">
              <stop className="composer-mm-stop-start" offset="0" />
              <stop className="composer-mm-stop-end" offset="1" />
            </linearGradient>
            <linearGradient id={shadeId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0.3" stopColor="#8c0034" stopOpacity="0" />
              <stop offset="0.72" stopColor="#8c0034" stopOpacity="0.22" />
            </linearGradient>
          </defs>
          {BARS.map((bar, index) => (
            <rect
              key={bar.x}
              className="composer-mm-bar composer-mm-hit"
              style={{ '--i': index, '--ring': bar.ring } as CSSProperties}
              x={bar.x}
              y={BAR_MIDDLE - bar.height / 2}
              width={bar.width}
              height={bar.height}
              rx={bar.width / 2}
              fill={`url(#${skinId})`}
            />
          ))}
          <g className="composer-mm-doll">
            <path className="composer-mm-hit" d={BODY} fill={`url(#${skinId})`} />
            <path d={BODY} fill={`url(#${shadeId})`} />
            <path className="composer-mm-patch" d={PATCH} />
            <path className="composer-mm-band" d={HEADBAND} />
            {[21.5, 65.5].map((x) => (
              <g key={x}>
                <rect className="composer-mm-cup composer-mm-hit" x={x} y="40" width="9" height="16" rx="4.5" />
                <rect x={x + 3.2} y="44.5" width="2.6" height="7" rx="1.3" fill={`url(#${skinId})`} />
              </g>
            ))}
            <g className="composer-mm-blush">
              <ellipse cx="36" cy="54" rx="3.4" ry="2" />
              <ellipse cx="60" cy="54" rx="3.4" ry="2" />
            </g>
            <g className="composer-mm-eyes">
              {[40.5, 55.5].map((x) => (
                <g key={x}>
                  <ellipse className="composer-mm-ink" cx={x} cy="47" rx="3.2" ry="4.1" />
                  <circle className="composer-mm-glint" cx={x + 1.1} cy="45.3" r="1.4" />
                  <circle className="composer-mm-glint" cx={x - 1.1} cy="49" r="0.65" />
                </g>
              ))}
            </g>
            <path className="composer-mm-eyes-shut composer-mm-line" d="M37.6 47.2Q40.5 49.6 43.4 47.2M52.6 47.2Q55.5 49.6 58.4 47.2" />
            <path className="composer-mm-eyes-happy composer-mm-line" d="M37 48.4Q40.5 43.6 44 48.4M52 48.4Q55.5 43.6 59 48.4" />
            <path className="composer-mm-mouth composer-mm-line" d="M45.3 53.2Q48 55.9 50.7 53.2" />
            <g className="composer-mm-mouth-open">
              <path className="composer-mm-ink" d="M44.4 52.4Q48 61.2 51.6 52.4Z" />
              <ellipse className="composer-mm-tongue" cx="48" cy="55.5" rx="1.8" ry="1.05" />
            </g>
          </g>
          <g className="composer-mm-paws">
            {[37.5, 58.5].map((x) => (
              <g key={x}>
                <ellipse className="composer-mm-paw composer-mm-hit" cx={x} cy="64" rx="6" ry="5" />
                <path className="composer-mm-toe" d={`M${x - 1.8} 60.4v2.2M${x + 1.8} 60.4v2.2`} />
              </g>
            ))}
          </g>
          {phase === 'sing' ? (
            <g>
              <g className="composer-mm-note composer-mm-note-a">
                <ellipse cx="13" cy="24" rx="3" ry="2.3" transform="rotate(-20 13 24)" />
                <path d="M15.7 23.2V13q4.8 1.3 4.2 6.2" />
              </g>
              <path className="composer-mm-note composer-mm-note-b" d="M77 14q1 5 6 6-5 1-6 6-1-5-6-6 5-1 6-6Z" />
              <g className="composer-mm-note composer-mm-note-c">
                <ellipse cx="87" cy="28" rx="2.5" ry="1.9" transform="rotate(-20 87 28)" />
                <path d="M89.2 27.3V19.5" />
              </g>
            </g>
          ) : null}
        </svg>
      </button>
    </div>
  );
}
