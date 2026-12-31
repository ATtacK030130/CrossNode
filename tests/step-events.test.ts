import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeStepEvents } from '../packages/workbench/src/lib-step-events.ts';
import type { StepEvent } from '../packages/workbench/src/lib-steps.ts';

// Original workbench semantics, including row identity on overlapping reads.
function reference(previous: StepEvent[] | null, fresh: StepEvent[]) {
  const known = new Map((previous ?? []).map((event) => [event.sequence, event]));
  let changed = !previous;
  for (const event of fresh) {
    if (!known.has(event.sequence)) changed = true;
    known.set(event.sequence, event);
  }
  return changed ? [...known.values()].sort((a, b) => a.sequence - b.sequence) : previous!;
}

function check(before: number[] | null, batch: number[]) {
  const rows = (numbers: number[]) => numbers.map((sequence) => ({ sequence, kind: 'tool.result', payload: {} }));
  const previous = before && rows(before);
  const fresh = rows(batch);
  if (previous) Object.freeze(previous);
  Object.freeze(fresh);
  const actual = mergeStepEvents(previous, fresh);
  const expected = reference(previous, fresh);
  assert.equal(actual === previous, expected === previous);
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) assert.strictEqual(actual[i], expected[i]);
}

test('step events preserve identity across appends, replay, gaps and unordered or duplicate history', () => {
  const sequences: number[][] = [[]];
  for (let length = 1; length <= 3; length++) {
    for (const row of sequences.filter((x) => x.length === length - 1)) {
      for (const value of [1, 2, 4]) sequences.push([...row, value]);
    }
  }
  for (const previous of [null, ...sequences]) for (const batch of sequences) check(previous, batch);
  check([1, 4], [5, 9, 13]);
  check([9, 3, 6], [7, 8]);
  check([1, 1, 2], [3, 4]);
});
