export interface TerminalPreviewLink {
  url: string;
  start: number;
  end: number;
}

const ALLOWED_TERMINAL_PREVIEW_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '[::1]',
  '[::]',
]);

const TERMINAL_PREVIEW_URL_RE =
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\])(?![a-zA-Z0-9_-])(?!(?:\.[a-zA-Z0-9_-]))(?::(\d{1,5}))?(?:[/?#][^\s<>"'`]*)?/gi;

const SIMPLE_TRAILING_PUNCT = new Set(['.', ',', ';', ':', '!', '?', '\'', '"', '`']);
const CLOSING_TO_OPENING: Record<string, string> = {
  ')': '(',
  ']': '[',
  '}': '{',
};

function countChar(text: string, target: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === target) count += 1;
  }
  return count;
}

function trimTrailingPunctuation(raw: string): string {
  let candidate = raw;
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1]!;
    if (SIMPLE_TRAILING_PUNCT.has(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    const opener = CLOSING_TO_OPENING[last];
    if (opener) {
      // Keep IPv6 literal brackets like http://[::]:5173 or http://[::1]
      if (last === ']' && /^https?:\/\/\[(?:::1|::)\]$/i.test(candidate)) break;
      if (countChar(candidate, last) > countChar(candidate, opener)) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return candidate;
}

/**
 * Finds loopback and wildcard local server URLs in a terminal line so users can click
 * localhost, 127.0.0.1, 0.0.0.0, [::1], and [::] (with optional port/path/query/fragment)
 * while rejecting lookalike domains such as http://localhost.evil.com:5173.
 */
export function findTerminalPreviewLinks(line: string): TerminalPreviewLink[] {
  const results: TerminalPreviewLink[] = [];
  TERMINAL_PREVIEW_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TERMINAL_PREVIEW_URL_RE.exec(line)) !== null) {
    const start = match.index;
    if (start > 0 && /[a-zA-Z0-9_-]/.test(line[start - 1]!)) continue;
    const portText = match[1];
    if (portText !== undefined) {
      const port = Number(portText);
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    }
    const url = trimTrailingPunctuation(match[0]);
    if (!url) continue;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) continue;
    if (parsed.username || parsed.password) continue;
    if (!ALLOWED_TERMINAL_PREVIEW_HOSTS.has(parsed.hostname.toLowerCase())) continue;
    results.push({ url, start, end: start + url.length });
  }
  return results;
}
