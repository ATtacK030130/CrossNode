import { useEffect, useRef } from 'react';
import { useReducedMotion } from './lib-hooks.ts';
import { onFrame } from './lib-motion.ts';
import { CLICK_SCENES, MASCOT_BOX, MascotMotion, idleOrder, type MascotScene } from './lib-zcode-mascot.ts';
import { createPainter } from './ui-zcode-dots.tsx';
import './styles-composer-mascot.css';
import './styles-live-row.css';
import './styles-zcode-mascot.css';

/** Milliseconds of stillness before it does something by itself. */
const QUIET = [11000, 16000] as const;
/** CSS pixels to one unit of the field; the letter is 52 wide. */
const SCALE = 2.6;
const WIDTH = MASCOT_BOX.width * SCALE, HEIGHT = MASCOT_BOX.height * SCALE;
/** How near the pointer comes before the dots notice, in units from the middle of the letter. */
const NOTICE = 18;

const pick = (pool: readonly MascotScene[], exclude: MascotScene | null) => {
  const options = pool.filter((name) => name !== exclude);
  return options[Math.floor(Math.random() * options.length)]!;
};

/**
 * ZCode's companion on an empty ZCode conversation's composer (lib-zcode-mascot.ts). Left alone it
 * stands still for a good while, then lets a light run through the letter or, every other time, shows a picture. A
 * click shows another and leaves the focus in the message input; typing ripples through the letter and a near pointer
 * parts its dots. At rest nothing runs: the loop stops until there is something to move.
 */
export function ZcodeMascot({ cue }: {
  /** Optional preview hook: plays the named scene whenever `n` changes. */
  cue?: { name: MascotScene; n: number };
} = {}) {
  const reduced = useReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playRef = useRef<(name?: MascotScene) => void>(() => {});
  const cueSeenRef = useRef(cue?.n);

  useEffect(() => {
    const canvas = canvasRef.current!, paint = createPainter(canvas, MASCOT_BOX, SCALE), motion = new MascotMotion(reduced ? 'z' : 'arrive');
    const nextIdle = idleOrder();
    let stop: (() => void) | null = null, timer = 0, last: MascotScene | null = null;
    paint(motion.view);

    // A change of theme or of the screen's density has to reach a letter that stands still.
    const repaint = () => paint(motion.view, true);
    const themes = new MutationObserver(repaint), dark = window.matchMedia('(prefers-color-scheme: dark)');
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    dark.addEventListener('change', repaint);
    window.addEventListener('resize', repaint);
    const unwatch = () => {
      themes.disconnect();
      dark.removeEventListener('change', repaint);
      window.removeEventListener('resize', repaint);
    };
    if (reduced) return unwatch;

    // Whatever moves it, the full pause starts over once it stands still again.
    const wake = () => {
      window.clearTimeout(timer);
      stop ??= onFrame((ms) => {
        motion.tick(ms / 1000);
        paint(motion.view);
        if (motion.moving) return;
        stop?.();
        stop = null;
        rest();
      });
    };
    const rest = () => {
      const [min, max] = QUIET;
      timer = window.setTimeout(() => {
        if (motion.pointer || document.hidden) rest();
        else play(nextIdle());
      }, min + Math.random() * (max - min));
    };
    const play = (name: MascotScene) => {
      motion.go(name);
      wake();
    };
    playRef.current = (name) => {
      if (name) play(name);
      // A flurry of clicks lets each picture form before the next.
      else if (motion.state === 'z' || motion.elapsed > 0.7) play(last = pick(CLICK_SCENES, last));
    };

    const onMove = (event: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      const x = (event.clientX - box.left) / SCALE + MASCOT_BOX.left, y = (event.clientY - box.top) / SCALE + MASCOT_BOX.top;
      const near = event.pointerType !== 'touch' && Math.hypot(x - 10, y - 10) < NOTICE;
      if (!near && !motion.pointer) return;
      motion.touch(near ? { x, y } : null);
      wake();
    };
    const onLeave = () => {
      if (!motion.pointer) return;
      motion.touch(null);
      wake();
    };
    const onInput = () => {
      motion.ripple();
      wake();
    };
    const composer = canvas.closest('.chat-composer');
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    composer?.addEventListener('input', onInput);
    wake();
    return () => {
      unwatch();
      stop?.();
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      composer?.removeEventListener('input', onInput);
      playRef.current = () => {};
    };
  }, [reduced]);

  useEffect(() => {
    if (!cue || cue.n === cueSeenRef.current) return;
    cueSeenRef.current = cue.n;
    playRef.current(cue.name);
  }, [cue]);

  return (
    <div className="composer-mascot-slot">
      <span className="zcode-dots composer-mascot-zcode" aria-hidden="true" style={{ width: WIDTH, height: HEIGHT }}>
        <canvas ref={canvasRef} style={{ width: WIDTH, height: HEIGHT }} />
        <button type="button" tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => playRef.current()} />
      </span>
    </div>
  );
}
