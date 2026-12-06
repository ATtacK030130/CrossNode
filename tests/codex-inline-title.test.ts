import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCodex } from '../packages/agent-host/src/codex.ts';

for (const scenario of ['accepted', 'unrequested', 'already-named', 'read-mismatch', 'write-failed']) {
  test('same-turn Codex naming: ' + scenario, { timeout: 12000 }, async t => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-title-tool-'));
    const fixture = path.join(cwd, 'fixture.mjs');
    t.after(async () => {
      assert.equal(path.dirname(await fs.realpath(cwd)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(cwd).startsWith('crossnode-title-tool-'));
      await fs.rm(cwd, { recursive: true });
    });
    await fs.writeFile(fixture, `
      import fs from 'node:fs';
      import {createInterface} from 'node:readline';
      const scenario = process.argv[2], threadId = 'owned', turnId = 'current', tool = 'crossnode_set_thread_title';
      const send = obj => console.log(JSON.stringify(obj));
      const call = (id, params) => send({id, method:'item/tool/call', params:{threadId, turnId, tool, arguments:{title:'测试标题'}, ...params}});
      for await (const line of createInterface({input:process.stdin})) {
        const m = JSON.parse(line); fs.appendFileSync('log',''+JSON.stringify(m)+'\\n');
        if (m.method==='initialize' || m.method==='config/read') send({id:m.id,result:{config:{}}});
        if (m.method==='thread/start') send({id:m.id,result:{thread:{id:threadId,name:null}}});
        if (m.method==='turn/start') {
          send({id:m.id,result:{turn:{id:turnId}}});
          call(1001, {threadId:'foreign'});
        }
        if (m.id===1001) call(1002, {arguments:{title:'非法目标',threadId:'foreign'}});
        if (m.id===1002) call(1003, {});
        if (m.id===1003) call(1004, {});
        if (m.id===1004) {
          send({method:'item/agentMessage/delta',params:{threadId,turnId,delta:'正常回复'}});
          send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed',items:[]}}});
        }
        if (m.method==='thread/read') send({id:m.id,result:{thread:{
          id:scenario==='read-mismatch'?'other':threadId, name:scenario==='already-named'?'Owner name':null,
        }}});
        if (m.method==='thread/name/set') {
          if (scenario==='write-failed') send({id:m.id,error:{code:-32000,message:'Fixture refused'}});
          else {
            send({id:m.id,result:{}});
            send({method:'thread/name/updated',params:{threadId,threadName:m.params.name}});
          }
        }
      }`);
    const events: Record<string, any>[] = [];
    const result = await runCodex({
      executable: process.execPath, executableArgs: [fixture, scenario], cwd,
      prompt: '处理这条任务', requestThreadTitle: scenario !== 'unrequested',
      signal: AbortSignal.timeout(8000), emit: event => events.push(event),
    });
    assert.equal(result.status, 'completed');
    assert.equal(events.find(event => event.method === 'item/agentMessage/delta')?.params.delta, '正常回复');
    const calls = (await fs.readFile(path.join(cwd, 'log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const turns = calls.filter(call => call.method === 'turn/start');
    assert.equal(turns.length, 1);
    assert.equal(!!turns[0].params.additionalContext, scenario !== 'unrequested');
    assert.deepEqual(turns[0].params.input, [{ type: 'text', text: '处理这条任务', text_elements: [] }]);
    for (const id of [1001, 1002, 1004]) assert.equal(calls.find(call => call.id === id).result.success, false);
    assert.equal(calls.find(call => call.id === 1003).result.success, scenario === 'accepted');
    const written = calls.filter(call => call.method === 'thread/name/set').map(call => call.params);
    assert.deepEqual(written, ['accepted','write-failed'].includes(scenario) ? [{ threadId:'owned', name:'测试标题' }] : []);
  });
}
