import { t as tr } from './lib-i18n.ts';
import type { ApiError } from './lib-api.ts';

export type BrowserLoadPhase = 'idle' | 'loading' | 'stopped' | 'error';

export type BrowserFailureCategory =
  | 'network'
  | 'connection_refused'
  | 'connection_reset'
  | 'timeout'
  | 'dns'
  | 'proxy'
  | 'tls'
  | 'scope_denied'
  | 'snapshot_failed'
  | 'closed'
  | 'limit_reached'
  | 'file_not_found'
  | 'unknown';

export interface BrowserNavigationFailure {
  category: BrowserFailureCategory;
  stage: 'navigation' | 'snapshot';
  message: string;
  url?: string;
  uncertain?: boolean;
  at: string;
}

export interface BrowserPopupNotice {
  id: string;
  kind: 'opened' | 'limit_reached' | 'requires_window' | 'scope_denied' | 'blocked';
  url?: string;
  external_url?: string;
  public_tab_url?: string;
  browser_id?: string;
  background?: boolean;
  reason: string;
  at: string;
}

export type BrowserPreviewKind =
  | 'project_local'
  | 'service'
  | 'terminal_local'
  | 'terminal_remote'
  | 'project_file';

export type BrowserPreviewUnavailableReason =
  | 'terminal_closed'
  | 'node_disconnected'
  | 'service_stopped'
  | 'redacted_url'
  | 'missing_source';

export interface BrowserPreviewProvenance {
  kind: BrowserPreviewKind;
  node_id: string;
  node_label: string;
  original_port: number;
  original_origin: string;
  forwarded: boolean;
  terminal_id?: string;
  terminal_name?: string;
  service_id?: string;
  forward_status?: 'active' | 'disconnected';
}

export interface RecentBrowserPreview {
  key: string;
  browser_id: string;
  active_browser_id: string | null;
  url: string;
  file_url?: string;
  title: string;
  source: 'web' | 'service' | 'local';
  owner_profile?: 'project' | 'temporary';
  owner_only?: true;
  preview?: BrowserPreviewProvenance;
  action:
    | 'focus_active'
    | 'reopen_service'
    | 'reopen_terminal'
    | 'reopen_local'
    | 'reopen_web'
    | 'reopen_file'
    | 'unavailable';
  unavailable_reason?: BrowserPreviewUnavailableReason;
  updated_at: string;
}

export interface PreviewOriginBadge {
  label: string;
  shortLabel: string;
  detail: string;
  status: 'normal' | 'forwarded' | 'disconnected';
}

export function formatPreviewOriginBadge(preview: BrowserPreviewProvenance): PreviewOriginBadge {
  if (preview.kind === 'project_file') {
    return {
      label: tr('项目文件', 'Project file'),
      shortLabel: tr('项目文件', 'Project file'),
      detail: `${tr('项目本地文件预览', 'Project file preview')} · ${preview.node_label}`,
      status: 'normal',
    };
  }
  const portPart = preview.original_port > 0 ? ` · ${preview.original_port}` : '';
  const baseNodePort = `${preview.node_label}${portPart}`;
  if (preview.kind === 'terminal_remote' || preview.forwarded) {
    const disconnected = preview.forward_status === 'disconnected';
    const label = disconnected
      ? tr(`${baseNodePort}（转发已断开）`, `${baseNodePort} (forward disconnected)`)
      : tr(`${baseNodePort}（已转发）`, `${baseNodePort} (forwarded)`);
    const parts = [
      preview.node_label,
      preview.terminal_name,
      preview.original_origin,
      disconnected
        ? tr('端口转发已断开', 'Port forward disconnected')
        : tr('已通过受控端口转发访问', 'Forwarded from remote node'),
    ].filter(Boolean);
    return {
      label,
      shortLabel: baseNodePort,
      detail: parts.join(' · '),
      status: disconnected ? 'disconnected' : 'forwarded',
    };
  }
  if (preview.kind === 'service') {
    const label = tr(`开发服务${portPart}`, `Dev service${portPart}`);
    const parts = [
      tr('项目开发服务', 'Project dev service'),
      preview.node_label,
      preview.original_origin,
    ].filter(Boolean);
    return {
      label,
      shortLabel: baseNodePort,
      detail: parts.join(' · '),
      status: 'normal',
    };
  }
  if (preview.kind === 'terminal_local') {
    const label = tr(`终端 ${baseNodePort}`, `Terminal ${baseNodePort}`);
    const parts = [
      tr('本机终端预览', 'Local terminal preview'),
      preview.node_label,
      preview.terminal_name,
      preview.original_origin,
    ].filter(Boolean);
    return {
      label,
      shortLabel: baseNodePort,
      detail: parts.join(' · '),
      status: 'normal',
    };
  }
  const label = tr(`项目 ${baseNodePort}`, `Project ${baseNodePort}`);
  const parts = [
    tr('项目本机预览', 'Local project preview'),
    preview.node_label,
    preview.original_origin,
  ].filter(Boolean);
  return {
    label,
    shortLabel: baseNodePort,
    detail: parts.join(' · '),
    status: 'normal',
  };
}

/**
 * Remote-forwarded previews must NEVER be opened in the local system browser because
 * `localhost:<port>` on the local machine would hit the wrong host or nothing at all.
 */
export function canOpenPreviewInSystemBrowser(
  preview: BrowserPreviewProvenance | undefined,
  isLocalOrService: boolean,
): boolean {
  if (preview) {
    if (preview.forwarded || preview.node_id !== 'local' || preview.kind === 'project_file') {
      return false;
    }
  }
  return !isLocalOrService;
}

export function describeUnavailablePreview(
  reason: BrowserPreviewUnavailableReason | undefined,
  preview?: BrowserPreviewProvenance,
): { message: string; recovery: 'terminal' | 'services' | 'none' } {
  switch (reason) {
    case 'terminal_closed':
      return {
        message: tr(
          '原终端已关闭，原转发端口已回收。请打开终端重启服务后再预览。',
          'Source terminal closed and its forward was released. Restart the service in Terminal to preview again.',
        ),
        recovery: 'terminal',
      };
    case 'node_disconnected':
      return {
        message: tr(
          `${preview?.node_label || '远端节点'}当前未连接，请先在终端中重连该节点后再预览。`,
          `${preview?.node_label || 'Remote node'} is disconnected. Reconnect it in Terminal first.`,
        ),
        recovery: 'terminal',
      };
    case 'service_stopped':
      return {
        message: tr(
          '对应开发服务已停止或已移除，请先重新启动该服务。',
          'This development service is stopped or removed. Restart it first.',
        ),
        recovery: 'services',
      };
    case 'redacted_url':
      return {
        message: tr(
          '原链接包含敏感参数并已脱敏，无法直接重放。请从原终端或服务入口重新打开。',
          'Sensitive URL parameters were redacted. Reopen from the source terminal or service.',
        ),
        recovery: 'terminal',
      };
    case 'missing_source':
    default:
      return {
        message: tr(
          '缺少来源机器信息，已禁止猜测本机端口重放。请从对应终端重新打开预览。',
          'Source machine provenance is missing. Reopen from the intended terminal instead of guessing a local port.',
        ),
        recovery: 'terminal',
      };
  }
}

export interface BrowserFailureView {
  category: BrowserFailureCategory;
  title: string;
  summary: string;
  detail: string;
  uncertain: boolean;
  canCheckTerminal: boolean;
  canCheckStatus: boolean;
  canOpenExternal: boolean;
  searchHost?: string;
}

export function formatBrowserDestination(raw: string | undefined): string {
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    const pathname = url.pathname.startsWith('/launch/')
      ? '/launch/[redacted]'
      : url.pathname === '/'
        ? ''
        : url.pathname;
    return url.host + pathname;
  } catch {
    return raw.slice(0, 120);
  }
}

export function isLoopbackAddress(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return (
      url.hostname === 'localhost' ||
      url.hostname === '[::1]' ||
      url.hostname === '0.0.0.0' ||
      url.hostname === '[::]' ||
      /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
    );
  } catch {
    return false;
  }
}

export function safeExternalBrowserUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (url.pathname.startsWith('/launch/')) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function inferFailureCategory(code: string, message: string): BrowserFailureCategory {
  if (code === 'BROWSER_NETWORK_UNAVAILABLE') return 'network';
  if (code === 'BROWSER_DNS_FAILED' || code === 'BROWSER_PROXY_DNS_UNSUPPORTED') return 'dns';
  if (code === 'BROWSER_PROXY_UNAVAILABLE' || code === 'BROWSER_PROXY_UNSUPPORTED') return 'proxy';
  if (code === 'BROWSER_LIMIT') return 'limit_reached';
  if (code === 'SCOPE_DENIED') return 'scope_denied';
  if (code === 'BROWSER_CLOSED' || code === 'NOT_FOUND') return 'closed';
  if (/Initial page snapshot failed/i.test(message)) return 'snapshot_failed';
  if (/Connection was refused|ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(message)) return 'connection_refused';
  if (/Connection was reset|ECONNRESET|ERR_CONNECTION_RESET/i.test(message)) return 'connection_reset';
  if (/Name resolution failed|synthetic DNS|ERR_NAME_NOT_RESOLVED/i.test(message)) return 'dns';
  if (/Proxy connection failed|ERR_PROXY|ERR_TUNNEL/i.test(message)) return 'proxy';
  if (/Secure connection failed|ERR_CERT|ERR_SSL/i.test(message)) return 'tls';
  if (/Timed out|ETIMEDOUT|ERR_CONNECTION_TIMED_OUT/i.test(message)) return 'timeout';
  return 'unknown';
}

export function describeBrowserFailure(
  category: BrowserFailureCategory,
  options: {
    destination?: string;
    url?: string;
    detail: string;
    isLocalOrService?: boolean;
    uncertain?: boolean;
    code?: string;
    preview?: BrowserPreviewProvenance;
  },
): BrowserFailureView {
  const preview = options.preview;
  const badge = preview ? formatPreviewOriginBadge(preview) : null;
  const dest = options.destination || badge?.label || tr('目标页面', 'Target page');
  const local = Boolean(options.isLocalOrService || preview);
  const uncertain = Boolean(options.uncertain || options.code === 'BROWSER_EFFECT_UNKNOWN');
  const canOpenExternal = canOpenPreviewInSystemBrowser(preview, local);

  if (
    preview &&
    (preview.forwarded || preview.kind === 'terminal_remote') &&
    preview.forward_status === 'disconnected' &&
    ['connection_refused', 'connection_reset', 'timeout', 'closed', 'unknown'].includes(category)
  ) {
    const portPart = preview.original_port > 0 ? ` · ${preview.original_port}` : '';
    return {
      category,
      title: tr(
        `${preview.node_label}${portPart} 转发已断开`,
        `${preview.node_label}${portPart} forward disconnected`,
      ),
      summary: tr(
        '原终端或远端节点连接已中断，受控转发通道已回收。请先查看终端确认节点和服务状态，再重新打开预览。',
        'The remote port forward closed. Check the terminal and node status, then reopen the preview.',
      ),
      detail: options.detail,
      uncertain,
      canCheckTerminal: true,
      canCheckStatus: uncertain,
      canOpenExternal: false,
    };
  }

  switch (category) {
    case 'network':
      return {
        category,
        title: tr('网络连接不可用', 'Network unavailable'),
        summary: tr('请检查网络连接和代理设置后重试。', 'Check the network and proxy settings and try again.'),
        detail: options.detail,
        uncertain,
        canCheckTerminal: local,
        canCheckStatus: uncertain,
        canOpenExternal,
      };
    case 'connection_refused':
      return {
        category,
        title: tr(
          `${badge ? badge.label : dest} 拒绝连接`,
          `${badge ? badge.label : dest} refused connection`,
        ),
        summary: local
          ? preview?.forwarded
            ? tr(
                `${preview.node_label} 上的目标端口当前没有接受连接。请查看对应远端终端确认服务监听状态，就绪后再重新打开。`,
                `The port on ${preview.node_label} is not accepting connections. Check its terminal and reopen once ready.`,
              )
            : tr(
                '目标端口当前没有接受连接。可先查看终端确认监听状态，就绪后再重新打开。',
                'The target port is not accepting connections. Check the terminal and reopen once ready.',
              )
          : tr('目标服务器拒绝了此次连接，请确认地址和网络状态后重试。', 'The destination refused the connection. Verify the address and retry.'),
        detail: options.detail,
        uncertain,
        canCheckTerminal: local,
        canCheckStatus: uncertain,
        canOpenExternal,
      };
    case 'dns': {
      // A search should never include the failed URL's path, query or fragment.
      const external = canOpenExternal && safeExternalBrowserUrl(options.url);
      const host = external ? new URL(external).hostname : undefined;
      return {
        category,
        searchHost: host,
        title: tr(`无法解析 ${host || dest}`, `Could not resolve ${host || dest}`),
        summary: options.code === 'BROWSER_DNS_FAILED' && !uncertain
          ? tr('未能找到这个网站，页面尚未加载。请检查网址或网络连接后重试。', 'The site could not be found. No page was loaded. Check the address or network and retry.')
          : tr('域名解析失败或当前网络代理返回了不可用地址。请检查网址或网络代理设置。', 'Name resolution failed or the active network route returned an unusable address.'),
        detail: options.detail,
        uncertain,
        canCheckTerminal: false,
        canCheckStatus: uncertain,
        canOpenExternal,
      };
    }
    case 'proxy':
      return {
        category,
        title: tr('代理连接失败', 'Proxy connection failed'),
        summary: tr('当前代理未能连接到目标地址，请检查本机代理或网络设置后重试。', 'The active proxy could not reach the target. Check proxy settings and try again.'),
        detail: options.detail,
        uncertain,
        canCheckTerminal: false,
        canCheckStatus: uncertain,
        canOpenExternal,
      };
    case 'tls':
      return {
        category,
        title: tr('安全连接（证书）校验失败', 'Secure connection failed'),
        summary: tr('目标站点的 TLS/HTTPS 证书校验未通过，未能建立安全连接。', 'TLS certificate validation failed for this destination.'),
        detail: options.detail,
        uncertain,
        canCheckTerminal: false,
        canCheckStatus: uncertain,
        canOpenExternal,
      };
    case 'timeout':
      return {
        category,
        title: tr(`打开 ${dest} 超时`, `Timed out opening ${dest}`),
        summary: uncertain
          ? tr('页面响应超时，之前的导航可能已经发出。可先核对当前状态，或由你决定是否重新打开。', 'The page timed out. The request may have started; check status before retrying.')
          : tr('目标页面在限定时间内没有完成响应，请稍后重试。', 'The page did not respond in time.'),
        detail: options.detail,
        uncertain,
        canCheckTerminal: local,
        canCheckStatus: uncertain,
        canOpenExternal,
      };
    case 'connection_reset':
      return {
        category,
        title: tr(`与 ${dest} 的连接被中断`, `Connection to ${dest} was reset`),
        summary: tr('连接在传输过程中被重置。可检查网络或来源服务后重新尝试。', 'The connection was reset during navigation.'),
        detail: options.detail,
        uncertain,
        canCheckTerminal: local,
        canCheckStatus: uncertain,
        canOpenExternal,
      };
    case 'snapshot_failed':
      return {
        category,
        title: tr('页面已发起打开，但未能完成读取', 'Navigation started, but initial read failed'),
        summary: tr('结果未确认：页面可能已经加载或触发操作，系统不会自动重发。请先核对状态，再决定是否重新打开。', 'Outcome unconfirmed: the page may have loaded. Check status before reopening.'),
        detail: options.detail,
        uncertain: true,
        canCheckTerminal: local,
        canCheckStatus: true,
        canOpenExternal,
      };
    case 'scope_denied':
      return {
        category,
        title: tr('当前标签不允许访问该地址', 'Address is outside this tab’s scope'),
        summary: tr('该地址超出了当前预览或任务允许的来源范围。', 'This destination is outside the permitted scope for the current tab.'),
        detail: options.detail,
        uncertain: false,
        canCheckTerminal: false,
        canCheckStatus: false,
        canOpenExternal,
      };
    case 'limit_reached':
      return {
        category,
        title: tr('此会话已打开 4 个页面', 'Four pages are already open in this conversation'),
        summary: tr('关闭一个已有标签页后，即可再打开新页面。', 'Close an existing tab before opening another page.'),
        detail: options.detail,
        uncertain: false,
        canCheckTerminal: false,
        canCheckStatus: false,
        canOpenExternal: false,
      };
    case 'closed':
      return {
        category,
        title: tr('浏览器页面已关闭', 'Browser page closed'),
        summary: tr('该页面实例已结束，如需继续请重新打开。', 'This page is no longer running. Reopen it to continue.'),
        detail: options.detail,
        uncertain: false,
        canCheckTerminal: false,
        canCheckStatus: false,
        canOpenExternal: false,
      };
    default:
      return {
        category: 'unknown',
        title: uncertain
          ? tr(`打开 ${dest} 的结果未确认`, `Outcome for ${dest} is unconfirmed`)
          : tr(`无法打开 ${dest}`, `Could not open ${dest}`),
        summary: uncertain
          ? tr('导航过程中发生错误，页面可能已部分加载。请先核对状态，再决定是否重新加载。', 'An error occurred during navigation. Check status before retrying.')
          : tr('浏览器未能完成本次请求，可展开技术详情查看错误分类。', 'The browser could not complete this request.'),
        detail: options.detail,
        uncertain,
        canCheckTerminal: local,
        canCheckStatus: uncertain,
        canOpenExternal,
      };
  }
}

export function describeOpenError(
  error: ApiError,
  url: string | undefined,
  isLocalOrService: boolean,
  preview?: BrowserPreviewProvenance,
  destinationLabel?: string,
): BrowserFailureView {
  if (preview?.kind === 'project_file') {
    const detail = `${error.code}: ${error.message}`;
    if (error.code === 'NOT_FOUND') {
      return {
        category: 'file_not_found',
        title: tr('文件不存在', 'File not found'),
        summary: tr(
          '该文件可能尚未创建，或已被移动、删除。文件恢复后点击重试即可打开。',
          'This file may not have been created yet, or it was moved or deleted. Retry once it is available.',
        ),
        detail,
        uncertain: false,
        canCheckTerminal: false,
        canCheckStatus: false,
        canOpenExternal: false,
      };
    }
    if (error.code === 'SCOPE_DENIED') {
      return {
        category: 'scope_denied',
        title: tr('无法访问该文件', 'Cannot access this file'),
        summary:
          error.message ||
          tr(
            '该文件不在当前项目允许访问的范围内，或受工作区安全策略限制。',
            'This file is outside the current project or restricted by workspace policy.',
          ),
        detail,
        uncertain: false,
        canCheckTerminal: false,
        canCheckStatus: false,
        canOpenExternal: false,
      };
    }
    if (error.code === 'PATH_UNSUPPORTED') {
      return {
        category: 'unknown',
        title: tr('不支持预览该路径', 'Cannot preview this path'),
        summary:
          error.message ||
          tr(
            '预览需要当前项目内的普通文件。',
            'Preview requires a regular file inside the current project.',
          ),
        detail,
        uncertain: false,
        canCheckTerminal: false,
        canCheckStatus: false,
        canOpenExternal: false,
      };
    }
    if (error.code !== 'BROWSER_LIMIT') {
      const category = inferFailureCategory(error.code, error.message);
      const base = describeBrowserFailure(category, {
        destination: destinationLabel || formatBrowserDestination(url) || tr('项目文件', 'Project file'),
        detail,
        isLocalOrService: false,
        uncertain: error.uncertain || error.code === 'BROWSER_EFFECT_UNKNOWN',
        code: error.code,
        preview,
      });
      return { ...base, canCheckTerminal: false, canOpenExternal: false };
    }
  }
  const category = inferFailureCategory(error.code, error.message);
  return describeBrowserFailure(category, {
    destination: formatBrowserDestination(url) || destinationLabel,
    url,
    detail: `${error.code}: ${error.message}`,
    isLocalOrService,
    uncertain: error.uncertain || error.code === 'BROWSER_EFFECT_UNKNOWN',
    code: error.code,
    preview,
  });
}

export function describeNavigationFailure(
  failure: BrowserNavigationFailure,
  isLocalOrService: boolean,
  preview?: BrowserPreviewProvenance,
): BrowserFailureView {
  return describeBrowserFailure(failure.category, {
    destination: formatBrowserDestination(failure.url),
    url: failure.url,
    detail: failure.message,
    isLocalOrService,
    uncertain: failure.uncertain,
    preview,
  });
}
