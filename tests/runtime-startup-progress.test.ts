import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createDshRuntime, runDsh } from '../packages/agent-host/src/dsh.ts';
import { createCodexRuntime, runCodex } from '../packages/agent-host/src/codex.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';

// A protocol fixture only. No provider credentials, network access or model.
const source = String.raw`
import { createInterface } from 'node:readline';
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
if (process.argv.includes('generate-json-schema')) {
 const out = process.argv[process.argv.indexOf('--out') + 1];
 const fs = await import('node:fs/promises');
 await fs.mkdir(out + '/v2', { recursive: true });
 await fs.writeFile(out + '/v2/ThreadResumeParams.json', JSON.stringify({ properties: { dynamicTools: { type: 'array' } } }));
 await fs.writeFile(out + '/v2/ThreadForkParams.json', JSON.stringify({ properties: { dynamicTools: { type: 'array' } } }));
 process.exit(0);
}
let count=0,sessionId='saved-native',threadId='saved-native';
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{models:[]}}});
 if(m.type==='user'){
  send({type:'system',subtype:'init',session_id:sessionId});
  send({...m,session_id:sessionId});
  send({type:'result',subtype:'success',is_error:false,session_id:sessionId,uuid:'result-'+(++count),result:'synthetic only'});
 }
 if(m.method==='initialize'){
  if(process.argv.includes('--profile'))send({method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info']}});
  send({id:m.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'}}});
 }
 if(m.method==='config/read')send({id:m.id,result:{config:{},layers:[],origins:{}}});
 if(m.method==='configRequirements/read')send({id:m.id,result:{requirements:null}});
 if(m.method==='thread/start'||m.method==='thread/resume'){
  threadId=m.params.threadId??threadId;
  send({id:m.id,result:{thread:{id:threadId}}});
 }
 if(m.method==='turn/start'){
  const id='turn-'+(++count);
  send({id:m.id,result:{turn:{id}}});
  send({method:'turn/started',params:{threadId,turn:{id}}});
  send({method:'turn/completed',params:{threadId,turn:{id,status:'completed'}}});
 }
 if(m.method==='session/resume'){
  sessionId=m.params.sessionId;
  send({id:m.id,result:{}});
 }
 if(m.method==='session/prompt'){
  sessionId=m.params.sessionId;
  const id='message-'+(++count);
  send({id:m.id,result:{messageId:id}});
  send({method:'session.event',params:{sessionId,event:{type:'agent/inbox/spliced',seq:count*2,data:{inserted:[{id}]}}}});
  send({method:'session.event',params:{sessionId,event:{type:'turn/end',seq:count*2+1,data:{reason:{kind:'completed'}}}}});
 }
 if(m.method==='session/wait')send({id:m.id,result:{}});
 if(m.method==='shutdown'){
  send({id:m.id,result:{}});
  process.exit(0);
 }
});
`;

for (const provider of ['dsh', 'codex', 'claude'] as const) {
  test(
    `${provider} emits real startup, resume and per-message submission phases without repeating startup on reuse`,
    { timeout: 10000 },
    async (t) => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-startup-progress-'));
      const script = path.join(directory, 'fake-cli.mjs');
      const mcp = path.join(directory, 'mcp.json');
      const phases: string[] = [];
      const records: Record<string, any>[] = [];
      const progress = (phase: string) => phases.push(phase);
      let runtime:
        | {
            close(): Promise<void>;
            prompt(input: {
              prompt: string;
              signal: AbortSignal;
              emit(event: Record<string, any>): void;
            }): Promise<{ status: string }>;
          }
        | undefined;
      t.after(async () => {
        await runtime?.close();
        assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith('crossnode-startup-progress-'));
        await fs.rm(directory, { recursive: true });
      });
      await fs.writeFile(script, source);
      await fs.writeFile(
        mcp,
        JSON.stringify({
          mcpServers: {
            crossnode: {
              command: process.execPath,
              args: ['bridge-fixture.mjs'],
              env: { CROSSNODE_BRIDGE_CONFIG: path.join(directory, 'bridge.json') },
            },
          },
        }),
      );
      const base = {
        executable: process.execPath,
        executableArgs: [script],
        cwd: directory,
        resume: 'saved-native',
        model: 'fixture-model',
        signal: AbortSignal.timeout(8000),
        progress,
        stderr() {},
      };
      runtime =
        provider === 'dsh'
          ? await createDshRuntime({
              ...base,
              mcpConfig: mcp,
              dsh: {
                home: path.join(directory, 'controlled-dsh'),
                profile: 'crossnode',
                provider: 'deepseek-official',
                patches: [],
              },
              environment: { ...process.env },
            })
          : provider === 'codex'
            ? await createCodexRuntime({ ...base, env: { ...process.env } })
            : await createClaudeRuntime({ ...base, mcpConfig: mcp, env: { ...process.env } });
      assert.deepEqual(phases, ['starting_cli', 'initializing_agent', 'restoring_session']);
      for (const prompt of ['first private prompt', 'second private prompt']) {
        const events: Record<string, any>[] = [];
        assert.equal(
          (
            await runtime.prompt({
              prompt,
              signal: AbortSignal.timeout(5000),
              emit: (event) => events.push(event),
            })
          ).status,
          'completed',
        );
        const emitted = events.filter((event) => event.method === 'crossnode/runtimeProgress');
        assert.deepEqual(emitted, [
          ...(provider === 'claude' ? [{method:'crossnode/runtimeProgress',params:{phase:'validating_message',provider}}] : []),
          {
            method: 'crossnode/runtimeProgress',
            params: { phase: 'submitting_message', provider },
          },
          { method: 'crossnode/runtimeProgress', params: { phase: 'waiting_model', provider } },
        ]);
        records.push(...emitted);
      }
      assert.equal(phases.filter((phase) => phase === 'starting_cli').length, 1);
      assert.ok(!JSON.stringify({ phases, records }).includes('private prompt'));
      assert.ok(!JSON.stringify(records).includes(directory));
    },
  );
}

for (const provider of ['dsh', 'codex'] as const) {
  test(
    `${provider} one-shot wrapper publishes startup facts before native session events`,
    { timeout: 10000 },
    async (t) => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-startup-wrapper-'));
      t.after(async () => {
        assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith('crossnode-startup-wrapper-'));
        await fs.rm(directory, { recursive: true });
      });
      const script = path.join(directory, 'fake-cli.mjs');
      const mcp = path.join(directory, 'mcp.json');
      await fs.writeFile(script, source);
      await fs.writeFile(
        mcp,
        JSON.stringify({
          mcpServers: {
            crossnode: {
              command: process.execPath,
              args: ['bridge-fixture.mjs'],
              env: { CROSSNODE_BRIDGE_CONFIG: path.join(directory, 'bridge.json') },
            },
          },
        }),
      );
      const events: Record<string, any>[] = [];
      const options = {
        executable: process.execPath,
        executableArgs: [script],
        cwd: directory,
        model: 'fixture-model',
        prompt: 'synthetic only',
        signal: AbortSignal.timeout(8000),
        emit: (event: Record<string, any>) => events.push(event),
        stderr() {},
      };
      const result =
        provider === 'dsh'
          ? await runDsh({
              ...options,
              mcpConfig: mcp,
              dsh: {
                home: path.join(directory, 'controlled-dsh'),
                profile: 'crossnode',
                provider: 'deepseek-official',
                patches: [],
              },
            })
          : await runCodex(options);
      assert.equal(result.status, 'completed');
      assert.deepEqual(
        events
          .filter((event) => event.method === 'crossnode/runtimeProgress')
          .map((event) => event.params.phase),
        ['starting_cli', 'initializing_agent', 'submitting_message', 'waiting_model'],
      );
      assert.equal(events[0].params.phase, 'starting_cli');
      assert.equal(events[1].params.phase, 'initializing_agent');
    },
  );
}

test(
  'worker reports cold-start and warm-reuse progress under the exact owning message id',
  { timeout: 10000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-startup-worker-'));
    const script = path.join(directory, 'fake-cli.mjs');
    const commandFile = path.join(directory, 'command.json');
    const bootstrap = path.join(directory, 'bootstrap.json');
    const token = path.join(directory, 'source.token');
    const bridge = path.join(directory, 'source.bridge.json');
    const mcp = path.join(directory, 'source.mcp.json');
    await fs.writeFile(script, source);
    await fs.writeFile(token, 'synthetic-token'.repeat(5));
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
            args: ['unused-fixture-mcp.mjs'],
            env: { CROSSNODE_BRIDGE_CONFIG: bridge },
          },
        },
      }),
    );
    await fs.writeFile(
      bootstrap,
      JSON.stringify({
        command_file: commandFile,
        runtime_directory: directory,
        parent_stdin: true,
      }),
    );
    const runner = fileURLToPath(
      new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url),
    );
    const child = spawn(process.execPath, [runner, bootstrap], {
      cwd: directory,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let closed = false;
    const closedPromise = new Promise<void>((resolve) =>
      child.once('close', () => {
        closed = true;
        resolve();
      }),
    );
    t.after(async () => {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 2000);
      try {
        await closedPromise;
      } finally {
        clearTimeout(timer);
      }
      assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-startup-worker-'));
      await fs.rm(directory, { recursive: true });
    });
    const frames: Record<string, any>[] = [];
    let buffered = '',
      stderr = '';
    child.stdout.on('data', (bytes: Buffer) => {
      buffered += bytes.toString('utf8');
      let newline: number;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        frames.push(JSON.parse(buffered.slice(0, newline)));
        buffered = buffered.slice(newline + 1);
      }
    });
    child.stderr.on('data', (bytes: Buffer) => {
      stderr += bytes.toString('utf8');
    });
    const until = async (predicate: () => boolean) => {
      for (let n = 0; n < 400; n++) {
        if (predicate()) return;
        if (closed) throw new Error('Worker exited before progress arrived: ' + stderr);
        await delay(10);
      }
      throw new Error('Worker progress timeout: ' + stderr);
    };
    await until(() => frames.some((frame) => frame.type === 'crossnode.runtime.ready'));
    for (const id of ['first', 'second']) {
      await fs.writeFile(
        commandFile + '.tmp',
        JSON.stringify({
          id,
          input: {
            provider: 'codex',
            executable: process.execPath,
            executable_args: [script],
            mcp_config: mcp,
            prompt: 'private-' + id,
            ...(id === 'second' ? { resume: 'saved-native' } : {}),
          },
        }),
      );
      await fs.rename(commandFile + '.tmp', commandFile);
      await until(() =>
        frames.some((frame) => frame.type === 'crossnode.runtime.done' && frame.id === id),
      );
    }
    const progress = frames.filter(
      (frame) =>
        frame.type === 'crossnode.runtime.event' &&
        frame.event.method === 'crossnode/runtimeProgress',
    );
    assert.deepEqual(
      progress.filter((frame) => frame.id === 'first').map((frame) => frame.event.params.phase),
      ['preparing_bridge', 'starting_cli', 'initializing_agent', 'submitting_message', 'waiting_model'],
    );
    assert.deepEqual(
      progress.filter((frame) => frame.id === 'second').map((frame) => frame.event.params.phase),
      ['preparing_bridge', 'reusing_runtime', 'submitting_message', 'waiting_model'],
    );
    assert.ok(progress.every((frame) => frame.id === 'first' || frame.id === 'second'));
    assert.deepEqual(progress.filter(f=>f.event.startup_timing).map(f=>[f.id,f.event.startup_timing.cli]),
      [['first','cold'],['second','resident']]);
    assert.ok(!JSON.stringify(progress).includes('private-'));
    assert.ok(!JSON.stringify(progress).includes('synthetic-token'));
  },
);
