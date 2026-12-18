import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeBrowserRuntime } from '../packages/coordinator/src/native-browser-runtime.ts';
import { NativeDesktopTransport, type NativeWireEnvelope } from '../packages/coordinator/src/native-desktop-transport.ts';

test('desktop must confirm the exact retired profile before forgetting its cleanup', async () => {
  const slot = 'a'.repeat(32);
  let result: Record<string, unknown> = {};
  const bridge = new NativeDesktopTransport({ send(request) {
    assert.equal(request.method, 'native.clearProfile');
    assert.deepEqual(request.params, { owner_profile: slot });
    bridge.receive({ native_browser: 1, type: 'response', id: request.id, ok: true, result });
  }});
  const runtime = new NativeBrowserRuntime(bridge);
  bridge.receive({ native_browser: 1, type: 'event', event: 'ready', params: { protocol: 1 } });
  assert.equal(runtime.ownerProfiles, false);
  bridge.receive({ native_browser: 1, type: 'event', event: 'ready', params: { protocol: 1, owner_profiles: true } });
  assert.equal(runtime.ownerProfiles, true);
  await assert.rejects(runtime.clearProfile(slot), { code: 'BROWSER_PROFILE_CLEAR_FAILED' });
  result = { cleared: true, owner_profile: 'b'.repeat(32) };
  await assert.rejects(runtime.clearProfile(slot), { code: 'BROWSER_PROFILE_CLEAR_FAILED' });
  result = { cleared: true, owner_profile: slot };
  await runtime.clearProfile(slot);
  bridge.dispose();
  assert.equal(runtime.ownerProfiles, false);
});

test('native browser backpressure rejects pending work once without replaying commands', async () => {
  const sent: NativeWireEnvelope[] = [];
  const bridge = new NativeDesktopTransport({ send: value => { sent.push(value); } });
  const notifications: string[] = [];
  bridge.subscribe(event => notifications.push(event.event));
  bridge.receive({ native_browser: 1, type: 'event', event: 'ready', params: { protocol: 1 } });
  const first = assert.rejects(bridge.request('native.cdp', { method: 'Page.navigate' }), {
    code: 'NATIVE_BROWSER_UNAVAILABLE', message: 'Buffered native browser events exceeded capacity.',
  });
  const second = assert.rejects(bridge.request('native.lease', { browser_id: 'test' }), { code: 'NATIVE_BROWSER_UNAVAILABLE' });
  const frame = { native_browser: 1, type: 'event', event: 'disconnected', params: { reason: 'Buffered native browser events exceeded capacity.' } };
  assert.equal(bridge.receive(frame), true);
  assert.equal(bridge.receive(frame), true);
  // An in-flight response cannot convert an unconfirmed operation into success.
  bridge.receive({ native_browser: 1, type: 'response', id: sent[0].id, ok: true, result: {} });
  await Promise.all([first, second]);
  await assert.rejects(bridge.request('native.cdp', {}), { code: 'NATIVE_BROWSER_UNAVAILABLE' });
  assert.equal(sent.length, 2);
  assert.deepEqual(notifications, ['ready', 'disconnected']);
});

test('transport disconnect also rejects readiness instead of waiting for timeout', async () => {
  const bridge = new NativeDesktopTransport({ send() {} });
  const waiting = assert.rejects(bridge.waitReady(), { code: 'NATIVE_BROWSER_UNAVAILABLE' });
  assert.equal(bridge.receive({ native_browser: 1, type: 'event', event: 'disconnected' }), true);
  await waiting;
  await assert.rejects(bridge.waitReady(), { code: 'NATIVE_BROWSER_UNAVAILABLE' });
});
