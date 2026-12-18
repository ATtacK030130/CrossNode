import { useLocale, t } from './lib-i18n.ts';
import type { Tone } from './lib-labels.ts';
import { ago } from './lib-format.ts';
import { Button, ErrorNote, Loading, Pill } from './ui-kit.tsx';
import { ProviderMark } from './ui-provider-mark.tsx';
import {
  cancelAgentUpdateJob,
  checkAgentUpdates,
  installationStatus,
  loadAgentUpdatesInventory,
  startAgentUpdate,
  useAgentUpdates,
  type AgentUpdateInstallationItem,
  type AgentUpdateJobState,
} from './lib-agent-updates.ts';

function ownerLabel(item: AgentUpdateInstallationItem): string {
  switch (item.owner) {
    case 'npm_global':
      return t('npm 全局安装', 'Global npm');
    case 'pnpm_global':
      return t('pnpm 全局安装', 'Global pnpm');
    case 'bun_global':
      return t('Bun 全局安装', 'Global Bun');
    case 'volta':
      return t('Volta 安装', 'Volta');
    case 'homebrew':
      return t('Homebrew 安装', 'Homebrew');
    case 'npm_local_dir':
      return t('独立目录安装', 'Local npm directory');
    case 'npm_prefix':
      return t('独立发行目录', 'Managed prefix');
    case 'standalone_versioned':
      return t('独立版本目录', 'Standalone version directory');
    case 'native_self_updater':
      return t('原生自更新器', 'Native self-updater');
    case 'desktop_managed':
      return item.provider === 'codex'
        ? t('由 Codex 桌面端管理', 'Managed by Codex desktop')
        : t('由桌面应用管理', 'Managed by desktop app');
    case 'vscode_extension':
      return t('由编辑器扩展管理', 'Managed by editor extension');
    case 'source_checkout':
      return t('源码安装', 'Source checkout');
    default:
      return t('安装来源未知', 'Unknown installation source');
  }
}

type JobItem = AgentUpdateJobState['items'][number];

function jobItemStatusLabel(status: JobItem['status']): { label: string; tone: Tone } {
  switch (status) {
    case 'queued':
      return { label: t('排队中', 'Queued'), tone: 'muted' };
    case 'preflight':
      return { label: t('检查状态', 'Preflight'), tone: 'active' };
    case 'draining':
      return { label: t('停止空闲进程', 'Draining idle processes'), tone: 'active' };
    case 'updating':
      return { label: t('更新中', 'Updating'), tone: 'active' };
    case 'verifying':
      return { label: t('校验版本', 'Verifying'), tone: 'active' };
    case 'updated':
      return { label: t('已更新', 'Updated'), tone: 'ended' };
    case 'up_to_date':
      return { label: t('已是最新', 'Up to date'), tone: 'ended' };
    case 'skipped':
      return { label: t('已跳过', 'Skipped'), tone: 'wait' };
    case 'blocked':
      return { label: t('已暂停', 'Blocked'), tone: 'wait' };
    case 'failed':
      return { label: t('失败', 'Failed'), tone: 'bad' };
    case 'uncertain':
      return { label: t('待核对', 'Unconfirmed'), tone: 'wait' };
    case 'cancelled':
      return { label: t('已取消', 'Cancelled'), tone: 'muted' };
  }
}

function updateAction(item: AgentUpdateInstallationItem) {
  const status = installationStatus(item);
  if (status === 'broken' && item.can_reinstall) return 'reinstall';
  if (item.capability !== 'auto_update' || (status !== 'ok' && status !== 'unchecked')) return 'check';
  if (item.update_available === false) return 'check';
  if (item.check_mode === 'update_only') return 'onDemand';
  return status === 'ok' && item.update_available === true ? 'update' : 'check';
}

function statusBadge(item: AgentUpdateInstallationItem) {
  switch (installationStatus(item)) {
    case 'offline':
      return <Pill tone="wait">{t('节点离线', 'Node offline')}</Pill>;
    case 'error':
      return <Pill tone="bad">{t('检查失败', 'Check failed')}</Pill>;
    case 'broken':
      return <Pill tone="bad">{t('安装损坏', 'Broken installation')}</Pill>;
    case 'uncertain':
      return <Pill tone="wait">{t('结果待核对', 'Result unconfirmed')}</Pill>;
    case 'unchecked':
      return <Pill tone="muted">{t('未检查', 'Not checked')}</Pill>;
  }
  if (item.update_available === true) return <Pill tone="wait">{t('可更新', 'Update available')}</Pill>;
  if (item.update_available === false) return <Pill tone="ended">{t('已是最新', 'Up to date')}</Pill>;
  if (item.check_mode === 'update_only') return <Pill tone="muted">{t('按需更新', 'On demand')}</Pill>;
  if (item.capability === 'managed_externally') return <Pill tone="muted">{t('外部管理', 'External')}</Pill>;
  if (item.capability === 'unsupported') return <Pill tone="muted">{t('手动更新', 'Manual update')}</Pill>;
  return <Pill tone="muted">{t('已检查', 'Checked')}</Pill>;
}

function installationNote(item: AgentUpdateInstallationItem): string | null {
  if (item.check_error) return item.check_error;
  if (item.last_update_result?.status === 'uncertain') {
    return t('更新结果尚未确认。请先复测版本。', 'The update result is unknown. Recheck the version first.');
  }
  if (item.capability === 'check_only') {
    return item.owner === 'standalone_versioned'
      ? t('可手动替换新版，或改用包管理器以支持一键更新。', 'Replace this version manually or use a package manager for one-click updates.')
      : t('仅支持检查版本，请通过原安装渠道更新。', 'Version checks only. Use the original installation source to update.');
  }
  if (item.capability === 'managed_externally') {
    return t('请通过原安装渠道更新，然后重新扫描版本。', 'Update through the original installation source, then rescan.');
  }
  if (item.capability === 'source_checkout') {
    return t('请在源码仓库中拉取并构建新版。', 'Pull and build the new version in the source repository.');
  }
  if (item.check_mode === 'update_only') return item.last_update_result?.message ?? null;
  return null;
}

function InstallationRow({ item, busyLabel }: { item: AgentUpdateInstallationItem; busyLabel?: string }) {
  const path = item.display_path ?? item.resolved_path;
  const status = installationStatus(item);
  const action = updateAction(item);
  const note = installationNote(item);
  const key = item.installation_key;
  const checkLabel = status === 'uncertain' ? t('复测版本', 'Recheck version')
    : status === 'unchecked' ? t('检查', 'Check')
      : item.capability === 'managed_externally' ? t('重新扫描', 'Rescan') : t('重新检查', 'Check again');
  const labels = {
    check: checkLabel,
    update: t('更新', 'Update'),
    onDemand: t('检查并更新', 'Check & update'),
    reinstall: t('重新安装', 'Reinstall'),
  };
  return (
    <div className="agent-updates-row" data-status={status}>
      <div className="agent-updates-row-main">
        <div className="agent-updates-row-title">
          <ProviderMark provider={item.provider} size={18} />
          <strong>{item.provider_label}</strong>
          {statusBadge(item)}
          <span className="agent-updates-owner">{ownerLabel(item)}</span>
        </div>
        <div className="agent-updates-row-info">
          <span className="agent-updates-version mono">
            {status === 'broken' ? (
              <span className="agent-updates-version-broken">{t('无法读取版本', 'Version unreadable')}</span>
            ) : item.current_version ? (
              <span>
                {(status === 'error' || status === 'offline' || status === 'uncertain') && t('上次记录 ', 'Last known ')}
                v{item.current_version}
              </span>
            ) : t('版本未知', 'Unknown version')}
            {status === 'ok' && item.update_available === true && item.latest_version && (
              <>
                <span className="agent-updates-arrow" aria-hidden="true">→</span>
                <strong>v{item.latest_version}</strong>
              </>
            )}
          </span>
          <span className="agent-updates-sep" aria-hidden="true">·</span>
          <span className="agent-updates-profiles">{item.profiles.map((p) => p.name).join(' / ')}</span>
        </div>
        {path && <div className="agent-updates-path mono" title={path}>{path}</div>}
        {note && <p className="agent-updates-note">{note}</p>}
      </div>
      <div className="agent-updates-row-actions">
        <Button
          small
          variant={action === 'update' || action === 'reinstall' ? 'primary' : 'quiet'}
          icon={action === 'update' ? 'arrowDown' : 'refresh'}
          busy={!!busyLabel}
          title={busyLabel}
          onClick={() => action === 'check'
            ? void checkAgentUpdates({ installation_key: key, force: true })
            : void startAgentUpdate({ installation_keys: [key], skip_busy: false, reinstall: action === 'reinstall' })}
        >
          {busyLabel ?? labels[action]}
        </Button>
      </div>
    </div>
  );
}

function NodeGroup({ items, busy, checking }: {
  items: AgentUpdateInstallationItem[];
  busy: Map<string, string>;
  checking: boolean;
}) {
  const nodeId = items[0].node_id;
  const local = nodeId === 'local';
  const name = local ? t('本机', 'This computer') : items[0].node_name || nodeId;
  const lastCheckedAt = items.map((item) => item.checked_at).filter((v): v is string => !!v).sort().at(-1);
  const hasBusyItem = items.some((item) => busy.has(item.installation_key));
  const idleKeys = items.filter((item) => {
    const action = updateAction(item);
    return !busy.has(item.installation_key) && (action === 'update' || action === 'onDemand');
  }).map((item) => item.installation_key);
  return (
    <section className="agent-updates-node-group" aria-label={name}>
      <div className="agent-updates-node-head">
        <div className="agent-updates-node-info">
          <strong>{name}</strong>
          {lastCheckedAt && (
            <span className="agent-updates-meta" title={lastCheckedAt}>
              {t('上次检查：', 'Last checked: ')}{ago(lastCheckedAt)}
            </span>
          )}
        </div>
        <div className="agent-updates-toolbar">
          <Button small variant="quiet" icon="refresh" busy={checking} disabled={hasBusyItem}
            title={hasBusyItem ? t('该节点有正在检查或更新的项目。', 'A check or update is in progress on this node.') : undefined}
            onClick={() => void checkAgentUpdates({ node_id: nodeId, force: true })}>
            {checking ? t('检查中', 'Checking') : local ? t('检查本机', 'Check this computer') : t('检查该节点', 'Check this node')}
          </Button>
          {idleKeys.length > 0 && (
            <Button small variant="primary" icon="arrowDown"
              onClick={() => void startAgentUpdate({ installation_keys: idleKeys, skip_busy: true })}>
              {local ? t('更新本机全部空闲项', 'Update all idle on this computer') : t('更新该节点空闲项', 'Update idle on this node')} ({idleKeys.length})
            </Button>
          )}
        </div>
      </div>
      {items.map((item) => (
        <InstallationRow key={item.installation_key} item={item} busyLabel={busy.get(item.installation_key)} />
      ))}
    </section>
  );
}

function JobPanel({ job, busy, installations }: {
  job: AgentUpdateJobState;
  busy: Map<string, string>;
  installations: AgentUpdateInstallationItem[];
}) {
  const titles = {
    running: t('正在执行 Agent 更新', 'Updating Agents'),
    completed: t('最近一次 Agent 更新已完成', 'Latest Agent update finished'),
    cancelled: t('最近一次 Agent 更新已取消', 'Latest Agent update cancelled'),
    uncertain: t('Agent 更新结果核对', 'Agent update verification'),
    failed: t('最近一次 Agent 更新包含异常或阻塞项', 'Latest Agent update had issues'),
  };
  return (
    <div className="agent-updates-job" role="status" aria-live="polite">
      <div className="agent-updates-job-head">
        <strong>{titles[job.state]}</strong>
        {job.state === 'running' && job.items.some((item) => item.status === 'queued') && (
          <Button small variant="quiet" onClick={() => void cancelAgentUpdateJob(job.id)}>
            {t('取消排队', 'Cancel queued updates')}
          </Button>
        )}
      </div>
      <div className="agent-updates-job-items">
        {job.items.map((item) => {
          const key = item.installation_key;
          const installation = installations.find((entry) => entry.installation_key === key);
          // Rechecks update the installation's result for the same run, not the historical job.
          const result = installation?.last_update_result;
          const confirmedVersion = item.status === 'uncertain' && result && result.finished_at === item.finished_at
            && (result.status === 'updated' || result.status === 'up_to_date') ? result.to_version : null;
          const badge = jobItemStatusLabel(item.status);
          const node = item.node_id === 'local' ? t('本机', 'This computer') : item.node_name || installation?.node_name || item.node_id;
          return (
            <div key={key} className="agent-updates-job-item">
              <div className="agent-updates-job-item-head">
                <ProviderMark provider={item.provider} size={15} />
                <strong>{node} · {item.provider_label}</strong>
                {confirmedVersion ? (
                  <Pill tone="ended">{t('已复测', 'Rechecked')} v{confirmedVersion}</Pill>
                ) : (
                  <Pill tone={badge.tone}>{badge.label}</Pill>
                )}
                {!confirmedVersion && item.message && <span className="agent-updates-job-msg">{item.message}</span>}
                {item.status === 'uncertain' && installation && !confirmedVersion && (
                  <Button small variant="quiet" icon="refresh" busy={busy.has(key)} title={busy.get(key)}
                    onClick={() => void checkAgentUpdates({ installation_key: key, force: true })}>
                    {busy.get(key) ?? t('重新检查确认版本', 'Recheck to confirm version')}
                  </Button>
                )}
              </div>
              {item.blockers.length > 0 && (
                <ul className="agent-updates-job-blockers">
                  {item.blockers.map((blocker, idx) => (
                    <li key={idx}>
                      {blocker.message}
                      {blocker.detail ? <span className="mono"> ({blocker.detail})</span> : null}
                    </li>
                  ))}
                </ul>
              )}
              {item.log.trim().length > 0 && (
                <details className="agent-updates-log">
                  <summary>{t('查看输出日志', 'View output log')}</summary>
                  <pre className="mono">{item.log}</pre>
                </details>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AgentUpdatesSection() {
  useLocale();
  const { inventory, activeJob, loading, checkingNodes, checkingKeys, startingKeys, error } = useAgentUpdates(true);
  const installations = inventory?.installations ?? [];
  const jobs = [...(inventory?.active_jobs ?? (inventory?.active_job ? [inventory.active_job] : []))];
  if (activeJob && !jobs.some((job) => job.id === activeJob.id)) jobs.push(activeJob);

  const groups = new Map<string, AgentUpdateInstallationItem[]>();
  const busy = new Map<string, string>();
  for (const item of installations) {
    const key = item.installation_key;
    const group = groups.get(item.node_id);
    if (group) group.push(item);
    else groups.set(item.node_id, [item]);
    if (checkingNodes.has(item.node_id) || checkingKeys.has(key)) busy.set(key, t('检查中', 'Checking'));
    if (startingKeys.has(key) || item.updating) busy.set(key, t('更新中', 'Updating'));
  }
  for (const job of jobs) {
    if (job.state !== 'running') continue;
    for (const item of job.items) {
      if (!item.finished_at) busy.set(item.installation_key, jobItemStatusLabel(item.status).label);
    }
  }

  return (
    <section className="app-updates-card agent-updates-card" aria-labelledby="agent-updates-title">
      <div className="agent-updates-head">
        <div>
          <h3 id="agent-updates-title" className="agent-updates-title">
            {t('Agent 运行时更新', 'Agent CLI updates')}
          </h3>
          <p className="agent-updates-lede">
            {t(
              '检查本机与远端的 Agent 版本。批量更新只作用于所选节点，并跳过使用中的安装项。',
              'Check local and remote Agent versions. Bulk updates apply only to the selected node and skip busy installations.',
            )}
          </p>
        </div>
        {groups.size > 1 && (
          <Button small variant="quiet" icon="refresh" disabled={busy.size > 0}
            title={busy.size ? t('检查或更新正在进行，仍可单独检查空闲节点。', 'A check or update is in progress. You can still check idle nodes separately.') : undefined}
            onClick={() => void checkAgentUpdates({ force: true })}>
            {t('检查全部', 'Check all')}
          </Button>
        )}
      </div>
      <ErrorNote error={error} onRetry={() => void loadAgentUpdatesInventory()} />
      {loading && !inventory ? (
        <Loading />
      ) : inventory && !installations.length ? (
        <p className="agent-updates-empty">
          {t('尚未配置任何 Agent 档案。添加 Agent 后即可在此集中管理更新。', 'No Agent profiles configured yet.')}
        </p>
      ) : (
        [...groups].map(([nodeId, items]) => (
          <NodeGroup key={nodeId} items={items} busy={busy} checking={checkingNodes.has(nodeId)} />
        ))
      )}
      {jobs.map((job) => <JobPanel key={job.id} job={job} busy={busy} installations={installations} />)}
    </section>
  );
}
