import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import type { Client, ClientChannel } from 'ssh2';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import {
  NodeTelemetry,
  nodeTelemetrySnapshotSchema,
} from '../packages/coordinator/src/node-telemetry.ts';
import {
  linuxMemory,
  linuxMounts,
  cpuDelta,
  collectNodeTelemetry,
  osMemory,
  windowsMounts,
} from '../packages/agent-host/src/node-telemetry.ts';
import os from 'node:os';

test('Linux memory uses MemAvailable and separates swap from RAM', () => {
  const m = linuxMemory(
    'MemTotal: 1000 kB\nMemFree: 50 kB\nMemAvailable: 400 kB\nCached: 500 kB\nSwapTotal: 200 kB\nSwapFree: 150 kB\n',
  );
  assert.equal(m?.used_bytes, 600 * 1024);
  assert.equal(m?.used_percent, 60);
  assert.equal(m?.available_estimated, false);
  assert.equal(m?.swap.used_percent, 25);
  assert.equal(linuxMemory(''), null);
  assert.equal(
    linuxMemory('MemTotal: 1000 kB\nMemFree: 50 kB\nCached: 100 kB\n')?.available_estimated,
    true,
  );
});
test('Mount inventory decodes paths, excludes pseudo filesystems, deduplicates bind mounts', () => {
  const mounts = linuxMounts(
    '1 0 8:1 / / rw - ext4 /dev/sda1 rw\n2 1 0:2 / /proc rw - proc proc rw\n3 1 8:1 / /same rw - ext4 /dev/sda1 rw\n4 1 8:2 / /data\\040disk rw - xfs /dev/sda2 rw\n5 1 8:1 /etc/name /etc/name rw - ext4 /dev/sda1 rw\n6 1 0:6 / /sys/fs/bpf rw - bpf bpf rw\n7 1 0:7 / /sys/kernel/config rw - configfs configfs rw',
  );
  assert.deepEqual(
    mounts.map((m) => m.mount),
    ['/', '/data disk'],
  );
});
test('CPU percentage is a bounded interval delta and never a cumulative load average', () => {
  const cpu = (user: number, idle: number) => [
    { model: 'Fixture', speed: 2000, times: { user, idle, nice: 0, sys: 0, irq: 0 } },
  ];
  assert.equal(cpuDelta(cpu(100, 100), cpu(120, 180)), 20);
  assert.equal(cpuDelta(cpu(100, 100), cpu(10, 10)), null);
  assert.equal(cpuDelta(cpu(100, 100), cpu(100, 100)), null);
});
test('Windows memory and fixed-volume parsing retain honest unavailable states', () => {
  assert.equal(osMemory(0, 0), null);
  assert.deepEqual(osMemory(1000, 400), { total_bytes: 1000, available_bytes: 400, used_bytes: 600,
    used_percent: 60, available_estimated: false, source: 'os_memory', swap: null });
  assert.deepEqual(windowsMounts('[{"DeviceID":"c:","FileSystem":"NTFS"},{"DeviceID":"C:"},{"DeviceID":"/network"}]'),
    [{ mount: 'C:/', device: 'C:', filesystem: 'NTFS' }]);
  assert.deepEqual(windowsMounts('invalid'), []);
  assert.deepEqual(windowsMounts('{"DeviceID":"D:","FileSystem":"NTFS","Size":"1000","FreeSpace":"400"}'),
    [{ mount: 'D:/', device: 'D:', filesystem: 'NTFS', capacity: { total: 1000, free: 400 } }]);
});
test('Windows collector reports real memory and fixed-volume capacity', { skip: process.platform !== 'win32', timeout: 8000 }, async () => {
  const snapshot = nodeTelemetrySnapshotSchema.parse(await collectNodeTelemetry(100));
  assert.equal(snapshot.memory?.source, 'os_memory');
  assert.equal(snapshot.memory?.total_bytes, os.totalmem());
  assert.equal(snapshot.memory?.swap, null);
  assert.ok(snapshot.warnings.includes('SWAP_UNAVAILABLE'));
  assert.ok(snapshot.disks.some(disk => disk.mount.toUpperCase() === 'C:/' && disk.status === 'available' && (disk.total_bytes ?? 0) > 0));
});
test('Read-only collector produces a schema-valid OS snapshot without project input', async () => {
  const snapshot = nodeTelemetrySnapshotSchema.parse(await collectNodeTelemetry(100));
  assert.equal(snapshot.system.scope, 'os_visible');
  assert.ok(snapshot.sample_interval_ms >= 90);
  assert.ok(snapshot.cpu.logical_processors > 0);
  await assert.rejects(collectNodeTelemetry(0));
});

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
    remote_claude: '/fixture/claude',
  });
  const telemetry = new NodeTelemetry(nodes);
  const channels: (EventEmitter & {
    stderr: EventEmitter;
    close: () => void;
    destroy: () => void;
  })[] = [];
  let starts = 0,
    closed = 0,
    clientDestroyed = 0;
  let respond = true;
  const snapshot = {
    protocol: 1,
    sampled_at: new Date().toISOString(),
    sample_interval_ms: 500,
    system: {
      platform: 'linux',
      architecture: 'x64',
      kernel_release: 'fixture',
      uptime_seconds: 100,
      scope: 'os_visible',
    },
    cpu: {
      model: 'Fixture CPU',
      logical_processors: 4,
      frequency_mhz: 2000,
      used_percent: 25,
      load_average: [1, 1, 1],
    },
    memory: null,
    disks: [],
    warnings: ['MEMORY_UNAVAILABLE'],
  };
  let output = JSON.stringify(snapshot),
    code = 0;
  const client = {
    exec(command: string, cb: (error: Error | null, stream: ClientChannel) => void) {
      starts++;
      assert.ok(command.startsWith("exec '/usr/bin/node' '--input-type=module' '--eval' "));
      assert.ok(!command.includes('claude'));
      const channel = Object.assign(new EventEmitter(), {
        stderr: new EventEmitter(),
        close() {
          closed++;
        },
        destroy() {
          closed++;
        },
      });
      channels.push(channel);
      cb(null, channel as unknown as ClientChannel);
      if (respond)
        setImmediate(() => {
          channel.emit('data', Buffer.from(output));
          channel.emit('close', code);
        });
    },
    destroy() {
      clientDestroyed++;
    },
  } as unknown as Client;
  return {
    db,
    nodes,
    telemetry,
    channels,
    client,
    snapshot,
    connect() {
      nodes.live.set('server', client);
    },
    setOutput(value: string, exit = 0) {
      output = value;
      code = exit;
    },
    hold() {
      respond = false;
    },
    stats() {
      return { starts, closed, clientDestroyed };
    },
    async close() {
      await telemetry.close();
      nodes.live.clear();
      db.close();
    },
  };
}
test('Disconnected nodes do not open SSH, concurrent reads coalesce and cached reads do not resample', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  assert.equal((await f.telemetry.get('server')).status, 'disconnected');
  assert.equal(f.stats().starts, 0);
  f.connect();
  const [a, b] = await Promise.all([f.telemetry.get('server'), f.telemetry.get('server')]);
  assert.equal(a.status, 'available');
  assert.equal(b.sequence, a.sequence);
  assert.equal(f.stats().starts, 1);
  assert.equal((await f.telemetry.get('server')).cached, true);
  assert.equal(f.telemetry.history('server').items.length, 1);
  assert.equal(f.stats().clientDestroyed, 0);
});
test('Disconnect cancels only the owned channel and clears old snapshots and history epoch', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.connect();
  f.hold();
  const pending = f.telemetry.get('server');
  while (!f.channels.length) await new Promise((r) => setImmediate(r));
  const epoch = f.telemetry.history('server').epoch!;
  f.nodes.live.clear();
  f.telemetry.invalidate('server');
  assert.equal((await pending).snapshot, null);
  assert.equal(f.stats().clientDestroyed, 0);
  assert.ok(f.stats().closed > 0);
  f.connect();
  assert.equal(f.telemetry.history('server', 0, 120, epoch).reset, true);
});
test('Invalid, oversized and nonzero-exit telemetry cannot be reported as live success', async (t) => {
  for (const [output, code, reason] of [
    ['not json', 0, 'INVALID_TELEMETRY'],
    ['x'.repeat(140000), 0, 'INVALID_TELEMETRY'],
    [JSON.stringify(fixtureSnapshot()), 1, 'TELEMETRY_UNAVAILABLE'],
  ] as const) {
    const f = fixture();
    t.after(() => f.close());
    f.connect();
    f.setOutput(output, code);
    const result = await f.telemetry.get('server');
    assert.equal(result.status, 'unavailable');
    assert.equal(result.reason, reason);
    assert.equal(result.stale, true);
    assert.equal((await f.telemetry.get('server')).cached, true);
    assert.equal(f.stats().starts, 1);
  }
});
function fixtureSnapshot() {
  return { protocol: 1 };
}
test('Node configuration changes invalidate the sample and cursor even on a reused SSH client', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.connect();
  const first = await f.telemetry.get('server');
  f.db
    .prepare('UPDATE nodes SET config_json=? WHERE id=?')
    .run(
      JSON.stringify({ ...f.nodes.config('server'), remote_node: '/usr/local/bin/node' }),
      'server',
    );
  const history = f.telemetry.history('server', 0, 120, first.epoch!);
  assert.equal(history.reset, true);
  assert.equal(history.items.length, 0);
});
test('History retains 120 real samples, paginates and resets expired or future cursors', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = fixture();
  t.after(() => f.close());
  f.connect();
  for (let i = 0; i < 125; i++) {
    t.mock.timers.tick(5001);
    await f.telemetry.get('server');
  }
  const history = f.telemetry.history('server');
  assert.equal(history.items.length, 120);
  assert.equal(history.items[0].sequence, 6);
  assert.equal(history.items.at(-1)?.sequence, 125);
  const page = f.telemetry.history('server', 7, 2, history.epoch!);
  assert.deepEqual(
    page.items.map((s) => s.sequence),
    [8, 9],
  );
  assert.equal(page.reset, false);
  assert.equal(f.telemetry.history('server', 1).reset, true);
  assert.equal(f.telemetry.history('server', 500).reset, true);
});
test('Telemetry concurrency is bounded across nodes and shutdown only cancels owned channels', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.connect();
  f.hold();
  const pending = [f.telemetry.get('server')];
  for (let i = 2; i <= 5; i++) {
    const id = 'server' + i;
    f.nodes.register({ ...f.nodes.config('server'), id });
    f.nodes.live.set(id, f.client);
    pending.push(f.telemetry.get(id));
  }
  const busy = await pending[4];
  assert.equal(busy.reason, 'TELEMETRY_BUSY');
  while (f.channels.length < 4) await new Promise((r) => setImmediate(r));
  await f.telemetry.close();
  const results = await Promise.all(pending);
  assert.ok(results.slice(0, 4).every((r) => r.reason === 'BACKEND_CLOSING'));
  assert.equal(f.stats().clientDestroyed, 0);
  assert.equal(f.stats().starts, 4);
});
test('A hung telemetry channel times out without disconnecting shared SSH', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.connect();
  f.hold();
  const report = await f.telemetry.get('server');
  assert.equal(report.reason, 'TELEMETRY_TIMEOUT');
  assert.equal(report.snapshot, null);
  assert.ok(f.stats().closed > 0);
  assert.equal(f.stats().clientDestroyed, 0);
});
