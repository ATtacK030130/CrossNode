import { useCallback, useEffect, useRef, useSyncExternalStore, type CSSProperties } from 'react';
import { claudeAccountSnapshots } from './lib-claude-account-cache.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { Icon } from './ui-icons.tsx';
import { ZCODE_MARK } from './ui-provider-mark.tsx';
import './styles-minimax-account.css';

interface ZcodeAccountData {
  source?: string;
  status?: string;
  reason?: string | null;
  stale?: boolean;
  email?: string | null;
  subscription?: string | null;
  plan?: string | null;
  region?: string | null;
  auth_method?: string | null;
  profile?: string | null;
  message?: string | null;
}

const ZCODE_ACCOUNT_STYLE = {
  '--mmx-rose': '#3B82F6',
  '--mmx-orange': '#6366F1',
} as CSSProperties;

function isZcodeSource(source: string | undefined): boolean {
  return typeof source === 'string' && source.startsWith('zcode');
}

/**
 * Lightweight ZCode account strip for the conversation header. Mirrors the 400 x 42 slot and
 * refresh affordance of the other provider account cards while staying clean and static at rest.
 */
export function ZcodeAccountStrip({
  profileId,
  nodeId = 'local',
}: {
  profileId: string;
  nodeId?: string;
  turn?: string;
}) {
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
    const cached = claudeAccountSnapshots.snapshot(profileId).data as ZcodeAccountData | undefined;
    if (cached?.source && !isZcodeSource(cached.source)) void claudeAccountSnapshots.read(profileId);
  }, [profileId]);

  const httpStatus =
    account.error && typeof account.error === 'object' && 'httpStatus' in account.error
      ? account.error.httpStatus
      : null;
  const denied = httpStatus === 401 || httpStatus === 403;
  const raw = !denied ? (account.data as ZcodeAccountData | undefined) : undefined;
  const data = raw && isZcodeSource(raw.source) ? raw : undefined;
  const stale = !!account.error || !!data?.stale;
  const unauthenticated = data?.status === 'unauthenticated';
  const networkDown = data?.reason === 'NETWORK_UNREACHABLE';
  const unsupported = data?.status === 'unsupported';
  const signedIn = !unauthenticated && !unsupported && !networkDown && data?.status === 'available';

  const planLabel = data?.subscription || data?.plan || null;
  const badgeText = !signedIn
    ? null
    : data?.auth_method === 'api_key'
      ? 'API Key'
      : planLabel || 'ZCode';

  const headline = unauthenticated
    ? tr('ZCode 未登录', 'ZCode signed out')
    : networkDown
      ? tr('无法连接 ZCode 服务', 'Cannot reach ZCode')
      : unsupported
        ? tr('暂不支持账号读取', 'Account lookup unsupported')
        : data?.email
          ? data.email
          : data?.auth_method === 'api_key'
            ? tr('API Key 认证', 'API key authentication')
            : signedIn
              ? tr('ZCode 账号已登录', 'Signed in to ZCode')
              : account.loading && !data
                ? tr('正在读取账号', 'Reading account')
                : data?.reason === 'ACCOUNT_NOT_CHECKED'
                  ? tr('等待后台读取账号', 'Waiting for account details')
                  : tr('账号状态暂不可用', 'Account status unavailable');

  const where = isLocal ? tr('本机', 'Local') : tr('远端节点', 'Remote');
  const note = unauthenticated
    ? isLocal
      ? tr('在终端登录 ZCode 后刷新', 'Sign in with ZCode, then refresh')
      : tr('在远端登录 ZCode 后刷新', 'Sign in with ZCode on the remote host')
    : networkDown
      ? tr('请检查代理或网络连接', 'Check proxy or network')
      : stale
        ? signedIn
          ? tr('未能更新 · 上次读取', 'Update unavailable · last reading')
          : tr('未能读取账号', 'Account lookup unavailable')
        : [where, 'ZCode', data?.region].filter(Boolean).join(' · ');

  const state = unauthenticated || networkDown || unsupported
    ? 'grounded'
    : account.loading
      ? 'loading'
      : stale
        ? 'stale'
        : signedIn
          ? 'available'
          : 'idle';

  return (
    <div
      ref={surface}
      className="mmx-account"
      style={ZCODE_ACCOUNT_STYLE}
      data-provider="zcode"
      data-state={state}
      data-unauthenticated={unauthenticated}
      aria-label={isLocal ? tr('本机 ZCode 账号', 'Local ZCode account') : tr('远端 ZCode 账号', 'Remote ZCode account')}
    >
      <div className="mmx-card" data-badge={unauthenticated || !!badgeText}>
        <button
          type="button"
          className="mmx-token"
          disabled={account.loading}
          aria-busy={account.loading}
          aria-label={tr('刷新 ZCode 账号', 'Refresh ZCode account')}
          onClick={() => void claudeAccountSnapshots.read(profileId, true)}
        >
          <svg className="mmx-token-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d={ZCODE_MARK} />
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
            <span className="mmx-note-text">{note}</span>
          </span>
        </div>
        {unauthenticated ? (
          <span className="mmx-signedout">{tr('未登录', 'Signed out')}</span>
        ) : badgeText ? (
          <span
            className="mmx-voiceprint"
            style={{ fontSize: 12, fontWeight: 600, color: 'var(--mmx-rose)' }}
            title={badgeText}
          >
            {badgeText}
          </span>
        ) : null}
      </div>
    </div>
  );
}
