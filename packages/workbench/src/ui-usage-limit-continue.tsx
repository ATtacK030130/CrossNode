import { useEffect, useId, useState, type ReactNode } from 'react';
import { mutate, read, type Data } from './lib-api.ts';
import { t, useLocale } from './lib-i18n.ts';
import { toast, useStoreSelector } from './lib-store.ts';
import {
  formatUsageLimitCountdown,
  parseIsoMs,
  presentUsageLimitContinue,
  rememberUsageLimitState,
  resolveUsageLimitState,
  usageLimitOverrides,
  usageLimitProviderName,
  usageLimitSidebarHint,
  usageLimitTickDelay,
  usageLimitWindowLabel,
  type ConversationUsageLimitContinueState,
  type UsageLimitPresentation,
} from './lib-usage-limit-continue.ts';
import { Button, ErrorNote, Notice, useAction } from './ui-kit.tsx';
import { ConversationStatus, type ConversationStatusState } from './ui-conversation-status.tsx';
import './styles-usage-limit-continue.css';

/** The fields this feature reads from a conversation (works for `get` and `list` rows). */
export interface UsageLimitConversationLike {
  id: string;
  updated_at?: string | null;
  archived?: boolean;
  deleted?: boolean;
  usage_limit_continue_state?: ConversationUsageLimitContinueState | null;
}

/** Snapshot state merged with live management-event overrides for one conversation. */
export function useConversationUsageLimitState(
  conversation: UsageLimitConversationLike | null | undefined,
): ConversationUsageLimitContinueState | null {
  const id = conversation?.id;
  const override = useStoreSelector(usageLimitOverrides, (state) => (id ? state[id] : undefined));
  if (conversation?.archived || conversation?.deleted) return null;
  return resolveUsageLimitState(
    conversation?.usage_limit_continue_state,
    override,
    conversation?.updated_at,
  );
}

/**
 * Local clock for a countdown to `targetMs`. Ticks only while a target is pending and the page is
 * visible: once a second in the last hour, once a minute (on the boundary) before that, and stops
 * after the target. Waking from sleep or returning to the tab re-reads the clock immediately.
 */
export function useUsageLimitClock(targetMs: number | null, fixedNow?: number): number {
  const [now, setNow] = useState(() => fixedNow ?? Date.now());
  useEffect(() => {
    if (fixedNow !== undefined || targetMs === null || typeof document === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      timer = undefined;
      const current = Date.now();
      setNow(current);
      if (document.hidden) return;
      const delay = usageLimitTickDelay(targetMs - current);
      if (delay !== null) timer = setTimeout(tick, delay);
    };
    const resync = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (!document.hidden) tick();
    };
    tick();
    document.addEventListener('visibilitychange', resync);
    window.addEventListener('focus', resync);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', resync);
      window.removeEventListener('focus', resync);
    };
  }, [targetMs, fixedNow]);
  return fixedNow ?? now;
}

function CardMark({ kind }: { kind: UsageLimitPresentation['kind'] }) {
  // A quiet hourglass for waiting, a play mark when due, a pause when stopped.
  if (kind === 'scheduled')
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M4.5 2.5h7M4.5 13.5h7M5.25 2.5c0 3 5.5 3.25 5.5 5.5s-5.5 2.5-5.5 5.5M10.75 2.5c0 3-5.5 3.25-5.5 5.5s5.5 2.5 5.5 5.5" />
      </svg>
    );
  if (kind === 'due' || kind === 'ready')
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.75" />
        <path d="M6.75 5.75 10 8l-3.25 2.25z" />
      </svg>
    );
  if (kind === 'failed')
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <circle cx="8" cy="8" r="5.75" />
        <path d="M8 5v3.5M8 10.75v.25" />
      </svg>
    );
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.75" />
      <path d="M6.75 6v4M9.25 6v4" />
    </svg>
  );
}

export type UsageLimitCardBusy = 'cancel' | 'resume' | 'enable' | null;

export interface UsageLimitContinueCardProps {
  state: ConversationUsageLimitContinueState;
  busy?: UsageLimitCardBusy;
  /** Extra content under the card (request errors). */
  footer?: ReactNode;
  settingsHref?: string;
  onCancel?: () => void;
  onResume?: () => void;
  onEnable?: () => void;
  /** Fixed clock for deterministic rendering in tests. */
  now?: number;
  /** Start with raw provider error expanded (tests). */
  defaultExpanded?: boolean;
}

/** Presentational card docked above the composer while a conversation waits on a usage limit. */
export function UsageLimitContinueCard({
  state,
  busy = null,
  footer,
  settingsHref,
  onCancel,
  onResume,
  onEnable,
  now: fixedNow,
  defaultExpanded = false,
}: UsageLimitContinueCardProps) {
  useLocale();
  const rawId = useId();
  const initial = presentUsageLimitContinue(state, fixedNow ?? Date.now());
  const clockTarget = initial.countdownTo ?? parseIsoMs(state.resets_at);
  const now = useUsageLimitClock(clockTarget, fixedNow);
  const view = presentUsageLimitContinue(state, now);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [armed, setArmed] = useState(false);
  const identity = state.source_session_id + ':' + state.state + ':' + (state.reason ?? '');
  useEffect(() => setArmed(false), [identity]);
  useEffect(() => setExpanded(defaultExpanded), [state.source_session_id, defaultExpanded]);
  const disabled = busy !== null;
  const remaining = view.countdownTo !== null ? view.countdownTo - now : null;
  const waiting = view.kind === 'scheduled' || view.kind === 'due' || view.kind === 'ready';
  const resumeVariant = waiting ? undefined : 'primary';
  const errorMessage = state.error_message?.trim() || '';

  return (
    <section
      className="usage-limit-card"
      data-kind={view.kind}
      data-tone={view.tone}
      aria-label={t('额度用尽后的自动继续', 'Usage-limit auto-continue')}
    >
      <div className="usage-limit-card-head">
        <span className="usage-limit-card-mark" aria-hidden="true">
          <CardMark kind={view.kind} />
        </span>
        <div className="usage-limit-card-copy" role="status" aria-live="polite">
          <b className="usage-limit-card-title">{view.title}</b>
          <p className="usage-limit-card-body">{view.body}</p>
        </div>
        {remaining !== null && remaining > 0 ? (
          <span
            className="usage-limit-card-countdown"
            title={t('距离自动继续', 'Time until auto-continue')}
          >
            <small>{t('剩余', 'In')}</small>
            <b>{formatUsageLimitCountdown(remaining)}</b>
          </span>
        ) : null}
      </div>
      <div className="usage-limit-card-foot">
        <ul className="usage-limit-card-meta" aria-label={t('额度信息', 'Quota details')}>
          {view.meta.map((chip) => (
            <li key={chip}>{chip}</li>
          ))}
        </ul>
        <div className="usage-limit-card-actions">
          {errorMessage ? (
            <button
              type="button"
              className="usage-limit-card-toggle"
              aria-expanded={expanded}
              aria-controls={rawId}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? t('收起原始报错', 'Hide error') : t('原始报错', 'Error details')}
            </button>
          ) : null}
          {view.offerSettings && settingsHref ? (
            <a className="usage-limit-card-link" href={settingsHref}>
              {t('自动继续设置', 'Auto-continue settings')}
            </a>
          ) : null}
          {view.canCancel && onCancel ? (
            <Button small variant="quiet" busy={busy === 'cancel'} disabled={disabled} onClick={onCancel}>
              {t('取消自动继续', 'Cancel auto-continue')}
            </Button>
          ) : null}
          {view.offerEnable && onEnable ? (
            <Button small busy={busy === 'enable'} disabled={disabled} onClick={onEnable}>
              {t('开启自动继续', 'Turn on auto-continue')}
            </Button>
          ) : null}
          {onResume ? (
            armed ? (
              <>
                <Button small variant="quiet" disabled={disabled} onClick={() => setArmed(false)}>
                  {t('先不继续', 'Not now')}
                </Button>
                <Button
                  small
                  variant="primary"
                  busy={busy === 'resume'}
                  disabled={disabled}
                  onClick={onResume}
                >
                  {t('确认继续', 'Confirm continue')}
                </Button>
              </>
            ) : (
              <Button
                small
                variant={resumeVariant}
                icon="play"
                busy={busy === 'resume'}
                disabled={disabled}
                title={t('立即发送 “{prompt}”', 'Send “{prompt}” now', {
                  prompt: 'Continue where you left off.',
                })}
                onClick={view.confirmResume ? () => setArmed(true) : onResume}
              >
                {t('立即继续', 'Continue now')}
              </Button>
            )
          ) : null}
        </div>
      </div>
      {errorMessage ? (
        <pre className="usage-limit-card-raw" id={rawId} hidden={!expanded}>
          {errorMessage}
        </pre>
      ) : null}
      {footer}
    </section>
  );
}

/** Recent hydration requests (per cut) with a short retry cooldown when reset time is still unknown. */
const HYDRATE_COOLDOWN_MS = 30_000;
const hydratedAt = new Map<string, number>();

export interface UsageLimitContinueDockProps {
  conversation: UsageLimitConversationLike;
  projectId: string;
  settingsHref?: string;
  /** Manual continue accepted: the parent adopts the new conversation/turn like a normal send. */
  onResumed: (sent: Data<'conversations.usage_limit_continue.resume_now'>) => void;
  /** Something changed outside this card (conflict, preference) — refetch the conversation. */
  onChanged?: () => void;
}

/** Stateful wrapper: resolves live state, hydrates reset times and runs the three actions. */
export function UsageLimitContinueDock({
  conversation,
  projectId,
  settingsHref,
  onResumed,
  onChanged,
}: UsageLimitContinueDockProps) {
  useLocale();
  const state = useConversationUsageLimitState(conversation);
  const action = useAction();
  const conversationId = conversation.id;
  // A cut without a known reset may still be resolvable from the cached dashboard quota; ask the
  // backend once so the card can switch from "manual" to a scheduled countdown.
  const hydrateKey =
    state && state.resets_at === null && state.state !== 'cancelled' && state.state !== 'failed'
      ? conversationId + ':' + state.source_session_id
      : null;
  useEffect(() => {
    if (!hydrateKey) return;
    const last = hydratedAt.get(hydrateKey);
    const now = Date.now();
    if (last !== undefined && now - last < HYDRATE_COOLDOWN_MS) return;
    hydratedAt.set(hydrateKey, now);
    void read('conversations.usage_limit_continue.get', { conversation_id: conversationId })
      .then((next) => rememberUsageLimitState(conversationId, next, next?.updated_at))
      .catch(() => hydratedAt.delete(hydrateKey));
  }, [hydrateKey, conversationId]);

  if (!state) return null;
  const busy = (action.busy as UsageLimitCardBusy) ?? null;
  const scope = { project_id: projectId };

  const cancel = async () => {
    const next = await action.run('cancel', () =>
      mutate(
        'conversations.usage_limit_continue.cancel',
        { conversation_id: conversationId, source_session_id: state.source_session_id },
        t('取消自动继续', 'Cancel auto-continue'),
        scope,
      ),
    );
    if (next === undefined) return;
    rememberUsageLimitState(conversationId, next, next?.updated_at);
    if (next && next.state === 'cancelled') {
      toast(t('已取消本次自动继续', 'Auto-continue cancelled'), 'ok');
    } else {
      onChanged?.();
    }
  };

  const resume = async () => {
    let conflict = false;
    const sent = await action.run('resume', async () => {
      try {
        return await mutate(
          'conversations.usage_limit_continue.resume_now',
          { conversation_id: conversationId, source_session_id: state.source_session_id },
          t('立即继续任务', 'Continue task now'),
          scope,
        );
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (code === 'CONFLICT' || code === 'BUSY') conflict = true;
        throw error;
      }
    });
    if (sent) {
      // Anchor the clearing override to server time so local clock skew cannot mask later events.
      const serverClearAt =
        sent.conversation.updated_at ??
        new Date((parseIsoMs(state.updated_at) ?? Date.now()) + 1).toISOString();
      rememberUsageLimitState(conversationId, null, serverClearAt);
      onResumed(sent);
      return;
    }
    if (conflict) {
      // The conversation already moved on (new turn, or one is running). Not an error to keep.
      action.clear();
      toast(
        t('会话已经有新的进展，已刷新状态', 'The conversation has already moved on; refreshed'),
        'info',
      );
      onChanged?.();
    }
  };

  const enable = async () => {
    const saved = await action.run('enable', () =>
      mutate(
        'system.preferences.set',
        { usage_limit_auto_continue: true },
        t('开启额度用尽后自动继续', 'Enable usage-limit auto-continue'),
      ),
    );
    if (!saved) return;
    window.dispatchEvent(new Event('crossnode:preferences-changed'));
    toast(t('已开启自动继续', 'Auto-continue turned on'), 'ok');
    // The backend re-evaluates and publishes the new state; read it directly as well so the card
    // updates even if the event stream is reconnecting.
    void read('conversations.usage_limit_continue.get', { conversation_id: conversationId })
      .then((next) => rememberUsageLimitState(conversationId, next, next?.updated_at))
      .catch(() => onChanged?.());
  };

  return (
    <div className="usage-limit-dock">
      <UsageLimitContinueCard
        state={state}
        busy={busy}
        settingsHref={settingsHref}
        onCancel={() => void cancel()}
        onResume={() => void resume()}
        onEnable={() => void enable()}
        footer={
          action.error ? (
            <div className="usage-limit-card-error">
              <ErrorNote error={action.error} onDismiss={action.clear} />
            </div>
          ) : null
        }
      />
    </div>
  );
}

/**
 * Transcript notice for a failed turn that hit a usage limit. While the composer card is showing
 * for this very turn (`docked`), it stays a one-line marker so the raw error is not shown twice;
 * older cuts keep the provider message behind a disclosure.
 */
export function UsageLimitTurnNotice({
  error,
  provider,
  docked,
}: {
  error: { code: string; message: string; usage_limit?: { window?: string | null; detail?: string | null } | null };
  provider?: string | null;
  docked: boolean;
}) {
  useLocale();
  const window = error.usage_limit?.window as Parameters<typeof usageLimitWindowLabel>[0];
  const name = usageLimitProviderName(provider);
  const title = name
    ? t('{provider} 额度已用尽 · {window}', '{provider} usage limit reached · {window}', {
        provider: name,
        window: usageLimitWindowLabel(window),
      })
    : t('额度已用尽 · {window}', 'Usage limit reached · {window}', {
        window: usageLimitWindowLabel(window),
      });
  const detailText = error.usage_limit?.detail?.trim() || '';
  const msgText = error.message?.trim() || '';
  const rawDetail = detailText
    ? (msgText && !msgText.includes(detailText) ? `${detailText}\n${msgText}` : detailText)
    : msgText;
  return (
    <div className="usage-limit-turn-notice">
      <Notice
        tone="wait"
        title={title}
        detail={
          docked
            ? error.code + ' · ' + t('自动继续状态见输入框上方', 'auto-continue status is shown above the composer')
            : error.code
        }
      >
        {!docked && rawDetail ? (
          <details className="usage-limit-turn-raw">
            <summary>{t('原始报错', 'Error details')}</summary>
            <pre>{rawDetail}</pre>
          </details>
        ) : null}
      </Notice>
    </div>
  );
}

/** Sidebar status slot: an hourglass while the conversation waits to auto-continue. */
export function UsageLimitAwareStatus({
  conversation,
  fallback,
  suppress,
  provider,
  sessionId,
}: {
  conversation: UsageLimitConversationLike;
  fallback: ConversationStatusState;
  provider?: string;
  sessionId?: string | null;
  /** Higher-priority states (working, needs input) keep their own indicator. */
  suppress?: boolean;
}) {
  useLocale();
  const state = useConversationUsageLimitState(conversation);
  const hint = suppress ? null : usageLimitSidebarHint(state);
  if (!hint) return <ConversationStatus state={fallback} provider={provider} sessionId={sessionId} />;
  return (
    <span
      className="cs-slot usage-limit-slot"
      data-state={state?.state}
      role="img"
      aria-label={hint.title}
      title={hint.title}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path d="M4.5 2.5h7M4.5 13.5h7M5.25 2.5c0 3 5.5 3.25 5.5 5.5s-5.5 2.5-5.5 5.5M10.75 2.5c0 3-5.5 3.25-5.5 5.5s5.5 2.5 5.5 5.5" />
      </svg>
    </span>
  );
}

/** Sidebar subtitle tail: `14:30 自动继续` replaces the relative time while waiting. */
export function UsageLimitSidebarHint({
  conversation,
  fallback,
  suppress,
}: {
  conversation: UsageLimitConversationLike;
  fallback: ReactNode;
  suppress?: boolean;
}) {
  useLocale();
  const state = useConversationUsageLimitState(conversation);
  const targetMs =
    !suppress && state?.state === 'scheduled'
      ? (parseIsoMs(state.continue_at) ?? parseIsoMs(state.resets_at))
      : null;
  const now = useUsageLimitClock(targetMs);
  const hint = suppress ? null : usageLimitSidebarHint(state, now);
  if (!hint) return <>{fallback}</>;
  return (
    <span className="usage-limit-sidebar-hint" title={hint.title}>
      {hint.label}
    </span>
  );
}
