import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { runCodex, codexDynamicTools } from '../packages/agent-host/src/codex.ts';
import { toolNames } from '../packages/contracts/src/index.ts';
import { testPng, testPngFrame, testImageEnvelope } from './fixtures/png.ts';
import { MAX_IMAGE_BYTES } from '../packages/mcp-bridge/src/content.ts';

test(
  'Codex protocol fixture registers scoped tools, declines native writes, and executes a real local tool',
  { timeout: 15000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const endpoint = await host.listen();
    t.after(async () => {
      await host.close();
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-codex-'));
      await fs.rm(directory, { recursive: true });
    });
    const executable = path.join(directory, 'fake-codex.mjs');
    await fs.writeFile(
      executable,
      `import {createInterface} from 'node:readline';import assert from 'node:assert/strict';const send=m=>console.log(JSON.stringify(m));let declined=false;createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize'){assert.equal(m.params.capabilities.experimentalApi,true);send({id:m.id,result:{}});}if(m.method==='config/read')send({id:m.id,result:{config:{mcp_servers:{legacy:{}},plugins:{legacy:{}}}}});if(m.method==='thread/start'){assert.equal(m.params.sandbox,'read-only');assert.equal(m.params.config['features.shell_tool'],false);assert.equal(m.params.config['mcp_servers.legacy.enabled'],false);assert.equal(m.params.config['plugins.legacy.enabled'],false);assert.ok(m.params.dynamicTools.every(t=>t.type==='function'&&t.name.startsWith('crossnode_')));send({id:m.id,result:{thread:{id:'thread-fixture'}}});}if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'turn-fixture'}}});send({id:900,method:'item/commandExecution/requestApproval',params:{threadId:'thread-fixture'}});send({id:901,method:'item/tool/call',params:{threadId:'thread-fixture',turnId:'turn-fixture',callId:'call-fixture',namespace:null,tool:'crossnode_workspace_info',arguments:{}}});}if(m.id===900){assert.equal(m.result.decision,'decline');declined=true;}if(m.id===901){assert.equal(declined,true);assert.equal(m.result.success,true);assert.equal(JSON.parse(m.result.contentItems[0].text).execution_node_id,'windows-local-p0');send({method:'turn/completed',params:{threadId:'thread-fixture',turn:{id:'turn-fixture',status:'completed'}}});}});`,
    );
    const events: unknown[] = [];
    const result = await runCodex({
      executable: process.execPath,
      executableArgs: [executable],
      cwd: fixture.state,
      prompt: 'Protocol fixture only',
      bridge: new BridgeClient({ endpoint, token_file: fixture.tokenFile }),
      signal: AbortSignal.timeout(10000),
      emit: (e) => events.push(e),
      stderr: () => {},
    });
    assert.equal(result.status, 'completed');
    assert.ok(events.some((e: any) => e.method === 'crossnode/toolResult'));
    const resultEvent = events.find((e: any) => e.method === 'crossnode/toolResult') as any;
    assert.equal(resultEvent.params.callId, 'call-fixture');
    assert.equal(resultEvent.params.request_id, 901);
    assert.ok(events.findIndex((e: any) => e.method === 'item/tool/call') < events.indexOf(resultEvent));
    const dynamicTools = codexDynamicTools();
    assert.equal(dynamicTools.filter(tool => tool.name === 'crossnode_set_thread_title').length, 1);
    assert.equal(dynamicTools.length - 1, toolNames.filter(name => !['agent_native_approval', 'agent_user_input', 'agent_user_input_cancel'].includes(name)).length);
  },
);

test('Concurrent same-name Codex tools retain call identity across out-of-order success and failure', { timeout: 15000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-tool-ids-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-codex-tool-ids-'));
    await fs.rm(directory, { recursive: true });
  });
  const executable = path.join(directory, 'parallel.mjs');
  await fs.writeFile(executable, `
import {createInterface} from 'node:readline';
const send=m=>console.log(JSON.stringify(m)); let finished=0;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread-parallel'}}});
 if(m.method==='turn/start'){
   send({id:m.id,result:{turn:{id:'turn-parallel'}}});
   send({id:901,method:'item/tool/call',params:{threadId:'thread-parallel',callId:'call-a',tool:'crossnode_workspace_info',arguments:{}}});
   send({id:902,method:'item/tool/call',params:{threadId:'thread-parallel',callId:'call-b',tool:'crossnode_workspace_info',arguments:{}}});
 }
 if([901,902].includes(m.id)&&++finished===2)send({method:'turn/completed',params:{threadId:'thread-parallel',turn:{id:'turn-parallel',status:'completed'}}});
});`);
  const events: any[]=[];
  let calls=0;
  const result=await runCodex({executable:process.execPath,executableArgs:[executable],cwd:directory,
    prompt:'Synthetic protocol only',signal:AbortSignal.timeout(10000),stderr:()=>{},emit:event=>events.push(event),
    bridge:{call:async()=>{const number=++calls;if(number===2)throw new Error('synthetic refusal');await new Promise(resolve=>setTimeout(resolve,80));return {data:{workspace_id:'fixture'}};}} as unknown as BridgeClient,
  });
  assert.equal(result.status,'completed');
  const results=events.filter(event=>event.method==='crossnode/toolResult');
  assert.deepEqual(results.map(event=>[event.params.callId,event.params.request_id]),[['call-b',902],['call-a',901]]);
  assert.ok(results[0].params.result.error);
  assert.equal(results[1].params.result.data.workspace_id,'fixture');
  for(const event of results)assert.ok(events.findIndex(request=>request.method==='item/tool/call'&&request.params.callId===event.params.callId)<events.indexOf(event));
});

test(
  'Codex delivers real user/tool images using generated schemas and redacts large image echoes',
  { timeout: 20000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-images-'));
    t.after(async () => {
      assert.equal(await fs.realpath(directory), path.resolve(directory));
      assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-codex-images-'));
      await fs.rm(directory, { recursive: true });
    });
    const executable = path.join(directory, 'fake-codex-images.mjs');
    await fs.writeFile(
      executable,
      `
import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/validation/ajv'))};
const schema=JSON.parse(readFileSync(new URL(${JSON.stringify(new URL('./fixtures/codex-dynamic-tool-response.schema.json', import.meta.url).href)}),'utf8'));
const validate=new AjvJsonSchemaValidator().getValidator(schema);
const imageSchema=JSON.parse(readFileSync(new URL(${JSON.stringify(new URL('./fixtures/codex-user-image.schema.json', import.meta.url).href)}),'utf8'));
const validateImage=new AjvJsonSchemaValidator().getValidator(imageSchema);
const send=m=>console.log(JSON.stringify(m));
let userItem;
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);
  if(m.method==='initialize')send({id:m.id,result:{}});
  if(m.method==='config/read')send({id:m.id,result:{config:{}}});
  if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread-images'}}});
  if(m.method==='turn/start'){
    const images=m.params.input.filter(i=>i.type==='image');
    assert.equal(images.length,3);
    assert.equal(validateImage({type:'image',imageUrl:'wrong-field'}).valid,false);
    for(const image of images){
      assert.equal(validateImage(image).valid,true);
      assert.ok(image.url.startsWith('data:image/png;base64,iVBOR'));
      assert.equal(Buffer.from(image.url.split(',')[1],'base64').length,${MAX_IMAGE_BYTES});
      assert.equal(m.params.input[0].text.includes(image.url.split(',')[1]),false);
    }
    userItem={type:'userMessage',id:'user-image',content:m.params.input};
    send({id:m.id,result:{turn:{id:'turn-images'}}});
    send({method:'item/completed',params:{threadId:'thread-images',item:userItem}});
    send({id:901,method:'item/tool/call',params:{threadId:'thread-images',tool:'crossnode_visual_capture',arguments:{url:'https://example.com/',frame_offsets_ms:[0,100,200]}}});
  }
  if(m.id===901){
    assert.equal(validate(m.result).valid,true);
    assert.equal(m.result.success,true);
    assert.equal(m.result.contentItems.filter(i=>i.type==='inputImage').length,3);
    for(const image of m.result.contentItems.filter(i=>i.type==='inputImage')){
      assert.ok(image.imageUrl.startsWith('data:image/png;base64,iVBOR'));
      assert.equal(Buffer.from(image.imageUrl.split(',')[1],'base64').length,${MAX_IMAGE_BYTES});
      assert.equal(m.result.contentItems[0].text.includes(image.imageUrl.split(',')[1]),false);
    }
    // Echoes larger than the old 2 MiB line and 8 MiB aggregate limits are legitimate.
    const item={type:'dynamicToolCall',id:'image-call',status:'completed',contentItems:m.result.contentItems};
    send({method:'item/completed',params:{threadId:'thread-images',item}});
    send({method:'turn/completed',params:{threadId:'thread-images',turn:{id:'turn-images',status:'completed',items:[userItem,item]}}});
  }
});`,
    );
    const frame = testPngFrame(testPng(MAX_IMAGE_BYTES));
    const value = testImageEnvelope([
      frame,
      { ...frame, offset_ms: 100 },
      { ...frame, offset_ms: 200 },
    ]);
    const events: Record<string, any>[] = [];
    const { offset_ms, actual_offset_ms, ...imageInput } = frame;
    const bridge = {
      call: async (tool: string) => {
        assert.equal(tool, 'visual_capture');
        return value;
      },
    } as unknown as BridgeClient;
    let stderr = '';
    const result = await runCodex({
      executable: process.execPath,
      executableArgs: [executable],
      cwd: directory,
      prompt: 'Synthetic image protocol fixture only',
      images: [imageInput, imageInput, imageInput],
      bridge,
      signal: AbortSignal.timeout(15000),
      emit: (event) => events.push(event),
      stderr: (chunk) => {
        stderr += chunk.toString();
      },
    });
    assert.equal(result.status, 'completed', stderr);
    assert.equal(events.filter((event) => event.method === 'crossnode/toolResult').length, 1);
    assert.equal(events.filter((event) => event.method === 'item/completed').length, 2);
    assert.equal(JSON.stringify(events).includes(frame.image_base64), false);
    assert.equal(JSON.stringify(events).includes('data:image/'), false);
    assert.equal(
      events.find((event) => event.method === 'crossnode/toolResult')?.params.result.data.frames[0]
        .sha256,
      frame.sha256,
    );
  },
);
