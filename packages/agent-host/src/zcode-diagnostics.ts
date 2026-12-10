/**
 * Why a ZCode (`app-server`) RPC read or turn stalled or was rejected.
 * `null` means the cause could not be established, so callers keep their generic reason.
 */
export type ZcodeFailure =
  | 'NETWORK_UNREACHABLE'
  | 'AUTHENTICATION_REQUIRED'
  | 'ZCODE_RATE_LIMITED'
  | 'CONFIGURATION_ERROR'
  | 'SESSION_UNAVAILABLE'
  | 'CONVERSATION_BUSY'
  | 'REQUEST_TIMEOUT'
  | null;

// Node.js / undici / fetch / OS socket phrasing. Network failures are checked
// before auth so a proxy/TLS/DNS failure is never misreported as missing login.
const NETWORK =
  /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ERR_TLS_[A-Z0-9_]+|ERR_SSL_[A-Z0-9_]+)\b|fetch failed|getaddrinfo\s+[^\n]*?(?:ENOTFOUND|EAI_AGAIN)|socket hang up|network is unreachable|connection refused|connection reset(?: by peer)?|no route to host|TLS handshake|proxyconnect|Client\.Timeout exceeded|unable to verify the first certificate|self[- ]signed certificate|connectex|wsarecv:[^\n]*?(?:forcibly closed|aborted|reset|timed out)|project_token_network_error|project_token_timeout/i;

const RATE_LIMIT =
  /\bHTTP\s*429\b|\bstatus(?:\s*code)?[:=\s]*429\b|\[1113\]|insufficient\s+balance|balance\s+(?:is\s+)?insufficient|quota\s+exceeded|rate\s*limit(?:ed)?|too\s+many\s+requests|resource\s+exhausted|余额不足|配额(?:已用完|超限)/i;

const CONFIGURATION =
  /select a model before continuing|provider registry|zcode built-in|selection[-_ ]missing|provider[-_ ]not[-_ ]found|model[-_ ]not[-_ ]found|unsupported reasoning effort|account provider config runtime is not configured|missing.*builtin.*provider.*config/i;

const AUTH =
  /zcode login|\bAUTH_REQUIRED\b|\bAUTHENTICATION_REQUIRED\b|\bCREDENTIAL_SECURE_STORAGE_UNAVAILABLE\b|not (?:logged|signed) in|unauthenticated|invalid_grant|invalid api[- ]?key|api[- ]?key (?:is )?(?:missing|invalid|required)|(?:login|sign[- ]?in|authentication) (?:is )?required|please (?:log|sign) ?in|no (?:valid )?credentials|token (?:has )?expired|401 Unauthorized|\bHTTP\s*401\b|\bunauthorized\b|provider runtime headers were not applied|project_token_account_required|account-connection-unavailable/i;

const SESSION_UNAVAILABLE =
  /session\s+(?:not\s+found|unavailable|closed|expired)|unknown\s+session/i;

const BUSY =
  /prompt\s+is\s+already\s+running|session\s+is\s+busy|active\s+prompt\s+exists|concurrent\s+prompt/i;

const TIMEOUT =
  /request\s+timed\s+out|verification\s+timeout|client\s+request\s+timed\s+out|\bTIMEOUT\b/i;

export function classifyZcodeText(text: string): ZcodeFailure {
  if (!text) return null;
  if (NETWORK.test(text)) return 'NETWORK_UNREACHABLE';
  if (RATE_LIMIT.test(text)) return 'ZCODE_RATE_LIMITED';
  if (CONFIGURATION.test(text)) return 'CONFIGURATION_ERROR';
  if (AUTH.test(text)) return 'AUTHENTICATION_REQUIRED';
  if (SESSION_UNAVAILABLE.test(text)) return 'SESSION_UNAVAILABLE';
  if (BUSY.test(text)) return 'CONVERSATION_BUSY';
  if (TIMEOUT.test(text)) return 'REQUEST_TIMEOUT';
  return null;
}

/** Classify ZCode JSON-RPC protocol errors and thrown diagnostic objects. */
export function classifyZcodeRpcError(cause: unknown): ZcodeFailure {
  if (!cause || typeof cause !== 'object') {
    return typeof cause === 'string' ? classifyZcodeText(cause) : null;
  }
  const { code, rpcCode, message, data } = cause as {
    code?: unknown;
    rpcCode?: unknown;
    message?: unknown;
    data?: unknown;
  };
  const numericCode =
    typeof rpcCode === 'number'
      ? rpcCode
      : typeof code === 'number'
        ? code
        : undefined;

  if (numericCode === -32000 || numericCode === -32031 || code === 'AUTHENTICATION_REQUIRED') {
    return 'AUTHENTICATION_REQUIRED';
  }
  if (numericCode === -32032 || numericCode === -32033 || code === 'NETWORK_UNREACHABLE') {
    return 'NETWORK_UNREACHABLE';
  }
  if (numericCode === -32004 || code === 'SESSION_UNAVAILABLE') {
    return 'SESSION_UNAVAILABLE';
  }
  if (numericCode === -32010 || code === 'CONVERSATION_BUSY') {
    return 'CONVERSATION_BUSY';
  }
  if (numericCode === -32022 || code === 'REQUEST_TIMEOUT') {
    return 'REQUEST_TIMEOUT';
  }
  if (code === 'ZCODE_RATE_LIMITED') {
    return 'ZCODE_RATE_LIMITED';
  }
  if (code === 'CONFIGURATION_ERROR') {
    return 'CONFIGURATION_ERROR';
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
  return classifyZcodeText(parts.join('\n').slice(0, 8192));
}
