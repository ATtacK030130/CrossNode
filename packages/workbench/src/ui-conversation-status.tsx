import { useEffect, useRef, useState } from 'react';
import { t } from './lib-i18n.ts';
import { Icon } from './ui-icons.tsx';
import './styles-conversation-status.css';

export type ConversationStatusState =
  | 'attention'
  | 'failed'
  | 'working'
  | 'finishing'
  | 'unread'
  | 'idle';

/** Compact status indicator rendered only for non-idle states so idle rows use full title width. */
export function ConversationStatus({
  state,
  animate = false,
}: {
  state: ConversationStatusState;
  animate?: boolean;
}) {
  const slot = useRef<HTMLSpanElement>(null);
  const previous = useRef<ConversationStatusState | null>(null);
  const [burst, setBurst] = useState(0);
  useEffect(() => {
    if (previous.current && previous.current !== 'unread' && state === 'unread')
      setBurst((value) => value + 1);
    previous.current = state;
  }, [state]);
  useEffect(() => {
    if (state !== 'working') return;
    // Keep every relay in the list on the same beat even when rows mount apart.
    const animations = slot.current?.querySelectorAll('svg').values();
    if (animations)
      for (const svg of animations)
        for (const animation of svg.getAnimations()) animation.startTime = 0;
  }, [state]);

  if (state === 'idle') return null;

  if (state === 'attention')
    return (
      <span className="cs-slot cs-slot-attention" role="img" aria-label={t('需要你处理', 'Needs your input')} title={t('需要你处理', 'Needs your input')}>
        <Icon name="alert" size={14} />
      </span>
    );

  if (state === 'working' || state === 'finishing')
    return (
      <span
        ref={slot}
        className="cs-slot"
        data-state={state}
        role="img"
        aria-label={state === 'working' ? t('正在工作', 'Working') : t('正在收尾', 'Finishing up')}
        title={state === 'working' ? t('正在工作', 'Working') : t('正在收尾', 'Finishing up')}
      >
        <svg className="cs-relay" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle className="cs-node cs-node-a" cx="3.5" cy="11" r="2" />
          <circle className="cs-node cs-node-b" cx="12.5" cy="5" r="2" />
          <circle className="cs-baton" cx="3.5" cy="11" r="1.4" />
        </svg>
      </span>
    );

  return (
    <span
      className="cs-slot"
      data-state={state}
      data-animate={animate || burst > 0 ? '1' : '0'}
      role="img"
      aria-label={state === 'failed' ? t('执行失败，未读', 'Failed, unread') : t('已完成，未读', 'Finished, unread')}
      title={state === 'failed' ? t('执行失败，未读', 'Failed, unread') : t('已完成，未读', 'Finished, unread')}
    >
      <span key={'dot:' + burst} className="cs-dot" aria-hidden="true" />
      {state === 'unread' && (animate || burst > 0) ? (
        <span key={'ring:' + burst} className="cs-ring" aria-hidden="true" />
      ) : null}
    </span>
  );
}
