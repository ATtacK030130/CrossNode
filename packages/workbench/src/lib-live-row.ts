import { englishPendingLabel, type SpinnerActivityLike } from './lib-agent-activity.ts';
import { resolveAntigravitySpinnerText, extractAntigravityTurnTokens } from './lib-antigravity-spinner.ts';
import { extractClaudeTurnTokens, resolveClaudeSpinnerText, type ClaudeStreamUsageEntry } from './lib-claude-spinner.ts';
import {
  CODEX_SPINNER_VERBS, DSH_SPINNER_VERBS, GROK_SPINNER_VERBS, MINIMAX_SPINNER_VERBS, PI_SPINNER_VERBS, ZCODE_SPINNER_VERBS,
  extractCodexTurnTokens, extractDshTurnTokens, extractGrokTurnTokens, extractMinimaxTurnTokens, extractReceiptTurnTokens,
  resolveProviderSpinnerText, type ProviderTurnTokens,
} from './lib-provider-spinner.ts';
import { conciseStep, objectText } from './lib-step-presentation.ts';
import type { Step, StepEvent } from './lib-steps.ts';

/** What the agent is doing, as far as its glyph is concerned. */
export type LiveState = 'think' | 'reply' | 'read' | 'search' | 'edit' | 'run' | 'compose' | 'wait' | 'pack';

/** Everything the live row knows about the turn besides its steps. */
export type LiveInfo = {
  provider: string;
  /** Keeps one playful verb per turn. */
  seed: string;
  startedAt?: string | null;
  tokens?: ProviderTurnTokens;
  activity?: SpinnerActivityLike | null;
  /** A surrounding header already shows the elapsed time. */
  hideElapsed?: boolean;
};

export type LiveLine = {
  state: LiveState;
  verb: string;
  target?: string;
  /** The target is a command or selector and reads in mono. */
  code?: boolean;
  /** The untrimmed operation, for the tooltip. */
  full?: string;
  /** The ellipsis that ends the verb moves; Claude and Antigravity only. */
  wave?: boolean;
};

const PHASE_STATE: Record<string, LiveState> = {
  reading: 'read',
  searching: 'read',
  transferring_images: 'read',
  browsing: 'search',
  editing: 'edit',
  running_command: 'run',
  testing: 'run',
  building: 'run',
  responding: 'reply',
  waiting_input: 'wait',
  waiting_approval: 'wait',
  compacting_context: 'pack',
};

/** The state of a phase the Host reports. */
export const phaseState = (phase: string): LiveState => PHASE_STATE[phase] ?? 'think';

const DOCUMENT = /\.(mdx?|markdown|txt|rst|docx?|pdf)$/i;

export function stepState(step: Step): LiveState {
  const tool = step.toolName ?? '';
  if (tool === 'AskUserQuestion') return 'wait';
  if (step.kind === 'browser' || tool === 'WebSearch' || tool === 'WebFetch') return 'search';
  switch (step.kind) {
    case 'read':
    case 'search':
      return 'read';
    case 'change':
      if (step.action === 'changes_get') return 'read';
      return step.files.length && step.files.every((file) => DOCUMENT.test(file)) ? 'compose' : 'edit';
    case 'command':
    case 'tool':
      return 'run';
    default:
      return 'think';
  }
}

/**
 * The operation in progress: the one that started last, if several run side by side. Some agents report
 * a call as pending until it is done, so a pending call counts while nothing has come after it.
 */
export function runningStep(steps: Step[]): Step | undefined {
  const actions = steps.filter((step) => step.kind !== 'thinking'), last = actions.at(-1);
  return actions.findLast((step) => step.status === 'running') ?? (last?.status === 'waiting' ? last : undefined);
}

const VERBS: Record<string, readonly string[]> = {
  codex: CODEX_SPINNER_VERBS,
  dsh: DSH_SPINNER_VERBS,
  minimax: MINIMAX_SPINNER_VERBS,
  grok: GROK_SPINNER_VERBS,
  pi: PI_SPINNER_VERBS,
  zcode: ZCODE_SPINNER_VERBS,
};

/** The reported phase in words, or the agent's own verb while it only thinks. */
function phaseText(provider: string, seed: string, activity?: SpinnerActivityLike | null): string {
  if (provider === 'claude') return resolveClaudeSpinnerText(seed, activity);
  if (provider === 'antigravity') return resolveAntigravitySpinnerText(seed, activity);
  const verbs = VERBS[provider];
  return verbs ? resolveProviderSpinnerText(verbs, seed, activity) : englishPendingLabel(activity);
}

/** The turn's token counters, for agents that report them. */
export function turnTokens(provider: string, sessionId: string, events: readonly StepEvent[],
  claudeUsage?: ReadonlyMap<string, ClaudeStreamUsageEntry>): ProviderTurnTokens | undefined {
  switch (provider) {
    case 'claude': return extractClaudeTurnTokens(events, claudeUsage);
    case 'antigravity': return extractAntigravityTurnTokens(events);
    case 'codex': return extractCodexTurnTokens(events);
    case 'dsh': return extractDshTurnTokens(sessionId, events);
    case 'minimax': return extractMinimaxTurnTokens(events, sessionId);
    case 'grok': return extractGrokTurnTokens(events, sessionId);
    case 'pi':
    case 'zcode': return extractReceiptTurnTokens(provider, events);
    default: return undefined;
  }
}

/**
 * The words and the state behind the glyph, always from one source so they cannot disagree: the
 * running operation, and the reported phase only when there is none. Waiting for the reader comes
 * first, because the operation that asked is still open while it waits.
 */
export function liveLine({ provider, seed, activity }: Pick<LiveInfo, 'provider' | 'seed' | 'activity'>, step?: Step, ambiguous?: ReadonlySet<string>): LiveLine {
  const phase = activity?.phase?.trim() ?? '';
  const reported = phaseState(phase);
  if (reported === 'wait' || (step && stepState(step) === 'wait'))
    return { state: 'wait', verb: phase === 'waiting_approval' ? 'Waiting for your approval' : 'Waiting for your answer' };
  const line = step && conciseStep(step.status === 'running' ? step : { ...step, status: 'running' }, ambiguous);
  if (step && line) {
    const target = objectText(line.object);
    if (line.verb || target)
      return { state: stepState(step), verb: line.verb, full: line.full, ...(target ? { target, code: line.object?.kind === 'code' } : {}) };
  }
  return { state: reported, verb: phaseText(provider, seed, activity).replace(/(?:…|\.{3})$/, '') + '…',
    ...(provider === 'claude' || provider === 'antigravity' ? { wave: true } : {}) };
}
