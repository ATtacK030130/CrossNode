import type { StepEvent } from './lib-steps.ts';
import { resolveEnglishSpinnerLabel, type SpinnerActivityLike } from './lib-agent-activity.ts';

/**
 * Iconic Claude Code CLI thinking/working gerunds.
 * Intentionally preserved in Claude CLI's signature playful English style.
 */
export const CLAUDE_SPINNER_VERBS: readonly string[] = [
  'Clauding',
  'Pondering',
  'Brewing',
  'Simmering',
  'Ruminating',
  'Crystallizing',
  'Spelunking',
  'Percolating',
  'Tinkering',
  'Orchestrating',
  'Mulling',
  'Crafting',
  'Noodling',
  'Marinating',
  'Cogitating',
  'Sautéing',
  'Deliberating',
  'Concocting',
  'Synthesizing',
  'Illuminating',
  'Unraveling',
  'Weaving',
  'Sculpting',
  'Stewing',
  'Schlepping',
  'Boondoggling',
  'Discombobulating',
  'Flibbertigibbeting',
  'Honking',
  'Whirring',
  'Fermenting',
  'Sublimating',
  'Hatching',
  'Thinking',
];

export type ClaudeTurnTokens = {
  inputTokens: number;
  outputTokens: number;
  /** Distinct Claude model/thinking rounds observed in this turn (drives verb transitions). */
  rounds: number;
};

export type ClaudeStreamUsageEntry = {
  inputTokens: number;
  outputTokens: number;
};

export function pickClaudeVerbIndex(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % CLAUDE_SPINNER_VERBS.length;
}

const PLAYFUL_PHASES = new Set(['thinking', 'waiting_model', 'responding', 'working', '']);

/**
 * Returns the concrete task status label in English during active tool/lifecycle
 * phases (reading, searching, editing, running commands/tests, building, browsing,
 * connecting, compacting, awaiting approval/input, etc.) and one turn-stable
 * playful Claude verb while thinking, waiting on the model, or responding.
 */
export function resolveClaudeSpinnerText(
  seed: string,
  activity?: SpinnerActivityLike | null,
): string {
  const phase = activity?.phase?.trim() ?? '';
  if (phase && !PLAYFUL_PHASES.has(phase)) {
    const english = resolveEnglishSpinnerLabel(activity);
    if (english) return english;
  }
  return CLAUDE_SPINNER_VERBS[pickClaudeVerbIndex(seed)];
}

export function formatClaudeDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export function formatClaudeTokens(count: number): string {
  const n = Math.max(0, Math.round(count));
  if (n < 1000) return String(n);
  if (n < 100_000) return (n / 1000).toFixed(1) + 'k';
  if (n < 1_000_000) return Math.round(n / 1000) + 'k';
  return (n / 1_000_000).toFixed(1) + 'M';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function readUsageCounts(usage: unknown): ClaudeStreamUsageEntry | null {
  const rec = asRecord(usage);
  if (!rec) return null;
  const input =
    finiteCount(rec.input_tokens) +
    finiteCount(rec.cache_read_input_tokens) +
    finiteCount(rec.cache_creation_input_tokens);
  const output = finiteCount(rec.output_tokens);
  if (input === 0 && output === 0) return null;
  return { inputTokens: input, outputTokens: output };
}

/**
 * Inspects a single Claude `stream.event` payload for live token counters without
 * retaining noisy text deltas in the step event list.
 */
export function applyClaudeStreamUsage(
  payload: unknown,
  currentMessageId: { current: string | null },
  byMessage: Map<string, ClaudeStreamUsageEntry>,
): boolean {
  const root = asRecord(payload);
  const native = asRecord(root?.native);
  if (!native || native.type !== 'stream_event') return false;
  const event = asRecord(native.event);
  if (!event) return false;

  if (event.type === 'message_start') {
    const message = asRecord(event.message);
    const id = typeof message?.id === 'string' && message.id ? message.id : null;
    if (!id) return false;
    currentMessageId.current = id;
    const counts = readUsageCounts(message?.usage);
    if (!counts) return false;
    const prev = byMessage.get(id);
    const next = {
      inputTokens: Math.max(prev?.inputTokens ?? 0, counts.inputTokens),
      outputTokens: Math.max(prev?.outputTokens ?? 0, counts.outputTokens),
    };
    if (prev && prev.inputTokens === next.inputTokens && prev.outputTokens === next.outputTokens)
      return false;
    byMessage.set(id, next);
    return true;
  }

  if (event.type === 'message_delta') {
    const id = currentMessageId.current;
    if (!id) return false;
    const counts = readUsageCounts(event.usage);
    if (!counts) return false;
    const prev = byMessage.get(id);
    const next = {
      inputTokens: Math.max(prev?.inputTokens ?? 0, counts.inputTokens),
      outputTokens: Math.max(prev?.outputTokens ?? 0, counts.outputTokens),
    };
    if (prev && prev.inputTokens === next.inputTokens && prev.outputTokens === next.outputTokens)
      return false;
    byMessage.set(id, next);
    return true;
  }

  if (event.type === 'message_stop') {
    currentMessageId.current = null;
  }
  return false;
}

/**
 * Extracts real token counters for the current Claude turn from settled `native.event`
 * records (`assistant` / `result`) merged with live `stream.event` usage snapshots.
 */
export function extractClaudeTurnTokens(
  events: readonly StepEvent[],
  liveByMessage?: ReadonlyMap<string, ClaudeStreamUsageEntry>,
): ClaudeTurnTokens {
  const byMessage = new Map<string, ClaudeStreamUsageEntry>();
  if (liveByMessage) {
    for (const [id, entry] of liveByMessage) {
      byMessage.set(id, { ...entry });
    }
  }

  let latestInput = 0;
  let resultOutput = 0;
  let resultInput = 0;

  for (const event of events) {
    const payload = asRecord(event.payload);
    const native = asRecord(payload?.native);
    if (!native) continue;

    if (native.type === 'assistant') {
      const message = asRecord(native.message);
      const id = typeof message?.id === 'string' && message.id ? message.id : `seq:${event.sequence}`;
      const counts = readUsageCounts(message?.usage);
      if (counts) {
        const prev = byMessage.get(id);
        byMessage.set(id, {
          inputTokens: Math.max(prev?.inputTokens ?? 0, counts.inputTokens),
          outputTokens: Math.max(prev?.outputTokens ?? 0, counts.outputTokens),
        });
        if (counts.inputTokens > 0) latestInput = counts.inputTokens;
      }
    } else if (native.type === 'result') {
      const counts = readUsageCounts(native.usage);
      if (counts) {
        resultInput = Math.max(resultInput, counts.inputTokens);
        resultOutput = Math.max(resultOutput, counts.outputTokens);
      }
    }
  }

  let sumOutput = 0;
  for (const entry of byMessage.values()) {
    sumOutput += entry.outputTokens;
    if (entry.inputTokens > 0) latestInput = Math.max(latestInput, entry.inputTokens);
  }

  return {
    inputTokens: Math.max(latestInput, resultInput),
    outputTokens: Math.max(sumOutput, resultOutput),
    rounds: Math.max(1, byMessage.size),
  };
}
