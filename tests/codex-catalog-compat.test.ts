import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runCodex, codexDynamicTools } from '../packages/agent-host/src/codex.ts';
import { toolCatalogVersion } from '../packages/agent-host/src/tool-catalog-version.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

test('Codex browser actions and navigation advertise the same revision schema as MCP', () => {
  for (const name of ['crossnode_browser_action', 'crossnode_browser_navigate']) {
    const tool = codexDynamicTools().find(tool => tool.name === name)!;
    const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
    assert.ok('expected_revision' in props);
    assert.equal(tool.inputSchema.required?.includes('expected_revision') ?? false, false);
    assert.ok(tool.inputSchema.required?.includes('browser_id'));
    assert.ok(tool.inputSchema.required?.includes('idempotency_key'));
  }
});

for (const mode of ['start', 'resume', 'legacy resume']) {
  const resumed = mode !== 'start';
  const refresh = mode !== 'legacy resume';
  test(
    `Codex ${mode}: browser catalog compatibility and idempotency key correction before dispatch`,
    { timeout: 15000 },
    async (t) => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-catalog-'));
      t.after(async () => {
        assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith('crossnode-codex-catalog-'));
        await fs.rm(directory, { recursive: true });
      });
      const source = path.join(directory, 'protocol-fixture.mjs');
      await fs.writeFile(
        source,
        `import {createInterface} from 'node:readline';import assert from 'node:assert/strict';
const send=m=>console.log(JSON.stringify(m)), resumed=${resumed}, refresh=${refresh};
const threadId=resumed?'native-history':'new-thread';
const command=(id,key)=>send({id,method:'item/tool/call',params:{threadId,turnId:'turn-1',tool:'crossnode_commands_exec',arguments:{executable:'node',args:['--version'],idempotency_key:key}}});
if(process.argv.includes('generate-json-schema')){
 const out=process.argv[process.argv.indexOf('--out')+1];
 await import('node:fs/promises').then(async fs=>{await fs.mkdir(out+'/v2',{recursive:true});await fs.writeFile(out+'/v2/ThreadResumeParams.json',JSON.stringify({properties:refresh?{dynamicTools:{type:'array'}}:{}}));await fs.writeFile(out+'/v2/ThreadForkParams.json',JSON.stringify({properties:{beforeTurnId:{},deferGoalContinuation:{},dynamicTools:{type:'array'}}}));await fs.writeFile(out+'/ClientRequest.json',JSON.stringify({method:'thread/fork'}));});process.exit(0);
}
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start'||m.method==='thread/resume'){
  assert.equal(m.method,resumed?'thread/resume':'thread/start');
  if(resumed)assert.equal(m.params.threadId,threadId);
  assert.match(m.params.developerInstructions,/idempotency_key.*no dots or spaces.*cmd_001.*operations_lookup/i);
  if(refresh){
   assert.ok(Array.isArray(m.params.dynamicTools));
   const tool=m.params.dynamicTools.find(t=>t.name==='crossnode_browser_open');assert.ok(tool);assert.equal(tool.inputSchema.required?.includes('service_id')??false,false);
   const schema=m.params.dynamicTools.find(t=>t.name==='crossnode_commands_exec').inputSchema;
   assert.ok(schema.required.includes('idempotency_key'));
   assert.equal(schema.properties.idempotency_key.pattern,'^[a-zA-Z0-9_-]{1,100}$');
   assert.match(schema.properties.idempotency_key.description,/no dots or spaces.*cmd_001/i);
  }else assert.equal(m.params.dynamicTools,undefined);
  send({id:m.id,result:{thread:{id:threadId}}});
 }
 if(m.method==='turn/start'){
  assert.equal(m.params.threadId,threadId);
  send({id:m.id,result:{turn:{id:'turn-1'}}});
  send({id:900,method:'item/tool/call',params:{threadId,turnId:'turn-1',tool:'crossnode_browser_open',arguments:{url:'https://example.com/',idempotency_key:'public-compat'}}});
 }
 if(m.id===900){assert.equal(m.result.success,true);command(901,'check.1221.0958');}
 if(m.id===901){
  assert.equal(m.result.success,false);
  const failure=JSON.parse(m.result.contentItems[0].text);
  assert.equal(failure.executed,false);assert.equal(failure.phase,'input_validation');
  assert.equal(failure.error.code,'INVALID_REQUEST');assert.match(failure.error.message,/idempotency_key.*cmd_001/);
  assert.ok(!JSON.stringify(m.result).includes('check.1221.0958'));
  command(902,'check-1221-0958');
 }
 if(m.id===902){assert.equal(m.result.success,true);send({method:'turn/completed',params:{threadId,turn:{id:'turn-1',status:'completed'}}});}
});`,
      );
      const calls: Array<{ name: string; args: unknown }> = [];
      const events: any[] = [];
      const result = await runCodex({
        executable: process.execPath,
        executableArgs: [source],
        cwd: directory,
        ...(resumed ? { resume: 'native-history' } : {}),
        prompt: 'Synthetic protocol only; no model request',
        signal: AbortSignal.timeout(10000),
        stderr: () => {},
        emit: (event) => events.push(event),
        bridge: {
          call: async (name: string, args: unknown) => {
            calls.push({ name, args });
            return { data: { status: 'succeeded', result: { browser_id: 'fixture-browser' } } };
          },
        } as unknown as BridgeClient,
      });
      assert.equal(result.status, 'completed');
      assert.deepEqual(calls.map(call => call.name), ['browser_open', 'commands_exec']);
      assert.partialDeepStrictEqual(calls[1].args, {
        executable: 'node', args: ['--version'], idempotency_key: 'check-1221-0958',
      });
      assert.deepEqual(calls[0].args, {
        url: 'https://example.com/',
        idempotency_key: 'public-compat',
      });
      const configured = events.find(
        (event) => event.method === 'crossnode/sessionConfigured',
      ).params;
      assert.equal(configured.adapter_tool_catalog_version, toolCatalogVersion);
      assert.equal(configured.tool_catalog_refreshed, refresh);
      assert.equal(configured.tool_catalog_source, refresh ? 'current_adapter' : 'native_thread');
      assert.equal(configured.dynamic_tool_count, refresh ? codexDynamicTools().length : null);
    },
  );
}
