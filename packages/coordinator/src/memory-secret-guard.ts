const PLACEHOLDER_WORD_RE =
  /(?:your[-_]?key|your[-_]?api|your[-_]?token|your[-_]?secret|your[-_]?pass|placeholder|example|changeme|replace[-_]?me|redacted|insert[-_]?here|my[-_]?api[-_]?key|xxxx)/i;

const PLACEHOLDER_URL_PASSWORDS = new Set([
  'password',
  'pass',
  'passwd',
  'pwd',
  'secret',
  'token',
  'key',
  'apikey',
  'api_key',
  'api-key',
  'changeme',
  'placeholder',
  'example',
  'sample',
  'dummy',
  'redacted',
  'none',
  'null',
  'empty',
  'your_password',
  'your-password',
  'your_pass',
  'your-pass',
  'my_password',
  'my-password',
]);

function hasLowCharVariety(value: string): boolean {
  const core = value.replace(/[-_./+=:]/g, '').toLowerCase();
  if (core.length === 0) return true;
  return new Set(core).size < 4;
}

function isPlaceholderValue(value: string): boolean {
  if (
    value.includes('<') ||
    value.includes('>') ||
    value.includes('${') ||
    value.includes('{{') ||
    value.includes('}}') ||
    value.includes('...') ||
    value.includes('***')
  ) {
    return true;
  }
  if (PLACEHOLDER_WORD_RE.test(value)) return true;
  if (hasLowCharVariety(value)) return true;
  return false;
}

function isPlaceholderUrlPassword(password: string): boolean {
  if (password.startsWith('$')) return true;
  if (
    password.includes('<') ||
    password.includes('>') ||
    password.includes('${') ||
    password.includes('{{') ||
    password.includes('}}') ||
    password.includes('...') ||
    password.includes('***')
  ) {
    return true;
  }
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(password)) return true;
  if (PLACEHOLDER_URL_PASSWORDS.has(password.toLowerCase())) return true;
  if (PLACEHOLDER_WORD_RE.test(password)) return true;
  if (password.length >= 3 && new Set(password.toLowerCase()).size <= 1) return true;
  return false;
}

function hasDenseAlnumSegment(value: string): boolean {
  const segments = value.match(/[A-Za-z0-9]{16,}/g);
  if (!segments) return false;
  return segments.some((seg) => /[A-Za-z]/.test(seg) && /[0-9]/.test(seg));
}

/** Accepts real newlines, .env/JSON style escaped "\n", a single-line key, and Markdown quoting. */
function hasPemBase64Body(afterHeader: string): boolean {
  const lines = afterHeader.replace(/(?:\\r)?\\n|-----END /g, '\n$&').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.replace(/^(?:\\r)?\\n/, '').replace(/^[\s>]+/, '').trimEnd();
    if (line.length === 0) continue;
    if (/^[A-Za-z0-9-]+:\s*.*$/.test(line)) continue;
    if (/^-----END /.test(line)) return false;
    return /^[A-Za-z0-9+/]{16,}={0,2}$/.test(line) && !isPlaceholderValue(line);
  }
  return false;
}

const PEM_PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY(?: BLOCK)?-----/g;
const PREFIXED_API_KEY_RE =
  /(?<![A-Za-z0-9_-])(?:sk-ant-|sk-|rk-|pk-)([A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])/g;
const GITHUB_TOKEN_RE =
  /(?<![A-Za-z0-9_])(?:gh[pousr]_([A-Za-z0-9]{20,})|github_pat_([A-Za-z0-9_]{20,}))(?![A-Za-z0-9_])/g;
const GOOGLE_API_KEY_RE = /(?<![A-Za-z0-9_-])AIza([0-9A-Za-z_-]{20,})(?![A-Za-z0-9_-])/g;
const SLACK_TOKEN_RE = /(?<![A-Za-z0-9_-])xox[a-z]-([0-9A-Za-z-]{10,})(?![A-Za-z0-9_-])/g;
const AWS_ACCESS_KEY_RE = /(?<![A-Z0-9])(?:AKIA|ASIA)([0-9A-Z]{16})(?![A-Z0-9])/g;
const JWT_RE =
  /(?<![A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]{8,})\.(eyJ[A-Za-z0-9_-]{8,})\.([A-Za-z0-9_-]{10,})(?![A-Za-z0-9_-])/g;
const BEARER_TOKEN_RE = /\bBearer[ \t]+([A-Za-z0-9._~+/=-]{20,})(?![A-Za-z0-9._~+/=-])/gi;
const URL_CREDENTIAL_RE =
  /\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/\s:@"'`<>]+):([^/\s@"'`<>]+)@([^\s/"'`<>]+)/g;

/**
 * Pure credential format detector for Agent memory writes.
 * Matches only explicit credential formats (never keyword heuristics like `password=...`)
 * and returns a credential type label or null. Never echoes matched secret text.
 */
export function detectMemorySecret(text: string): string | null {
  if (!text) return null;

  for (const match of text.matchAll(PEM_PRIVATE_KEY_RE)) {
    const after = text.slice((match.index ?? 0) + match[0].length);
    if (!hasPemBase64Body(after)) continue;
    return 'PEM private key';
  }

  for (const match of text.matchAll(PREFIXED_API_KEY_RE)) {
    const body = match[1] ?? '';
    if (!hasDenseAlnumSegment(body) || isPlaceholderValue(body)) continue;
    return 'API key (sk-/rk-/pk-)';
  }

  for (const match of text.matchAll(GITHUB_TOKEN_RE)) {
    const body = match[1] ?? match[2] ?? '';
    if (isPlaceholderValue(body)) continue;
    return 'GitHub token';
  }

  for (const match of text.matchAll(GOOGLE_API_KEY_RE)) {
    const body = match[1] ?? '';
    if (isPlaceholderValue(body)) continue;
    return 'Google API key';
  }

  for (const match of text.matchAll(SLACK_TOKEN_RE)) {
    const body = match[1] ?? '';
    if (isPlaceholderValue(body)) continue;
    return 'Slack token';
  }

  for (const match of text.matchAll(AWS_ACCESS_KEY_RE)) {
    const body = match[1] ?? '';
    if (isPlaceholderValue(body)) continue;
    return 'AWS access key ID';
  }

  for (const match of text.matchAll(JWT_RE)) {
    const sig = match[3] ?? '';
    if (isPlaceholderValue(sig)) continue;
    return 'JWT token';
  }

  for (const match of text.matchAll(BEARER_TOKEN_RE)) {
    const token = match[1] ?? '';
    if (!hasDenseAlnumSegment(token) || isPlaceholderValue(token)) continue;
    return 'Bearer token';
  }

  for (const match of text.matchAll(URL_CREDENTIAL_RE)) {
    const user = match[1] ?? '';
    const password = match[2] ?? '';
    const hostWithPort = match[3] ?? '';
    const host = hostWithPort.replace(/:\d+$/, '').toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      password.toLowerCase() === user.toLowerCase() ||
      /^\d{1,5}$/.test(password) ||
      isPlaceholderUrlPassword(password)
    ) {
      continue;
    }
    return 'URL embedded credentials';
  }

  return null;
}
