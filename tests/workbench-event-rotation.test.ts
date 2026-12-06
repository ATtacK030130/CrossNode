import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventStreamTransport } from '../packages/workbench/src/lib-event-transport.ts';

const SLOT = 'crossnode-events-v1:slot:';

/** Holds the given slots until released; returns once every hold was granted. */
async function holdSlots(indexes: number[]) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await Promise.all(indexes.map((index) => new Promise<void>((granted) => {
    void navigator.locks.request(SLOT + index, async () => {
      granted();
      await released;
    });
  })));
  return release;
}

function openStream(name: string, signal: AbortSignal) {
  const states: string[] = [];
  const result = { rotated: false, opened: 0, states };
  const stream = eventStreamTransport<{ sequence: number }>(
    name,
    async function* (_after, lease, onOpen) {
      onOpen({ epoch: 'test-epoch', last_sequence: 0 });
      yield { sequence: 1 };
      await new Promise<void>((resolve) => {
        if (lease.aborted) return resolve();
        lease.addEventListener('abort', () => resolve(), { once: true });
      });
    },
    0,
    signal,
    () => {
      result.opened += 1;
    },
    {
      onRotate: () => {
        result.rotated = true;
      },
    },
    (state) => states.push(state),
  );
  return { result, iterator: stream[Symbol.asyncIterator]() };
}

async function drainFor(iterator: AsyncIterator<unknown>, ms: number) {
  const finished = (async () => {
    while (!(await iterator.next()).done) {
      // Drain until the lease rotates.
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([finished, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
  if (timer) clearTimeout(timer);
}

test('a contended lease rotation reconnects without reporting a disconnect', { timeout: 20_000 }, async () => {
  const controller = new AbortController();
  const { result, iterator } = openStream('rotation-test', controller.signal);
  assert.deepEqual(await iterator.next(), { value: { sequence: 1 }, done: false });
  // Fill the other three slots, then queue one more flow so a slot is contended.
  const release = await holdSlots([1, 2, 3]);
  const waiter = new AbortController();
  void navigator.locks.request(SLOT + 0, { signal: waiter.signal }, async () => {}).catch(() => {});
  await drainFor(iterator, 14_000);
  controller.abort();
  waiter.abort();
  release();
  assert.equal(result.rotated, true);
  assert.equal(result.opened, 1);
  assert.equal(result.states.includes('retrying'), false);
});

test('an uncontended lease keeps its connection instead of rotating', { timeout: 20_000 }, async () => {
  const controller = new AbortController();
  const { result, iterator } = openStream('rotation-idle-test', controller.signal);
  assert.deepEqual(await iterator.next(), { value: { sequence: 1 }, done: false });
  await drainFor(iterator, 13_500);
  assert.equal(result.rotated, false);
  assert.equal(result.states.includes('retrying'), false);
  controller.abort();
  await drainFor(iterator, 1_000);
});
