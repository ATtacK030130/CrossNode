import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

test('A failed runtime stop still drains the other owned work and releases the project server, database and lock', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-shutdown-host-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const childResources = () => process.getActiveResourcesInfo().filter(kind => kind === 'ProcessWrap').length;
  const initialChildren = childResources();
  const host = await Host.open(fixture.config);
  await host.listen();
  const openedChildren = childResources();
  const failure = Object.assign(new Error('Synthetic durable stop remains unconfirmed; retain its ownership.'), {
    code: 'RUNTIME_TERMINATION_UNCONFIRMED',
  });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const ownerFile = path.join(fixture.state, 'synthetic-runtime-owner.json');
  const owner = JSON.stringify({ state: 'unknown', runtime: 'synthetic-owned-runtime' });
  await fs.writeFile(ownerFile, owner);
  host.shutdownHooks.add(async () => { throw failure; });
  host.shutdownHooks.add(() => held);
  let storeClosed = false;
  const closeStore = host.store.close.bind(host.store);
  t.mock.method(host.store, 'close', () => { storeClosed = true; closeStore(); });
  t.after(async () => {
    release();
    await host.close().catch(() => {});
    // Also clean the deliberately failing old implementation when this test is
    // used to reproduce its early rejection; no real application is involved.
    if (host.server?.listening) await new Promise<void>(resolve => host.server!.close(() => resolve()));
    if (!storeClosed) closeStore();
    await host.lock.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-shutdown-host-'));
    await fs.rm(directory, { recursive: true });
  });
  const closing = host.close();
  let settled = false;
  const outcome = closing.then(() => { settled = true; }, error => { settled = true; return error; });
  await delay(25);
  assert.equal(settled, false, 'A rejected hook cannot bypass another owned task still stopping');
  assert.equal(storeClosed, false, 'Stores must stay available while owned tasks drain');
  assert.equal(host.close(), closing, 'Repeated close joins the same cleanup');
  release();
  assert.equal(await outcome, failure, 'The original unconfirmed stop must still be reported');
  assert.equal(host.server?.listening, false);
  assert.equal(storeClosed, true);
  await assert.rejects(fs.access(path.join(fixture.state, 'host.lock')), { code: 'ENOENT' });
  assert.equal(childResources(), initialChildren, 'The owned Windows lock process must actually exit');
  t.diagnostic(`owned_lock_processes_opened=${openedChildren-initialChildren}; retained_after_close=${childResources()-initialChildren}`);
  assert.equal(await fs.readFile(ownerFile, 'utf8'), owner, 'Cleanup must retain unconfirmed ownership');
  assert.equal(host.close(), closing, 'Later close must not turn failed cleanup into success');
});

test('Backend closes every reopened project and its database even when a project runtime stop is unconfirmed', { timeout: 15000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-shutdown-host-'));
  const hosts: Host[] = [];
  const states: string[] = [];
  for (let n = 0; n < 3; n++) {
    const fixture = await createFixture(path.join(directory, `fixture-${n}`));
    const host = await Host.open(fixture.config);
    await host.listen();
    hosts.push(host);
    states.push(fixture.state);
  }
  const backend = new Backend(hosts[0], { connectionServiceDirectory: path.join(directory, 'unused-service') });
  backend.hosts.set('reopened-project-one', hosts[1]);
  backend.hosts.set('reopened-project-two', hosts[2]);
  const failure = new Error('Synthetic unconfirmed project runtime stop');
  hosts[1].shutdownHooks.add(() => { throw failure; });
  let release!: () => void;
  let lastProjectStarted!: () => void;
  const started = new Promise<void>(resolve => { lastProjectStarted = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  hosts[2].shutdownHooks.add(() => { lastProjectStarted(); return held; });
  t.after(async () => {
    release();
    await backend.close().catch(() => {});
    await Promise.allSettled(hosts.map(host => host.close()));
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-shutdown-host-'));
    await fs.rm(directory, { recursive: true });
  });
  const closing = backend.close();
  const outcome = closing.then(() => undefined, error => error);
  await started;
  assert.doesNotThrow(() => backend.db.prepare('SELECT 1').get(), 'Project cleanup still needs the management store');
  assert.equal(backend.close(), closing);
  release();
  assert.equal(await outcome, failure);
  assert.throws(() => backend.db.prepare('SELECT 1'), { code: 'ERR_INVALID_STATE' });
  assert.equal(hosts[0].server?.listening, true, 'Bootstrap Host remains owned by the application');
  for (let n = 1; n < hosts.length; n++) {
    assert.equal(hosts[n].server?.listening, false);
    await assert.rejects(fs.access(path.join(states[n], 'host.lock')), { code: 'ENOENT' });
  }
  assert.equal(backend.close(), closing, 'An incomplete close remains visible to later callers');
});
