import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { claudeAccountSnapshots } from './lib-claude-account-cache.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { Icon } from './ui-icons.tsx';
import { ProviderMark } from './ui-provider-mark.tsx';
import './styles-antigravity-account.css';

function antigravityTierKind(plan: string | undefined, tierId: string | null | undefined) {
  const combined = `${plan ?? ''} ${tierId ?? ''}`.toLowerCase();
  if (combined.includes('ultra')) return 'ultra';
  if (combined.includes('pro')) return 'pro';
  return 'other';
}

/** "Google AI Ultra" → ["Google AI ", "Ultra"] so the tier word can carry the aurora foil on its own. */
function splitPlan(plan: string): [string, string] {
  const match = /^(.*?)\b((?:ultra|pro)\b.*)$/i.exec(plan);
  return match ? [match[1], match[2]] : ['', plan];
}

function AntigravityPlanBadge({
  plan,
  tierId,
  stamp,
}: {
  plan: string;
  tierId: string | null;
  stamp: string;
}) {
  const badge = useRef<HTMLSpanElement>(null);
  const seen = useRef<string | null>(null);
  const tier = antigravityTierKind(plan, tierId);
  const [prefix, tierWord] = splitPlan(plan);

  useEffect(() => {
    const node = badge.current;
    if (!node) return;
    const previous = seen.current;
    seen.current = stamp;
    delete node.dataset.sweep;
    if (previous === null || previous === stamp || tier === 'other') return;
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    void node.offsetWidth;
    node.dataset.sweep = 'true';
    const done = (event: AnimationEvent) => {
      if (event.animationName === 'agy-plan-pulse') delete node.dataset.sweep;
    };
    node.addEventListener('animationend', done);
    return () => node.removeEventListener('animationend', done);
  }, [stamp, tier]);

  return (
    <span
      ref={badge}
      className="agy-plan"
      data-tier={tier}
    >
      {tier === 'ultra' && (
        <span className="agy-plan-motes" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
      <span className="agy-plan-label">
        {prefix && <span className="agy-plan-prefix">{prefix}</span>}
        <span className="agy-plan-tier">{tierWord}</span>
      </span>
    </span>
  );
}

/**
 * Dedicated top-bar account & subscription status for local Antigravity CLI.
 * Models Antigravity's native ACP tier + keyring login state independently of
 * Claude / Codex auth status.
 */
export function AntigravityAccount({
  profileId,
  isLocal = true,
  onRelogin,
}: {
  profileId: string;
  isLocal?: boolean;
  onRelogin?: () => void;
}) {
  useLocale();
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
    if (cached?.source && cached.source !== 'antigravity_acp') {
      void claudeAccountSnapshots.read(profileId);
    }
  }, [profileId]);

  const httpStatus =
    account.error && typeof account.error === 'object' && 'httpStatus' in account.error
      ? account.error.httpStatus
      : null;
  const denied = httpStatus === 401 || httpStatus === 403;
  const data =
    denied || !account.data || account.data.source !== 'antigravity_acp' ? undefined : account.data;
  const stale = !!account.error || !!data?.stale;
  const unauthenticated = data?.status === 'unauthenticated';
  const networkDown = data?.reason === 'NETWORK_UNREACHABLE';
  const plan = data?.subscription?.trim() || null;

  const headline = unauthenticated
    ? tr('Antigravity 未登录', 'Antigravity signed out')
    : networkDown
      ? tr('无法连接 Google 服务', 'Cannot reach Google')
      : data?.status === 'unsupported'
        ? tr('暂不支持账号读取', 'Account lookup unsupported')
        : data?.email
          ? data.email
          : data?.status === 'available'
            ? tr('Google 账号已登录', 'Signed in with Google')
            : account.loading && !data
              ? tr('正在读取账号', 'Reading account')
              : data?.reason === 'ACCOUNT_NOT_CHECKED'
                ? tr('等待后台读取账号', 'Waiting for account details')
                : tr('账号状态暂不可用', 'Account status unavailable');

  const note = unauthenticated
    ? isLocal
      ? tr('账号已掉线 · 请重新登录', 'Session expired · sign in again')
      : onRelogin
        ? tr('远端未登录 · 点击重新登录', 'Remote signed out · click Sign in')
        : tr('远端未登录 · 请在远端主机登录 Antigravity CLI', 'Remote signed out · sign in on remote host')
    : networkDown
      ? tr('请检查代理或网络连接', 'Check proxy or network')
      : stale
        ? data?.email || plan
          ? tr('未能更新 · 上次读取', 'Update unavailable · last reading')
          : tr('未能读取账号', 'Account lookup unavailable')
        : isLocal
          ? tr('本机 · Antigravity CLI', 'Local · Antigravity CLI')
          : tr('远端 Windows · Antigravity CLI', 'Remote Windows · Antigravity CLI');

  const grounded = unauthenticated || networkDown || data?.status === 'unsupported';
  const hasBadge = unauthenticated ? true : !!plan || data?.status === 'available';

  return (
    <div
      ref={surface}
      className="agy-account"
      data-status={unauthenticated ? 'unauthenticated' : (data?.status ?? 'loading')}
      data-grounded={grounded}
      data-stale={stale}
      aria-label={isLocal ? tr('本机 Antigravity 账号', 'Local Antigravity account') : tr('远端 Antigravity 账号', 'Remote Antigravity account')}
    >
      <div className="agy-capsule" data-badge={hasBadge}>
        {/* The orb doubles as the refresh control: hovering turns the arch into the refresh arrow. */}
        <button
          type="button"
          className="agy-orb-well"
          disabled={account.loading}
          aria-busy={account.loading}
          aria-label={tr('刷新 Antigravity 账号', 'Refresh Antigravity account')}
          onClick={() => {
            void claudeAccountSnapshots.read(profileId, true);
          }}
        >
          <span className="agy-orb" aria-hidden="true">
            <ProviderMark provider="antigravity" size={16} />
            <span className="agy-orb-refresh">
              <Icon name="refresh" size={14} />
            </span>
          </span>
        </button>
        <div className="agy-account-copy">
          <span className="agy-account-identity">
            {headline}
          </span>
          <span className="agy-account-note">
            <span className="agy-signal" aria-hidden="true" />
            <span className="agy-account-note-text">{note}</span>
          </span>
        </div>
        {unauthenticated ? (
          onRelogin ? (
            <button type="button" className="agy-account-relogin-pill" onClick={onRelogin}>
              {tr('重新登录', 'Sign in')}
            </button>
          ) : (
            <span className="agy-account-signedout-pill">{tr('未登录', 'Signed out')}</span>
          )
        ) : plan ? (
          <AntigravityPlanBadge
            plan={plan}
            tierId={data?.tier_id ?? null}
            stamp={[data?.email ?? '', plan, data?.tier_id ?? ''].join('|')}
          />
        ) : data?.status === 'available' ? (
          <span className="agy-plan" data-tier="other">
            <span className="agy-plan-label">{tr('已登录', 'Signed in')}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
}
