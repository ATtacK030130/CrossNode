export type PiFailure =
  | 'AUTHENTICATION_REQUIRED'
  | 'PI_RATE_LIMITED'
  | 'NETWORK_UNREACHABLE'
  | 'CONFIGURATION_ERROR'
  | 'SESSION_UNAVAILABLE'
  | 'CONVERSATION_BUSY'
  | 'REQUEST_TIMEOUT'
  | null;

// Network failures are checked before auth so proxy/TLS/DNS issues are not misreported as missing login.
const NETWORK =
  /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ERR_TLS_[A-Z0-9_]+|ERR_SSL_[A-Z0-9_]+)\b|fetch failed|getaddrinfo\s+[^\n]*?(?:ENOTFOUND|EAI_AGAIN)|socket hang up|network is unreachable|connection refused|connection reset(?: by peer)?|no route to host|TLS handshake|proxyconnect|unable to verify the first certificate|self[- ]signed certificate/i;

const RATE_LIMIT =
  /\bHTTP\s*429\b|\bstatus(?:\s*code)?[:=\s]*429\b|rate\s*limit(?:ed)?|too\s+many\s+requests|quota\s+exceeded|resource\s+exhausted|overloaded|insufficient\s+balance|余额不足|配额(?:已用完|超限)/i;

const CONFIGURATION =
  /no models available|model not found|unknown provider|unsupported thinking level|invalid model|unknown command|failed to parse command/i;

const AUTH =
  /use \/login|pi auth login|\bAUTH_REQUIRED\b|\bAUTHENTICATION_REQUIRED\b|not (?:logged|signed) in|unauthenticated|invalid_grant|invalid api[- ]?key|api[- ]?key (?:is )?(?:missing|invalid|required)|no api key|token (?:has )?expired|401 Unauthorized|\bHTTP\s*401\b|\bunauthorized\b|missing credentials|authentication (?:is )?required/i;

const SESSION_UNAVAILABLE =
  /session\s+(?:not\s+found|unavailable|closed|expired)|no session found|failed to open session/i;

const BUSY =
  /already streaming|streamingBehavior|prompt\s+is\s+already\s+running|session\s+is\s+busy|active\s+prompt/i;

const TIMEOUT =
  /request\s+timed\s+out|did not complete in time|\bTIMEOUT\b/i;

export function classifyPiText(text: string): PiFailure {
  if (!text) return null;
  if (NETWORK.test(text)) return 'NETWORK_UNREACHABLE';
  if (RATE_LIMIT.test(text)) return 'PI_RATE_LIMITED';
  // Check auth before configuration because Pi's unauthenticated startup warning contains
  // both "No models available" and "Use /login".
  if (AUTH.test(text)) return 'AUTHENTICATION_REQUIRED';
  if (CONFIGURATION.test(text)) return 'CONFIGURATION_ERROR';
  if (SESSION_UNAVAILABLE.test(text)) return 'SESSION_UNAVAILABLE';
  if (BUSY.test(text)) return 'CONVERSATION_BUSY';
  if (TIMEOUT.test(text)) return 'REQUEST_TIMEOUT';
  return null;
}

export function classifyPiRpcError(cause: unknown): PiFailure {
  if (!cause || typeof cause !== 'object') {
    return typeof cause === 'string' ? classifyPiText(cause) : null;
  }
  const { code, message, error } = cause as {
    code?: unknown;
    message?: unknown;
    error?: unknown;
  };
  if (code === 'AUTHENTICATION_REQUIRED') return 'AUTHENTICATION_REQUIRED';
  if (code === 'NETWORK_UNREACHABLE') return 'NETWORK_UNREACHABLE';
  if (code === 'PI_RATE_LIMITED') return 'PI_RATE_LIMITED';
  if (code === 'CONFIGURATION_ERROR') return 'CONFIGURATION_ERROR';
  if (code === 'SESSION_UNAVAILABLE') return 'SESSION_UNAVAILABLE';
  if (code === 'CONVERSATION_BUSY') return 'CONVERSATION_BUSY';
  if (code === 'REQUEST_TIMEOUT' || code === 'PI_REQUEST_TIMEOUT') return 'REQUEST_TIMEOUT';

  const parts: string[] = [];
  if (typeof message === 'string') parts.push(message);
  if (typeof error === 'string') parts.push(error);
  return classifyPiText(parts.join('\n').slice(0, 8192));
}
