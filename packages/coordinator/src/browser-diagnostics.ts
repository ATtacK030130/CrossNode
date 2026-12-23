import { publicBrowserTarget, type BrowserNavigationMode } from './browser-network.ts';

export type BrowserLoadPhase = 'idle' | 'loading' | 'stopped' | 'error';

export type BrowserFailureCategory =
  | 'connection_refused'
  | 'connection_reset'
  | 'timeout'
  | 'dns'
  | 'proxy'
  | 'tls'
  | 'scope_denied'
  | 'snapshot_failed'
  | 'closed'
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

export function localPlatformNodeLabel(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'Windows';
  if (platform === 'darwin') return 'macOS';
  return 'Linux';
}

export function urlPortNumber(url: URL): number {
  return Number(url.port || (url.protocol === 'https:' ? 443 : 80));
}

/**
 * Rewrites a runtime URL whose origin matches `runtimeOrigin` onto `displayOrigin`,
 * preserving pathname, search, and hash. Used so forwarded previews display and copy
 * the real remote localhost:port rather than the ephemeral local forward port.
 */
export function mapRuntimeUrlToDisplay(
  rawUrl: string,
  runtimeOrigin: string,
  displayOrigin?: string,
): string {
  if (!displayOrigin) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== runtimeOrigin) return rawUrl;
    const logical = new URL(displayOrigin);
    logical.pathname = parsed.pathname;
    logical.search = parsed.search;
    logical.hash = parsed.hash;
    return logical.href;
  } catch {
    return rawUrl;
  }
}

/**
 * Maps a user-submitted address bar URL targeting `displayOrigin` (or equivalent
 * loopback aliases on the exact same scheme + port) back onto `runtimeOrigin` so
 * relative navigation and reloads stay on the active forward route.
 */
export function mapDisplayUrlToRuntime(
  inputUrl: string,
  runtimeOrigin: string,
  displayOrigin?: string,
): string {
  if (!displayOrigin) return inputUrl;
  const trimmed = inputUrl.trim();
  if (/^[/?#]/.test(trimmed) && !trimmed.startsWith('//')) {
    return new URL(trimmed, runtimeOrigin).href;
  }
  try {
    const target = new URL(trimmed);
    const logical = new URL(displayOrigin);
    const loopback = (host: string) =>
      host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '[::1]' || host === '[::]';
    const sameLogicalOrigin =
      target.origin === logical.origin ||
      (target.protocol === logical.protocol &&
        urlPortNumber(target) === urlPortNumber(logical) &&
        loopback(target.hostname) &&
        loopback(logical.hostname));
    if (!sameLogicalOrigin) return inputUrl;
    const mapped = new URL(runtimeOrigin);
    mapped.pathname = target.pathname;
    mapped.search = target.search;
    mapped.hash = target.hash;
    return mapped.href;
  } catch {
    return inputUrl;
  }
}

export interface NewWindowRequest {
  url: string;
  userGesture: boolean;
  background: boolean;
  hasOpener: boolean;
  hasWindowFeatures: boolean;
  method?: string;
}

export interface ClassifiedBrowserFailure {
  category: BrowserFailureCategory;
  reason: string;
  networkReason: string;
  message: string;
}

/** Strips credentials, query parameters, fragments, and launch codes for safe UI display. */
export function sanitizeBrowserDisplayUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return undefined;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    if (url.pathname.startsWith('/launch/')) url.pathname = '/launch/[redacted]';
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * Safe origin-only URL for opening a public site in the system browser when a login
 * popup or form flow requires an independent window. Never copies query parameters,
 * fragments, credentials, or local/private origins.
 */
export function sanitizePublicOriginUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const target = publicBrowserTarget(raw);
    return `${target.origin}/`;
  } catch {
    return undefined;
  }
}

/**
 * Safe public HTTP(S) URL without credentials for explicitly opening a public link
 * outside a local/service tab (preserves path/query only after public target checks).
 */
export function sanitizePublicLinkUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const target = publicBrowserTarget(raw);
    if (target.pathname.startsWith('/launch/')) return undefined;
    return target.href;
  } catch {
    return undefined;
  }
}

export const BROWSER_NAVIGATION_LOADING_TIMEOUT_MESSAGE =
  'The page did not finish loading in time and stays open. Find its tab with browser_tabs if needed, then read browser_snapshot to check the current state.';

/** The wait gave up, so the page may still be loading. A network-level connection
 * timeout is a finished failure and is not included here. */
export function isNavigationTimeoutError(error: unknown): boolean {
  const err =
    error && typeof error === 'object'
      ? (error as { name?: unknown; code?: unknown; message?: unknown })
      : {};
  const message = typeof err.message === 'string' ? err.message : '';
  return err.name === 'TimeoutError' || /\bTimeout \d+ms exceeded\b/.test(message);
}

export function isNavigationAbortError(error: unknown): boolean {
  const err = error && typeof error === 'object' ? (error as { name?: unknown; message?: unknown; code?: unknown }) : {};
  const message = typeof err.message === 'string' ? err.message : '';
  const code = typeof err.code === 'string' ? err.code : '';
  return /\b(?:net::ERR_ABORTED|ERR_ABORTED)\b/i.test(message + ' ' + code) ||
    /Navigation(?: to .+)? (?:is )?interrupted|navigated to another/i.test(message);
}

/** Never return raw provider messages: browser exceptions commonly contain URLs,
 * local paths and proxy credentials. Only map known failure markers to fixed
 * text, while retaining the uncertain-effect code for the operation ledger. */
export function classifyBrowserFailure(
  stage: 'navigation' | 'snapshot',
  error: unknown,
  network?: { code?: unknown } | null,
  mode?: BrowserNavigationMode,
): ClassifiedBrowserFailure {
  const err =
    error && typeof error === 'object'
      ? (error as { name?: unknown; code?: unknown; message?: unknown })
      : {};
  const message = typeof err.message === 'string' ? err.message : '';
  const code = typeof err.code === 'string' ? err.code : '';
  const combined = message + ' ' + code;
  let reason: string;
  let category: BrowserFailureCategory;
  if (isNavigationTimeoutError(error) || /\b(?:net::ERR_CONNECTION_TIMED_OUT|ETIMEDOUT)\b/.test(combined)) {
    reason = 'Timed out';
    category = 'timeout';
  } else if (code === 'BROWSER_DNS_FAILED' || /\b(?:net::ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN)\b/.test(combined)) {
    reason = 'Name resolution failed';
    category = 'dns';
  } else if (/\bnet::ERR_(?:TUNNEL_CONNECTION_FAILED|PROXY_CONNECTION_FAILED)\b/.test(message)) {
    reason = 'Proxy connection failed';
    category = 'proxy';
  } else if (/\b(?:net::ERR_CONNECTION_REFUSED|ECONNREFUSED)\b/.test(combined)) {
    reason = 'Connection was refused';
    category = 'connection_refused';
  } else if (/\b(?:net::ERR_CONNECTION_RESET|ECONNRESET)\b/.test(combined)) {
    reason = 'Connection was reset';
    category = 'connection_reset';
  } else if (/\bnet::ERR_(?:CERT_[A-Z_]+|SSL_[A-Z_]+)\b/.test(message)) {
    reason = 'Secure connection failed';
    category = 'tls';
  } else if (/\b(?:Target page, context or browser has been closed|Target closed)\b/i.test(message)) {
    reason = 'Browser page closed';
    category = 'closed';
  } else {
    reason = 'The browser reported an error';
    category = stage === 'snapshot' ? 'snapshot_failed' : 'unknown';
  }
  if (network?.code === 'BROWSER_PROXY_DNS_UNSUPPORTED') category = 'dns';
  else if (network?.code === 'SCOPE_DENIED') category = 'scope_denied';
  else if (stage === 'snapshot' && category === 'unknown') category = 'snapshot_failed';

  const networkReason =
    network?.code === 'BROWSER_PROXY_DNS_UNSUPPORTED'
      ? ' The active VPN returned synthetic DNS addresses (198.18.0.0/15) without an upstream proxy for this host. Configure an HTTP/SOCKS proxy or switch the VPN away from fake-IP DNS mode.'
      : network?.code === 'SCOPE_DENIED'
        ? mode === 'service'
          ? ' A preview request was outside its selected service origin.'
          : ' A public request resolved to a local, private or reserved address.'
        : network?.code === 'BROWSER_NETWORK_UNAVAILABLE'
          ? mode === 'service'
            ? ' The selected development service could not be reached.'
            : ' The destination could not be reached through the current network route.'
          : '';
  return {
    category,
    reason,
    networkReason,
    message: `${stage === 'navigation' ? 'Page navigation' : 'Initial page snapshot'} failed: ${reason}.${networkReason} The page may have loaded before the error; its external effects remain unconfirmed.`,
  };
}

export function browserOpenFailureMessage(
  stage: 'navigation' | 'snapshot',
  error: unknown,
  network?: { code?: unknown } | null,
  mode?: BrowserNavigationMode,
): string {
  return classifyBrowserFailure(stage, error, network, mode).message;
}
