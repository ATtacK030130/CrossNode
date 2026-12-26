import type { StepEvent } from './lib-steps.ts';

/** A place in a turn where the agent replaced what it remembers with a summary, and the tokens around it. */
export type Compaction = { id: string; sequence: number; before?: number; after?: number };

type Rec = Record<string, unknown>;
const record = (value: unknown): Rec => value && typeof value === 'object' ? value as Rec : {};
const tokens = (value: unknown) => Number.isSafeInteger(value) && value as number > 0 ? value as number : undefined;

/** Only what the agent confirmed; Claude reports the boundary once the summary is in place. */
export function compactions(provider: string, events: readonly StepEvent[]): Compaction[] {
  if (provider !== 'claude') return [];
  return events.flatMap(({ sequence, payload }) => {
    const native = record(record(payload).native);
    // A subagent's context is its own.
    if (native.type !== 'system' || native.subtype !== 'compact_boundary' || native.parent_tool_use_id) return [];
    const facts = record(native.compact_metadata);
    return [{ id: 'compact:' + sequence, sequence, before: tokens(facts.pre_tokens), after: tokens(facts.post_tokens) }];
  });
}
