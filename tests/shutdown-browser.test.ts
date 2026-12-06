import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { PublicBrowserProxy } from '../packages/coordinator/src/browser-network.ts';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
}
const flush = async () => { for (let index = 0; index < 5; index++) await Promise.resolve(); };

test('Browser shutdown joins a late launch and its owned close before allowing catalogue teardown', async t => {
  const db = new DatabaseSync(':memory:');
  const browsers = new Browsers(new Artifacts(db), db);
  const host = { config: { workspace: { id: 'fixture' } }, closed: false } as Host;
  const launch = deferred<any>(), entered = deferred(), closing = deferred(), closed = deferred();
  let closeCalls = 0, completed = false;
  t.mock.method(chromium, 'launch', () => { entered.resolve(); return launch.promise; });
  const creating = browsers.create(host, { id: 'late', url: 'http://127.0.0.1:1', channel: 'msedge', width: 400, height: 400 });
  const rejected = assert.rejects(creating, { name: 'AbortError' });
  // Proxy setup is asynchronous before launch. Cancel only once the launcher
  // really owns a pending browser, which is the shutdown case under test.
  await entered.promise;
  const stopping = browsers.closeAll();
  assert.equal(browsers.closeAll(), stopping);
  void stopping.then(() => { completed = true; });
  await flush();
  assert.equal(completed, false, 'A pending launch still owns resources');
  assert.throws(() => browsers.create(host, { id: 'during-close', url: 'http://127.0.0.1:1', channel: 'msedge', width: 400, height: 400 }), { code: 'CANCELLED' });
  launch.resolve({
    newContext() { throw new Error('Cancelled launch cannot create a context'); },
    close() { closeCalls++; closing.resolve(); return closed.promise; },
  });
  await closing.promise;
  assert.equal(closeCalls, 1);
  assert.equal(completed, false, 'Browser close acknowledgement remains required');
  closed.resolve();
  await stopping;
  await rejected;
  assert.equal(browsers.live.size, 0);
  assert.equal(db.prepare('SELECT status FROM browser_instances WHERE id=?').get('late')?.status, 'failed');
  db.close();
});

test('Independent browsers close concurrently while shutdown still joins the final browser', async () => {
  const db = new DatabaseSync(':memory:');
  const browsers = new Browsers(new Artifacts(db), db);
  const first = deferred(), second = deferred();
  const closeCalls: string[] = [];
  for (const [id, hold] of [['one', first], ['two', second]] as const) {
    browsers.live.set(id, { id, browser: { close() { closeCalls.push(id); return hold.promise; } } } as any);
  }
  let finished = false;
  const closing = browsers.closeAll();
  void closing.then(() => { finished = true; });
  await flush();
  assert.deepEqual(closeCalls, ['one', 'two']);
  first.resolve();
  await flush();
  assert.equal(finished, false);
  second.resolve();
  await closing;
  assert.equal(browsers.live.size, 0);
  db.close();
});

test('Closing all browsers joins an already-running single-browser close and retains cleanup failures', async () => {
  const db = new DatabaseSync(':memory:');
  const browsers = new Browsers(new Artifacts(db), db);
  const host = { config: { workspace: { id: 'fixture' } } } as Host;
  const hold = deferred();
  browsers.live.set('one', { id: 'one', project_id: 'fixture', browser: { close: () => hold.promise } } as any);
  const individual = browsers.close(host, 'one');
  let finished = false;
  const all = browsers.closeAll();
  void all.then(() => { finished = true; });
  await flush();
  assert.equal(finished, false, 'A removed live entry still owns an in-flight browser close');
  hold.resolve();
  await individual;
  await all;
  browsers.live.set('failed', { id: 'failed', project_id: 'fixture', browser: { close: async () => { throw new Error('synthetic close failure'); } } } as any);
  await assert.rejects(browsers.close(host, 'failed'), /synthetic close failure/);
  await assert.rejects(browsers.closeAll(), AggregateError);
  db.close();
});

test('A cancelled create cannot hide an owned browser close failure from owner shutdown', async t => {
  const db = new DatabaseSync(':memory:');
  const browsers = new Browsers(new Artifacts(db), db);
  const host = { config: { workspace: { id: 'fixture' } }, closed: false } as Host;
  const launch = deferred<any>(), entered = deferred();
  let proxyClosed = 0;
  const closeProxy = PublicBrowserProxy.prototype.close;
  t.mock.method(PublicBrowserProxy.prototype, 'close', function(this: PublicBrowserProxy) {
    proxyClosed++; return closeProxy.call(this);
  });
  t.mock.method(chromium, 'launch', () => { entered.resolve(); return launch.promise; });
  const creating = browsers.create(host, { id: 'late-failure', url: 'http://127.0.0.1:1', channel: 'msedge', width: 400, height: 400 });
  const rejected = assert.rejects(creating, /synthetic cleanup failure/);
  await entered.promise;
  const stopping = assert.rejects(browsers.closeAll(), AggregateError);
  launch.resolve({ close: async () => { throw new Error('synthetic cleanup failure'); } });
  await Promise.all([rejected, stopping]);
  assert.equal(proxyClosed, 1, 'failed browser cleanup must still release its private proxy');
  db.close();
});
