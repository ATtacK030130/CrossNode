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
  send({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Early native '}});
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
  const reports = [];
  let resume: string | undefined;
  for (let index = 0; index < (compact ? 3 : 2); index++) {
    const started = performance.now();
    let state: ConversationOutputProjection | undefined;
    let configuredMs: number | undefined;
    let firstTextMs: number | undefined;
    let durableMs: number | undefined;
    let streamFrames = 0;
    const runOptions: Parameters<typeof runDsh>[0] = {
      executable: process.execPath,
      executableArgs: [bin],
      cwd: fixture.state,
      mcpConfig,
      prompt: (compact ? 'This is disposable fixture context for compaction. '.repeat(200) : '') + 'Return the fixture response.',
      model: 'crossnode-fixture-model',
      resume,
      dsh: {
        home: path.join(parent, 'controlled-home'),
        profile: 'crossnode',
        provider: 'deepseek-official',
        patches: [],
      },
      nativeConfig: {
        kind: 'dsh',
        provider: 'deepseek-official',
        provider_file: providerFile,
        provider_sha256: nativeContentHash(provider),
      },
      environment: { ...agentEnvironment([]), DSH_LATENCY_FIXTURE_KEY: 'keyless-loopback-fixture' },
      signal: AbortSignal.timeout(45000),
      nativeUserInput: async request => {
        assert.equal(request.questions[0].id, 'fixture-question');
        answeredQuestions++;
        return [{id:'fixture-question',selected:['A']}];
      },
      emit(native) {
        if (native.method === 'crossnode/sessionConfigured')
          configuredMs = performance.now() - started;
        if (native.method === 'crossnode/assistantStream') streamFrames++;
        if (native.params?.event?.type === 'assistant/message')
          durableMs = performance.now() - started;
        const normalized = normalizeDshEvent(native);
        state = projectConversationOutput('dsh', state, { ...normalized, native });
        if (state.text && firstTextMs === undefined) firstTextMs = performance.now() - started;
      },
      stderr(chunk) { if (process.env.CROSSNODE_FIXTURE_STDERR) process.stderr.write(chunk); },
    };
    let result;
    if (compact) {
      const runtime = await createDshRuntime(runOptions);
      try {
        result = await runtime.prompt(runOptions);
        if (index === 1) {
          const before = requests.length;
          const id = runtime.sessionId;
          let rendered: AssistantOutputProjection | undefined;
          const commandEmit = (event: Record<string, any>) => {
            if(event.method === 'crossnode/compactionCompleted' || event.method === 'crossnode/queryCompleted') compactResults.push(event.params);
            rendered = projectAssistantOutput('dsh',rendered,{...normalizeDshEvent(event),native:event});
          };
          const completed = queryCompact
            ? await runtime.prompt({...runOptions,prompt:'/压缩',emit:commandEmit})
            : await runtime.control({action:'compact',signal:runOptions.signal,emit:commandEmit});
          compactRequests = requests.length - before;
          assert.equal(completed.status, 'completed');
          assert.equal(runtime.sessionId, id);
          assert.equal(runtime.alive, true);
          assert.equal(compactResults.length, 1);
          if(queryCompact) {
            assert.equal(rendered?.status,'completed');
            assert.ok(rendered?.final_message_id);
            assert.match(rendered!.messages.find(message=>message.id===rendered!.final_message_id)!.text,/Compacted/);
          }
        }
      } finally { await runtime.close(); }
    } else result = await runDsh(runOptions);
    assert.equal(result.status, 'completed');
    assert.equal(state?.text, 'Early native text');
    assert.ok(firstTextMs !== undefined && durableMs !== undefined && firstTextMs < durableMs);
    if (resume) assert.equal(result.sessionId, resume);
    resume = result.sessionId!;
    reports.push({
      resume: index > 0,
      configured_ms: configuredMs,
      first_text_ms: firstTextMs,
      durable_message_ms: durableMs,
      total_ms: performance.now() - started,
      stream_frames: streamFrames,
      output: state?.text,
    });
  }
  assert.equal(requests.length, questions ? 4 : compact ? 3 + compactRequests : 2, 'only expected loopback requests, no title generation call');
  assert.equal(answeredQuestions, questions ? 2 : 0, 'one answer per original question');
  const report = {
    keyless: true,
    external_model_called: false,
    requests,
    turns: reports,
    exact_resume_verified: true,
    question_roundtrip_verified: questions,
    answered_questions: answeredQuestions,
    ...(compact ? {compact_results:compactResults,compact_requests:compactRequests,post_compact_resume_verified:true} : {}),
    ...(queryCompact ? {native_query_command_rendered:true} : {}),
    report_directory: parent,
  };
  await fs.writeFile(path.join(parent, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await host.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
