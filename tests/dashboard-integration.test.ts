import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

test('resident CLI numeric channel reaches owner dashboard without entering conversation or tool context', { timeout: 45000, skip: process.platform !== 'win32' }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dashboard-integration-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false });
  t.after(async () => {
    await backend.close(); await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-dashboard-integration-'));
    await fs.rm(resolved, { recursive: true });
  });
  const fake = path.join(directory, 'synthetic-claude.mjs');
  await fs.writeFile(fake, String.raw`
import { createInterface } from 'node:readline';
const send = v => process.stdout.write(JSON.stringify(v)+'\n');
let n=0;
createInterface({input:process.stdin}).on('line', async line => {
  const m=JSON.parse(line);
  if(m.type==='control_request') { send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}}); return; }
  if(m.type!=='user')return;
  const id='msg-'+(++n), session_id='dashboard-fixture-native';
  send({type:'system',subtype:'init',session_id,model:'fixture-model'});
  send({...m,session_id});
  const usage={input_tokens:12000,cache_read_input_tokens:3000,cache_creation_input_tokens:1000};
  const stream=event=>send({type:'stream_event',session_id,event});
  stream({type:'message_start',message:{id,model:'fixture-model',usage}});
  stream({type:'content_block_delta',delta:{type:'text_delta',text:'Synthetic '}});
  await new Promise(r=>setTimeout(r,60));
  stream({type:'content_block_delta',delta:{type:'text_delta',text:'reply.'}});
  stream({type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:12}});
  stream({type:'message_stop'});
  send({type:'assistant',session_id,message:{id,model:'fixture-model',usage:{...usage,output_tokens:12},stop_reason:'end_turn',content:[{type:'text',text:'Synthetic reply.'}]}});
  send({type:'result',subtype:'success',is_error:false,session_id,uuid:m.uuid+'-result',result:'Synthetic reply.',modelUsage:{'fixture-model':{contextWindow:200000}}});
  setTimeout(()=>send({type:'rate_limit_event',session_id,rate_limit_info:{rateLimitType:'five_hour',utilization:0.2,resetsAt:Math.floor(Date.now()/1000)+3600}}),60);
});
`);
  const call = async (method: string, params: Record<string, unknown> = {}) => ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any).data;
  await call('agent_profiles.create', { id: 'dashboard-fixture', name: 'Dashboard fixture', provider: 'claude', node_id: 'local', executable: process.execPath, executable_args: [fake], model: 'fixture-model', web_search: 'disabled' });
  await call('conversations.create', { id: 'dashboard-chat', project_id: f.config.workspace.id, agent_profile_id: 'dashboard-fixture', expected_profile_revision: 1 });
  const params = { project_id: f.config.workspace.id, conversation_id: 'dashboard-chat' };
  assert.equal((await call('dashboard.get', params)).context.used_tokens, null);
  assert.equal(backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0, 'reading an empty dashboard cannot launch a CLI');
  await call('conversations.send', { conversation_id: 'dashboard-chat', id: 'dashboard-turn', expected_revision: 1, text: 'Synthetic prompt only', idempotency_key: 'dashboard-turn' });
  let snapshot: any;
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    snapshot = await call('dashboard.get', params);
    if (snapshot.context.used_tokens === 16000 && snapshot.quota.status === 'available' && !backend.sessions.live.has('dashboard-turn')) break;
    await delay(40);
  }
  assert.equal(snapshot.context.used_tokens, 16000);
  assert.equal(snapshot.context.window_tokens, 200000);
  assert.equal(snapshot.context.used_percent, 8);
  assert.ok(snapshot.speed.tokens_per_second > 0);
  assert.equal(snapshot.speed.quality, 'estimated');
  assert.equal(snapshot.quota.windows[0].used_percent, 20, 'quota may arrive after the response terminates');
  assert.equal(backend.db.prepare("SELECT COUNT(*) n FROM session_events WHERE payload_json LIKE '%crossnode/dashboard%'").get()!.n, 0);
  const messages = await call('conversations.messages', { conversation_id: 'dashboard-chat' });
  assert.doesNotMatch(JSON.stringify(messages.map((m: any) => m.assistant_text)), /dashboard|16000|used_percent/);
  assert.ok((await call('dashboard.events', { project_id: f.config.workspace.id })).updates.length > 0);
});
