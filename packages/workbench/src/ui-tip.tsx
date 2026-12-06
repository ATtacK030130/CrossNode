import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './styles-tip.css';

/** A fixed-position tip that is not clipped by the scrolling transcript. */
export function Tip({
  label,
  description,
  children,
  side = 'bottom',
  align = 'center',
  wide = false,
  disabled = false,
}: {
  label: string;
  description?: string;
  children: ReactNode;
  side?: 'top' | 'bottom';
  align?: 'center' | 'start';
  wide?: boolean;
  disabled?: boolean;
}) {
  const trigger = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ left: 0, top: 0 });

  const measure = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 240;
    const left = align === 'start'
      ? Math.max(8, Math.min(rect.left, window.innerWidth - 260))
      : Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    const offset = align === 'start' ? 6 : 8;
    const top = side === 'top' ? rect.top - offset : rect.bottom + offset;
    setPlace({ left, top });
  };
  const show = () => {
    if (disabled) return;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      measure();
      setOpen(true);
    }, align === 'start' ? 140 : 300);
  };
  const hide = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setOpen(false);
  };
  useEffect(() => {
    if (disabled) hide();
  }, [disabled]);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);

  return (
    <>
      <span
        ref={trigger}
        className="tip-trigger"
        aria-label={label}
        onPointerEnter={show}
        onPointerLeave={hide}
        onPointerDown={hide}
        onFocus={show}
        onBlur={hide}
      >
        {children}
      </span>
      {open
        ? createPortal(
            <span
              className="tip-pop"
              data-wide={wide ? 'true' : undefined}
              role="tooltip"
              style={{
                left: place.left,
                top: place.top,
                transform: side === 'top' ? 'translateY(-100%)' : undefined,
              }}
            >
              <b>{label}</b>
              {description ? <span>{description}</span> : null}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}
