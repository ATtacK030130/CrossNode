import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { dropSlot, edgeScrollStep } from '../lib-project-order.ts';

/** Pixels the pointer must travel before a press on a folder head becomes a drag. */
const DRAG_THRESHOLD = 5;

export type ProjectDrag = { id: string; name: string; x: number; y: number; slot: number | null };

/**
 * Reorders project folders with pointer events instead of native HTML drag and drop. A native drag
 * on Windows runs a system loop that swallows the mouse wheel; a pointer drag keeps the page in
 * charge, so the list scrolls with the wheel, and also by itself near its edges.
 */
export function useProjectPointerDrag({
  body,
  ids,
  onDrop,
}: {
  body: RefObject<HTMLElement | null>;
  ids: readonly string[];
  onDrop: (id: string, slot: number) => void;
}) {
  const [drag, setDrag] = useState<ProjectDrag | null>(null);
  const latest = useRef({ ids, onDrop });
  latest.current = { ids, onDrop };
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  const slotAt = (id: string, y: number) => {
    const element = body.current;
    if (!element) return null;
    const midpoints = [...element.querySelectorAll<HTMLElement>(':scope > .chat-folder > .chat-folder-head')].map((head) => {
      const box = head.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    return dropSlot(midpoints, y, latest.current.ids.indexOf(id));
  };

  const begin = (event: ReactPointerEvent<HTMLElement>, id: string, name: string) => {
    if (event.button !== 0 || event.pointerType === 'touch' || cleanup.current) return;
    // The hover actions (sort, new, project menu) and checkboxes stay ordinary buttons.
    if ((event.target as HTMLElement).closest('.chat-folder-actions, .chat-folder-select')) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let x = startX;
    let y = startY;
    let active = false;
    let frame = 0;
    const root = document.documentElement;
    const tick = () => {
      const element = body.current;
      if (element) {
        const rect = element.getBoundingClientRect();
        const step = edgeScrollStep(y, rect.top, rect.bottom);
        if (step) element.scrollTop += step;
      }
      // Wheel and edge scrolling move the folders under a still pointer, so re-hit-test every frame.
      const slot = slotAt(id, y);
      setDrag((previous) => (previous && previous.slot !== slot ? { ...previous, slot } : previous));
      frame = requestAnimationFrame(tick);
    };
    const move = (next: PointerEvent) => {
      x = next.clientX;
      y = next.clientY;
      if (!active) {
        if (Math.hypot(x - startX, y - startY) < DRAG_THRESHOLD) return;
        active = true;
        root.dataset.projectDragging = '1';
        frame = requestAnimationFrame(tick);
      }
      next.preventDefault();
      setDrag({ id, name, x, y, slot: slotAt(id, y) });
    };
    const finish = (commit: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', cancel);
      cancelAnimationFrame(frame);
      delete root.dataset.projectDragging;
      cleanup.current = null;
      if (active) {
        // The release lands on the folder toggle; it must not also open or close the folder.
        const swallow = (click: MouseEvent) => {
          click.stopPropagation();
          click.preventDefault();
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
        const slot = commit ? slotAt(id, y) : null;
        if (slot !== null) latest.current.onDrop(id, slot);
      }
      setDrag(null);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (press: KeyboardEvent) => {
      if (press.key !== 'Escape' || !active) return;
      press.preventDefault();
      press.stopPropagation();
      finish(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    cleanup.current = () => finish(false);
  };

  return { drag, begin };
}
