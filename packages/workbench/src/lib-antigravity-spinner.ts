import type { StepEvent } from './lib-steps.ts';
import { resolveEnglishSpinnerLabel, type SpinnerActivityLike } from './lib-agent-activity.ts';

/**
 * Iconic Antigravity thinking/working gerunds.
 * Centered on levitation, prism optics, orbital mechanics, and cosmic drift —
 * intentionally distinct from Claude's craft/alchemical lexicon.
 */
export const ANTIGRAVITY_SPINNER_VERBS: readonly string[] = [
  'Antigravitating',
  'Levitating',
  'Refracting',
  'Orbiting',
  'Coalescing',
  'Slingshotting',
  'Diffracting',
  'Prisming',
  'Stargazing',
  'Warping',
  'Vectoring',
  'Resonating',
  'Ascending',
  'Hovering',
  'Gliding',
  'Gravitating',
  'Beaming',
  'Pulsing',
  'Aligning',
  'Focusing',
  'Floating',
  'Drifting',
  'Defying',
  'Nebulizing',
  'Catalyzing',
  'Phasing',
  'Radiating',
  'Shimmering',
  'Launching',
  'Teleporting',
];

export type AntigravityTurnTokens = {
  inputTokens: number;
  outputTokens: number;
};

export function pickAntigravityVerbIndex(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % ANTIGRAVITY_SPINNER_VERBS.length;
}

const PLAYFUL_PHASES = new Set(['thinking', 'waiting_model', 'responding', 'working', '']);

/**
 * Displays concrete tool/lifecycle statuses strictly in English when active
 * and keeps one turn-stable Antigravity playful verb while thinking or awaiting the model.
 */
export function resolveAntigravitySpinnerText(
  seed: string,
  activity?: SpinnerActivityLike | null,
): string {
  const phase = activity?.phase?.trim() ?? '';
  if (phase && !PLAYFUL_PHASES.has(phase)) {
    const english = resolveEnglishSpinnerLabel(activity);
    if (english) return english;
  }
  return ANTIGRAVITY_SPINNER_VERBS[pickAntigravityVerbIndex(seed)];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Extracts real token counters from Antigravity step events when reported by the host/CLI. */
export function extractAntigravityTurnTokens(events: readonly StepEvent[]): AntigravityTurnTokens {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const event of events) {
    const payload = asRecord(event.payload);
    const native = asRecord(payload?.native);
    const candidates = [
      asRecord(payload?.usage),
      asRecord(payload?.usageMetadata),
      asRecord(native?.usage),
      asRecord(native?.usageMetadata),
    ];
    for (const usage of candidates) {
      if (!usage) continue;
      const inp =
        finiteCount(usage.input_tokens) +
        finiteCount(usage.inputTokens) +
        finiteCount(usage.promptTokenCount) +
        finiteCount(usage.cache_read_input_tokens) +
        finiteCount(usage.cachedContentTokenCount);
      const out =
        finiteCount(usage.output_tokens) +
        finiteCount(usage.outputTokens) +
        finiteCount(usage.candidatesTokenCount);
      if (inp > inputTokens) inputTokens = inp;
      if (out > outputTokens) outputTokens = out;
    }
  }
  return { inputTokens, outputTokens };
}

/* =========================================================================
   Approved Variant A: Organic Asymmetric Hollow-Centered Pixel Spirit Stone
   Precomputed once at module load into 10 sequential piece-by-piece shards.
   ========================================================================= */
const PALETTE: Record<string, string> = {
  W: '#ffffff',
  I: '#e8f7ff',
  Q: '#70f0ff',
  Y: '#fff27a',
  G: '#f7bc1e',
  A: '#b8720c',
  M: '#75f7b8',
  E: '#14cc74',
  T: '#067d4c',
  S: '#5cb8ff',
  B: '#2778f5',
  N: '#15409e',
  P: '#ff9ea8',
  R: '#fc4b52',
  K: '#9e1f35',
  L: '#d2bdff',
  V: '#8466ff',
  U: '#452b9e',
};

const HOLLOW_SPIRIT_GRID: readonly string[] = [
  '..........A........',
  '.........AYK.......',
  '........TGYRK......',
  '.......TMWWRPK.....',
  '......TMEWIRPPK....',
  '.....TMEW.IIRRK....',
  '....TMEQ...ILRPK...',
  '...TMEW.....IVRRK..',
  '..TNSQ.......LVVRK.',
  '..NSSW.......LVVUK.',
  '..NNBW.......LVVU..',
  '...NSBW.....IVVU...',
  '...NNSQ....ILVU....',
  '....NSBW..ILVU.....',
  '.....NBBQILVU......',
  '.....NNBWVVU.......',
  '......NNQVU........',
  '.......NBU.........',
  '........U..........',
];

export type SpiritPixel = {
  x: string;
  y: string;
  color: string;
};

export type SpiritShard = {
  seqIdx: number;
  ox: string;
  oy: string;
  dx: string;
  dy: string;
  dx2: string;
  dy2: string;
  rot: string;
  rot2: string;
  sc: string;
  pixels: readonly SpiritPixel[];
};

export type SpiritDustMote = {
  x: number;
  y: number;
  dx: string;
  dy: string;
  dx2: string;
  dy2: string;
  color: string;
  delay: string;
};

const SHARD_COUNT = 18;

// 18 irregular, cross-quadrant chaotic scatter poses (indexed by reassembly order 0..17)
// so the shattered shards disperse into genuinely random-looking crystal rubble across
// varied depths, angles, and spins before snapping back in a rapid piece-by-piece cascade.
const CHAOTIC_SCATTER_POSES: readonly {
  dx: number;
  dy: number;
  dx2: number;
  dy2: number;
  rot: number;
  rot2: number;
  sc: number;
}[] = [
  { dx: 6.8, dy: -2.9, dx2: 7.9, dy2: -4.1, rot: 118, rot2: 146, sc: 0.8 },
  { dx: -7.9, dy: 3.4, dx2: -8.8, dy2: 2.1, rot: -142, rot2: -170, sc: 0.74 },
  { dx: -1.8, dy: -4.9, dx2: -2.9, dy2: -6.2, rot: 156, rot2: 184, sc: 0.86 },
  { dx: 7.4, dy: 5.6, dx2: 8.5, dy2: 6.4, rot: -84, rot2: -108, sc: 0.72 },
  { dx: -5.6, dy: -7.2, dx2: -6.7, dy2: -8.3, rot: 96, rot2: 124, sc: 0.82 },
  { dx: 2.9, dy: 6.8, dx2: 3.8, dy2: 7.9, rot: -158, rot2: -186, sc: 0.84 },
  { dx: -8.4, dy: -1.6, dx2: -9.3, dy2: -2.6, rot: 74, rot2: 98, sc: 0.7 },
  { dx: 4.1, dy: -7.4, dx2: 5.0, dy2: -8.6, rot: -112, rot2: -138, sc: 0.78 },
  { dx: -3.2, dy: 2.1, dx2: -4.3, dy2: 3.2, rot: 132, rot2: 162, sc: 0.9 },
  { dx: 8.2, dy: 0.9, dx2: 9.1, dy2: -0.4, rot: -128, rot2: -154, sc: 0.74 },
  { dx: -6.2, dy: 6.7, dx2: -7.3, dy2: 7.8, rot: 148, rot2: 174, sc: 0.78 },
  { dx: 1.9, dy: -2.3, dx2: 2.9, dy2: -3.5, rot: -92, rot2: -118, sc: 0.92 },
  { dx: 7.9, dy: -5.8, dx2: 8.8, dy2: -7.0, rot: 104, rot2: 130, sc: 0.76 },
  { dx: -7.4, dy: -5.1, dx2: -8.5, dy2: -6.3, rot: -136, rot2: -164, sc: 0.8 },
  { dx: -4.4, dy: 7.5, dx2: -5.3, dy2: 8.5, rot: 88, rot2: 112, sc: 0.76 },
  { dx: 5.2, dy: 3.3, dx2: 6.3, dy2: 4.4, rot: -166, rot2: -194, sc: 0.86 },
  { dx: -2.7, dy: -8.1, dx2: -3.8, dy2: -9.0, rot: 122, rot2: 148, sc: 0.82 },
  { dx: 1.4, dy: -8.4, dx2: -0.5, dy2: -9.2, rot: -66, rot2: -90, sc: 0.88 }, // 17: golden apex keystone locks last
];

function buildHollowSpiritShards(): {
  shards: readonly SpiritShard[];
  maskPixels: readonly SpiritPixel[];
} {
  const raw: { c: number; r: number; color: string }[] = [];
  let sumX = 0;
  let sumY = 0;
  for (let r = 0; r < HOLLOW_SPIRIT_GRID.length; r++) {
    const row = HOLLOW_SPIRIT_GRID[r];
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      const color = PALETTE[ch];
      if (!color) continue;
      raw.push({ c, r, color });
      sumX += c;
      sumY += r;
    }
  }
  const meanX = sumX / raw.length;
  const meanY = sumY / raw.length;
  const offX = 15 - meanX;
  const offY = 15 - meanY;

  // Pick 18 well-distributed fracture seeds directly from the crystal pixels so every shard is fine & irregular.
  const step = Math.max(1, Math.floor(raw.length / SHARD_COUNT));
  const seeds = Array.from({ length: SHARD_COUNT }, (_, i) => {
    const p = raw[Math.min(raw.length - 1, Math.floor(i * step + ((i * 3) % 4)))];
    return { cx: p.c, cy: p.r, pixels: [] as SpiritPixel[], sx: 0, sy: 0 };
  });

  for (const p of raw) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i];
      const jitter = (((p.r * 19 + p.c * 13 + i * 7) % 5) - 2) * 0.2;
      const d = Math.hypot(p.c - s.cx, p.r - s.cy) + jitter;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    seeds[best].pixels.push({
      x: (p.c + offX).toFixed(2),
      y: (p.r + offY).toFixed(2),
      color: p.color,
    });
    seeds[best].sx += p.c;
    seeds[best].sy += p.r;
  }

  const ordered = seeds
    .filter((b) => b.pixels.length > 0)
    .map((b) => ({
      cx: b.sx / b.pixels.length,
      cy: b.sy / b.pixels.length,
      pixels: b.pixels,
    }))
    .sort((a, b) => (b.cy - a.cy) * 1.6 + (a.cx - b.cx) * 0.25)
    .map((s, orderIdx): SpiritShard => {
      const seqIdx = Math.min(SHARD_COUNT - 1, orderIdx);
      const pose = CHAOTIC_SCATTER_POSES[seqIdx];
      return {
        seqIdx,
        ox: `${(s.cx + offX + 0.5).toFixed(1)}px`,
        oy: `${(s.cy + offY + 0.5).toFixed(1)}px`,
        dx: `${pose.dx.toFixed(2)}px`,
        dy: `${pose.dy.toFixed(2)}px`,
        dx2: `${pose.dx2.toFixed(2)}px`,
        dy2: `${pose.dy2.toFixed(2)}px`,
        rot: `${pose.rot}deg`,
        rot2: `${pose.rot2}deg`,
        sc: pose.sc.toFixed(2),
        pixels: s.pixels,
      };
    });

  const maskPixels = ordered.flatMap((s) => s.pixels);
  return { shards: ordered, maskPixels };
}

const BUILT = buildHollowSpiritShards();
export const HOLLOW_SPIRIT_SHARDS: readonly SpiritShard[] = BUILT.shards;
export const HOLLOW_SPIRIT_MASK_PIXELS: readonly SpiritPixel[] = BUILT.maskPixels;

export const HOLLOW_SPIRIT_DUST: readonly SpiritDustMote[] = [
  { x: 11, y: 9, dx: '-5.2px', dy: '-4.6px', dx2: '-6.1px', dy2: '-5.4px', color: '#fff27a', delay: '0s' },
  { x: 19, y: 9, dx: '5.4px', dy: '-4.0px', dx2: '6.3px', dy2: '-4.9px', color: '#ff9ea8', delay: '0.03s' },
  { x: 9, y: 16, dx: '-5.8px', dy: '1.4px', dx2: '-6.5px', dy2: '0.7px', color: '#75f7b8', delay: '0.05s' },
  { x: 21, y: 16, dx: '5.6px', dy: '1.8px', dx2: '6.4px', dy2: '1.1px', color: '#d2bdff', delay: '0.02s' },
  { x: 12, y: 21, dx: '-4.0px', dy: '5.0px', dx2: '-4.6px', dy2: '5.7px', color: '#5cb8ff', delay: '0.04s' },
  { x: 18, y: 21, dx: '4.2px', dy: '4.8px', dx2: '4.9px', dy2: '5.5px', color: '#ffffff', delay: '0.01s' },
  { x: 15, y: 7, dx: '0.4px', dy: '-6.0px', dx2: '-0.3px', dy2: '-6.8px', color: '#ffffff', delay: '0.06s' },
  { x: 15, y: 23, dx: '-0.4px', dy: '5.8px', dx2: '0.3px', dy2: '6.5px', color: '#70f0ff', delay: '0.04s' },
];
