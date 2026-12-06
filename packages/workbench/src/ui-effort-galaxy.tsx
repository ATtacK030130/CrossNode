import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createGalaxyPainter, effortColor, GALAXY_INSET } from './lib-effort-galaxy.ts';
import './styles-effort-galaxy.css';

export type GalaxyEffortLevel = {
  id: string | null;
  label: string;
  description?: string;
  badges?: { icon: 'clock' | 'bolt'; text: string }[];
};
type Props = {
  levels: GalaxyEffortLevel[];
  value: string | null;
  onChange: (id: string | null) => void;
  title?: string;
  startLabel?: string;
  endLabel?: string;
  recommended?: string | null;
  recommendedLabel?: string;
  disabled?: boolean;
  fast?: boolean;
  autoFocus?: boolean;
  headerExtra?: ReactNode;
  children?: ReactNode;
};

export function EffortGlyph({ kind }: { kind: 'sparkles' | 'clock' | 'bolt' }) {
  return <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="currentColor">
    {kind === 'sparkles' ? <path d="M14.5 6.5c.9 6.1 1.9 7.1 7.5 8-5.6.9-6.6 1.9-7.5 8-.9-6.1-1.9-7.1-7.5-8 5.6-.9 6.6-1.9 7.5-8ZM6 3c.45 3.1.9 3.55 4 4-3.1.45-3.55.9-4 4-.45-3.1-.9-3.55-4-4 3.1-.45 3.55-.9 4-4ZM13 0c.3 1.8.6 2.1 2.5 2.5C13.6 2.9 13.3 3.2 13 5c-.3-1.8-.6-2.1-2.5-2.5C12.4 2.1 12.7 1.8 13 0Z" /> : kind === 'clock' ? <path fillRule="evenodd" d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm.75 3.5h-1.5v6H6v1.5h6.75V5.5Z" /> : <path d="m13.5 1-9 12h6L9 23l10.5-13h-6L15 1z" />}
  </svg>;
}

/** The same surface is used by the reference fixture and the actual composer popover. */
export function GalaxyEffortSlider({ levels, value, onChange, title = 'Effort', startLabel = 'Faster', endLabel = 'Smarter', recommended, recommendedLabel = 'Recommended', disabled = false, fast = false, autoFocus = false, headerExtra, children }: Props) {
  const titleId = useId();
  const descriptionId = useId();
  const initial = Math.max(0, levels.findIndex(level => level.id === value));
  const [live, setLive] = useState(initial);
  const root = useRef<HTMLDivElement>(null);
  const hit = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const api = useRef<{ select: (i: number, notify: boolean) => void } | null>(null);
  const latest = useRef({ levels, value, onChange, disabled, fast, recommended });
  latest.current = { levels, value, onChange, disabled, fast, recommended };
  const keys = levels.map(level => level.id ?? '\0').join('|');
  const index = Math.min(live, Math.max(0, levels.length - 1));
  const current = levels[index];
  const energy = index / Math.max(1, levels.length - 1);
  const rec = recommended === undefined ? -1 : levels.findIndex(level => level.id === recommended);
  const recPosition = rec / Math.max(1, levels.length - 1);
  const hasBadges = levels.some(level => level.badges?.length);

  useLayoutEffect(() => {
    const el = hit.current, cv = canvas.current, card = root.current;
    if (!el || !cv || !card || !latest.current.levels.length) return;
    const painter = createGalaxyPainter(cv);
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const count = latest.current.levels.length;
    let width = el.clientWidth;
    const at = (i: number) => GALAXY_INSET + i / Math.max(1, count - 1) * Math.max(0, width - 2 * GALAXY_INSET);
    const nearest = (x: number) => Math.max(0, Math.min(count - 1, Math.round((x - GALAXY_INSET) / Math.max(1, width - 2 * GALAXY_INSET) * (count - 1))));
    let committed = Math.max(0, latest.current.levels.findIndex(level => level.id === latest.current.value));
    let visual = committed;
    let x = at(committed), target = x, velocity = 0;
    let maxMix = committed === count - 1 && count > 1 ? 1 : 0;
    let light = committed / Math.max(1, count - 1);
    let focused = false, raf = 0, last = 0, visible = true, disposed = false;
    let drag: { id: number; offset: number; previousX: number; previousT: number; velocity: number } | null = null;
    const update = (i: number) => { if (i !== visual) { visual = i; setLive(i); } };
    const render = (dt: number) => {
      if (!drag && !media.matches) {
        for (let k = 0, h = dt / 6; k < 6; k++) { velocity += (-(x - target) * 500 - velocity * 32) * h; x += velocity * h; }
        if (Math.abs(x - target) < 0.03 && Math.abs(velocity) < 0.1) { x = target; velocity = 0; }
      } else if (!drag) { x = target; velocity = 0; }
      const mix = media.matches ? 1 : 1 - Math.exp(-dt * 10);
      const wantMax = visual === count - 1 && count > 1 ? 1 : 0;
      maxMix += (wantMax - maxMix) * mix;
      light += (visual / Math.max(1, count - 1) - light) * mix;
      card.style.setProperty('--eg-energy', String(light));
      card.style.setProperty('--eg-max', String(maxMix));
      painter.draw({ width, x, energy: light, velocity: drag?.velocity ?? velocity, maximum: maxMix, stops: count,
        recommended: latest.current.recommended === undefined ? -1 : latest.current.levels.findIndex(level => level.id === latest.current.recommended),
        focused, pressed: !!drag, reduced: media.matches, fast: latest.current.fast }, dt);
    };
    const tick = (now: number) => {
      raf = 0;
      if (disposed || !visible || document.hidden) return;
      const dt = last ? Math.min(0.034, (now - last) / 1000) : 1 / 60;
      last = now; render(dt);
      if (!media.matches) raf = requestAnimationFrame(tick);
    };
    const wake = () => {
      if (disposed) return;
      if (media.matches) render(1 / 60);
      else if (!raf && visible && !document.hidden) { last = 0; raf = requestAnimationFrame(tick); }
    };
    const select = (i: number, notify: boolean) => {
      i = Math.max(0, Math.min(count - 1, i));
      committed = i; target = at(i); update(i); wake();
      if (notify) latest.current.onChange(latest.current.levels[i]!.id);
    };
    api.current = { select };
    setLive(committed);
    const pointerX = (event: PointerEvent) => {
      const box = el.getBoundingClientRect();
      return (event.clientX - box.left) * width / Math.max(1, box.width);
    };
    const down = (event: PointerEvent) => {
      if (latest.current.disabled || count < 2 || event.button !== 0 || drag) return;
      const px = pointerX(event);
      const onThumb = Math.abs(px - x) < 35;
      focused = false;
      el.focus({ preventScroll: true });
      focused = false;
      drag = { id: event.pointerId, offset: onThumb ? x - px : 0, previousX: x, previousT: performance.now(), velocity: 0 };
      el.setPointerCapture(event.pointerId);
      card.dataset.dragging = 'true';
      if (!onThumb) { x = Math.max(20, Math.min(width - 20, px)); update(nearest(x)); }
      velocity = 0; wake();
    };
    const move = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId || latest.current.disabled) return;
      const next = Math.max(20, Math.min(width - 20, pointerX(event) + drag.offset));
      const now = performance.now();
      const v = (next - drag.previousX) / Math.max(8, now - drag.previousT) * 1000;
      drag.velocity = v * 0.7 + drag.velocity * 0.3;
      drag.previousX = next; drag.previousT = now;
      x = next; update(nearest(x)); wake();
    };
    const finish = (event: PointerEvent, cancel: boolean) => {
      if (!drag || drag.id !== event.pointerId) return;
      const v = performance.now() - drag.previousT < 60 ? drag.velocity : 0;
      drag = null; delete card.dataset.dragging;
      if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
      velocity = cancel ? 0 : v * 0.18;
      select(cancel || latest.current.disabled ? committed : nearest(x), !cancel && !latest.current.disabled);
    };
    const up = (event: PointerEvent) => finish(event, false);
    const cancel = (event: PointerEvent) => finish(event, true);
    const key = (event: KeyboardEvent) => {
      if (latest.current.disabled) return;
      const delta: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -1, PageUp: 1 };
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : event.key in delta ? committed + delta[event.key]! : null;
      if (next === null) return;
      event.preventDefault(); focused = true; select(next, true);
    };
    const focus = () => { focused = el.matches(':focus-visible'); wake(); };
    const blur = () => { focused = false; wake(); };
    const visibility = () => { if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else wake(); };
    const motion = () => { cancelAnimationFrame(raf); raf = 0; painter.reset(); wake(); };
    const resize = new ResizeObserver(() => {
      const next = el.clientWidth;
      if (next === width) return;
      width = next; target = at(committed); x = target; velocity = 0;
      if (drag) { const id = drag.id; drag = null; if (el.hasPointerCapture(id)) el.releasePointerCapture(id); delete card.dataset.dragging; update(committed); }
      wake();
    });
    const intersection = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; if (visible) wake(); else { cancelAnimationFrame(raf); raf = 0; } });
    resize.observe(el); intersection.observe(card);
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel); el.addEventListener('lostpointercapture', cancel);
    el.addEventListener('keydown', key); el.addEventListener('focus', focus); el.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility); media.addEventListener('change', motion);
    if (autoFocus) el.focus({ preventScroll: true });
    wake();
    return () => {
      disposed = true; cancelAnimationFrame(raf); resize.disconnect(); intersection.disconnect();
      el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel); el.removeEventListener('lostpointercapture', cancel);
      el.removeEventListener('keydown', key); el.removeEventListener('focus', focus); el.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility); media.removeEventListener('change', motion);
      api.current = null;
    };
  }, [keys, autoFocus]);

  useEffect(() => {
    const next = levels.findIndex(level => level.id === value);
    if (next >= 0) api.current?.select(next, false);
  }, [value, keys]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={root} className="galaxy-effort" data-maximum={index === levels.length - 1 && levels.length > 1 ? 'true' : undefined}
    data-disabled={disabled || undefined} style={{ '--eg-accent': effortColor(energy), '--eg-energy': energy, '--eg-max': energy === 1 ? 1 : 0 } as CSSProperties}>
    <div className="eg-nebula" aria-hidden="true" /><div className="eg-stars" aria-hidden="true" />
    <div className="eg-heading"><p id={titleId}>{title}<span className="eg-value" key={current?.id ?? 'default'}>{current?.label}</span></p>
      {headerExtra ?? <span className="eg-symbol"><EffortGlyph kind="sparkles" /></span>}
    </div>
    <div className="eg-endpoints" aria-hidden="true"><span>{startLabel}</span><span>{endLabel}</span></div>
    <div ref={hit} className="eg-hit" role="slider" tabIndex={disabled ? -1 : 0} aria-labelledby={titleId} aria-describedby={descriptionId}
      aria-valuemin={0} aria-valuemax={Math.max(0, levels.length - 1)} aria-valuenow={index} aria-valuetext={current?.label}
      aria-disabled={disabled || levels.length < 2 || undefined}><canvas ref={canvas} aria-hidden="true" /></div>
    <div className="eg-recommended">{rec >= 0 && <button type="button" tabIndex={-1} disabled={disabled}
      style={{ left: `calc(20px + (100% - 40px) * ${recPosition})` }}
      onClick={() => { api.current?.select(rec, true); hit.current?.focus({ preventScroll: true }); }}>{recommendedLabel}</button>}</div>
    <div className="eg-details"><div className="eg-description-grid">
      {levels.map(level => <p key={level.id ?? 'default'} className="eg-description-reserve" aria-hidden="true">{level.description || ' '}</p>)}
      <p id={descriptionId} key={current?.id ?? 'default'} className="eg-description" aria-live="polite">{current?.description || ' '}</p>
    </div>
    {hasBadges && <div className="eg-badges">{current?.badges?.map(badge => <span key={badge.icon}><EffortGlyph kind={badge.icon} />{badge.text}</span>)}</div>}
    {children}
    </div>
  </div>;
}
