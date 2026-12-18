import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createTwoFilesPatch} from 'diff';
import {ConversationChanges} from '../packages/coordinator/src/conversation-changes.ts';
import {Store} from '../packages/p0-host/src/store.ts';
import type {Host} from '../packages/p0-host/src/host.ts';
import {CrossnodeError} from '../packages/contracts/src/index.ts';
import {normalizeClaudeEvent} from '../packages/agent-host/src/claude.ts';
import {normalizeDshEvent} from '../packages/agent-host/src/dsh.ts';
import {normalizeCodexEvent} from '../packages/agent-host/src/codex.ts';

function setup(t:TestContext) {
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,grant_id TEXT,provider TEXT,node_id TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);`);
  const store=new Store(':memory:');
  const host={closed:false,config:{node_id:'local',workspace:{root:'C:/work'}},checkouts:{list:()=>[{checkout_id:'primary',code_root:'C:/work'}]},store} as unknown as Host;
  let unavailable=false;
  const getHost=()=>{if(unavailable)throw new CrossnodeError('PROJECT_CLOSED','Closed');return host;};
  const changes=new ConversationChanges(db,getHost);
  t.after(()=>{db.close();store.db.close();});
  const session=(id:string,provider='codex',node='local',project='project')=>db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?)').run(id,project,'grant-'+id,provider,node);
  const event=(id:string,native:unknown,kind?:string)=>{
    const provider=db.prepare('SELECT provider FROM agent_sessions WHERE id=?').get(id)!.provider;
    const normalized=provider==='claude'?normalizeClaudeEvent(native):provider==='dsh'?normalizeDshEvent(native as any):normalizeCodexEvent(native as any);
    db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)').run(id,kind??normalized.kind,JSON.stringify({...normalized,native}),new Date().toISOString());
  };
  const op=(id:string,sessionId:string,status='succeeded',files:unknown[]=[],tool='changes_apply')=>store.db.prepare('INSERT INTO operations(id,grant_id,tool,key,request_hash,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id,'grant-'+sessionId,tool,id,id,status,JSON.stringify({files}),new Date().toISOString(),new Date().toISOString());
  return {db,store,host,changes,session,event,op,close:()=>{unavailable=true;},reopen:()=>new ConversationChanges(db,getHost)};
}
const diff=(file='src/a.ts',before='old\n',after='new\n')=>createTwoFilesPatch(file,file,before,after);
const codex=(id:string,file:string,status='completed')=>({method:'item/completed',params:{item:{id,type:'fileChange',status,changes:[{path:file,kind:'update',diff:diff(file)}]}}});

test('native.event Codex evidence is scoped, incremental, deduplicated and does not count failed approvals or previews',t=>{
  const f=setup(t);f.session('one');f.session('two');f.session('foreign','codex','local','other');
  f.event('one',codex('a','C:/work/src/a.ts'));
  f.event('one',codex('a','C:/work/src/a.ts'));
  f.event('one',codex('bad','src/bad.ts','failed'));
  f.event('one',{method:'item/fileChange/requestApproval',params:{item:{id:'pending',changes:[{path:'pending.ts'}]}}});
  f.event('two',codex('b','src/b.ts'));
  let summary=f.changes.summary('project',[{id:'one'},{id:'one'},{id:'two'}],'one');
  assert.deepEqual(summary.files.map(file=>file.path),['src/a.ts']);
  assert.equal(summary.additions,1);assert.equal(summary.deletions,1);
  assert.deepEqual(f.changes.summary('project',[{id:'one'}]),summary);
  f.event('one',codex('next','src/next.ts'));
  summary=f.changes.summary('project',[{id:'one'}]);assert.equal(summary.files.length,2);
  assert.throws(()=>f.changes.summary('project',[{id:'one'}],'two'),{code:'SCOPE_DENIED'});
  assert.throws(()=>f.changes.summary('project',[{id:'foreign'}]),{code:'SCOPE_DENIED'});
  assert.deepEqual(f.changes.summary('project',[{id:'not-launched'}]).files,[]);
});

test('Host writes are counted once by operation identity, preserve closed-project evidence and record Undo without recounting',t=>{
  const f=setup(t);f.session('one');
  const file={path:'src/a.ts',diff:diff(),additions:1,deletions:1,before_hash:'before',after_hash:'after'};
  f.op('apply','one','succeeded',[file]);f.op('preview','one','succeeded',[file],'changes_preview');
  for(const tool of ['changes_apply','changes_get','changes_get'])f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
    .run('one','host.tool_result',JSON.stringify({tool,result:{data:{id:'apply',status:'succeeded',result:{files:[file]}}}}),new Date().toISOString());
  const result=f.changes.summary('project',[{id:'one',member_id:'worker'},{id:'one',member_id:'worker'}]);
  assert.equal(result.additions,1);assert.equal(result.members[0].additions,1);assert.equal(result.files[0].restorable,true);
  const id=result.files[0].id;
  assert.equal(f.changes.detail('project',[{id:'one'}],id).changes.length,1);
  f.op('undo','one','succeeded',[],'changes_restore');
  f.store.db.prepare('UPDATE operations SET result_json=? WHERE id=?').run(JSON.stringify({restored_operation_id:'apply',files:['src/a.ts']}),'undo');
  assert.equal(f.changes.detail('project',[{id:'one'}],id).changes[0].restored,true);
  assert.equal(f.changes.summary('project',[{id:'one'}]).additions,1);
  f.close();
  const closed=f.reopen().detail('project',[{id:'one'}],id);
  assert.ok(closed.changes[0].diff?.includes('+new'));assert.equal(closed.changes[0].restorable,false);assert.equal(closed.changes[0].restored,true);
});

test('same-content operation receipts are not presented as changes with an Undo action', t => {
  const f = setup(t);
  f.session('one');
  f.op('same','one','succeeded',[{path:'same.ts',before_hash:'same',after_hash:'same',diff:''}]);
  f.op('mixed','one','succeeded',[
    {path:'same.ts',before_hash:'same',after_hash:'same',diff:''},
    {path:'new.ts',before_hash:null,after_hash:'new',diff:diff('new.ts','','x')},
  ]);
  const summary=f.changes.summary('project',[{id:'one'}]);
  assert.deepEqual(summary.files.map(file=>file.path), ['new.ts']);
  assert.equal(summary.files[0].restorable, true);
});

test('partial writes include only files confirmed applied with unknown counts and no Undo',t=>{
  const f=setup(t);f.session('one');
  f.op('partial','one','partial');
  f.store.db.prepare('INSERT INTO file_changes VALUES(?,?,?,?,?)').run('partial','written.ts',Buffer.from('old'),'hash','applied');
  f.store.db.prepare('INSERT INTO file_changes VALUES(?,?,?,?,?)').run('partial','not-written.ts',Buffer.from('old'),'hash','prepared');
  const result=f.changes.summary('project',[{id:'one'}]);
  assert.deepEqual(result.files.map(file=>file.path),['written.ts']);assert.equal(result.additions,null);assert.equal(result.files[0].restorable,false);
  const detail=f.changes.detail('project',[{id:'one'}],result.files[0].id);assert.equal(detail.changes[0].operation_status,'partial');assert.equal(detail.changes[0].diff,null);
});

test('Claude Edit uses returned structured patch; Write without a preimage stays unknown, staged and failed results are omitted',t=>{
  const f=setup(t);f.session('claude','claude');
  const call=(id:string,name:string,input:unknown)=>f.event('claude',{type:'assistant',message:{content:[{type:'tool_use',id,name,input}]}});
  const result=(id:string,output:unknown,error=false)=>f.event('claude',{type:'user',tool_use_result:output,message:{content:[{type:'tool_result',tool_use_id:id,is_error:error,content:'ok'}]}});
  call('edit','Edit',{file_path:'C:/work/edit.ts',old_string:'old',new_string:'new',replace_all:true});
  result('edit',{filePath:'C:/work/edit.ts',structuredPatch:[{oldStart:10,oldLines:2,newStart:10,newLines:2,lines:['-old','+new',' context']}]});
  call('write','Write',{file_path:'C:/work/large.ts',content:'entire file'});result('write',{type:'update',originalFile:null,structuredPatch:[]});
  call('staged','Edit',{file_path:'C:/work/staged.ts',old_string:'old',new_string:'new'});result('staged',{staged:true});
  call('failed','Write',{file_path:'failed.ts',content:'bad'});result('failed',{},true);
  const summary=f.changes.summary('project',[{id:'claude'}]);assert.equal(summary.files.length,2);assert.equal(summary.additions,null);
  const edited=summary.files.find(file=>file.path==='edit.ts')!;assert.equal(edited.additions,1);assert.equal(edited.deletions,1);
  assert.match(f.changes.detail('project',[{id:'claude'}],edited.id).changes[0].diff!,/@@ -10,2 \+10,2 @@/);
  assert.equal(summary.files.find(file=>file.path==='large.ts')!.additions,null);
});

test('DSH lowercase tools use data.meta, capture child PTC dispatches and distinguish same paths on different nodes',t=>{
  const f=setup(t);f.session('dsh','dsh','remote');f.session('local','codex','local');
  const e=(event:unknown)=>f.event('dsh',{method:'session.event',params:{event}});
  e({type:'tool/call',data:{callId:'edit',name:'edit',arguments:{file_path:'src/a.ts',old_string:'old',new_string:'new'}}});
  e({type:'tool/result',data:{message:{toolCallId:'edit',isError:false,content:'ok'},meta:{path:'src/a.ts',diffs:[{path:'src/a.ts',oldText:'context\nold\n',newText:'context\nnew\n'}]}}});
  e({type:'tool/call',data:{callId:'write',name:'write',arguments:{file_path:'created.ts',content:'one\ntwo\n'}}});
  e({type:'tool/result',data:{message:{toolCallId:'write',isError:false},meta:{path:'created.ts',diffs:[],operation:'create'}}});
  f.event('dsh',{method:'crossnode/subagentEvent',params:{native_id:'child',event:{type:'tool/ptc-dispatch',data:{subCallId:'edit',name:'edit',arguments:{file_path:'child.ts',old_string:'a',new_string:'b'},isError:false,meta:{path:'child.ts',diffs:[{oldText:'a\n',newText:'b\n'}]}}}}});
  f.event('local',codex('edit','src/a.ts'));
  const summary=f.changes.summary('project',[{id:'dsh'},{id:'local'}]);
  assert.equal(summary.files.length,4);assert.equal(summary.files.filter(file=>file.path==='src/a.ts').length,2);assert.equal(summary.additions,5);
  assert.equal(summary.files.find(file=>file.path==='created.ts')!.kind,'added');
});

test('project-relative identity survives closing while node-qualified files stay separated and native history remains after restart',t=>{
  const f=setup(t);f.session('one');f.session('remote','codex','remote');
  f.event('one',codex('one','C:\\work\\src\\a.ts'));f.event('remote',codex('two','C:/work/src/a.ts'));
  const before=f.changes.summary('project',[{id:'one'},{id:'remote'}]);
  assert.deepEqual(before.files.map(file=>[file.path,file.node_id]),[['C:/work/src/a.ts','remote'],['src/a.ts','local']]);
  f.close();assert.deepEqual(f.reopen().summary('project',[{id:'one'},{id:'remote'}]),before);
});

test('the local runtime alias and locally opened Host share file identity without merging SSH node files',t=>{
  const f=setup(t);f.host.config.node_id='windows-local-p0';f.session('one');f.session('remote','codex','ssh-node');
  f.event('one',codex('native','C:/work/src/a.ts'));f.event('remote',codex('native','C:/work/src/a.ts'));
  f.op('host','one','succeeded',[{path:'src/a.ts',diff:diff(),additions:1,deletions:1}]);
  const summary=f.changes.summary('project',[{id:'one'},{id:'remote'}]);
  assert.equal(summary.files.length,2);
  const local=summary.files.find(file=>file.node_id==='windows-local-p0')!;
  assert.equal(local.path,'src/a.ts');assert.equal(local.additions,2);
  assert.equal(summary.files.find(file=>file.node_id==='ssh-node')!.path,'C:/work/src/a.ts');
  f.close();assert.equal(f.reopen().summary('project',[{id:'one'}]).files[0].id,local.id);
});

test('unchanged summary polling keeps full patches on disk without rewriting them, while detail remains complete',t=>{
  const f=setup(t);f.session('one');
  const hostDiff=diff('host.ts','old\n','host-'+ 'x'.repeat(700_000)+'\n');
  const nativeDiff=diff('native.ts','old\n','native-'+ 'y'.repeat(700_000)+'\n');
  f.op('host','one','succeeded',[{path:'host.ts',diff:hostDiff,additions:1,deletions:1}]);
  f.event('one',{method:'item/completed',params:{item:{id:'native',type:'fileChange',status:'completed',changes:[{path:'native.ts',kind:'update',diff:nativeDiff}]}}});
  const before=f.changes.summary('project',[{id:'one'}]);
  const states=(f.changes as any).states as Map<string,{changes:Map<string,unknown>}>;
  const retained=JSON.stringify([...states.values()].flatMap(state=>[...state.changes.values()])).length;
  assert.ok(retained<4_000,`summary metadata must not retain ${hostDiff.length+nativeDiff.length} characters of patches; retained ${retained}`);
  const prepare=f.db.prepare.bind(f.db);let evidenceWrites=0;
  t.mock.method(f.db,'prepare',(sql:string)=>{
    if(/^(?:INSERT INTO|UPDATE) conversation_file_changes\b/.test(sql))evidenceWrites++;
    return prepare(sql);
  });
  const started=performance.now();
  for(let i=0;i<20;i++)assert.deepEqual(f.changes.summary('project',[{id:'one'}]),before);
  t.diagnostic(`20 polls: ${(performance.now()-started).toFixed(2)} ms, ${evidenceWrites} evidence writes, ${retained} cached metadata characters for ${hostDiff.length+nativeDiff.length} patch characters`);
  assert.equal(evidenceWrites,0);
  for(const [name,expected] of [['host.ts',hostDiff],['native.ts',nativeDiff]]) {
    const file=before.files.find(file=>file.path===name)!;
    assert.equal(f.changes.detail('project',[{id:'one'}],file.id).changes[0].diff,expected);
    assert.equal(f.reopen().detail('project',[{id:'one'}],file.id).changes[0].diff,expected);
  }
});

test('project and session cache release frees retained state without deleting durable change evidence',t=>{
  const f=setup(t);f.session('one');f.session('two','codex','local','other');
  f.event('one',codex('a','a.ts'));f.event('two',codex('b','b.ts'));
  const before=f.changes.summary('project',[{id:'one'}]);
  const other=f.changes.summary('other',[{id:'two'}]);
  const states=(f.changes as any).states as Map<string,unknown>;
  assert.equal(states.size,2);
  f.changes.release('project');
  assert.deepEqual([...states.keys()],['two']);
  assert.deepEqual(f.changes.summary('project',[{id:'one'}]),before);
  f.changes.releaseSessions(['one']);
  assert.deepEqual([...states.keys()],['two']);
  f.changes.release();
  assert.equal(states.size,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_file_changes').get()!.n,2);
  assert.deepEqual(f.changes.summary('other',[{id:'two'}]),other);
  assert.equal(f.changes.detail('project',[{id:'one'}],before.files[0].id).changes[0].diff,diff('a.ts'));
});
