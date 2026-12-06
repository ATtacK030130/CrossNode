import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Conversations} from '../packages/coordinator/src/conversations.ts';
import {Sessions} from '../packages/coordinator/src/sessions.ts';

const now = new Date('2026-11-10T12:00:00Z').getTime();
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
type Metadata = {native_session_id:string; title?:{value:string;source:'provider'|'user'}} | null;

function fixture(t:TestContext) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,
    provider TEXT,native_session_id TEXT,runtime_directory TEXT,request_json TEXT,result_json TEXT,updated_at TEXT,agent_profile_json TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE approvals(operation_id TEXT PRIMARY KEY,state TEXT);
    CREATE TABLE approval_intents(operation_id TEXT PRIMARY KEY,execution_state TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);
    CREATE TABLE management_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,payload_json TEXT,created_at TEXT);`);
  const calls = {read:0,grant:0,launch:0};
  const events:Array<{kind:string;payload:any}> = [];
  const profile = {id:'agent',revision:1,archived_at:null,provider:'claude',name:'Title fixture'};
  let read:(_chat:string,session:string)=>Promise<Metadata> = async (_chat,session)=>({native_session_id:'native-'+session});
  const sessions = {live:new Map(),
    get:(id:string)=>({...db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!,project_id:'project'}),
    recoveryEligibility:(id:string)=>Sessions.prototype.recoveryEligibility.call({db} as Sessions,id)};
  const host = {closed:false,maintenance:false,config:{grants:[],command_profiles:[]},
    revokeGrant:async()=>{},store:{db,revoke(){},hasUnresolvedMutations:()=>false}};
  const ports = {assertProject(){},host:()=>host,validate:async()=>{},
    issueGrant:async()=>{calls.grant++;throw Error('Title observation cannot grant execution');},
    abandonGrant:async()=>{throw Error('No title grant can exist');},
    launch:()=>{calls.launch++;throw Error('Title observation cannot launch a model');},
    nativeMetadata:async(chat:string,session:string)=>{calls.read++;return read(chat,session);},
    event:(kind:string,payload:any)=>events.push({kind,payload})};
  const chat = new Conversations(db,sessions as any,{get:()=>profile} as any,ports as any);
  chat.create({id:'chat',project_id:'project',agent_profile_id:'agent',expected_profile_revision:1});
  const history = (id='first',status='succeeded',parent?:string) => {
    const stamp = new Date().toISOString();
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?,NULL)').run(id,id,status,'grant-'+id,
      profile.provider,'native-'+id,'fixture-runtime','{}','{}',stamp);
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,grant_id,parent_session_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,'chat',id,'fixture','Question','Preserved reply',status,'grant-'+id,parent??null,stamp,stamp);
  };
  const completed = (id='first') => chat.observe(id,'session.succeeded',{});
  const advance = async (ms:number) => { t.mock.timers.tick(ms); await flush(); };
  t.after(async()=>{chat.stopPending();await chat.interjections.close();db.close();});
  return {db,chat,calls,events,history,completed,advance,profile,
    setReader(reader:typeof read){read=reader;},
    assertNoModel(){assert.equal(calls.grant,0);assert.equal(calls.launch,0);}};
}

test('a native title arriving after the first read is applied and notified without model work',async t=>{
  const f=fixture(t);f.history();
  f.setReader(async(_chat,id)=>({native_session_id:'native-'+id,...(f.calls.read===2
    ?{title:{value:'Delayed native title',source:'provider' as const}}:{})}));
  f.completed();await flush();assert.equal(f.calls.read,1);assert.equal(f.chat.get('chat').title,'新会话');
  await f.advance(1999);assert.equal(f.calls.read,1);
  await f.advance(1);assert.equal(f.calls.read,2);assert.equal(f.chat.get('chat').title,'Delayed native title');
  assert.equal(f.chat.get('chat').title_source,'native');
  assert.ok(f.events.some(event=>event.kind==='conversation.updated'&&event.payload.conversation_id==='chat'));
  await f.advance(120000);assert.equal(f.calls.read,2);f.assertNoModel();
});

test('Codex reads the latest native thread name and preserves an explicit name identical to the message', async t => {
  const f = fixture(t);
  f.profile.provider = 'codex';
  f.history();
  f.setReader(async (_chat, id) => ({
    native_session_id: 'native-' + id,
    ...(f.calls.read === 2 ? { title: { value: 'Question', source: 'provider' as const } } : {}),
  }));
  f.completed();
  await flush();
  assert.equal(f.chat.get('chat').title_source, 'default');
  await f.advance(2000);
  assert.equal(f.chat.get('chat').title, 'Question');
  assert.equal(f.chat.get('chat').title_source, 'native');
  assert.equal(f.events.filter(event => event.kind === 'conversation.updated' && event.payload.revision === f.chat.get('chat').revision).length, 1);
  f.assertNoModel();
});

test('empty metadata retries only three times and duplicate completion cannot renew its budget',async t=>{
  const f=fixture(t);f.history();f.completed();f.completed();await flush();assert.equal(f.calls.read,1);
  for(const [delay,count]of [[2000,2],[5000,3],[10000,4]]){
    await f.advance(delay-1);assert.equal(f.calls.read,count-1);
    await f.advance(1);assert.equal(f.calls.read,count);
  }
  f.completed();await flush();await f.advance(120000);assert.equal(f.calls.read,4);f.assertNoModel();
});

test('an immediately available native title schedules no delayed reads',async t=>{
  const f=fixture(t);f.history();f.setReader(async(_chat,id)=>({native_session_id:'native-'+id,title:{value:'Immediate native title',source:'provider'}}));
  f.completed();await flush();await f.advance(120000);
  assert.equal(f.calls.read,1);assert.equal(f.chat.get('chat').title,'Immediate native title');f.assertNoModel();
});

test('metadata network failures remain bounded background observations with original context intact',async t=>{
  const f=fixture(t);f.history();
  const before=f.db.prepare("SELECT * FROM agent_sessions WHERE id='first'").get();
  f.setReader(async()=>{throw Error('Isolated metadata connection unavailable');});
  f.completed();await flush();
  for(const delay of [2000,5000,10000])await f.advance(delay);
  await f.advance(120000);assert.ok(f.calls.read>=1&&f.calls.read<=4);
  assert.equal(f.chat.get('chat').title,'新会话');assert.deepEqual(f.db.prepare("SELECT * FROM agent_sessions WHERE id='first'").get(),before);
  f.assertNoModel();
});

for(const change of ['manual','archive','delete','close','new_turn','native_event'] as const){
  test(`pending title retries stop after ${change}`,async t=>{
    const f=fixture(t);f.history();f.completed();await flush();assert.equal(f.calls.read,1);
    if(change==='manual'){
      const named=f.chat.update({conversation_id:'chat',expected_revision:f.chat.get('chat').revision,title:'Owner name'});
      f.chat.update({conversation_id:'chat',expected_revision:named.revision,title:null});
    }
    if(change==='archive'){
      const archived=f.chat.archive({conversation_id:'chat',expected_revision:f.chat.get('chat').revision,archived:true});
      f.chat.archive({conversation_id:'chat',expected_revision:archived.revision,archived:false});
    }
    if(change==='delete'){
      const deleted=f.chat.delete({conversation_id:'chat',expected_revision:f.chat.get('chat').revision});
      f.chat.restore({conversation_id:'chat',expected_revision:deleted.revision});
    }
    if(change==='close')f.chat.stopPending();
    if(change==='new_turn'){f.history('second','running','first');f.chat.observe('second','session.started',{});}
    if(change==='native_event')f.chat.observe('first','title',{title:'Pushed native title',native_session_id:'native-first'});
    await f.advance(120000);assert.equal(f.calls.read,1);f.assertNoModel();
    if(change==='native_event')assert.equal(f.chat.get('chat').title,'Pushed native title');
  });
}

for(const change of ['manual','new_turn','close','native_id'] as const){
  test(`a delayed in-flight title cannot apply after ${change}`,async t=>{
    const f=fixture(t);f.history();
    let release!:(value:Metadata)=>void;
    f.setReader(async(_chat,id)=>f.calls.read===1?{native_session_id:'native-'+id}:new Promise(resolve=>{release=resolve;}));
    f.completed();await flush();await f.advance(2000);assert.equal(f.calls.read,2);
    if(change==='manual')f.chat.update({conversation_id:'chat',expected_revision:f.chat.get('chat').revision,title:'Owner title'});
    if(change==='new_turn'){f.history('second','running','first');f.chat.observe('second','session.started',{});}
    if(change==='close')f.chat.stopPending();
    if(change==='native_id')f.db.prepare("UPDATE agent_sessions SET native_session_id='different-context' WHERE id='first'").run();
    release({native_session_id:'native-first',title:{value:'Must not apply',source:'provider'}});await flush();
    assert.notEqual(f.chat.get('chat').title,'Must not apply');
    await f.advance(120000);assert.equal(f.calls.read,2);f.assertNoModel();
  });
}

test('syncNativeTitle rejects leaked Crossnode prompt context and raw turn-prompt echoes from stale remote metadata helpers', async t => {
  const f = fixture(t);
  f.history();
  f.db.prepare("UPDATE conversation_turns SET text=? WHERE id='first'").run('继续完成，我已经调大权限了');
  const leaked = [
    '继续完成，我已经调大权限了 [Crossnode current-turn authorization] {"permission_mode":"full_access"}',
    '继续完成，我已经调大权限了 [Crossnode current-turn auth…',
    '继续完成，我已经调大权限了',
  ];
  let index = 0;
  f.setReader(async (_chat, id) => ({
    native_session_id: 'native-' + id,
    title: { value: leaked[Math.min(index++, leaked.length - 1)], source: 'provider' },
  }));
  f.completed();
  await flush();
  for (const delay of [2000, 5000, 10000]) await f.advance(delay);
  assert.equal(f.chat.get('chat').title, '新会话');
  assert.equal(f.chat.get('chat').title_source, 'default');
  f.assertNoModel();
});

test('Conversations startup cleans historical corrupted native titles without altering manual or healthy titles', async t => {
  const f = fixture(t);
  f.history();
  f.chat.create({ id: 'manual-chat', project_id: 'project', agent_profile_id: 'agent', expected_profile_revision: 1 });
  f.chat.create({ id: 'healthy-chat', project_id: 'project', agent_profile_id: 'agent', expected_profile_revision: 1 });

  const polluted = '继续完成，我已经调大权限了 [Crossnode current-turn authorization] {"permission_mode":"full_access"}';
  f.db.prepare("UPDATE conversations SET title=?,title_source='native' WHERE id='chat'").run(polluted);
  f.db.prepare("UPDATE conversation_turns SET native_title=?,native_title_session_id='native-first',native_title_source='provider' WHERE id='first'").run(polluted);
  f.db.prepare("UPDATE conversations SET title=?,title_source='manual' WHERE id='manual-chat'").run(polluted);
  f.db.prepare("UPDATE conversations SET title='Crossnode 错误原因分析',title_source='native' WHERE id='healthy-chat'").run();

  const reloaded = new Conversations(f.db, (f.chat as any).sessions, (f.chat as any).profiles, (f.chat as any).ports);
  try {
    assert.equal(reloaded.get('chat').title, '新会话');
    assert.equal(reloaded.get('chat').title_source, 'default');
    assert.equal(f.db.prepare("SELECT native_title FROM conversation_turns WHERE id='first'").get()?.native_title, null);
    assert.equal(reloaded.get('manual-chat').title, polluted);
    assert.equal(reloaded.get('manual-chat').title_source, 'manual');
    assert.equal(reloaded.get('healthy-chat').title, 'Crossnode 错误原因分析');
    assert.equal(reloaded.get('healthy-chat').title_source, 'native');
  } finally {
    reloaded.stopPending();
    await reloaded.interjections.close();
  }
});
