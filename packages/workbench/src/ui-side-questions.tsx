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
import { acceptsAttachmentDrag, readAttachmentTransfer } from './lib-attachment-drop.ts';
import {
  attachmentLimitsForProvider,
  type AttachmentLimits,
  type ChatAttachment,
} from './lib-chat-attachments.ts';
import { createComposerKeys } from './lib-composer-keys.ts';
import { clock } from './lib-format.ts';
import { appendDirectoryRefs, resolveDroppedDirectoryPaths } from './lib-directory-refs.ts';
import { useEventStream, useResource } from './lib-hooks.ts';
import { useOnChange, useVisiblePoll } from './lib-hooks2.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  composerSegmentsHasContent,
  composerSegmentsLength,
  composerSegmentsPlainText,
  composerSegmentsQuotes,
  formatComposerSegments,
  formatQuotedMessage,
  insertQuoteIntoSegments,
  normalizeComposerSegments,
  normalizeQuoteText,
  parseQuotedMessageSegments,
  quoteSingleLinePreview,
  type ComposerQuoteItem,
  type ComposerSegment,
  type SelectionQuoteCapture,
} from './lib-quote.ts';
import { toast, useEventCallback, useProjectTick } from './lib-store.ts';
import {
  discardAttachmentDraft,
  MessageAttachments,
  PendingAttachments,
  useChatAttachments,
} from './ui-chat-attachments.tsx';
import { useContextMenuState } from './ui-context-menu.tsx';
import { ChatMessage, CopyAction, extensionStopNotice, openAttachMenu } from './ui-conversation.tsx';
import {
  ReplyActionsContext,
  useReplyActions,
  type ReplyActions,
} from './ui-file-refs.tsx';
import { Icon } from './ui-icons.tsx';
import { InterleavedReply } from './ui-interleaved-reply.tsx';
import { Button, ErrorNote, Notice, useAction } from './ui-kit.tsx';
import {
  captureMessageSelection,
  InlineQuoteInput,
  TextSelectionQuotePopover,
  type InlineQuoteInputHandle,
} from './ui-quote-composer.tsx';
import { messageMenu, useTranscriptMenu } from './ui-transcript-menu.tsx';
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
  attachmentLimits?: AttachmentLimits;
  directoryRefs?: 'local' | 'remote';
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

function sideQuestionAttachmentDraftKey(conversationId: string, tabKey: string): string {
  return `side-question:${conversationId}:${tabKey}`;
}

function isSplitDragTransfer(transfer: DataTransfer | null | undefined): boolean {
  if (!transfer) return false;
  const types = Array.from(transfer.types ?? []);
  return (
    types.includes('application/x-crossnode-conversation') ||
    types.includes('application/x-crossnode-split-pane')
  );
}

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
  const activeRunning = Boolean(activePersisted && ACTIVE_STATUSES.has(activePersisted.status));
  const submitting = !!action.busy;
  const composerDisabled = Boolean(host.readOnly || submitting || activeRunning);

  const attachmentLimits = useMemo(
    () => host.attachmentLimits ?? attachmentLimitsForProvider(host.provider),
    [host.attachmentLimits, host.provider],
  );
  const attachmentDraftKey = activeTab
    ? sideQuestionAttachmentDraftKey(host.conversationId, activeTab.key)
    : undefined;
  const attachments = useChatAttachments(
    host.readOnly ? undefined : host.projectId,
    attachmentLimits,
    attachmentDraftKey,
  );
  const attachMenu = useContextMenuState();
  const pickerRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const folderRefsLocal = host.directoryRefs === 'local';

  useEffect(() => {
    setDragging(false);
  }, [host.conversationId, activeTab?.key]);

  const receiveFiles = useEventCallback((transfer: DataTransfer | null) => {
    if (!transfer) return false;
    const incoming = readAttachmentTransfer(transfer, {
      directories: host.directoryRefs !== undefined,
    });
    if (!incoming.handled) return false;
    if (host.readOnly) {
      attachments.reportError(
        tr('当前会话为只读，无法添加附件。', 'This conversation is read-only and cannot accept attachments.'),
      );
    } else if (composerDisabled) {
      attachments.reportError(
        tr('暂时无法添加附件，请先完成当前操作。', 'Finish the current operation before adding attachments.'),
      );
    } else if (incoming.error) {
      attachments.reportError(incoming.error);
    } else {
      if (incoming.files.length) attachments.add(incoming.files);
      if (incoming.directories?.length) {
        if (!folderRefsLocal) {
          attachments.reportError(
            tr(
              '这个项目在远程节点上，Agent 访问不到你电脑上的文件夹。',
              'This project runs on a remote node, so the Agent cannot reach folders on this computer.',
            ),
          );
        } else {
          const dropped = incoming.directories;
          void resolveDroppedDirectoryPaths(dropped).then((paths) => {
            if (paths?.length) attachments.addDirectories(paths);
            else
              attachments.reportError(
                paths === null
                  ? tr(
                      '这个窗口拿不到拖入文件夹的路径，请用 + → 添加文件夹。',
                      'This window cannot read the path of a dropped folder. Use + → Add folder.',
                    )
                  : tr(
                      '没有读到拖入文件夹的路径，请用 + → 添加文件夹。',
                      "Could not read the dropped folder's path. Use + → Add folder.",
                    ),
              );
          });
        }
      }
    }
    return true;
  });

  const pickFolder = useEventCallback(async () => {
    try {
      const selected = await read('system.select_file', { kind: 'directory' });
      if (selected?.path) attachments.addDirectories([selected.path]);
    } catch (failure) {
      const problem = toApiError(failure);
      if (problem.code !== 'CANCELLED') {
        attachments.reportError(
          tr('无法打开文件夹选择框：', 'Cannot open the folder picker: ') + problem.message,
        );
      }
    }
    requestAnimationFrame(() => inputRef.current?.focusEnd());
  });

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
    const attachFromActive = !override && activeTab?.key === `draft:${draft.id}`;
    if (attachFromActive && attachments.items.length > 0 && !attachments.ready) return false;
    const sentKeys = attachFromActive ? attachments.items.map((item) => item.key) : [];
    const sentIds = attachFromActive ? [...attachments.ids] : [];
    const sentArtifacts = attachFromActive ? [...attachments.artifacts] : [];
    const sentDirectories = attachFromActive ? [...attachments.directories] : [];
    const hasAttachedInput = sentIds.length > 0 || sentDirectories.length > 0;
    if (!override && !composerSegmentsHasContent(draft.segments) && !hasAttachedInput) return false;

    const isSingleLeadingQuote =
      quotes.length === 1 && draft.segments[0]?.type === 'quote';
    const quotedText = quotes.map((item) => item.text).join('\n\n');
    const rawQuestionText = override
      ? override
      : isSingleLeadingQuote
        ? plain || (hasAttachedInput ? '' : tr('请解释这段内容。', 'Please explain this excerpt.'))
        : quotes.length > 0
          ? formatComposerSegments(draft.segments)
          : plain;
    const questionText = appendDirectoryRefs(rawQuestionText, sentDirectories);
    if (!questionText && sentIds.length === 0) return false;

    setError(null);
    if (sentKeys.length) attachments.removeMany(sentKeys, { persist: false });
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
            ...(sentIds.length
              ? { attachments: sentIds.map((artifact_id) => ({ artifact_id })) }
              : {}),
          },
          tr('发送旁路提问', 'Send side question'),
          { project_id: host.projectId },
        );
        return sent.side_question;
      });
      if (!created) {
        if (sentArtifacts.length) attachments.restoreReady(sentArtifacts);
        if (sentDirectories.length) attachments.restoreDirectories(sentDirectories);
        return false;
      }
      if (hasAttachedInput) attachments.flushPersist();
      discardAttachmentDraft(
        host.projectId,
        sideQuestionAttachmentDraftKey(host.conversationId, `draft:${draft.id}`),
      );
      setOptimisticItems((previous) => [
        ...previous.filter((item) => item.id !== created.id),
        created,
      ]);
      setDrafts((previous) => previous.filter((item) => item.id !== draft.id));
      setSelectedKey(`sq:${created.id}`);
      list.reload();
      return true;
    } catch (caught) {
      if (sentArtifacts.length) attachments.restoreReady(sentArtifacts);
      if (sentDirectories.length) attachments.restoreDirectories(sentDirectories);
      setError(toApiError(caught, null, true));
      return false;
    }
  });

  const sendForPersisted = useEventCallback(async (record: SideQuestionRecord) => {
    if (host.readOnly || ACTIVE_STATUSES.has(record.status)) return false;
    const segments = followUpSegments[record.id] ?? [];
    const attachFromActive = activeTab?.key === `sq:${record.id}`;
    if (attachFromActive && attachments.items.length > 0 && !attachments.ready) return false;
    const sentKeys = attachFromActive ? attachments.items.map((item) => item.key) : [];
    const sentIds = attachFromActive ? [...attachments.ids] : [];
    const sentArtifacts = attachFromActive ? [...attachments.artifacts] : [];
    const sentDirectories = attachFromActive ? [...attachments.directories] : [];
    const hasAttachedInput = sentIds.length > 0 || sentDirectories.length > 0;
    if (!composerSegmentsHasContent(segments) && !hasAttachedInput) return false;
    const combined = appendDirectoryRefs(formatComposerSegments(segments), sentDirectories);
    if (!combined && sentIds.length === 0) return false;

    setError(null);
    if (sentKeys.length) attachments.removeMany(sentKeys, { persist: false });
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
            ...(sentIds.length
              ? { attachments: sentIds.map((artifact_id) => ({ artifact_id })) }
              : {}),
          },
          tr('发送旁路追问', 'Send side question follow-up'),
          { project_id: host.projectId },
        ),
      );
      if (!sent) {
        if (sentArtifacts.length) attachments.restoreReady(sentArtifacts);
        if (sentDirectories.length) attachments.restoreDirectories(sentDirectories);
        return false;
      }
      if (hasAttachedInput) attachments.flushPersist();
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
      if (sentArtifacts.length) attachments.restoreReady(sentArtifacts);
      if (sentDirectories.length) attachments.restoreDirectories(sentDirectories);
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
      discardAttachmentDraft(
        host.projectId,
        sideQuestionAttachmentDraftKey(host.conversationId, tab.key),
      );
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
      discardAttachmentDraft(
        host.projectId,
        sideQuestionAttachmentDraftKey(host.conversationId, tab.key),
      );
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

  const handleQuoteSelection = useEventCallback((capture: SelectionQuoteCapture) => {
    if (host.readOnly) return;
    const text = normalizeQuoteText(capture.text);
    if (!text) return;
    const quote: ComposerQuoteItem = {
      id: newId('quote'),
      text,
      ...(capture.turnId ? { sourceTurnId: capture.turnId } : {}),
      ...(capture.role ? { sourceRole: capture.role } : {}),
    };
    if (!activeTab) {
      createDraftTab({ quotedText: text, sourceRole: capture.role });
      return;
    }
    if (inputRef.current && !composerDisabled) {
      inputRef.current.insertQuote(quote);
      return;
    }
    const end = composerSegmentsLength(composerSegments);
    const inserted = insertQuoteIntoSegments(composerSegments, quote, { start: end, end });
    updateComposerSegments(inserted.segments);
    setFocusNonce((n) => n + 1);
  });

  const handleSideQuestionSelection = useEventCallback((capture: SelectionQuoteCapture) => {
    if (host.readOnly) return;
    const text = normalizeQuoteText(capture.text);
    if (!text) return;
    createDraftTab({ quotedText: text, sourceRole: capture.role });
  });

  /** The first question also shows the passage it was asked about. */
  const userTextOf = (turn: (typeof turns)[number], index: number) =>
    index === 0 && activePersisted?.quoted_text
      && !parseQuotedMessageSegments(turn.text).some((segment) => segment.type === 'quote')
      ? formatQuotedMessage([{ text: activePersisted.quoted_text }], turn.text)
      : turn.text;

  const transcriptMenu = useTranscriptMenu({
    selection: (log) => {
      const capture = host.readOnly ? undefined : captureMessageSelection(log)?.capture;
      return capture
        ? {
            onQuote: () => handleQuoteSelection(capture),
            onSideQuestion: () => handleSideQuestionSelection(capture),
          }
        : {};
    },
    message: (target) => {
      const turnId = target.closest<HTMLElement>('[data-turn-id]')?.dataset.turnId;
      const index = turns.findIndex((item) => item.id === turnId);
      const turn = turns[index];
      if (!turn || !activePersisted) return null;
      const user = target.closest('.msg-user-bubble')?.closest<HTMLElement>('.msg-user');
      if (user) {
        const text = userTextOf(turn, index);
        return {
          element: user,
          spec: messageMenu({
            title: tr('你的消息', 'Your message'),
            meta: clock(turn.created_at),
            text,
            onQuote: host.readOnly
              ? undefined
              : () => handleQuoteSelection({ text, turnId: turn.id, role: 'user' }),
          }),
        };
      }
      const reply =
        target.closest<HTMLElement>('.turn-timeline') ?? target.closest<HTMLElement>('.msg-agent');
      if (!reply) return null;
      const text = turn.assistant_text;
      return {
        element: reply,
        spec: messageMenu({
          title: tr('{0} 的回复', 'Reply from {0}', { 0: activePersisted.agent_name }),
          meta: clock(turn.created_at),
          text,
          copyLabel: tr('复制回复', 'Copy reply'),
          copied: tr('已复制回复', 'Reply copied'),
          onQuote:
            host.readOnly || ACTIVE_STATUSES.has(turn.status)
              ? undefined
              : () => handleQuoteSelection({ text, turnId: turn.id, role: 'assistant' }),
        }),
      };
    },
  });

  const parentReplyActions = useReplyActions();
  const replyActions = useMemo<ReplyActions | null>(
    () =>
      parentReplyActions && !host.readOnly
        ? { ...parentReplyActions, quote: (text: string) => handleQuoteSelection({ text }) }
        : parentReplyActions,
    [parentReplyActions, host.readOnly, handleQuoteSelection],
  );

  const submitCurrent = () => {
    if (submitting || host.readOnly) return;
    if (activeDraft) void sendForDraft(activeDraft);
    else if (activePersisted && !activeRunning) void sendForPersisted(activePersisted);
  };

  const hasAttachments = attachments.items.length > 0;
  const attachmentBlocked = hasAttachments && !attachments.ready;
  const canSend =
    !host.readOnly &&
    !submitting &&
    !activeRunning &&
    !attachmentBlocked &&
    (composerSegmentsHasContent(composerSegments) || hasAttachments);

  const canDropAttachments = !host.readOnly && !!activeTab;

  return (
    <div
      className="sq-pane"
      data-dragging={dragging ? '1' : '0'}
      aria-label={tr('旁路提问面板', 'Side questions panel')}
      onDragOver={(event) => {
        if (!canDropAttachments || isSplitDragTransfer(event.dataTransfer)) return;
        if (!acceptsAttachmentDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = composerDisabled ? 'none' : 'copy';
        setDragging(!composerDisabled);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        setDragging(false);
        if (!canDropAttachments || isSplitDragTransfer(event.dataTransfer)) return;
        if (receiveFiles(event.dataTransfer)) event.preventDefault();
      }}
    >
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

      <ReplyActionsContext.Provider value={replyActions}>
        <div ref={logRef} className="sq-log" onContextMenu={transcriptMenu.onContextMenu}>
          <ErrorNote error={list.error ?? messages.error ?? error ?? action.error} onRetry={reloadAll} />
          {activePersisted && turns.length > 0 ? (
            turns.map((turn, index) => {
              const running = ACTIVE_STATUSES.has(turn.status);
              const streaming = running && !turn.timing?.response_completed_at;
              const userText = userTextOf(turn, index);
              const stopNotice = extensionStopNotice(turn, host.projectId);
              const output =
                turn.assistant_output?.version === 1 ? turn.assistant_output : undefined;
              const turnAttachments = (turn as { attachments?: ChatAttachment[] }).attachments;
              return (
                <div key={turn.id} className="sq-turn" data-turn-id={turn.id}>
                <ChatMessage
                  role="user"
                  text={userText}
                  attachments={
                    turnAttachments?.length ? (
                      <MessageAttachments projectId={host.projectId} attachments={turnAttachments} />
                    ) : undefined
                  }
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
      </ReplyActionsContext.Provider>
      {transcriptMenu.element}
      <TextSelectionQuotePopover
        containerRef={logRef}
        enabled={!host.readOnly}
        onQuote={handleQuoteSelection}
        onSideQuestion={handleSideQuestionSelection}
      />

      {!host.readOnly && activeTab ? (
        <div className="sq-composer-wrap">
          <div className="sq-composer-box" data-dragging={dragging ? '1' : '0'}>
            <input
              ref={pickerRef}
              className="chat-attachment-input"
              type="file"
              multiple
              disabled={composerDisabled}
              aria-label={tr('选择附件', 'Choose attachments')}
              onChange={(event) => {
                attachments.add(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = '';
              }}
            />
            <PendingAttachments value={attachments} disabled={composerDisabled} />
            <div className="sq-composer-row">
              <button
                type="button"
                className="chat-attach-button sq-attach-btn"
                title={tr('添加图片、视频或文件', 'Add images, videos, or files')}
                aria-label={tr('添加附件', 'Add attachments')}
                aria-haspopup={host.directoryRefs !== undefined ? 'menu' : undefined}
                disabled={composerDisabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  if (host.directoryRefs === undefined) pickerRef.current?.click();
                  else openAttachMenu(attachMenu, event.currentTarget, {
                    folderRefsLocal,
                    onFiles: () => pickerRef.current?.click(),
                    onFolder: () => void pickFolder(),
                  });
                }}
              >
                <Icon name="plus" size={16} strokeWidth={1.6} />
              </button>
              {attachMenu.element}
              <InlineQuoteInput
                key={activeTab.key}
                ref={inputRef}
                className="sq-input"
                ariaLabel={tr('旁路提问输入框', 'Side question input')}
                disabled={composerDisabled}
                placeholder={
                  activePersisted
                    ? tr('继续在这个旁路中追问…', 'Ask a follow-up in this side question…')
                    : tr('针对引用或主对话提一个旁路问题…', 'Ask a side question…')
                }
                segments={composerSegments}
                onChange={updateComposerSegments}
                onPasteFiles={(data) => receiveFiles(data)}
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
