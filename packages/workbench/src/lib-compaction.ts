import type { StepEvent } from './lib-steps.ts';

/** A place in a turn where the agent replaced what it remembers with a summary, and the tokens around it. */
export type Compaction = { id: string; sequence: number; before?: number; after?: number };

type Rec = Record<string, unknown>;
const record = (value: unknown): Rec => value && typeof value === 'object' ? value as Rec : {};
const tokens = (value: unknown) => Number.isSafeInteger(value) && value as number > 0 ? value as number : undefined;

/**
 * Codex counts what is left once the summary is in place, just before it reports the end. The request that wrote the
 * summary may report its own size earlier, so only the last reading in between is the result.
 */
function codexCompactions(events: readonly StepEvent[]): Compaction[] {
  const found: Compaction[] = [];
  let size: number | undefined, before: number | undefined;
  for (const { sequence, payload } of events) {
    const native = record(record(payload).native), params = record(native.params);
    if (native.method === 'thread/tokenUsage/updated') size = tokens(record(record(params.tokenUsage).last).totalTokens) ?? size;
    if (record(params.item).type !== 'contextCompaction') continue;
    if (native.method === 'item/started') [before, size] = [size, undefined];
    if (native.method === 'item/completed') {
      found.push({ id: 'compact:' + sequence, sequence, before, after: size });
      before = undefined;
    }
  }
  return found;
}

/** Only what the agent confirmed; Claude reports the boundary once the summary is in place. */
export function compactions(provider: string, events: readonly StepEvent[]): Compaction[] {
  if (provider === 'codex') return codexCompactions(events);
  if (provider !== 'claude') return [];
  return events.flatMap(({ sequence, payload }) => {
    const native = record(record(payload).native);
    // A subagent's context is its own.
    if (native.type !== 'system' || native.subtype !== 'compact_boundary' || native.parent_tool_use_id) return [];
    const facts = record(native.compact_metadata);
    return [{ id: 'compact:' + sequence, sequence, before: tokens(facts.pre_tokens), after: tokens(facts.post_tokens) }];
  });
}
