import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { read, toApiError, type Data, type Params } from './lib-api.ts';
import { claudeAccountSnapshots } from './lib-claude-account-cache.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { toast, useEventCallback } from './lib-store.ts';
import { Button } from './ui-kit.tsx';
import { ProviderMark } from './ui-provider-mark.tsx';
import './styles-antigravity-relogin.css';

export type AntigravityLoginProfile = Params<'agent_profiles.antigravity_login.start'>['profile'];
export type AntigravityLoginView = Data<'agent_profiles.antigravity_login.start'>;

const isActiveLoginState = (state: AntigravityLoginView['state'] | undefined) =>
  state === 'starting' || state === 'awaiting_code' || state === 'verifying';

/**
 * Drives Crossnode's silent `agy acp --login` flow:
 * starts the background login process (which opens Google auth in the browser),
 * recovers any in-progress login session on mount, polls for completion/failure,
 * and pipes the pasted authorization code straight to `agy` stdin without
 * exposing a console window or using a nested `<form>`.
 */
export function useAntigravityLoginSession(
  profile: AntigravityLoginProfile,
  options: {
    profileId?: string;
    onSucceeded?: (session: AntigravityLoginView) => void;
  } = {},
) {
  const [session, setSession] = useState<AntigravityLoginView | null>(null);
  const [starting, setStarting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [localError, setLocalError] = useState('');
  const [code, setCode] = useState('');
  const succeededId = useRef<string | null>(null);
  const onSucceededRef = useRef(options.onSucceeded);
  onSucceededRef.current = options.onSucceeded;
  const profileIdRef = useRef(options.profileId);
  profileIdRef.current = options.profileId;
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = session?.id ?? null;

  const profileRef = useRef(profile);
  profileRef.current = profile;
  const profileKey = useMemo(() => JSON.stringify(profile), [profile]);
  const active = isActiveLoginState(session?.state);
  const sessionId = session?.id ?? null;

  const handleSuccess = useCallback((view: AntigravityLoginView) => {
    if (succeededId.current === view.id) return;
    succeededId.current = view.id;
    setCode('');
    setLocalError('');
    toast(
      view.email
        ? tr('Antigravity 已登录：{0}', 'Signed in to Antigravity: {0}', { 0: view.email })
        : tr('Antigravity 登录成功', 'Signed in to Antigravity'),
    );
    if (profileIdRef.current) {
      void claudeAccountSnapshots.read(profileIdRef.current, true);
    }
    onSucceededRef.current?.(view);
  }, []);

  // Attach to any in-progress or recently failed login session on mount/switch
  // so the user always sees real backend progress instead of an ambiguous idle banner.
  useEffect(() => {
    const currentProfile = profileRef.current;
    if (currentProfile.provider !== 'antigravity') return;
    let disposed = false;
    void read('agent_profiles.antigravity_login.status', { profile: currentProfile })
      .then((existing) => {
        if (disposed || !existing) return;
        setSession((current) => current ?? existing);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [profileKey]);

  useEffect(() => {
    if (!sessionId || !active) return;
    let disposed = false;
    const poll = async () => {
      try {
        const next = await read('agent_profiles.antigravity_login.status', { id: sessionId });
        if (disposed || !next) return;
        setSession(next);
        if (next.state === 'succeeded') handleSuccess(next);
      } catch {
        /* Transient poll failures retry on the next tick. */
      }
    };
    const timer = window.setInterval(() => void poll(), 700);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [sessionId, active, handleSuccess]);

  const start = useCallback(async () => {
    setStarting(true);
    setLocalError('');
    setCode('');
    try {
      const next = await read('agent_profiles.antigravity_login.start', { profile });
      succeededId.current = null;
      setSession(next);
      if (next.state === 'succeeded') handleSuccess(next);
    } catch (failure) {
      setLocalError(
        toApiError(failure).message ||
          tr('无法启动 Antigravity 登录流程。', 'Could not start Antigravity sign-in.'),
      );
    } finally {
      setStarting(false);
    }
  }, [profile, handleSuccess]);

  const submit = useCallback(async () => {
    const id = sessionIdRef.current;
    const trimmed = code.trim();
    if (!id || submitting) return;
    if (!trimmed) {
      setLocalError(tr('请先粘贴网页中显示的授权码。', 'Paste the authorization code first.'));
      return;
    }
    setSubmitting(true);
    setLocalError('');
    try {
      const next = await read('agent_profiles.antigravity_login.submit', { id, code: trimmed });
      setSession(next);
      if (next.state === 'succeeded') handleSuccess(next);
    } catch (failure) {
      setLocalError(
        toApiError(failure).message ||
          tr('提交授权码失败，请重试。', 'Could not submit the authorization code.'),
      );
    } finally {
      setSubmitting(false);
    }
  }, [code, submitting, handleSuccess]);

  const cancel = useCallback(async () => {
    const id = sessionIdRef.current;
    if (!id) {
      setSession(null);
      setCode('');
      setLocalError('');
      return;
    }
    setCancelling(true);
    try {
      await read('agent_profiles.antigravity_login.cancel', { id }).catch(() => null);
    } finally {
      setCancelling(false);
      setSession(null);
      setCode('');
      setLocalError('');
    }
  }, []);

  const reset = useCallback(() => {
    setSession(null);
    setCode('');
    setLocalError('');
  }, []);

  return {
    session,
    active,
    starting,
    submitting,
    cancelling,
    code,
    setCode,
    error: localError || session?.error || '',
    start,
    submit,
    cancel,
    reset,
  };
}

/**
 * Compact inline re-login banner placed directly above the chat composer when
 * an Antigravity account is signed out. Never uses a `<form>` element because
 * `<ChatComposer>` itself is a `<form>` (nested forms trigger full page reload).
 */
export function AntigravityReloginBanner({
  profileId,
  profile,
  forceOpen = false,
  onDismissForceOpen,
  onSignedIn,
}: {
  profileId: string;
  profile: AntigravityLoginProfile;
  forceOpen?: boolean;
  onDismissForceOpen?: () => void;
  onSignedIn?: () => void;
}) {
  useLocale();
  const subscribe = useCallback(
    (listener: () => void) => claudeAccountSnapshots.subscribe(profileId, listener),
    [profileId],
  );
  const snapshot = useCallback(() => claudeAccountSnapshots.snapshot(profileId), [profileId]);
  const account = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [checking, setChecking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const login = useAntigravityLoginSession(profile, {
    profileId,
    onSucceeded: () => {
      onDismissForceOpen?.();
      onSignedIn?.();
    },
  });

  const isAntigravity = profile.provider === 'antigravity';
  const isLocal = profile.node_id === 'local';
  const unauthenticated =
    account.data?.source === 'antigravity_acp' && account.data.status === 'unauthenticated';
  const succeeded = login.session?.state === 'succeeded';
  const failed = login.session?.state === 'failed';
  const visible =
    isAntigravity && (unauthenticated || forceOpen || login.active || failed || succeeded);

  useEffect(() => {
    if (login.session?.state === 'awaiting_code') {
      inputRef.current?.focus();
    }
  }, [login.session?.state]);

  const startIfForced = useEventCallback(() => {
    if (!login.active && !login.starting && !failed && !succeeded) {
      void login.start();
    }
  });

  useEffect(() => {
    if (forceOpen) startIfForced();
  }, [forceOpen, startIfForced]);

  // Keep the green success confirmation briefly visible so the user clearly sees
  // login completed, then collapse once the account snapshot is no longer signed out.
  const resetLogin = login.reset;
  useEffect(() => {
    if (!succeeded || unauthenticated || forceOpen) return;
    const timer = window.setTimeout(() => resetLogin(), 2200);
    return () => window.clearTimeout(timer);
  }, [succeeded, unauthenticated, forceOpen, resetLogin]);

  if (!visible) return null;

  const recheck = async () => {
    setChecking(true);
    try {
      await claudeAccountSnapshots.read(profileId, true);
    } finally {
      setChecking(false);
    }
  };

  const verifying = login.session?.state === 'verifying' || login.submitting;
  const startingState = login.starting || login.session?.state === 'starting';
  const awaitingCode = login.session?.state === 'awaiting_code';
  const showCodeForm = startingState || awaitingCode || verifying;

  const visualState = succeeded
    ? 'succeeded'
    : failed
      ? 'failed'
      : verifying
        ? 'verifying'
        : startingState
          ? 'starting'
          : awaitingCode
            ? 'awaiting_code'
            : 'idle';

  const title = succeeded
    ? login.session?.email
      ? tr('Antigravity 登录成功（{0}）', 'Signed in to Antigravity ({0})', {
          0: login.session.email,
        })
      : tr('Antigravity 登录成功', 'Signed in to Antigravity')
    : failed
      ? tr('Antigravity 登录失败', 'Antigravity sign-in failed')
      : verifying
        ? tr('正在后台登录验证中…', 'Signing in to Antigravity…')
        : startingState
          ? tr('正在启动 Google 登录…', 'Starting Google sign-in…')
          : awaitingCode
            ? tr('等待 Google 授权码', 'Waiting for Google authorization code')
            : tr('Antigravity 账号已掉线', 'Antigravity session expired');

  const subtitle = succeeded
    ? tr('正在恢复账号套餐与模型列表…', 'Restoring plan details and model list…')
    : failed
      ? login.error || tr('登录未能完成，请点击「重新登录」再试。', 'Sign-in did not complete. Try again.')
      : verifying
        ? isLocal
          ? tr(
              '正在向 Google 验证授权码并写入本机凭据，通常需要几秒钟，请稍候…',
              'Exchanging the authorization code with Google and saving local credentials…',
            )
          : tr(
              '正在由远端主机向 Google 验证授权码并保存凭据，通常需要几秒钟，请稍候…',
              'Remote host is exchanging the authorization code with Google and saving credentials…',
            )
        : startingState
          ? isLocal
            ? tr(
                '正在后台准备认证链接并打开浏览器，请稍候…',
                'Preparing sign-in link and opening your browser…',
              )
            : tr(
                '正在远端 Windows 启动登录并准备 Google 授权链接，请稍候…',
                'Starting sign-in on remote Windows and preparing your Google auth link…',
              )
          : awaitingCode
            ? isLocal
              ? tr(
                  '已在浏览器打开 Google 登录，完成认证后将页面中的授权码粘贴到下方即可。',
                  'Google sign-in opened in your browser. Paste the authorization code from that page below.',
                )
              : tr(
                  '请点击右侧「打开网页」在本机浏览器完成 Google 登录，再将授权码粘贴到下方即可写入远端凭据。',
                  'Click "Open page" on the right to sign in locally, then paste the authorization code below.',
                )
            : tr(
                '后台探测已暂停，重新登录后将自动恢复模型与额度。',
                'Background checks are paused. Sign in again to resume.',
              );

  return (
    <section
      className="agy-relogin-banner"
      data-state={visualState}
      role="status"
      aria-live="polite"
    >
      <div className="agy-relogin-row">
        <span className="agy-relogin-mark" aria-hidden="true">
          {verifying || startingState ? (
            <span className="agy-relogin-spinner" />
          ) : (
            <ProviderMark provider="antigravity" size={16} />
          )}
        </span>
        <div className="agy-relogin-copy">
          <strong>{title}</strong>
          <span>{subtitle}</span>
        </div>
        <div className="agy-relogin-actions">
          {succeeded ? null : showCodeForm ? (
            <>
              {login.session?.auth_url && !verifying ? (
                <a
                  className="agy-relogin-link"
                  href={login.session.auth_url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {tr('打开网页', 'Open page')}
                </a>
              ) : null}
              <Button
                small
                variant="quiet"
                disabled={login.cancelling}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onDismissForceOpen?.();
                  void login.cancel();
                }}
              >
                {tr('取消', 'Cancel')}
              </Button>
            </>
          ) : (
            <>
              <Button
                small
                variant="primary"
                busy={login.starting}
                disabled={login.starting || checking}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void login.start();
                }}
              >
                {failed ? tr('重试登录', 'Try again') : tr('重新登录', 'Sign in')}
              </Button>
              <Button
                small
                variant="quiet"
                busy={checking}
                disabled={login.starting || checking}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void recheck();
                }}
              >
                {tr('重新检测', 'Check again')}
              </Button>
              {(forceOpen || failed) && !unauthenticated ? (
                <Button
                  small
                  variant="quiet"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onDismissForceOpen?.();
                    login.reset();
                  }}
                >
                  {tr('关闭', 'Close')}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {showCodeForm ? (
        <div className="agy-relogin-form">
          <input
            ref={inputRef}
            className="agy-relogin-input"
            type="text"
            autoComplete="off"
            spellCheck={false}
            disabled={verifying}
            value={login.code}
            onChange={(event) => login.setCode(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                void login.submit();
              }
            }}
            placeholder={
              verifying
                ? tr('正在验证授权码，请稍候…', 'Verifying authorization code…')
                : tr(
                    '粘贴浏览器返回的授权码（如 4/0A...）并按 Enter',
                    'Paste the authorization code from the browser (e.g. 4/0A...) and press Enter',
                  )
            }
          />
          <Button
            small
            variant="primary"
            type="button"
            busy={verifying}
            disabled={verifying || !login.code.trim()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void login.submit();
            }}
          >
            {verifying ? tr('正在登录…', 'Signing in…') : tr('完成登录', 'Complete sign-in')}
          </Button>
        </div>
      ) : null}

      {!failed && login.error ? <p className="agy-relogin-error">{login.error}</p> : null}
    </section>
  );
}
