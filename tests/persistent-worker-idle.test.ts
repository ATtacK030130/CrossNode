import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

test('an idle worker waits for inbox changes instead of scanning its command 25 times per second', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'persistent-idle-fixture-'));
  const command = path.join(directory, 'command.json'), bootstrap = path.join(directory, 'bootstrap.json');
  const counts = path.join(directory, 'stat-count.txt'), preload = path.join(directory, 'count.mjs');
  await fs.writeFile(bootstrap, JSON.stringify({ command_file: command, runtime_directory: directory, parent_stdin: true, protocol_version: 2 }));
  await fs.writeFile(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
let count=0;const stat=fs.promises.stat;fs.promises.stat=async function(file,...args){if(file===${JSON.stringify(command)})count++;return stat.call(this,file,...args);};syncBuiltinESMExports();
process.once('exit',()=>fs.writeFileSync(${JSON.stringify(counts)},String(count)));`);
  const runner = fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url));
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, runner, bootstrap], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  child.stderr.on('data', bytes => { errors += bytes; });
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.on('data', bytes => { output += bytes; if (output.includes('crossnode.runtime.ready')) resolve(); });
    child.once('error', reject);
  });
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  const timeout = setTimeout(() => child.kill(), 6000);
  t.after(async () => {
    child.stdin.end(); if (child.exitCode === null) child.kill(); await closed; clearTimeout(timeout);
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    await fs.rm(directory, { recursive: true });
  });
  await ready;
  await delay(1250);
  child.stdin.end();
  assert.equal(await closed, 0, errors);
  const count = Number(await fs.readFile(counts, 'utf8'));
  assert.ok(count >= 1 && count <= 3, 'expected initial read plus bounded fallback, got ' + count);
});
