import { useEffect, useRef, useState } from 'react';
import { t } from './lib-i18n.ts';
import type { LiveState } from './lib-live-row.ts';
import { useLiveWork } from './lib-live-work.ts';
import { Icon } from './ui-icons.tsx';
import { AgentIcon } from './ui-live-row.tsx';
import './styles-conversation-status.css';

export type ConversationStatusState =
  | 'attention'
  | 'failed'
  | 'working'
  | 'finishing'
  | 'unread'
  | 'idle';

function workLabel(state?: LiveState): string {
  switch (state) {
    case 'reply': return t('正在回复', 'Replying');
    case 'read': return t('正在查看内容', 'Reading');
    case 'search': return t('正在浏览网页', 'Browsing');
    case 'edit': return t('正在修改文件', 'Editing files');
    case 'compose': return t('正在写文档', 'Writing a document');
    case 'run': return t('正在执行操作', 'Running an operation');
    case 'pack': return t('正在压缩上下文', 'Compacting context');
    case 'wait': return t('等待确认', 'Waiting for confirmation');
    default: return t('正在工作', 'Working');
  }
}

/** The agent's own glyph, in the shape of what it is doing: the same one its live row shows. */
function WorkingStatus({ finishing, provider = '', sessionId }: { finishing: boolean; provider?: string; sessionId?: string | null }) {
  const state = useLiveWork(finishing ? null : sessionId);
  const label = finishing ? t('正在收尾', 'Finishing up') : workLabel(state);
  return (
    <span className="cs-slot" data-state={finishing ? 'finishing' : 'working'} data-work={state} role="img" aria-label={label} title={label}>
      <AgentIcon provider={provider} state={state ?? 'think'} />
    </span>
  );
}

/** Compact status indicator rendered only for non-idle states so idle rows use full title width. */
export function ConversationStatus({
  state,
  animate = false,
  provider,
  sessionId,
}: {
  state: ConversationStatusState;
  animate?: boolean;
  /** Whose glyph shows the work. */
  provider?: string;
  /** The running turn. Work without one, such as that of a Swarm, only shows that it goes on. */
  sessionId?: string | null;
}) {
  const previous = useRef<ConversationStatusState | null>(null);
  const [burst, setBurst] = useState(0);
  useEffect(() => {
    if (previous.current && previous.current !== 'unread' && state === 'unread')
      setBurst((value) => value + 1);
    previous.current = state;
  }, [state]);

  if (state === 'idle') return null;

  if (state === 'attention')
    return (
      <span className="cs-slot cs-slot-attention" role="img" aria-label={t('需要你处理', 'Needs your input')} title={t('需要你处理', 'Needs your input')}>
        <Icon name="alert" size={14} />
      </span>
    );

  if (state === 'working' || state === 'finishing')
    return <WorkingStatus finishing={state === 'finishing'} provider={provider} sessionId={sessionId} />;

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
