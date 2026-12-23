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
