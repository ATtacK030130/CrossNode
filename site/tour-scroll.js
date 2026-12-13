import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { duration } from './tour-renderer.js';
import { t } from './i18n.js';
import { Icon } from '../packages/workbench/src/ui-icons.tsx';

// A regular-flow page is the default. Only an explicit request for scroll playback
// adds a sticky interval. The browser continues to own the scroll position, including
// touch inertia, keyboard navigation, scrollbar dragging and both ends of the story.
export function useTourScroll(view, playback, stage, covered) {
  const track = useRef(null);
  const { clock, status } = playback;
  const [interacting, setInteracting] = useState(false);
  const inline = view.view === 'page';
  const following = status === 'scroll' && inline;
  const engaged = view.expanded || (inline && interacting && status === 'manual');
  const release = () => setInteracting(false);

  useLayoutEffect(() => {
    if (status !== 'manual' || !inline) release();
    if (!inline && status === 'scroll') clock.set('paused');
  }, [status, inline, clock]);

  useLayoutEffect(() => {
    if (!following) return;
    const area = track.current;
    const desk = view.tour.current;
    const inset = () => parseFloat(getComputedStyle(desk).top) || 0;
    const distance = () => area.offsetHeight - desk.offsetHeight;
    const locationInStory = () => inset() - area.getBoundingClientRect().top;
    let raf = 0;
    area.dataset.scrub = 'true';

    // Keep the current frame under the pointer across the layout switch.
    const align = () => {
      const s = clock.snapshot().time;
      window.scrollBy({
        top: (distance() * s) / duration - locationInStory(),
        behavior: 'instant',
      });
    };
    function paint() {
      raf = 0;
      if (clock.snapshot().status !== 'scroll') return;
      const y = locationInStory(),
        span = distance();
      if (y < -1 || y > span + 1) {
        clock.seek(y < 0 ? 0 : duration);
        return;
      }
      clock.seek(duration * Math.max(0, Math.min(1, y / span)), 'scroll');
    }
    function update() {
      if (!raf) raf = requestAnimationFrame(paint);
    }
    align();
    addEventListener('scroll', update, { passive: true });
    addEventListener('resize', align);
    return () => {
      removeEventListener('scroll', update);
      removeEventListener('resize', align);
      cancelAnimationFrame(raf);
      // Remove exactly the traversed part of the temporary track. The next
      // section, or the control the visitor just clicked, stays in place.
      const oldY = window.scrollY;
      const consumed = Math.min(distance(), Math.max(0, locationInStory()));
      delete area.dataset.scrub;
      if (consumed > 0) window.scrollTo({ top: oldY - consumed, behavior: 'instant' });
    };
  }, [following, clock, track, view.tour]);

  useEffect(() => {
    if (covered || !inline || (!engaged && !following)) return;
    const section = view.tour.current;
    function exit() {
      release();
      if (clock.snapshot().status === 'scroll') clock.set('paused');
    }
    const outside = (event) => {
      if (!section.contains(event.target)) exit();
    };
    const key = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) exit();
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) release();
    });
    observer.observe(stage.current);
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    return () => {
      observer.disconnect();
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [engaged, following, covered, inline, clock, stage, view.tour]);

  function toggle() {
    if (engaged) {
      release();
      return;
    }
    if (following) {
      clock.set('paused');
      return;
    }
    const { time, status } = clock.snapshot();
    clock.seek(status === 'manual' || time === duration ? 0 : time, 'scroll');
  }
  return { engaged, following, track, enter: () => setInteracting(true), toggle };
}

export function ScrollSwitch({ interaction }) {
  const { engaged, following, toggle } = interaction;
  const label = engaged
    ? t('返回网页滚动', 'Scroll page')
    : following
      ? t('退出滚动演示', 'Exit scroll tour')
      : t('滚动演示', 'Scroll tour');
  const hint = engaged
    ? t('退出工作台操作，继续滚动网页', 'Release the workbench and scroll the page')
    : following
      ? t('向下推进，向上回看，按 Esc 退出', 'Scroll down to advance, up to rewind. Esc to exit.')
      : t('用上下滚动控制演示进度', 'Scroll down to advance and up to rewind');
  return (
    <button
      className="scroll-switch"
      onClick={toggle}
      aria-pressed={following || engaged}
      title={hint}
      aria-label={label}
    >
      {following || engaged ? (
        <Icon name="close" size={16} />
      ) : (
        <svg
          width="17"
          height="19"
          viewBox="0 0 18 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
        >
          <rect x="3.3" y="1.6" width="11.4" height="16.8" rx="5.7" />
          <path d="M9 5v3" />
        </svg>
      )}
      <span>{label}</span>
      <small>{following || engaged ? t('退出', 'Exit') : t('滚动', 'Scroll')}</small>
      {(following || engaged) && <kbd>Esc</kbd>}
    </button>
  );
}
