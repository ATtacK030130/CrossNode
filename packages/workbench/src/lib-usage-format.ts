import { getLocale } from './lib-i18n.ts';

/** Ascending unit ladder shared by compact labels and chart axes. */
const UNITS: ReadonlyArray<readonly [number, string]> = [
  [1e3, 'K'],
  [1e6, 'M'],
  [1e9, 'B'],
  [1e12, 'T'],
  [1e15, 'P'],
  [1e18, 'E'],
];

/** Significant digits kept in compact labels: 474.8M / 72.11M / 9.25M / 10.18T. */
const COMPACT_DIGITS = 4;

/**
 * Locale-aware compact token counts with bounded width: at most 4 significant
 * digits plus one unit letter, so a label never exceeds ~6 characters no matter
 * how large the value grows (8,685 / 284.7K / 474.8M / 10.18T). Values below
 * 10,000 stay exact. Callers should keep the exact figure in a tooltip.
 */
export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const locale = getLocale();
  const abs = Math.abs(value);
  if (abs < 10_000) return new Intl.NumberFormat(locale).format(Math.round(value));

  const { scaled, unit } = pickUnit(abs, COMPACT_DIGITS);
  if (unit === null) return value.toExponential(2);
  const text = new Intl.NumberFormat(locale, {
    maximumSignificantDigits: COMPACT_DIGITS,
    useGrouping: false,
  }).format(scaled);
  return `${value < 0 ? '-' : ''}${text}${unit}`;
}

/**
 * Choose the largest unit not exceeding `abs`, then promote once more if
 * rounding to `digits` significant digits reaches 1000 (999,960 → 1M, not 1000K).
 */
function pickUnit(
  abs: number,
  digits: number,
): { scaled: number; div: number; unit: string | null } {
  let i = -1;
  while (i + 1 < UNITS.length && abs >= UNITS[i + 1][0]) i++;
  if (i < 0) return { scaled: abs, div: 1, unit: '' };
  let scaled = Number((abs / UNITS[i][0]).toPrecision(digits));
  if (scaled >= 1000) {
    if (i + 1 >= UNITS.length) return { scaled, div: 1, unit: null };
    i++;
    scaled = Number((abs / UNITS[i][0]).toPrecision(digits));
  }
  return { scaled, div: UNITS[i][0], unit: UNITS[i][1] };
}

export function formatExact(value: number): string {
  return new Intl.NumberFormat(getLocale()).format(value);
}

export function formatShare(part: number, total: number): string {
  if (total <= 0) return '0%';
  const pct = (part / total) * 100;
  return pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`;
}

/** Round axis maximum and step (1 / 2 / 2.5 / 5 × 10^n) so ticks read as 10M, 20M, 30M. */
export function niceScale(max: number, target = 4): { top: number; step: number } {
  if (max <= 0) return { top: 1, step: 1 };
  const raw = max / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = nice * mag;
  return { top: Math.ceil(max / step) * step, step };
}

export function formatAxis(value: number): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  if (abs < 1000) return String(+value.toFixed(1));
  const { div, unit } = pickUnit(abs, 3);
  if (unit === null) return value.toExponential(1);
  return `${value < 0 ? '-' : ''}${+(abs / div).toFixed(1)}${unit}`;
}
