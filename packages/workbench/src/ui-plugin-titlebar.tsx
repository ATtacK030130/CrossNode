import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useLocale } from './lib-i18n.ts';
import { hasOpenModal } from './lib-composer-keys.ts';
import { PluginIcon, PluginSlot, usePluginSlots, type PluginItem } from './lib-plugins.tsx';
import { Tip } from './ui-tip.tsx';

const GAP = 8;

/** Buttons plugins add with `cn.addTitlebarItem`, between the brand and the sidebar toggle. */
export function PluginTitlebarItems({ projectId }: { projectId: string | null }) {
  useLocale();
  const items = usePluginSlots().titlebar;
  if (!items.length) return null;
  return <div className="plugin-titlebar">
    {items.map((item) => <TitlebarItem key={item.key} item={item} projectId={projectId} />)}
  </div>;
}

function TitlebarItem({ item, projectId }: { item: PluginItem; projectId: string | null }) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const box = button.current?.getBoundingClientRect();
      if (!box) return;
      const width = Math.min(item.width ?? 360, innerWidth - GAP * 2);
      const top = Math.round(box.bottom + GAP);
      setStyle({ top, width, left: Math.max(GAP, Math.min(Math.round(box.left), innerWidth - width - GAP)), maxHeight: innerHeight - top - GAP });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, item.width]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || popover.current?.contains(target) || button.current?.contains(target)) return;
      // A select, menu or dialog opened from the popover lives outside it.
      if (target.closest('.cselect-pop, .context-menu-layer, [role="menu"], dialog, [aria-modal="true"]')) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target;
      if (
        hasOpenModal() ||
        document.querySelector('.cselect-pop, .context-menu-layer') ||
        (target instanceof Element && target.closest('[role="menu"]'))
      ) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return <>
    <Tip label={item.title} side="bottom" disabled={open}>
      <button ref={button} type="button" className="app-titlebar-rail-toggle plugin-titlebar-button" aria-label={item.title}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <PluginIcon name={item.icon} size={16} />
      </button>
    </Tip>
    {open ? createPortal(
      <div ref={popover} id={id} className="plugin-popover" role="dialog" aria-label={item.title} style={style}>
        <PluginSlot item={item} props={{ projectId, close: () => setOpen(false) }} />
      </div>, document.body) : null}
  </>;
}
