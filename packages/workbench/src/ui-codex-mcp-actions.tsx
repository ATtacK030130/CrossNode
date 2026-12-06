import { useEffect, useSyncExternalStore } from 'react';
import { mutate, newId, read, toApiError, type Data } from './lib-api.ts';
import { useVisiblePoll } from './lib-hooks2.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { toast } from './lib-store.ts';
import { Icon } from './ui-icons.tsx';
import { Tip } from './ui-tip.tsx';
import './styles-codex-mcp-actions.css';

type McpStatus = Data<'conversations.mcp.status'>;
type OAuthResult = Data<'conversations.mcp.oauth.get'>;
type ReloadResult = Data<'conversations.mcp.reload.get'>;

type OAuthAttempt = { id: string; server: string; result?: OAuthResult; busy: boolean; error?: string };
type ReloadAttempt = { id: string; result?: ReloadResult; busy: boolean; error?: string };

/*
 * Attempts outlive the overview pane so closing and reopening it never mints a new request:
 * a pending attempt keeps its original ID and is only ever re-read with `.get`. After a full
 * page reload the Host's `pending_reload_id` / `pending_oauth_ids` restore the same attempts.
 */
const oauthAttempts = new Map<string, OAuthAttempt>();
const reloadAttempts = new Map<string, ReloadAttempt>();
const resumedIds = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
function emit() {
  version++;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function useAttempts() {
  return useSyncExternalStore(subscribe, () => version, () => version);
}
const oauthKey = (conversationId: string, server: string) => conversationId + '\0' + server;

const OAUTH_DONE = new Set(['succeeded', 'failed', 'rejected']);
const RELOAD_DONE = new Set(['accepted', 'rejected']);

/** Test hook: forget remembered attempts between fixtures. */
export function resetCodexMcpAttempts() {
  oauthAttempts.clear();
  reloadAttempts.clear();
  resumedIds.clear();
  emit();
}

/** Only plain http(s) pages without embedded credentials may be opened. */
export function safeAuthorizationUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function errorText(error: unknown): string {
  const api = toApiError(error, null, true);
  switch (api.code) {
    case 'VERSION_CONFLICT':
      return tr('会话已变化，请刷新连接状态后重试', 'The conversation changed; refresh and try again');
    case 'RUNTIME_BUSY':
      return tr('回复进行中，稍后再试', 'A reply is in progress; try again later');
    case 'PENDING_OPERATIONS':
      return tr('还有操作待核对', 'Operations still need reconciliation');
    case 'STATE_UNKNOWN':
      return tr('请先确认上一次请求的结果', 'Check the previous request first');
    default:
      return api.uncertain
        ? tr('结果待确认', 'Outcome unconfirmed')
        : api.message || tr('操作失败', 'Action failed');
  }
}

function runtimeParams(status: McpStatus) {
  return status.session_id && status.native_session_id
    ? {
        conversation_id: status.conversation_id,
        expected_revision: status.conversation_revision,
        expected_session_id: status.session_id,
        expected_native_session_id: status.native_session_id,
      }
    : null;
}

/* ---------------- Reload all MCP configuration ---------------- */

async function checkReload(conversationId: string, attempt: ReloadAttempt, onRefresh: () => void) {
  if (attempt.busy) return;
  attempt.busy = true;
  emit();
  try {
    const result = await read('conversations.mcp.reload.get', { conversation_id: conversationId, id: attempt.id });
    attempt.result = result;
    attempt.error = undefined;
    if (result.status === 'accepted') {
      toast(tr('MCP 配置已重新加载', 'MCP configuration reloaded'), 'ok');
      onRefresh();
    }
  } catch (error) {
    if (toApiError(error).code === 'NOT_FOUND') reloadAttempts.delete(conversationId);
    else attempt.error = errorText(error);
  } finally {
    attempt.busy = false;
    emit();
  }
}

async function startReload(status: McpStatus, onRefresh: () => void) {
  const params = runtimeParams(status);
  if (!params) return;
  const previous = reloadAttempts.get(status.conversation_id);
  // An unconfirmed reload is re-read, never re-sent under a new ID.
  if (previous && (previous.busy || !previous.result || previous.result.status === 'unknown')) {
    return checkReload(status.conversation_id, previous, onRefresh);
  }
  const attempt: ReloadAttempt = { id: newId('mcpreload'), busy: true };
  reloadAttempts.set(status.conversation_id, attempt);
  emit();
  try {
    const result = await mutate(
      'conversations.mcp.reload',
      { ...params, id: attempt.id },
      tr('重新加载 MCP 配置', 'Reload MCP configuration'),
    );
    attempt.result = result;
    if (result.status === 'accepted') {
      toast(tr('MCP 配置已重新加载', 'MCP configuration reloaded'), 'ok');
      onRefresh();
    }
  } catch (error) {
    const api = toApiError(error, null, true);
    // A proven rejection leaves nothing to verify; an uncertain one keeps its ID for `.get`.
    if (!api.uncertain) reloadAttempts.delete(status.conversation_id);
    attempt.error = errorText(error);
    if (api.code === 'VERSION_CONFLICT') onRefresh();
    if (!api.uncertain) toast(tr('未能重新加载 MCP 配置：', 'Could not reload MCP configuration: ') + attempt.error, 'bad');
  } finally {
    attempt.busy = false;
    emit();
  }
}

/** Reloads every Codex MCP server from configuration (`config/mcpServer/reload`). */
export function CodexMcpReloadAction({ status, onRefresh }: { status: McpStatus | null; onRefresh: () => void }) {
  useLocale();
  useAttempts();
  const conversationId = status?.conversation_id ?? null;
  const pendingId = status?.pending_reload_id;
  useEffect(() => {
    if (!conversationId || !pendingId || reloadAttempts.has(conversationId) || resumedIds.has(pendingId)) return;
    resumedIds.add(pendingId);
    const attempt: ReloadAttempt = { id: pendingId, busy: false };
    reloadAttempts.set(conversationId, attempt);
    void checkReload(conversationId, attempt, onRefresh);
  }, [conversationId, pendingId, onRefresh]);
  const attempt = conversationId ? reloadAttempts.get(conversationId) : undefined;
  const unresolved = !!attempt && (attempt.busy || !attempt.result || !RELOAD_DONE.has(attempt.result.status));
  useVisiblePoll(() => {
    if (conversationId && attempt && unresolved && !attempt.busy) void checkReload(conversationId, attempt, onRefresh);
  }, 4000);
  if (!status || status.reload_allowed === undefined) return null;
  const allowed = status.reload_allowed === true && !!runtimeParams(status);
  const label = attempt?.busy
    ? tr('正在重新加载 MCP 配置…', 'Reloading MCP configuration…')
    : unresolved
      ? tr('重新加载结果待确认，点击查询', 'Reload unconfirmed; click to check')
      : allowed
        ? tr('重新加载全部 MCP 配置', 'Reload all MCP configuration')
        : tr('当前无法重新加载 MCP 配置', 'MCP configuration cannot be reloaded right now');
  return (
    <Tip label={attempt?.error ? label + ' · ' + attempt.error : label} side="bottom">
      <button
        type="button"
        className="overview-icon-btn codex-mcp-reload"
        data-state={attempt?.busy ? 'busy' : unresolved ? 'unknown' : undefined}
        aria-label={label}
        aria-busy={attempt?.busy || undefined}
        disabled={attempt?.busy || (!unresolved && !allowed)}
        onClick={() => void startReload(status, onRefresh)}
      >
        <Icon name="refresh" size={14} />
      </button>
    </Tip>
  );
}

/* ---------------- Per-server OAuth login ---------------- */

async function checkOAuth(conversationId: string, attempt: OAuthAttempt, onRefresh: () => void) {
  if (attempt.busy) return;
  attempt.busy = true;
  emit();
  try {
    const result = await read('conversations.mcp.oauth.get', { conversation_id: conversationId, id: attempt.id });
    const wasDone = attempt.result ? OAUTH_DONE.has(attempt.result.status) : false;
    attempt.result = result;
    attempt.error = undefined;
    if (!wasDone && result.status === 'succeeded') {
      toast(tr('{0} 已完成授权', '{0} is authorized', { 0: result.server_name }), 'ok');
      onRefresh();
    }
  } catch (error) {
    if (toApiError(error).code === 'NOT_FOUND') oauthAttempts.delete(oauthKey(conversationId, attempt.server));
    else attempt.error = errorText(error);
  } finally {
    attempt.busy = false;
    emit();
  }
}

async function startOAuth(status: McpStatus, server: string, onRefresh: () => void) {
  const params = runtimeParams(status);
  if (!params) return;
  const key = oauthKey(status.conversation_id, server);
  const previous = oauthAttempts.get(key);
  if (previous?.busy) return;
  // Pending or unconfirmed attempts are re-read; only a finished one, or an unknown one the
  // Host explicitly allows to restart, may start a new login.
  if (previous && (!previous.result || previous.result.status === 'pending' ||
    (previous.result.status === 'unknown' && previous.result.restart_allowed !== true))) {
    return checkOAuth(status.conversation_id, previous, onRefresh);
  }
  const attempt: OAuthAttempt = { id: newId('mcpoauth'), server, busy: true };
  oauthAttempts.set(key, attempt);
  emit();
  try {
    attempt.result = await mutate(
      'conversations.mcp.oauth.login',
      { ...params, id: attempt.id, server_name: server },
      tr('登录 MCP 服务 {0}', 'Sign in to MCP server {0}', { 0: server }),
    );
    if (attempt.result.status === 'succeeded') {
      toast(tr('{0} 已完成授权', '{0} is authorized', { 0: server }), 'ok');
      onRefresh();
    }
  } catch (error) {
    const api = toApiError(error, null, true);
    if (!api.uncertain) oauthAttempts.delete(key);
    attempt.error = errorText(error);
    if (api.code === 'VERSION_CONFLICT') onRefresh();
    if (!api.uncertain) toast(tr('未能开始授权：', 'Could not start authorization: ') + attempt.error, 'bad');
  } finally {
    attempt.busy = false;
    emit();
  }
}

/** Restores attempts the Host still tracks (after a page reload) without starting new ones. */
export function useResumeCodexMcpOAuth(status: McpStatus | null, onRefresh: () => void) {
  const conversationId = status?.conversation_id ?? null;
  const pendingKey = (status?.pending_oauth_ids ?? []).join(',');
  useEffect(() => {
    if (!conversationId || !pendingKey) return;
    for (const id of pendingKey.split(',')) {
      if (resumedIds.has(id) || [...oauthAttempts.values()].some((attempt) => attempt.id === id)) continue;
      resumedIds.add(id);
      void read('conversations.mcp.oauth.get', { conversation_id: conversationId, id })
        .then((result) => {
          const key = oauthKey(conversationId, result.server_name);
          if (oauthAttempts.has(key)) return;
          oauthAttempts.set(key, { id, server: result.server_name, result, busy: false });
          emit();
          if (result.status === 'succeeded') onRefresh();
        })
        .catch(() => {});
    }
  }, [conversationId, pendingKey, onRefresh]);
}

/** OAuth state for one Codex MCP server, shown inline in its connector row. */
export function CodexMcpOAuthAction({
  status,
  server,
  needsAuth,
  onRefresh,
}: {
  status: McpStatus;
  server: string;
  needsAuth: boolean;
  onRefresh: () => void;
}) {
  useLocale();
  useAttempts();
  const attempt = oauthAttempts.get(oauthKey(status.conversation_id, server));
  const state = attempt?.result?.status;
  const pending = !!attempt && (attempt.busy || !attempt.result || state === 'pending' || state === 'unknown');
  useVisiblePoll(() => {
    if (attempt && pending && !attempt.busy && state !== 'unknown') void checkOAuth(status.conversation_id, attempt, onRefresh);
  }, 3000);
  if (status.oauth_login_allowed === undefined) return null;
  if (!attempt && !needsAuth) return null;
  const allowed = status.oauth_login_allowed === true && !!runtimeParams(status);
  const url = state === 'pending' && attempt?.result?.browser_ready ? safeAuthorizationUrl(attempt.result.authorization_url) : null;

  if (attempt?.busy && !attempt.result) {
    return <span className="codex-mcp-oauth" data-state="busy" role="status">{tr('准备中…', 'Preparing…')}</span>;
  }
  if (url) {
    return (
      <span className="codex-mcp-oauth" data-state="pending">
        <a className="overview-quiet-link" href={url} target="_blank" rel="noopener noreferrer"
          title={tr('在浏览器中完成 {0} 的授权', 'Finish authorizing {0} in the browser', { 0: server })}>
          {tr('打开授权页', 'Open sign-in')}
        </a>
      </span>
    );
  }
  if (state === 'pending') {
    return (
      <button type="button" className="overview-quiet-link codex-mcp-oauth" data-state="pending" disabled={attempt?.busy}
        title={tr('授权回调尚未就绪', 'The authorization callback is not ready yet')}
        onClick={() => attempt && void checkOAuth(status.conversation_id, attempt, onRefresh)}>
        {tr('等待回调…', 'Waiting…')}
      </button>
    );
  }
  if (attempt && (state === 'unknown' || !attempt.result)) {
    const restart = attempt.result?.restart_allowed === true && allowed;
    return (
      <button type="button" className="overview-quiet-link codex-mcp-oauth" data-state="unknown" disabled={attempt.busy}
        title={attempt.error ?? tr('授权结果待确认', 'Authorization outcome unconfirmed')}
        onClick={() => void (restart ? startOAuth(status, server, onRefresh) : checkOAuth(status.conversation_id, attempt, onRefresh))}>
        {restart ? tr('重新登录', 'Sign in again') : tr('查询结果', 'Check')}
      </button>
    );
  }
  if (state === 'succeeded' && !needsAuth) {
    return <span className="codex-mcp-oauth" data-state="succeeded" role="status">{tr('已授权', 'Authorized')}</span>;
  }
  if (!needsAuth) return null;
  const failed = state === 'failed' || state === 'rejected';
  return (
    <button type="button" className="overview-quiet-link codex-mcp-oauth" data-state={failed ? 'failed' : undefined}
      disabled={!allowed}
      title={!allowed
        ? tr('当前无法开始授权', 'Authorization cannot start right now')
        : failed
          ? tr('上次授权未完成，点击重试', 'The last sign-in did not finish; click to retry')
          : tr('登录 {0}', 'Sign in to {0}', { 0: server })}
      onClick={() => void startOAuth(status, server, onRefresh)}>
      {failed ? tr('重试登录', 'Retry sign-in') : tr('登录', 'Sign in')}
    </button>
  );
}
