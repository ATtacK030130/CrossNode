import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { ApplicationConnectionLease } from '../packages/connection-service/src/application.ts';
import { controlAddress, serviceCall } from '../packages/connection-service/src/control.ts';
import { ConnectionAuthentication } from '../packages/coordinator/src/connection-authentication.ts';
import { NodeConnections } from '../packages/coordinator/src/node-connections.ts';
import { createFixture } from '../scripts/fixture.ts';
import { buildDesktopHost } from '../scripts/desktop-host-build.ts';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function syntheticService(
  t: TestContext,
  handle: (method: string, reply: (data?: unknown, error?: unknown) => void) => void,
) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-desktop-lifecycle-'));
  const directory = path.join(base, 'service');
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, 'owner.token'), 'synthetic-owner-token');
  const sockets = new Set<Socket>();
  const requests: string[] = [];
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    let input = '',
      started = false;
    socket.on('data', (chunk) => {
      if (started) return;
      input += chunk;
      if (!input.includes('\n')) return;
      started = true;
      const request = JSON.parse(input.slice(0, input.indexOf('\n')));
      assert.equal(request.token, 'synthetic-owner-token');
      requests.push(request.method);
      handle(request.method, (data = {}, error) => {
        socket.end(JSON.stringify(error ? { ok: false, error } : { ok: true, data }) + '\n');
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(controlAddress(directory), resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    assert.equal(path.dirname(base), path.resolve(os.tmpdir()));
    assert.ok(path.basename(base).startsWith('crossnode-desktop-lifecycle-'));
    await fs.rm(base, { recursive: true, force: true });
  });
  return { base, directory, sockets, requests };
}

test('A cancelled service wait closes only its IPC socket and keeps the supervisor usable', async (t) => {
  const accepted = deferred();
  const service = await syntheticService(t, (method, reply) => {
    if (method === 'application.attach') accepted.resolve();
    else reply({ usable: true });
  });
  const abort = new AbortController();
  const waiting = serviceCall(
    service.directory,
    'application.attach',
    { id: randomUUID() },
    4000,
    abort.signal,
  );
  const rejected = assert.rejects(waiting, { name: 'AbortError' });
  await accepted.promise;
  abort.abort();
  await rejected;
  assert.deepEqual(await serviceCall(service.directory, 'service.status'), { usable: true });
});

test('Desktop start returns before attach; close cancels recovery and waits for release acknowledgement', async (t) => {
  const attached = deferred(),
    released = deferred();
  let release!: () => void,
    restores = 0;
  const service = await syntheticService(t, (method, reply) => {
    if (method === 'application.attach') attached.resolve();
    else if (method === 'application.release') {
      release = () => reply();
      released.resolve();
    } else reply();
  });
  const lease = new ApplicationConnectionLease(service.directory, async () => {
    restores++;
  }).start();
  t.after(() => lease.close());
  await attached.promise;
  let completed = false;
  const closing = lease.close();
  assert.equal(lease.close(), closing);
  void closing.then(() => {
    completed = true;
  });
  await released.promise;
  assert.equal(completed, false);
  assert.equal(restores, 0);
  release();
  await closing;
  assert.deepEqual(service.requests, ['application.attach', 'application.release']);
});

test('Close aborts an attached background restore before releasing its lease', async (t) => {
  const restoring = deferred();
  let aborted = false;
  const service = await syntheticService(t, (_method, reply) => reply());
  const lease = new ApplicationConnectionLease(
    service.directory,
    (signal) =>
      new Promise<void>((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(signal.reason);
          },
          { once: true },
        );
        restoring.resolve();
      }),
  ).start();
  await restoring.promise;
  await lease.close();
  assert.equal(aborted, true);
  assert.deepEqual(service.requests, ['application.attach', 'application.release']);
});

test(
  'Slow saved-login recovery keeps heartbeating and close waits for cancelled recovery before release',
  { timeout: 15000 },
  async (t) => {
    const restoring = deferred(),
      heartbeat = deferred(),
      cancelled = deferred(),
      finish = deferred();
    let aborted = false;
    const service = await syntheticService(t, (method, reply) => {
      if (method === 'application.heartbeat') heartbeat.resolve();
      if (method === 'application.release') assert.equal(aborted, true);
      reply();
    });
    const lease = new ApplicationConnectionLease(service.directory, async (signal) => {
      restoring.resolve();
      await new Promise<void>((resolve) =>
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            cancelled.resolve();
            resolve();
          },
          { once: true },
        ),
      );
      await finish.promise;
    }).start();
    t.after(async () => {
      finish.resolve();
      await lease.close();
    });
    await restoring.promise;
    await heartbeat.promise;
    assert.equal(aborted, false);
    const closing = lease.close();
    await cancelled.promise;
    assert.equal(service.requests.includes('application.release'), false);
    finish.resolve();
    await closing;
    assert.deepEqual(service.requests, [
      'application.attach',
      'application.heartbeat',
      'application.release',
    ]);
  },
);

test(
  'Supervisor reattachment queues one recovery without overlapping an existing restore',
  { timeout: 25000 },
  async (t) => {
    const restoring = deferred(),
      heartbeatAfterReattach = deferred(),
      finishFirst = deferred(),
      restoredAgain = deferred();
    let attachments = 0,
      recoveries = 0,
      active = 0,
      maximum = 0;
    const service = await syntheticService(t, (method, reply) => {
      if (method === 'application.attach') {
        attachments++;
      }
      if (method === 'application.heartbeat' && attachments === 2) heartbeatAfterReattach.resolve();
      reply(
        {},
        method === 'application.heartbeat' && attachments === 1
          ? { code: 'NOT_FOUND', message: 'Synthetic supervisor replacement' }
          : undefined,
      );
    });
    const lease = new ApplicationConnectionLease(service.directory, async () => {
      recoveries++;
      active++;
      maximum = Math.max(maximum, active);
      if (recoveries === 1) {
        restoring.resolve();
        await finishFirst.promise;
      } else restoredAgain.resolve();
      active--;
    }).start();
    t.after(async () => {
      finishFirst.resolve();
      await lease.close();
    });
    await restoring.promise;
    // A later successful heartbeat proves the second attachment has completed
    // while the first recovery remains blocked, so its retry must be queued.
    await heartbeatAfterReattach.promise;
    assert.equal(recoveries, 1);
    finishFirst.resolve();
    await restoredAgain.promise;
    assert.equal(maximum, 1);
    await lease.close();
    assert.equal(recoveries, 2);
    assert.deepEqual(service.requests, [
      'application.attach',
      'application.heartbeat',
      'application.attach',
      'application.heartbeat',
      'application.release',
    ]);
  },
);

test('A refused release is surfaced, and repeated close retains the same failed result', async (t) => {
  const service = await syntheticService(t, (method, reply) =>
    reply(
      {},
      method === 'application.release'
        ? { code: 'STATE_UNKNOWN', message: 'Synthetic release failure' }
        : undefined,
    ),
  );
  const lease = await new ApplicationConnectionLease(service.directory).open();
  const closing = lease.close();
  assert.equal(lease.close(), closing);
  await assert.rejects(closing, { code: 'STATE_UNKNOWN' });
});

test('Cancelling saved-login restore stops pending IPC before another registration or retry', async (t) => {
  const accepted = deferred();
  const service = await syntheticService(t, (_method, _reply) => accepted.resolve());
  const nodes = {
    list: () => [{ id: 'one' }, { id: 'two' }],
    config: (id: string) => ({ id }),
    poolStatus: () => ({ manually_stopped: false }),
  };
  const call = (method: any, params?: unknown, signal?: AbortSignal) =>
    serviceCall(service.directory, method, params, 20000, signal);
  const parents = new NodeConnections(nodes as any, call);
  const authentication = new ConnectionAuthentication(nodes as any, call);
  authentication.beforeRestore = (signal) => parents.registerParents(signal);
  const abort = new AbortController();
  const waiting = authentication.restore(undefined, abort.signal);
  const rejected = assert.rejects(waiting, { name: 'AbortError' });
  await accepted.promise;
  abort.abort();
  await rejected;
  assert.deepEqual(service.requests, ['service.nodes.register']);
});

test(
  'Desktop bundle serves real fixture assets before slow attach and fully cleans its owned Host',
  { timeout: 30000 },
  async (t) => {
    const attached = deferred(),
      released = deferred();
    let release!: () => void;
    const service = await syntheticService(t, (method, reply) => {
      if (method === 'application.attach') attached.resolve();
      else if (method === 'application.release') {
        release = () => reply();
        released.resolve();
      } else reply(method === 'connections.list' ? [] : {});
    });
    const fixture = await createFixture(path.join(service.base, 'host'));
    const assets = path.join(service.base, 'assets');
    await fs.mkdir(assets);
    await fs.writeFile(
      path.join(assets, 'index.html'),
      '<!doctype html><title>Isolated desktop fixture</title>',
    );
    // Bundle stays under this workspace so external dependencies resolve normally.
    await fs.mkdir(path.resolve('.crossnode'), { recursive: true });
    const bundleDirectory = await fs.mkdtemp(path.resolve('.crossnode/desktop-lifecycle-'));
    t.after(async () => {
      assert.equal(path.dirname(bundleDirectory), path.resolve('.crossnode'));
      assert.ok(path.basename(bundleDirectory).startsWith('desktop-lifecycle-'));
      await fs.rm(bundleDirectory, { recursive: true, force: true });
    });
    const bundle = await buildDesktopHost(path.join(bundleDirectory, 'workbench-host.mjs'));
    const start = performance.now();
    const child = spawn(process.execPath, [bundle, '--desktop', '--config', fixture.hostFile], {
      windowsHide: true,
      env: {
        ...process.env,
        CROSSNODE_SERVICE_DIR: service.directory,
        CROSSNODE_WORKBENCH_ASSETS: assets,
        CROSSNODE_NATIVE_BROWSER: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    let stdout = '',
      stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const launch = await new Promise<{ desktop_launch: string }>((resolve, reject) => {
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        if (stdout.includes('\n')) resolve(JSON.parse(stdout.slice(0, stdout.indexOf('\n'))));
      });
      void exited.then(() => reject(new Error('Exited before launch: ' + stderr)), reject);
    });
    const launchedAt = performance.now();
    await attached.promise; // No attach acknowledgement has been sent.
    const response = await fetch(launch.desktop_launch, { redirect: 'manual' });
    assert.equal(response.status, 303);
    const endpoint = new URL(launch.desktop_launch).origin;
    const page = await fetch(endpoint, {
      headers: { cookie: response.headers.get('set-cookie')!.split(';')[0] },
    });
    assert.match(await page.text(), /Isolated desktop fixture/);
    const nativeReady = JSON.stringify({ native_browser: 1, type: 'event', event: 'ready',
      params: { protocol: 1, note: 'shutdown is data inside this JSON frame' } });
    child.stdin.write(nativeReady.slice(0, 30));
    await new Promise(resolve => setTimeout(resolve, 60));
    const duringPartialFrame = await fetch(endpoint, {
      headers: { cookie: response.headers.get('set-cookie')!.split(';')[0] },
    });
    assert.equal(duringPartialFrame.status, 200, 'a partial native reply must not shut down the Host');
    child.stdin.write(nativeReady.slice(30) + '\n');
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(child.exitCode, null, 'a native ready event is not a shutdown request');
    child.stdin.end('shutdown\n');
    await released.promise;
    assert.equal(child.exitCode, null); // Release completion is still required.
    release();
    assert.equal(await exited, 0, stderr);
    for (const name of ['host.lock', 'ready.json', 'workbench-launch.json'])
      await assert.rejects(fs.access(path.join(fixture.state, name)), { code: 'ENOENT' });
    assert.deepEqual(service.requests, ['application.attach', 'application.release']);
    t.diagnostic(
      JSON.stringify({
        spawn_to_launch_ms: Math.round(launchedAt - start),
        launch_to_clean_exit_ms: Math.round(performance.now() - launchedAt),
        model_called: false,
      }),
    );
  },
);

test(
  'Workbench reports an incomplete release after still closing its owned Host and files',
  { timeout: 20000 },
  async (t) => {
    const service = await syntheticService(t, (method, reply) =>
      reply(
        method === 'connections.list' ? [] : {},
        method === 'application.release'
          ? { code: 'STATE_UNKNOWN', message: 'Synthetic release failure' }
          : undefined,
      ),
    );
    const fixture = await createFixture(path.join(service.base, 'host'));
    const child = spawn(
      process.execPath,
      ['scripts/workbench.ts', '--desktop', '--config', fixture.hostFile],
      {
        windowsHide: true,
        env: { ...process.env, CROSSNODE_SERVICE_DIR: service.directory },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once('close', resolve);
      child.once('error', reject);
    });
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve());
      void exited.then(() => reject(new Error('Exited before launch: ' + stderr)), reject);
    });
    child.stdin.end('shutdown\n');
    assert.equal(await exited, 1);
    assert.match(stderr, /"shutdown":"incomplete"/);
    assert.match(stderr, /Synthetic release failure/);
    for (const name of ['host.lock', 'ready.json', 'workbench-launch.json'])
      await assert.rejects(fs.access(path.join(fixture.state, name)), { code: 'ENOENT' });
  },
);
