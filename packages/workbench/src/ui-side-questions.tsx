import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { SessionEvent } from '../../client/src/index.ts';
import { client, mutate, newId, read, toApiError, type Data } from './lib-api.ts';
import { createComposerKeys } from './lib-composer-keys.ts';
import { useEventStream, useResource } from './lib-hooks.ts';
import { useOnChange, useVisiblePoll } from './lib-hooks2.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  composerSegmentsHasContent,
  composerSegmentsPlainText,
  composerSegmentsQuotes,
  formatComposerSegments,
  formatQuotedMessage,
  normalizeComposerSegments,
  normalizeQuoteText,
  parseQuotedMessageSegments,
  quoteSingleLinePreview,
  type ComposerQuoteItem,
  type ComposerSegment,
} from './lib-quote.ts';
import { toast, useEventCallback, useProjectTick } from './lib-store.ts';
import { ChatMessage, CopyAction, extensionStopNotice } from './ui-conversation.tsx';
import { Icon } from './ui-icons.tsx';
import { InterleavedReply } from './ui-interleaved-reply.tsx';
import { Button, ErrorNote, Notice, useAction } from './ui-kit.tsx';
import { InlineQuoteInput, type InlineQuoteInputHandle } from './ui-quote-composer.tsx';
import { useApp } from './view-shell.tsx';
import './styles-side-questions.css';

export type SideQuestionRecord = Data<'conversations.side_questions.list'>['items'][number];

export interface SideQuestionHostConfig {
  projectId: string;
  conversationId: string;
  agentProfileId: string;
  agentName: string;
  provider: string;
  model?: string | null;
  readOnly?: boolean;
}

export interface SideQuestionOpenRequest {
  nonce: number;
  quotedText?: string;
  sourceTurnId?: string;
  sourceRole?: 'user' | 'assistant';
  initialQuestion?: string;
  autoSend?: boolean;
}

interface DraftTab {
  id: string;
  title: string;
  segments: ComposerSegment[];
  sourceTurnId?: string;
  sourceRole?: 'user' | 'assistant';
}

const ACTIVE_STATUSES = new Set(['accepted', 'preparing', 'running', 'cancelling']);

function draftTitleFrom(quotedText?: string, question?: string): string {
  const source = (question || quotedText || '').trim();
  if (!source) return tr('新旁路提问', 'New side question');
  const preview = quoteSingleLinePreview(source);
  const chars = [...preview];
  return chars.length <= 22 ? preview : chars.slice(0, 21).join('') + '…';
}

function SideQuestionLiveWatcher({
  sessionId,
  onUpdate,
  onTerminal,
}: {
  sessionId: string;
  onUpdate: () => void;
  onTerminal: () => void;
}) {
  useEventStream<SessionEvent>(
    'side-question-turn:' + sessionId,
    (after, signal, onOpen, options) =>
      client.sessionEvents(sessionId, after, signal, onOpen, options),
    (event) => {
      const terminal =
        event.kind === 'turn.finished' ||
        /^session\.(succeeded|failed|cancelled|unknown|cleaned_up)$/.test(event.kind);
      if (terminal) onTerminal();
      else onUpdate();
    },
    () => onUpdate(),
    () => onUpdate(),
  );
  return null;
}

export function SideQuestionsPane({
  host,
  openRequest,
  panelActions,
  viewer = false,
  onSummaryChange,
  onClosePanel,
  onConsumeOpenRequest,
}: {
  host: SideQuestionHostConfig;
  openRequest: SideQuestionOpenRequest | null;
  panelActions?: ReactNode;
  viewer?: boolean;
  onSummaryChange?: (summary: { count: number; running: boolean }) => void;
  onClosePanel?: () => void;
  onConsumeOpenRequest?: (nonce: number) => void;
}) {
  useLocale();
  const { projectTick: appProjectTick } = useApp();
  const projectTick = useProjectTick(host.projectId, appProjectTick);

  const list = useResource(
    `side-questions:${host.conversationId}`,
    (signal) =>
      read('conversations.side_questions.list', { conversation_id: host.conversationId }, signal),
  );
  useOnChange(() => list.reload(), [projectTick]);

  const [optimisticItems, setOptimisticItems] = useState<SideQuestionRecord[]>([]);
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<DraftTab[]>([]);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [followUpSegments, setFollowUpSegments] = useState<Record<string, ComposerSegment[]>>({});
  const [focusNonce, setFocusNonce] = useState(0);
  const [error, setError] = useState<ReturnType<typeof toApiError> | null>(null);
  const hasSeededEmptyRef = useRef(false);
  const action = useAction();

  const items = useMemo(() => {
    const deletedSet = deletedIds.length ? new Set(deletedIds) : null;
    const serverItems = (list.data?.items ?? []).filter((item) => !deletedSet?.has(item.id));
    if (!optimisticItems.length) return serverItems;
    const byId = new Map(serverItems.map((item) => [item.id, item]));
    for (const item of optimisticItems) {
      if (deletedSet?.has(item.id)) continue;
      const existing = byId.get(item.id);
      if (!existing || item.turn_count > existing.turn_count) {
        byId.set(item.id, item);
      }
    }
    return [...byId.values()];
  }, [list.data, optimisticItems, deletedIds]);

  // Reset local draft state when switching host conversations.
  useEffect(() => {
    hasSeededEmptyRef.current = false;
    setOptimisticItems([]);
    setDeletedIds([]);
    setDrafts([]);
    setSelectedKey('');
    setFollowUpSegments({});
    setError(null);
  }, [host.conversationId]);

  const runningItems = useMemo(
    () => items.filter((item) => ACTIVE_STATUSES.has(item.status) && !!item.active_session_id),
    [items],
  );
  useVisiblePoll(() => {
    if (runningItems.length > 0) list.reload();
  }, 2000);

  useEffect(() => {
    onSummaryChange?.({
      count: items.length,
      running: runningItems.length > 0,
    });
  }, [items.length, runningItems.length, onSummaryChange]);

  const allTabs = useMemo(() => {
    const persisted = items.map((item) => ({
      kind: 'persisted' as const,
      key: `sq:${item.id}`,
      id: item.id,
      title: item.title || tr('旁路提问', 'Side question'),
      running: ACTIVE_STATUSES.has(item.status),
      item,
    }));
    const unsent = drafts.map((draft) => ({
      kind: 'draft' as const,
      key: `draft:${draft.id}`,
      id: draft.id,
      title: draft.title,
      running: false,
      draft,
    }));
    return [...persisted, ...unsent];
  }, [items, drafts]);

  const activeTab = useMemo(() => {
    const exact = allTabs.find((tab) => tab.key === selectedKey);
    if (exact) return exact;
    return allTabs.at(-1) ?? null;
  }, [allTabs, selectedKey]);

  const activePersisted = activeTab?.kind === 'persisted' ? activeTab.item : null;
  const activeDraft = activeTab?.kind === 'draft' ? activeTab.draft : null;

  const messages = useResource(
    activePersisted ? `side-question-messages:${activePersisted.sidecar_conversation_id}` : null,
    (signal) =>
      read(
        'conversations.messages',
        { conversation_id: activePersisted!.sidecar_conversation_id, limit: 50 },
        signal,
      ),
  );

  useOnChange(() => {
    if (activePersisted) messages.reload();
  }, [
    activePersisted?.sidecar_conversation_id,
    activePersisted?.turn_count,
    activePersisted?.status,
    activePersisted?.updated_at,
  ]);

  const reloadAll = useCallback(() => {
    list.reload();
    if (activePersisted) messages.reload();
  }, [list, messages, activePersisted]);

  const createDraftTab = useCallback(
    (seed?: {
      quotedText?: string;
      sourceTurnId?: string;
      sourceRole?: 'user' | 'assistant';
      initialQuestion?: string;
    }) => {
      const id = newId('sqdraft');
      const normalizedQuote = seed?.quotedText ? normalizeQuoteText(seed.quotedText) : '';
      const quote: ComposerQuoteItem | null = normalizedQuote
        ? {
            id: newId('quote'),
            text: normalizedQuote,
            ...(seed?.sourceTurnId ? { sourceTurnId: seed.sourceTurnId } : {}),
            ...(seed?.sourceRole ? { sourceRole: seed.sourceRole } : {}),
          }
        : null;
      const initialQuestion = seed?.initialQuestion?.trim() ?? '';
      const initialSegments: ComposerSegment[] = normalizeComposerSegments([
        ...(quote ? [{ type: 'quote' as const, quote }] : []),
        ...(initialQuestion
          ? [{ type: 'text' as const, text: quote ? ' ' + initialQuestion : initialQuestion }]
          : []),
      ]);
      const draft: DraftTab = {
        id,
        title: draftTitleFrom(normalizedQuote, seed?.initialQuestion),
        segments: initialSegments,
        ...(seed?.sourceTurnId ? { sourceTurnId: seed.sourceTurnId } : {}),
        ...(seed?.sourceRole ? { sourceRole: seed.sourceRole } : {}),
      };
      setDrafts((previous) => [...previous, draft]);
      setSelectedKey(`draft:${id}`);
      setError(null);
      setFocusNonce((n) => n + 1);
      return draft;
    },
    [],
  );

  const sendForDraft = useEventCallback(async (draft: DraftTab, overrideText?: string) => {
    if (host.readOnly) return false;
    const quotes = composerSegmentsQuotes(draft.segments);
    const plain = composerSegmentsPlainText(draft.segments).trim();
    const override = overrideText?.trim() ?? '';
    if (!override && !composerSegmentsHasContent(draft.segments)) return false;

    const isSingleLeadingQuote =
      quotes.length === 1 && draft.segments[0]?.type === 'quote';
    const quotedText = quotes.map((item) => item.text).join('\n\n');
    const questionText = override
      ? override
      : isSingleLeadingQuote
        ? plain || tr('请解释这段内容。', 'Please explain this excerpt.')
        : quotes.length > 0
          ? formatComposerSegments(draft.segments)
          : plain;

    setError(null);
    const sideQuestionId = newId('sq');
    try {
      const created = await action.run(`send:${draft.id}`, async () => {
        const record = await mutate(
          'conversations.side_questions.create',
          {
            conversation_id: host.conversationId,
            id: sideQuestionId,
            ...(draft.sourceTurnId ? { source_turn_id: draft.sourceTurnId } : {}),
            ...(draft.sourceRole ? { source_role: draft.sourceRole } : {}),
            quoted_text: quotedText,
          },
          tr('创建旁路提问', 'Create side question'),
          { project_id: host.projectId },
        );
        const sent = await mutate(
          'conversations.side_questions.send',
          {
            conversation_id: host.conversationId,
            side_question_id: record.id,
            id: newId('sqturn'),
            idempotency_key: newId('sqturn-intent'),
            text: questionText,
            ...(quotedText ? { quoted_text: quotedText } : {}),
          },
          tr('发送旁路提问', 'Send side question'),
          { project_id: host.projectId },
        );
        return sent.side_question;
      });
      if (!created) return false;
      setOptimisticItems((previous) => [
        ...previous.filter((item) => item.id !== created.id),
        created,
      ]);
      setDrafts((previous) => previous.filter((item) => item.id !== draft.id));
      setSelectedKey(`sq:${created.id}`);
      list.reload();
      return true;
    } catch (caught) {
      setError(toApiError(caught, null, true));
      return false;
    }
  });

  const sendForPersisted = useEventCallback(async (record: SideQuestionRecord) => {
    if (host.readOnly || ACTIVE_STATUSES.has(record.status)) return false;
    const segments = followUpSegments[record.id] ?? [];
    if (!composerSegmentsHasContent(segments)) return false;
    const combined = formatComposerSegments(segments);
    if (!combined) return false;

    setError(null);
    try {
      const sent = await action.run(`send:${record.id}`, () =>
        mutate(
          'conversations.side_questions.send',
          {
            conversation_id: host.conversationId,
            side_question_id: record.id,
            id: newId('sqturn'),
            idempotency_key: newId('sqturn-intent'),
            text: combined,
          },
          tr('发送旁路追问', 'Send side question follow-up'),
          { project_id: host.projectId },
        ),
      );
      if (!sent) return false;
      setOptimisticItems((previous) => [
        ...previous.filter((item) => item.id !== sent.side_question.id),
        sent.side_question,
      ]);
      setFollowUpSegments((previous) => {
        if (!previous[record.id]) return previous;
        const next = { ...previous };
        delete next[record.id];
        return next;
      });
      list.reload();
      messages.reload();
      return true;
    } catch (caught) {
      setError(toApiError(caught, null, true));
      return false;
    }
  });

  const handledNonce = useRef<number>(0);
  useEffect(() => {
    if (!openRequest || openRequest.nonce === handledNonce.current) return;
    handledNonce.current = openRequest.nonce;
    hasSeededEmptyRef.current = true;
    onConsumeOpenRequest?.(openRequest.nonce);
    const draft = createDraftTab({
      quotedText: openRequest.quotedText,
      sourceTurnId: openRequest.sourceTurnId,
      sourceRole: openRequest.sourceRole,
      initialQuestion: openRequest.initialQuestion,
    });
    if (openRequest.autoSend && openRequest.initialQuestion?.trim()) {
      void sendForDraft(draft, openRequest.initialQuestion.trim());
    }
  }, [openRequest, createDraftTab, sendForDraft, onConsumeOpenRequest]);

  // Ensure at least one clean draft tab exists once when the panel first opens with no persisted side questions.
  useEffect(() => {
    if (hasSeededEmptyRef.current) return;
    if (list.loading || !list.data || action.busy) return;
    hasSeededEmptyRef.current = true;
    if (
      items.length === 0 &&
      drafts.length === 0 &&
      !selectedKey &&
      !host.readOnly &&
      !openRequest
    ) {
      createDraftTab();
    }
  }, [
    list.loading,
    list.data,
    items.length,
    drafts.length,
    selectedKey,
    action.busy,
    host.readOnly,
    openRequest,
    createDraftTab,
  ]);

  const stopActive = async (record: SideQuestionRecord) => {
    try {
      await action.run(`cancel:${record.id}`, () =>
        mutate(
          'conversations.side_questions.cancel',
          { conversation_id: host.conversationId, side_question_id: record.id },
          tr('停止旁路提问', 'Stop side question'),
          { project_id: host.projectId },
        ),
      );
      list.reload();
      messages.reload();
    } catch (caught) {
      toast(toApiError(caught).message, 'bad');
    }
  };

  const closeOrDeleteTab = async (tab: (typeof allTabs)[number]) => {
    const tabIndex = allTabs.findIndex((item) => item.key === tab.key);
    const remainingTabs = allTabs.filter((item) => item.key !== tab.key);
    if (tab.kind === 'draft') {
      hasSeededEmptyRef.current = true;
      setDrafts((previous) => previous.filter((item) => item.id !== tab.id));
      if (selectedKey === tab.key) {
        const nextTab = remainingTabs[tabIndex] ?? remainingTabs[tabIndex - 1];
        setSelectedKey(nextTab?.key ?? '');
      }
      if (remainingTabs.length === 0) {
        onClosePanel?.();
      }
      return;
    }
    try {
      const deleted = await action.run(`delete:${tab.id}`, async () => {
        await mutate(
          'conversations.side_questions.delete',
          { conversation_id: host.conversationId, side_question_id: tab.id },
          tr('删除旁路提问', 'Delete side question'),
          { project_id: host.projectId },
        );
        return true as const;
      });
      if (!deleted) return;
      hasSeededEmptyRef.current = true;
      setDeletedIds((previous) => (previous.includes(tab.id) ? previous : [...previous, tab.id]));
      setOptimisticItems((previous) => previous.filter((item) => item.id !== tab.id));
      setFollowUpSegments((previous) => {
        if (!previous[tab.id]) return previous;
        const next = { ...previous };
        delete next[tab.id];
        return next;
      });
      const remainingItems = items.filter((item) => item.id !== tab.id);
      onSummaryChange?.({
        count: remainingItems.length,
        running: remainingItems.some(
          (item) => ACTIVE_STATUSES.has(item.status) && !!item.active_session_id,
        ),
      });
      if (selectedKey === tab.key) {
        const nextTab = remainingTabs[tabIndex] ?? remainingTabs[tabIndex - 1];
        setSelectedKey(nextTab?.key ?? '');
      }
      if (remainingTabs.length === 0) {
        onClosePanel?.();
        return;
      }
      list.reload();
    } catch (caught) {
      toast(toApiError(caught).message, 'bad');
    }
  };

  const inputRef = useRef<InlineQuoteInputHandle>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const keys = useRef(createComposerKeys());

  const composerSegments: readonly ComposerSegment[] = activeDraft
    ? activeDraft.segments
    : activePersisted
      ? followUpSegments[activePersisted.id] ?? []
      : [];
  const activeRunning = Boolean(activePersisted && ACTIVE_STATUSES.has(activePersisted.status));
  const submitting = !!action.busy;

  useEffect(() => {
    if (!focusNonce) return;
    requestAnimationFrame(() => inputRef.current?.focusEnd());
  }, [focusNonce, activeTab?.key]);

  const turns = useMemo(() => messages.data ?? [], [messages.data]);
  const latestAssistantLength = turns.at(-1)?.assistant_text.length ?? 0;
  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;
    log.scrollTop = log.scrollHeight;
  }, [turns.length, latestAssistantLength, activeTab?.key]);

  const updateComposerSegments = (nextSegments: ComposerSegment[]) => {
    if (activeDraft) {
      const firstQuote = composerSegmentsQuotes(nextSegments)[0]?.text ?? '';
      const plain = composerSegmentsPlainText(nextSegments).trim();
      setDrafts((previous) =>
        previous.map((item) =>
          item.id === activeDraft.id
            ? { ...item, segments: nextSegments, title: draftTitleFrom(firstQuote, plain) }
            : item,
        ),
      );
    } else if (activePersisted) {
      setFollowUpSegments((previous) => ({ ...previous, [activePersisted.id]: nextSegments }));
    }
  };

  const submitCurrent = () => {
    if (submitting || host.readOnly) return;
    if (activeDraft) void sendForDraft(activeDraft);
    else if (activePersisted && !activeRunning) void sendForPersisted(activePersisted);
  };

  const canSend =
    !host.readOnly &&
    !submitting &&
    !activeRunning &&
    composerSegmentsHasContent(composerSegments);

  return (
    <div className="sq-pane" aria-label={tr('旁路提问面板', 'Side questions panel')}>
      {runningItems.map((item) =>
        item.active_session_id ? (
          <SideQuestionLiveWatcher
            key={item.active_session_id}
            sessionId={item.active_session_id}
            onUpdate={reloadAll}
            onTerminal={reloadAll}
          />
        ) : null,
      )}

      {!viewer ? (
        <header className="task-browser-panel-head">
          {allTabs.length ? (
            <div
              className="task-browser-pills"
              role="tablist"
              aria-label={tr('旁路提问标签页', 'Side question tabs')}
            >
              {allTabs.map((tab, index) => (
                <div
                  key={tab.key}
                  className="task-browser-pill"
                  data-selected={activeTab?.key === tab.key}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab?.key === tab.key}
                    title={tab.title}
                    tabIndex={activeTab?.key === tab.key ? 0 : -1}
                    onKeyDown={(event) => {
                      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                      event.preventDefault();
                      const next =
                        allTabs[
                          (index + (event.key === 'ArrowLeft' ? -1 : 1) + allTabs.length) %
                            allTabs.length
                        ];
                      if (next) setSelectedKey(next.key);
                    }}
                    onClick={() => setSelectedKey(tab.key)}
                  >
                    {tab.running ? <span className="sq-tab-dot" aria-hidden="true" /> : null}
                    <span className="file-tab-label">{tab.title}</span>
                  </button>
                  <button
                    type="button"
                    className="task-browser-tab-close"
                    title={
                      tab.kind === 'draft'
                        ? tr('关闭草稿', 'Close draft')
                        : tr('删除旁路提问', 'Delete side question')
                    }
                    aria-label={tr('关闭 ', 'Close ') + tab.title}
                    disabled={submitting}
                    onClick={() => void closeOrDeleteTab(tab)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <span className="task-browser-panel-title">
              <Icon name="sideQuestion" size={14} />
              <span>{tr('旁路提问', 'Side Questions')}</span>
            </span>
          )}
          {!host.readOnly ? (
            <Button
              small
              variant="quiet"
              icon="plus"
              iconOnly
              className="sq-head-add"
              title={tr('新建旁路提问', 'New side question')}
              onClick={() => createDraftTab()}
            >
              {tr('新建旁路提问', 'New side question')}
            </Button>
          ) : null}
          {panelActions}
        </header>
      ) : null}

      <div className="sq-context-bar">
        <span
          className="sq-context-bar-left"
          title={tr(
            '此侧栏使用独立只读会话运行，可按需读取主会话与工作区，不会计入主对话上下文',
            'Runs in an isolated read-only session with read-only access to the main chat and workspace; never added to main context',
          )}
        >
          <Icon name="sideQuestion" size={13} />
          <span>{tr('不计入主对话上下文 · 只读旁路', 'Isolated from main context · Read-only')}</span>
        </span>
        {host.model ? <span className="sq-context-model">{host.model}</span> : null}
      </div>

      <div ref={logRef} className="sq-log">
        <ErrorNote error={list.error ?? messages.error ?? error ?? action.error} onRetry={reloadAll} />
        {activePersisted && turns.length > 0 ? (
          turns.map((turn, index) => {
            const running = ACTIVE_STATUSES.has(turn.status);
            const streaming = running && !turn.timing?.response_completed_at;
            const turnHasQuote = parseQuotedMessageSegments(turn.text).some(
              (seg) => seg.type === 'quote',
            );
            const userText =
              index === 0 && activePersisted.quoted_text && !turnHasQuote
                ? formatQuotedMessage([{ text: activePersisted.quoted_text }], turn.text)
                : turn.text;
            const stopNotice = extensionStopNotice(turn, host.projectId);
            const output =
              turn.assistant_output?.version === 1 ? turn.assistant_output : undefined;
            return (
              <div key={turn.id} className="sq-turn">
                <ChatMessage
                  role="user"
                  text={userText}
                  agentName={activePersisted.agent_name}
                  provider={turn.session?.provider ?? activePersisted.provider}
                />
                <InterleavedReply
                  projectId={host.projectId}
                  parts={[{ kind: 'reply', text: turn.assistant_text, output }]}
                  execution={
                    turn.session
                      ? {
                          provider: turn.session.provider ?? activePersisted.provider,
                          sessionId: turn.session.id,
                          live: running,
                        }
                      : undefined
                  }
                  element={
                    <ChatMessage
                      role="assistant"
                      imageScopeKey={turn.id}
                      agentName={activePersisted.agent_name}
                      seedId={activePersisted.agent_profile_id || host.agentProfileId}
                      provider={turn.session?.provider ?? activePersisted.provider}
                      hideHeader
                      text={turn.assistant_text}
                      assistantOutput={output}
                      interruptionExplained={!!stopNotice}
                      streaming={streaming}
                      pending={streaming && !turn.assistant_text}
                      pendingLabel="Thinking on the side"
                      footer={
                        !running && turn.assistant_text ? (
                          <CopyAction text={turn.assistant_text} />
                        ) : undefined
                      }
                    >
                      {stopNotice ?? (turn.error ? (
                        <Notice
                          tone={turn.status === 'unknown' ? 'unknown' : 'bad'}
                          title={turn.error.message}
                          detail={turn.error.code}
                        />
                      ) : null)}
                    </ChatMessage>
                  }
                />
              </div>
            );
          })
        ) : (
          <div className="sq-empty">
            <div className="sq-empty-icon">
              <Icon name="sideQuestion" size={20} />
            </div>
            <h3>{tr('旁路提问', 'Side Question')}</h3>
            <p>
              {tr(
                '针对主对话中的片段追问细节或核查代码。提问、工具调用与回复均保留在侧栏，不占用主对话上下文。',
                'Ask quick questions or verify code details beside the main chat. Questions, tool calls, and answers stay isolated here.',
              )}
            </p>
          </div>
        )}
      </div>

      {!host.readOnly && activeTab ? (
        <div className="sq-composer-wrap">
          <div className="sq-composer-box">
            <div className="sq-composer-row">
              <InlineQuoteInput
                key={activeTab.key}
                ref={inputRef}
                className="sq-input"
                ariaLabel={tr('旁路提问输入框', 'Side question input')}
                disabled={submitting || activeRunning}
                placeholder={
                  activePersisted
                    ? tr('继续在这个旁路中追问…', 'Ask a follow-up in this side question…')
                    : tr('针对引用或主对话提一个旁路问题…', 'Ask a side question…')
                }
                segments={composerSegments}
                onChange={updateComposerSegments}
                onCompositionStart={() => keys.current.compositionStart()}
                onCompositionEnd={() => keys.current.compositionEnd()}
                onKeyUp={(event) => keys.current.keyUp(event)}
                onBlur={() => keys.current.reset()}
                onKeyDown={(event) => {
                  const nextAction = keys.current.keyDown({
                    key: event.key,
                    shiftKey: event.shiftKey,
                    altKey: event.altKey,
                    repeat: event.repeat,
                    isComposing: event.nativeEvent.isComposing,
                    keyCode: event.nativeEvent.keyCode,
                  });
                  if (nextAction === 'native') return false;
                  event.preventDefault();
                  if (nextAction === 'send' && canSend) submitCurrent();
                  return true;
                }}
              />
              <div className="sq-send-actions">
                {activeRunning && activePersisted ? (
                  <Button
                    className="sq-send-btn"
                    variant="quiet"
                    icon="stop"
                    iconOnly
                    disabled={submitting}
                    title={tr('停止回复', 'Stop response')}
                    onClick={() => void stopActive(activePersisted)}
                  >
                    {tr('停止', 'Stop')}
                  </Button>
                ) : (
                  <Button
                    className="sq-send-btn"
                    variant="primary"
                    icon="send"
                    iconOnly
                    busy={submitting}
                    disabled={!canSend}
                    title={tr('发送旁路提问（Enter）', 'Send side question (Enter)')}
                    onClick={submitCurrent}
                  >
                    {tr('发送', 'Send')}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
