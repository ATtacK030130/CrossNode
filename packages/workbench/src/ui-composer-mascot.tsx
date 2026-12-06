import { useEffect, useRef, useState } from 'react';
import type { AnimationItem, LottiePlayer } from 'lottie-web';
import { useReducedMotion } from './lib-hooks.ts';
import './styles-composer-mascot.css';

type Segment = [number, number];

/**
 * A character sitting on the composer's top edge of an empty conversation. It plays `arrival`
 * once; clicking its body (not the transparent canvas around it) plays `click` without taking
 * focus from the message box. With reduced motion it holds the last frame of `arrival`.
 */
export function ComposerMascot({
  animationData,
  arrival,
  click,
  mirrored = false,
  wide = false,
}: {
  animationData: object;
  arrival: Segment;
  click: Segment;
  mirrored?: boolean;
  wide?: boolean;
}) {
  const reduced = useReducedMotion();
  const [autoplay] = useState(!reduced);
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<AnimationItem | null>(null);
  useEffect(() => {
    let cancelled = false;
    let animation: AnimationItem | undefined;
    // Hold off until the conversation has painted so the animation never delays opening it.
    const start = () => {
      void import('lottie-web/build/player/lottie_light.js').then((module) => {
        if (cancelled || !host.current) return;
        const item = (module.default as unknown as LottiePlayer).loadAnimation({
          container: host.current,
          renderer: 'svg',
          loop: false,
          autoplay,
          initialSegment: arrival,
          animationData: structuredClone(animationData),
        });
        if (!autoplay) {
          const hold = () => item.goToAndStop(arrival[1] - arrival[0] - 1, true);
          if (item.totalFrames > 0) hold();
          else item.addEventListener('data_ready', hold);
        }
        animation = item;
        player.current = item;
      });
    };
    let idle: number | undefined;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        idle = requestIdleCallback(start, { timeout: 300 });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (idle !== undefined) cancelIdleCallback(idle);
      animation?.destroy();
      player.current = null;
    };
    // The segments and artwork are fixed for a given mascot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplay]);
  return (
    <div className="composer-mascot-slot">
      <button
        type="button"
        className={[
          'composer-mascot',
          mirrored && 'composer-mascot-mirrored',
          wide && 'composer-mascot-wide',
        ]
          .filter(Boolean)
          .join(' ')}
        tabIndex={-1}
        aria-hidden
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!reduced) player.current?.playSegments(click, true);
        }}
      >
        <div ref={host} className="composer-mascot-player" />
      </button>
    </div>
  );
}
