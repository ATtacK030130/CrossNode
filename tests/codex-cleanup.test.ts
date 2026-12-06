import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runCodex } from '../packages/agent-host/src/codex.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

test('Codex cleanup terminates its owned descendant holding inherited output pipes', { timeout: 15000, skip: process.platform !== 'win32' }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-cleanup-'));
  t.after(async () => {
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-codex-cleanup-'));
    await fs.rm(directory, { recursive: true });
  });
  const executable = path.join(directory, 'fixture.mjs');
  const pidFile = path.join(directory, 'descendant.pid');
  const readyFile = path.join(directory, 'descendant.ready');
  await fs.writeFile(executable, `
import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
import {writeFileSync,existsSync} from 'node:fs';
const send = value => console.log(JSON.stringify(value));
createInterface({input:process.stdin}).on('line', line => {
  const m=JSON.parse(line);
  if(m.method==='initialize') send({id:m.id,result:{}});
  if(m.method==='config/read') send({id:m.id,result:{config:{}}});
  if(m.method==='thread/start') send({id:m.id,result:{thread:{id:'fixture-thread'}}});
  if(m.method==='turn/start') {
    const descendant=spawn(process.execPath,['-e',${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(readyFile)},'ready');setTimeout(()=>{},3500)`)}],{stdio:['ignore',process.stdout,process.stderr],windowsHide:true});
    writeFileSync(${JSON.stringify(pidFile)},String(descendant.pid));
    send({id:m.id,result:{turn:{id:'fixture-turn'}}});
    const ready=setInterval(()=>{
      if(!existsSync(${JSON.stringify(readyFile)}))return;
      clearInterval(ready);
      send({method:'item/agentMessage/delta',params:{threadId:'fixture-thread',delta:'Synthetic response'}});
      send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:'fixture-turn',status:'completed'}}});
    },10);
  }
});
`);
  let completedAt = 0;
  const result = await runCodex({
    executable: process.execPath,
    executableArgs: [executable],
    cwd: directory,
    prompt: 'Synthetic fixture; no model call',
    bridge: { call: async () => { throw new Error('No tools in fixture'); } } as unknown as BridgeClient,
    signal: AbortSignal.timeout(10000),
    emit: event => { if (event.method === 'turn/completed') completedAt = performance.now(); },
    stderr: () => {},
  });
  assert.equal(result.status, 'completed');
  const cleanupMs = performance.now() - completedAt;
  t.diagnostic(`terminal_to_cleanup_ms=${Math.round(cleanupMs)}`);
  assert.ok(cleanupMs < 1500, `Owned inherited pipes delayed cleanup by ${Math.round(cleanupMs)}ms`);
  const descendantPid = Number(await fs.readFile(pidFile, 'utf8'));
  assert.throws(() => process.kill(descendantPid, 0), { code: 'ESRCH' });
});
