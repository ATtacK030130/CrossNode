import { useEffect, useState } from 'react';
import { getBootstrapBeta } from './lib-bootstrap.ts';
import { t, useLocale } from './lib-i18n.ts';
import { Button, Dialog } from './ui-kit.tsx';
import { Mark, Icon } from './ui-icons.tsx';
import { runAppUpdate, scheduleAppUpdateCheck, useAppUpdates, type AppUpdateStatus, type UpdateBlocker } from './lib-app-updates.ts';
import { AgentUpdatesSection } from './ui-agent-updates.tsx';
import './styles-app-updates.css';

export function AppUpdateObserver() {
  useEffect(() => { scheduleAppUpdateCheck(); }, []);
  return null;
}

const byteSize = (value: number) => value >= 1048576 ? (value / 1048576).toFixed(1) + ' MB'
  : value >= 1024 ? (value / 1024).toFixed(1) + ' KB' : value + ' B';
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
    deferred: [t('暂时无法安装', 'Installation deferred')], preparing: [t('正在确认可以安全重启', 'Checking readiness to restart')],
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
  const ready = phase === 'ready' || phase === 'deferred';
  const canRestart = phase === 'error' && status?.can_restart === true;
  const blockers = status?.blockers ?? status?.error?.blockers ?? [];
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
        <strong>{phaseLabel(phase, checked)}</strong>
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
      {status?.error && <div className="app-updates-error"><p>{errorMessage(status.error.code)}</p>
        <details><summary>{t('错误详情', 'Error details')}</summary><code>{status.error.code}</code><p>{status.error.message}</p></details></div>}
      {blockers.length > 0 && <div className="app-updates-blockers"><strong>{t('先处理这些事项', 'Resolve these items first')}</strong>
        <ul>{blockers.map((blocker, index) => <li key={index}>{blockerText(blocker)}</li>)}</ul></div>}
      {!disabled && <div className="app-updates-actions">
        {canRestart ? <Button variant="primary" icon="refresh" disabled={busy} onClick={() => void runAppUpdate('restart')}>{t('重新打开当前版本', 'Reopen current version')}</Button>
          : ready ? <Button variant="primary" icon="refresh" disabled={busy} onClick={() => setConfirm(true)}>{phase === 'deferred' ? t('重新尝试安装', 'Try installing again') : t('安装并重启', 'Install and restart')}</Button>
          : phase === 'available' ? <Button variant="primary" icon="arrowDown" disabled={busy} onClick={() => void runAppUpdate('download')}>{t('下载更新', 'Download update')}</Button>
            : <Button variant="primary" icon="refresh" busy={phase === 'checking'} disabled={busy} onClick={() => void runAppUpdate('check')}>{phase === 'error' ? t('重新检查', 'Check again') : t('检查更新', 'Check for updates')}</Button>}
        {(phase === 'downloading' || ready) && <Button variant="quiet" disabled={pending === 'cancel'} onClick={() => void runAppUpdate('cancel')}>
          {phase === 'downloading' ? t('取消下载', 'Cancel download') : t('暂不安装', 'Not now')}</Button>}
      </div>}
    </div>
    {!!status?.notes && <section className="app-updates-notes"><h3>{t('版本说明', 'Release notes')}</h3><pre>{status.notes}</pre></section>}
    <AgentUpdatesSection />
    <Dialog open={confirm && ready} onClose={() => setConfirm(false)} title={t('安装更新并重启 Crossnode', 'Install update and restart Crossnode')}
      footer={<><Button variant="quiet" onClick={() => setConfirm(false)}>{t('继续工作', 'Keep working')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => { setConfirm(false); void runAppUpdate('install'); }}>{t('确认安装并重启', 'Confirm install and restart')}</Button></>}>
      <p>{t('Crossnode 会先检查所有任务是否已经结束，再退出并安装更新。仍有 Agent、命令或其他活动时会暂缓安装。', 'Crossnode checks that all work has finished before exiting to install. Active agents, commands or other work will defer installation.')}</p>
      <p>{t('安装会重启界面。请先发送或另行保存未发送的文字和附件，并保存终端中的工作。', 'Installation restarts the interface. Send or separately save unsent text and attachments, and save your work in terminals first.')}</p>
    </Dialog>
  </section>;
}
