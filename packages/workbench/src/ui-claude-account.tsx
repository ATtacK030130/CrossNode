import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { claudeAccountSnapshots } from './lib-claude-account-cache.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { Icon } from './ui-icons.tsx';
import { CLAUDE_MARK, ProviderMark } from './ui-provider-mark.tsx';
import './styles-claude-account.css';
import './styles-claude-letter.css';
import './styles-codex-card.css';

/** Personal ChatGPT plans climb entry → standard → premium; workspace plans belong to an organisation. */
export type CodexRank = 'entry' | 'standard' | 'premium' | 'workspace';
/** Claude plans keep their bookplate tiers; Codex reads the ChatGPT plan type from account/read. */
const CLAUDE_PLANS: Record<string, string> = { pro: 'Pro', max: 'Max', ultra: 'Ultra' };
const CODEX_PLANS: Record<string, [label: string, rank: CodexRank]> = {
  free: ['Free', 'entry'],
  go: ['Go', 'entry'],
  plus: ['Plus', 'standard'],
  prolite: ['Pro Lite', 'standard'],
  pro_lite: ['Pro Lite', 'standard'],
  pro: ['Pro', 'premium'],
  max: ['Max', 'premium'],
  ultra: ['Ultra', 'premium'],
  team: ['Team', 'workspace'],
  business: ['Business', 'workspace'],
  enterprise: ['Enterprise', 'workspace'],
  edu: ['Edu', 'workspace'],
};
/** Seat or billing modifiers ChatGPT appends to a workspace plan, e.g. `business_prolite`. */
export type CodexSeat = 'prolite' | 'usage';
const CODEX_SEATS: [suffix: string, seat: CodexSeat][] = [['_usage_based', 'usage'], ['_pro_lite', 'prolite'], ['_prolite', 'prolite']];

/** Reads a ChatGPT plan string such as `self_serve_business_prolite`: the `self_serve_` purchase channel is
 *  dropped and a trailing seat or billing modifier is split off. Unrecognised plans are humanised, never shown
 *  raw. `unknown` (ChatGPT exposes no plan) yields nothing. */
export function codexPlan(plan: string | undefined): { tier: string; label: string; rank?: CodexRank; seat?: CodexSeat } | undefined {
  const raw = plan?.trim().toLowerCase();
  if (!raw || raw === 'unknown') return undefined;
  let base = raw.replace(/^self_serve_/, '');
  let seat: CodexSeat | undefined;
  for (const [suffix, kind] of CODEX_SEATS) {
    const head = base.slice(0, -suffix.length);
    if (base.endsWith(suffix) && CODEX_PLANS[head]) { base = head; seat = kind; break; }
  }
  const entry = CODEX_PLANS[base];
  if (entry) return { tier: base, label: entry[0], rank: entry[1], seat };
  return { tier: 'other', label: raw.split(/[_\s-]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(' ') };
}

/** Maps a raw subscription string to the badge tier, display label, and (Codex only) visual rank. */
export function subscriptionPlan(provider: 'claude' | 'codex', plan: string | undefined): { tier: string; label: string | undefined; rank?: CodexRank } {
  if (provider === 'codex') {
    const parsed = codexPlan(plan);
    return parsed ? { tier: parsed.tier, label: parsed.label, rank: parsed.rank } : { tier: 'other', label: undefined };
  }
  const known = plan?.toLowerCase();
  const label = known ? CLAUDE_PLANS[known] : undefined;
  return label ? { tier: known!, label } : { tier: 'other', label: plan };
}

/** A small office building, marking a note line that names the ChatGPT workspace. */
function OrgGlyph() {
  return <svg className="gx-note-org" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
    <path d="M2.5 10.5v-8h4.5v8M7 5h2.5v5.5M1.25 10.5h9.5M4 4.5h1.5M4 6.5h1.5M4 8.5h1.5"/>
  </svg>;
}

/** The badge changes only when the displayed account or plan changes. */
function SubscriptionBadge({ tier, label, stamp, provider, rank }: {tier: string; label: string; stamp: string;provider:'claude'|'codex'; rank?: CodexRank}) {
  const badge = useRef<HTMLSpanElement>(null);
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const node = badge.current!;
    const previous = seen.current;
    seen.current = stamp;
    delete node.dataset.sweep;
    // The first reading arrives quietly; only a newer one spins.
    if (previous === null || previous === stamp || tier === 'other') return;
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    void node.offsetWidth; // restart the spin when readings arrive back to back
    node.dataset.sweep = 'true';
    const done = (event: AnimationEvent) => { if (event.animationName === 'gx-plan-spin' || event.animationName === 'cl-plan-spin') delete node.dataset.sweep; };
    node.addEventListener('animationend', done);
    return () => node.removeEventListener('animationend', done);
  }, [stamp, tier]);
  const known = tier !== 'other';
  // Claude: a bookplate in paper or kiln-fired clay, serif "Claude Max" with a hand-drawn stroke under the tier.
  if (provider === 'claude') return <span ref={badge} className="cl-plan" data-tier={tier}>
    {known && <svg className="cl-plan-spark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={CLAUDE_MARK}/></svg>}
    <span className="cl-plan-label">{known ? <>Claude <b className="cl-plan-tier">{label}<svg className="cl-plan-stroke" viewBox="0 0 40 6" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path pathLength={1} d="M1.5 4.6C9 2.4 23 1.5 38.5 3.1"/></svg></b></> : label}</span>
  </span>;
  // ChatGPT: a monochrome pill. The blossom leads every known plan; workspace plans seat it in an ink disc.
  return <span ref={badge} className="gx-plan" data-tier={tier} data-rank={known ? rank : undefined} title={label}>
    {known && <span className="gx-plan-mark"><ProviderMark provider="codex" size={12}/></span>}
    <span className="gx-plan-label">{known ? <><span className="gx-plan-brand">ChatGPT</span> <b className="gx-plan-tier">{label}</b></> : label}</span>
  </span>;
}

/** Current server login, independent of the identity held by an existing conversation. */
export function ClaudeAccount({ profileId, provider='claude' }: { profileId: string;provider?:'claude'|'codex' }) {
  useLocale();
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const update = () => { if (surface.current) surface.current.dataset.visible = String(!document.hidden); };
    update(); document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const subscribe = useCallback((listener: () => void) => claudeAccountSnapshots.subscribe(profileId, listener), [profileId]);
  const snapshot = useCallback(() => claudeAccountSnapshots.snapshot(profileId), [profileId]);
  const account = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    const cached=claudeAccountSnapshots.snapshot(profileId).data;
    const expected=provider==='codex'?'codex_account_read':'claude_auth_status';
    if(cached?.source && cached.source!==expected) void claudeAccountSnapshots.read(profileId);
  }, [profileId,provider]);
  // Access revocation must not retain personal data from an earlier successful read.
  const httpStatus = account.error && typeof account.error === 'object' && 'httpStatus' in account.error ? account.error.httpStatus : null;
  const denied = httpStatus === 401 || httpStatus === 403;
  const expectedSource=provider==='codex'?'codex_account_read':'claude_auth_status';
  const data = denied || account.data?.source && account.data.source!==expectedSource ? undefined : account.data;
  const stale = !!account.error || !!data?.stale;
  const plan = data?.subscription?.trim();
  const runtimeScoped=data?.reason==='ACCOUNT_RUNTIME_SCOPED';
  const status = runtimeScoped ? tr('账号仅属于当前运行实例，无法用于成员账号快照。','This account belongs only to the current runtime and cannot represent the agent account snapshot.')
    : data?.status === 'unauthenticated' ? provider==='codex'?tr('Codex 未登录', 'Codex is signed out'):tr('Claude 未登录', 'Claude is signed out')
    : data?.status === 'unsupported' ? tr('暂不支持账号读取', 'Account lookup unsupported')
    : ['api_key','api_key_helper','apiKey'].includes(data?.auth_method??'') ? tr('API 认证', 'API authentication')
    : data?.auth_method === 'external_provider' ? tr('使用当前模型服务认证', 'Using configured provider authentication')
    : data?.auth_method === 'amazonBedrock' ? 'Amazon Bedrock'
    : data?.auth_method === 'gcp' ? 'Google Cloud'
    : provider==='codex' && data?.status==='available' && data.auth_method==='chatgpt' ? tr('ChatGPT 账号已登录', 'Signed in with ChatGPT')
    : account.loading && !data ? tr('正在读取账号', 'Reading account')
    : data?.reason === 'ACCOUNT_NOT_CHECKED' ? tr('等待后台读取账号', 'Waiting for account details')
    : tr('账号信息暂不可用', 'Account details unavailable');
  const workspace = data && 'workspace_name' in data && typeof data.workspace_name==='string' ? data.workspace_name : null;
  const grounded = runtimeScoped || data?.status === 'unauthenticated' || data?.status === 'unsupported';
  const state = grounded ? 'grounded' : account.loading ? 'loading' : stale ? 'stale' : data?.status === 'available' ? 'available' : 'idle';
  if (provider === 'claude') {
    const { tier, label } = subscriptionPlan(provider, plan);
    const badgeEl = runtimeScoped ? null : label ? <SubscriptionBadge tier={tier} label={label} stamp={[provider,data?.email, plan].join('|')} provider={provider}/>
      : data?.status === 'available' ? <span className="cl-plan" data-tier="other">{tr('套餐未知', 'Unknown plan')}</span> : null;
    // A letter on warm paper: the spark pressed into a clay seal, serif notes, and the Claude Code spinner glyph as its pulse.
    // The seal doubles as the refresh control: hovering lifts the spark and shows the refresh arrow, and reading spins the spark.
    return <div ref={surface} className="claude-account cl-account" data-provider="claude" data-state={state} data-unauthenticated={data?.status === 'unauthenticated'} aria-label={tr('服务器当前 Claude 账号', 'Current server Claude account')}>
      <div className="cl-card" data-badge={!!badgeEl}>
        <button type="button" className="cl-seal" disabled={account.loading} aria-busy={account.loading}
          aria-label={tr('刷新 Claude 账号', 'Refresh Claude account')}
          onClick={() => { void claudeAccountSnapshots.read(profileId, true); }}>
          <svg className="cl-seal-spark" viewBox="0 0 24 24" focusable="false" aria-hidden="true"><path d={CLAUDE_MARK}/></svg>
          <span className="cl-seal-refresh" aria-hidden="true"><Icon name="refresh" size={14} /></span>
        </button>
        <div className="cl-copy">
          <span className="cl-email">{runtimeScoped?status:data?.email || status}</span>
          <span className="cl-note">
            <span className="cl-glyph" aria-hidden="true"/>
            <span className="cl-note-text">{runtimeScoped?tr('仅限当前运行实例','Current runtime only'):stale ? data?.email || plan ? tr('未能更新 · 上次读取', 'Update unavailable · last reading') : tr('未能读取账号', 'Account lookup unavailable') : workspace ? tr('服务器当前账号 · ', 'Current server account · ')+workspace : tr('服务器当前账号', 'Current server account')}</span>
          </span>
        </div>
        {badgeEl}
      </div>
    </div>;
  }
  // ChatGPT: the same 400 × 42 slot as the Claude letter, in OpenAI's monochrome. The blossom sits in an ink
  // token that doubles as the refresh control; the status dot breathes like ChatGPT's streaming cursor.
  const parsed = codexPlan(plan);
  const inWorkspace = parsed?.rank === 'workspace' && !stale && !runtimeScoped;
  const seat = parsed?.seat === 'prolite' ? tr('Pro Lite 席位', 'Pro Lite seat') : parsed?.seat === 'usage' ? tr('按量计费', 'Usage-based billing') : null;
  const note = runtimeScoped ? tr('仅限当前运行实例', 'Current runtime only')
    : stale ? data?.email || plan ? tr('未能更新 · 上次读取', 'Update unavailable · last reading') : tr('未能读取账号', 'Account lookup unavailable')
    : inWorkspace ? [workspace ?? tr('工作区', 'Workspace'), seat].filter(Boolean).join(' · ')
    : workspace ? tr('服务器当前账号 · ', 'Current server account · ')+workspace : tr('服务器当前账号', 'Current server account');
  // No plan reported: the card simply ends after the copy, with no placeholder pill.
  const badgeEl = runtimeScoped || !parsed ? null : <SubscriptionBadge tier={parsed.tier} label={parsed.label} stamp={[provider,data?.email, plan].join('|')} provider="codex" rank={parsed.rank}/>;
  return <div ref={surface} className="claude-account gx-account" data-provider="codex" data-state={state} data-unauthenticated={data?.status === 'unauthenticated'} aria-label={tr('服务器当前 Codex 账号', 'Current server Codex account')}>
    <div className="gx-card" data-badge={!!badgeEl}>
      <button type="button" className="gx-token" disabled={account.loading} aria-busy={account.loading}
        aria-label={tr('刷新 Codex 账号', 'Refresh Codex account')}
        onClick={() => { void claudeAccountSnapshots.read(profileId, true); }}>
        <span className="gx-token-mark"><ProviderMark provider="codex" size={17}/></span>
        <span className="gx-token-refresh" aria-hidden="true"><Icon name="refresh" size={14} /></span>
      </button>
      <div className="gx-copy">
        <span className="gx-email" title={runtimeScoped ? status : data?.email || status}>{runtimeScoped ? status : data?.email || status}</span>
        <span className="gx-note" title={note}>
          {inWorkspace ? <OrgGlyph/> : <span className="gx-dot" aria-hidden="true"/>}
          <span className="gx-note-text">{note}</span>
        </span>
      </div>
      {badgeEl}
    </div>
  </div>;
}
