import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ConnectionManager } from '../packages/connection-service/src/manager.ts';
import { emptyHealth } from '../packages/connection-service/src/contracts.ts';

/** Synthetic owned workers only: no SSH, real processes, model calls or user state. */
test('Last desktop release signals independent bridge workers together and waits for all owned workers to stop', { timeout: 10000 }, async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-shutdown-service-'));
  const manager = new ConnectionManager(base);
  const internals = manager as any;
  const stops: string[] = [];
  let allStopped!: () => void;
  const signalled = new Promise<void>(resolve => allStopped = resolve);
  const finishes: (() => void)[] = [];
  const now = new Date().toISOString();
  t.after(async () => {
    finishes.forEach(finish => finish());
    await manager.close();
    assert.equal(path.dirname(await fs.realpath(base)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(base).startsWith('crossnode-shutdown-service-'));
    await fs.rm(base, { recursive: true });
  });
  const application = randomUUID();
  internals.applications.set(application, performance.now() + 30000);
  for (let index = 0; index < 3; index++) {
    const id = 'synthetic-bridge-' + index;
    manager.catalogue.register({
      version: 1, id, lifetime: 'application',
      host_config_file: path.join(base, 'unused-synthetic-host.json'),
      grant_id: 'synthetic-grant', remote_directory: '/synthetic',
      node: { id: 'synthetic-node', name: 'Synthetic', host: '127.0.0.1', username: 'synthetic',
        host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/synthetic', remote_claude: '/bin/false' },
    }, 'synthetic-binding', new Date(Date.now() + 3600000).toISOString());
    manager.catalogue.desired(id, 'running');
    manager.catalogue.status(id, {
      state: 'ready', health: emptyHealth(), reason: null, attempt: 0, retry_at: null,
      last_healthy_at: now, heartbeat_at: now, expires_at: new Date(Date.now()+3600000).toISOString(),
      expiry_warning: false, unresolved_operations: 0,
    });
    let resolve!: () => void;
    const done = new Promise<void>(finish => resolve = finish);
    finishes.push(() => { internals.children.delete(id); resolve(); });
    internals.children.set(id, {
      heartbeat: Date.now(), intentional: false, terminal: false, pending: new Map(), done,
      process: { connected: true, send(message: {type:string}) {
        assert.equal(message.type, 'stop');
        stops.push(id);
        if (stops.length === 3) allStopped();
      }, kill() { throw new Error('Synthetic graceful workers must not be killed'); } },
    });
  }
  let released = false;
  const release = manager.releaseApplication(application).then(() => released = true);
  await Promise.race([signalled, delay(300).then(() => {
    assert.deepEqual(stops, ['synthetic-bridge-0','synthetic-bridge-1','synthetic-bridge-2'], 'A slow bridge must not delay signalling other independent bridge workers');
  })]);
  assert.equal(released, false, 'Release ACK requires actual worker termination');
  finishes[0](); finishes[1]();
  await delay(10);
  assert.equal(released, false, 'The last owned worker still holds release');
  finishes[2]();
  await release;
  assert.equal(manager.applicationAlive(), false);
  for (const row of manager.catalogue.list()) assert.equal(row.status?.reason, 'APPLICATION_CLOSED');
});
