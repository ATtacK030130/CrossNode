import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { createDshRuntime } from '../packages/agent-host/src/dsh.ts';

type Provider = 'codex' | 'claude' | 'dsh';
const replyText = 'before bad frame: 中文 😀 é';
const source = String.raw`
import { createInterface } from 'node:readline';
import { setImmediate as tick } from 'node:timers/promises';
const provider = process.env.FRAMING_PROVIDER;
const mode = process.env.FRAMING_MODE;
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let sequence = 0, turn = 0, session = 'native', responding = Promise.resolve();
const dshEvent = (type, data) => ({method:'session.event',params:{sessionId:session,event:{type,data,seq:++sequence}}});
async function respond(request) {
  const current = 'turn-' + (++turn);
  if (provider === 'codex') {
    send({id:request.id,result:{turn:{id:current}}});
    send({method:'turn/started',params:{threadId:session,turn:{id:current}}});
  } else if (provider === 'claude') {
    send({type:'system',subtype:'init',session_id:session});
    send({...request,session_id:session});
  } else {
    session = request.params.sessionId;
    send({id:request.id,result:{messageId:'input-' + turn}});
    send(dshEvent('agent/inbox/spliced',{inserted:[{id:'input-' + turn}]}));
  }
  await tick();
  const text = 'before bad frame: 中文 😀 é';
  const message = provider === 'codex'
    ? {method:'item/agentMessage/delta',params:{threadId:session,turnId:current,delta:text}}
    : provider === 'claude'
      ? {type:'assistant',session_id:session,message:{id:current,role:'assistant',content:[{type:'text',text}]}}
      : dshEvent('assistant/message',{message:{id:current,role:'assistant',content:[{type:'text',text}]}});
  const terminal = provider === 'codex'
    ? {method:'turn/completed',params:{threadId:session,turn:{id:current,status:'completed'}}}
    : provider === 'claude'
      ? {type:'result',subtype:'success',is_error:false,session_id:session,uuid:current,result:'done'}
      : dshEvent('turn/end',{reason:{kind:'completed'}});
  if (mode === 'malformed') {
    // These frames intentionally share one write: prior valid output must be
    // observed before the provider's existing malformed-frame policy applies.
    process.stdout.write(JSON.stringify(message) + '\n{invalid\n' + JSON.stringify(terminal) + '\n');
  } else {
    const bytes = Buffer.from(JSON.stringify(message) + '\r\n' + JSON.stringify(terminal) + '\n');
    // Byte-sized writes split UTF-8 code points; the OS may combine some chunks.
    for (let offset = 0; offset < bytes.length; offset++) {
      process.stdout.write(bytes.subarray(offset, offset + 1));
      await tick();
    }
  }
}
createInterface({input:process.stdin}).on('line', line => {
  const request = JSON.parse(line);
  if (provider === 'codex') {
    if (request.method === 'initialize' || request.method === 'config/read') send({id:request.id,result:{config:{}}});
    if (request.method === 'thread/start') send({id:request.id,result:{thread:{id:session}}});
    if (request.method === 'turn/start') void respond(request);
  } else if (provider === 'claude') {
    if (request.type === 'control_request') send({type:'control_response',response:{subtype:'success',request_id:request.request_id,response:{}}});
    if (request.type === 'user') void respond(request);
  } else {
    if (request.method === 'initialize') {
      send({method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info']}});
      send({id:request.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'}}});
    }
    if (request.method === 'session/prompt') responding = respond(request);
    if (request.method === 'session/wait') void responding.then(() => send({id:request.id,result:{}}));
    if (request.method === 'shutdown') { send({id:request.id,result:{}}); process.exit(0); }
  }
});
`;

async function fixture(t: TestContext, provider: Provider, mode: string) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-native-framing-'));
  const script = path.join(directory, 'native.mjs');
  const mcpConfig = path.join(directory, 'mcp.json');
  let runtime: { close(): Promise<void> } | undefined;
  t.after(async () => {
    await runtime?.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-native-framing-'));
    await fs.rm(actual, { recursive: true });
  });
  await fs.writeFile(script, source);
  await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: provider === 'dsh' ? {
    crossnode: { command: process.execPath, args: ['fixture-bridge.mjs'], env: {
      CROSSNODE_BRIDGE_CONFIG: path.join(directory, 'bridge.json'),
    } },
  } : {} }));
  const env = { ...process.env, FRAMING_PROVIDER: provider, FRAMING_MODE: mode };
  const base = { executable: process.execPath, executableArgs: [script], cwd: directory, mcpConfig, env, stderr() {} };
  const native = provider === 'codex' ? await createCodexRuntime(base)
    : provider === 'claude' ? await createClaudeRuntime(base)
      : await createDshRuntime({ ...base, model: 'fixture-model', environment: env, signal: new AbortController().signal,
        dsh: { home: path.join(directory, 'dsh'), profile: 'crossnode', provider: 'deepseek-official', patches: [] } });
  runtime = native;
  return native;
}

for (const provider of ['codex', 'claude', 'dsh'] as const) {
  test(`${provider} preserves fragmented Unicode and CRLF across successive native turns`, { timeout: 15000 }, async t => {
    const runtime = await fixture(t, provider, 'fragmented');
    for (let turn = 0; turn < 2; turn++) {
      const events: Record<string, any>[] = [];
      const result = await runtime.prompt({ prompt: 'fixture', signal: AbortSignal.timeout(5000), emit: event => events.push(event) });
      assert.equal(result.status, 'completed');
      assert.ok(events.some(event => JSON.stringify(event).includes(replyText)));
      assert.equal(runtime.alive, true);
    }
  });

  test(`${provider} preserves valid output before its existing malformed-frame policy`, { timeout: 15000 }, async t => {
    const runtime = await fixture(t, provider, 'malformed');
    const events: Record<string, any>[] = [];
    const result = runtime.prompt({ prompt: 'fixture', signal: AbortSignal.timeout(5000), emit: event => events.push(event) });
    if (provider === 'codex') {
      assert.equal((await result).status, 'completed');
      assert.equal(runtime.alive, true);
    } else {
      await assert.rejects(result, /malformed streaming output|invalid protocol frame/);
      assert.equal(runtime.alive, false);
    }
    assert.ok(events.some(event => JSON.stringify(event).includes(replyText)));
  });
}
