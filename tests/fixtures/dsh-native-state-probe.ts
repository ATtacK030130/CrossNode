// Optional installed-runtime diagnostic. All inference traffic targets this loopback SSE fixture.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { createFixture } from '../../scripts/fixture.ts';
import { Host } from '../../packages/p0-host/src/host.ts';
import { nativeContentHash } from '../../packages/agent-host/src/native-config.ts';
import { createDshRuntime, runDsh, normalizeDshEvent } from '../../packages/agent-host/src/dsh.ts';
import { agentEnvironment } from '../../packages/agent-host/src/runtime-settings.ts';
import { projectConversationOutput } from '../../packages/coordinator/src/conversation-output.ts';
import type { ConversationOutputProjection } from '../../packages/coordinator/src/conversation-output.ts';
import { projectAssistantOutput, type AssistantOutputProjection } from '../../packages/coordinator/src/assistant-output.ts';

const bin = process.argv[2];
const questions = process.argv.includes('--questions');
const queryCompact = process.argv.includes('--query-compact');
const compact = process.argv.includes('--compact') || queryCompact;
assert.ok(!(questions && compact), 'Run question and compaction acceptance separately.');
const compactResults: Record<string, unknown>[] = [];
let compactRequests = 0;
let answeredQuestions = 0;
assert.ok(bin && path.isAbsolute(bin), 'Pass the absolute installed DSH bin.js path.');
const bridge = path.resolve('dist/remote/crossnode-mcp.mjs');
const parent = await fs.mkdtemp(path.resolve('.crossnode/dsh-latency-native-'));
const fixture = await createFixture(path.join(parent, 'fixture'));
const host = await Host.open(fixture.config);
const requests: Array<{ tool_count: number; tool_schema_bytes: number; message_count: number }> =
  [];
let latestState:any;let goalAutoComplete=false;let goalCompletedTool=false;const modelGoal=process.argv.includes('--model-goal');const pauseGoal=process.argv.includes('--pause-goal');let goalRequest=0;let projection:AssistantOutputProjection|undefined;
const server = createServer(async (request, response) => {
  assert.equal(request.url, '/v1/messages');
  let bytes = '';
  for await (const chunk of request) bytes += chunk;
  const input = JSON.parse(bytes);
  // Only sizes are retained; request messages and authorization are never logged.
  assert.equal(request.headers['x-api-key'],'keyless-loopback-fixture');
  requests.push({
    tool_count: input.tools?.length ?? 0,
    tool_schema_bytes: Buffer.byteLength(JSON.stringify(input.tools ?? [])),
    message_count: input.messages?.length ?? 0,
  });
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (event:Record<string, unknown>) => response.write('data: '+JSON.stringify(event)+'\n\n');
  send({type:'message_start',message:{id:'fixture-message',model:'crossnode-fixture-model',usage:{input_tokens:3,output_tokens:0}}});
  if(goalAutoComplete && modelGoal) goalRequest++;
  if(goalAutoComplete && modelGoal && goalRequest===1){
    send({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'create-fixture-goal',name:'create_goal',input:{}}});
    send({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify({objective:'Finish the fixture goal'})}});
    send({type:'content_block_stop',index:0});send({type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:3}});send({type:'message_stop'});response.end();return;
  }
  if(goalAutoComplete && !goalCompletedTool && (!modelGoal || goalRequest>=3)) {
    assert.ok(latestState?.goal?.id, 'native goal state must arrive before its model round');
    assert.ok(input.tools.some((tool:any)=>tool.name==='update_goal'));
    goalCompletedTool=true;
    send({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'finish-goal',name:'update_goal',input:{}}});
    send({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify({goal_id:latestState.goal.id,revision:latestState.goal.revision,action:'complete'})}});
    send({type:'content_block_stop',index:0});send({type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:3}});send({type:'message_stop'});response.end();return;
  }
  if (questions && requests.length % 2 === 1) {
    assert.ok(input.tools.some((tool: {name:string}) => tool.name === 'ask_user_question'));
    send({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'ask-'+requests.length,name:'ask_user_question',input:{}}});
    send({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify({questions:[{id:'fixture-question',question:'Choose the fixture answer',options:[{label:'A'},{label:'B'}]}]})}});
    send({type:'content_block_stop',index:0});
    send({type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:3}});
    send({type:'message_stop'}); response.end(); return;
  }
  if (questions) {
    assert.match(JSON.stringify(input.messages.at(-1)), /fixture-question/);
    assert.match(JSON.stringify(input.messages.at(-1)), /selected/);
  }
  send({type:'content_block_start',index:0,content_block:{type:'text',text:''}});
  send({type:'content_block_delta',index:0,delta:{type:'text_delta',text:modelGoal&&goalAutoComplete?(goalRequest<3?'Initial round ':'Final round '):'Early native '}});
  setTimeout(()=>{
    send({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'text'}});
    send({type:'content_block_stop',index:0});
    send({type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:3}});
    send({type:'message_stop'}); response.end();
  },350);
});
try {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = await host.listen();
  await fs.writeFile(path.join(fixture.state, 'ready.json'), JSON.stringify({ endpoint }));
  const mcpConfig = path.join(fixture.state, 'mcp.json');
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: [bridge],
          env: { CROSSNODE_BRIDGE_CONFIG: fixture.bridgeFile },
        },
      },
    }),
  );
  const providerFile = path.join(parent, 'provider.json');
  const provider = JSON.stringify({providers:{'deepseek-official':{
    adapter:'deepseek-native',apiKeyEnv:'DSH_LATENCY_FIXTURE_KEY',baseURL:'http://127.0.0.1:'+address.port,
    models:[{id:'crossnode-fixture-model',input:['text'],reasoningEfforts:false,maxTokens:256}],
    native_options:{baseURL:'http://127.0.0.1:'+address.port,apiKeyEnv:'DSH_LATENCY_FIXTURE_KEY',
      models:[{id:'crossnode-fixture-model',name:'Fixture',contextWindow:64000,inputModalities:['text'],systemPromptUpdate:'in-history',toolUpdate:'addition-only'}],maxTokens:256}
  }}});
  await fs.writeFile(providerFile, provider);
  const nativeControls={provider:'dsh' as const,permission_mode:'danger-full-access',sandbox_mode:'danger-full-access',approval_policy:'never'};
  const events:any[]=[];
  const emit=(event:any)=>{events.push(event);if(goalAutoComplete)projection=projectAssistantOutput('dsh',projection,{...normalizeDshEvent(event),native:event});if(event.method==='crossnode/nativeControlState')latestState=event.params;};
  const options={executable:process.execPath,executableArgs:[bin],cwd:fixture.state,mcpConfig,model:'crossnode-fixture-model',
    dsh:{home:path.join(parent,'controlled-home'),profile:'crossnode',provider:'deepseek-official',patches:[]},
    nativeConfig:{kind:'dsh' as const,provider:'deepseek-official',provider_file:providerFile,provider_sha256:nativeContentHash(provider)},
    environment:{...agentEnvironment([]),DSH_LATENCY_FIXTURE_KEY:'keyless-loopback-fixture'},signal:AbortSignal.timeout(60000),
    nativeControls,stderr:(b:Buffer)=>{if(process.env.CROSSNODE_FIXTURE_STDERR)process.stderr.write(b);},emit};
  let runtime=await createDshRuntime(options);
  const ask=async(text:string)=>{const result=await runtime.prompt({prompt:text,mode:'default',nativeControls,controlIntent:latestState?.intent,signal:options.signal,emit});assert.equal(result.status,'completed');};
  try {
    if(process.argv.includes('--legacy')) {
      const legacyAsk=async(mode:'plan'|'default')=>{const result=await runtime.prompt({prompt:'Return fixture response',mode,nativeControls,signal:options.signal,emit});assert.equal(result.status,'completed');};
      await legacyAsk('plan');
      assert.ok(events.some(e=>e.method==='crossnode/nativePermissionsApplied'&&e.params.sandbox_mode==='read-only'&&e.params.approval_policy==='never'));
      await legacyAsk('default');assert.ok(events.some(e=>e.method==='crossnode/nativePermissionsApplied'&&e.params.sandbox_mode==='danger-full-access'));
      const id=runtime.sessionId;await runtime.close();runtime=await createDshRuntime({...options,resume:id});await legacyAsk('default');assert.equal(runtime.sessionId,id);assert.equal(requests.length,3);
      console.log(JSON.stringify({legacy_plan_readonly:true,default_permission_restored:true,original_native_id_preserved:true,model_fixture_requests:requests.length,external_model_called:false}));
    } else {
    await ask('/plan');assert.equal(latestState.mode,'plan');assert.equal(requests.length,0);
    await ask('/permission workspace-write');assert.equal(latestState.native_controls.sandbox_mode,'workspace-write');assert.equal(latestState.mode,'plan');assert.equal(requests.length,0);
    const identity=runtime.sessionId, intent=latestState.intent;
    await runtime.close();runtime=await createDshRuntime({...options,resume:identity,controlIntent:intent});
    await ask('/goal');assert.equal(runtime.sessionId,identity);assert.equal(latestState.mode,'plan');assert.equal(latestState.native_controls.sandbox_mode,'workspace-write');assert.equal(requests.length,0);
    await ask('/plan off');assert.equal(latestState.mode,'default');assert.equal(latestState.native_controls.sandbox_mode,'workspace-write');
    let pausedGoalId;
    if(pauseGoal) {
      const pending=runtime.prompt({prompt:'fixture goal',nativeGoal:'Finish the fixture goal',mode:'default',nativeControls,controlIntent:latestState.intent,signal:options.signal,emit});
      while(!latestState?.goal?.id || requests.length===0){options.signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,10));}
      pausedGoalId=latestState.goal.id;
      await runtime.controlGoal('pause',options.signal);
      assert.equal((await pending).status,'cancelled');assert.equal(latestState.goal.phase,'paused');
      const beforeResume=requests.length;await runtime.close();runtime=await createDshRuntime({...options,resume:identity,controlIntent:latestState.intent});
      await ask('/goal');assert.equal(latestState.goal.activation,'disarmed');assert.equal(requests.length,beforeResume);
    }
    goalAutoComplete=true;
    const result=await runtime.prompt({prompt:'Create a goal and finish the fixture objective',...(modelGoal?{}:{nativeGoal:'Finish the fixture goal',...(pauseGoal?{nativeGoalAction:'resume' as const}:{})}),mode:'default',nativeControls,controlIntent:latestState.intent,signal:options.signal,emit});
    assert.equal(result.status,'completed');assert.equal(latestState.goal.phase,'complete');if(pauseGoal)assert.equal(latestState.goal.id,pausedGoalId);assert.equal(goalCompletedTool,true);assert.equal(runtime.sessionId,identity);if(modelGoal){assert.equal(projection?.status,'completed');assert.equal(projection?.messages.find(m=>m.id===projection?.final_message_id)?.text,'Final round text');assert.equal(requests.length,4);}
    const before=requests.length;
    await runtime.close();runtime=await createDshRuntime({...options,resume:identity,controlIntent:latestState.intent});
    await ask('/goal');assert.equal(requests.length,before,'restore must not restart model work');assert.equal(latestState.goal.phase,'complete');assert.equal(runtime.sessionId,identity);
    const report={sdk_bin:bin,external_model_called:false,native_id:identity,plan_permission_persisted:true,plan_exit_preserves_permission:true,goal_completed:true,native_pause_resume_verified:pauseGoal,model_created_goal:modelGoal,final_round_rendered:modelGoal,restore_replay_count:requests.length-before,model_fixture_requests:requests.length,command_completions:events.filter(e=>e.method==='crossnode/queryCompleted').length};
    await fs.writeFile(path.join(parent,'state-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,report_directory:parent}));
    }
  } finally {await runtime.close();}
} finally {await host.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
