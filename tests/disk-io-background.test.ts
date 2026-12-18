import assert from 'node:assert/strict';
import { once } from 'node:events';
import nodeFs from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { RuntimeControlInbox, controlFilename } from '../packages/agent-host/src/runtime-control.ts';
import { ScopedExtensionTools } from '../packages/mcp-bridge/src/scoped-extension-tools.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { ConnectionCatalogue } from '../packages/connection-service/src/catalogue.ts';
import { ConnectionManager } from '../packages/connection-service/src/manager.ts';
import type { RuntimeStatus } from '../packages/connection-service/src/contracts.ts';

async function isolated(run: (directory: string) => Promise<void>) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-background-'));
  try {
    await run(directory);
  } finally {
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-background-'));
    await fs.rm(resolved, { recursive: true, force: true });
  }
}

async function until(done: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!done()) {
    assert.ok(Date.now() < deadline, 'Missing background update');
    await delay(5);
  }
}

test('control inbox keeps capability checks fast, coalesces scans and recovers missed events and failed watchers', async t => {
  await isolated(async directory => {
    const lease = 'a'.repeat(48);
    const signal = new AbortController().signal;
    const calls: string[] = [];
    const capabilities: boolean[] = [];
    let ticks = 0;
    let supported = false;
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const watch = t.mock.method(nodeFs, 'watch');
    const scans = t.mock.method(fs, 'readdir');
    syncBuiltinESMExports();
    const inbox = new RuntimeControlInbox({
      directory, lease, intervalMs: 10,
      target: () => {
        ticks++;
        return {
          id: 'turn', signal, capability: { supported },
          interject: async ({ id }) => {
            calls.push(id);
            return { status: 'accepted', delivery: 'current_turn' };
          },
        };
      },
      emit: value => {
        const frame = value as { capability?: { supported: boolean } };
        if (frame.capability) capabilities.push(frame.capability.supported);
      },
    });
    const publish = async (sequence: number, owner = lease) => {
      const id = 'request-' + sequence;
      const file = path.join(directory, controlFilename(owner, id));
      await fs.writeFile(file + '.tmp', JSON.stringify({
        id, sequence, lease: owner, session_id: 'turn', text: 'hi', expires_at: Date.now() + 10000,
      }));
      await fs.rename(file + '.tmp', file);
    };
    const waitTicks = async () => {
      const target = ticks + 4;
      await until(() => ticks >= target);
    };
    try {
      inbox.start();
      await waitTicks();
      const first = watch.mock.calls[0].result;
      assert.ok(first);
      supported = true;
      await publish(1, 'b'.repeat(48));
      await waitTicks();
      assert.deepEqual(capabilities, [false, true]);
      assert.equal(scans.mock.callCount(), 1, 'no scans on idle ticks or other leases');
      await publish(2);
      await until(() => calls.length > 0);
      assert.deepEqual(calls, ['request-2']);
      // Drop all native events, including those for the next atomic rename.
      first.removeAllListeners('change');
      await waitTicks();
      await publish(3);
      await waitTicks();
      assert.equal(calls.length, 1);
      now += 1000;
      await until(() => calls.length === 2);
      // A native watcher error may invalidate its handle without emitting close.
      first.removeAllListeners('close');
      first.emit('error', new Error('watch failed'));
      await publish(4);
      await until(() => calls.length === 3);
      assert.equal(watch.mock.callCount(), 1, 'short polling works before reattachment');
      now += 1000;
      await until(() => watch.mock.callCount() === 2);
      const replacement = watch.mock.calls[1].result;
      assert.ok(replacement);
      await waitTicks();
      await publish(5);
      await until(() => calls.length === 4);
      assert.deepEqual(calls, ['request-2', 'request-3', 'request-4', 'request-5']);
      const closed = once(replacement, 'close');
      await inbox.close();
      await closed;
    } finally {
      await inbox.close();
      watch.mock.restore();
      scans.mock.restore();
      syncBuiltinESMExports();
    }
  });
});

test('MCP signal watcher notifies immediately, catches missed changes and stops reading after close', async t => {
  await isolated(async directory => {
    const file = path.join(directory, 'catalog.signal');
    await fs.writeFile(file, '0');
    const tools = new ScopedExtensionTools({} as BridgeClient, true);
    const internals = tools as unknown as { watcher?: nodeFs.FSWatcher; polling: boolean };
    const reads = t.mock.method(fs, 'readFile');
    t.mock.timers.enable({ apis: ['setInterval'] });
    let changes = 0;
    try {
      tools.watch(file, () => { changes++; });
      const watcher = internals.watcher;
      assert.ok(watcher);
      t.mock.timers.tick(999);
      assert.equal(reads.mock.callCount(), 0, 'idle watcher does not reread every 250ms');
      await fs.writeFile(file, '1');
      await until(() => changes === 1 && !internals.polling);
      watcher.removeAllListeners('change');
      await fs.writeFile(file, '2');
      t.mock.timers.tick(1);
      await until(() => changes === 2 && !internals.polling);
      t.mock.timers.tick(1000);
      await until(() => !internals.polling);
      assert.equal(changes, 2, 'same signal does not invalidate twice');
      const before = reads.mock.callCount();
      tools.close();
      t.mock.timers.tick(3000);
      assert.equal(reads.mock.callCount(), before);
    } finally {
      tools.close();
    }
  });
});

test('MCP signal watcher keeps fast polling while the directory is missing, then reattaches', async t => {
  await isolated(async directory => {
    const parent = path.join(directory, 'gate');
    const file = path.join(parent, 'catalog.signal');
    const tools = new ScopedExtensionTools({} as BridgeClient, true);
    const internals = tools as unknown as { watcher?: nodeFs.FSWatcher; polling: boolean };
    t.mock.timers.enable({ apis: ['setInterval'] });
    let changes = 0;
    try {
      tools.watch(file, () => { changes++; });
      assert.equal(internals.watcher, undefined);
      await fs.mkdir(parent);
      await fs.writeFile(file, '1');
      t.mock.timers.tick(250);
      await until(() => changes === 1 && !internals.polling);
      await until(() => !!internals.watcher && !internals.polling);
      await fs.writeFile(file, '2');
      await until(() => changes === 2);
    } finally {
      tools.close();
    }
  });
});

function register(catalogue: ConnectionCatalogue, directory: string) {
  const expires = new Date(Date.now() + 3600000).toISOString();
  return catalogue.register({
    version: 1, id: 'link', lifetime: 'timed', host_config_file: path.join(directory, 'unused.json'),
    grant_id: 'fixture-grant', remote_directory: '/test/bridge',
    node: {
      id: 'fixture-node', name: 'Synthetic', host: '127.0.0.1', username: 'fixture',
      host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/test', remote_claude: '/bin/false',
    },
  }, 'binding', expires);
}

function ready(expires_at: string, time: number): RuntimeStatus {
  const stamp = new Date(time).toISOString();
  return {
    state: 'ready', reason: null, attempt: 0, retry_at: null,
    health: { host: true, ssh: true, tunnel: true, mcp: true, grant: true },
    last_healthy_at: stamp, heartbeat_at: stamp, expires_at,
    expiry_warning: false, unresolved_operations: 0,
  };
}

function stored(catalogue: ConnectionCatalogue): RuntimeStatus {
  const row = catalogue.db.prepare('SELECT status_json FROM connections WHERE id=?').get('link');
  return JSON.parse(String(row?.status_json));
}

test('manager and list see every probe while timestamp writes stay bounded across a clock jump', async t => {
  await isolated(async directory => {
    let elapsed = 0;
    t.mock.method(performance, 'now', () => elapsed);
    const manager = new ConnectionManager(directory);
    const catalogue = manager.catalogue;
    try {
      const { id, expires_at } = register(catalogue, directory);
      const start = Date.now();
      const initial = ready(expires_at, start);
      catalogue.status(id, initial);
      const changes = () => Number(catalogue.db.prepare('SELECT total_changes() AS n').get()?.n);
      const before = changes();
      for (let n = 1; n <= 12; n++) {
        elapsed = n * 10000;
        const sample = ready(expires_at, start + elapsed - (n >= 3 ? 3600000 : 0));
        catalogue.status(id, sample);
        assert.deepEqual(manager.status(id).status, sample);
        assert.deepEqual(catalogue.list()[0].status, sample);
        assert.equal(manager.status(id).available, false, 'a probe cannot replace a live worker');
        assert.equal(changes() - before, Math.floor(n / 6));
        if (n % 6 === 0) assert.deepEqual(stored(catalogue), sample);
      }
      assert.deepEqual(catalogue.events().events.map(x => x.kind), ['supervisor.started', 'registered', 'state.ready']);
      const latest = ready(expires_at, start + 130000);
      catalogue.status(id, latest);
      const stopped = await manager.stop(id);
      assert.equal(stopped.status?.last_healthy_at, latest.last_healthy_at);
      assert.equal(stored(catalogue).state, 'stopped');
      assert.equal(stored(catalogue).last_healthy_at, latest.last_healthy_at);
    } finally {
      await manager.close();
    }
  });
});

test('health, expiry, operation, retry and terminal changes persist immediately and close saves the last probe', async () => {
  await isolated(async directory => {
    const file = path.join(directory, 'connections.sqlite');
    const catalogue = new ConnectionCatalogue(file);
    let expected: RuntimeStatus;
    try {
      const { id, expires_at } = register(catalogue, directory);
      const now = Date.now();
      let sample = ready(expires_at, now);
      const save = (patch: Partial<RuntimeStatus>) => {
        sample = { ...sample, ...patch };
        catalogue.status(id, sample);
        assert.deepEqual(stored(catalogue), sample);
      };
      save({});
      save({ health: { ...sample.health, mcp: false } });
      save({ health: { ...sample.health, mcp: true } });
      save({ expires_at: new Date(now + 600000).toISOString() });
      save({ expiry_warning: true });
      save({ state: 'degraded', reason: 'OPERATIONS_UNRESOLVED', unresolved_operations: 1 });
      const newer = new Date(now + 5000).toISOString();
      sample = { ...sample, heartbeat_at: newer, last_healthy_at: newer };
      catalogue.status(id, sample);
      assert.notEqual(stored(catalogue).heartbeat_at, newer);
      save({ unresolved_operations: 2 });
      save({ attempt: 1, retry_at: newer });
      save({ state: 'revoked', reason: 'GRANT_REVOKED' });
      assert.equal(catalogue.events().events.filter(x => x.kind === 'grant.expiring').length, 1);
      save(ready(expires_at, now + 10000));
      expected = ready(expires_at, now + 20000);
      catalogue.status(id, expected);
      assert.notDeepEqual(stored(catalogue), expected);
    } finally {
      catalogue.close();
    }
    const reopened = new ConnectionCatalogue(file);
    try {
      assert.deepEqual(reopened.get('link').status, expected);
    } finally {
      reopened.close();
    }
  });
});
