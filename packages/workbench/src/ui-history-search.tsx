import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { read, toApiError, type ApiError, type Data } from './lib-api.ts';
import { ago } from './lib-format.ts';
import { useRoute } from './lib-hooks.ts';
import { getLocale, t, useLocale } from './lib-i18n.ts';
import { requestHistoryJump } from './lib-store.ts';
import { Icon } from './ui-icons.tsx';
import { Button, Dialog, ErrorNote, Loading, Notice } from './ui-kit.tsx';

export interface HistorySearchDialogProps {
  open: boolean;
  onClose: () => void;
  projectId: string | null;
}

type HistorySearchHit = Data<'history.search'>['hits'][number];
type HistorySourceKind = HistorySearchHit['source_kind'];
type HistoryDocument = Data<'history.get'>;
type HistoryFilterKey = 'all' | HistorySourceKind;

const PAGE_SIZE = 20;
const DEBOUNCE_MS = 180;
const MAX_QUERY_LENGTH = 400;

function sourceKindLabel(kind: HistorySourceKind): string {
  switch (kind) {
    case 'conversation_turn':
      return t('对话', 'Chat');
    case 'swarm_board':
      return t('Swarm', 'Swarm');
    case 'swarm_decision':
      return t('决定', 'Decision');
  }
}

function formatFullTime(iso: string | null | undefined): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString(getLocale());
  } catch {
    return date.toLocaleString();
  }
}

/** Safely splits `[[...]]` highlight markers into `<mark>` React nodes without raw HTML injection. */
function renderHighlightedSnippet(snippet: string): ReactNode {
  if (!snippet) return null;
  const nodes: ReactNode[] = [];
  const pattern = /\[\[([\s\S]*?)\]\]/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(snippet)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(snippet.slice(lastIndex, match.index));
    }
    const inner = match[1] ?? '';
    if (inner.length > 0) {
      nodes.push(<mark key={key++}>{inner}</mark>);
    } else {
      nodes.push(match[0]);
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < snippet.length) {
    nodes.push(snippet.slice(lastIndex));
  }
  return nodes;
}

function isImeComposing(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export function HistorySearchDialog({ open, onClose, projectId }: HistorySearchDialogProps) {
  useLocale();
  const [, go] = useRoute();
  const inputId = useId();
  const archivedId = useId();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<HistoryFilterKey>('all');
  const [includeArchived, setIncludeArchived] = useState(true);
  const [hits, setHits] = useState<HistorySearchHit[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchNonce, setSearchNonce] = useState(0);

  const [previewHit, setPreviewHit] = useState<HistorySearchHit | null>(null);
  const [previewDoc, setPreviewDoc] = useState<HistoryDocument | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewLoadingMore, setPreviewLoadingMore] = useState(false);
  const [previewError, setPreviewError] = useState<ApiError | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const hitRowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const scrollOnActiveRef = useRef(false);

  const searchRequestIdRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const previewRequestIdRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);

  const trimmedQuery = query.trim().slice(0, MAX_QUERY_LENGTH);
  const kinds = useMemo<HistorySourceKind[] | undefined>(
    () => (filter === 'all' ? undefined : [filter]),
    [filter],
  );

  const filterOptions: Array<{ key: HistoryFilterKey; label: string }> = [
    { key: 'all', label: t('全部', 'All') },
    { key: 'conversation_turn', label: t('对话', 'Chats') },
    { key: 'swarm_board', label: t('Swarm 公告板', 'Swarm Board') },
    { key: 'swarm_decision', label: t('Swarm 决定', 'Swarm Decisions') },
  ];

  const closePreview = useCallback(() => {
    previewRequestIdRef.current += 1;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setPreviewHit(null);
    setPreviewDoc(null);
    setPreviewLoading(false);
    setPreviewLoadingMore(false);
    setPreviewError(null);
  }, []);

  // Auto-focus the search input when opened; abort in-flight work and clear preview on close.
  useEffect(() => {
    if (!open) {
      searchRequestIdRef.current += 1;
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
      closePreview();
      return;
    }
    if (!projectId) return;
    const focusInput = () => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (el.value.length > 0) el.select();
    };
    focusInput();
    const raf = requestAnimationFrame(focusInput);
    return () => cancelAnimationFrame(raf);
  }, [open, projectId, closePreview]);

  // Reset inline preview whenever project switches.
  useEffect(() => {
    closePreview();
  }, [projectId, closePreview]);

  // Abort everything on unmount.
  useEffect(() => {
    return () => {
      searchRequestIdRef.current += 1;
      searchAbortRef.current?.abort();
      previewRequestIdRef.current += 1;
      previewAbortRef.current?.abort();
    };
  }, []);

  // Debounced cross-session / cross-Swarm search with monotonic request ID cancellation.
  useEffect(() => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    searchRequestIdRef.current += 1;

    if (!open || !projectId || trimmedQuery.length === 0) {
      setHits([]);
      setNextOffset(null);
      setLoading(false);
      setLoadingMore(false);
      setHasSearched(false);
      setError(null);
      setActiveIndex(0);
      return;
    }

    setLoading(true);
    setLoadingMore(false);
    setError(null);

    const reqId = ++searchRequestIdRef.current;
    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      searchAbortRef.current = controller;
      void read(
        'history.search',
        {
          project_id: projectId,
          query: trimmedQuery,
          ...(kinds ? { kinds } : {}),
          include_archived: includeArchived,
          limit: PAGE_SIZE,
          offset: 0,
        },
        controller.signal,
      ).then(
        (result) => {
          if (reqId !== searchRequestIdRef.current || controller.signal.aborted) return;
          setHits(result.hits);
          setNextOffset(result.next_offset);
          setLoading(false);
          setHasSearched(true);
          setError(null);
          setActiveIndex(0);
        },
        (err) => {
          if (reqId !== searchRequestIdRef.current || controller.signal.aborted) return;
          const apiErr = toApiError(err);
          if (apiErr.code === 'ABORTED') return;
          setError(apiErr);
          setLoading(false);
          setHasSearched(true);
        },
      );
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      searchRequestIdRef.current += 1;
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
    };
  }, [open, projectId, trimmedQuery, kinds, includeArchived, searchNonce]);

  // Keep hit element refs trimmed and scroll keyboard-selected hit into view.
  useEffect(() => {
    hitRowRefs.current.length = hits.length;
  }, [hits.length]);

  useEffect(() => {
    if (!scrollOnActiveRef.current) return;
    scrollOnActiveRef.current = false;
    hitRowRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const handleLoadMore = useCallback(() => {
    if (!projectId || !trimmedQuery || nextOffset === null || loading || loadingMore) return;
    searchAbortRef.current?.abort();
    const reqId = ++searchRequestIdRef.current;
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setLoadingMore(true);
    setError(null);

    void read(
      'history.search',
      {
        project_id: projectId,
        query: trimmedQuery,
        ...(kinds ? { kinds } : {}),
        include_archived: includeArchived,
        limit: PAGE_SIZE,
        offset: nextOffset,
      },
      controller.signal,
    ).then(
      (result) => {
        if (reqId !== searchRequestIdRef.current || controller.signal.aborted) return;
        setHits((previous) => {
          const seen = new Set(previous.map((item) => item.doc_id));
          const next = [...previous];
          for (const item of result.hits) {
            if (!seen.has(item.doc_id)) {
              seen.add(item.doc_id);
              next.push(item);
            }
          }
          return next;
        });
        setNextOffset(result.next_offset);
        setLoadingMore(false);
      },
      (err) => {
        if (reqId !== searchRequestIdRef.current || controller.signal.aborted) return;
        const apiErr = toApiError(err);
        if (apiErr.code === 'ABORTED') return;
        setError(apiErr);
        setLoadingMore(false);
      },
    );
  }, [projectId, trimmedQuery, nextOffset, loading, loadingMore, kinds, includeArchived]);

  const openPreview = useCallback(
    (hit: HistorySearchHit) => {
      if (!projectId) return;
      previewAbortRef.current?.abort();
      const reqId = ++previewRequestIdRef.current;
      const controller = new AbortController();
      previewAbortRef.current = controller;

      setPreviewHit(hit);
      setPreviewDoc(null);
      setPreviewLoading(true);
      setPreviewLoadingMore(false);
      setPreviewError(null);

      void read(
        'history.get',
        {
          project_id: projectId,
          doc_id: hit.doc_id,
        },
        controller.signal,
      ).then(
        (doc) => {
          if (reqId !== previewRequestIdRef.current || controller.signal.aborted) return;
          setPreviewDoc(doc);
          setPreviewLoading(false);
        },
        (err) => {
          if (reqId !== previewRequestIdRef.current || controller.signal.aborted) return;
          const apiErr = toApiError(err);
          if (apiErr.code === 'ABORTED') return;
          setPreviewError(apiErr);
          setPreviewLoading(false);
        },
      );
    },
    [projectId],
  );

  const loadMorePreview = useCallback(() => {
    if (!projectId || !previewHit || !previewDoc || previewDoc.next_offset === null || previewLoadingMore) {
      return;
    }
    previewAbortRef.current?.abort();
    const reqId = ++previewRequestIdRef.current;
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewLoadingMore(true);
    setPreviewError(null);

    void read(
      'history.get',
      {
        project_id: projectId,
        doc_id: previewHit.doc_id,
        offset: previewDoc.next_offset,
      },
      controller.signal,
    ).then(
      (chunk) => {
        if (reqId !== previewRequestIdRef.current || controller.signal.aborted) return;
        setPreviewDoc((previous) =>
          previous && previous.doc_id === chunk.doc_id
            ? {
                ...chunk,
                text: previous.text + chunk.text,
              }
            : chunk,
        );
        setPreviewLoadingMore(false);
      },
      (err) => {
        if (reqId !== previewRequestIdRef.current || controller.signal.aborted) return;
        const apiErr = toApiError(err);
        if (apiErr.code === 'ABORTED') return;
        setPreviewError(apiErr);
        setPreviewLoadingMore(false);
      },
    );
  }, [projectId, previewHit, previewDoc, previewLoadingMore]);

  const navigateToConversation = useCallback(
    (target: {
      conversation_id: string;
      turn_id: string | null;
      swarm_id: string | null;
      board_seq: number | null;
    }) => {
      if (!projectId) return;
      requestHistoryJump({
        projectId,
        conversationId: target.conversation_id,
        turnId: target.turn_id,
        swarmId: target.swarm_id,
        boardSeq: target.board_seq,
      });
      go({ project: projectId, view: 'sessions', item: target.conversation_id });
      onClose();
    },
    [projectId, go, onClose],
  );

  const handleSelectHit = useCallback(
    (hit: HistorySearchHit) => {
      if (!projectId) return;
      if (hit.conversation_id) {
        navigateToConversation({
          conversation_id: hit.conversation_id,
          turn_id: hit.turn_id,
          swarm_id: hit.swarm_id,
          board_seq: hit.board_seq,
        });
        return;
      }
      openPreview(hit);
    },
    [projectId, navigateToConversation, openPreview],
  );

  const safeActiveIndex = hits.length > 0 ? Math.min(activeIndex, hits.length - 1) : -1;

  const handleContainerKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (isImeComposing(event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown') {
        if (hits.length === 0) return;
        event.preventDefault();
        scrollOnActiveRef.current = true;
        setActiveIndex((prev) => Math.min(prev + 1, hits.length - 1));
        return;
      }
      if (event.key === 'ArrowUp') {
        if (hits.length === 0) return;
        event.preventDefault();
        scrollOnActiveRef.current = true;
        setActiveIndex((prev) => Math.max(prev - 1, 0));
      }
    },
    [hits.length, onClose],
  );

  const handleInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (isImeComposing(event)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (safeActiveIndex >= 0 && hits[safeActiveIndex]) {
          handleSelectHit(hits[safeActiveIndex]);
        }
      }
    },
    [safeActiveIndex, hits, handleSelectHit],
  );

  const previewConversationId = previewDoc?.conversation_id ?? previewHit?.conversation_id ?? null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      lockMinHeight
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="search" size={18} />
          <span>{t('搜索历史记录', 'Search history')}</span>
        </span>
      }
      description={t(
        '跨会话与 Swarm 检索历史对话、公告板讨论及决定。',
        'Search conversations, Swarm board posts, and Swarm decisions across this project.',
      )}
      footer={
        <div className="row" style={{ width: '100%', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span className="muted" style={{ fontSize: 12 }}>
            {t('↑/↓ 选择 · Enter 跳转 · Esc 关闭', '↑/↓ navigate · Enter open · Esc close')}
          </span>
          <Button variant="quiet" onClick={onClose}>
            {t('关闭', 'Close')}
          </Button>
        </div>
      }
    >
      <div className="history-search-dialog-body" onKeyDown={handleContainerKeyDown}>
        {!projectId ? (
          <Notice tone="muted" title={t('请先选择一个项目', 'Select a project first')}>
            {t(
              '历史搜索仅在已打开项目的范围内检索会话、Swarm 公告板和 Swarm 决定。',
              'History search queries conversations, Swarm board posts, and Swarm decisions within a selected project.',
            )}
          </Notice>
        ) : (
          <>
            <div className="history-search-controls">
              <label htmlFor={inputId} className="sr">
                {t('搜索关键词', 'Search keywords')}
              </label>
              <input
                ref={inputRef}
                id={inputId}
                type="search"
                className="history-search-input"
                value={query}
                maxLength={MAX_QUERY_LENGTH}
                placeholder={t(
                  '输入关键词搜索历史会话、Swarm 讨论或决定…',
                  'Search past chats, Swarm board posts, or decisions…',
                )}
                aria-label={t('搜索历史记录', 'Search history')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleInputKeyDown}
              />
              {query.length > 0 ? (
                <Button
                  variant="quiet"
                  small
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                >
                  {t('清空', 'Clear')}
                </Button>
              ) : null}
            </div>

            <div
              className="history-search-filters"
              role="group"
              aria-label={t('按来源筛选', 'Filter by source')}
            >
              {filterOptions.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className="history-filter-chip"
                  data-active={filter === option.key ? 'true' : 'false'}
                  aria-pressed={filter === option.key}
                  onClick={() => setFilter(option.key)}
                >
                  {option.label}
                </button>
              ))}
              <label
                htmlFor={archivedId}
                className="row"
                style={{
                  marginLeft: 'auto',
                  gap: 6,
                  fontSize: 12,
                  color: 'var(--ink-2, #57534e)',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  id={archivedId}
                  type="checkbox"
                  checked={includeArchived}
                  onChange={(event) => setIncludeArchived(event.target.checked)}
                />
                <span>{t('包含已归档', 'Include archived')}</span>
              </label>
            </div>

            {error ? (
              <ErrorNote
                error={error}
                onRetry={() => setSearchNonce((n) => n + 1)}
                onDismiss={() => setError(null)}
              />
            ) : null}

            {trimmedQuery.length === 0 ? (
              <div className="muted" style={{ padding: '24px 8px', textAlign: 'center', fontSize: 13 }}>
                {t(
                  '输入关键词开始搜索，支持按对话、Swarm 公告板与 Swarm 决定筛选。',
                  'Enter keywords to search across chats, Swarm board posts, and Swarm decisions.',
                )}
              </div>
            ) : loading && hits.length === 0 ? (
              <Loading label={t('正在搜索历史记录', 'Searching history')} />
            ) : !loading && !error && hasSearched && hits.length === 0 ? (
              <Notice tone="muted" title={t('未找到匹配的历史记录', 'No matching history records')}>
                {includeArchived
                  ? t('请尝试更换关键词或切换筛选范围。', 'Try different keywords or broaden the filter.')
                  : t(
                      '未在当前范围找到结果，可尝试勾选「包含已归档」。',
                      'No results in active records. Try enabling "Include archived".',
                    )}
              </Notice>
            ) : (
              <>
                <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                  <span className="muted">
                    {nextOffset !== null
                      ? t('已显示 {count}+ 条匹配结果', 'Showing {count}+ matches', { count: hits.length })
                      : t('共 {count} 条匹配结果', '{count} matches', { count: hits.length })}
                  </span>
                  {loading ? (
                    <span className="muted">{t('正在更新…', 'Updating…')}</span>
                  ) : null}
                </div>

                <div
                  className="history-search-results"
                  role="listbox"
                  aria-label={t('搜索结果', 'Search results')}
                  style={previewHit ? { maxHeight: '24vh' } : undefined}
                >
                  {hits.map((hit, index) => {
                    const isActive = index === safeActiveIndex;
                    const isPreviewed = previewHit?.doc_id === hit.doc_id;
                    const fullTime = formatFullTime(hit.created_at);
                    return (
                      <div
                        key={hit.doc_id}
                        ref={(node) => {
                          hitRowRefs.current[index] = node;
                        }}
                        role="option"
                        aria-selected={isActive}
                        className="row"
                        style={{ alignItems: 'stretch', gap: 6 }}
                        onMouseEnter={() => setActiveIndex(index)}
                      >
                        <button
                          type="button"
                          className="history-hit"
                          data-active={isActive ? 'true' : 'false'}
                          style={{
                            flex: '1 1 auto',
                            minWidth: 0,
                            ...(isActive
                              ? {
                                  borderColor: 'var(--persimmon, #c96442)',
                                  background: 'var(--persimmon-tint, rgba(201, 100, 66, 0.06))',
                                }
                              : null),
                          }}
                          onClick={() => handleSelectHit(hit)}
                        >
                          <div className="history-hit-head">
                            <span className="history-hit-kind">{sourceKindLabel(hit.source_kind)}</span>
                            <span className="history-hit-title" title={hit.title}>
                              {hit.title || t('未命名记录', 'Untitled record')}
                            </span>
                            {hit.author ? (
                              <span className="muted" style={{ flexShrink: 0 }}>
                                {hit.author}
                              </span>
                            ) : null}
                            {hit.archived ? (
                              <span className="history-hit-kind" style={{ flexShrink: 0 }}>
                                {t('已归档', 'Archived')}
                              </span>
                            ) : null}
                            <time dateTime={hit.created_at} title={fullTime} style={{ flexShrink: 0 }}>
                              {ago(hit.created_at)}
                            </time>
                          </div>
                          {hit.snippet ? (
                            <div className="history-hit-snippet">
                              {renderHighlightedSnippet(hit.snippet)}
                            </div>
                          ) : null}
                        </button>
                        <Button
                          variant="quiet"
                          small
                          icon="eye"
                          aria-pressed={isPreviewed}
                          title={t('预览完整记录', 'Preview full record')}
                          style={{ alignSelf: 'center', flexShrink: 0 }}
                          onClick={() => {
                            if (isPreviewed) {
                              closePreview();
                            } else {
                              openPreview(hit);
                            }
                          }}
                        >
                          {t('预览', 'Preview')}
                        </Button>
                      </div>
                    );
                  })}

                  {nextOffset !== null ? (
                    <div className="row" style={{ justifyContent: 'center', paddingTop: 4 }}>
                      <Button small busy={loadingMore} onClick={handleLoadMore}>
                        {t('加载更多', 'Load more')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </>
            )}

            {previewHit ? (
              <section
                aria-label={t('只读历史预览', 'Read-only history preview')}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: 12,
                  border: '1px solid var(--line-2, rgba(0, 0, 0, 0.14))',
                  borderRadius: 'var(--r-m, 8px)',
                  background: 'var(--paper-2, #faf9f7)',
                }}
              >
                <div className="row wrap-row" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <div className="history-hit-head" style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <span className="history-hit-kind">
                      {sourceKindLabel(previewDoc?.source_kind ?? previewHit.source_kind)}
                    </span>
                    <span className="history-hit-title" title={previewDoc?.title ?? previewHit.title}>
                      {previewDoc?.title || previewHit.title || t('未命名记录', 'Untitled record')}
                    </span>
                    {(previewDoc?.author ?? previewHit.author) ? (
                      <span className="muted" style={{ flexShrink: 0 }}>
                        {previewDoc?.author ?? previewHit.author}
                      </span>
                    ) : null}
                    {(previewDoc?.archived ?? previewHit.archived) ? (
                      <span className="history-hit-kind" style={{ flexShrink: 0 }}>
                        {t('已归档', 'Archived')}
                      </span>
                    ) : null}
                    <time
                      dateTime={previewDoc?.created_at ?? previewHit.created_at}
                      title={formatFullTime(previewDoc?.created_at ?? previewHit.created_at)}
                      style={{ flexShrink: 0 }}
                    >
                      {ago(previewDoc?.created_at ?? previewHit.created_at)}
                    </time>
                  </div>
                  <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                    {previewConversationId ? (
                      <Button
                        variant="primary"
                        small
                        onClick={() =>
                          navigateToConversation({
                            conversation_id: previewConversationId,
                            turn_id: previewDoc?.turn_id ?? previewHit.turn_id,
                            swarm_id: previewDoc?.swarm_id ?? previewHit.swarm_id,
                            board_seq: previewDoc?.board_seq ?? previewHit.board_seq,
                          })
                        }
                      >
                        {t('前往会话', 'Open in chat')}
                      </Button>
                    ) : null}
                    <Button variant="quiet" small onClick={closePreview}>
                      {t('收起预览', 'Close preview')}
                    </Button>
                  </div>
                </div>

                {previewLoading ? (
                  <Loading label={t('正在加载历史记录', 'Loading history record')} />
                ) : previewError ? (
                  <ErrorNote
                    error={previewError}
                    onRetry={() => openPreview(previewHit)}
                    onDismiss={() => setPreviewError(null)}
                  />
                ) : previewDoc ? (
                  <>
                    <div className="row wrap-row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                      <span className="muted">
                        {t(
                          '只读历史快照，请结合当前代码核对。',
                          'Read-only historical snapshot — verify against current code.',
                        )}
                      </span>
                      {previewDoc.total_chars > 0 ? (
                        <span className="mono muted">
                          {t('{loaded} / {total} 字符', '{loaded} / {total} chars', {
                            loaded: previewDoc.text.length,
                            total: previewDoc.total_chars,
                          })}
                        </span>
                      ) : null}
                    </div>
                    <div
                      style={{
                        maxHeight: '26vh',
                        overflowY: 'auto',
                        padding: '10px 12px',
                        borderRadius: 'var(--r-s, 6px)',
                        border: '1px solid var(--line, rgba(0, 0, 0, 0.08))',
                        background: 'var(--paper, #fff)',
                        color: 'var(--ink, #1c1b18)',
                        fontSize: 13,
                        lineHeight: 1.5,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                      }}
                    >
                      {previewDoc.text || t('（无文本内容）', '(No text content)')}
                    </div>
                    {previewDoc.next_offset !== null ? (
                      <div className="row" style={{ justifyContent: 'center' }}>
                        <Button small busy={previewLoadingMore} onClick={loadMorePreview}>
                          {t('加载更多内容', 'Load more content')}
                        </Button>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </section>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
