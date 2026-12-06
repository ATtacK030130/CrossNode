import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { windowsExecution } from '../packages/p0-host/src/windows-executor.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => Promise<boolean> | boolean) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > 7000) throw new Error('Native execution condition timed out');
    await pause(25);
  }
}
const win = { skip: process.platform !== 'win32', timeout: 20000 };

test(
  'Windows Host lock survives stale files and releases after an actual Host process crash',
  win,
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-host-crash-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    await fs.writeFile(
      path.join(fixture.state, 'host.lock'),
      'stale marker from a stopped prototype',
    );
    const child = spawn(
      process.execPath,
      [
        new URL('../packages/p0-host/src/main.ts', import.meta.url).pathname.replace(
          /^\/(.:)/,
          '$1',
        ),
        '--config',
        fixture.hostFile,
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let output = '';
    child.stdout.on('data', (b) => (output += b));
    child.stderr.on('data', () => {});
    const closed = new Promise((resolve) => child.once('close', resolve));
    t.after(async () => {
      child.kill();
      await closed;
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-host-crash-'));
      await fs.rm(directory, { recursive: true });
    });
    await until(() => output.includes('listening'));
    await assert.rejects(Host.open(fixture.config), { code: 'BUSY' });
    child.kill();
    await closed;
    await until(() =>
      fs.access(path.join(fixture.state, 'host.lock')).then(
        () => false,
        () => true,
      ),
    );
    const reopened = await Host.open(fixture.config);
    await reopened.close();
  },
);

test(
  'Windows supervisor preserves quoted Unicode arguments, output and exit code',
  win,
  async () => {
    let stdout = '',
      stderr = '';
    const args = ['中文 folder', '', 'a"b', 'trailing\\', '\\"'];
    const run = windowsExecution(
      process.execPath,
      [
        '-e',
        'console.log(JSON.stringify(process.argv.slice(1)));console.error("error-stream");process.exit(7)',
        ...args,
      ],
      process.cwd(),
      commandEnvironment(),
      (stream, data) => {
        if (stream === 'stdout') stdout += data;
        else stderr += data;
      },
    );
    await new Promise((resolve) => run.child.once('close', resolve));
    assert.equal(run.error, null);
    assert.equal(run.started, true);
    assert.equal(run.exitCode, 7);
    assert.deepEqual(JSON.parse(stdout), args);
    assert.match(stderr, /error-stream/);
  },
);

for (const mode of ['cancel', 'supervisor-death', 'root-exit', 'parent-death'] as const) {
  test('Windows Job Object contains descendants on ' + mode, win, async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-native-'));
    const heartbeat = path.join(directory, 'owned.txt'),
      unrelatedBeat = path.join(directory, 'unrelated.txt');
    const writer =
      'const fs=require("node:fs");setInterval(()=>fs.appendFileSync(process.argv[1],"x"),25);';
    const unrelated = spawn(process.execPath, ['-e', writer, unrelatedBeat], {
      windowsHide: true,
      stdio: 'ignore',
    });
    let closeUnrelated = new Promise((resolve) => unrelated.once('close', resolve));
    const source =
      'const {spawn}=require("node:child_process");const p=spawn(process.execPath,["-e",' +
      JSON.stringify(writer) +
      ',' +
      JSON.stringify(heartbeat) +
      '],{detached:true,windowsHide:true,stdio:"ignore"});p.unref();console.log("READY");' +
      (mode === 'root-exit' ? 'setTimeout(()=>process.exit(0),200)' : 'setInterval(()=>{},1000)');
    let output = '';
    let owned: ReturnType<typeof spawn>;
    let execution: ReturnType<typeof windowsExecution> | undefined;
    if (mode === 'parent-death') {
      const owner = path.join(directory, 'owner.mjs');
      await fs.writeFile(
        owner,
        `import { windowsExecution } from ${JSON.stringify(new URL('../packages/p0-host/src/windows-executor.ts', import.meta.url).href)}; windowsExecution(process.execPath, ['-e', ${JSON.stringify(source)}], process.cwd(), process.env, (s,b)=>process.stdout.write(b));`,
      );
      owned = spawn(process.execPath, [owner], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      owned.stdout!.on('data', (b) => (output += b));
    } else {
      execution = windowsExecution(
        process.execPath,
        ['-e', source],
        directory,
        commandEnvironment(),
        (s, b) => (output += b),
      );
      owned = execution.child;
    }
    const closed = new Promise((resolve) => owned.once('close', resolve));
    t.after(async () => {
      if (owned.exitCode === null && owned.signalCode === null) owned.kill();
      await closed;
      unrelated.kill();
      await closeUnrelated;
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-native-'));
      await fs.rm(directory, { recursive: true });
    });
    await until(() => output.includes('READY'));
    await until(() =>
      fs.stat(heartbeat).then(
        (s) => s.size > 0,
        () => false,
      ),
    );
    await until(() =>
      fs.stat(unrelatedBeat).then(
        (s) => s.size > 0,
        () => false,
      ),
    );
    if (mode === 'cancel') owned.stdin!.end('C');
    if (mode === 'supervisor-death' || mode === 'parent-death') owned.kill();
    await closed;
    await pause(150);
    const ownedSize = (await fs.stat(heartbeat)).size,
      otherSize = (await fs.stat(unrelatedBeat)).size;
    await pause(200);
    assert.equal((await fs.stat(heartbeat)).size, ownedSize, 'owned descendant must stop');
    assert.ok(
      (await fs.stat(unrelatedBeat)).size > otherSize,
      'unrelated node process must survive',
    );
    if (mode === 'root-exit') assert.equal(execution!.exitCode, 0);
  });
}
