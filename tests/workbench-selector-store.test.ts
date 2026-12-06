import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bumpProjectSignal,
  bumpSystemSignal,
  createStore,
  setLastProjectKindSignal,
  shallowEqual,
  workbenchLiveStore,
} from '../packages/workbench/src/lib-store.ts';

test('shallowEqual compares primitives, arrays, and plain records accurately', () => {
  assert.equal(shallowEqual(1, 1), true);
  assert.equal(shallowEqual(NaN, NaN), true);
  assert.equal(shallowEqual(1, 2), false);
  assert.equal(shallowEqual([1, 'a'], [1, 'a']), true);
  assert.equal(shallowEqual([1, 'a'], [1, 'b']), false);
  assert.equal(shallowEqual([1], [1, 2]), false);
  assert.equal(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'x' }), true);
  assert.equal(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'y' }), false);
  assert.equal(shallowEqual({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(shallowEqual(null, {}), false);
});

test('createStore skips listener notification on Object.is no-op writes', () => {
  const store = createStore({ count: 0 });
  let notifications = 0;
  const unsubscribe = store.subscribe(() => {
    notifications += 1;
  });
  const same = store.get();
  store.set(same);
  assert.equal(notifications, 0);
  store.update((cur) => ({ count: cur.count + 1 }));
  assert.equal(notifications, 1);
  assert.equal(store.get().count, 1);
  unsubscribe();
  store.update((cur) => ({ count: cur.count + 1 }));
  assert.equal(notifications, 1);
});

test('workbenchLiveStore isolates per-project SSE ticks and tracks system/kind signals', () => {
  const before = workbenchLiveStore.get();
  const projABefore = before.projectTicks['proj-a'] ?? 0;
  const projBBefore = before.projectTicks['proj-b'] ?? 0;
  const globalBefore = before.globalProjectTick;
  const sysBefore = before.systemTick;

  bumpProjectSignal('proj-b', 'operation.updated');
  const afterB = workbenchLiveStore.get();
  assert.equal(afterB.projectTicks['proj-b'], projBBefore + 1);
  assert.equal(afterB.projectTicks['proj-a'] ?? 0, projABefore, 'proj-a selector snapshot must stay unchanged');
  assert.equal(afterB.globalProjectTick, globalBefore + 1);
  assert.equal(afterB.lastProjectKind, 'operation.updated');
  assert.equal(afterB.systemTick, sysBefore);

  bumpSystemSignal();
  const afterSys = workbenchLiveStore.get();
  assert.equal(afterSys.systemTick, sysBefore + 1);
  assert.equal(afterSys.projectTicks['proj-b'], projBBefore + 1);

  setLastProjectKindSignal('stream.reset');
  assert.equal(workbenchLiveStore.get().lastProjectKind, 'stream.reset');

  let notifies = 0;
  const unsub = workbenchLiveStore.subscribe(() => {
    notifies += 1;
  });
  setLastProjectKindSignal('stream.reset');
  assert.equal(notifies, 0, 'setting identical lastProjectKind must not emit listener updates');
  unsub();
});
