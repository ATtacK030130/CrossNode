import { useEffect, useState } from 'react';
import { getBootstrapBeta } from './lib-bootstrap.ts';
import { t, useLocale } from './lib-i18n.ts';
import { Button, Dialog } from './ui-kit.tsx';
import { Mark, Icon } from './ui-icons.tsx';
import {
  listOrphanUpdateCheckpoints, revealUpdateCheckpoint, runAppUpdate, scheduleAppUpdateCheck, useAppUpdates,
  type AppUpdateStatus, type UpdateBlocker, type UpdateErrorDetails, type UpdateOrphanCheckpoint, type UpdatePreparationProgress,
} from './lib-app-updates.ts';
import { AgentUpdatesSection } from './ui-agent-updates.tsx';
import './styles-app-updates.css';

export function AppUpdateObserver() {
  useEffect(() => { scheduleAppUpdateCheck(); }, []);
  return null;
}

const byteSize = (value: number) => value >= 1073741824 ? (value / 1073741824).toFixed(2) + ' GB'
  : value >= 1048576 ? (value / 1048576).toFixed(1) + ' MB'
  : value >= 1024 ? (value / 1024).toFixed(1) + ' KB' : value + ' B';
const copy = (text: string) => navigator.clipboard?.writeText(text).catch(() => undefined);
function disabledReason(reason: string | null | undefined) {
  if (reason === 'DEVELOPMENT_BUILD') return t('当前运行的是开发版。请通过源码构建更新；应用内更新不会覆盖开发目录。', 'This is a development build. Update it from source; in-app updates do not replace your development checkout.');
  if (reason === 'UPDATE_KEY_MISSING') return t('此版本尚未配置更新签名验证，暂不能使用应用内更新。', 'Update signature verification is not configured in this build. In-app updates are unavailable.');
  if (reason === 'UNSUPPORTED_PLATFORM') return t('当前平台暂不支持应用内更新。', 'In-app updates are not supported on this platform.');
  return t('应用内更新仅适用于 Crossnode 桌面安装版。当前网页中的会话可以继续使用。', 'In-app updates require the installed Crossnode desktop app. Your chats remain available in this browser.');
}
function phaseLabel(phase: AppUpdateStatus['phase'] | undefined, checked: boolean) {
  const labels = {
    disabled: [t('当前更新方式', 'Update availability')], idle: [checked ? t('已是最新版本', 'Up to date') : t('检查新版本', 'Check for a new version')],
    checking: [t('正在检查更新', 'Checking for updates')], available: [t('发现新版本', 'Update available')],
    downloading: [t('正在下载更新', 'Downloading update')], ready: [t('更新已下载', 'Update downloaded')],
    deferred: [t('暂时无法安装', 'Installation deferred')], preparing: [t('正在准备安装', 'Preparing installation')],
    installing: [t('正在安装更新', 'Installing update')], error: [t('更新未完成', 'Update did not complete')],
  };
  return phase ? labels[phase][0] : t('正在读取版本信息', 'Loading version information');
}
function errorMessage(code: string) {
  const messages: Record<string, string> = {
    UPDATE_CHECK_FAILED: t('暂时无法读取发布信息，请检查网络后重试。', 'Release information is unavailable. Check your connection and retry.'),
    UPDATE_DOWNLOAD_FAILED: t('更新下载失败，请重新检查版本后再试。', 'The download failed. Check for updates and try again.'),
    UPDATE_URL_REJECTED: t('更新地址未通过验证，没有安装该更新。', 'The update address could not be verified. Nothing was installed.'),
    UPDATE_HOST_BUSY: t('还有工作未结束。请处理下方事项，再重新尝试安装。', 'Work is still active. Resolve the items below before trying to install again.'),
    UPDATE_PREPARE_TIMEOUT: t('未能确认重启条件，当前应用继续运行。可稍后重试。', 'Restart readiness could not be confirmed. The app remains open; try again later.'),
    UPDATE_HOST_SHUTDOWN_FAILED: t('应用未能正常结束，更新没有继续。请查看执行记录后重新打开应用。', 'The app could not shut down cleanly, so installation did not continue. Review execution records before reopening it.'),
    UPDATE_INSTALL_FAILED: t('安装未完成，请重新打开 Crossnode 后检查版本。', 'Installation did not finish. Reopen Crossnode and check its version.'),
  };
  return messages[code] ?? t('更新操作未完成，请重试或查看错误详情。', 'The update could not be completed. Retry or review the error details.');
}
function stageLabel(stage: string) {
  const labels: Record<string, string> = {
    blockers: t('检查任务状态', 'Checking active work'), backup: t('备份数据库', 'Backing up databases'),
    checksum: t('校验备份', 'Verifying backups'), manifest: t('写入检查点清单', 'Writing checkpoint manifest'),
    publish: t('保存检查点', 'Saving checkpoint'), release: t('完成准备', 'Finishing preparation'),
    cleanup: t('清理临时文件', 'Cleaning up temporary files'),
  };
  return labels[stage] ?? stage;
}
/** L1: what failed, in words. Codes stay in the technical details. */
function failureCause(code: string, details: UpdateErrorDetails | undefined) {
  const denied = t('没有权限写入备份目录，安装前的数据备份没有完成。', 'Crossnode could not write to the backup folder, so the pre-install backup did not finish.');
  const causes: Record<string, string> = {
    ERR_FS_FILE_TOO_LARGE: t('数据库文件超过了当前备份方式支持的大小，安装前的数据备份没有完成。', 'A database file is larger than the backup method supports, so the pre-install backup did not finish.'),
    ENOSPC: t('磁盘空间不足，安装前的数据备份没有完成。', 'There is not enough disk space to finish the pre-install backup.'),
    EBUSY: t('数据库文件正被其他程序占用，安装前的数据备份没有完成。', 'A database file is in use by another program, so the pre-install backup did not finish.'),
    EPERM: denied, EACCES: denied,
  };
  const cause = causes[details?.cause_code ?? ''];
  if (cause) return cause;
  if (code !== 'UPDATE_PREPARE_TIMEOUT' && details?.stage && details.stage !== 'blockers') {
    return t('安装前准备在「{stage}」时失败。当前版本没有被修改。', 'Preparation failed while {stage}. The current version was not changed.', { stage: stageLabel(details.stage) });
  }
  return errorMessage(code);
}
function retryHintText(hint: UpdateErrorDetails['retry_hint']) {
  if (hint === 'free_disk_space') return t('请先释放磁盘空间，再重新尝试安装。', 'Free up disk space, then try installing again.');
  if (hint === 'close_other_host') return t('请先关闭其他正在运行的 Crossnode，再重新尝试安装。', 'Close any other running Crossnode instance, then try installing again.');
  if (hint === 'await_fix') return t('这个问题需要后续版本修复，现在重试不会改变结果。', 'This needs a fix in a later version; retrying now will not help.');
  if (hint === 'report') return t('请复制诊断信息并反馈给我们。', 'Copy the diagnostics and report this problem.');
  return '';
}

function RevealCheckpoint({ id }: { id: string }) {
  const [failed, setFailed] = useState(false);
  return <>
    <Button small variant="quiet" icon="folderOpen" onClick={() => void revealUpdateCheckpoint(id).then(result => setFailed(!result.ok))}>
      {t('在资源管理器中显示', 'Show in Explorer')}</Button>
    {failed && <span className="app-updates-inline-error" role="alert">{t('无法打开该位置', 'Could not open this location')}</span>}
  </>;
}

function UpdateFailure({ status }: { status: AppUpdateStatus }) {
  const error = status.error!, details = error.details, cleanup = details?.cleanup;
  const paths = cleanup?.residual_paths ?? [];
  const hint = retryHintText(details?.retry_hint);
  const facts = ([['code', error.code], ['cause_code', details?.cause_code], ['stage', details?.stage],
    ['database_kind', details?.database_kind], ['checkpoint_id', details?.checkpoint_id]] as const).filter(([, value]) => !!value);
  // Paths stay out of the shared diagnostics; they have their own copy button.
  const diagnostic = JSON.stringify({
    code: error.code, cause_code: details?.cause_code, stage: details?.stage, database_kind: details?.database_kind,
    checkpoint_id: details?.checkpoint_id, retryable: details?.retryable, retry_hint: details?.retry_hint,
    cleanup: cleanup && { status: cleanup.status, code: cleanup.code, cause_code: cleanup.cause_code, residual_bytes: cleanup.residual_bytes },
    current_version: status.current_version, version: status.version ?? undefined,
  }, null, 2);
  return <div className="app-updates-error">
    <p>{failureCause(error.code, details)}</p>
    {hint && <p className="app-updates-hint">{hint}</p>}
    {cleanup?.status === 'removed' && <p className="app-updates-cleanup" data-status="removed">
      {t('已删除本次不完整的备份，没有占用额外空间。', 'The incomplete backup from this attempt was removed; no extra space is used.')}</p>}
    {cleanup?.status === 'pending' && <p className="app-updates-cleanup" data-status="pending">
      {t('正在确认清理结果，完成前暂不能重试。', 'Confirming cleanup. Retry is available once it finishes.')}</p>}
    {cleanup?.status === 'failed' && <div className="app-updates-cleanup" data-status="failed">
      <p>{t('本次不完整的备份未能自动删除，以下文件仍留在磁盘上：', 'The incomplete backup could not be removed. These files remain on disk:')}</p>
      {paths.length > 0 && <ul>{paths.map(item => <li key={item}><code>{item}</code></li>)}</ul>}
      {typeof cleanup.residual_bytes === 'number' && <p>{t('逻辑大小：{size}', 'Logical size: {size}', { size: byteSize(cleanup.residual_bytes) })}</p>}
      <div className="app-updates-inline-actions">
        {paths.length > 0 && <Button small variant="quiet" icon="copy" onClick={() => void copy(paths.join('\n'))}>{t('复制路径', 'Copy paths')}</Button>}
        {status.capabilities?.reveal_checkpoint === true && !!details?.checkpoint_id && <RevealCheckpoint id={details.checkpoint_id} />}
      </div>
    </div>}
    <details><summary>{t('技术详情', 'Technical details')}</summary>
      <dl className="app-updates-facts">{facts.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
      {error.message && error.message !== error.code && <p>{error.message}</p>}
      <Button small variant="quiet" icon="copy" onClick={() => void copy(diagnostic)}>{t('复制诊断信息', 'Copy diagnostics')}</Button>
    </details>
  </div>;
}

function PreparationProgress({ progress }: { progress: UpdatePreparationProgress }) {
  const total = !progress.indeterminate && typeof progress.bytes_total === 'number' && progress.bytes_total > 0 ? progress.bytes_total : null;
  const done = Math.max(0, progress.bytes_done ?? 0);
  const database = progress.db_kind === 'catalogue' ? t('目录数据库', 'catalogue database')
    : progress.db_kind === 'project' ? t('项目数据库', 'project database') : '';
  const position = typeof progress.db_index === 'number' && typeof progress.db_count === 'number' && progress.db_count > 1
    ? ` ${progress.db_index + 1}/${progress.db_count}` : '';
  return <div className="app-updates-progress" data-stage={progress.stage}>
    <span>{stageLabel(progress.stage)}{database && ` · ${database}${position}`}</span>
    <progress aria-label={t('安装准备进度', 'Installation preparation progress')} max={total ?? undefined} value={total ? Math.min(done, total) : undefined} />
    {total ? <span>{byteSize(Math.min(done, total))} / {byteSize(total)}</span>
      : done > 0 && <span>{t('已处理 {size}', '{size} processed', { size: byteSize(done) })}</span>}
  </div>;
}

/** Read-only notice for checkpoints left by older failed attempts. Requested once per mount; never deletes. */
function OrphanCheckpoints({ enabled, canReveal }: { enabled: boolean; canReveal: boolean }) {
  const [items, setItems] = useState<UpdateOrphanCheckpoint[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void listOrphanUpdateCheckpoints().then(list => { if (live) setItems(list); });
    return () => { live = false; };
  }, [enabled]);
  if (!items.length) return null;
  return <details className="app-updates-orphans">
    <summary>{t('发现未验证的检查点残留（{count}）', 'Unverified checkpoint leftovers found ({count})', { count: items.length })}</summary>
    <p>{t('这些文件来自以前中断的安装准备，Crossnode 不会自动删除。确认不再需要后可以自行处理。', 'These files were left by earlier interrupted preparations. Crossnode does not delete them; remove them yourself once you are sure they are not needed.')}</p>
    <ul>{items.map(item => <li key={item.id}>
      <code>{item.path}</code>
      {typeof item.bytes === 'number' && <span>{t('逻辑大小：{size}', 'Logical size: {size}', { size: byteSize(item.bytes) })}</span>}
      <div className="app-updates-inline-actions">
        <Button small variant="quiet" icon="copy" onClick={() => void copy(item.path)}>{t('复制路径', 'Copy path')}</Button>
        {canReveal && <RevealCheckpoint id={item.id} />}
      </div>
    </li>)}</ul>
  </details>;
}
function blockerText(blocker: UpdateBlocker) {
  if (blocker.label) return blocker.label;
  const labels: Record<string, string> = {
    COORDINATOR_CLOSING: t('应用正在关闭', 'The app is shutting down'),
    REQUESTS_IN_PROGRESS: t('请求或工具仍在处理', 'Requests or tools are still being processed'),
    SESSION_ACTIVE: t('会话仍在运行、排队或清理', 'Chats are running, queued or cleaning up'),
    CONVERSATION_PREPARING: t('会话消息正在准备', 'A chat message is being prepared'),
    GOAL_ACTIVE: t('目标任务尚未结束，请先完成或明确暂停', 'Finish or explicitly pause active goals first'),
    TEAM_ACTIVE: t('编队任务尚未结束', 'Squad work is still active'),
    TEAM_JOB_ACTIVE: t('编队执行仍在运行', 'Squad jobs are still running'),
    INPUT_PENDING: t('有排队或投递未确认的消息', 'Messages are queued or delivery is unconfirmed'),
    BACKGROUND_PENDING: t('后台任务正在等待续接', 'Background work is waiting to resume'),
    TERMINAL_ACTIVE: t('终端仍在运行，请先关闭终端', 'Close running terminals first'),
    SETUP_ACTIVE: t('Agent 测试或节点设置正在运行', 'Agent tests or node setup are active'),
    SKILL_INSTALL_ACTIVE: t('技能安装尚未完成', 'A skill installation has not finished'),
    EXECUTION_QUEUE: t('执行队列尚未完成', 'The execution queue is not empty'),
    AGENT_UPDATE_ACTIVE: t('Agent 正在更新中，请等待更新完成', 'Agent CLI update is in progress'),
    PROJECT_WORK_ACTIVE: t('项目命令或文件操作仍在运行', 'Project commands or file operations are active'),
    OPERATIONS_PENDING: t('操作或用户问题尚未结束', 'Operations or user questions are unfinished'),
    SHARED_CONNECTIONS: t('共享连接仍有活动', 'Shared connections are still active'),
    SHARED_CONNECTIONS_UNCONFIRMED: t('无法确认共享连接已停止', 'Shared connection shutdown could not be confirmed'),
    agent_sessions: t('Agent 任务仍在运行', 'Agent tasks are still running'),
    commands: t('命令仍在执行', 'Commands are still running'),
    approvals: t('有旧版操作尚未结束', 'Legacy operations are unfinished'),
    terminals: t('终端仍有活动', 'Terminals are active'),
    operations: t('有操作尚未结束', 'Operations are still active'),
  };
  return (labels[blocker.code ?? blocker.kind ?? ''] ?? blocker.message ?? t('有工作需要先处理', 'Work needs attention first')) + (blocker.count ? ` (${blocker.count})` : '');
}

export function AppUpdates() {
  useLocale();
  const beta = getBootstrapBeta();
  const { status, loading, pending, checked } = useAppUpdates();
  const [confirm, setConfirm] = useState(false);
  const phase = status?.phase;
  const disabled = phase === 'disabled';
  const busy = loading || !!pending || ['checking', 'downloading', 'preparing', 'installing'].includes(phase ?? '');
  const canRestart = phase === 'error' && status?.can_restart === true;
  const blockers = status?.blockers ?? status?.error?.blockers ?? [];
  const details = status?.error?.details;
  const cleanupStatus = details?.cleanup?.status;
  // deferred means "work is still active"; a failed preparation is phase error and keeps the downloaded package.
  const ready = phase === 'ready' || (phase === 'deferred' && blockers.length > 0)
    || (phase === 'error' && !canRestart && status?.has_downloaded_package === true && details?.retryable !== false);
  const cancelling = phase === 'preparing' && (status?.cancelling === true || pending === 'cancel');
  const capabilities = status?.capabilities;
  const knownTotal = typeof status?.total_bytes === 'number' && status.total_bytes > 0;
  const downloaded = Math.max(0, status?.downloaded_bytes ?? 0);
  useEffect(() => { if (!ready) setConfirm(false); }, [ready]);
  return <section className="app-updates" aria-labelledby="app-updates-title">
    <div className="app-updates-brand"><Mark size={44} /><div><h2 id="app-updates-title">Crossnode</h2>
      <p>{t('在同一个工作台继续你的任务。', 'Keep your work together in one workspace.')}</p></div></div>
    <div className="app-updates-card">
      <dl className="app-updates-versions"><div><dt>{t('当前版本', 'Current version')}</dt><dd>{status?.current_version || '—'}</dd></div>
        {!!status?.version && <div><dt>{t('可用版本', 'Available version')}</dt><dd>{status.version}</dd></div>}
        {beta?.protected && <div><dt>{t('分发通道', 'Release channel')}</dt><dd>{t('受保护内测版', 'Protected closed beta')} ({beta.build_id})</dd></div>}
        {beta?.tester_label && <div><dt>{t('内测授权', 'Beta license')}</dt><dd>{beta.tester_label} ({beta.tester_id})</dd></div>}
        {beta?.expires_at && <div><dt>{t('内测有效期', 'Beta expires')}</dt><dd>{beta.expires_at}</dd></div>}</dl>
      <div className="app-updates-state" data-phase={phase} role="status" aria-live="polite">
        <Icon name={phase === 'error' || phase === 'deferred' ? 'alert' : phase === 'ready' ? 'check' : 'refresh'} size={16} />
        <strong>{cancelling ? t('正在取消安装准备', 'Cancelling preparation') : phaseLabel(phase, checked)}</strong>
      </div>
      {disabled && <p className="app-updates-copy">{disabledReason(status?.reason)}</p>}
      {!disabled && <p className="app-updates-copy">{phase === 'ready' ? t('安装前会再次检查任务状态。你可以现在安装，也可以继续工作。', 'Task readiness is checked again before installation. Install now or keep working.')
        : phase === 'preparing' ? t('正在等待后台检查。不会为更新强制中断 Agent 任务。', 'Waiting for the readiness check. Agent tasks will not be force-stopped for this update.')
          : phase === 'installing' ? t('安装器正在接手，请等待应用重新启动。', 'The installer is taking over. Wait for the app to restart.')
            : t('启动后会检查新版本；下载与安装都由你决定。', 'Updates are checked after startup. You decide when to download and install.')}</p>}
      {phase === 'downloading' && <div className="app-updates-progress">
        <progress aria-label={t('更新下载进度', 'Update download progress')} max={knownTotal ? status!.total_bytes! : undefined}
          value={knownTotal ? Math.min(downloaded, status!.total_bytes!) : undefined} />
        <span>{knownTotal ? `${byteSize(downloaded)} / ${byteSize(status!.total_bytes!)}` : t('已下载 {size}，总大小未知', '{size} downloaded; total size unknown', { size: byteSize(downloaded) })}</span>
      </div>}
      {phase === 'preparing' && status?.preparation_progress
        && <PreparationProgress key={status.preparation_progress.attempt_id + ':' + status.preparation_progress.stage} progress={status.preparation_progress} />}
      {status?.error && <UpdateFailure status={status} />}
      {blockers.length > 0 && <div className="app-updates-blockers"><strong>{t('先处理这些事项', 'Resolve these items first')}</strong>
        <ul>{blockers.map((blocker, index) => <li key={index}>{blockerText(blocker)}</li>)}</ul></div>}
      {!disabled && <div className="app-updates-actions">
        {canRestart ? <Button variant="primary" icon="refresh" disabled={busy} onClick={() => void runAppUpdate('restart')}>{t('重新打开当前版本', 'Reopen current version')}</Button>
          : ready ? <Button variant="primary" icon="refresh" disabled={busy || cleanupStatus === 'pending'} onClick={() => setConfirm(true)}>{phase === 'ready' ? t('安装并重启', 'Install and restart') : t('重新尝试安装', 'Try installing again')}</Button>
          : phase === 'available' ? <Button variant="primary" icon="arrowDown" disabled={busy} onClick={() => void runAppUpdate('download')}>{t('下载更新', 'Download update')}</Button>
            : phase === 'preparing' || phase === 'installing' || phase === 'deferred' ? null
              : <Button variant="primary" icon="refresh" busy={phase === 'checking'} disabled={busy} onClick={() => void runAppUpdate('check')}>{phase === 'error' ? t('重新检查', 'Check again') : t('检查更新', 'Check for updates')}</Button>}
        {phase === 'preparing' && capabilities?.cancel_prepare === true && <Button variant="quiet" busy={cancelling} disabled={cancelling} onClick={() => void runAppUpdate('cancel')}>
          {cancelling ? t('正在取消，等待当前步骤结束', 'Cancelling after the current step') : t('请求取消（等待当前步骤结束）', 'Request cancel (after the current step)')}</Button>}
        {(phase === 'downloading' || phase === 'ready' || phase === 'deferred') && <Button variant="quiet" disabled={pending === 'cancel'} onClick={() => void runAppUpdate('cancel')}>
          {phase === 'downloading' ? t('取消下载', 'Cancel download') : t('暂不安装', 'Not now')}</Button>}
      </div>}
      <OrphanCheckpoints enabled={capabilities?.list_orphans === true} canReveal={capabilities?.reveal_checkpoint === true} />
    </div>
    {!!status?.notes && <section className="app-updates-notes"><h3>{t('版本说明', 'Release notes')}</h3><pre>{status.notes}</pre></section>}
    <AgentUpdatesSection />
    <Dialog open={confirm && ready} onClose={() => setConfirm(false)} title={t('安装更新并重启 Crossnode', 'Install update and restart Crossnode')}
      footer={<><Button variant="quiet" onClick={() => setConfirm(false)}>{t('继续工作', 'Keep working')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => { setConfirm(false); void runAppUpdate('install'); }}>{t('确认安装并重启', 'Confirm install and restart')}</Button></>}>
      <p>{t('Crossnode 会先检查所有任务是否已经结束，再退出并安装更新。仍有 Agent、命令或其他活动时会暂缓安装。', 'Crossnode checks that all work has finished before exiting to install. Active agents, commands or other work will defer installation.')}</p>
      <p>{t('安装会重启界面。请先发送或另行保存未发送的文字和附件，并保存终端中的工作。', 'Installation restarts the interface. Send or separately save unsent text and attachments, and save your work in terminals first.')}</p>
      {cleanupStatus === 'failed' && <p className="app-updates-confirm-warning">{t('上次失败留下的备份文件还在磁盘上。重试会另外创建一份新备份，请先确认磁盘空间足够。', 'Files from the failed backup are still on disk. Retrying creates a new backup, so make sure there is enough free space first.')}</p>}
    </Dialog>
  </section>;
}
