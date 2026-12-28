import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RuntimeControlInbox, controlFilename, runtimeControlRequest } from '../packages/agent-host/src/runtime-control.ts';
import { RuntimeInterruptInbox, runtimeInterruptFilename } from '../packages/agent-host/src/runtime-interrupt.ts';
import { CONTROL_TTL_MAX_MS, controlExpiry, localControlDeadline } from '../packages/agent-host/src/runtime-control-deadline.ts';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';

const HOUR = 3_600_000, lease = 'a'.repeat(48);
async function until(check: () => boolean) {
  const end = Date.now() + 4000;
  while (!check()) { if (Date.now() > end) throw Error('Timed out waiting for fixture'); await delay(5); }
}
async function temporary(t: TestContext, close: () => Promise<void> | void) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-clock-skew-'));
  t.after(async () => {
    await close(); await delay(20);
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-clock-skew-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  return directory;
}
/** Publish like the transport: complete bytes first, rename last. `age` backdates the file. */
async function publish(file: string, request: unknown, age = 0) {
  await fs.writeFile(file + '.pending', JSON.stringify(request), { mode: 0o600 });
  if (age) { const at = new Date(Date.now() - age); await fs.utimes(file + '.pending', at, at); }
  await fs.rename(file + '.pending', file);
}
async function controlFixture(t: TestContext) {
  const frames: any[] = [], calls: string[] = [], deadlines: number[] = [];
  const turn = new AbortController();
  let inbox: RuntimeControlInbox;
  const directory = await temporary(t, () => inbox.close());
  inbox = new RuntimeControlInbox({
    directory, lease, intervalMs: 5, emit: value => frames.push(value),
    target: () => ({ id: 'turn', signal: turn.signal, capability: { supported: true },
      interject: async input => { calls.push(input.text); return { status: 'accepted', delivery: 'current_turn' }; } }),
    nativeMetadata: async request => {
      deadlines.push(request.expires_at - Date.now());
      return { native_session_id: 'native', source: 'resident_initialize', account: { subscriptionType: 'max' } };
    },
  });
  inbox.start();
  let sequence = 0;
  const send = async (id: string, fields: Record<string, unknown>, age = 0) => {
    await publish(path.join(directory, controlFilename(lease, id)),
      { lease, session_id: 'turn', id, sequence: ++sequence, ...fields }, age);
    await until(() => frames.some(frame => frame.id === id));
    return frames.find(frame => frame.id === id);
  };
  return { send, calls, deadlines };
}
const title = { action: 'native_metadata_title', text: '', expected_native_session_id: 'native' };

for (const [name, skew] of [['behind', -HOUR], ['ahead', HOUR], ['5.8 seconds behind', -5800]] as const)
  test('worker honours the remaining lifetime when the Host clock is ' + name, async t => {
    const f = await controlFixture(t), expires_at = Date.now() + skew + 5000;
    const metadata = await f.send('title', { ...title, expires_at, ttl_ms: 5000 });
    assert.equal(metadata.metadata?.native_session_id, 'native');
    assert.ok(f.deadlines[0] > 0 && f.deadlines[0] <= 5000, 'callbacks see a deadline in the worker clock');
    const steer = await f.send('steer', { text: 'hello', expires_at, ttl_ms: 5000 });
    assert.equal(steer.result.status, 'accepted');
    assert.deepEqual(f.calls, ['hello']);
  });

test('a request that outlived its lifetime in the inbox still expires, whatever the Host clock says', async t => {
  const f = await controlFixture(t);
  const steer = await f.send('steer', { text: 'late', expires_at: Date.now() + HOUR, ttl_ms: 5000 }, 6000);
  assert.equal(steer.result.reason, 'CONTROL_EXPIRED');
  const metadata = await f.send('title', { ...title, expires_at: Date.now() + HOUR, ttl_ms: 5000 }, 6000);
  assert.equal(metadata.metadata, null);
  assert.deepEqual(f.calls, []);
});

test('requests from an older Host keep the absolute deadline', async t => {
  const f = await controlFixture(t);
  assert.equal((await f.send('old', { text: 'late', expires_at: Date.now() - 1 })).result.reason, 'CONTROL_EXPIRED');
  assert.equal((await f.send('fresh', { text: 'ok', expires_at: Date.now() + 5000 })).result.status, 'accepted');
  assert.deepEqual(f.calls, ['ok']);
});

test('native stop uses the remaining lifetime and still rejects a stale request', async t => {
  const frames: any[] = [], stops: string[] = [];
  let inbox: RuntimeInterruptInbox;
  const directory = await temporary(t, () => inbox.close());
  inbox = new RuntimeInterruptInbox({ directory, lease, emit: frame => frames.push(frame),
    interrupt: async request => { stops.push(request.id); return { status: 'stopped', reusable: true }; } });
  inbox.start();
  const send = async (id: string, expires_at: number, age = 0) => {
    await publish(path.join(directory, runtimeInterruptFilename(lease)),
      { version: 1, action: 'interrupt', lease, session_id: 'turn-' + id, id, expires_at, ttl_ms: 12000 }, age);
    await until(() => frames.some(frame => frame.id === id));
    return frames.find(frame => frame.id === id).result;
  };
  assert.equal((await send('stale', Date.now() + HOUR, 13000)).reason, 'CONTROL_EXPIRED');
  assert.equal((await send('behind', Date.now() - HOUR)).status, 'stopped');
  assert.equal((await send('ahead', Date.now() + HOUR)).status, 'stopped');
  assert.deepEqual(stops, ['behind', 'ahead']);
});

test('deadline helpers deduct queue time, stay in bounds and never extend a lifetime', () => {
  assert.deepEqual(controlExpiry(10_000, true, 7_000), { expires_at: 10_000, ttl_ms: 3_000 });
  assert.deepEqual(controlExpiry(10_000, true, 11_000), { expires_at: 10_000, ttl_ms: 1 });
  assert.equal(controlExpiry(HOUR, true, 0).ttl_ms, CONTROL_TTL_MAX_MS);
  for (const unsupported of [false, undefined])
    assert.deepEqual(controlExpiry(10_000, unsupported, 7_000), { expires_at: 10_000 });
  assert.deepEqual(localControlDeadline({ expires_at: 1, ttl_ms: 5_000 }, 1_000, 2_000), { expires_at: 6_000 });
  assert.deepEqual(localControlDeadline({ expires_at: 1, ttl_ms: 5_000 }, 9_000, 2_000), { expires_at: 7_000 });
  assert.deepEqual(localControlDeadline({ expires_at: 1 }, 1_000, 2_000), { expires_at: 1 });
  const request = { lease, session_id: 'turn', id: 'a', text: 'x', expires_at: 1, sequence: 1 };
  for (const ttl_ms of [0, -1, 1.5, CONTROL_TTL_MAX_MS + 1])
    assert.equal(runtimeControlRequest.safeParse({ ...request, ttl_ms }).success, false);
});

for (const supported of [true, false])
  test('Host ' + (supported ? 'sends the remaining lifetime to a worker that announced it' : 'keeps the old format for an older strict worker'), async () => {
    const pool = new ConversationRuntimes({} as any) as any, writes: any[] = [];
    const entry: any = {
      key: 'chat', lease, alive: true, preparing: false, provider: 'claude', node: 'local', nodeBinding: null, idleAt: 0,
      lastSessionId: 'turn', completedNativeId: 'native', readyResolve() {}, readyReject() {},
      transport: { remove: async () => {}, write: async (_name: string, bytes: string, _atomic: boolean, before?: () => void) => {
        before?.(); writes.push(JSON.parse(bytes));
      } },
    };
    pool.entries.set('chat', entry);
    const receive = pool.receiver(entry);
    const frame = (value: unknown) => receive('stdout', Buffer.from(JSON.stringify(value) + '\n'));
    frame({ type: 'crossnode.runtime.ready', protocol_version: 3, control_lease: lease, native_metadata: true,
      native_mcp: true, native_interrupt: true, ...(supported ? { control_ttl: true } : {}) });
    const stop = new AbortController();
    const metadata = pool.readNativeMetadata('chat', 'turn', 'native', true, stop.signal);
    await until(() => writes.length === 1);
    stop.abort(); await metadata;
    entry.active = { id: 'turn', signal: new AbortController().signal, nativeInputId: 'input' };
    entry.controlCapability = { sessionId: 'turn', value: { supported: true } };
    const steer = pool.interject('chat', 'turn', { id: 'steer', text: 'hello' });
    await until(() => writes.length === 2);
    frame({ type: 'crossnode.runtime.control_receipt', lease, session_id: 'turn', id: 'steer', result: { status: 'accepted', delivery: 'current_turn' } });
    assert.equal((await steer).status, 'accepted');
    const interrupted = pool.interruptSession('turn');
    await until(() => writes.length === 3);
    entry.interrupt.finish(false); await interrupted;
    assert.deepEqual(writes.map(write => write.action), ['native_metadata_title', undefined, 'interrupt']);
    for (const [index, limit] of [5000, 15000, 12000].entries()) {
      const write = writes[index];
      assert.ok(write.expires_at > Date.now() - 5000);
      if (supported) assert.ok(write.ttl_ms > limit - 2000 && write.ttl_ms <= limit, String(write.ttl_ms));
      else assert.equal('ttl_ms' in write, false);
    }
  });
