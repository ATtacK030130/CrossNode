import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notifyNative } from '../packages/workbench/src/lib-native.ts';

/** Runs one notification against a fake desktop shell and returns the native commands it called. */
async function commandsFor(platform: string, answer: (command: string) => Promise<unknown>) {
  const calls: { command: string; args: unknown }[] = [];
  const scope = globalThis as unknown as { window?: unknown };
  const previous = scope.window;
  scope.window = {
    navigator: { platform },
    __TAURI_INTERNALS__: {
      invoke(command: string, args: unknown) {
        calls.push({ command, args });
        return answer(command);
      },
    },
  };
  try {
    notifyNative('Crossnode', '2 unread');
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    scope.window = previous;
  }
  return calls;
}

const direct = { command: 'macos_notify', args: { title: 'Crossnode', body: '2 unread' } };
const legacy = {
  command: 'plugin:notification|notify',
  args: { options: { title: 'Crossnode', body: '2 unread' } },
};

test('macOS does not notify a second time once the system or the user has answered', async () => {
  for (const outcome of ['accepted', 'declined', 'awaiting_permission'])
    assert.deepEqual(await commandsFor('MacIntel', async () => outcome), [direct], outcome);
});

test('macOS falls back when the system fails or an older shell lacks the command', async () => {
  const calls = await commandsFor('MacIntel', async (command) => {
    if (command === 'macos_notify') throw { code: 'NOTIFICATION_UNAVAILABLE', message: 'UNErrorDomain:1' };
  });
  assert.deepEqual(calls, [direct, legacy]);
});

test('Windows and Linux never call the macOS command', async () => {
  for (const platform of ['Win32', 'Linux x86_64'])
    assert.deepEqual(await commandsFor(platform, async () => null), [legacy], platform);
});
