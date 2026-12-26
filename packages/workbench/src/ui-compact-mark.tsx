import { useMemo, useState } from 'react';
import { compactions, type Compaction } from './lib-compaction.ts';
import { formatCompactTokens } from './lib-dashboard-reading.ts';
import { t, useLocale } from './lib-i18n.ts';
import { useStepEvents } from './ui-steps.tsx';
import './styles-compact-mark.css';

type Sizes = Pick<Compaction, 'before' | 'after'>;

function CompactText({ before, after }: Sizes) {
  useLocale();
  return <>
    {t('上下文已压缩', 'Context compacted')}
    {before && after ? <span className="compact-mark-size">{formatCompactTokens(before)}<i>→</i>{formatCompactTokens(after)}</span> : null}
  </>;
}

/** The line a compaction leaves in the transcript. It draws itself once, and only for a reader who was there. */
export function CompactMark({ before, after, fresh }: Sizes & { fresh: boolean }) {
  const [drawn] = useState(fresh);
  return <div className="compact-mark" data-fresh={drawn ? '1' : undefined}>
    <span className="compact-mark-text"><CompactText before={before} after={after} /></span>
  </div>;
}

/** The same words for a turn that was nothing but a compaction; its sizes are in its own events. */
export function CompactedTurnText({ sessionId, provider }: { sessionId: string; provider: string }) {
  const { events, root } = useStepEvents(sessionId, false, provider);
  const last = useMemo(() => compactions(provider, events ?? []).at(-1), [provider, events]);
  return <div ref={root} className="compact-mark-text"><CompactText before={last?.before} after={last?.after} /></div>;
}
