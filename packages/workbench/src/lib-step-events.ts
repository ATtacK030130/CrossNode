import type { StepEvent } from './lib-steps.ts';

function increasing(events: StepEvent[], last = -Infinity) {
  for (let i = 0; i < events.length; i++) {
    const sequence = events[i]!.sequence;
    if (!Number.isSafeInteger(sequence) || sequence <= last) return false;
    last = sequence;
  }
  return true;
}

export function mergeStepEvents(previous: StepEvent[] | null, fresh: StepEvent[]): StepEvent[] {
  // Session sequences can have gaps. Ordered arrivals need only a new array of references.
  if (previous && !fresh.length) return previous;
  if (!previous?.length && fresh.length && increasing(fresh)) {
    return fresh.slice();
  }
  if (previous?.length && increasing(previous) && increasing(fresh, previous.at(-1)!.sequence)) {
    return previous.concat(fresh);
  }

  // A reconnect or a concurrent page read can overlap the stream. A duplicate-only
  // batch keeps the old array; a batch with new rows takes the newest version of each.
  const known = new Map((previous ?? []).map((event) => [event.sequence, event]));
  let changed = !previous;
  for (const event of fresh) {
    if (!known.has(event.sequence)) changed = true;
    known.set(event.sequence, event);
  }
  return changed ? [...known.values()].sort((a, b) => a.sequence - b.sequence) : previous!;
}
