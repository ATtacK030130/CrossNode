import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { read } from './lib-api.ts';
import { claudeAccountSnapshots } from './lib-claude-account-cache.ts';
import { useResource } from './lib-hooks.ts';
import { getLocale, t as tr, useLocale } from './lib-i18n.ts';
import { quotaUsedPercent, type QuotaWindow } from './lib-quota-presentation.ts';
import { Icon } from './ui-icons.tsx';
import { GROK_MARK } from './ui-provider-mark.tsx';
import './styles-grok-account.css';

/** The fields the Grok card reads from `agent_profiles.account` (source `grok_acp`). Typed locally so the card
 *  keeps compiling while the shared account union catches up. */
interface GrokAccountData {
  source?: string;
  status?: string;
  reason?: string | null;
  stale?: boolean;
  email?: string | null;
  subscription?: string | null;
  plan?: string | null;
  auth_method?: string | null;
}

export type GrokTier = { key: string; label: string; rank: 0 | 1 | 2 | 3 | 4 };

/** Grok subscription tiers climb Plus → Premium → Super → Ultra; the rank is drawn as orbit dots, never as
 *  colour. Unrecognised plans are humanised and carry no dots. */
export function grokTier(plan: string | null | undefined): GrokTier | null {
  const raw = plan?.trim();
  if (!raw) return null;
  const key = raw.toLowerCase().replace(/^(super)?grok[\s_-]*/, (m, sup) => (sup ? 'super' : '')).replace(/[\s_-]+/g, '');
  switch (key) {
    case 'free':
    case 'basic':
      return { key: 'free', label: 'Free', rank: 0 };
    case 'plus':
      return { key: 'plus', label: 'Plus', rank: 1 };
    case 'premium':
      return { key: 'premium', label: 'Premium', rank: 2 };
    case 'premium+':
    case 'premiumplus':
      return { key: 'premium', label: 'Premium+', rank: 2 };
    case 'super':
      return { key: 'super', label: 'Super', rank: 3 };
    case 'ultra':
    case 'heavy':
    case 'superheavy':
      return { key: 'ultra', label: 'Ultra', rank: 4 };
    default:
      return {
        key: 'other',
        label: raw.split(/[_\s-]+/).filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join(' '),
        rank: 0,
      };
  }
}

function isGrokSource(source: string | undefined): boolean {
  return typeof source === 'string' && source.startsWith('grok');
}

/** Grok meters one shared weekly allowance; fall back to any percent window if the id ever changes. */
export function grokWeeklyWindow(windows: readonly QuotaWindow[] | undefined): QuotaWindow | null {
  if (!windows?.length) return null;
  return (
    windows.find((w) => w.id === 'weekly' || w.id === 'seven_day' || w.window_minutes === 10080) ??
    windows.find((w) => w.unit === 'percent' && w.id !== 'extra_usage') ??
    null
  );
}

function resetLabel(resetsAt: string | null | undefined, now = Date.now()): string | null {
  const at = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(at)) return null;
  const locale = getLocale();
  const when = at - now < 24 * 3600_000
    ? new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
    : new Date(at).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' });
  return tr(`${when} 重置`, `resets ${when}`);
}

/** The four orbit dots behind the tier name: filled up to the plan's rank. Static, 4px discs. */
function TierOrbit({ rank }: { rank: number }) {
  return (
    <span className="gk-tier-orbit" aria-hidden="true">
      {[1, 2, 3, 4].map((step) => (
        <i key={step} data-on={step <= rank ? 'true' : undefined} />
      ))}
    </span>
  );
}

/**
 * The Grok Build login on this conversation's execution node, in the shared 400 × 42 account slot.
 * Unlike MiniMax, Grok reports its plan and one weekly allowance, so the card ends in a fixed-width
 * plate: the tier on top and the weekly meter beneath. The obsidian token is also the refresh control.
 * Nothing moves at rest; only a read in flight runs the token's orbit.
 */
export function GrokAccount({
  profileId,
  nodeId = 'local',
  projectId,
  turn,
}: {
  profileId: string;
  nodeId?: string;
  projectId?: string | null;
  turn?: string | null;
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
    const cached = claudeAccountSnapshots.snapshot(profileId).data as GrokAccountData | undefined;
    if (cached?.source && !isGrokSource(cached.source)) void claudeAccountSnapshots.read(profileId);
  }, [profileId]);

  // The weekly allowance moves with every finished turn, so the turn stamp is part of the key.
  const forceQuota = useRef(false);
  const quotaKey = projectId ? `grok-quota:${projectId}:${profileId}:${turn ?? ''}` : null;
  const quota = useResource(quotaKey, (signal) => {
    const refresh = forceQuota.current;
    forceQuota.current = false;
    return read('dashboard.profile_quota', { project_id: projectId!, agent_profile_id: profileId, refresh }, signal);
  });

  // Access revocation must not retain data from an earlier successful read.
  const httpStatus =
    account.error && typeof account.error === 'object' && 'httpStatus' in account.error
      ? account.error.httpStatus
      : null;
  const denied = httpStatus === 401 || httpStatus === 403;
  const raw = !denied ? (account.data as GrokAccountData | undefined) : undefined;
  const data = raw && isGrokSource(raw.source) ? raw : undefined;
  const stale = !!account.error || !!data?.stale;
  const unauthenticated = data?.status === 'unauthenticated';
  const networkDown = data?.reason === 'NETWORK_UNREACHABLE';
  const unsupported = data?.status === 'unsupported';
  const apiKey = data?.auth_method === 'api_key' || data?.auth_method === 'xai_api_key';
  const signedIn = data?.status === 'available' && !unauthenticated;
  const tier = unauthenticated || unsupported ? null : grokTier(data?.subscription ?? data?.plan);

  const snapshotQuota = !denied && quota.data?.quota.status === 'available' ? quota.data.quota : undefined;
  const weekly = signedIn ? grokWeeklyWindow(snapshotQuota?.windows) : null;
  const usedRaw = weekly ? quotaUsedPercent(weekly) : null;
  const resetMs = weekly?.resets_at ? Date.parse(weekly.resets_at) : NaN;
  // A window whose reset has passed is a fresh week until the next reading says otherwise.
  const used = usedRaw === null ? null : Number.isFinite(resetMs) && resetMs <= Date.now() ? 0 : usedRaw;
  const level = used === null ? undefined : weekly?.limited || used >= 100 ? 'full' : used >= 80 ? 'high' : 'normal';
  const reset = weekly && used !== null && !(Number.isFinite(resetMs) && resetMs <= Date.now()) ? resetLabel(weekly.resets_at) : null;

  const headline = unauthenticated
    ? tr('Grok 未登录', 'Grok signed out')
    : networkDown
      ? tr('无法连接 Grok 服务', 'Cannot reach Grok')
      : unsupported
        ? tr('暂不支持账号读取', 'Account lookup unsupported')
        : data?.email
          ? data.email
          : apiKey
            ? tr('xAI API Key 认证', 'xAI API key authentication')
            : signedIn
              ? tr('Grok 账号已登录', 'Signed in to Grok')
              : account.loading && !data
                ? tr('正在读取账号', 'Reading account')
                : data?.reason === 'ACCOUNT_NOT_CHECKED'
                  ? tr('等待后台读取账号', 'Waiting for account details')
                  : tr('账号状态暂不可用', 'Account status unavailable');

  const where = isLocal ? tr('本机', 'Local') : tr('远端节点', 'Remote');
  const note = unauthenticated
    ? isLocal
      ? tr('终端运行 grok login 后刷新', 'Run grok login, then refresh')
      : tr('在远端运行 grok login 后刷新', 'Run grok login on the remote host')
    : networkDown
      ? tr('请检查代理或网络连接', 'Check proxy or network')
      : stale
        ? data?.email || tier
          ? tr('未能更新 · 上次读取', 'Update unavailable · last reading')
          : tr('未能读取账号', 'Account lookup unavailable')
        : [where, 'Grok Build', reset && tr(`周额度 ${reset}`, `weekly ${reset}`)].filter(Boolean).join(' · ');

  const loading = account.loading || quota.loading;
  const state = unauthenticated || networkDown || unsupported
    ? 'grounded'
    : account.loading
      ? 'loading'
      : stale
        ? 'stale'
        : signedIn
          ? 'available'
          : 'idle';

  const percentText = used === null
    ? null
    : new Intl.NumberFormat(getLocale(), { maximumFractionDigits: used > 0 && used < 1 ? 1 : 0 }).format(used) + '%';
  const plateLabel = tier
    ? tr(`Grok ${tier.label} 套餐`, `Grok ${tier.label} plan`) +
      (percentText ? tr(`，本周已用 ${percentText}`, `, ${percentText} of this week used`) : '')
    : undefined;

  return (
    <div
      ref={surface}
      className="gk-account"
      data-provider="grok"
      data-state={state}
      data-unauthenticated={unauthenticated}
      aria-label={isLocal ? tr('本机 Grok 账号', 'Local Grok account') : tr('远端 Grok 账号', 'Remote Grok account')}
    >
      <div className="gk-card" data-badge={unauthenticated || !!tier}>
        <button
          type="button"
          className="gk-token"
          disabled={loading}
          aria-busy={loading}
          aria-label={tr('刷新 Grok 账号与额度', 'Refresh Grok account and allowance')}
          onClick={() => {
            void claudeAccountSnapshots.read(profileId, true);
            forceQuota.current = true;
            quota.reload();
          }}
        >
          <svg className="gk-token-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d={GROK_MARK} fillRule="evenodd" />
          </svg>
          <svg className="gk-token-orbit" viewBox="0 0 30 30" aria-hidden="true" focusable="false">
            <circle cx="15" cy="15" r="12" pathLength={100} transform="rotate(-90 15 15)" />
          </svg>
          <span className="gk-token-refresh" aria-hidden="true">
            <Icon name="refresh" size={14} />
          </span>
        </button>
        <div className="gk-copy">
          <span className="gk-headline" title={headline}>{headline}</span>
          <span className="gk-note" title={note}>
            <svg className="gk-glyph" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
              <circle cx="5" cy="5" r="3.6" />
              <path d="M1.6 8.4 8.4 1.6" />
            </svg>
            <span className="gk-note-text">{note}</span>
          </span>
        </div>
        {unauthenticated ? (
          <span className="gk-signedout">{tr('未登录', 'Signed out')}</span>
        ) : tier ? (
          <span
            className="gk-plate"
            data-tier={tier.key}
            data-meter={used === null ? 'none' : 'weekly'}
            data-level={level}
            role="img"
            aria-label={plateLabel}
            title={plateLabel}
          >
            <span className="gk-plan">
              <span className="gk-plan-brand">Grok</span>
              <b className="gk-plan-tier">{tier.label}</b>
              {tier.rank ? <TierOrbit rank={tier.rank} /> : null}
            </span>
            {used !== null ? (
              <span className="gk-meter">
                <span className="gk-meter-track">
                  <span className="gk-meter-fill" style={{ width: `${Math.max(0, Math.min(100, used))}%` }} />
                </span>
                <span className="gk-meter-value">{percentText}</span>
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
    </div>
  );
}
