import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fork } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { ConnectionCatalogue, hostBinding } from '../packages/connection-service/src/catalogue.ts';

async function setup(t: TestContext, preview = false) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-worker-shutdown-'));
  const fixture = await createFixture(path.join(base, 'host'));
  if (preview) {
    fixture.config.frontend_preview = { desktop_id: 'desktop', narrow_id: 'narrow', channel: 'msedge' };
    fixture.config.grants[0].browser_ids = ['desktop', 'narrow'];
    const assets = path.join(fixture.root, 'dist/workbench');
    await fs.mkdir(assets, { recursive: true });
    await fs.writeFile(path.join(assets, 'index.html'), '<!doctype html><title>Isolated preview cancellation</title><p>Fixture only</p>');
    await fs.writeFile(path.join(assets, 'app.js'), '');
    await fs.writeFile(fixture.hostFile, JSON.stringify(fixture.config));
  }
  const service = path.join(base, 'service');
  await fs.mkdir(service);
  const catalogue = new ConnectionCatalogue(path.join(service, 'connections.sqlite'));
  catalogue.register({
    version: 1, id: 'bridge', host_config_file: fixture.hostFile,
    grant_id: 'p0-developer', lifetime: 'application',
    coordination_lock_file: path.join(base, 'coordination.lock'),
    node: { id: 'node', name: 'Synthetic IPC only', host: '127.0.0.1', username: 'fixture',
      host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/fixture', remote_claude: '/fixture/claude' },
    remote_directory: '/fixture/bridge', timeout_ms: 20000,
  }, hostBinding(fixture.config), fixture.config.grants[0].expires_at);
  catalogue.close();
  const child = fork(path.resolve('packages/connection-service/src/worker.ts'), [service, 'bridge'], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr?.on('data', bytes => stderr += bytes.toString());
  const exited = new Promise<number | null>(resolve => child.once('close', resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    assert.equal(path.dirname(await fs.realpath(base)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(base).startsWith('crossnode-worker-shutdown-'));
    await fs.rm(base, { recursive: true });
  });
  const reply = (message: any, data: unknown = {}) => child.send({ type: 'ssh.reply', request_id: message.request_id, ok: true, data });
  const normal = (message: any) => {
    if (message.action === 'read') {
      const value = message.params.name === 'bridge.json'
        ? JSON.stringify({ endpoint: 'http://127.0.0.1:33000', token_file: '/fixture/bridge/capability.token' })
        : fixture.token;
      reply(message, Buffer.from(value).toString('base64'));
    } else reply(message, {});
  };
  return { fixture, base, child, exited, normal, reply, diagnostic: () => stderr };
}

for (const action of ['connect', 'read', 'forward', 'probe']) {
  test(`Worker stop cancels pending ${action} IPC, closes its Host, and still waits for lease release ACK`, { timeout: 15000 }, async t => {
    const f = await setup(t);
    let requestId = '', cancelled = false, stopAt = 0, releaseMessage: any;
    let releaseReached!: () => void;
    const releasing = new Promise<void>(resolve => releaseReached = resolve);
    let closed = false;
    void f.exited.then(() => { closed = true; });
    f.child.on('message', (message: any) => {
      if (message.type === 'ssh.cancel' && message.request_id === requestId) cancelled = true;
      if (message.type !== 'ssh.request') return;
      if (message.action === action && !requestId) {
        requestId = message.request_id;
        stopAt = performance.now();
        f.child.send({ type: 'stop' });
      } else if (message.action === 'release') {
        releaseMessage = message;
        releaseReached();
      } else f.normal(message);
    });
    f.child.send({ credentials: {} });
    await Promise.race([releasing, delay(5000).then(() => { throw new Error('Stop did not interrupt the held IPC: ' + f.diagnostic()); })]);
    assert.equal(cancelled, true, 'Only the held request must receive cancellation');
    assert.ok(performance.now() - stopAt < 1500, 'Cancelled IPC cannot wait for its 25 second timeout');
    await delay(30);
    assert.equal(closed, false, 'Worker must await broker release acknowledgement');
    f.reply(releaseMessage, { released: true });
    assert.equal(await f.exited, 0, f.diagnostic());
    assert.equal(await fs.access(path.join(f.fixture.state, 'host.lock')).then(() => true, () => false), false);
    assert.equal(await fs.access(path.join(f.base, 'coordination.lock')).then(() => true, () => false), false);
    t.diagnostic(`stop_to_clean_exit_ms=${Math.round(performance.now() - stopAt)}`);
  });
}

test('Worker stop during preview browser startup closes the owned browser and never starts a second viewport', { timeout: 30000, skip: process.platform !== 'win32' }, async t => {
  const f = await setup(t, true);
  let creations = 0, stopAt = 0;
  const lifecycle: unknown[] = [];
  f.child.on('message', (message: any) => {
    if (message.type === 'status' || message.type === 'shutdown.stage') lifecycle.push(message);
    if (message.type === 'shutdown.stage' && message.stage === 'browser.create' && message.phase === 'begin') {
      creations++;
      if (creations === 1) { stopAt = performance.now(); f.child.send({ type: 'stop' }); }
    }
    if (message.type === 'ssh.request') {
      assert.equal(message.action, 'release', 'Cancelled preview cannot start an SSH connection');
      f.reply(message, { released: true });
    }
  });
  f.child.send({ credentials: {} });
  assert.equal(await f.exited, 0, f.diagnostic() + JSON.stringify(lifecycle));
  assert.equal(creations, 1);
  assert.ok(stopAt > 0);
  assert.ok(performance.now() - stopAt < 5000, 'Stop should finish after cancelling the first viewport without creating the second');
  for (const filename of ['host.lock','frontend-browser-ready.json'])
    assert.equal(await fs.access(path.join(f.fixture.state, filename)).then(() => true, () => false), false);
  assert.equal(await fs.access(path.join(f.fixture.state, 'frontend-acceptance/state/host.lock')).then(() => true, () => false), false);
  t.diagnostic(`preview_start_stop_to_clean_exit_ms=${Math.round(performance.now() - stopAt)}`);
});
