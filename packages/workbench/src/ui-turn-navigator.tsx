import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  buildTurnNavRailSlots,
  formatTurnNavBarHeading,
  formatTurnNavShortTime,
  formatTurnNavTimestamp,
  resolveActiveTurnId,
  type TurnNavItem,
  type TurnOffsetSample,
} from './lib-turn-navigator.ts';
import './styles-turn-navigator.css';

const CLOSE_GRACE_MS = 140;
const JUMP_LOCK_MS = 550;
const HIGHLIGHT_MS = 1400;
const EARLIER_TARGET = '__earlier__';

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Tracks which turn in a scrollable conversation container is currently in view.
 * Reads DOM bounds at most once per animation frame, short-circuits at scroll edges,
 * and skips listeners altogether when fewer than 2 turns exist.
 */
export function useTurnNavActiveId(options: {
  containerRef: RefObject<HTMLElement | null>;
  paneRef?: RefObject<HTMLElement | null>;
  items: readonly TurnNavItem[];
  resolveElement: (container: HTMLElement, id: string) => HTMLElement | null;
  scopeKey: string;
  mounted?: boolean;
}): {
  activeId: string | null;
  lockActive: (id: string) => void;
} {
  const { containerRef, paneRef, items, resolveElement, scopeKey, mounted = true } = options;
  const fallbackId = items.at(-1)?.id ?? null;
  const [tracked, setTracked] = useState<{ scopeKey: string; id: string | null }>({
    scopeKey,
    id: fallbackId,
  });
  const lockRef = useRef<{ id: string; until: number } | null>(null);
  const headInsetRef = useRef(0);
  const itemsRef = useRef(items);
  const resolveRef = useRef(resolveElement);
  const scopeKeyRef = useRef(scopeKey);

  useEffect(() => {
    itemsRef.current = items;
    resolveRef.current = resolveElement;
    scopeKeyRef.current = scopeKey;
  }, [items, resolveElement, scopeKey]);

  const lockActive = useCallback((id: string) => {
    lockRef.current = { id, until: Date.now() + JUMP_LOCK_MS };
    setTracked({ scopeKey: scopeKeyRef.current, id });
  }, []);

  const itemIdsKey = useMemo(() => items.map((item) => item.id).join('\n'), [items]);
  const hasMultiple = items.length >= 2;

  useEffect(() => {
    lockRef.current = null;
  }, [scopeKey]);

  useEffect(() => {
    if (!mounted || !hasMultiple) return;
    const container = containerRef.current;
    if (!container) return;

    const readHeadInset = () => {
      const source = paneRef?.current ?? container.parentElement;
      if (!source) {
        headInsetRef.current = 0;
        return;
      }
      const raw = getComputedStyle(source).getPropertyValue('--chat-head-h').trim();
      const parsed = Number.parseFloat(raw);
      headInsetRef.current = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    };

    let rafId = 0;
    const compute = () => {
      rafId = 0;
      const currentItems = itemsRef.current;
      if (currentItems.length === 0) {
        setTracked((prev) =>
          prev.scopeKey === scopeKey && prev.id === null ? prev : { scopeKey, id: null },
        );
        return;
      }
      const lock = lockRef.current;
      if (lock && Date.now() < lock.until && currentItems.some((item) => item.id === lock.id)) {
        return;
      }
      lockRef.current = null;

      const { scrollTop, scrollHeight, clientHeight } = container;
      if (clientHeight <= 0) return;

      // Fast edge checks avoid reading child element rects when pinned to top or bottom.
      if (scrollHeight <= clientHeight + 4 || scrollHeight - scrollTop - clientHeight <= 4) {
        const lastId = currentItems[currentItems.length - 1]!.id;
        setTracked((prev) =>
          prev.scopeKey === scopeKey && prev.id === lastId ? prev : { scopeKey, id: lastId },
        );
        return;
      }
      if (scrollTop <= 4) {
        const firstId = currentItems[0]!.id;
        setTracked((prev) =>
          prev.scopeKey === scopeKey && prev.id === firstId ? prev : { scopeKey, id: firstId },
        );
        return;
      }

      const containerTop = container.getBoundingClientRect().top;
      const samples: TurnOffsetSample[] = [];
      for (const item of currentItems) {
        const el = resolveRef.current(container, item.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        samples.push({
          id: item.id,
          top: rect.top - containerTop,
          bottom: rect.bottom - containerTop,
        });
      }
      const nextId = resolveActiveTurnId({
        samples,
        scrollTop,
        scrollHeight,
        clientHeight,
        headInset: headInsetRef.current,
      });
      setTracked((prev) =>
        prev.scopeKey === scopeKey && prev.id === nextId ? prev : { scopeKey, id: nextId },
      );
    };

    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(compute);
    };

    const clearLock = () => {
      lockRef.current = null;
    };

    readHeadInset();
    schedule();

    container.addEventListener('scroll', schedule, { passive: true });
    container.addEventListener('wheel', clearLock, { passive: true });
    container.addEventListener('pointerdown', clearLock, { passive: true });
    container.addEventListener('touchstart', clearLock, { passive: true });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            readHeadInset();
            schedule();
          })
        : null;
    resizeObserver?.observe(container);
    if (paneRef?.current) resizeObserver?.observe(paneRef.current);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      container.removeEventListener('scroll', schedule);
      container.removeEventListener('wheel', clearLock);
      container.removeEventListener('pointerdown', clearLock);
      container.removeEventListener('touchstart', clearLock);
      resizeObserver?.disconnect();
    };
  }, [containerRef, paneRef, itemIdsKey, hasMultiple, scopeKey, mounted]);

  const activeId =
    tracked.scopeKey === scopeKey && tracked.id && items.some((item) => item.id === tracked.id)
      ? tracked.id
      : fallbackId;

  return { activeId, lockActive };
}

/**
 * Scrolls a turn element cleanly into view inside `container`, flashes a subtle highlight,
 * and corrects once after `content-visibility: auto` height expansion if needed.
 */
export function scrollTurnIntoView(options: {
  container: HTMLElement;
  target: HTMLElement;
  headInset?: number;
  highlightCleanupRef: { current: (() => void) | null };
}): void {
  const { container, target, headInset = 0, highlightCleanupRef } = options;
  highlightCleanupRef.current?.();
  highlightCleanupRef.current = null;

  const reduced = prefersReducedMotion();
  const behavior: ScrollBehavior = reduced ? 'auto' : 'smooth';
  target.scrollIntoView({ block: 'start', behavior });

  // Flash highlight on the target turn.
  target.classList.remove('turn-nav-highlight');
  void target.offsetWidth;
  target.classList.add('turn-nav-highlight');

  let userInteracted = false;
  const markInteracted = () => {
    userInteracted = true;
  };
  container.addEventListener('wheel', markInteracted, { passive: true, once: true });
  container.addEventListener('pointerdown', markInteracted, { passive: true, once: true });
  container.addEventListener('touchstart', markInteracted, { passive: true, once: true });

  // Correct once if offscreen `content-visibility: auto` turns expanded during the jump.
  let settled = false;
  const settleCheck = () => {
    if (settled) return;
    settled = true;
    container.removeEventListener('scrollend', settleCheck);
    if (userInteracted || !target.isConnected || !container.isConnected) return;
    const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceToBottom <= 2) return;
    const relTop = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const desiredTop = headInset + 12;
    if (Math.abs(relTop - desiredTop) > 48) {
      target.scrollIntoView({ block: 'start', behavior: 'auto' });
    }
  };
  container.addEventListener('scrollend', settleCheck, { once: true });
  const settleTimer = window.setTimeout(settleCheck, reduced ? 80 : 520);

  const highlightTimer = window.setTimeout(() => {
    target.classList.remove('turn-nav-highlight');
  }, HIGHLIGHT_MS);

  highlightCleanupRef.current = () => {
    window.clearTimeout(settleTimer);
    window.clearTimeout(highlightTimer);
    container.removeEventListener('scrollend', settleCheck);
    container.removeEventListener('wheel', markInteracted);
    container.removeEventListener('pointerdown', markInteracted);
    container.removeEventListener('touchstart', markInteracted);
    target.classList.remove('turn-nav-highlight');
  };
}

export interface TurnNavigatorProps {
  items: readonly TurnNavItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  hasEarlier?: boolean;
  loadingEarlier?: boolean;
  onLoadEarlier?: () => void;
  className?: string;
}

export const TurnNavigator = memo(function TurnNavigator({
  items,
  activeId,
  onSelect,
  hasEarlier = false,
  loadingEarlier = false,
  onLoadEarlier,
  className,
}: TurnNavigatorProps) {
  const locale = useLocale();
  const [peekId, setPeekId] = useState<string | null>(null);
  const [cardState, setCardState] = useState<{ top: number | null; glide: boolean }>({
    top: null,
    glide: false,
  });
  const rootRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const barListRef = useRef<HTMLDivElement>(null);
  const slotButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const prevPeekIdRef = useRef<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const touchTapRef = useRef(false);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearCloseTimer();
    setPeekId(null);
    setCardState({ top: null, glide: false });
  }, [clearCloseTimer]);

  const showPeek = useCallback(
    (id: string) => {
      clearCloseTimer();
      setPeekId(id);
    },
    [clearCloseTimer],
  );

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setPeekId(null);
      setCardState({ top: null, glide: false });
    }, CLOSE_GRACE_MS);
  }, [clearCloseTimer]);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  const { slots } = useMemo(
    () => buildTurnNavRailSlots(items, activeId),
    [items, activeId],
  );

  const visible = items.length >= 2 || (items.length >= 1 && hasEarlier);
  const isEarlierPeek = peekId === EARLIER_TARGET && hasEarlier && Boolean(onLoadEarlier);
  const peekSlot =
    peekId && peekId !== EARLIER_TARGET ? (slots.find((slot) => slot.id === peekId) ?? null) : null;
  const effectivePeekId = isEarlierPeek ? EARLIER_TARGET : (peekSlot?.id ?? null);

  // Dismiss on outside pointerdown or global Escape (even when opened purely by hover).
  useEffect(() => {
    if (!effectivePeekId) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      dismiss();
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      dismiss();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onEscape);
    };
  }, [effectivePeekId, dismiss]);

  // If a merged bar contains the active turn, scroll that row into view when its card opens.
  useEffect(() => {
    if (peekSlot?.kind !== 'bar' || !activeId) return;
    const list = barListRef.current;
    if (!list) return;
    const safeId = activeId.replace(/["\\]/g, '\\$&');
    const activeRow = list.querySelector<HTMLElement>(`[data-turn-nav-bar-row="${safeId}"]`);
    activeRow?.scrollIntoView({ block: 'nearest' });
  }, [peekSlot, activeId]);

  // Align the floating card vertically with the peeked slot before paint: snap cleanly on fresh open,
  // then glide smoothly when sweeping across slots.
  const peekSignature =
    peekSlot?.kind === 'dot'
      ? `${peekSlot.item.preview}\n${peekSlot.item.replyPreview ?? ''}`
      : peekSlot?.kind === 'bar'
        ? `bar:${peekSlot.items.length}`
        : isEarlierPeek
          ? `earlier:${loadingEarlier ? '1' : '0'}`
          : '';

  useLayoutEffect(() => {
    const wasOpen = prevPeekIdRef.current !== null;
    prevPeekIdRef.current = effectivePeekId;
    if (!effectivePeekId) return;
    const shell = shellRef.current;
    const trigger = slotButtonsRef.current.get(effectivePeekId);
    const card = cardRef.current;
    if (!shell || !trigger || !card) return;
    const shellRect = shell.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const cardHeight = card.offsetHeight;
    const triggerCenterY = triggerRect.top - shellRect.top + triggerRect.height / 2;
    const pad = 8;
    const maxTop = Math.max(pad, shellRect.height - cardHeight - pad);
    const desired = Math.round(triggerCenterY - cardHeight / 2);
    const nextTop = Math.max(pad, Math.min(maxTop, desired));
    setCardState((prev) =>
      prev.top === nextTop && prev.glide === wasOpen ? prev : { top: nextTop, glide: wasOpen },
    );
  }, [effectivePeekId, peekSignature]);

  if (!visible) return null;

  const focusableSlotId =
    slots.find((slot) => slot.active)?.id ?? slots[slots.length - 1]?.id ?? null;

  const handleSelect = (id: string) => {
    dismiss();
    if (
      document.activeElement instanceof HTMLElement &&
      rootRef.current?.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
    onSelect(id);
  };

  const handleLoadEarlier = () => {
    if (!onLoadEarlier || loadingEarlier) return;
    dismiss();
    onLoadEarlier();
  };

  const handleShellPointerEnter = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') return;
    clearCloseTimer();
  };

  const handleShellPointerLeave = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') return;
    scheduleClose();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      if (!effectivePeekId) return;
      event.preventDefault();
      dismiss();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

    // If keyboard focus is inside a bar card's turn list, arrow through its rows.
    const activeEl = document.activeElement as HTMLElement | null;
    if (barListRef.current && activeEl && barListRef.current.contains(activeEl)) {
      const rows = [...barListRef.current.querySelectorAll<HTMLButtonElement>('.turn-nav-bar-row')];
      const rowIndex = rows.indexOf(activeEl as HTMLButtonElement);
      if (rowIndex >= 0) {
        event.preventDefault();
        const nextRow =
          event.key === 'ArrowDown'
            ? Math.min(rows.length - 1, rowIndex + 1)
            : Math.max(0, rowIndex - 1);
        rows[nextRow]?.focus();
        return;
      }
    }

    const orderedIds = [
      ...(hasEarlier && onLoadEarlier ? [EARLIER_TARGET] : []),
      ...slots.map((slot) => slot.id),
    ];
    if (orderedIds.length === 0) return;
    event.preventDefault();
    const currentId = effectivePeekId ?? focusableSlotId ?? orderedIds[orderedIds.length - 1]!;
    const currentIndex = orderedIds.indexOf(currentId);
    const nextIndex =
      event.key === 'ArrowDown'
        ? Math.min(orderedIds.length - 1, currentIndex >= 0 ? currentIndex + 1 : 0)
        : Math.max(0, currentIndex >= 0 ? currentIndex - 1 : orderedIds.length - 1);
    const nextId = orderedIds[nextIndex]!;
    showPeek(nextId);
    slotButtonsRef.current.get(nextId)?.focus();
  };

  const peekItem = peekSlot?.kind === 'dot' ? peekSlot.item : null;
  const replyText = peekItem
    ? peekItem.replyPreview ||
      (peekItem.running
        ? tr('正在回复…', 'Replying…')
        : peekItem.failed
          ? tr('回复中断', 'Reply interrupted')
          : '')
    : '';
  const timestampText = peekItem ? formatTurnNavTimestamp(peekItem.createdAt, locale) : '';
  const countText = peekItem
    ? `${peekItem.index} of ${items.length}${hasEarlier ? '+' : ''}`
    : '';

  return (
    <nav
      ref={rootRef}
      className={className ? `turn-nav-anchor ${className}` : 'turn-nav-anchor'}
      aria-label={tr('对话快速定位', 'Conversation turn navigation')}
      data-open={effectivePeekId ? '1' : '0'}
    >
      <div
        ref={shellRef}
        className="turn-nav-shell"
        onPointerEnter={handleShellPointerEnter}
        onPointerLeave={handleShellPointerLeave}
        onKeyDown={handleKeyDown}
      >
        <div
          className="turn-nav-rail"
          role="group"
          aria-label={tr('轮次指示器', 'Turn indicators')}
          onPointerDown={(event) => {
            touchTapRef.current = event.pointerType === 'touch';
          }}
        >
          {hasEarlier && onLoadEarlier ? (
            <button
              type="button"
              ref={(node) => {
                if (node) slotButtonsRef.current.set(EARLIER_TARGET, node);
                else slotButtonsRef.current.delete(EARLIER_TARGET);
              }}
              className="turn-nav-dot-btn turn-nav-earlier-btn"
              tabIndex={-1}
              data-turn-nav-earlier="1"
              data-peek={isEarlierPeek ? '1' : '0'}
              aria-label={tr('加载更早的消息', 'Load earlier messages')}
              onPointerEnter={(event) => {
                if (event.pointerType === 'touch') return;
                showPeek(EARLIER_TARGET);
              }}
              onFocus={() => showPeek(EARLIER_TARGET)}
              onClick={() => {
                if (touchTapRef.current && !isEarlierPeek) {
                  touchTapRef.current = false;
                  showPeek(EARLIER_TARGET);
                  return;
                }
                touchTapRef.current = false;
                handleLoadEarlier();
              }}
            >
              <span className="turn-nav-earlier-glyph" aria-hidden="true" />
            </button>
          ) : null}

          {slots.map((slot) => {
            const isPeeked = effectivePeekId === slot.id;
            if (slot.kind === 'bar') {
              const heading = formatTurnNavBarHeading(slot.items, locale);
              return (
                <button
                  key={slot.id}
                  type="button"
                  ref={(node) => {
                    if (node) slotButtonsRef.current.set(slot.id, node);
                    else slotButtonsRef.current.delete(slot.id);
                  }}
                  className="turn-nav-bar-btn"
                  tabIndex={slot.id === focusableSlotId ? 0 : -1}
                  data-turn-nav-bar={slot.id}
                  data-active={slot.active ? '1' : '0'}
                  data-peek={isPeeked ? '1' : '0'}
                  data-running={slot.running ? '1' : '0'}
                  data-failed={slot.failed ? '1' : '0'}
                  aria-expanded={false}
                  aria-label={tr(
                    `展开 ${heading}（${slot.items.length} 轮）`,
                    `Expand ${heading} (${slot.items.length} turns)`,
                  )}
                  aria-current={slot.active ? 'location' : undefined}
                  onPointerEnter={(event) => {
                    if (event.pointerType === 'touch') return;
                    showPeek(slot.id);
                  }}
                  onFocus={() => showPeek(slot.id)}
                  onClick={() => {
                    touchTapRef.current = false;
                    // Clicking a short bar jumps to its first turn, which automatically expands its dots.
                    handleSelect(slot.items[0]!.id);
                  }}
                >
                  <span className="turn-nav-bar" aria-hidden="true" />
                </button>
              );
            }

            const { item } = slot;
            return (
              <button
                key={slot.id}
                type="button"
                ref={(node) => {
                  if (node) slotButtonsRef.current.set(slot.id, node);
                  else slotButtonsRef.current.delete(slot.id);
                }}
                className="turn-nav-dot-btn"
                tabIndex={slot.id === focusableSlotId ? 0 : -1}
                data-turn-nav-dot={item.id}
                data-turn-nav-group={slot.groupId}
                data-active={slot.active ? '1' : '0'}
                data-peek={isPeeked ? '1' : '0'}
                data-running={item.running ? '1' : '0'}
                data-failed={item.failed ? '1' : '0'}
                aria-label={tr(
                  `第 ${item.index} 轮：${item.preview}`,
                  `Turn ${item.index}: ${item.preview}`,
                )}
                aria-current={slot.active ? 'location' : undefined}
                onPointerEnter={(event) => {
                  if (event.pointerType === 'touch') return;
                  showPeek(slot.id);
                }}
                onFocus={() => showPeek(slot.id)}
                onClick={() => {
                  if (touchTapRef.current && !isPeeked) {
                    touchTapRef.current = false;
                    showPeek(slot.id);
                    return;
                  }
                  touchTapRef.current = false;
                  handleSelect(item.id);
                }}
              >
                <span className="turn-nav-dot" aria-hidden="true" />
              </button>
            );
          })}
        </div>

        {peekSlot?.kind === 'bar' ? (
          <div
            ref={(node) => {
              cardRef.current = node;
            }}
            role="region"
            aria-label={formatTurnNavBarHeading(peekSlot.items, locale)}
            className="turn-nav-card turn-nav-card-bar"
            data-turn-nav-card={peekSlot.id}
            data-kind="bar"
            data-positioned={cardState.top !== null ? '1' : '0'}
            data-glide={cardState.glide ? '1' : '0'}
            style={cardState.top !== null ? { top: cardState.top } : undefined}
            onPointerEnter={handleShellPointerEnter}
          >
            <div className="turn-nav-bar-head">
              <div className="turn-nav-bar-title">
                {formatTurnNavBarHeading(peekSlot.items, locale)}
              </div>
              <div className="turn-nav-bar-sub">
                {tr(`${peekSlot.items.length} 轮`, `${peekSlot.items.length} turns`)}
              </div>
            </div>
            <div ref={barListRef} className="turn-nav-bar-list" role="listbox">
              {peekSlot.items.map((entry) => {
                const isActive = entry.id === activeId;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className="turn-nav-bar-row"
                    data-turn-nav-bar-row={entry.id}
                    data-active={isActive ? '1' : '0'}
                    data-running={entry.running ? '1' : '0'}
                    onClick={() => handleSelect(entry.id)}
                  >
                    <span className="turn-nav-bar-row-time">
                      {formatTurnNavShortTime(entry.createdAt, entry.index)}
                    </span>
                    <span className="turn-nav-bar-row-text">{entry.preview}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : effectivePeekId ? (
          <button
            ref={(node) => {
              cardRef.current = node;
            }}
            type="button"
            className="turn-nav-card"
            data-turn-nav-card={effectivePeekId}
            data-kind={isEarlierPeek ? 'earlier' : 'dot'}
            data-positioned={cardState.top !== null ? '1' : '0'}
            data-glide={cardState.glide ? '1' : '0'}
            style={cardState.top !== null ? { top: cardState.top } : undefined}
            onPointerEnter={handleShellPointerEnter}
            onClick={() => {
              if (isEarlierPeek) handleLoadEarlier();
              else if (peekItem) handleSelect(peekItem.id);
            }}
          >
            {isEarlierPeek ? (
              <>
                <span className="turn-nav-card-user">
                  {loadingEarlier
                    ? tr('正在加载更早的消息…', 'Loading earlier messages…')
                    : tr('加载更早的消息', 'Load earlier messages')}
                </span>
                <span className="turn-nav-card-reply">
                  {tr(
                    '当前仅显示最近的对话轮次，点击加载更早的历史消息。',
                    'Showing recent turns. Click to load earlier conversation history.',
                  )}
                </span>
              </>
            ) : peekItem ? (
              <>
                <span className="turn-nav-card-user">{peekItem.preview}</span>
                {replyText ? (
                  <span
                    className="turn-nav-card-reply"
                    data-muted={!peekItem.replyPreview ? '1' : undefined}
                  >
                    {replyText}
                  </span>
                ) : null}
                <span className="turn-nav-card-meta">
                  <span className="turn-nav-card-count">{countText}</span>
                  {timestampText ? (
                    <span className="turn-nav-card-time">{timestampText}</span>
                  ) : null}
                </span>
              </>
            ) : null}
          </button>
        ) : null}
      </div>
    </nav>
  );
});
