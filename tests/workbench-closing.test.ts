import { test } from 'node:test';
import assert from 'node:assert/strict';

test('lib-closing tracks closing state idempotently across listeners and window events', async (t) => {
  const previousWindow = (globalThis as { window?: unknown }).window;
  const target = new EventTarget();
  (globalThis as { window?: unknown }).window = target;
  t.after(() => {
    delete (globalThis as { __crossnodeClosing?: boolean }).__crossnodeClosing;
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = previousWindow;
  });

  const mod = await import('../packages/workbench/src/lib-closing.ts?test=' + Math.random());
  mod.resetAppClosingForTest();
  assert.equal(mod.isAppClosing(), false);

  let notified = 0;
  const unsubscribe = mod.onAppClosing(() => { notified += 1; });
  mod.markAppClosing();
  mod.markAppClosing();
  assert.equal(mod.isAppClosing(), true);
  assert.equal((globalThis as { __crossnodeClosing?: boolean }).__crossnodeClosing, true);
  assert.equal(notified, 1);
  unsubscribe();

  let lateNotified = 0;
  mod.onAppClosing(() => { lateNotified += 1; });
  assert.equal(lateNotified, 1);

  mod.resetAppClosingForTest();
  assert.equal(mod.isAppClosing(), false);
  target.dispatchEvent(new Event('crossnode:closing'));
  assert.equal(mod.isAppClosing(), true);

  mod.resetAppClosingForTest();
  assert.equal(mod.isAppClosing(), false);
  target.dispatchEvent(new Event('pagehide'));
  assert.equal(mod.isAppClosing(), true);
});
