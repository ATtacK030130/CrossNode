import type { AssistantOutputMessage } from '../../contracts/src/assistant-output.ts';
import type { Compaction } from './lib-compaction.ts';
import type { ReplyTimelinePart } from './lib-interjection-transcript.ts';
import { stepSequence, type Step } from './lib-steps.ts';

export type TimelineSegment =
  | { kind: 'message'; id: string; message: AssistantOutputMessage; progress: boolean; original: boolean }
  | { kind: 'text'; id: string; text: string }
  /**
   * One work block: the thoughts and operations between two pieces of visible text, in order.
   * It reads as a single line (the current thought or action, then a summary), so a long run of
   * think/act beats never stacks up and then collapses under the reader.
   */
  | { kind: 'steps'; id: string; steps: Step[] }
  /** The turn's plan, placed where it was first written; the card shows its latest state. */
  | { kind: 'plan'; id: string }
  /** Where the agent compacted its context. */
  | { kind: 'compaction'; id: string; compaction: Compaction }
  | Exclude<ReplyTimelinePart, { kind: 'reply' }>;

/**
 * The reply up to an event. A turn that is being opened shows its text no further than the operations it
 * has loaded: later text would first stand in one pile and then be pushed apart by the operations between.
 */
export function partsThrough(parts: ReplyTimelinePart[], through: number): ReplyTimelinePart[] {
  const kept: ReplyTimelinePart[] = [];
  for (const part of parts) {
    if (part.kind !== 'reply') {
      if (part.sequence !== undefined && part.sequence > through) break;
      kept.push(part);
      continue;
    }
    const at = part.output?.messages.findIndex(message => message.event_sequence !== undefined && message.event_sequence > through) ?? -1;
    if (at < 0) {
      kept.push(part);
      continue;
    }
    const cut = <T extends { messages: AssistantOutputMessage[] }>(output: T): T => ({ ...output, messages: output.messages.slice(0, at) });
    kept.push({ ...part, output: cut(part.output!), ...(part.render_output ? { render_output: cut(part.render_output) } : {}) });
    break;
  }
  return kept;
}

/** Preserve the text slices around user input, then merge in the operations on the same event clock. */
export function timelineSegments(parts: ReplyTimelinePart[], steps: Step[],
  plan?: { id: string; sequence: number } | null, compactions: readonly Compaction[] = []): TimelineSegment[] {
  const firstPosition = new Map<string, number>();
  let finalMessageId: string | null = null;
  for (const part of parts) {
    if (part.kind !== 'reply') continue;
    finalMessageId = part.output?.final_message_id ?? finalMessageId;
    for (const message of part.output?.messages ?? []) {
      if (message.event_sequence !== undefined && !firstPosition.has(message.id)) {
        firstPosition.set(message.id, message.event_sequence);
      }
    }
  }
  const operations: Array<{ step?: Step; plan?: string; compaction?: Compaction; sequence: number }> = steps.map(step => {
    const sequence = stepSequence.get(step) ?? 0;
    const before = step.beforeMessageId && firstPosition.get(step.beforeMessageId);
    // Claude can deliver the thinking summary in a snapshot after streaming its associated text.
    return { step, sequence: typeof before === 'number' ? Math.min(sequence, before - 0.5) : sequence };
  });
  if (plan) operations.push({ plan: plan.id, sequence: plan.sequence });
  for (const compaction of compactions) operations.push({ compaction, sequence: compaction.sequence });
  operations.sort((a, b) => a.sequence - b.sequence);

  const segments: TimelineSegment[] = [];
  let cursor = 0;
  const addOperations = (through: number, beforeText = false) => {
    while (cursor < operations.length) {
      const { step, plan: planId, compaction, sequence } = operations[cursor];
      if (sequence > through || beforeText && sequence === through) break;
      cursor++;
      if (planId !== undefined) {
        segments.push({ kind: 'plan', id: planId });
        continue;
      }
      if (compaction) segments.push({ kind: 'compaction', id: compaction.id, compaction });
      if (!step) continue;
      if (step.kind === 'thinking' && !step.detail) continue;
      const last = segments.at(-1);
      if (last?.kind === 'steps') last.steps.push(step);
      else segments.push({ kind: 'steps', id: step.id, steps: [step] });
    }
  };

  let fragment = 'head';
  for (const [index, part] of parts.entries()) {
    if (part.kind !== 'reply') {
      segments.push(part);
      fragment = `${part.kind}:${part.item.id}`;
      continue;
    }
    const output = part.render_output ?? part.output;
    const messages = output?.messages.filter(message => message.text.trim() || message.questions?.length) ?? [];
    const next = parts[index + 1];
    const lastPosition = messages.findLast(message => message.event_sequence !== undefined)?.event_sequence;
    const limit = !next ? Infinity : next.kind !== 'reply' ? next.sequence ?? lastPosition ?? -Infinity : -Infinity;
    for (const message of messages) {
      const final = message.id === finalMessageId;
      const isAsyncQuestion = !!message.questions?.length;
      const progress = !final && !isAsyncQuestion && (message.channel === 'progress' || !!finalMessageId && message.channel === 'answer');
      // Older records don't contain text positions. Keep the progress before the operations
      // and the answer after them, using recorded input boundaries wherever available.
      if (message.event_sequence !== undefined) {
        addOperations(Math.min(limit, message.event_sequence), message.event_sequence <= limit);
      } else if (!progress) {
        addOperations(limit);
      }
      segments.push({ kind: 'message', id: `${fragment}:${message.id}`, message, progress,
        original: !final && message.channel === 'unclassified' && message.basis === 'legacy' });
    }
    addOperations(limit);
    if (!output && part.text) segments.push({ kind: 'text', id: fragment, text: part.render_text ?? part.text });
  }
  return segments;
}
