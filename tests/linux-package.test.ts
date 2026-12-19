import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

// makepkg check() supplies the actual staged runtime, before fakeroot packaging.
const runtime = process.env.CROSSNODE_TEST_RUNTIME;
test('Arch launcher opens fresh XDG storage, serves the packaged UI once authenticated and shuts down',
  { skip: process.platform !== 'linux' || !runtime, timeout: 60000 }, async t => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-arch-'));
    const root = await fs.realpath(runtime!);
    const mode = (await fs.stat(root)).mode & 0o777;
    t.after(async () => {
      await fs.chmod(root, mode);
      await fs.rm(home, { recursive: true, force: true });
    });
    await fs.chmod(root, mode & ~0o222);
    const env = {
      PATH: process.env.PATH, HOME: home, CROSSNODE_NODE: process.execPath,
      CROSSNODE_ROOT: root, XDG_DATA_HOME: path.join(home, 'data with spaces'),
      XDG_RUNTIME_DIR: path.join(home, 'run'),
    };
    const child = spawn('/bin/bash', ['packaging/arch/crossnode-launcher.sh', '--browser', '--no-open'], { env });
    const exited = once(child, 'close');
    t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
    let diagnostics = '';
    child.stderr.on('data', bytes => { diagnostics += bytes; });
    const lines = createInterface({ input: child.stdout });
    const first = await lines[Symbol.asyncIterator]().next();
    assert.equal(first.done, false, 'Host did not reach ready');
    const ready = JSON.parse(first.value!);
    assert.equal(ready.status, 'ready');
    const storage = path.join(env.XDG_DATA_HOME, 'CrossnodeWorkstation/installed/stable');
    assert.equal(ready.launch_file, path.join(storage, 'state/workbench-launch.json'));
    assert.equal((await fs.stat(ready.launch_file)).mode & 0o777, 0o600);
    const { launch_url } = JSON.parse(await fs.readFile(ready.launch_file, 'utf8'));
    assert.equal(first.value!.includes('/launch/'), false);
    assert.equal(new URL(launch_url).origin, ready.endpoint);
    assert.ok(!(await fetch(ready.endpoint)).ok);
    const login = await fetch(launch_url, { redirect: 'manual' });
    assert.equal(login.status, 303);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const page = await fetch(ready.endpoint, { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<html/i);
    assert.ok(!(await fetch(launch_url, { redirect: 'manual' })).ok);
    child.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null]);
    assert.equal(diagnostics.includes('/launch/'), false);
    for (const file of ['host.lock', 'workbench-runtime/host.lock', 'workbench-launch.json', 'ready.json'])
      await assert.rejects(fs.access(path.join(storage, 'state', file)), { code: 'ENOENT' });
    await fs.access(path.join(storage, 'installed-config.json'));
    await fs.access(path.join(root, 'packages/p0-host/src/documents-worker.ts'));
    await fs.access(path.join(root, 'scripts/connection-service.ts'));
    await fs.access(path.join(root, 'dist/native/connection-worker.mjs'));
    await assert.rejects(fs.access(path.join(root, '.crossnode')), { code: 'ENOENT' });
  });
