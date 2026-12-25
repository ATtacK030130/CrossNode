/** Only explicit provider title metadata is accepted by the adapters. */
export interface NativeTitleEvent {
  kind: 'title';
  title: string;
  native_session_id: string | null;
  native_title_source?: 'user' | 'provider' | 'fallback';
}

export const MAX_NATIVE_TITLE_LENGTH = 200;

const CROSSNODE_PROMPT_MARKERS = [
  '[Crossnode current-turn authorization]',
  '<crossnode_message_attachments>',
  '[Workstation-assigned extensions]',
  '[Crossnode project rules]',
  '[Crossnode persistent memory]',
] as const;

/** Return the earliest index where an injected Crossnode prompt block starts, or -1. */
export function crossnodePromptContextIndex(value: string): number {
  let earliest = -1;
  for (const marker of CROSSNODE_PROMPT_MARKERS) {
    const full = value.indexOf(marker);
    if (full >= 0 && (earliest < 0 || full < earliest)) earliest = full;
  }
  // Also catch a trailing marker truncated mid-token by a display length limit.
  const tail = value.replace(/(?:\.\.\.|…)+$/u, '');
  for (const marker of CROSSNODE_PROMPT_MARKERS) {
    const minPrefix = Math.min(12, marker.length);
    for (let length = Math.min(marker.length - 1, tail.length); length >= minPrefix; length--) {
      if (tail.endsWith(marker.slice(0, length))) {
        const index = tail.length - length;
        if ((index === 0 || /\s/u.test(tail[index - 1])) && (earliest < 0 || index < earliest)) {
          earliest = index;
        }
        break;
      }
    }
  }
  return earliest;
}

export function hasCrossnodePromptContext(value: unknown): boolean {
  return typeof value === 'string' && crossnodePromptContextIndex(value) >= 0;
}

export function stripCrossnodePromptContext(value: string): string {
  const index = crossnodePromptContextIndex(value);
  return index >= 0 ? value.slice(0, index) : value;
}

/** Produce one display-safe line without splitting Unicode code points. */
export function normalizeNativeTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = stripCrossnodePromptContext(
    value
      // Remove terminal OSC/CSI escapes, including an unterminated OSC tail.
      .replace(/(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu, '')
      .replace(/(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu, '')
      .replace(/\u001B[@-_]/gu, '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu, '')
      .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu, '')
      .replace(/[\uD800-\uDFFF]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim(),
  ).trim();
  let title = '';
  let length = 0;
  for (const character of clean) {
    if (length++ === MAX_NATIVE_TITLE_LENGTH) break;
    title += character;
  }
  return title.trimEnd() || null;
}

export function nativeTitleEvent(
  value: unknown,
  nativeSessionId: unknown,
  source?: unknown,
): NativeTitleEvent | null {
  const title = normalizeNativeTitle(value);
  if (!title) return null;
  return {
    kind: 'title',
    title,
    native_session_id: typeof nativeSessionId === 'string' ? nativeSessionId : null,
    ...(source === 'user' || source === 'provider' || source === 'fallback'
      ? { native_title_source: source }
      : {}),
  };
}
