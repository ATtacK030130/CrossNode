import { useAgentProfiles } from './lib-catalog-resources.ts';
import { useEffect, useRef, useState } from 'react';
import { mutate, read, toApiError, type ApiError, type Data, type Params } from './lib-api.ts';
import { useResource, useRoute } from './lib-hooks.ts';
import { t, useLocale } from './lib-i18n.ts';
import { clock } from './lib-format.ts';
import { Button, CopyId, Dialog, ErrorNote, Field, Notice, Pill, useAction } from './ui-kit.tsx';
import { Select } from './ui-select.tsx';
import {
  AGENT_PROVIDERS,
  AgentProviderPicker,
  type AgentProviderId,
} from './form-extension-import.tsx';

type InstallJob = Data<'skills.install'>;
type InstallScope = NonNullable<Params<'skills.install'>['scope']>;
type ScopeChoice = 'providers' | 'library' | 'project' | 'agent' | 'global';
const active = (job: InstallJob) => job.state === 'downloading' || job.state === 'authentication_required';

// Authentication links are data from the service, never executable protocols.
function loginUrl(value: string | undefined) {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function stateLabel(state: InstallJob['state']) {
  switch (state) {
    case 'downloading': return t('正在下载', 'Downloading');
    case 'authentication_required': return t('等待登录', 'Waiting for sign-in');
    case 'installed': return t('已安装', 'Installed');
    case 'failed': return t('安装失败', 'Installation failed');
    case 'cancelled': return t('已取消', 'Cancelled');
  }
}

export function SkillInstallDialog({ onClose, onInstalled }: { onClose: () => void; onInstalled: () => void }) {
  useLocale();
  const [route] = useRoute();
  const projects = useResource('skill-install-projects', signal => read('projects.list', {}, signal));
  const profiles = useAgentProfiles(false);
  const [source, setSource] = useState('');
  const [scope, setScope] = useState<ScopeChoice>(route.project ? 'project' : 'providers');
  const [target, setTarget] = useState(route.project ?? '');
  const [selectedProviders, setSelectedProviders] = useState<AgentProviderId[]>([
    ...AGENT_PROVIDERS,
  ]);
  const [jobs, setJobs] = useState<InstallJob[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState<ApiError>();
  const [refresh, setRefresh] = useState(0);
  const action = useAction();
  const onInstalledRef = useRef(onInstalled);
  onInstalledRef.current = onInstalled;
  const notified = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const accept = (incoming: InstallJob[]) => {
    if (!mounted.current) return;
    setJobs(previous => {
      const merged = new Map(previous.map(job => [job.id, job]));
      for (const job of incoming) {
        const previousJob = merged.get(job.id);
        // A status request begun before cancellation must not restore a running card.
        if (previousJob && (!active(previousJob) && active(job) || previousJob.updated_at > job.updated_at)) continue;
        merged.set(job.id, job);
      }
      return [...merged.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
    });
    for (const job of incoming) {
      if (job.state === 'installed' && !notified.current.has(job.id)) {
        notified.current.add(job.id);
        onInstalledRef.current();
      }
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void read('skills.installs', {}, controller.signal).then(
      next => { if (!controller.signal.aborted) { accept(next); setLoaded(true); setReadError(undefined); } },
      error => { if (!controller.signal.aborted) { setLoaded(true); setReadError(toApiError(error)); } },
    );
    return () => controller.abort();
  }, [refresh]);

  const activeIds = jobs.filter(active).map(job => job.id).sort().join(',');
  useEffect(() => {
    if (!activeIds) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const replies = await Promise.allSettled(activeIds.split(',').map(install_id =>
        read('skills.install_status', { install_id }, controller.signal)));
      if (controller.signal.aborted) return;
      const next: InstallJob[] = [];
      let failure: ApiError | undefined;
      for (const reply of replies) {
        if (reply.status === 'fulfilled') next.push(reply.value);
        else failure = toApiError(reply.reason);
      }
      accept(next);
      setReadError(failure);
      timer = setTimeout(() => { void poll(); }, failure ? 4000 : 1500);
    };
    timer = setTimeout(() => { void poll(); }, 1000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [activeIds]);

  const install = (
    value: string,
    assignment?: InstallScope,
    providers?: AgentProviderId[],
  ) => {
    if (action.busy || !value.trim()) return;
    void action.run('install', () => mutate('skills.install', {
      source: value.trim(),
      ...(assignment ? { scope: assignment } : {}),
      ...(providers?.length ? { providers } : {}),
    }, t('安装 Skill 到 Crossnode', 'Install Skill in Crossnode'))).then(job => { if (job) accept([job]); });
  };
  const assignment: InstallScope | undefined =
    scope === 'library' || scope === 'providers'
      ? undefined
      : scope === 'global'
        ? { type: 'global' }
        : { type: scope, target_id: target };
  const chosenProviders = scope === 'providers' ? selectedProviders : undefined;
  const targetKnown =
    scope === 'project'
      ? projects.data?.some(project => project.id === target)
      : scope === 'agent'
        ? profiles.data?.some(profile => profile.id === target)
        : scope === 'providers'
          ? selectedProviders.length > 0
          : true;
  const alreadyInstalling = jobs.some(job => active(job) && job.source === source.trim()
    && JSON.stringify(job.scope) === JSON.stringify(assignment ?? null));
  const canInstall = source.trim().length > 0 && targetKnown && !alreadyInstalling && !action.busy && !action.error?.uncertain;
  const cancel = (job: InstallJob) => {
    void action.run('cancel:' + job.id, () => mutate('skills.install_cancel', { install_id: job.id },
      t('取消 Skill 安装', 'Cancel Skill installation'))).then(next => { if (next) accept([next]); });
  };
  const openLogin = (job: InstallJob) => {
    if (action.busy) return;
    void action.run('login:' + job.id, () => mutate('skills.open_login', { install_id: job.id },
      t('在本机浏览器登录 Skillry', 'Sign in to Skillry in the local browser')));
  };
  const copyLogin = (job: InstallJob) => {
    const url = loginUrl(job.auth?.verification_url);
    if (action.busy || !url) return;
    void action.run('copy-login:' + job.id, async () => {
      await navigator.clipboard.writeText(url);
    }, t('完整登录链接已复制', 'Full sign-in link copied'));
  };

  return <Dialog open wide layout="fixed" height="md" onClose={onClose} title={t('从链接安装 Skill', 'Install Skill from a link')}
    description={t('下载到本机 Crossnode 技能库，远端 Agent 也能通过 Crossnode 读取。', 'Download to this computer’s Crossnode skill library, accessible to remote Agents through Crossnode.')}
    onSubmit={() => { if (canInstall) install(source, assignment, chosenProviders); }}
    footer={<><span className="grow muted" style={{ fontSize: 12.5 }}>{jobs.some(active)
      ? t('关闭窗口后，安装仍会继续。', 'Installation continues after closing this window.') : ''}</span>
      <Button variant="quiet" onClick={onClose}>{t('关闭', 'Close')}</Button>
      <Button type="submit" variant="primary" disabled={!canInstall} busy={action.busy === 'install'}>{t('下载并安装', 'Download and install')}</Button></>}>
    <Field label={t('技能链接', 'Skill link')} hint={t('支持 Skillry、GitHub 技能文件夹和 SKILL.md 直链，也可填写 skillry:技能名。', 'Use a Skillry link, GitHub skill folder, direct SKILL.md URL, or skillry:skill-name.')}>
      <input className="input mono" aria-label={t('技能链接', 'Skill link')} value={source} maxLength={2048} onChange={event => setSource(event.target.value)}
        placeholder="https://skillry.dev/skills/…" autoComplete="off" spellCheck={false} />
    </Field>
    <div className="form-grid">
      <Field label={t('安装后分配给', 'Assign after installation')}>
        <Select className="select" aria-label={t('安装后分配给', 'Assign after installation')} value={scope} onChange={event => {
          const next = event.target.value as ScopeChoice; setScope(next); setTarget(next === 'project' ? route.project ?? '' : '');
        }}>
          <option value="providers">{t('指定 Agent 类型（多选）', 'Selected Agents (multi-select)')}</option>
          <option value="library">{t('仅存入技能库', 'Library only')}</option>
          <option value="project">{t('指定项目', 'A project')}</option>
          <option value="agent">{t('指定 Agent', 'An Agent')}</option>
          <option value="global">{t('所有项目与 Agent', 'All projects and Agents')}</option>
        </Select>
      </Field>
      {scope === 'project' || scope === 'agent' ? <Field label={scope === 'project' ? t('项目', 'Project') : 'Agent'}>
        <Select className="select" aria-label={scope === 'project' ? t('项目', 'Project') : 'Agent'} value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">{t('请选择', 'Select…')}</option>
          {(scope === 'project' ? projects.data ?? [] : profiles.data ?? []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
      </Field> : null}
    </div>
    {scope === 'providers' ? (
      <AgentProviderPicker
        value={selectedProviders}
        onChange={setSelectedProviders}
        title={t('安装后在这些 Agent 里启用', 'Enable in these Agents after install')}
      />
    ) : null}
    {scope !== 'library' ? <span className="hint">{t('分配后，新启动的会话可使用该技能；已有会话保留当前版本。', 'Assigned skills are available to new sessions; existing sessions retain their current versions.')}</span> : null}
    <ErrorNote error={scope === 'project' ? projects.error : scope === 'agent' ? profiles.error : undefined} />
    <ErrorNote error={action.error} />
    <div className="row wrap-row"><b className="grow">{t('安装进度', 'Installation progress')}</b>
      <Button small variant="quiet" icon="refresh" onClick={() => setRefresh(value => value + 1)}>{t('刷新', 'Refresh')}</Button></div>
    <ErrorNote error={readError} onRetry={() => setRefresh(value => value + 1)} />
    {!loaded && !jobs.length ? <span className="muted">{t('正在读取安装记录…', 'Loading installations…')}</span> : null}
    {loaded && !jobs.length && !readError ? <Notice>{t('填写链接后开始下载。需要登录时，会在这里显示授权入口。', 'Enter a link to start. If sign-in is required, the authorization link will appear here.')}</Notice> : null}
    <div className="stack" aria-live="polite">
      {jobs.map(job => <InstallProgress key={job.id} job={job} busy={action.busy} onCancel={() => cancel(job)}
        onRetry={() => install(job.source, job.scope ?? undefined, job.providers as AgentProviderId[] | undefined)} onOpenLogin={() => openLogin(job)} onCopyLogin={() => copyLogin(job)} />)}
    </div>
  </Dialog>;
}

function InstallProgress({ job, busy, onCancel, onRetry, onOpenLogin, onCopyLogin }: {
  job: InstallJob; busy: string | null; onCancel: () => void; onRetry: () => void;
  onOpenLogin: () => void; onCopyLogin: () => void;
}) {
  const url = loginUrl(job.auth?.verification_url);
  return <article className="panel pad stack tight" data-install-id={job.id}>
    <div className="row wrap-row"><b className="grow wrap">{job.name ?? job.extension_id ?? t('Skill 安装', 'Skill installation')}</b>
      <Pill tone={job.state === 'installed' ? 'accepted' : job.state === 'failed' ? 'bad' : active(job) ? 'wait' : 'muted'}>{stateLabel(job.state)}</Pill></div>
    <span className="mono wrap muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{job.source}</span>
    {job.state === 'authentication_required' ? <Notice tone="wait" title={t('在浏览器中登录 Skillry', 'Sign in to Skillry in your browser')}>
      <div className="stack tight">
        <span>{t('完成授权后将自动继续下载，无需在远端服务器安装浏览器或升级 Node。', 'Download resumes automatically after authorization. No remote browser or Node upgrade is needed.')}</span>
        {job.auth?.user_code ? <span>{t('授权码：', 'Authorization code: ')}<CopyId value={job.auth.user_code} /></span> : null}
        {url ? <div className="row wrap-row">
          <Button variant="primary" disabled={!!busy} busy={busy === 'login:' + job.id} onClick={onOpenLogin}>{t('打开 Skillry 登录', 'Open Skillry sign-in')}</Button>
          <Button variant="quiet" small disabled={!!busy} busy={busy === 'copy-login:' + job.id} onClick={onCopyLogin}>{t('复制登录链接', 'Copy sign-in link')}</Button>
        </div>
          : <span className="hint">{t('正在获取登录链接…', 'Preparing the sign-in link…')}</span>}
        {job.auth?.expires_at ? <span className="hint">{t('有效期至 ', 'Expires at ')}{clock(job.auth.expires_at)}</span> : null}
      </div>
    </Notice> : null}
    {job.state === 'downloading' ? <span className="hint">{t('正在本机下载并校验技能文件…', 'Downloading and checking skill files on this computer…')}</span> : null}
    {job.state === 'installed' ? <Notice tone="accepted" title={t('已存入 Crossnode 技能库', 'Saved in the Crossnode skill library')}>
      <span>{job.file_count !== undefined ? `${job.file_count} ${t('个文件。', 'files.')} ` : ''}{job.applies_to === 'library_only'
        ? t('尚未分配；可在「分配规则」中选择使用范围。', 'Not assigned yet. Choose its scope under Assignment rules.')
        : job.applies_to === 'current_session_and_future_sessions'
          ? t('发起安装的会话现在可读取，后续符合分配规则的会话也可使用。', 'The requesting session can read it now, and future assigned sessions can use it.')
          : t('已完成分配，新启动的会话可使用；已有会话保留当前版本。', 'Assigned and available to new sessions; existing sessions retain their current versions.')}</span>
    </Notice> : null}
    {job.error ? <Notice tone="bad" title={t('未能完成安装', 'Installation could not complete')} detail={<><span className="mono">{job.error.code}</span> · {job.error.message}</>} /> : null}
    {job.warnings.length ? <Notice tone="wait">{job.warnings.map((warning, index) => <div key={index}>{warning}</div>)}</Notice> : null}
    <div className="row wrap-row"><span className="grow muted" style={{ fontSize: 12 }}>{clock(job.updated_at)}</span>
      {active(job) ? <Button small variant="quiet" disabled={!!busy} busy={busy === 'cancel:' + job.id} onClick={onCancel}>{t('取消安装', 'Cancel installation')}</Button> : null}
      {job.state === 'failed' || job.state === 'cancelled' ? <Button small disabled={!!busy} onClick={onRetry}>{t('重新安装', 'Try again')}</Button> : null}
    </div>
  </article>;
}
