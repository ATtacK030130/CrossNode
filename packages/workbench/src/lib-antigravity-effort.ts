import { t as tr } from './lib-i18n.ts';

/**
 * Data and copy for Antigravity's effort module, "excitation levels": each thinking level is an
 * atomic orbital (1s → 2p → 3d → 4f), and each Gemini 4 model is drawn as its element, after the
 * launch art. Spectral lines are real emission wavelengths; level meters are qualitative.
 */

/* ---------- levels and their orbitals ---------- */

export type Orbital = {
  /** Spectroscopic name, e.g. 3d. */
  code: string;
  n: number;
  /** Angular momentum: 0 = s, 1 = p … The drawing has 2l petals (a sphere for s). */
  l: number;
  /** Scale of the cloud; only the sparest level is drawn small. */
  size: number;
};

const ORBITALS: Record<string, Orbital> = {
  minimal: { code: '1s', n: 1, l: 0, size: 0.68 },
  low: { code: '1s', n: 1, l: 0, size: 1 },
  medium: { code: '2p', n: 2, l: 1, size: 1 },
  high: { code: '3d', n: 3, l: 2, size: 1 },
  xhigh: { code: '4f', n: 4, l: 3, size: 1 },
  max: { code: '5g', n: 5, l: 4, size: 1 },
};
const SPREAD = ['low', 'medium', 'high', 'xhigh'] as const;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Unknown ids take an orbital by their place among the model's stops. */
export function orbitalOf(id: string | null | undefined, index: number, count: number): Orbital {
  const known = ORBITALS[id ?? ''];
  if (known) return known;
  const rank = count > 1 ? (clamp(index, 0, count - 1) / (count - 1)) * (SPREAD.length - 1) : 2;
  return ORBITALS[SPREAD[Math.round(rank)]!]!;
}

export type Meter = { word: string; bars: number };
export type LevelCopy = {
  name: string;
  story: string;
  time: Meter;
  depth: Meter;
  quota: Meter;
};

function knownLevel(id: string): LevelCopy | null {
  switch (id) {
    case 'minimal':
      return {
        name: tr('最低', 'Minimal'),
        story: tr('几乎不展开思考，直接给出回答。', 'Barely deliberates. Answers straight away.'),
        time: { word: tr('即时', 'Instant'), bars: 1 },
        depth: { word: tr('极浅', 'Minimal'), bars: 1 },
        quota: { word: tr('极省', 'Minimal'), bars: 1 },
      };
    case 'low':
      return {
        name: tr('低', 'Low'),
        story: tr(
          '快速的交互式改动和问答，响应最灵敏。',
          'Fast interactive edits and questions. Most responsive.',
        ),
        time: { word: tr('最短', 'Shortest'), bars: 1 },
        depth: { word: tr('浅', 'Light'), bars: 1 },
        quota: { word: tr('最省', 'Lowest'), bars: 1 },
      };
    case 'medium':
      return {
        name: tr('中', 'Medium'),
        story: tr(
          '目标明确的日常任务，速度与推理兼顾。',
          'Well-scoped daily work. Balances speed and reasoning.',
        ),
        time: { word: tr('较短', 'Short'), bars: 2 },
        depth: { word: tr('适度', 'Moderate'), bars: 2 },
        quota: { word: tr('较省', 'Low'), bars: 2 },
      };
    case 'high':
      return {
        name: tr('高', 'High'),
        story: tr(
          '多步骤的编码、调试与分析，改完会核对。',
          'Multi-step coding, debugging and analysis, then checks.',
        ),
        time: { word: tr('适中', 'Medium'), bars: 3 },
        depth: { word: tr('深入', 'Deep'), bars: 3 },
        quota: { word: tr('适中', 'Medium'), bars: 3 },
      };
    case 'xhigh':
      return {
        name: tr('极高', 'Extra High'),
        story: tr(
          '最棘手的工程与研究难题，逐步深入推理。',
          'The hardest engineering and research. Reasons at length.',
        ),
        time: { word: tr('最长', 'Longest'), bars: 4 },
        depth: { word: tr('极深', 'Deepest'), bars: 4 },
        quota: { word: tr('最多', 'Highest'), bars: 4 },
      };
    case 'max':
      return {
        name: tr('最高', 'Max'),
        story: tr('不计耗时地推敲，直到有把握为止。', 'Keeps reasoning until it is confident.'),
        time: { word: tr('最长', 'Longest'), bars: 4 },
        depth: { word: tr('极深', 'Deepest'), bars: 4 },
        quota: { word: tr('最多', 'Highest'), bars: 4 },
      };
    default:
      return null;
  }
}

export function levelCopy(
  id: string,
  fallback: { label: string; description?: string; orbital: Orbital },
): LevelCopy {
  const known = knownLevel(id);
  if (known) return known;
  const near = knownLevel(SPREAD[clamp(fallback.orbital.l, 0, 3)]!)!;
  return { ...near, name: fallback.label, story: fallback.description ?? '' };
}

/** Every name the composer chip can show on a known scale: it is sized for the longest. */
export function allLevelNames(): string[] {
  return Object.keys(ORBITALS).map((id) => knownLevel(id)!.name);
}

/* ---------- elements ---------- */

export type ElementKey = 'H' | 'C' | 'Ne' | 'Ar' | 'gemini' | 'agy';
export type ElementIdentity = {
  key: ElementKey;
  /** Periodic data for the four Gemini 4 elements; absent for other models. */
  atom?: { z: number; symbol: string; name: string; mass: string };
  /** Visible emission lines in nm, the most prominent first (higher levels light more). */
  lines: readonly number[];
  series: string;
};

const ELEMENTS: Record<ElementKey, ElementIdentity> = {
  H: {
    key: 'H',
    atom: { z: 1, symbol: 'H', name: 'Hydrogen', mass: '1.008' },
    lines: [656.3, 486.1, 434.0, 410.2],
    series: 'H I · Balmer',
  },
  C: {
    key: 'C',
    atom: { z: 6, symbol: 'C', name: 'Carbon', mass: '12.011' },
    lines: [426.7, 657.8, 538.0, 505.2, 723.6, 477.2, 601.4, 711.3],
    series: 'C I · C II',
  },
  Ne: {
    key: 'Ne',
    atom: { z: 10, symbol: 'Ne', name: 'Neon', mass: '20.180' },
    lines: [640.2, 585.2, 614.3, 703.2, 633.4, 594.5, 659.9, 540.1, 607.4, 626.7, 692.9, 650.7],
    series: 'Ne I',
  },
  Ar: {
    key: 'Ar',
    atom: { z: 18, symbol: 'Ar', name: 'Argon', mass: '39.95' },
    lines: [763.5, 696.5, 415.9, 750.4, 488.0, 420.1, 706.7, 434.8, 738.4, 476.5, 772.4],
    series: 'Ar I · Ar II',
  },
  gemini: { key: 'gemini', lines: [], series: '' },
  agy: { key: 'agy', lines: [], series: '' },
};

/** Which element a model is drawn as, from its id or display name. */
export function elementOf(model: string | null | undefined): ElementIdentity {
  const text = (model ?? '').toLowerCase();
  if (text.includes('orchestrator')) return ELEMENTS.agy;
  if (text.includes('hydrogen')) return ELEMENTS.H;
  if (text.includes('carbon')) return ELEMENTS.C;
  if (text.includes('neon')) return ELEMENTS.Ne;
  if (text.includes('argon')) return ELEMENTS.Ar;
  return text.includes('gemini') ? ELEMENTS.gemini : ELEMENTS.agy;
}

/** One line on what each model is for, after Google's launch posts. */
export function elementTagline(key: ElementKey): string {
  switch (key) {
    case 'H':
      return tr('日常任务，快速执行', 'Fast everyday execution');
    case 'C':
      return tr('最难、周期最长的工作', 'The hardest long-horizon work');
    case 'Ne':
      return tr('深度与效率兼顾', 'Depth and efficiency in balance');
    case 'Ar':
      return tr('为最难的问题而生', 'Built for your hardest problems');
    case 'gemini':
      return tr('Gemini 模型', 'A Gemini model');
    default:
      return tr('Antigravity 中的模型', 'A model in Antigravity');
  }
}

/** Approximate sRGB for a visible wavelength (after Dan Bruton's fit). */
export function wavelengthColor(nm: number): string {
  const w = clamp(nm, 380, 780);
  const ramp = (a: number, b: number) => (w - a) / (b - a);
  const [r, g, b] =
    w < 440
      ? [1 - ramp(380, 440), 0, 1]
      : w < 490
        ? [0, ramp(440, 490), 1]
        : w < 510
          ? [0, 1, 1 - ramp(490, 510)]
          : w < 580
            ? [ramp(510, 580), 1, 0]
            : w < 645
              ? [1, 1 - ramp(580, 645), 0]
              : [1, 0, 0];
  const fall =
    w < 420 ? 0.35 + 0.65 * ramp(380, 420) : w > 700 ? 0.35 + 0.65 * (1 - ramp(700, 780)) : 1;
  const channel = (c: number) => Math.round(255 * Math.pow(c * fall, 0.8));
  return `rgb(${channel(r!)} ${channel(g!)} ${channel(b!)})`;
}

/** Position of a wavelength on the 390–780 nm strip, 0…1. */
export const spectrumAt = (nm: number) => clamp((nm - 390) / (780 - 390), 0, 1);

/** How many of the element's lines a level lights: more energy, more transitions. */
export function litLines(total: number, l: number): number {
  if (!total) return 0;
  return clamp(Math.ceil((total * (l + 1)) / 4), 1, total);
}
