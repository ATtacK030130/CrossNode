import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import type { Client, ClientChannel } from 'ssh2';
import { NodeConnections } from '../packages/coordinator/src/node-connections.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { NodeTelemetry } from '../packages/coordinator/src/node-telemetry.ts';

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture() {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  nodes.register({
    id: 'server',
    name: 'Fixture',
    host: '127.0.0.1',
    username: 'fixture',
    host_key_sha256: 'SHA256:' + 'A'.repeat(43),
    remote_root: '/fixture',
  });
  let bridge = true;
  let enabled = true;
  let stateFailure = false;
  let starts = 0;
  let prepares = 0;
  let destroyed = 0;
  let waitForState: (() => Promise<void>) | undefined;
  let prepareSignal: AbortSignal | undefined;
  const client = {
    exec(_command: string, callback: (error: Error | null, stream: ClientChannel) => void) {
      starts++;
      const channel = Object.assign(new EventEmitter(), {
        stderr: new EventEmitter(),
        close() {},
        destroy() {},
      });
      callback(null, channel as unknown as ClientChannel);
      setImmediate(() => {
        channel.emit('data', Buffer.from(JSON.stringify({
          protocol: 1,
          sampled_at: new Date().toISOString(),
          sample_interval_ms: 500,
          system: {
            platform: 'linux', architecture: 'x64', kernel_release: 'fixture',
            uptime_seconds: 100, scope: 'os_visible',
          },
          cpu: {
            model: 'Fixture CPU', logical_processors: 4, frequency_mhz: 2000,
            used_percent: 25, load_average: [1, 1, 1],
          },
          memory: null, disks: [], warnings: ['MEMORY_UNAVAILABLE'],
        })));
        channel.emit('close', 0);
      });
    },
    end() {},
    destroy() { destroyed++; },
  } as unknown as Client;
  const connections = new NodeConnections(nodes, async (method) => {
    assert.equal(method, 'service.nodes.state');
    await waitForState?.();
    if (stateFailure) throw Object.assign(new Error('Fixture state unavailable'), { code: 'EACCES' });
    return [{
      node_id: 'server', enabled, connections: bridge ? 1 : 0,
      opening: false, bridge_ids: bridge ? ['fixture-bridge'] : [],
    }];
  });
  let prepare = async (_signal?: AbortSignal) => {
    await turn();
    nodes.live.set('server', client);
  };
  nodes.ensureConnected = async (_id, signal) => {
    prepares++;
    prepareSignal = signal;
    await prepare(signal);
    return nodes.get('server');
  };
  const telemetry = new NodeTelemetry(nodes, connections);
  return {
    nodes, telemetry, client,
    setBridge(value: boolean) { bridge = value; },
    setEnabled(value: boolean) { enabled = value; },
    failState() { stateFailure = true; },
    setStateWait(value: () => Promise<void>) { waitForState = value; },
    setPrepare(value: (signal?: AbortSignal) => Promise<void>) { prepare = value; },
    stats() { return { prepares, starts, destroyed, prepareSignal }; },
    async close() {
      await telemetry.close();
      nodes.live.clear();
      db.close();
    },
  };
}

test('Bridge-only nodes prepare telemetry automatically without reporting the server disconnected', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const preparing = await f.telemetry.get('server');
  assert.equal(preparing.connected, true);
  assert.equal(preparing.sampling_connected, false);
  assert.equal(preparing.status, 'preparing');
  assert.equal(preparing.reason, 'TELEMETRY_CONNECTING');
  assert.equal(preparing.lifecycle.bridge_connected, true);
  await turn();
  const ready = await f.telemetry.get('server');
  assert.equal(ready.connected, true);
  assert.equal(ready.sampling_connected, true);
  assert.equal(ready.status, 'available');
  assert.equal(ready.snapshot?.cpu.used_percent, 25);
  assert.equal(f.stats().prepares, 1);
  assert.equal(f.stats().starts, 1);
});

test('Idle, manually stopped and unknown nodes do not trigger background SSH preparation', async (t) => {
  for (const state of ['idle', 'stopped', 'service-stopped', 'unknown'] as const) {
    const f = fixture();
    t.after(() => f.close());
    if (state === 'idle') f.setBridge(false);
    if (state === 'stopped') {
      f.nodes.disconnect('server', true);
      f.setEnabled(false);
    }
    if (state === 'service-stopped') f.setEnabled(false);
    if (state === 'unknown') f.failState();
    const result = await f.telemetry.get('server');
    const expected = state === 'service-stopped' ? 'stopped' : state;
    assert.equal(result.connected, false);
    assert.equal(result.lifecycle.state, expected);
    assert.equal(result.sampling_connected, false);
    assert.equal(result.status, expected === 'idle' ? 'disconnected' : expected === 'stopped' ? 'paused' : 'unavailable');
    if (expected === 'stopped') assert.equal(result.reason, 'NODE_STOPPED');
    if (state === 'unknown') assert.equal(result.reason, 'NODE_STATE_UNKNOWN');
    await turn();
    assert.equal(f.stats().prepares, 0);
    assert.equal(f.stats().starts, 0);
  }
});

test('Failed preparation preserves bridge health, reports a safe cause and backs off repeated polls', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = fixture();
  t.after(() => f.close());
  f.setPrepare(async () => {
    throw Object.assign(new Error('Private diagnostic must not cross API'), { code: 'SSH_TIMEOUT' });
  });
  await f.telemetry.get('server');
  await turn();
  const failed = await f.telemetry.get('server');
  assert.equal(failed.connected, true);
  assert.equal(failed.sampling_connected, false);
  assert.equal(failed.status, 'unavailable');
  assert.equal(failed.reason, 'SSH_TIMEOUT');
  assert.equal(failed.lifecycle.bridge_connected, true);
  assert.equal(failed.next_sample_after_ms, 5000);
  assert.ok(!JSON.stringify(failed).includes('Private diagnostic'));
  t.mock.timers.tick(4999);
  await Promise.all(Array.from({ length: 5 }, () => f.telemetry.get('server')));
  assert.equal(f.stats().prepares, 1);
  t.mock.timers.tick(2);
  assert.equal((await f.telemetry.get('server')).status, 'preparing');
  await turn();
  assert.equal((await f.telemetry.get('server')).next_sample_after_ms, 10000);
  assert.equal(f.stats().prepares, 2);
  assert.equal(f.stats().starts, 0);
  let previousDelay = 10000;
  for (const delay of [20000, 40000, 60000, 60000]) {
    t.mock.timers.tick(previousDelay + 1);
    assert.equal((await f.telemetry.get('server')).status, 'preparing');
    await turn();
    assert.equal((await f.telemetry.get('server')).next_sample_after_ms, delay);
    previousDelay = delay;
  }
  assert.equal(f.stats().prepares, 6);
});

test('Concurrent bridge-only reads share one preparation and then one sampling operation', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  let finish!: () => void;
  f.setPrepare(() => new Promise<void>((resolve) => { finish = resolve; }));
  const preparing = await Promise.all(Array.from({ length: 8 }, () => f.telemetry.get('server')));
  assert.ok(preparing.every((result) => result.connected && result.status === 'preparing'));
  assert.equal(f.stats().prepares, 1);
  const before = await f.telemetry.getHistory('server');
  assert.equal(before.connected, true);
  assert.equal(before.sampling_connected, false);
  assert.equal(before.items.length, 0);
  assert.equal(f.stats().prepares, 1);
  f.nodes.live.set('server', f.client);
  finish();
  await turn();
  const reports = await Promise.all(Array.from({ length: 5 }, () => f.telemetry.get('server')));
  assert.ok(reports.every((result) => result.status === 'available'));
  assert.equal(f.stats().starts, 1);
});

test('History alone does not create task SSH or sampling operations for a bridge-only node', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const result = await f.telemetry.getHistory('server', 7, 20, 'old-epoch');
  assert.equal(result.connected, true);
  assert.equal(result.sampling_connected, false);
  assert.equal(result.reset, true);
  assert.equal(result.next_cursor, 0);
  assert.equal(result.items.length, 0);
  await turn();
  assert.equal(f.stats().prepares, 0);
  assert.equal(f.stats().starts, 0);
});

test('Manual stop invalidates a pending preparation and prevents polling from reconnecting it', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.setPrepare((signal) => new Promise<void>((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })), { once: true });
  }));
  assert.equal((await f.telemetry.get('server')).status, 'preparing');
  f.nodes.disconnect('server', true);
  f.setEnabled(false);
  f.telemetry.invalidate('server');
  await turn();
  assert.equal(f.stats().prepareSignal?.aborted, true);
  const stopped = await f.telemetry.get('server');
  assert.equal(stopped.status, 'paused');
  assert.equal(stopped.reason, 'NODE_STOPPED');
  assert.equal(stopped.connected, false);
  assert.equal(f.stats().prepares, 1);
  assert.equal(f.stats().starts, 0);
});

test('Shutdown cancels preparation waiting without destroying shared SSH or launching a collector', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.setPrepare((signal) => new Promise<void>((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })), { once: true });
  }));
  await f.telemetry.get('server');
  await f.telemetry.close();
  await turn();
  assert.equal(f.stats().prepareSignal?.aborted, true);
  assert.equal(f.stats().starts, 0);
  assert.equal(f.stats().destroyed, 0);
  await assert.rejects(f.telemetry.get('server'), { code: 'BUSY' });
});

test('Shutdown during an awaited aggregate-state query cannot start preparation after close', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  f.setStateWait(() => new Promise<void>((resolve) => {
    release = resolve;
    entered();
  }));
  const pending = f.telemetry.get('server');
  await started;
  await f.telemetry.close();
  release();
  const result = await pending;
  assert.equal(result.reason, 'BACKEND_CLOSING');
  await turn();
  assert.equal(f.stats().prepares, 0);
  assert.equal(f.stats().starts, 0);
});

test('Manual stop while aggregate state is being read wins over an earlier connected snapshot', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  f.setStateWait(() => new Promise<void>((resolve) => {
    release = resolve;
    entered();
  }));
  const pending = f.telemetry.get('server');
  await started;
  f.nodes.disconnect('server', true);
  f.setEnabled(false);
  release();
  const result = await pending;
  assert.equal(result.status, 'paused');
  assert.equal(result.reason, 'NODE_STOPPED');
  assert.equal(result.connected, false);
  await turn();
  assert.equal(f.stats().prepares, 0);
  assert.equal(f.stats().starts, 0);
});

test('Authentication and host identity failures require explicit reconnect instead of retrying saved credentials', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const code of ['SSH_AUTH_FAILED', 'SSH_HOST_KEY_MISMATCH'] as const) {
    const f = fixture();
    t.after(() => f.close());
    f.setPrepare(async () => { throw Object.assign(new Error('Private reason'), { code }); });
    await f.telemetry.get('server');
    await turn();
    const failed = await f.telemetry.get('server');
    assert.equal(failed.reason, code);
    assert.equal(failed.retry_requires_reconnect, true);
    assert.equal(failed.connected, true);
    t.mock.timers.tick(3600000);
    const later = await f.telemetry.get('server');
    assert.equal(later.reason, code);
    assert.equal(later.retry_requires_reconnect, true);
    assert.equal(f.stats().prepares, 1);
    f.nodes.live.set('server', f.client);
    f.telemetry.invalidate('server');
    const reconnected = await f.telemetry.get('server');
    assert.equal(reconnected.status, 'available');
    assert.equal(reconnected.retry_requires_reconnect, false);
  }
});

test('Missing saved authentication has a specific safe reason and no misleading automatic retry countdown', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = fixture();
  t.after(() => f.close());
  f.setPrepare(async () => {
    throw Object.assign(new Error('Private credentials diagnostic'), { code: 'AUTH_REQUIRED' });
  });
  await f.telemetry.get('server');
  await turn();
  const failed = await f.telemetry.get('server');
  assert.equal(failed.reason, 'SSH_AUTH_REQUIRED');
  assert.equal(failed.status, 'unavailable');
  assert.equal(failed.connected, true);
  assert.equal(failed.sampling_connected, false);
  assert.equal(failed.retry_requires_reconnect, true);
  assert.equal(failed.next_sample_after_ms, 0);
  assert.ok(!JSON.stringify(failed).includes('Private credentials diagnostic'));
  t.mock.timers.tick(3600000);
  const later = await f.telemetry.get('server');
  assert.equal(later.reason, 'SSH_AUTH_REQUIRED');
  assert.equal(later.next_sample_after_ms, 0);
  assert.equal(f.stats().prepares, 1);
});

test('A known local manual stop remains authoritative when the bridge service state is unknown', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.nodes.disconnect('server', true);
  f.failState();
  const report = await f.telemetry.get('server');
  assert.equal(report.connected, false);
  assert.equal(report.lifecycle.state, 'stopped');
  assert.equal(report.status, 'paused');
  assert.equal(report.reason, 'NODE_STOPPED');
  assert.equal(f.stats().prepares, 0);
});

test('Unknown node IDs preserve NOT_FOUND for telemetry and history', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  await assert.rejects(f.telemetry.get('missing'), { code: 'NOT_FOUND' });
  await assert.rejects(f.telemetry.getHistory('missing'), { code: 'NOT_FOUND' });
  assert.equal(f.stats().prepares, 0);
});

test('Shutdown does not wait for a shared automatic-connect gate and its late release cannot start SSH', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.nodes.ensureConnected = Nodes.prototype.ensureConnected;
  let connectCalls = 0;
  f.nodes.connect = async (id) => {
    connectCalls++;
    return f.nodes.get(id);
  };
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  f.nodes.beforeAutomaticConnect = () => new Promise<void>((resolve) => {
    release = resolve;
    entered();
  });
  await f.telemetry.get('server');
  await started;
  const closing = f.telemetry.close();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promptly = await Promise.race([
    closing.then(() => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 500); }),
  ]);
  clearTimeout(timer);
  release();
  await closing;
  await turn();
  assert.equal(promptly, true);
  assert.equal(connectCalls, 0);
  assert.equal(f.stats().starts, 0);
});
