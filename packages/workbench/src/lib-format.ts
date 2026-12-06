import { t, getLocale } from './lib-i18n.ts';
export function ago(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return '—';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '—';
  const seconds = Math.round((now - time) / 1000);
  if (seconds < 0) return clock(iso);
  if (seconds < 45) return t("刚刚", "Just now");
  if (getLocale() === 'en' && seconds < 86400 * 7) {
    const format = new Intl.RelativeTimeFormat('en', { style: 'short' });
    return seconds < 3600 ? format.format(-Math.round(seconds / 60), 'minute')
      : seconds < 86400 ? format.format(-Math.round(seconds / 3600), 'hour')
      : format.format(-Math.round(seconds / 86400), 'day');
  }
  if (seconds < 3600) return Math.round(seconds / 60) + t(" 分钟前", " min ago");
  if (seconds < 86400) return Math.round(seconds / 3600) + t(" 小时前", " hr ago");
  if (seconds < 86400 * 7) return Math.round(seconds / 86400) + t(" 天前", " days ago");
  return clock(iso);
}

export function clock(iso: string | null | undefined) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}

/** Clock with seconds, for samples that refresh every few seconds. */
export function clockSeconds(iso: string | null | undefined) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return clock(iso) + ':' + pad(date.getSeconds());
}

export function bytes(n: number | null | undefined) {
  if (typeof n !== 'number') return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KiB';
  return (n / 1024 / 1024).toFixed(2) + ' MiB';
}

/** Memory and volume sizes up to TiB. null stays a dash, never 0. */
export function capacity(n: number | null | undefined) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return (unit === 0 ? String(value) : value >= 100 ? value.toFixed(0) : value.toFixed(1)) + ' ' + units[unit];
}

export function percent(n: number | null | undefined) {
  return typeof n === 'number' && Number.isFinite(n) ? (n >= 10 ? n.toFixed(0) : n.toFixed(1)) + '%' : '—';
}

export function duration(seconds: number | null | undefined) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? d + t(" 天 ", " d ") + h + t(" 小时", " hr") : h ? h + t(" 小时 ", " hr ") + m + t(" 分", " min") : m + t(" 分钟", " min");
}

export function shortHash(value: string | null | undefined) {
  if (!value) return '—';
  const raw = value.replace(/^sha256:/, '');
  return raw.length > 12 ? raw.slice(0, 8) + '…' + raw.slice(-4) : raw;
}

export function pretty(value: unknown, limit = 40000) {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > limit
    ? text.slice(0, limit) + t("\n… 已截断显示（", " … Truncated (") + text.length + t(" 字符）", " characters)")
    : text;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function field<T = unknown>(value: unknown, ...path: string[]): T | undefined {
  let current: unknown = value;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current as T | undefined;
}

/** Small deterministic hash for stable per-agent tones. Not security-relevant. */
export function seed(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
