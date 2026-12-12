export const TYPOGRAPHY_STORAGE_KEY = 'crossnode.typography';

export type ReplyFontStyle = 'serif' | 'sans';

export interface TypographyPreferences {
  reply_font_style: ReplyFontStyle;
  local_font_family: string | null;
  ui_font_family: string | null;
  mono_font_family: string | null;
}

const DEFAULT_TYPOGRAPHY: TypographyPreferences = {
  reply_font_style: 'serif',
  local_font_family: null,
  ui_font_family: null,
  mono_font_family: null,
};

// Keep in sync with LOCAL_FONT_FAMILY_UNSAFE_RE in packages/coordinator/src/preferences.ts.
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const UNSAFE_FONT_CHAR_RE = /[;{}<>\\"'`]/;

export function sanitizeLocalFontFamily(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 100) return null;
  if (CONTROL_CHAR_RE.test(trimmed) || UNSAFE_FONT_CHAR_RE.test(trimmed)) return null;
  return trimmed;
}

export function normalizeTypographyPreferences(raw: unknown): TypographyPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_TYPOGRAPHY };
  }
  const rec = raw as Record<string, unknown>;
  return {
    reply_font_style: rec.reply_font_style === 'sans' ? 'sans' : 'serif',
    local_font_family: sanitizeLocalFontFamily(rec.local_font_family),
    ui_font_family: sanitizeLocalFontFamily(rec.ui_font_family),
    mono_font_family: sanitizeLocalFontFamily(rec.mono_font_family),
  };
}

export function readStoredTypography(): TypographyPreferences {
  try {
    const raw = localStorage.getItem(TYPOGRAPHY_STORAGE_KEY);
    return normalizeTypographyPreferences(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_TYPOGRAPHY };
  }
}

export function writeStoredTypography(prefs: TypographyPreferences): void {
  try {
    localStorage.setItem(
      TYPOGRAPHY_STORAGE_KEY,
      JSON.stringify(normalizeTypographyPreferences(prefs)),
    );
  } catch {
    /* ignore storage failures */
  }
}

export function applyTypographyToDocument(prefs: TypographyPreferences): void {
  if (typeof document === 'undefined') return;
  const normalized = normalizeTypographyPreferences(prefs);
  const root = document.documentElement;
  const quotedReply = normalized.local_font_family ? `'${normalized.local_font_family}', ` : '';
  root.dataset.replyFont = normalized.reply_font_style;
  root.style.setProperty(
    '--reply-font',
    `${quotedReply}${normalized.reply_font_style === 'sans' ? 'var(--sans-base)' : 'var(--serif)'}`,
  );
  if (normalized.ui_font_family) {
    root.style.setProperty('--sans', `'${normalized.ui_font_family}', var(--sans-base)`);
  } else {
    root.style.removeProperty('--sans');
  }
  if (normalized.mono_font_family) {
    root.style.setProperty('--mono', `'${normalized.mono_font_family}', var(--mono-base)`);
  } else {
    root.style.removeProperty('--mono');
  }
}
