import { useEffect, useRef, useState, type ReactNode } from 'react';
import './styles-scrolling-title.css';

/**
 * A single-line conversation title that fades at the edge and slowly scrolls
 * on hover. Short titles never move.
 */
export function ScrollingTitle({ children, text }: { children: ReactNode; text: string }) {
  const outer = useRef<HTMLElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const outerNode = outer.current;
    const innerNode = inner.current;
    if (!outerNode || !innerNode) return;
    const measure = () => {
      const overflowDistance = Math.max(0, innerNode.scrollWidth - outerNode.clientWidth);
      // A malformed/legacy title can contain a whole prompt. Keep the hover
      // reveal bounded so one row cannot animate for minutes.
      const distance = Math.min(overflowDistance, 480);
      outerNode.dataset.overflow = overflowDistance > 1 ? '1' : '0';
      outerNode.style.setProperty('--dist', distance + 'px');
      outerNode.style.setProperty('--dur', Math.min(12, Math.max(1.2, distance / 40)) + 's');
      setOverflow(overflowDistance > 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(outerNode);
    observer.observe(innerNode);
    return () => observer.disconnect();
  }, [children, text]);
  return (
    <b
      ref={outer}
      className="chat-title"
      data-overflow={overflow ? '1' : '0'}
      title={overflow ? text : undefined}
    >
      <span ref={inner}>{children}</span>
    </b>
  );
}
