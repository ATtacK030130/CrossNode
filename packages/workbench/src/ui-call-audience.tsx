import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { t as tr, useLocale } from './lib-i18n.ts';
import { providerLabel } from './lib-labels.ts';
import { hasOpenModal } from './lib-composer-keys.ts';
import {
  createAudienceWatch,
  finishedAudienceCalls,
  type AudienceCallRun,
  type AudienceMember,
} from './lib-call-audience.ts';
import { Avatar } from './ui-avatar.tsx';
import { Icon } from './ui-icons.tsx';
import { Tip } from './ui-tip.tsx';
import { useReservedChatWidth } from './ui-task-browser.tsx';
import './styles-call-audience.css';

/** Rail width; the docked tools panel leaves this much beside the chat. */
export const CALL_AUDIENCE_WIDTH = 56;
/** The Claude Code rail is a little wider so the tree branches have room. */
const CLAUDE_CODE_AUDIENCE_WIDTH = 64;
const NARROW_QUERY = '(max-width: 719px)';
/** Claude Code's working glyphs, played forwards then back. U+FE0E keeps ✳ out of emoji. */
const SPINNER_FRAMES = ['·', '✢', '✳︎', '✶', '✻', '✽', '✻', '✶', '✳︎', '✢'];
const BURST_SPARKS = 8;
/** How long a finished call's entry stays highlighted. */
const FLASH_MS = 1700;
/** Cold hover settle delay before opening; sweeping between seats skips this delay. */
const HOVER_OPEN_DELAY_MS = 110;
/** Warm window after leaving a seat so moving across adjacent seats hands off immediately. */
const HOVER_WARM_WINDOW_MS = 320;
/** Exit duration before unmounting the portaled card (faster than entrance). */
const HOVER_EXIT_MS = 110;

export type AudienceTheme = 'claude-code';

/** Only a Claude Code host conversation dresses its audience in Claude Code's language. */
export function audienceTheme(hostProvider: string | null | undefined): AudienceTheme | undefined {
  return hostProvider === 'claude' ? 'claude-code' : undefined;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function ClaudeSpinner({ inline = false }: { inline?: boolean }) {
  const [frame, setFrame] = useState(4);
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const timer = window.setInterval(() => setFrame((value) => (value + 1) % SPINNER_FRAMES.length), 120);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <i className={inline ? 'call-audience-spinner-inline' : 'call-audience-spinner'} aria-hidden="true">
      {SPINNER_FRAMES[frame]}
    </i>
  );
}

/** A ring of ✻ sparks thrown off while the figure snaps its fingers. */
function ClaudeBurst() {
  return (
    <span className="call-audience-burst" aria-hidden="true">
      {Array.from({ length: BURST_SPARKS }, (_, index) => (
        <i key={index} style={{ '--spark-angle': `${(360 / BURST_SPARKS) * index}deg`, '--spark-delay': `${(index % 2) * 90}ms` } as CSSProperties}>
          ✻
        </i>
      ))}
    </span>
  );
}

function useNarrowWindow() {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return narrow;
}

interface AudienceProps {
  members: AudienceMember[];
  /** Every call of the conversation; tells a finished call from a failed one. */
  calls: readonly AudienceCallRun[];
  conversationId: string;
  disabled?: boolean;
  /** Opens (or closes) this collaborator's panel. */
  onOpenSeat: (member: AudienceMember) => void;
  /** The collaborator whose panel is open. */
  openSeatId?: string | null;
  onDismiss: (member: AudienceMember) => void;
  /** Opens the composer's Call picker; the rail's empty seat uses it. */
  onOpenCall?: () => void;
  theme?: AudienceTheme;
  /** Extra width the docked collaborator panel takes beside the chat. */
  reserveExtra?: number;
  /** In split mode, the outer workspace measures the shared collaborator host directly. */
  suppressReserve?: boolean;
}

/** Hover card in the spirit of Claude Code's welcome box: who it is, what it ran, how often it helped. */
function AudienceCardContent({ member, running, theme }: { member: AudienceMember; running: boolean; theme?: AudienceTheme }) {
  const provider = member.provider ? ((providerLabel as Record<string, string>)[member.provider] ?? member.provider) : null;
  const redundantProvider =
    provider && !member.model && provider.trim().toLowerCase() === member.name.trim().toLowerCase();
  const identityLine = redundantProvider
    ? null
    : [provider, member.model].filter(Boolean).join(' · ') || null;
  const done = member.seat.succeeded_calls ?? 0;
  return (
    <>
      <div className="call-audience-card-head">
        {theme === 'claude-code' ? (
          <span className="call-audience-card-mark" aria-hidden="true">
            ✻
          </span>
        ) : null}
        <b>{member.name}</b>
        {member.waitingInput ? (
          <span className="call-audience-card-badge" data-tone="warn">{tr('等你回答', 'Needs answer')}</span>
        ) : member.waitingApproval ? (
          <span className="call-audience-card-badge" data-tone="warn">{tr('等你审批', 'Needs approval')}</span>
        ) : running ? <span className="call-audience-card-badge">{tr('协作中', 'Working')}</span>
          : member.unread ? <span className="call-audience-card-badge" data-tone={member.unreadFailed ? 'bad' : 'ok'}>{tr('未查看', 'Unread')}</span> : null}
      </div>
      {identityLine ? (
        <p className="call-audience-card-line">
          <span aria-hidden="true">⎿</span>
          <span className="call-audience-card-value">{identityLine}</span>
        </p>
      ) : null}
      <p className="call-audience-card-line">
        <span aria-hidden="true">⎿</span>
        <span className="call-audience-card-value">
          {member.waitingInput
            ? tr('协作者提出了一个问题，等待你回答', 'Waiting for your answer to continue')
            : member.waitingApproval
              ? tr('有外部写入操作等待你审批', 'Waiting for your approval to continue')
              : running
                ? tr('正在处理当前协作…', 'Working on this call…')
                : member.unread
                  ? member.unreadFailed
                    ? tr('有协作没有成功', 'A call did not succeed')
                    : tr('{0} 条结果还没查看', '{0} unread results', { 0: member.unread })
                  : tr('已完成 {0} 次协作', '{0} calls completed', { 0: done })}
        </span>
      </p>
      <p className="call-audience-card-hint">
        {member.waitingInput
          ? tr('点击打开面板回答问题', 'Click to answer the question')
          : member.waitingApproval
            ? tr('点击打开面板处理审批', 'Click to review the approval')
            : running
              ? tr('点击查看实时过程，可随时插话', 'Click to watch or interject')
              : member.unread
                ? tr('点击查看结果', 'Click to read the result')
                : tr('点击查看记录，可继续追问', 'Click to review or ask more')}
      </p>
    </>
  );
}

/**
 * Single shared floating hover card for the rail.
 * Portaled to body so it never clips, glides smoothly between adjacent seats without
 * overlapping ghosts, and points its caret directly at the active avatar.
 */
function AudienceHoverPortal({
  id,
  member,
  anchor,
  open,
  theme,
}: {
  id: string;
  member: AudienceMember;
  anchor: HTMLElement | null;
  open: boolean;
  theme?: AudienceTheme;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [geom, setGeom] = useState<{ left: number; top: number; caretY: number; ready: boolean }>({
    left: 0,
    top: 0,
    caretY: 24,
    ready: false,
  });

  useLayoutEffect(() => {
    const update = () => {
      const target = anchor?.isConnected ? anchor.getBoundingClientRect() : null;
      const card = cardRef.current?.getBoundingClientRect();
      if (!target || !card) return;
      const gap = 12;
      const margin = 10;
      const desiredTop = target.top + target.height / 2 - card.height / 2;
      const top = Math.max(margin, Math.min(desiredTop, window.innerHeight - card.height - margin));
      const left = Math.max(margin, target.left - card.width - gap);
      const rawCaretY = target.top + target.height / 2 - top;
      const caretY = Math.max(14, Math.min(card.height - 14, rawCaretY));
      setGeom({ left, top, caretY, ready: true });
    };
    update();
    const observer = new ResizeObserver(update);
    if (cardRef.current) observer.observe(cardRef.current);
    if (anchor) observer.observe(anchor);
    window.addEventListener('resize', update);
    document.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      document.removeEventListener('scroll', update, true);
    };
  }, [anchor, member.seat.id, member.activeCall?.id, member.seat.succeeded_calls, member.unread]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={cardRef}
      id={id}
      className="call-audience-card"
      role="tooltip"
      data-theme={theme}
      data-open={open && geom.ready ? '1' : '0'}
      data-ready={geom.ready ? '1' : '0'}
      style={
        {
          left: geom.left,
          top: geom.top,
          '--card-caret-y': `${geom.caretY}px`,
        } as CSSProperties
      }
    >
      <div className="call-audience-card-inner" key={member.seat.id}>
        <AudienceCardContent member={member} running={!!member.activeCall} theme={theme} />
      </div>
    </div>,
    document.body,
  );
}

function AudienceSeat({
  member,
  conversationId,
  disabled,
  onOpenSeat,
  openSeatId,
  onDismiss,
  size,
  theme,
  card = false,
  cardId,
  cardOpen = false,
  onHoverStart,
  onHoverEnd,
}: Omit<AudienceProps, 'members' | 'calls'> & {
  member: AudienceMember;
  size: number;
  card?: boolean;
  cardId?: string;
  cardOpen?: boolean;
  onHoverStart?: (member: AudienceMember, anchor: HTMLElement, immediate?: boolean) => void;
  onHoverEnd?: (seatId: string) => void;
}) {
  useLocale();
  const figureRef = useRef<HTMLButtonElement>(null);
  const [celebrating, setCelebrating] = useState(false);
  const running = !!member.activeCall;
  const waiting = !!(member.waitingInput || member.waitingApproval);
  const tone = waiting ? 'warn' : member.unread ? (member.unreadFailed ? 'bad' : 'ok') : undefined;
  const open = openSeatId === member.seat.id;
  useEffect(() => {
    if (celebrating) onHoverEnd?.(member.seat.id);
  }, [celebrating, member.seat.id, onHoverEnd]);
  const description = [
    member.model,
    member.waitingInput
      ? tr('等待你回答', 'Waiting for answer')
      : member.waitingApproval
        ? tr('等待你审批', 'Waiting for approval')
        : running ? tr('协作处理中', 'Working')
          : member.unread ? tr('{0} 条未查看', '{0} unread', { 0: member.unread })
            : tr('点击查看记录', 'Click to review'),
  ].filter(Boolean).join(' · ');
  const figure = (
    <button
      ref={figureRef}
      type="button"
      className="call-audience-figure"
      aria-label={tr('查看协作者：', 'Open collaborator: ') + member.name
        + (member.waitingInput ? tr('（等待回答）', ' (needs answer)') : member.waitingApproval ? tr('（等待审批）', ' (needs approval)') : running ? tr('（协作中）', ' (working)') : '')
        + (member.unread ? tr('（{0} 条未查看）', ' ({0} unread)', { 0: member.unread }) : '')}
      aria-expanded={open}
      aria-describedby={card && cardOpen && !open ? cardId : undefined}
      onFocus={(event) => {
        // A pointer press focuses too; only keyboard focus should bring the card up.
        if (card && !celebrating && figureRef.current && event.currentTarget.matches(':focus-visible'))
          onHoverStart?.(member, figureRef.current, true);
      }}
      onBlur={() => {
        if (card) onHoverEnd?.(member.seat.id);
      }}
      onPointerDown={() => {
        if (card) onHoverEnd?.(member.seat.id);
      }}
      onClick={() => {
        if (card) onHoverEnd?.(member.seat.id);
        onOpenSeat(member);
      }}
    >
      <span className="call-audience-figure-visual">
        <Avatar
          seedId={member.seat.agent_profile_id}
          provider={member.provider}
          size={size}
          framing="portrait"
          // Small figures play the half-resolution clips, so scaling down never leaves jagged edges.
          surface={size <= 58 ? 'board' : undefined}
          animated
          label={member.name}
          state={running ? 'working' : 'standby'}
          celebrationScope={conversationId}
          onCelebrationChange={setCelebrating}
        />
        {running ? theme === 'claude-code' ? <ClaudeSpinner /> : <i className="call-audience-running" aria-hidden="true" /> : null}
        {celebrating && theme === 'claude-code' && !prefersReducedMotion() ? <ClaudeBurst /> : null}
      </span>
      {tone ? (
        <span key={waiting ? 'wait' : member.unread} className="call-audience-badge" data-tone={tone} aria-hidden="true">
          {waiting
            ? (member.waitingInput ? '?' : '!')
            : member.unread > 1 ? member.unread : tone === 'bad' ? '!' : <Icon name="check" size={11} strokeWidth={2.8} />}
        </span>
      ) : null}
    </button>
  );
  return (
    <li
      className="call-audience-seat"
      data-seat-id={member.seat.id}
      data-running={running ? '1' : undefined}
      data-waiting={waiting ? '1' : undefined}
      data-unread={waiting ? undefined : tone}
      data-open={open ? '1' : undefined}
      data-celebrating={celebrating ? '1' : undefined}
      data-hovered={cardOpen ? '1' : undefined}
      onPointerEnter={(event) => {
        if (card && event.pointerType !== 'touch' && !celebrating && figureRef.current) {
          onHoverStart?.(member, figureRef.current, false);
        }
      }}
      onPointerLeave={() => {
        if (card) onHoverEnd?.(member.seat.id);
      }}
    >
      {card ? (
        figure
      ) : (
        <Tip label={member.name} description={description}>
          {figure}
        </Tip>
      )}
      {!running && !disabled ? (
        <button
          type="button"
          className="call-audience-dismiss"
          aria-label={tr('请离观众席：', 'Remove from audience: ') + member.name}
          title={tr('请离观众席（保留历史）', 'Remove from audience (history kept)')}
          onClick={() => {
            onHoverEnd?.(member.seat.id);
            onDismiss(member);
          }}
        >
          <Icon name="close" size={10} />
        </button>
      ) : null}
    </li>
  );
}

/**
 * Collaborators that answered a call successfully stay here for reuse. Wide windows show a
 * fixed rail beside the chat; narrow ones collapse it into a header chip so the chat keeps
 * its width. Only the visible variant mounts avatars, so a celebration is never claimed
 * by a hidden figure.
 */
export function CallAudience(props: AudienceProps) {
  useLocale();
  const hoverCardId = useId();
  const narrow = useNarrowWindow();
  const visible = props.members.length > 0 && !narrow;
  const claudeCode = props.theme === 'claude-code';
  useReservedChatWidth(props.suppressReserve ? 0 : (visible ? (claudeCode ? CLAUDE_CODE_AUDIENCE_WIDTH : CALL_AUDIENCE_WIDTH) : 0) + (props.reserveExtra ?? 0));
  const watch = useRef(createAudienceWatch());
  const openTimer = useRef<number | null>(null);
  const exitTimer = useRef<number | null>(null);
  const warmUntil = useRef(0);
  const [hovered, setHovered] = useState<{ seatId: string; anchor: HTMLElement; open: boolean } | null>(null);
  const hoveredRef = useRef(hovered);
  hoveredRef.current = hovered;

  const clearTimers = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    if (exitTimer.current !== null) {
      window.clearTimeout(exitTimer.current);
      exitTimer.current = null;
    }
  }, []);

  const handleHoverStart = useCallback(
    (member: AudienceMember, anchor: HTMLElement, immediate = false) => {
      clearTimers();
      const seatId = member.seat.id;
      const isWarm = immediate || hoveredRef.current?.open || performance.now() < warmUntil.current;
      if (isWarm) {
        setHovered({ seatId, anchor, open: true });
        return;
      }
      openTimer.current = window.setTimeout(() => {
        openTimer.current = null;
        setHovered({ seatId, anchor, open: true });
      }, HOVER_OPEN_DELAY_MS);
    },
    [clearTimers],
  );

  const handleHoverEnd = useCallback(
    (seatId?: string) => {
      if (openTimer.current !== null) {
        window.clearTimeout(openTimer.current);
        openTimer.current = null;
      }
      const current = hoveredRef.current;
      if (!current || (seatId && current.seatId !== seatId)) return;
      warmUntil.current = performance.now() + HOVER_WARM_WINDOW_MS;
      setHovered((previous) => (previous && (!seatId || previous.seatId === seatId) ? { ...previous, open: false } : previous));
      if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
      exitTimer.current = window.setTimeout(() => {
        exitTimer.current = null;
        setHovered((previous) => (previous && !previous.open ? null : previous));
      }, prefersReducedMotion() ? 0 : HOVER_EXIT_MS);
    },
    [],
  );

  useEffect(() => () => clearTimers(), [clearTimers]);
  useEffect(() => {
    if (!visible) {
      clearTimers();
      setHovered(null);
    }
  }, [visible, clearTimers]);
  useEffect(() => {
    if (!hovered?.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleHoverEnd();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [hovered?.open, handleHoverEnd]);

  useEffect(() => {
    const finished = finishedAudienceCalls(watch.current, props.members, props.calls);
    if (!finished.length || !visible) return;
    // Wait a frame so the entry is mounted before flashing it.
    const frame = requestAnimationFrame(() => {
      for (const { callId } of finished) {
        const card = document.querySelector<HTMLElement>(`[data-call-id="${CSS.escape(callId)}"]`);
        if (!card) continue;
        card.dataset.callFlash = '1';
        window.setTimeout(() => delete card.dataset.callFlash, FLASH_MS);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [props.members, props.calls, visible]);
  if (!visible) return null;
  // Its open panel already says everything the card would, and the card would cover the panel.
  const hoveredMember = hovered && hovered.seatId !== props.openSeatId
    ? props.members.find((member) => member.seat.id === hovered.seatId) ?? null : null;
  const working = props.members.filter((member) => member.activeCall).length;
  const unread = props.members.reduce((count, member) => count + member.unread, 0);
  const unreadFailed = props.members.some((member) => member.unread && member.unreadFailed);
  const statusLabel = (working
    ? tr('{0} 位协作者，{1} 位工作中', '{0} collaborators, {1} working', { 0: props.members.length, 1: working })
    : tr('{0} 位协作者在场', '{0} collaborators here', { 0: props.members.length }))
    + (unread ? tr('，{0} 条结果未查看', ', {0} unread', { 0: unread }) : '');
  return (
    <aside className="call-audience" data-theme={props.theme} aria-label={tr('观众席', 'Audience')}>
      {claudeCode ? (
        <span className="call-audience-root" aria-hidden="true">
          ✻
        </span>
      ) : null}
      <ul>
        {props.members.map((member) => (
          <AudienceSeat
            key={member.seat.id}
            {...props}
            member={member}
            size={claudeCode ? 40 : 44}
            card
            cardId={hoverCardId}
            cardOpen={!!hovered?.open && hovered.seatId === member.seat.id}
            onHoverStart={handleHoverStart}
            onHoverEnd={handleHoverEnd}
          />
        ))}
        {claudeCode && props.onOpenCall ? (
          <li className="call-audience-seat call-audience-seat-open">
            <Tip label={tr('召唤新的协作者', 'Call a new collaborator')} description={tr('打开 Call 选择器', 'Opens the Call picker')}>
              <button
                type="button"
                className="call-audience-open"
                aria-label={tr('召唤新的协作者', 'Call a new collaborator')}
                disabled={props.disabled}
                onClick={props.onOpenCall}
              >
                <Icon name="plus" size={12} />
              </button>
            </Tip>
          </li>
        ) : null}
      </ul>
      {hovered && hoveredMember ? (
        <AudienceHoverPortal
          id={hoverCardId}
          member={hoveredMember}
          anchor={hovered.anchor}
          open={hovered.open}
          theme={props.theme}
        />
      ) : null}
      <div className="call-audience-status" data-working={working ? '1' : undefined} role="status" aria-label={statusLabel} title={statusLabel}>
        {working ? (
          claudeCode ? <ClaudeSpinner inline /> : <i className="call-audience-status-dot" aria-hidden="true" />
        ) : (
          <span aria-hidden="true">{claudeCode ? '✻' : '·'}</span>
        )}
        <span aria-hidden="true">{working || props.members.length}</span>
      </div>
      {(() => {
        const waitingCount = props.members.filter((member) => member.waitingInput || member.waitingApproval).length;
        if (waitingCount > 0) {
          return <div className="call-audience-unread" data-tone="warn" aria-hidden="true">? {waitingCount}</div>;
        }
        return unread ? <div className="call-audience-unread" data-tone={unreadFailed ? 'bad' : 'ok'} aria-hidden="true">● {unread}</div> : null;
      })()}
    </aside>
  );
}

/** Header entry for narrow windows; shows the audience in a popover. */
export function CallAudienceChip(props: AudienceProps) {
  useLocale();
  const narrow = useNarrowWindow();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const running = useMemo(() => props.members.filter((member) => member.activeCall).length, [props.members]);
  const waiting = useMemo(() => props.members.filter((member) => member.waitingInput || member.waitingApproval).length, [props.members]);
  const unread = props.members.reduce((count, member) => count + member.unread, 0);
  const unreadFailed = props.members.some((member) => member.unread && member.unreadFailed);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || hasOpenModal()) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  if (!narrow || !props.members.length) return null;
  const preview = props.members.slice(0, 3);
  return (
    <div className="call-audience-chip-wrap" ref={root}>
      <button
        type="button"
        className="chat-header-tool call-audience-chip"
        aria-expanded={open}
        aria-label={tr('观众席（{0}）', 'Audience ({0})', { 0: props.members.length }) + (unread ? tr('，{0} 条结果未查看', ', {0} unread', { 0: unread }) : '')}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="call-audience-chip-faces" aria-hidden="true">
          {open
            ? null
            : preview.map((member) => (
                <Avatar
                  key={member.seat.id}
                  seedId={member.seat.agent_profile_id}
                  provider={member.provider}
                  size={20}
                  framing="portrait"
                  surface="board"
                  animated
                  label={member.name}
                  state={member.activeCall ? 'working' : 'standby'}
                  celebrationScope={props.conversationId}
                />
              ))}
        </span>
        <span>{tr('观众', 'Audience')} · {props.members.length}</span>
        {waiting ? <i className="call-audience-unread-dot" data-tone="warn" aria-hidden="true" />
          : running ? <i className="call-audience-running" aria-hidden="true" /> : null}
        {!waiting && unread ? <i className="call-audience-unread-dot" data-tone={unreadFailed ? 'bad' : 'ok'} aria-hidden="true" /> : null}
      </button>
      {open ? (
        <div className="call-audience-popover" role="dialog" aria-label={tr('观众席', 'Audience')}>
          <ul>
            {props.members.map((member) => (
              <AudienceSeat
                key={member.seat.id}
                {...props}
                member={member}
                size={40}
                onOpenSeat={(item) => {
                  setOpen(false);
                  props.onOpenSeat(item);
                }}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
