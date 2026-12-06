import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createClaudeRuntime, type ClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { nativeElicitationBroker } from '../packages/agent-host/src/native-elicitation.ts';
import { createElicitationRecoveryFixture } from './helpers/elicitation-recovery-fixture.ts';

const response = { action: 'accept' as const, content: { label: 'synthetic', count: 0, enabled: false } };
const ownerParams = (f: Awaited<ReturnType<typeof createElicitationRecoveryFixture>>, id: string) => ({ project_id: f.scope.project_id, question_id: id, response });
const windows = { skip: process.platform !== 'win32', timeout: 35000 };

test('native elicitation survives lost owner and tool response receipts through real gate, HTTP and durable Host records', windows, async t => {
  const f = await createElicitationRecoveryFixture();
  let runtime: ClaudeRuntime | undefined;
  t.after(async () => { await runtime?.close(); await f.close(); });
  const script = path.join(f.directory, 'native-fixture.mjs'), log = path.join(f.directory, 'native.jsonl');
  await fs.writeFile(script, `import fs from 'node:fs';import {createInterface} from 'node:readline';
    const send=v=>console.log(JSON.stringify(v));let count=0;
    createInterface({input:process.stdin}).on('line',line=>{let m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
      if(m.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
      if(m.type==='user'){count++;send({type:'system',subtype:'init',session_id:'recovery-native-context'});send({...m,session_id:'recovery-native-context'});
        send({type:'control_request',request_id:'ask-'+count,request:{subtype:'elicitation',mcp_server_name:'Isolated MCP',mode:'form',message:'Choose synthetic settings.',requested_schema:{type:'object',properties:{label:{type:'string'},count:{type:'integer'},enabled:{type:'boolean'}},required:['label','count','enabled']}}});}
      if(m.type==='control_response')send({type:'result',subtype:'success',session_id:'recovery-native-context',uuid:'result-'+count});
    });`);
  let stderr = '';
  runtime = await createClaudeRuntime({ executable: process.execPath, executableArgs: [script], cwd: f.directory, mcpConfig: f.gate.mcpConfig, stderr: chunk => { stderr += chunk; } });
  const pending = runtime.prompt({ prompt: 'Synthetic question only', signal: f.abort.signal, emit: () => {}, nativeElicitation: nativeElicitationBroker(f.bridge, 'synthetic-node', f.abort.signal) })
    .then(value => ({ value }), error => ({ error }));
  const q = await f.question(); const requestId = randomUUID();
  f.dropNextToolReply(); await f.dropNextOwnerReply();
  await assert.rejects(f.client().call('questions.respond', ownerParams(f, q.id), { requestId }), (error: any) => error.outcome === 'unknown');
  const durable = await f.inspect();
  assert.equal(durable.questions[0].operation.status, 'succeeded');
  assert.deepEqual(durable.questions[0].operation.result.elicitation_response, response);
  assert.equal(durable.requests.find((r: any) => r.request_id === requestId).status, 'completed');
  assert.equal((await f.client().call('questions.respond', ownerParams(f, q.id), { requestId })).id, q.id);
  const outcome = await pending;
  assert.ok('value' in outcome, JSON.stringify({ error: 'error' in outcome ? String(outcome.error) : null, stderr }));
  assert.equal(outcome.value.sessionId, 'recovery-native-context');
  const after = await f.inspect();
  assert.equal(after.questions.length, 1); assert.equal(after.operation_count, 1);
  assert.equal(after.events.filter((e: any) => e.kind === 'question.answered').length, 1);
  assert.equal(after.approvals, 0); assert.equal(after.grant_revoked, false);
  assert.equal(f.droppedResults, 1);
  assert.equal(f.bridgeCalls.filter(c => c.tool === 'agent_user_input').length, 1);
  const wire = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(wire.filter(v => v.type === 'user').length, 1);
  assert.equal(wire.filter(v => v.type === 'control_response' && v.response.request_id === 'ask-1').length, 1);
  assert.deepEqual(wire.find(v => v.type === 'control_response' && v.response.request_id === 'ask-1').response.response, response);
});

test('actual Host process crash cancels pending input and revokes its old lease without losing native context or replaying the request', windows, async t => {
  const f = await createElicitationRecoveryFixture(); t.after(() => f.close());
  const pending = f.ask().then(value => ({ value }), error => ({ error }));
  const q = await f.question(); await f.crash(); await f.restart();
  const restored = await f.inspect();
  assert.equal(restored.questions.length, 1); assert.equal(restored.questions[0].operation.id, q.id);
  assert.equal(restored.questions[0].operation.status, 'cancelled');
  assert.equal(restored.grant_revoked, true); assert.equal(restored.grant_reason, 'session_lost');
  assert.equal(restored.session.native_session_id, 'recovery-native-context');
  assert.equal(restored.session.status, 'unknown');
  assert.equal(JSON.parse(restored.session.result_json).interrupted_by_restart, true);
  await assert.rejects(f.client().call('questions.respond', ownerParams(f, q.id)), { code: 'QUESTION_CANCELLED' });
  const result = await pending;
  assert.ok('error' in result); assert.equal(result.error.code, 'GRANT_REVOKED');
  const fresh = await f.prepareFreshBridge();
  await assert.rejects(fresh.call('operations_get', { operation_id: q.id }), { code: 'NOT_FOUND' });
  assert.equal((await f.inspect()).operation_count, 1);
  assert.equal(f.bridgeCalls.filter(c => c.tool === 'agent_user_input').length, 1);
});

test('an answer committed before Host crash remains recoverable by its exact owner intent but never revives the old tool grant', windows, async t => {
  const f = await createElicitationRecoveryFixture(); t.after(() => f.close());
  const pending = f.ask().then(value => ({ value }), error => ({ error }));
  const q = await f.question(); f.pause(); await f.dropNextOwnerReply(); const requestId = randomUUID();
  await assert.rejects(f.client().call('questions.respond', ownerParams(f, q.id), { requestId }));
  assert.equal((await f.inspect()).questions[0].operation.status, 'succeeded');
  await f.crash(); await f.restart(); f.resume();
  const replayed = await f.client().call('questions.respond', ownerParams(f, q.id), { requestId });
  assert.equal(replayed.id, q.id); assert.deepEqual(replayed.elicitation_response, response);
  const state = await f.inspect();
  assert.equal(state.questions.length, 1); assert.equal(state.questions[0].operation.status, 'succeeded');
  assert.equal(state.grant_revoked, true); assert.equal(state.session.native_session_id, 'recovery-native-context');
  assert.equal(state.events.filter((e: any) => e.kind === 'question.answered').length, 1);
  const result = await pending; assert.ok('error' in result); assert.equal(result.error.code, 'GRANT_REVOKED');
  const fresh = await f.prepareFreshBridge();
  await assert.rejects(fresh.call('operations_get', { operation_id: q.id }), { code: 'NOT_FOUND' });
  assert.equal(f.bridgeCalls.filter(c => c.tool === 'agent_user_input').length, 1);
});

test('owner revocation while the Agent transport is unavailable cancels one pending input before reconnection', windows, async t => {
  const f = await createElicitationRecoveryFixture(); t.after(() => f.close());
  const pending = f.ask().then(value => ({ value }), error => ({ error }));
  const q = await f.question(); f.pause();
  await f.client().call('grants.revoke', { project_id: f.scope.project_id, grant_id: f.fixture.config.grants[0].id });
  const state = await f.inspect(); assert.equal(state.questions[0].operation.status, 'cancelled');
  assert.equal(state.grant_reason, 'owner_revoked');
  f.resume(); const result = await pending; assert.ok('error' in result); assert.equal(result.error.code, 'GRANT_REVOKED');
  await assert.rejects(f.client().call('questions.respond', ownerParams(f, q.id)), { code: 'QUESTION_CANCELLED' });
  assert.equal(f.bridgeCalls.filter(c => c.tool === 'agent_user_input').length, 1);
  assert.equal((await f.inspect()).approvals, 0);
});
