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
  reportedOutputTokens?: number;
  deltaChars?: number;
  thinkingEstimatedTokens?: number;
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
  const english = resolveEnglishSpinnerLabel(activity);
  // Transport retries and inactivity notices are not evidence of reasoning.
  if (
    english &&
    (activity?.transport ||
      (phase && !PLAYFUL_PHASES.has(phase)) ||
      english === 'Waiting for activity')
  ) {
    return english;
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

const STREAM_FALLBACK_KEY = '__stream__';

function computeEstimatedOutput(
  reportedOutputTokens: number,
  deltaChars: number,
  thinkingEstimatedTokens: number,
): number {
  return Math.max(reportedOutputTokens, Math.round(deltaChars / 4) + thinkingEstimatedTokens);
}

/** Identifies Claude CLI 2.1.347 redacted-thinking token progress frames. */
export function isClaudeThinkingTokensEvent(
  event: Pick<StepEvent, 'kind' | 'payload'>,
): boolean {
  if (event.kind !== 'native.event') return false;
  const native = asRecord(asRecord(event.payload)?.native);
  return native?.type === 'system' && native?.subtype === 'thinking_tokens';
}

/**
 * Inspects a single Claude `stream.event` or `system/thinking_tokens` payload for live
 * token counters without retaining noisy text/progress deltas in the step event list.
 */
export function applyClaudeStreamUsage(
  payload: unknown,
  currentMessageId: { current: string | null },
  byMessage: Map<string, ClaudeStreamUsageEntry>,
): boolean {
  const root = asRecord(payload);
  const native = asRecord(root?.native);
  if (!native) return false;

  if (native.type === 'system' && native.subtype === 'thinking_tokens') {
    const estimatedTokens = finiteCount(native.estimated_tokens);
    const estimatedDelta = finiteCount(native.estimated_tokens_delta);
    if (estimatedTokens === 0 && estimatedDelta === 0) return false;
    const id = currentMessageId.current ?? STREAM_FALLBACK_KEY;
    const prev = byMessage.get(id);
    const prevReported = prev?.reportedOutputTokens ?? prev?.outputTokens ?? 0;
    const prevDeltaChars = prev?.deltaChars ?? 0;
    const prevThinking = prev?.thinkingEstimatedTokens ?? 0;
    const nextThinking =
      estimatedDelta > 0
        ? Math.max(prevThinking + estimatedDelta, estimatedTokens)
        : Math.max(prevThinking, estimatedTokens);
    const nextOutput = computeEstimatedOutput(prevReported, prevDeltaChars, nextThinking);
    const prevOutput = prev?.outputTokens ?? 0;
    const nextEntry: ClaudeStreamUsageEntry = {
      inputTokens: prev?.inputTokens ?? 0,
      outputTokens: Math.max(prevOutput, nextOutput),
      reportedOutputTokens: prevReported,
      deltaChars: prevDeltaChars,
      thinkingEstimatedTokens: nextThinking,
    };
    byMessage.set(id, nextEntry);
    return nextEntry.outputTokens > prevOutput;
  }

  if (native.type !== 'stream_event') return false;
  const event = asRecord(native.event);
  if (!event) return false;

  if (event.type === 'message_start') {
    const message = asRecord(event.message);
    const id = typeof message?.id === 'string' && message.id ? message.id : null;
    if (!id) return false;
    currentMessageId.current = id;
    const counts = readUsageCounts(message?.usage);
    const fallback = byMessage.get(STREAM_FALLBACK_KEY);
    if (fallback) byMessage.delete(STREAM_FALLBACK_KEY);
    if (!counts && !fallback) return false;
    const prev = byMessage.get(id);
    const nextInput = Math.max(
      prev?.inputTokens ?? 0,
      fallback?.inputTokens ?? 0,
      counts?.inputTokens ?? 0,
    );
    const nextReported = Math.max(
      prev?.reportedOutputTokens ?? prev?.outputTokens ?? 0,
      fallback?.reportedOutputTokens ?? fallback?.outputTokens ?? 0,
      counts?.outputTokens ?? 0,
    );
    const nextDeltaChars = (prev?.deltaChars ?? 0) + (fallback?.deltaChars ?? 0);
    const nextThinking =
      (prev?.thinkingEstimatedTokens ?? 0) + (fallback?.thinkingEstimatedTokens ?? 0);
    const nextOutput = computeEstimatedOutput(nextReported, nextDeltaChars, nextThinking);
    const nextEntry: ClaudeStreamUsageEntry = {
      inputTokens: nextInput,
      outputTokens: Math.max(prev?.outputTokens ?? 0, fallback?.outputTokens ?? 0, nextOutput),
      reportedOutputTokens: nextReported,
      deltaChars: nextDeltaChars,
      thinkingEstimatedTokens: nextThinking,
    };
    byMessage.set(id, nextEntry);
    if (
      prev &&
      !fallback &&
      prev.inputTokens === nextEntry.inputTokens &&
      prev.outputTokens === nextEntry.outputTokens
    ) {
      return false;
    }
    return (
      nextEntry.inputTokens !== (prev?.inputTokens ?? 0) ||
      nextEntry.outputTokens !== (prev?.outputTokens ?? 0) ||
      Boolean(fallback)
    );
  }

  if (event.type === 'content_block_delta') {
    const delta = asRecord(event.delta);
    if (!delta) return false;
    let addedChars = 0;
    if (delta.type === 'text_delta' && typeof delta.text === 'string') {
      addedChars = delta.text.length;
    } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      addedChars = delta.thinking.length;
    } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
      addedChars = delta.partial_json.length;
    } else if (typeof delta.text === 'string') {
      addedChars = delta.text.length;
    } else if (typeof delta.thinking === 'string') {
      addedChars = delta.thinking.length;
    } else if (typeof delta.partial_json === 'string') {
      addedChars = delta.partial_json.length;
    }
    if (addedChars <= 0) return false;
    const id = currentMessageId.current ?? STREAM_FALLBACK_KEY;
    const prev = byMessage.get(id);
    const prevReported = prev?.reportedOutputTokens ?? prev?.outputTokens ?? 0;
    const prevThinking = prev?.thinkingEstimatedTokens ?? 0;
    const nextDeltaChars = (prev?.deltaChars ?? 0) + addedChars;
    const nextOutput = computeEstimatedOutput(prevReported, nextDeltaChars, prevThinking);
    const prevOutput = prev?.outputTokens ?? 0;
    const nextEntry: ClaudeStreamUsageEntry = {
      inputTokens: prev?.inputTokens ?? 0,
      outputTokens: Math.max(prevOutput, nextOutput),
      reportedOutputTokens: prevReported,
      deltaChars: nextDeltaChars,
      thinkingEstimatedTokens: prevThinking,
    };
    byMessage.set(id, nextEntry);
    return nextEntry.outputTokens > prevOutput;
  }

  if (event.type === 'message_delta') {
    const id = currentMessageId.current ?? STREAM_FALLBACK_KEY;
    const counts = readUsageCounts(event.usage);
    if (!counts) return false;
    const prev = byMessage.get(id);
    const prevReported = prev?.reportedOutputTokens ?? prev?.outputTokens ?? 0;
    const prevDeltaChars = prev?.deltaChars ?? 0;
    const prevThinking = prev?.thinkingEstimatedTokens ?? 0;
    const nextInput = Math.max(prev?.inputTokens ?? 0, counts.inputTokens);
    const nextReported = Math.max(prevReported, counts.outputTokens);
    const deltaObj = asRecord(event.delta);
    const settled = typeof deltaObj?.stop_reason === 'string' && deltaObj.stop_reason.length > 0;
    const nextOutput =
      settled && nextReported > 0
        ? nextReported
        : computeEstimatedOutput(nextReported, prevDeltaChars, prevThinking);
    const nextEntry: ClaudeStreamUsageEntry = {
      inputTokens: nextInput,
      outputTokens: nextOutput,
      reportedOutputTokens: nextReported,
      deltaChars: prevDeltaChars,
      thinkingEstimatedTokens: prevThinking,
    };
    if (
      prev &&
      prev.inputTokens === nextEntry.inputTokens &&
      prev.outputTokens === nextEntry.outputTokens &&
      prev.reportedOutputTokens === nextEntry.reportedOutputTokens
    ) {
      return false;
    }
    byMessage.set(id, nextEntry);
    return (
      !prev ||
      prev.inputTokens !== nextEntry.inputTokens ||
      prev.outputTokens !== nextEntry.outputTokens
    );
  }

  if (event.type === 'message_stop') {
    currentMessageId.current = null;
  }
  return false;
}

type ClaudeSessionStreamState = {
  currentMessageId: { current: string | null };
  byMessage: Map<string, ClaudeStreamUsageEntry>;
};

/* Kept outside React so a remounted turn resuming from stepCache keeps live stream progress. */
const claudeLiveStreamUsage = new Map<string, ClaudeSessionStreamState>();
const CLAUDE_SESSION_LIMIT = 64;

export function getClaudeLiveStreamUsage(
  sessionId: string,
): ReadonlyMap<string, ClaudeStreamUsageEntry> | undefined {
  return claudeLiveStreamUsage.get(sessionId)?.byMessage;
}

export function captureClaudeLiveStreamUsage(sessionId: string, payload: unknown): boolean {
  const existing = claudeLiveStreamUsage.get(sessionId);
  const state: ClaudeSessionStreamState = existing ?? {
    currentMessageId: { current: null },
    byMessage: new Map(),
  };
  const changed = applyClaudeStreamUsage(payload, state.currentMessageId, state.byMessage);
  if (!existing && (changed || state.currentMessageId.current !== null || state.byMessage.size > 0)) {
    claudeLiveStreamUsage.set(sessionId, state);
    if (claudeLiveStreamUsage.size > CLAUDE_SESSION_LIMIT) {
      claudeLiveStreamUsage.delete(claudeLiveStreamUsage.keys().next().value!);
    }
  }
  return changed;
}

/**
 * Extracts real token counters for the current Claude turn from settled `native.event`
 * records (`assistant` / `result` / `system/thinking_tokens`) merged with live `stream.event`
 * usage snapshots.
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
  const currentMessageId = { current: null as string | null };

  for (const event of events) {
    const payload = asRecord(event.payload);
    const native = asRecord(payload?.native);
    if (!native) continue;

    if (native.type === 'system' && native.subtype === 'thinking_tokens') {
      applyClaudeStreamUsage(event.payload, currentMessageId, byMessage);
      continue;
    }

    if (native.type === 'assistant') {
      const message = asRecord(native.message);
      const id = typeof message?.id === 'string' && message.id ? message.id : `seq:${event.sequence}`;
      const counts = readUsageCounts(message?.usage);
      const hasStopReason =
        typeof message?.stop_reason === 'string' && message.stop_reason.length > 0;
      if (hasStopReason) {
        currentMessageId.current = null;
      } else if (typeof message?.id === 'string' && message.id) {
        currentMessageId.current = message.id;
      }
      if (counts) {
        const hadExplicit = byMessage.has(id);
        let prev = byMessage.get(id);
        if (!hadExplicit && byMessage.has(STREAM_FALLBACK_KEY)) {
          prev = byMessage.get(STREAM_FALLBACK_KEY);
          byMessage.delete(STREAM_FALLBACK_KEY);
        }
        const prevReported = prev?.reportedOutputTokens ?? prev?.outputTokens ?? 0;
        const authoritativeOutput = Math.max(prevReported, counts.outputTokens);
        const nextOutput =
          hasStopReason && counts.outputTokens > 0
            ? authoritativeOutput
            : Math.max(prev?.outputTokens ?? 0, authoritativeOutput);
        byMessage.set(id, {
          inputTokens: Math.max(prev?.inputTokens ?? 0, counts.inputTokens),
          outputTokens: nextOutput,
          reportedOutputTokens: authoritativeOutput,
          deltaChars: prev?.deltaChars ?? 0,
          thinkingEstimatedTokens: prev?.thinkingEstimatedTokens ?? 0,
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
