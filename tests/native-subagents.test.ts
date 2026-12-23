import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { NativeSubagents } from '../packages/coordinator/src/native-subagents.ts';
import { nativeUserInputBroker } from '../packages/agent-host/src/native-user-input.ts';
import { nativeApprovalBroker } from '../packages/agent-host/src/native-approval.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,status TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    INSERT INTO agent_sessions VALUES('turn-a','running'),('turn-b','running');`);
  let active = true;
  const stops: string[] = [];
  const ports = { scope: (id: string) => ({project_id:id === 'turn-a' ? 'p-a' : 'p-b',session_id:id,
      conversation_id:'chat-'+id,team_id:null,member_id:null,owner_name:'Codex',execution_node:'local'}),
    canControl: () => active,
    stop: async (session: string, child: string) => {stops.push(session+'/'+child); return {status:'accepted' as const};},
  };
  const service = new NativeSubagents(db, ports);
  return {db,service,ports,stops,deactivate:()=>{active=false;}};
}

test('native child projection is scoped, metadata-only and retains terminal history', () => {
  const f=fixture();
  try {
    f.service.update('turn-a',{provider:'codex',native_id:'child',title:'Check API',task:'Read request details',status:'running',output:'large output',can_stop:true});
    f.service.update('turn-b',{provider:'codex',native_id:'child',title:'Different owner',status:'completed'});
    const list=f.service.list({project_id:'p-a',conversation_id:'chat-turn-a'});
    assert.equal(list.length,1); assert.equal(list[0]!.output,''); assert.equal(list[0]!.task,'');
    const detail=f.service.get({project_id:'p-a',subagent_id:list[0]!.id});
    assert.equal(detail.task,'Read request details'); assert.equal(detail.output,'large output');
    assert.throws(()=>f.service.get({project_id:'p-b',subagent_id:detail.id}),{code:'NOT_FOUND'});
    f.service.observe('turn-a','native',{native:{method:'crossnode/subagent',params:{provider:'codex',native_id:'child',status:'completed'}}});
    const done=f.service.get({project_id:'p-a',subagent_id:detail.id});
    assert.equal(done.title,'Check API'); assert.equal(done.output,'large output'); assert.equal(done.can_stop,false);
    assert.equal(f.service.list({project_id:'p-a'}).length,1);
  } finally {f.db.close();}
});

test('many children have stable order; details page only the selected native identity', () => {
  const f=fixture();
  try {
    for(let i=0;i<120;i++)f.service.update('turn-a',{provider:'claude',native_id:'task-'+i,title:'Task '+i,status:'running'});
    const before=f.service.list({project_id:'p-a'}).map(x=>x.id);
    f.service.update('turn-a',{provider:'claude',native_id:'task-0',status:'waiting_input'});
    assert.deepEqual(f.service.list({project_id:'p-a'}).map(x=>x.id),before);
    for(let i=0;i<5;i++)f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
      .run('turn-a','native',JSON.stringify({native:{method:'crossnode/subagentEvent',params:{native_id:i===2?'task-1':'task-0',event:{text:String(i)}}}}),new Date().toISOString());
    const first=f.service.get({project_id:'p-a',subagent_id:before[0]!,limit:2});
    assert.equal(first.events.length,2); assert.equal(first.next_before,4);
    const second=f.service.get({project_id:'p-a',subagent_id:before[0]!,before:first.next_before!,limit:2});
    assert.deepEqual(second.events.map(e=>e.sequence),[1,2]); assert.equal(second.next_before,null);
  } finally {f.db.close();}
});

test('stop addresses only the child; acceptance does not invent terminal status',async()=>{
  const f=fixture();
  try {
    f.service.update('turn-a',{provider:'dsh',native_id:'child',status:'running',can_stop:true});
    const item=f.service.list({project_id:'p-a'})[0]!;
    await assert.rejects(f.service.stop({project_id:'p-b',subagent_id:item.id},'req'),{code:'NOT_FOUND'});
    assert.deepEqual(await f.service.stop({project_id:'p-a',subagent_id:item.id},'req'),{status:'accepted'});
    assert.deepEqual(f.stops,['turn-a/child']); assert.equal(f.service.list({project_id:'p-a'})[0]!.status,'running');
    f.deactivate(); assert.equal(f.service.list({project_id:'p-a'})[0]!.can_stop,false);
    assert.equal((await f.service.stop({project_id:'p-a',subagent_id:item.id},'req2')).status,'rejected');
  } finally {f.db.close();}
});

test('root termination and restart never invent success; purge removes child records',()=>{
  const f=fixture();
  try {
    f.service.update('turn-a',{provider:'codex',native_id:'a',status:'running'});
    f.service.update('turn-a',{provider:'codex',native_id:'b',status:'completed'});
    f.service.observe('turn-a','session.cancelled',{});
    assert.deepEqual(f.service.list({project_id:'p-a'}).map(x=>x.status),['cancelled','completed']);
    f.service.update('turn-b',{provider:'codex',native_id:'c',status:'running'});
    f.db.prepare("UPDATE agent_sessions SET status='unknown' WHERE id='turn-b'").run();
    const recovered=new NativeSubagents(f.db,f.ports);
    assert.equal(recovered.list({project_id:'p-b'})[0]!.status,'unknown');
    f.db.prepare("DELETE FROM agent_sessions WHERE id='turn-a'").run();
    assert.equal(f.service.list({project_id:'p-a'}).length,0);
  } finally {f.db.close();}
});

test('native question and approval brokers retain child provenance without changing authorization',async()=>{
  const calls:Array<{tool:string;args:any}>=[];
  const bridge={call:async(tool:string,args:unknown)=>{calls.push({tool,args});return {data:{status:'succeeded',result:tool==='agent_user_input'?{answers:[{id:'q',selected:['A']}]}:{decision:'allow'}}};}} as unknown as BridgeClient;
  const signal=new AbortController().signal;
  const source={native_id:'child',parent_native_id:'parent',title:'Verify API'};
  await nativeUserInputBroker(bridge,'codex','local',signal)({request_id:'q',tool_name:'request_user_input',source,questions:[{id:'q',question:'Choose',multi_select:false,allow_custom:true,secret:false}]});
  await nativeApprovalBroker(bridge,'codex','local',signal)({request_id:'a',tool_name:'command',source,input:{command:'test'}});
  assert.deepEqual(calls.map(x=>x.args.source),[source,source]);
  assert.ok(calls.every(x=>x.args.execution_node==='local' && !('grant_id' in x.args)));
});

test('attempt state machine blocks same-attempt regression, allows new attempts, isolates late old-attempt events, and preserves cross-turn identity', () => {
  const f = fixture();
  try {
    f.db.exec(`INSERT INTO agent_sessions VALUES('turn-a2','running');`);
    const origScope = f.ports.scope;
    f.ports.scope = (id: string) => id === 'turn-a2' ? { ...origScope('turn-a'), session_id: 'turn-a2' } : origScope(id);

    // Same attempt: completed -> running MUST NOT regress.
    f.service.update('turn-a', { provider: 'codex', native_id: 'child-1', root_native_id: 'root-1', attempt_id: 't1', status: 'running', can_stop: true });
    f.service.update('turn-a', { provider: 'codex', native_id: 'child-1', root_native_id: 'root-1', attempt_id: 't1', status: 'completed', output: 'done-1' });
    f.service.update('turn-a', { provider: 'codex', native_id: 'child-1', root_native_id: 'root-1', attempt_id: 't1', status: 'running' });
    let rec = f.service.list({ project_id: 'p-a', conversation_id: 'chat-turn-a' })[0]!;
    assert.equal(rec.status, 'completed');
    assert.equal(rec.attempt_seq, 1);

    // Same-attempt legacy update without attempt_id also must not regress completed -> running.
    f.service.update('turn-a', { provider: 'codex', native_id: 'child-1', status: 'running' });
    assert.equal(f.service.list({ project_id: 'p-a', conversation_id: 'chat-turn-a' })[0]!.status, 'completed');

    // Legitimate new attempt t2 on Turn 2 reuses the SAME card ID and transitions to running.
    const originalId = rec.id;
    f.service.update('turn-a2', { provider: 'codex', native_id: 'child-1', root_native_id: 'root-1', attempt_id: 't2', status: 'running', can_stop: true });
    const listAfterTurn2 = f.service.list({ project_id: 'p-a', conversation_id: 'chat-turn-a' });
    assert.equal(listAfterTurn2.length, 1);
    rec = listAfterTurn2[0]!;
    assert.equal(rec.id, originalId);
    assert.equal(rec.session_id, 'turn-a2');
    assert.equal(rec.status, 'running');
    assert.equal(rec.attempt_id, 't2');
    assert.equal(rec.attempt_seq, 2);

    // Late event for old attempt t1 updates only attempt t1 and does NOT regress t2.
    f.service.update('turn-a', { provider: 'codex', native_id: 'child-1', root_native_id: 'root-1', attempt_id: 't1', status: 'failed', output: 'late-old' });
    const afterLate = f.service.get({ project_id: 'p-a', subagent_id: originalId });
    assert.equal(afterLate.status, 'running');
    assert.equal(afterLate.attempt_id, 't2');
    assert.equal(afterLate.attempts.length, 2);
    assert.equal(afterLate.attempts[0]!.attempt_id, 't1');
    assert.equal(afterLate.attempts[0]!.status, 'failed');
    assert.equal(afterLate.attempts[1]!.attempt_id, 't2');
    assert.equal(afterLate.attempts[1]!.status, 'running');

    // Persisted known children for cold Codex resume.
    const seeded = f.service.listForNativeRoot('p-a', 'root-1', { conversation_id: 'chat-turn-a' });
    assert.equal(seeded.length, 1);
    assert.equal(seeded[0]!.native_id, 'child-1');
  } finally { f.db.close(); }
});

test('startup reconciliation preserves cancelling and recovering sessions; CNS disconnect toggles observation_state; stop rejects unknown and attempt mismatches', async () => {
  const f = fixture();
  try {
    f.db.exec(`CREATE TABLE session_durable_turns(session_id TEXT PRIMARY KEY,state TEXT);
      INSERT INTO agent_sessions VALUES('turn-c','cancelling');
      INSERT INTO session_durable_turns VALUES('turn-c','cancel_requested');`);
    const origScope = f.ports.scope;
    f.ports.scope = (id: string) => id === 'turn-c' ? { ...origScope('turn-a'), session_id: 'turn-c' } : origScope(id);

    f.service.update('turn-c', { provider: 'claude', native_id: 'child-c', attempt_id: 'run-1', status: 'running', can_stop: true });
    // Simulate coordinator restart while parent session is cancelling/recovering.
    const restarted = new NativeSubagents(f.db, f.ports);
    const recovered = restarted.list({ project_id: 'p-a' }).find(x => x.native_id === 'child-c')!;
    assert.equal(recovered.status, 'running', 'Cancelling recovering session must not prematurely mark subagents ended/unknown');
    assert.equal(recovered.observation_state, 'reconnecting');
    assert.equal(recovered.observation_reason, 'HOST_RESTARTED');
    assert.equal(recovered.can_stop, false, 'Cannot stop while reconnecting');

    // CNS disconnect / reconnect events update observation state cleanly without wiping status.
    restarted.observe('turn-c', 'session.runtime_reconnected', {});
    assert.equal(restarted.list({ project_id: 'p-a' }).find(x => x.native_id === 'child-c')!.observation_state, 'live');
    restarted.observe('turn-c', 'session.runtime_disconnected', {});
    assert.equal(restarted.list({ project_id: 'p-a' }).find(x => x.native_id === 'child-c')!.observation_state, 'reconnecting');
    assert.equal(restarted.list({ project_id: 'p-a' }).find(x => x.native_id === 'child-c')!.observation_reason, 'CNS_DISCONNECTED');

    // Stop on unknown status must be rejected (never fake accepted), and attempt mismatch must be rejected.
    restarted.update('turn-a', { provider: 'claude', native_id: 'unk', attempt_id: 'r1', status: 'unknown', can_stop: false });
    const unk = restarted.list({ project_id: 'p-a' }).find(x => x.native_id === 'unk')!;
    assert.deepEqual(await restarted.stop({ project_id: 'p-a', subagent_id: unk.id }, 'req-unk'), {
      status: 'rejected', reason: 'SUBAGENT_STATE_UNKNOWN',
    });

    restarted.update('turn-a', { provider: 'claude', native_id: 'live-1', attempt_id: 'r2', status: 'running', can_stop: true });
    const live = restarted.list({ project_id: 'p-a' }).find(x => x.native_id === 'live-1')!;
    assert.deepEqual(await restarted.stop({ project_id: 'p-a', subagent_id: live.id, attempt_id: 'r1' }, 'req-old'), {
      status: 'rejected', reason: 'ATTEMPT_MISMATCH',
    });
    const accepted = await restarted.stop({ project_id: 'p-a', subagent_id: live.id, attempt_id: 'r2' }, 'req-cur');
    assert.equal(accepted.status, 'accepted');
    assert.equal(restarted.list({ project_id: 'p-a' }).find(x => x.native_id === 'live-1')!.stop_state?.attempt_id, 'r2');

    // Starting attempt r3 clears the old stop_state for r2.
    restarted.update('turn-a', { provider: 'claude', native_id: 'live-1', attempt_id: 'r3', status: 'running', can_stop: true });
    assert.equal(restarted.list({ project_id: 'p-a' }).find(x => x.native_id === 'live-1')!.stop_state, null);
  } finally { f.db.close(); }
});

test('detail query uses the partial expression index on session_events and supports incremental after reads', () => {
  const f = fixture();
  try {
    f.service.update('turn-a', { provider: 'claude', native_id: 'idx-child', status: 'running' });
    const rec = f.service.list({ project_id: 'p-a' })[0]!;
    for (let i = 1; i <= 5; i++) {
      f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
        .run('turn-a', 'native', JSON.stringify({ native: { method: 'crossnode/subagentEvent', params: { native_id: 'idx-child', event: { n: i } } } }), new Date().toISOString());
    }
    const plan = f.db.prepare(`EXPLAIN QUERY PLAN SELECT seq,kind,payload_json,created_at FROM session_events
      WHERE session_id=? AND json_extract(payload_json,'$.native.params.native_id') IS NOT NULL
      AND json_extract(payload_json,'$.native.params.native_id')=? AND seq<? ORDER BY seq DESC LIMIT ?`)
      .all('turn-a', 'idx-child', 999999, 200);
    assert.ok(plan.some(row => String(row.detail).includes('session_events_subagent_native_seq')),
      'Expected SQLite to use session_events_subagent_native_seq, got: ' + JSON.stringify(plan));
    const afterPage = f.service.get({ project_id: 'p-a', subagent_id: rec.id, after: 3, limit: 10 });
    assert.deepEqual(afterPage.events.map(e => e.sequence), [4, 5]);
  } finally { f.db.close(); }
});

test('detail pages leave status snapshots out in both directions', () => {
  const f = fixture();
  try {
    f.service.update('turn-a', { provider: 'claude', native_id: 'child', status: 'running' });
    const rec = f.service.list({ project_id: 'p-a' })[0]!;
    for (let i = 1; i <= 8; i++) f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
      .run('turn-a', 'native', JSON.stringify({ native: { method: i % 2 ? 'crossnode/subagent' : 'crossnode/subagentEvent', params: { native_id: 'child', event: { n: i } } } }), new Date().toISOString());
    const latest = f.service.get({ project_id: 'p-a', subagent_id: rec.id, limit: 3 });
    assert.deepEqual(latest.events.map(e => e.sequence), [4, 6, 8]);
    assert.deepEqual(f.service.get({ project_id: 'p-a', subagent_id: rec.id, before: latest.next_before!, limit: 3 }).events.map(e => e.sequence), [2]);
    assert.deepEqual(f.service.get({ project_id: 'p-a', subagent_id: rec.id, after: 3, limit: 10 }).events.map(e => e.sequence), [4, 6, 8]);
  } finally { f.db.close(); }
});
