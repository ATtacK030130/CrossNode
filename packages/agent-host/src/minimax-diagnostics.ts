/**
 * Why a MiniMax Code (`mcode`) ACP read or turn stalled or was rejected.
 * `null` means the cause could not be established, so callers keep their generic reason.
 */
export type MinimaxFailure = 'NETWORK_UNREACHABLE' | 'AUTHENTICATION_REQUIRED' | null;

// Node.js / undici / fetch / OS socket phrasing. A token refresh or API request
// that cannot connect or is dropped by a proxy is a network failure, not a
// missing login, so network patterns are checked first.
const NETWORK =
  /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ERR_TLS_[A-Z0-9_]+|ERR_SSL_[A-Z0-9_]+)\b|fetch failed|getaddrinfo\s+[^\n]*?(?:ENOTFOUND|EAI_AGAIN)|socket hang up|network is unreachable|connection refused|connection reset(?: by peer)?|no route to host|TLS handshake|proxyconnect|Client\.Timeout exceeded|unable to verify the first certificate|self[- ]signed certificate|connectex|wsarecv:[^\n]*?(?:forcibly closed|aborted|reset|timed out)/i;

const AUTH =
  /mcode login|\bAUTH_REQUIRED\b|not (?:logged|signed) in|unauthenticated|invalid_grant|invalid api[- ]?key|api[- ]?key (?:is )?(?:missing|invalid|required)|(?:login|sign[- ]?in|authentication) (?:is )?required|please (?:log|sign) ?in|no (?:valid )?credentials|token (?:has )?expired|401 Unauthorized|\bHTTP\s*401\b|\bunauthorized\b/i;

export function classifyMinimaxText(text: string): MinimaxFailure {
  if (!text) return null;
  if (NETWORK.test(text)) return 'NETWORK_UNREACHABLE';
  if (AUTH.test(text)) return 'AUTHENTICATION_REQUIRED';
  return null;
}

/** ACP reserves -32000 for "authentication required". */
export function classifyMinimaxRpcError(cause: unknown): MinimaxFailure {
  if (!cause || typeof cause !== 'object') return null;
  const { code, rpcCode, message, data } = cause as {
    code?: unknown;
    rpcCode?: unknown;
    message?: unknown;
    data?: unknown;
  };
  if (code === -32000 || rpcCode === -32000 || code === 'AUTHENTICATION_REQUIRED') {
    return 'AUTHENTICATION_REQUIRED';
  }
  if (code === 'NETWORK_UNREACHABLE') {
    return 'NETWORK_UNREACHABLE';
  }
  const parts: string[] = [];
  if (typeof message === 'string') parts.push(message);
  if (typeof data === 'string') {
    parts.push(data);
  } else if (data && typeof data === 'object') {
    try {
      parts.push(JSON.stringify(data));
    } catch {
      /* Ignore unserializable diagnostic payloads. */
    }
  }
  return classifyMinimaxText(parts.join('\n').slice(0, 8192));
}
