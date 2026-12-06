import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  sessionTimeoutSchema,
  startSessionDeadline,
} from '../packages/agent-host/src/session-time-limit.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

test('Session time limits distinguish omitted legacy limits, explicit unlimited and large safe durations', async () => {
  assert.equal(sessionTimeoutSchema.parse(undefined), 600000);
  assert.equal(sessionTimeoutSchema.parse(null), null);
  assert.equal(sessionTimeoutSchema.parse(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  for (const value of [0, -1, 999, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(sessionTimeoutSchema.safeParse(value).success, false);
  let fired = 0;
  const cancelLarge = startSessionDeadline(Number.MAX_SAFE_INTEGER, () => fired++);
  const cancelUnlimited = startSessionDeadline(null, () => fired++);
  try {
    await delay(60);
    assert.equal(fired, 0, 'large duration must not overflow into an immediate timeout');
  } finally {
    cancelLarge();
    cancelUnlimited();
  }
});

const claudeFixture = `
import {createInterface} from 'node:readline';
const send=value=>console.log(JSON.stringify(value));
createInterface({input:process.stdin}).on('line',line=>{
 const message=JSON.parse(line);
 if(message.type==='control_request'){send({type:'control_response',response:{subtype:'success',request_id:message.request_id,response:{}}});return;}
 if(message.type!=='user')return;
 send({type:'system',subtype:'init',session_id:'fake-native'});
 send({...message,session_id:'fake-native'});
 if(message.message.content[0].text!=='wait')setTimeout(()=>send({type:'result',subtype:'success',session_id:'fake-native',is_error:false,result:'fixture only'}),250);
});
`;
const codexFixture = `
import {createInterface} from 'node:readline';
const send=value=>console.log(JSON.stringify(value));
const finish=status=>send({method:'turn/completed',params:{threadId:'fake-thread',turn:{id:'fake-turn',status}}});
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);
  if(m.method==='initialize')send({id:m.id,result:{}});
  if(m.method==='config/read')send({id:m.id,result:{config:{}}});
  if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'fake-thread'}}});
  if(m.method==='turn/start'){
    send({id:m.id,result:{turn:{id:'fake-turn'}}});
    send({method:'turn/started',params:{threadId:'fake-thread',turn:{id:'fake-turn'}}});
    if(m.params.input[0].text!=='wait')setTimeout(()=>finish('completed'),250);
  }
  if(m.method==='turn/interrupt'){send({id:m.id,result:{}});finish('interrupted');}
});
`;

for (const provider of ['claude', 'codex'] as const) {
  test(
    `${provider} runner supports unlimited completion, explicit timeout and manual cancellation`,
    { timeout: 20000 },
    async (t) => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-runner-limit-'));
      const fixture = path.join(directory, 'fake.mjs');
      const bridge = path.join(directory, 'bridge.json');
      const mcp = path.join(directory, 'mcp.json');
      await fs.writeFile(fixture, provider === 'claude' ? claudeFixture : codexFixture);
      await fs.writeFile(
        bridge,
        JSON.stringify({
          endpoint: 'http://127.0.0.1:1',
          token_file: path.join(directory, 'unused.token'),
        }),
      );
      await fs.writeFile(
        mcp,
        JSON.stringify({ mcpServers: { crossnode: { env: { CROSSNODE_BRIDGE_CONFIG: bridge } } } }),
      );
      t.after(async () => {
        assert.equal(await fs.realpath(directory), path.resolve(directory));
        assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith('crossnode-runner-limit-'));
        await fs.rm(directory, { recursive: true });
      });
      let inputNo = 0;
      async function run(timeout: number | null, manual = false) {
        const inputFile = path.join(directory, `input-${inputNo++}.json`);
        await fs.writeFile(
          inputFile,
          JSON.stringify({
            provider,
            executable: process.execPath,
            executable_args: [fixture],
            mcp_config: mcp,
            prompt: timeout === 1000 || manual ? 'wait' : 'finish',
            monitor_stdin: true,
            timeout_ms: timeout,
          }),
        );
        const runner = provider === 'claude' ? 'session-runner.ts' : 'codex-runner.ts';
        const child = spawn(
          process.execPath,
          [path.join(root, 'packages/agent-host/src', runner), inputFile],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
        );
        const events: Array<Record<string, any>> = [];
        let stdout = '',
          stderr = '',
          cancelled = false;
        const guard = setTimeout(() => child.kill(), 8000);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (text) => (stderr += text));
        child.stdout.on('data', (text) => {
          stdout += text;
          let end;
          while ((end = stdout.indexOf('\n')) >= 0) {
            const value = JSON.parse(stdout.slice(0, end));
            stdout = stdout.slice(end + 1);
            events.push(value);
            if (
              manual &&
              !cancelled &&
              (value.type === 'system' || value.method === 'turn/started')
            ) {
              cancelled = true;
              child.stdin.end('cancel\n');
            }
          }
        });
        const code = await new Promise<number | null>((resolve, reject) => {
          child.once('error', reject);
          child.once('close', resolve);
        }).finally(() => clearTimeout(guard));
        const terminal = events.find((e) => e.type === 'crossnode.exit');
        assert.ok(terminal, 'runner must emit a terminal record: ' + stderr);
        assert.equal(stderr.includes('TimeoutOverflowWarning'), false);
        return { code, events, terminal };
      }
      const completed = await run(null);
      assert.equal(completed.code, 0);
      assert.equal(completed.terminal.exit_code, 0);
      assert.equal(completed.terminal.stop_reason, null);
      assert.equal(
        completed.events.some((e) => e.code === 'SESSION_TIMEOUT'),
        false,
      );
      const long = await run(Number.MAX_SAFE_INTEGER);
      assert.equal(long.code, 0);
      assert.equal(long.terminal.stop_reason, null);
      const timed = await run(1000);
      assert.notEqual(timed.code, 0);
      assert.notEqual(timed.terminal.exit_code, 0);
      assert.notEqual(timed.terminal.exit_code, null);
      assert.equal(timed.terminal.stop_reason, 'timeout');
      assert.equal(timed.terminal.cancelled, false);
      assert.equal(timed.events.filter((e) => e.code === 'SESSION_TIMEOUT').length, 1);
      const cancelled = await run(null, true);
      assert.equal(cancelled.terminal.stop_reason, 'cancelled');
      assert.equal(cancelled.terminal.cancelled, true);
      assert.equal(
        cancelled.events.some((e) => e.code === 'SESSION_TIMEOUT'),
        false,
      );
    },
  );
}
