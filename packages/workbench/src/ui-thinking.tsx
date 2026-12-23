import { useState } from 'react';
import { opT } from './lib-i18n.ts';
import { Icon } from './ui-icons.tsx';

function thinkingFirstLine(text: string) {
  const first = text.split('\n').map(line => line.trim()).find(Boolean) ?? '';
  const chars = Array.from(first);
  return chars.length > 96 ? chars.slice(0, 96).join('').trimEnd() + '…' : first;
}

export function Thinking({ text, active }: { text: string; active?: boolean }) {
  const [userOpen, setUserOpen] = useState(false);
  const firstLine = thinkingFirstLine(text);
  const trimmed = text.trim();
  const canExpand = trimmed !== firstLine;
  // One quiet line, live or not: auto-opening the full thought and folding it once work moved on
  // made the whole conversation jump. The reader opens it on demand.
  const open = canExpand && userOpen;
  const label = active ? opT('思考中', 'Thinking') : opT('思考', 'Thought');
  return <div className="timeline-thinking" data-active={active ? '1' : undefined} data-open={open ? '1' : '0'}>
    {active ? <i className="status-dot" aria-hidden="true" data-state="running" /> : null}
    {canExpand ? (
      <button
        type="button"
        className="timeline-thinking-toggle"
        aria-expanded={open}
        onClick={() => setUserOpen(!open)}
      >
        <span className="timeline-thinking-label">{label}</span>
        {!open ? <span className="timeline-thinking-preview">{firstLine}</span> : null}
        <Icon name="chev" size={12} className="timeline-thinking-chev" />
      </button>
    ) : (
      <div className="timeline-thinking-static">
        <span className="timeline-thinking-label">{label}</span>
        <span className="timeline-thinking-preview">{firstLine}</span>
      </div>
    )}
    {open ? <div className="timeline-thinking-body"><p>{text}</p></div> : null}
  </div>;
}
