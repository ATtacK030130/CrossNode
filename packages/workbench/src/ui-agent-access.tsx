import { useEffect, useRef, useState } from 'react';
import { type Params } from './lib-api.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { useAntigravityLoginSession } from './ui-antigravity-relogin.tsx';
import { Button } from './ui-kit.tsx';
import './styles-agent-access.css';

export type AgentAccessReason = 'AUTHENTICATION_REQUIRED' | 'NETWORK_UNREACHABLE';
export const isAgentAccessReason = (value: unknown): value is AgentAccessReason =>
  value === 'AUTHENTICATION_REQUIRED' || value === 'NETWORK_UNREACHABLE';

type LoginProfile = Params<'agent_profiles.antigravity_login'>['profile'];

const displayCommand = (executable: string, local: boolean, appDir = 'crossnode', geminiDir?: string) => {
  const exe = /\s/.test(executable) ? `& "${executable}"` : executable;
  if (local) return `${exe} acp --login`;
  return (
    `$env:SSH_CONNECTION='1'; ${exe} acp --login` +
    (geminiDir ? ` --gemini-dir "${geminiDir}"` : '') +
    ` --app-data-dir ${appDir}`
  );
};

/**
 * Inline sign-in / connectivity card for the Antigravity CLI. Starts
 * `agy acp --login` silently so Google auth opens in the browser and accepts
 * the pasted one-time authorization code right inside Crossnode.
 */
export function AntigravityAccess({
  reason,
  profile,
  onReload,
  disabled = false,
}: {
  reason: AgentAccessReason;
  profile: LoginProfile;
  onReload: () => void;
  disabled?: boolean;
}) {
  useLocale();
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const reload = useRef(onReload);
  reload.current = onReload;
  const executable = typeof profile.executable === 'string' ? profile.executable : '';
  const local = profile.node_id === 'local';
  const nativeAgy = profile.native_config?.kind === 'antigravity' ? profile.native_config : undefined;

  const login = useAntigravityLoginSession(profile, {
    onSucceeded: () => {
      reload.current();
    },
  });
  const command =
    login.session?.command ||
    (executable ? displayCommand(executable, local, nativeAgy?.app_data_dir || 'crossnode', nativeAgy?.gemini_dir) : '');

  const resetLogin = login.reset;
  useEffect(() => {
    setNote('');
    resetLogin();
  }, [reason, executable, resetLogin]);

  useEffect(() => {
    if (login.session?.state === 'awaiting_code') inputRef.current?.focus();
  }, [login.session?.state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setNote(tr('无法写入剪贴板，请手动选择命令。', 'Clipboard unavailable. Select the command manually.'));
    }
  };

  if (reason === 'NETWORK_UNREACHABLE')
    return (
      <section className="agent-access" data-tone="network" role="status" aria-live="polite">
        <header className="agent-access-head">
          <span className="agent-access-glyph" aria-hidden="true" />
          <div>
            <strong>{tr('无法连接 Google 服务', 'Cannot reach Google services')}</strong>
            <p>{local
              ? tr('Antigravity CLI 自己不读 Windows 系统代理；Crossnode 会把本机开启的系统代理转交给它，但现在仍连不上 Google。',
                  'Antigravity CLI ignores the Windows system proxy on its own. Crossnode hands it the local system proxy when one is on, but Google is still unreachable.')
              : tr('Antigravity CLI 自己不读 Windows 系统代理；Crossnode 会把远端 Windows 主机开启的系统代理转交给它，但现在仍连不上 Google。',
                  'Antigravity CLI ignores the Windows system proxy on its own. Crossnode hands it the remote Windows host’s system proxy when one is on, but Google is still unreachable.')}</p>
          </div>
        </header>
        <ol className="agent-access-steps">
          <li><span>1</span>{local
            ? tr('在 Clash 等代理软件中开启「系统代理」（无需 TUN），并确认规则让 Google 走代理',
                'Turn on "System proxy" in Clash or your proxy app (TUN is not required) and make sure Google is routed through it')
            : tr('在远端 Windows 主机的 Clash 等代理软件中开启「系统代理」（或配置 HTTP(S)_PROXY），并确认规则让 Google 走代理',
                'Turn on "System proxy" (or configure HTTP(S)_PROXY) on the remote Windows host and make sure Google is routed through it')}</li>
          <li><span>2</span>{tr('回到这里重新检测', 'Come back and check again')}</li>
        </ol>
        <div className="agent-access-actions">
          <Button small variant="primary" icon="refresh" disabled={disabled} onClick={onReload}>{tr('重新检测', 'Check again')}</Button>
        </div>
      </section>
    );

  const showCodeForm =
    login.session?.state === 'starting' ||
    login.session?.state === 'awaiting_code' ||
    login.session?.state === 'verifying';
  const verifying = login.session?.state === 'verifying' || login.submitting;

  return (
    <section className="agent-access" data-tone="auth" role="status" aria-live="polite">
      <header className="agent-access-head">
        <span className="agent-access-glyph" aria-hidden="true">✻</span>
        <div>
          <strong>{local ? tr('登录 Antigravity CLI', 'Sign in to Antigravity CLI') : tr('在远端 Windows 主机登录 Antigravity CLI', 'Sign in on the remote Windows host')}</strong>
          <p>{local
            ? tr('点击后将在后台自动拉起 Google 网页认证，无需打开终端窗口；凭据由 CLI 保存在系统凭据管理器中，Crossnode 不会保存。',
                'Crossnode starts Google sign-in in the background without opening a console window. The CLI stores credentials in the OS keyring.')
            : tr('云端/远端 Agent 应在远端主机本身完成登录，不在本机浏览器授权。使用 SSH 密码认证时 Crossnode 会自动尝试解锁远端 Windows 凭据管理器以复用桌面登录；若远端尚未登录或使用 SSH 私钥认证，请在远端 PowerShell 运行下方命令完成登录，再点击「我已登录，重新读取」。',
                'Sign in directly on the remote Windows host rather than your local browser. With SSH password auth, Crossnode automatically unlocks the remote Windows Credential Manager to reuse your desktop sign-in; if not yet signed in or using SSH key auth, run the command below in PowerShell on the remote host, then reload here.')}</p>
        </div>
      </header>
      <ol className="agent-access-steps">
        <li><span>1</span>{local
          ? tr('点击「立即登录」，在浏览器中完成 Google 账号授权', 'Click "Sign in now" and approve with Google in your browser')
          : tr('在远端 Windows 主机的 PowerShell 中运行下方命令，并在远端完成 Google 账号登录', 'Run the command below in PowerShell on the remote Windows host and finish Google sign-in there')}</li>
        <li><span>2</span>{local
          ? tr('将浏览器页面返回的授权码（如 4/0A...）粘贴到下方输入框提交', 'Paste the authorization code shown on the browser page below')
          : tr('远端登录成功后，回到这里点击「我已登录，重新读取」', 'Once signed in on the remote host, click "I’ve signed in, reload" below')}</li>
      </ol>
      {showCodeForm ? (
        <div className="agy-relogin-form" style={{ marginLeft: 28 }}>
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
                ? tr('正在后台验证授权码，请稍候…', 'Verifying authorization code…')
                : tr('粘贴网页中的授权码（如 4/0A...）并按 Enter', 'Paste authorization code (e.g. 4/0A...) and press Enter')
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
      {executable && !showCodeForm ? (
        <div className="agent-access-command">
          <span className="agent-access-prompt" aria-hidden="true">&gt;</span>
          <code title={command}>{command}</code>
          <Button small iconOnly variant="quiet" icon={copied ? 'check' : 'copy'} onClick={() => void copy()}>
            {copied ? tr('已复制', 'Copied') : tr('复制命令', 'Copy command')}</Button>
        </div>
      ) : null}
      <div className="agent-access-actions">
        {!showCodeForm ? (
          <Button small variant="primary" busy={login.starting} disabled={disabled || login.starting || !executable} onClick={() => void login.start()}>
            {tr('立即登录', 'Sign in now')}</Button>
        ) : null}
        {showCodeForm && login.session?.auth_url ? (
          <a className="agy-relogin-link" href={login.session.auth_url} target="_blank" rel="noreferrer">
            {local ? tr('重新打开登录网页', 'Open sign-in page') : tr('打开 Google 登录网页', 'Open Google sign-in page')}
          </a>
        ) : null}
        {showCodeForm ? (
          <Button small variant="quiet" disabled={login.cancelling} onClick={() => void login.cancel()}>
            {tr('取消', 'Cancel')}</Button>
        ) : (
          <Button small variant="quiet" icon="refresh" disabled={disabled} onClick={onReload}>
            {tr('我已登录，重新读取', 'I’ve signed in, reload')}</Button>
        )}
        {login.error || note ? <span className="agent-access-note">{login.error || note}</span> : null}
      </div>
    </section>
  );
}
