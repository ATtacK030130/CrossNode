import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

for (const protocolVersion of [undefined, 2] as const) test(
  `persistent worker reuses startup credential refreshes, detects later configuration changes and preserves unknown outcomes (protocol ${protocolVersion ?? 1})`,
  { timeout: 15000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-persistent-worker-'));
    const fake = path.join(directory, 'fake-claude.mjs');
    const nativeConfig = path.join(directory, 'claude-config');
    await fs.mkdir(nativeConfig);
    const credentialsFile = path.join(nativeConfig, '.credentials.json');
    const settingsFile = path.join(nativeConfig, 'settings.json');
    const changeSettingsOnInitialize = path.join(directory, 'change-settings-on-initialize');
    await fs.writeFile(credentialsFile, 'synthetic initial credentials');
    await fs.writeFile(settingsFile, '{}');
    const log = path.join(directory, 'native-log.jsonl');
    const commandFile = path.join(directory, 'command.json');
    const bootstrapFile = path.join(directory, 'bootstrap.json');
    const tokenFile = path.join(directory, 'source.token');
    const bridgeFile = path.join(directory, 'source.bridge.json');
    const mcpFile = path.join(directory, 'source.mcp.json');
    await fs.writeFile(tokenFile, 'synthetic'.repeat(10));
    await fs.writeFile(
      bridgeFile,
      JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: tokenFile }),
    );
    await fs.writeFile(
      mcpFile,
      JSON.stringify({
        mcpServers: {
          crossnode: {
            command: process.execPath,
            args: ['unused-synthetic-mcp.mjs'],
            env: { CROSSNODE_BRIDGE_CONFIG: bridgeFile },
          },
        },
      }),
    );
    await fs.writeFile(
      bootstrapFile,
      JSON.stringify({
        command_file: commandFile,
        runtime_directory: directory,
        parent_stdin: true,
        ...(protocolVersion ? { protocol_version: protocolVersion } : {}),
      }),
    );
    await fs.writeFile(
      fake,
      `
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, unlinkSync } from 'node:fs';
const log = v => appendFileSync(${JSON.stringify(log)}, JSON.stringify(v)+'\\n');
const send = v => process.stdout.write(JSON.stringify(v)+'\\n');
log({type:'boot',pid:process.pid,args:process.argv});
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);
  if(m.type==='control_request'){
    if(m.request.subtype==='initialize'){
      appendFileSync(${JSON.stringify(credentialsFile)},'\\nsynthetic startup refresh');
      if(existsSync(${JSON.stringify(changeSettingsOnInitialize)})){
        appendFileSync(${JSON.stringify(settingsFile)},'\\n ');
        unlinkSync(${JSON.stringify(changeSettingsOnInitialize)});
      }
    }
    send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
  }
  if(m.type!=='user')return;
  log({type:'prompt',uuid:m.uuid});
  send({type:'system',subtype:'init',session_id:'native-worker'});
  send({...m,session_id:'native-worker'});
  if(m.message.content[0].text==='drop'){process.exit(7);return;}
  send({type:'assistant',session_id:'native-worker',message:{content:[{type:'text',text:'synthetic reply'}]}});
  send({type:'result',subtype:'success',is_error:false,session_id:'native-worker',uuid:m.uuid+'-result',result:'done'});
});
`,
    );
    const runner = fileURLToPath(
      new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url),
    );
    const child = spawn(process.execPath, [runner, bootstrapFile], {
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
      assert.ok(path.basename(directory).startsWith('crossnode-persistent-worker-'));
      await fs.rm(directory, { recursive: true });
    });
    const frames: Record<string, any>[] = [];
    let pending = '',
      stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      let end: number;
      while ((end = pending.indexOf('\n')) >= 0) {
        frames.push(JSON.parse(pending.slice(0, end)));
        pending = pending.slice(end + 1);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const until = async (predicate: () => boolean) => {
      for (let i = 0; i < 400; i++) {
        if (predicate()) return;
        if (closed) throw new Error('Worker closed unexpectedly: ' + stderr);
        await delay(10);
      }
      throw new Error('Worker did not reach expected state: ' + stderr);
    };
    const send = async (id: string, prompt = 'synthetic') => {
      const temp = commandFile + '.tmp';
      await fs.writeFile(
        temp,
        JSON.stringify({
          id,
          input: {
            provider: 'claude',
            executable: process.execPath,
            executable_args: [fake],
            mcp_config: mcpFile,
            prompt,
            runtime: { native_config: { kind: 'claude', config_dir: nativeConfig } },
            ...(id !== 'one' ? { resume: 'native-worker' } : {}),
          },
        }),
      );
      await fs.rename(temp, commandFile);
    };
    const done = (id: string) =>
      frames.find((frame) => frame.type === 'crossnode.runtime.done' && frame.id === id);
    const history = async () =>
      (await fs.readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    await until(() => frames.some((frame) => frame.type === 'crossnode.runtime.ready'));
    await send('one');
    await until(() => !!done('one'));
    assert.equal(done('one')?.status, 'completed');
    assert.equal(done('one')?.reusable, true);
    assert.equal(done('one')?.model_started, true);
    assert.equal(frames.filter((frame) => frame.type === 'crossnode.runtime.accepted' && frame.id === 'one').length,
      protocolVersion === 2 ? 1 : 0);
    if (protocolVersion === 2)
      assert.ok(frames.findIndex((frame) => frame.type === 'crossnode.runtime.accepted' && frame.id === 'one') <
        frames.findIndex((frame) => frame.type === 'crossnode.runtime.event' && frame.id === 'one'));
    await send('one');
    await delay(100);
    assert.equal((await history()).filter((row) => row.type === 'prompt').length, 1);
    assert.equal(frames.filter((frame) => frame.type === 'crossnode.runtime.accepted' && frame.id === 'one').length,
      protocolVersion === 2 ? 1 : 0);
    await send('two');
    await until(() => !!done('two'));
    assert.equal(done('two')?.status, 'completed');
    assert.equal((await history()).filter((row) => row.type === 'boot').length, 1);
    assert.equal(frames.some(frame=>frame.type==='crossnode.runtime.event'&&frame.id==='two'&&
      frame.event?.method==='crossnode/runtimeProgress'&&frame.event?.params?.phase==='reusing_runtime'),true,
      'credentials refreshed by initialize do not force a second CLI');
    await fs.appendFile(credentialsFile, '\nexternal account change');
    await send('credentials-change');
    await until(() => !!done('credentials-change'));
    assert.equal(done('credentials-change')?.status, 'completed');
    assert.equal((await history()).filter((row) => row.type === 'boot').length, 2,
      'external credential changes after initialization still replace the CLI');
    assert.equal(frames.some(frame=>frame.type==='crossnode.runtime.event'&&frame.id==='credentials-change'&&
      frame.event?.method==='crossnode/runtimeDecision'&&frame.event?.params?.reason==='configuration_changed'),true);
    await fs.writeFile(changeSettingsOnInitialize, 'synthetic request');
    await fs.appendFile(fake, '\n// externally updated entry script\n');
    await send('three');
    await until(() => !!done('three'));
    assert.equal(done('three')?.status, 'completed');
    const boots = (await history()).filter((row) => row.type === 'boot');
    assert.equal(boots.length, 3);
    assert.ok(boots[2].args.includes('--resume'));
    await send('settings-change');
    await until(() => !!done('settings-change'));
    assert.equal(done('settings-change')?.status, 'completed');
    assert.equal((await history()).filter((row) => row.type === 'boot').length, 4,
      'settings changed during initialize are not swallowed by credential rebasing');
    await send('stable-after-settings-change');
    await until(() => !!done('stable-after-settings-change'));
    assert.equal((await history()).filter((row) => row.type === 'boot').length, 4,
      'later turns reuse the new CLI once initialization metadata is stable');
    await send('four', 'drop');
    await until(() => !!done('four'));
    assert.equal(done('four')?.status, 'unknown');
    assert.equal(done('four')?.reusable, false);
    assert.equal(done('four')?.model_started, true);
    assert.equal(frames.some((frame) => frame.type === 'crossnode.runtime.error'), false,
      'an accepted model turn that loses its result is not an unread inbox command');
    if (protocolVersion === undefined)
      assert.equal(frames.some((frame) => frame.type === 'crossnode.runtime.accepted'), false,
        'legacy bootstrap never receives an unsupported accepted frame');
    assert.equal((await history()).filter((row) => row.type === 'prompt').length, 7);
    child.stdin.end();
    await closedPromise;
    assert.equal(
      (await fs.readdir(directory)).filter((name) => name.startsWith('.runtime-gate-')).length,
      0,
    );
  },
);
