import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { project, reduced, rubberband, spring, velocityTracker } from './motion.ts';

const icons = {
  back: 'M15 4l-8 8 8 8',
  right: 'M9 5l7 7-7 7',
  down: 'M5 9l7 7 7-7',
  close: 'M6 6l12 12M18 6L6 18',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  check: 'M4 12l5 5L20 6',
  plus: 'M12 4v16M4 12h16',
  search: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6',
  up: 'M12 20V4M5 11l7-7 7 7',
  bottom: 'M12 4v16M5 13l7 7 7-7',
  copy: 'M9 9h11v12H9ZM15 5V3H4v12h1',
  file: 'M5 2h9l5 5v15H5ZM14 2v6h5M8 12h8m-8 4h6',
  folder: 'M3 5h7l2 3h9v12H3ZM3 10h18',
  changes: 'M4 5h7M4 9h7m-7 4h7M4 17h7M15 8h6m-3-3v6m-3 5h6',
  plan: 'M3 6l2 2 3-4m3 2h10M3 13l2 2 3-4m3 2h10M4 20h2m5 0h10',
  terminal: 'M4 6l6 6-6 6m9 0h7',
  activity: 'M2 12h4l3-7 5 14 3-7h5',
  wrap: 'M4 6h16M4 11h12a4 4 0 1 1 0 8h-5m2-3-3 3 3 3M4 16h2',
  lock: 'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM7 10V7a5 5 0 0 1 9.6-2M12 14v3',
  refresh: 'M20 10a8 8 0 1 0-1 6M20 4v6h-6',
  share: 'M7 9H4v12h16V9h-3M12 15V2m-5 5 5-5 5 5',
};
export function Icon({ name, size = 18 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 3.8 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={icons[name]} />
    </svg>
  );
}
export function Segments({
  items,
  index,
  select,
}: {
  items: string[];
  index: number;
  select: (n: number) => void;
}) {
  const slider = useRef<HTMLSpanElement>(null);
  const driver = useRef<ReturnType<typeof spring> | null>(null);
  useLayoutEffect(() => {
    const el = slider.current!;
    if (!driver.current) {
      driver.current = spring(
        1,
        0.25,
        (x) => {
          el.style.transform = `translateX(${x * 100}%)`;
        },
        index,
      );
      driver.current.set(index);
    } else driver.current.to(index);
    return () => driver.current?.stop();
  }, [index]);
  return (
    <div className="segments">
      <span ref={slider} style={{ width: 100 / items.length + '%' }} />
      {items.map((item, i) => (
        <button key={item} aria-pressed={index === i} onClick={() => select(i)}>
          {item}
        </button>
      ))}
    </div>
  );
}

export function Sheet({
  title,
  size = 'list',
  children,
  dismiss,
}: {
  title: string;
  size?: 'list' | 'large' | 'content';
  children: ReactNode;
  dismiss: () => void;
}) {
  const surface = useRef<HTMLElement>(null),
    close = useRef(() => {}),
    complete = useRef(dismiss);
  useLayoutEffect(() => {
    complete.current = dismiss;
  });
  useLayoutEffect(() => {
    const el = surface.current!,
      layer = el.parentElement!,
      back = layer.previousElementSibling as HTMLElement;
    const list = el.querySelector<HTMLElement>('.sheet-body')!,
      shade = layer.querySelector<HTMLElement>('.scrim')!;
    const previous = document.activeElement as HTMLElement | null;
    back.inert = true;
    const dialog = el.querySelector<HTMLButtonElement>('button')!;
    dialog.focus({ preventScroll: true });
    let full = 0,
      medium = 0,
      width = 0,
      safe = 0,
      slot: 'medium' | 'large' | 'closed' = size === 'list' ? 'medium' : 'large';
    let grabbing = false,
      blockClick = false;
    const height = spring(
      1,
      0.35,
      (shown) => {
        const opacity = Math.max(
          0,
          Math.min(1, shown / (slot === 'closed' ? fadeHeight : slot === 'large' ? full : medium)),
        );
        const progress = Math.max(0, Math.min(1, shown / full));
        el.style.transform =
          'translateY(' +
          (reduced()
            ? full - (slot === 'closed' ? fadeHeight : slot === 'large' ? full : medium)
            : full - shown) +
          'px)';
        el.style.opacity = reduced() ? String(opacity) : '1';
        shade.style.opacity = String(Math.min(1, shown / medium));
        back.style.transform = reduced()
          ? 'none'
          : `translateY(${(safe + 10) * progress}px) scale(${1 - (24 / width) * progress})`;
        back.style.borderRadius = reduced() ? '' : `${12 * progress}px ${12 * progress}px 0 0`;
      },
      0,
      0.5,
    );
    const scroll = spring(
      1,
      0.38,
      (value) => {
        list.scrollTop = value;
      },
      0,
      0.5,
    );
    const target = () => (slot === 'closed' ? 0 : slot === 'large' ? full : medium);
    const fit = () => {
      list.style.maxHeight = Math.max(0, target() - list.offsetTop) + 'px';
    };
    function measure() {
      const box = layer.getBoundingClientRect();
      width = box.width;
      safe = parseFloat(getComputedStyle(layer).paddingTop) || 0;
      full = Math.min(
        (box.height - safe) * 0.92,
        size === 'content' ? list.offsetTop + list.scrollHeight : Infinity,
      );
      medium = size === 'list' ? Math.min(full, (box.height - safe) * 0.56) : full;
      el.style.height = full + 'px';
      if (slot !== 'closed' && !grabbing) {
        fit();
        if (height.moving) height.to(target(), { fade: 200 });
        else height.set(target());
      }
    }
    let fadeHeight = 0;
    function snap(end: typeof slot, v = 0) {
      if (end === 'closed') fadeHeight = slot === 'large' ? full : medium;
      slot = end;
      if (slot !== 'closed') fit();
      height.to(target(), {
        velocity: v,
        damping: Math.abs(v) > 300 ? 0.82 : 1,
        fade: 200,
        done: () => {
          if (slot === 'closed') complete.current();
          else fit();
        },
      });
    }
    close.current = () => snap('closed', height.velocity);
    measure();
    height.set(0);
    height.to(target(), { fade: 200 });
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    if (size === 'content') observer.observe(list.firstElementChild!);

    // A single drag covers both the scroll range and the drawer. Content
    // consumes downward travel first, then hands off at scrollTop=0.
    let gesture: {
      id: number;
      x: number;
      y: number;
      start: number;
      offset: number;
      head: boolean;
      tracker: ReturnType<typeof velocityTracker>;
    } | null = null;
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return;
      const node = e.target as HTMLElement;
      if (
        node.closest('input,textarea') ||
        (node.closest('.selectable') && window.getSelection()?.toString())
      )
        return;
      const head = !!node.closest('.sheet-head');
      height.stop();
      scroll.stop();
      blockClick = false;
      const tracker = velocityTracker();
      tracker.push(e.clientY, e.timeStamp);
      const offset = e.clientY - el.getBoundingClientRect().top;
      gesture = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        start: head ? 0 : list.scrollTop,
        offset,
        head,
        tracker,
      };
    };
    const move = (e: PointerEvent) => {
      const g = gesture;
      if (!g || g.id !== e.pointerId) return;
      const delta = e.clientY - g.y;
      g.tracker.push(e.clientY, e.timeStamp);
      if (!grabbing) {
        if (Math.abs(delta) < 10 || Math.abs(delta) < Math.abs(e.clientX - g.x)) return;
        grabbing = true;
        blockClick = true;
        el.setPointerCapture(e.pointerId);
        list.style.maxHeight = '';
      }
      const raw = layer.getBoundingClientRect().bottom - (e.clientY - g.offset) + g.start;
      let shown = raw;
      if (!g.head) {
        list.scrollTop = Math.max(0, raw - full);
        shown -= list.scrollTop;
      }
      height.set(shown > full ? full + rubberband(shown - full, full) : Math.max(0, shown));
    };
    const up = (e: PointerEvent) => {
      const g = gesture;
      if (!g || g.id !== e.pointerId) return;
      gesture = null;
      const v = e.type === 'pointercancel' ? 0 : -g.tracker.velocity(e.timeStamp);
      if (grabbing) {
        grabbing = false;
        if (!g.head && list.scrollTop > 0) {
          const rest = Math.max(
            0,
            Math.min(list.scrollHeight - list.clientHeight, list.scrollTop + project(v)),
          );
          scroll.set(list.scrollTop);
          scroll.to(rest, { velocity: v });
          snap('large');
        } else {
          const projected = height.value + project(v);
          snap(projected < medium / 2 ? 'closed' : projected > (full + medium) / 2 ? 'large' : 'medium', v);
        }
      } else if (height.value !== target()) snap(slot, height.velocity);
    };
    const prevent = (e: MouseEvent) => {
      if (blockClick && e.detail) {
        e.stopPropagation();
        e.preventDefault();
        blockClick = false;
      }
    };
    const keyboard = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key === 'Tab') {
        const items = el.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,[tabindex="0"]');
        if (e.shiftKey && document.activeElement === items[0]) {
          e.preventDefault();
          items[items.length - 1]?.focus();
        } else if (!e.shiftKey && document.activeElement === items[items.length - 1]) {
          e.preventDefault();
          items[0]?.focus();
        }
      }
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('click', prevent, true);
    document.addEventListener('keydown', keyboard);
    return () => {
      observer.disconnect();
      height.stop();
      scroll.stop();
      back.inert = false;
      back.style.transform = '';
      back.style.borderRadius = '';
      if (previous?.isConnected) previous.focus({ preventScroll: true });
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('click', prevent, true);
      document.removeEventListener('keydown', keyboard);
    };
  }, [size]);
  return (
    <div className="sheet-layer">
      <div className="scrim" onClick={() => close.current()} />
      <section className="sheet thick" role="dialog" aria-modal="true" aria-label={title} ref={surface}>
        <div className="sheet-head">
          <i />
          <div>
            <h2>{title}</h2>
            <button aria-label="关闭" onClick={() => close.current()}>
              <Icon name="close" />
            </button>
          </div>
        </div>
        <div className="sheet-body">
          <div>{children}</div>
        </div>
      </section>
    </div>
  );
}
