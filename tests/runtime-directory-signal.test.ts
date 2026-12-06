import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RuntimeDirectorySignal } from '../packages/agent-host/src/runtime-directory-signal.ts';

test('runtime file notifications survive reader work before wait and wake pending readers', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'runtime-directory-signal-'));
  const signal = new RuntimeDirectorySignal(directory, ['command.json']);
  t.after(async () => { signal.close(); await fs.rm(directory, { recursive: true }); });
  const before = signal.revision;
  await fs.writeFile(path.join(directory, 'command.json'), '{}');
  for (let n = 0; n < 100 && signal.revision === before; ++n) await delay(5);
  assert.ok(signal.revision > before);
  const alreadyChanged = await Promise.race([signal.wait(before).then(() => 'change'), delay(200).then(() => 'timeout')]);
  assert.equal(alreadyChanged, 'change', 'a change during read must not wait for the polling fallback');
  const pending = signal.wait(signal.revision);
  await fs.writeFile(path.join(directory, 'command.json.tmp'), '{"next":true}');
  await fs.rename(path.join(directory, 'command.json.tmp'), path.join(directory, 'command.json'));
  assert.equal(await Promise.race([pending.then(() => 'change'), delay(500).then(() => 'timeout')]), 'change');
});

test('runtime file wait has prompt cancellation and bounded fallback when notifications are unavailable', async t => {
  const signal = new RuntimeDirectorySignal(path.join(os.tmpdir(), 'absent-runtime-' + crypto.randomUUID()), ['command.json']);
  t.after(() => signal.close());
  const controller = new AbortController();
  const pending = signal.wait(signal.revision, controller.signal);
  controller.abort();
  assert.equal(await Promise.race([pending.then(() => 'aborted'), delay(200).then(() => 'timeout')]), 'aborted');
  assert.equal(await Promise.race([signal.wait(signal.revision).then(() => 'fallback'), delay(1500).then(() => 'timeout')]), 'fallback');
});
