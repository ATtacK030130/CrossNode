import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { controlAddress } from '../packages/connection-service/src/control.ts';
import { createFixture } from '../scripts/fixture.ts';
import { buildDesktopHost } from '../scripts/desktop-host-build.ts';

interface DesktopFixtureProcess {
  child: ChildProcessWithoutNullStreams;
  exited: Promise<number | null>;
  launched: Promise<string>;
  stderr: () => string;
}

test('Bundled desktop keeps its application lock and control API while the initial project is removed and restored', { timeout: 45000 }, async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-desktop-project-'));
  const serviceDirectory = path.join(base, 'service');
  await fs.mkdir(serviceDirectory);
  await fs.writeFile(path.join(serviceDirectory, 'owner.token'), 'synthetic-project-owner');
  const sockets = new Set<Socket>();
  const requests: string[] = [];
  const service = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    let input = '', answered = false;
    socket.on('data', chunk => {
      if (answered) return;
      input += chunk;
      const boundary = input.indexOf('\n');
      if (boundary < 0) return;
      answered = true;
      const request = JSON.parse(input.slice(0, boundary));
      assert.equal(request.token, 'synthetic-project-owner');
      requests.push(request.method);
      socket.end(JSON.stringify({ ok: true, data: request.method === 'connections.list' ? [] : {} }) + '\n');
    });
  });
  await new Promise<void>(resolve => service.listen(controlAddress(serviceDirectory), resolve));
  const children: DesktopFixtureProcess[] = [];
  let bundleDirectory: string | undefined;
  t.after(async () => {
    for (const running of children) {
      if (running.child.exitCode === null && running.child.signalCode === null) running.child.stdin.end('shutdown\n');
      const timer = setTimeout(() => running.child.kill(), 3000);
      try { await running.exited; } finally { clearTimeout(timer); }
    }
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => service.close(() => resolve()));
    const resolvedBase = await fs.realpath(base);
    assert.equal(path.dirname(resolvedBase), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolvedBase).startsWith('crossnode-desktop-project-'));
    await fs.rm(resolvedBase, { recursive: true, force: true });
    if (bundleDirectory) {
      const resolvedBundle = await fs.realpath(bundleDirectory);
      assert.equal(path.dirname(resolvedBundle), await fs.realpath(path.resolve('.crossnode')));
      assert.ok(path.basename(resolvedBundle).startsWith('desktop-project-lifecycle-'));
      await fs.rm(resolvedBundle, { recursive: true, force: true });
    }
  });

  const fixture = await createFixture(path.join(base, 'host'));
  const assets = path.join(base, 'assets');
  await fs.mkdir(assets);
  await fs.writeFile(path.join(assets, 'index.html'), '<!doctype html><html><head><title>Isolated project lifecycle</title></head><body>Fixture</body></html>');
  await fs.mkdir(path.resolve('.crossnode'), { recursive: true });
  bundleDirectory = await fs.mkdtemp(path.resolve('.crossnode/desktop-project-lifecycle-'));
  const bundle = await buildDesktopHost(path.join(bundleDirectory, 'workbench-host.mjs'));
  function start(): DesktopFixtureProcess {
    const child = spawn(process.execPath, [bundle, '--desktop', '--config', fixture.hostFile], {
      windowsHide: true,
      env: { ...process.env, CROSSNODE_SERVICE_DIR: serviceDirectory, CROSSNODE_WORKBENCH_ASSETS: assets, CROSSNODE_NATIVE_BROWSER: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '', stdout = '';
    child.stdin.on('error', () => {});
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-65536); });
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const launched = new Promise<string>((resolve, reject) => {
      child.stdout.on('data', chunk => {
        stdout += chunk;
        let boundary;
        while ((boundary = stdout.indexOf('\n')) >= 0) {
          const line = stdout.slice(0, boundary); stdout = stdout.slice(boundary + 1);
          const message = JSON.parse(line);
          if (typeof message.desktop_launch === 'string') resolve(message.desktop_launch);
        }
      });
      void exited.then(() => reject(new Error('Exited before desktop launch: ' + stderr)), reject);
    });
    void launched.catch(() => {});
    const running = { child, exited, launched, stderr: () => stderr };
    children.push(running);
    return running;
  }

  const app = start();
  const launch = await app.launched;
  const response = await fetch(launch, { redirect: 'manual' });
  assert.equal(response.status, 303);
  let endpoint = new URL(launch).origin;
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  let headers = { cookie, origin: endpoint, 'X-Crossnode-Control': '1', 'Content-Type': 'application/json' };
  const rpc = async (method: string, params: unknown = {}) => {
    const result = await fetch(endpoint + '/api/v1/rpc', { method: 'POST', headers, body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }) });
    const body = await result.json() as any;
    assert.equal(result.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true, JSON.stringify(body));
    return body.data;
  };
  const snapshot = async () => {
    const result = await fetch(endpoint + '/api/snapshot', { headers });
    return { status: result.status, body: await result.json() as any };
  };
  const projectId = fixture.config.workspace.id;
  assert.equal((await snapshot()).body.workspace.id, projectId);
  const projects = await rpc('projects.list') as Array<{ id: string; open: boolean; can_close?: boolean; is_primary?: boolean }>;
  assert.equal(projects.some(project => 'is_primary' in project || 'can_close' in project), false);
  assert.equal((await rpc('projects.remove', { project_id: projectId })).removed, true);
  assert.deepEqual(await rpc('projects.list'), []);
  assert.ok(await rpc('system.preferences.get'));
  const closed = await snapshot();
  assert.equal(closed.status, 404);
  assert.equal(closed.body.error.code, 'NOT_FOUND');
  assert.equal(app.child.exitCode, null, 'removing the initial project does not stop the desktop application');
  await assert.rejects(fs.access(path.join(fixture.state, 'host.lock')), { code: 'ENOENT' });
  await fs.access(path.join(fixture.state, 'workbench-runtime', 'host.lock'));

  const second = start();
  const outcome = await Promise.race([
    second.exited.then(code => ({ kind: 'exit', code })),
    second.launched.then(() => ({ kind: 'launched', code: null }), () => second.exited.then(code => ({ kind: 'exit', code }))),
  ]);
  assert.equal(outcome.kind, 'exit', 'a second application must not launch while the initial project is closed');
  assert.notEqual(outcome.code, 0);
  assert.match(second.stderr(), /BUSY|exclusive Windows state handle|State directory is locked/);
  assert.ok(await rpc('system.preferences.get'), 'the rejected second process leaves the first application usable');

  const reopened = await rpc('projects.register', { id: 'restore-initial', name: 'Restore initial', root: fixture.config.workspace.root });
  assert.equal(reopened.id, projectId);
  const legacy = await snapshot();
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.workspace.id, projectId);
  await fs.access(path.join(fixture.state, 'host.lock'));
  app.child.stdin.end('shutdown\n');
  assert.equal(await app.exited, 0, app.stderr());
  for (const name of ['host.lock', 'ready.json', 'workbench-launch.json', 'workbench-runtime/host.lock'])
    await assert.rejects(fs.access(path.join(fixture.state, name)), { code: 'ENOENT' });
  assert.ok(requests.includes('application.release'));

  // Reusing the same complete bundle/config proves both application and reopened
  // project locks were released, without generating another build or model call.
  const next = start();
  const nextLaunch = await next.launched;
  endpoint = new URL(nextLaunch).origin;
  const nextOwner = await fetch(nextLaunch, { redirect: 'manual' });
  headers = { ...headers, cookie: nextOwner.headers.get('set-cookie')!.split(';')[0], origin: endpoint };
  await rpc('system.preferences.set', { last_route: { project_id: projectId, view: 'sessions', item: 'chat-last' } });
  assert.deepEqual(await rpc('projects.remove', { project_id: projectId }), { removed: true, project_id: projectId });
  assert.deepEqual(await rpc('projects.list'), []);
  assert.equal((await rpc('system.preferences.get')).last_route, null);
  next.child.stdin.end('shutdown\n');
  assert.equal(await next.exited, 0, next.stderr());
  for (const name of ['host.lock', 'workbench-runtime/host.lock'])
    await assert.rejects(fs.access(path.join(fixture.state, name)), { code: 'ENOENT' });

  const afterRemoval = start();
  const removedLaunch = await afterRemoval.launched;
  endpoint = new URL(removedLaunch).origin;
  const removedOwner = await fetch(removedLaunch, { redirect: 'manual' });
  headers = { ...headers, cookie: removedOwner.headers.get('set-cookie')!.split(';')[0], origin: endpoint };
  assert.deepEqual(await rpc('projects.list'), [], 'restarting does not resurrect the removed initial project');
  await assert.rejects(fs.access(path.join(fixture.state, 'ready.json')), { code: 'ENOENT' });
  await fs.access(path.join(fixture.config.workspace.root, 'arithmetic.mjs'));
  const restored = await rpc('projects.register', { id: 'new-candidate', name: 'Restored', root: fixture.config.workspace.root });
  assert.equal(restored.id, projectId, 're-adding the same folder restores the original project identity');
  assert.equal((await snapshot()).body.workspace.id, projectId);
  afterRemoval.child.stdin.end('shutdown\n');
  assert.equal(await afterRemoval.exited, 0, afterRemoval.stderr());
  for (const name of ['host.lock', 'workbench-runtime/host.lock'])
    await assert.rejects(fs.access(path.join(fixture.state, name)), { code: 'ENOENT' });
  t.diagnostic('Project removal and restoration, restart persistence, application locking and clean exit verified with synthetic fixtures only.');
});
