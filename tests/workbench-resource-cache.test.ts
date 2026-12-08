import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SharedReadResource } from '../packages/workbench/src/lib-resource-cache.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test('concurrent consumers share one read and unmounting one preserves the other', async () => {
  const next = deferred<string[]>();
  let calls = 0;
  let signal!: AbortSignal;
  const cache = new SharedReadResource((s) => {
    calls++;
    signal = s;
    return next.promise;
  });
  const leaveA = cache.subscribe(() => {});
  const leaveB = cache.subscribe(() => {});
  await tick();
  leaveA();
  assert.equal(calls, 1);
  assert.equal(signal.aborted, false);
  next.resolve(['profile']);
  await tick();
  assert.deepEqual(cache.getSnapshot().data, ['profile']);
  leaveB();
});

test('reopening uses recent data immediately while refreshing; old idle data expires', async () => {
  let now = 1000;
  let calls = 0;
  const cache = new SharedReadResource(
    async () => ++calls,
    100,
    () => now,
  );
  let leave = cache.subscribe(() => {});
  await tick();
  leave();
  now = 1050;
  assert.equal(cache.getSnapshot().data, 1);
  leave = cache.subscribe(() => {});
  assert.equal(cache.getSnapshot().data, 1);
  assert.equal(cache.getSnapshot().loading, true);
  await tick();
  assert.equal(cache.getSnapshot().data, 2);
  leave();
  now = 1200;
  assert.equal(cache.getSnapshot().data, undefined);
});

test('mutation invalidation during a read suppresses old reply and coalesces trailing refresh', async () => {
  const reads = [deferred<string>(), deferred<string>()];
  let calls = 0;
  const cache = new SharedReadResource(() => reads[calls++]!.promise);
  const leave = cache.subscribe(() => {});
  await tick();
  cache.reload();
  cache.reload();
  cache.reload();
  reads[0]!.resolve('before-mutation');
  await tick();
  assert.equal(calls, 2);
  assert.equal(cache.getSnapshot().data, undefined);
  reads[1]!.resolve('after-mutation');
  await tick();
  assert.equal(cache.getSnapshot().data, 'after-mutation');
  leave();
});

test('aborted old load cannot overwrite new mount even if its loader ignores abort', async () => {
  const reads = [deferred<string>(), deferred<string>()];
  let calls = 0;
  const cache = new SharedReadResource(() => reads[calls++]!.promise);
  const leave = cache.subscribe(() => {});
  await tick();
  leave();
  const leaveNew = cache.subscribe(() => {});
  await tick();
  reads[1]!.resolve('new');
  await tick();
  reads[0]!.resolve('old');
  await tick();
  assert.equal(cache.getSnapshot().data, 'new');
  leaveNew();
});

test('different scoped resources never share values or in-flight work', async () => {
  const active = new SharedReadResource(async () => ['active']);
  const all = new SharedReadResource(async () => ['active', 'archived']);
  const stopA = active.subscribe(() => {}),
    stopB = all.subscribe(() => {});
  await tick();
  assert.deepEqual(active.getSnapshot().data, ['active']);
  assert.deepEqual(all.getSnapshot().data, ['active', 'archived']);
  stopA();
  stopB();
});

test('network failure retains data but unauthorized response removes it', async () => {
  let error: unknown;
  const cache = new SharedReadResource(async () => {
    if (error) throw error;
    return 'owner-metadata';
  });
  const leave = cache.subscribe(() => {});
  await tick();
  error = new Error('offline');
  cache.reload();
  await tick();
  assert.equal(cache.getSnapshot().data, 'owner-metadata');
  error = { httpStatus: 403 };
  cache.reload();
  await tick();
  assert.equal(cache.getSnapshot().data, undefined);
  assert.deepEqual(cache.getSnapshot().error, { httpStatus: 403 });
  leave();
});

test('invalidating unmounted catalog clears snapshot without making an extra request', async () => {
  let calls = 0;
  const cache = new SharedReadResource(async () => ++calls);
  const leave = cache.subscribe(() => {});
  await tick();
  leave();
  cache.reload();
  await tick();
  assert.equal(calls, 1);
  assert.equal(cache.getSnapshot().data, undefined);
  const stop = cache.subscribe(() => {});
  await tick();
  assert.equal(calls, 2);
  stop();
});

test('patching a loaded resource updates listeners in place without reloading or flipping loading', async () => {
  let calls = 0;
  const cache = new SharedReadResource(async () => {
    calls++;
    return [{ id: 'a', revision: 1 }, { id: 'b', revision: 1 }];
  });
  const snapshots: Array<{ loading: boolean; revA?: number }> = [];
  const stop = cache.subscribe(() => {
    const snap = cache.getSnapshot();
    snapshots.push({ loading: snap.loading, revA: snap.data?.find((item) => item.id === 'a')?.revision });
  });
  await tick();
  assert.equal(calls, 1);
  snapshots.length = 0;

  cache.patch((list) => list.map((item) => (item.id === 'a' ? { ...item, revision: 2 } : item)));
  assert.equal(calls, 1);
  assert.deepEqual(snapshots, [{ loading: false, revA: 2 }]);
  assert.deepEqual(cache.getSnapshot().data, [{ id: 'a', revision: 2 }, { id: 'b', revision: 1 }]);

  // Returning the same reference is a no-op and does not notify listeners.
  cache.patch((list) => list);
  assert.equal(snapshots.length, 1);
  stop();
});
