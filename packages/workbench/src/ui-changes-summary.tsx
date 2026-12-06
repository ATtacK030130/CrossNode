import {useEffect, useRef, useState} from 'react';
import {t, useLocale} from './lib-i18n.ts';
import {DiffStats} from './ui-steps.tsx';
import {ErrorNote} from './ui-kit.tsx';
import {ConversationChangesDetail, notifyConversationChanges, useConversationChanges, type ConversationChangesProps} from './ui-changes-card.tsx';
import {useTaskBrowserTools} from './ui-task-browser.tsx';
import './styles-changes-summary.css';

/** Compact conversation-wide entry for surfaces outside TaskBrowserWorkspace (which merges stats into its Changes tool button). */
export function ChangesSummary(props: ConversationChangesProps) {
  useLocale();
  const tools = useTaskBrowserTools();
  const handledByToolbar = Boolean(tools?.hasChanges);
  const summary = useConversationChanges({
    ...props,
    conversationId: handledByToolbar ? '' : props.conversationId,
  });
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => setSelected(null), [props.conversationId, props.team]);
  const prevRefresh = useRef<string | undefined>(undefined);
  const refreshStamp = `${Boolean(props.active)}:${String(props.refreshKey ?? '')}`;
  useEffect(() => {
    if (prevRefresh.current !== undefined && prevRefresh.current !== refreshStamp) {
      notifyConversationChanges(props.conversationId, props.team);
    }
    prevRefresh.current = refreshStamp;
  }, [props.conversationId, props.team, refreshStamp]);
  if (handledByToolbar) return null;
  const data = summary.data;
  if (!data?.files.length) return summary.error ? <ErrorNote error={summary.error} onRetry={summary.reload} /> : null;
  const isOpenInDock = Boolean(
    tools?.open &&
      tools.tool === 'changes' &&
      tools.changesScope?.conversationId === props.conversationId &&
      Boolean(tools.changesScope?.team) === Boolean(props.team) &&
      !tools.changesScope?.sessionId,
  );
  return <div className="changes-summary">
    <button type="button" className="changes-summary-trigger"
      data-active={isOpenInDock ? 'true' : undefined}
      aria-expanded={tools ? isOpenInDock : !!selected}
      aria-haspopup={tools ? undefined : 'dialog'}
      onClick={() => {
        if (tools) {
          tools.toggleChanges({
            conversationId: props.conversationId,
            team: props.team,
            projectId: props.projectId,
            active: props.active,
            refreshKey: props.refreshKey,
          });
        } else {
          setSelected(data.files[0].id);
        }
      }}
      title={t('查看本次会话改动的文件', 'View files changed in this conversation')}>
      <span>{t(`${data.files.length} 个文件`, `${data.files.length} files`)}</span><DiffStats additions={data.additions} deletions={data.deletions} />
    </button>
    {selected && !tools && <ConversationChangesDetail {...props} files={data.files} selected={selected} onSelect={setSelected} onClose={() => setSelected(null)} onChanged={summary.reload} />}
  </div>;
}
