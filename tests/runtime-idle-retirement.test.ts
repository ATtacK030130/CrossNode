import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RuntimeIdleRetirementInbox, requestRuntimeIdleStop, runtimeIdleRetirementFilename } from '../packages/agent-host/src/runtime-idle-retirement.ts';
import { ElicitationCompletions } from '../packages/contracts/src/elicitation-completion.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-idle-stop-'));
  await fs.chmod(directory, 0o700);
  const lease = 'a'.repeat(48), expected = { session_id: 'turn', native_session_id: 'native' };
  let inbox: RuntimeIdleRetirementInbox | undefined;
  t.after(async () => {
    inbox?.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    await fs.rm(directory, { recursive: true });
  });
  return { directory, lease, expected,
    async open(canStop: Parameters<typeof RuntimeIdleRetirementInbox.open>[2], stop: () => void) {
      inbox = await RuntimeIdleRetirementInbox.open(directory, lease, canStop, stop); return inbox;
    }, request: (identity = expected) => requestRuntimeIdleStop(directory, lease, identity) };
}

test('owned idle stop fences input synchronously before acknowledging and does not imply process absence', async t => {
  const f = await fixture(t); let fenced = false, stopCalls = 0;
  await f.open(expected => {
    assert.deepEqual(expected.session_id, f.expected.session_id);
    queueMicrotask(() => assert.equal(fenced, true, 'new input must see the stop fence'));
    return true;
  }, () => { fenced = true; stopCalls++; });
  assert.deepEqual(await f.request(), { status: 'stopped' });
  assert.equal(stopCalls, 1);
});

test('busy or changed native identity is rejected without cancelling the task', async t => {
  const f = await fixture(t); let busy = true, stopped = 0;
  await f.open(expected => !busy && expected.session_id === 'turn' && expected.native_session_id === 'native', () => stopped++);
  assert.deepEqual(await f.request(), { status: 'busy' });
  busy = false;
  assert.deepEqual(await f.request({ session_id: 'next-turn', native_session_id: 'native' }), { status: 'busy' });
  assert.deepEqual(await f.request({ session_id: 'turn', native_session_id: 'another-native' }), { status: 'busy' });
  assert.equal(stopped, 0);
  assert.deepEqual(await f.request(), { status: 'stopped' });
});

test('an unsupported old worker produces unknown and no kill fallback', async t => {
  const f = await fixture(t);
  const result = await requestRuntimeIdleStop(f.directory, f.lease, f.expected, AbortSignal.timeout(75));
  assert.deepEqual(result, { status: 'unknown' });
  await assert.rejects(fs.access(path.join(f.directory, runtimeIdleRetirementFilename(f.lease) + '.receipt')));
});

test('expired, malformed or wrong-lease requests do not invoke the idle predicate', async t => {
  const f = await fixture(t); let checked = 0, stopped = 0;
  const file = path.join(f.directory, runtimeIdleRetirementFilename(f.lease));
  for (const record of [
    { version: 1, action: 'close_if_idle', lease: f.lease, id: 'c'.repeat(32), ...f.expected, expires_at: Date.now() - 1 },
    { version: 1, action: 'close_if_idle', lease: 'b'.repeat(48), id: 'd'.repeat(32), ...f.expected, expires_at: Date.now() + 5000 },
    { action: 'close_if_idle', lease: f.lease },
  ]) {
    await fs.writeFile(file, JSON.stringify(record), { mode: 0o600 });
    const inbox = await f.open(() => { checked++; return true; }, () => stopped++);
    inbox.close();
  }
  assert.equal(checked, 0); assert.equal(stopped, 0);
});

test('URL completion is pending only between accepted answer and actual completion', () => {
  const registry = new ElicitationCompletions();
  const accepted = registry.register('accepted')!;
  assert.equal(registry.pending, false);
  accepted.answer('accept'); assert.equal(registry.pending, true);
  registry.complete('accepted'); assert.equal(registry.pending, false);
  registry.register('declined')!.answer('decline'); assert.equal(registry.pending, false);
  registry.register('cancelled')!.answer('cancel'); assert.equal(registry.pending, false);
  const early = registry.register('early')!; registry.complete('early'); early.answer('accept');
  assert.equal(registry.pending, false);
});
