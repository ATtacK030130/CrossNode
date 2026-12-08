import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { claudeAccountSnapshots } from './lib-claude-account-cache.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { Icon } from './ui-icons.tsx';
import { MinimaxVoiceprint } from './ui-minimax-voiceprint.tsx';
import { MINIMAX_MARK } from './ui-provider-mark.tsx';
import './styles-minimax-account.css';

/** The door a MiniMax login came through: the China or Global site, or an API key. */
export type MinimaxChannel = 'cn' | 'global' | 'api_key' | 'signed_in';

/** How a signed-in account reads. `subscription` survives a failed refresh while `region` does not, so
 *  both are read. */
export function minimaxChannel(account: {
  subscription?: string | null;
  region?: string | null;
  auth_method?: string | null;
} | undefined): MinimaxChannel | null {
  if (!account) return null;
  if (account.auth_method === 'api_key') return 'api_key';
  if (account.region === 'en' || account.subscription === 'MiniMax Global') return 'global';
  if (account.region === 'cn') return 'cn';
  return account.subscription ? 'signed_in' : null;
}

/**
 * The MiniMax Code login on this conversation's execution node. Shares the 400 x 42 slot of the Claude,
 * ChatGPT and Antigravity cards; the mark in its gradient tile is also the refresh control. A signed-in card
 * ends in the login's voiceprint, since MiniMax Code reports neither plan nor quota.
 * `turn` is still accepted from callers but no longer read.
 */
export function MinimaxAccount({ profileId, nodeId = 'local' }: { profileId: string; nodeId?: string; turn?: string }) {
  useLocale();
  const isLocal = nodeId === 'local';
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const update = () => {
      if (surface.current) surface.current.dataset.visible = String(!document.hidden);
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  const subscribe = useCallback(
    (listener: () => void) => claudeAccountSnapshots.subscribe(profileId, listener),
    [profileId],
  );
  const snapshot = useCallback(() => claudeAccountSnapshots.snapshot(profileId), [profileId]);
  const account = useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => {
    const cached = claudeAccountSnapshots.snapshot(profileId).data;
    if (cached?.source && cached.source !== 'minimax_acp') void claudeAccountSnapshots.read(profileId);
  }, [profileId]);

  // Access revocation must not retain data from an earlier successful read.
  const httpStatus =
    account.error && typeof account.error === 'object' && 'httpStatus' in account.error
      ? account.error.httpStatus
      : null;
  const denied = httpStatus === 401 || httpStatus === 403;
  const data = !denied && account.data?.source === 'minimax_acp' ? account.data : undefined;
  const stale = !!account.error || !!data?.stale;
  const unauthenticated = data?.status === 'unauthenticated';
  const networkDown = data?.reason === 'NETWORK_UNREACHABLE';
  const unsupported = data?.status === 'unsupported';
  const channel = unauthenticated || unsupported ? null : minimaxChannel(data);
  const profile = data?.profile && data.profile !== 'default' ? data.profile : null;

  const headline = unauthenticated
    ? tr('MiniMax 未登录', 'MiniMax signed out')
    : networkDown
      ? tr('无法连接 MiniMax 服务', 'Cannot reach MiniMax')
      : unsupported
        ? tr('暂不支持账号读取', 'Account lookup unsupported')
        : data?.email
          ? data.email
          : channel === 'api_key'
            ? tr('API Key 认证', 'API key authentication')
            : channel
              ? tr('MiniMax 账号已登录', 'Signed in to MiniMax')
              : account.loading && !data
                ? tr('正在读取账号', 'Reading account')
                : data?.reason === 'ACCOUNT_NOT_CHECKED'
                  ? tr('等待后台读取账号', 'Waiting for account details')
                  : tr('账号状态暂不可用', 'Account status unavailable');

  const where = isLocal ? tr('本机', 'Local') : tr('远端节点', 'Remote');
  const site = data?.region === 'en' || data?.subscription === 'MiniMax Global'
    ? 'Global'
    : data?.region === 'cn'
      ? tr('中国站', 'CN')
      : null;
  const note = unauthenticated
    ? isLocal
      ? tr('终端运行 mcode login 后刷新', 'Run mcode login, then refresh')
      : tr('在远端运行 mcode login 后刷新', 'Run mcode login on the remote host')
    : networkDown
      ? tr('请检查代理或网络连接', 'Check proxy or network')
      : stale
        ? channel
          ? tr('未能更新 · 上次读取', 'Update unavailable · last reading')
          : tr('未能读取账号', 'Account lookup unavailable')
        : [where, 'MiniMax Code', site, profile].filter(Boolean).join(' · ');

  const state = unauthenticated || networkDown || unsupported
    ? 'grounded'
    : account.loading
      ? 'loading'
      : stale
        ? 'stale'
        : data?.status === 'available'
          ? 'available'
          : 'idle';

  return (
    <div
      ref={surface}
      className="mmx-account"
      data-state={state}
      data-unauthenticated={unauthenticated}
      aria-label={isLocal ? tr('本机 MiniMax 账号', 'Local MiniMax account') : tr('远端 MiniMax 账号', 'Remote MiniMax account')}
    >
      <div className="mmx-card" data-badge={unauthenticated || !!channel}>
        <button
          type="button"
          className="mmx-token"
          disabled={account.loading}
          aria-busy={account.loading}
          aria-label={tr('刷新 MiniMax 账号', 'Refresh MiniMax account')}
          onClick={() => void claudeAccountSnapshots.read(profileId, true)}
        >
          <svg className="mmx-token-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d={MINIMAX_MARK} />
          </svg>
          <span className="mmx-token-wave" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          <span className="mmx-token-refresh" aria-hidden="true">
            <Icon name="refresh" size={14} />
          </span>
        </button>
        <div className="mmx-copy">
          <span className="mmx-headline" title={headline}>{headline}</span>
          <span className="mmx-note" title={note}>
            <span className="mmx-eq" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="mmx-note-text">{note}</span>
          </span>
        </div>
        {unauthenticated ? (
          <span className="mmx-signedout">{tr('未登录', 'Signed out')}</span>
        ) : channel ? (
          <MinimaxVoiceprint seed={[nodeId, data?.profile ?? 'default', channel, data?.email ?? ''].join('|')} isLocal={isLocal} />
        ) : null}
      </div>
    </div>
  );
}
