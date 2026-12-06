import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { controlFilename } from '../packages/agent-host/src/runtime-control.ts';

test(
  'A real v3 worker reads the independent control inbox while awaiting its Codex turn',
  { timeout: 10000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-worker-control-'));
    const lease = 'c'.repeat(48),
      command = path.join(directory, 'command.json'),
      bootstrap = path.join(directory, 'bootstrap.json');
    const cli = path.join(directory, 'fake-codex.mjs'),
      log = path.join(directory, 'native.log');
    const token = path.join(directory, 'source.token'),
      bridge = path.join(directory, 'source.bridge.json'),
      mcp = path.join(directory, 'source.mcp.json');
    await fs.writeFile(token, 'synthetic'.repeat(10));
    await fs.writeFile(
      bridge,
      JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: token }),
    );
    await fs.writeFile(
      mcp,
      JSON.stringify({
        mcpServers: {
          crossnode: {
            command: process.execPath,
            args: ['synthetic-unused-mcp.mjs'],
            env: { CROSSNODE_BRIDGE_CONFIG: bridge },
          },
        },
      }),
    );
    await fs.writeFile(
      bootstrap,
      JSON.stringify({
        command_file: command,
        runtime_directory: directory,
        parent_stdin: true,
        protocol_version: 3,
        control_lease: lease,
      }),
    );
    await fs.writeFile(
      cli,
      `
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const emit=value=>process.stdout.write(JSON.stringify(value)+'\\n');
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);if(!m.id)return;
  appendFileSync(${JSON.stringify(log)},JSON.stringify({method:m.method,params:m.params})+'\\n');
  let result={};
  if(m.method==='config/read')result={config:{}};
  if(m.method==='thread/start')result={thread:{id:'thread-native'}};
  if(m.method==='turn/start')result={turn:{id:'turn-native'}};
  if(m.method==='turn/steer')result={turnId:m.params.expectedTurnId};
  emit({id:m.id,result});
  if(m.method==='turn/steer')setTimeout(()=>emit({method:'turn/completed',params:{threadId:'thread-native',turn:{id:'turn-native',status:'completed'}}}),60);
});`,
    );
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url)),
        bootstrap,
      ],
      { windowsHide: true, cwd: directory, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    t.after(async () => {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 1500);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
      assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-worker-control-'));
      await fs.rm(directory, { recursive: true, force: true });
    });
    const frames: any[] = [];
    let buffered = '',
      errors = '';
    child.stdout.on('data', (bytes: Buffer) => {
      buffered += bytes.toString();
      let newline;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        frames.push(JSON.parse(buffered.slice(0, newline)));
        buffered = buffered.slice(newline + 1);
      }
    });
    child.stderr.on('data', (bytes: Buffer) => {
      errors += bytes.toString();
    });
    async function until(predicate: () => boolean) {
      for (let i = 0; i < 400; i++) {
        if (predicate()) return;
        if (child.exitCode !== null) throw new Error('Worker exited: ' + errors);
        await delay(10);
      }
      throw new Error('Worker control fixture timed out: ' + errors);
    }
    await until(() => frames.some((frame) => frame.type === 'crossnode.runtime.ready'));
    assert.equal(
      frames.find((frame) => frame.type === 'crossnode.runtime.ready').protocol_version,
      3,
    );
    await fs.writeFile(
      command + '.tmp',
      JSON.stringify({
        id: 'session-one',
        input: {
          provider: 'codex',
          executable: process.execPath,
          executable_args: [cli],
          mcp_config: mcp,
          prompt: 'hold this turn',
        },
      }),
    );
    await fs.rename(command + '.tmp', command);
    await until(() =>
      frames.some(
        (frame) =>
          frame.type === 'crossnode.runtime.control_capability' && frame.capability.supported,
      ),
    );
    assert.equal(
      frames.some((frame) => frame.type === 'crossnode.runtime.done'),
      false,
    );
    const filename = path.join(directory, controlFilename(lease, 'interjection-one'));
    await fs.writeFile(
      filename + '.tmp',
      JSON.stringify({
        lease,
        session_id: 'session-one',
        id: 'interjection-one',
        text: 'adjust the task',
        sequence: 1,
        expires_at: Date.now() + 5000,
      }),
      { mode: 0o600 },
    );
    await fs.rename(filename + '.tmp', filename);
    await until(() => frames.some((frame) => frame.type === 'crossnode.runtime.control_receipt'));
    const receipt = frames.find((frame) => frame.type === 'crossnode.runtime.control_receipt');
    assert.equal(receipt.result.status, 'accepted');
    assert.equal(receipt.session_id, 'session-one');
    assert.equal(receipt.lease, lease);
    await until(() => frames.some((frame) => frame.type === 'crossnode.runtime.done'));
    assert.equal(
      frames.find((frame) => frame.type === 'crossnode.runtime.done').status,
      'completed',
    );
    const calls = (await fs.readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(calls.filter((call) => call.method === 'turn/start').length, 1);
    const steering = calls.filter((call) => call.method === 'turn/steer');
    assert.equal(steering.length, 1);
    assert.equal(steering[0].params.expectedTurnId, 'turn-native');
    assert.equal(steering[0].params.input[0].text, 'adjust the task');
  },
);
