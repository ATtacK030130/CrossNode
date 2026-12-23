import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ConversationInterjections, captureInterjectionDisplayAnchor} from '../packages/coordinator/src/conversation-interjections.ts';
import {conversationSettingsSchema} from '../packages/coordinator/src/conversation-contracts.ts';
import type {Conversation,ConversationTurn} from '../packages/coordinator/src/conversations.ts';
import type {Host} from '../packages/p0-host/src/host.ts';
import type {NativeInterjectionResult} from '../packages/agent-host/src/native-interjection.ts';
import {testPng} from './fixtures/png.ts';

const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));

test('submission display anchors use stable message identities and UTF-16 offsets without claiming a read receipt',()=>{
  const output = {version:1 as const,messages:[{id:'dsh:8:3',text:'表格🌟',channel:'progress' as const,status:'streaming' as const,basis:'protocol' as const}],
    final_message_id:null,status:'streaming' as const,truncated:false};
  assert.deepEqual(captureInterjectionDisplayAnchor('turn',output,42),{session_id:'turn',message_id:'dsh:8:3',offset:4,event_sequence:42,previous:[]});
  assert.equal(captureInterjectionDisplayAnchor('turn',{...output,truncated:true},42)?.offset,4);
  assert.equal(captureInterjectionDisplayAnchor('turn',{...output,messages:[],truncated:true},42),undefined);
  assert.deepEqual(captureInterjectionDisplayAnchor('turn',{...output,messages:[...output.messages,{...output.messages[0],id:'next',text:'new draft'}]},43)?.previous,
    [{message_id:'dsh:8:3',offset:4}]);
});

test('a durable submission anchor survives later output, receipt delivery and reloading without being recaptured',async()=>{
  const f=fixture();let calls=0;
  (f.ports as any).displayAnchor=()=>{calls++;return {session_id:'turn',message_id:'dsh:8:3',offset:128,event_sequence:42};};
  try {
    const queued=f.store.submit(f.args());
    assert.equal(queued.status,'dispatching');assert.equal(queued.display_anchor?.offset,128);
    await tick();
    (f.ports as any).displayAnchor=()=>{throw Error('must not recapture after stream advances');};
    assert.deepEqual(f.store.submit(f.args()).display_anchor,queued.display_anchor);
    const reloaded=new ConversationInterjections(f.db,f.ports);
    assert.deepEqual(reloaded.get({conversation_id:'chat',id:'input'}).display_anchor,queued.display_anchor);
    assert.equal(calls,1);assert.equal(f.sends.length,0);
    await reloaded.close();
  } finally {await f.close();}
});
function fixture() {
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE conversation_turns(id TEXT,status TEXT,settings_json TEXT); CREATE TABLE agent_sessions(id TEXT,request_json TEXT,status TEXT,agent_profile_json TEXT,inference_options_json TEXT)');
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?)').run('turn','{}','running',JSON.stringify({profile_id:'profile',profile_revision:1}),'{}');
  const c={id:'chat',project_id:'project',branch_id:'original',deleted:false,revision:1,agent_profile_id:'profile',expected_profile_revision:1,
    agent_profile:{id:'profile',provider:'antigravity',revision:1,archived_at:null},status:'running',active_session_id:'turn',last_session_id:'turn',cleanup_pending:false,
    settings:conversationSettingsSchema.parse({}),runtime_options:{}} as unknown as Conversation;
  db.prepare('INSERT INTO conversation_turns VALUES(?,?,?)').run('turn','running',JSON.stringify(c.settings));
  let capable=true,imageCapable=false,audioCapable=false,embeddedContextCapable=false,unresolved=false,allowed=true;
  let deliver:(...args:any[])=>Promise<NativeInterjectionResult>=async()=>({status:'accepted',delivery:'current_turn',native_message_id:'native'});
  const sends:any[]=[];
  const interrupts:Array<{conversationId:string;sessionId:string}>=[];
  const ports={get:(id:string)=>{assert.equal(id,'chat');return c;},
    host:()=>({closed:false,maintenance:false,store:{hasUnresolvedMutations:()=>unresolved}} as unknown as Host),
    capability:()=>({
      supported:capable,
      ...(imageCapable?{images:true}:{}),
      ...(audioCapable?{audio:true}:{}),
      ...(embeddedContextCapable?{embeddedContext:true}:{}),
    }),allowed:()=>allowed,ensureBranch:()=>c.branch_id='original',pathIds:()=>['turn'],
    profileRevisionCompatible:(profileId:string,revision:number)=>profileId===c.agent_profile_id&&revision===c.agent_profile?.revision&&!c.agent_profile.archived_at,
    interrupt:(conversationId:string,sessionId:string)=>{interrupts.push({conversationId,sessionId});},
    deliver:(...args:any[])=>deliver(...args),send:async(input:any)=>{sends.push(input);c.active_session_id=input.id;c.status='running';
      db.prepare('INSERT INTO conversation_turns(id,status) VALUES(?,?)').run(input.id,'accepted');return {turn:{id:input.id} as ConversationTurn};}};
  const store=new ConversationInterjections(db,ports);
  const args=(id='input')=>({id,conversation_id:'chat',idempotency_key:id,expected_revision:1,text:'Please also check the tests.'});
  return {db,c,ports,store,args,sends,interrupts,setCapability:(v:boolean)=>capable=v,setImageCapability:(v:boolean)=>imageCapable=v,setAudioCapability:(v:boolean)=>audioCapable=v,setEmbeddedContextCapability:(v:boolean)=>embeddedContextCapable=v,setUnresolved:(v:boolean)=>unresolved=v,setAllowed:(v:boolean)=>allowed=v,
    delivery:(fn:typeof deliver)=>deliver=fn,async close(){await store.close();db.close();}};
}

test('Native interjections persist once, return actual receipt, and reject reused IDs with changed text',async()=>{
  const f=fixture();let calls=0;f.delivery(async()=>{calls++;return {status:'accepted',delivery:'current_turn',native_message_id:'native'};});
  try {assert.equal(f.store.submit(f.args()).status,'dispatching');await tick();
    assert.equal(f.store.submit(f.args()).status,'accepted');assert.equal(calls,1);assert.equal(f.sends.length,0);
    assert.throws(()=>f.store.submit({...f.args(),text:'Changed'}),{code:'IDEMPOTENCY_CONFLICT'});
    assert.throws(()=>f.store.get({conversation_id:'other',id:'input'}));
  } finally {await f.close();}
});
test('Delivery uncertainty is never retried or silently converted into a queued second model call',async()=>{
  const f=fixture();f.delivery(async()=>({status:'unknown',delivery:'current_turn',reason:'CONTROL_TIMEOUT'}));
  try {f.store.submit(f.args());await tick();f.c.active_session_id=null;f.c.status='idle';await f.store.reconcile();
    assert.equal(f.store.list({conversation_id:'chat'})[0].status,'unknown');assert.equal(f.sends.length,0);
    assert.equal(f.store.hasUncertain('chat',['turn']),true);assert.equal(f.store.hasUncertain('chat',['new-context']),false);
    assert.throws(()=>f.store.cancel({conversation_id:'chat',id:'input'}),{code:'BUSY'});
  } finally {await f.close();}
});
test('Unsupported providers queue durably, wait for cleanup, and dispatch messages in order without overlap',async()=>{
  const f=fixture();f.setCapability(false);
  try {f.store.submit(f.args('one'));f.store.submit(f.args('two'));await tick();assert.equal(f.sends.length,0);
    f.c.active_session_id=null;f.c.status='idle';f.c.cleanup_pending=true;await f.store.reconcile();assert.equal(f.sends.length,0);
    f.c.cleanup_pending=false;await f.store.reconcile();assert.equal(f.sends.length,1);assert.equal(f.sends[0].text,f.args().text);
    await f.store.reconcile();assert.equal(f.sends.length,1);
    f.c.active_session_id=null;f.c.status='idle';await f.store.reconcile();assert.equal(f.sends.length,2);
    assert.equal(f.store.get({conversation_id:'chat',id:'one'}).delivery,'next_turn');
  } finally {await f.close();}
});
test('Stop pauses pending inputs; a late native rejection cannot restart them; explicit resume is required',async()=>{
  const f=fixture();let finish!:(r:NativeInterjectionResult)=>void;
  f.delivery(()=>new Promise(r=>{finish=r;}));
  try {f.store.submit(f.args());f.store.pause('chat','OWNER_STOPPED');
    finish({status:'rejected',delivery:'current_turn',reason:'NO_ACTIVE_TURN'});await tick();
    assert.equal(f.store.get({conversation_id:'chat',id:'input'}).status,'paused');
    f.c.active_session_id=null;f.c.status='cancelled';await f.store.reconcile();assert.equal(f.sends.length,0);
    f.store.resume({conversation_id:'chat',id:'input'});await tick();assert.equal(f.sends.length,1);
  } finally {await f.close();}
});
test('New attachments and changed runtime options wait for a separately authorized turn',async()=>{
  const f=fixture();let deliveries=0;f.delivery(async()=>{deliveries++;return {status:'accepted',delivery:'current_turn'};});
  try {f.store.submit({...f.args(),runtime_options:{model:'another'}});await tick();assert.equal(deliveries,0);
    f.c.active_session_id=null;f.c.status='idle';await f.store.reconcile();assert.equal(f.sends[0].runtime_options.model,'another');
    assert.throws(()=>f.store.submit({...f.args('invalid-artifact'),attachments:[{artifact_id:'artifact_missing'}]}));
    assert.equal(f.store.list({conversation_id:'chat'}).length,1);
  } finally {await f.close();}
});
test('Changed permissions pause the queued snapshot rather than restoring old privileges',async()=>{
  const f=fixture();f.setCapability(false);
  try {f.store.submit(f.args());await tick();f.c.active_session_id=null;f.c.status='idle';f.c.settings.authorization.command_profiles=['new-command'];
    await f.store.reconcile();assert.equal(f.sends.length,0);assert.equal(f.store.get({conversation_id:'chat',id:'input'}).status,'paused');
    f.store.resume({conversation_id:'chat',id:'input'});await tick();assert.equal(f.sends.length,1);
    assert.deepEqual(f.sends[0].settings.authorization.command_profiles,['new-command']);
  } finally {await f.close();}
});
test('Changed next-turn settings cannot inject a message into the earlier running configuration',async()=>{
  const f=fixture();let deliveries=0;f.delivery(async()=>{deliveries++;return {status:'accepted',delivery:'current_turn'};});
  try {f.c.settings.disabled_extension_ids=['next-turn-extension'];f.store.submit(f.args());await tick();
    assert.equal(deliveries,0);assert.equal(f.store.get({conversation_id:'chat',id:'input'}).status,'queued');
    f.c.active_session_id=null;f.c.status='idle';await f.store.reconcile();
    assert.deepEqual(f.sends[0].settings.disabled_extension_ids,['next-turn-extension']);
  } finally {await f.close();}
});
test('Restart keeps unsent inputs paused and uncertain native sends unknown without replay',async()=>{
  const f=fixture();f.setCapability(false);
  try {f.store.submit(f.args());await tick();await f.store.close();
    f.db.prepare("UPDATE conversation_interjections SET status='dispatching' WHERE id='input'").run();
    const restored=new ConversationInterjections(f.db,f.ports);assert.equal(restored.get({conversation_id:'chat',id:'input'}).status,'unknown');
    assert.equal(f.sends.length,0);await restored.close();
  } finally {await f.close();}
});
test('History stays on its branch while admitted input on a retained native turn remains visible',async()=>{
  const f=fixture();try {f.store.submit(f.args('native'));await tick();f.setCapability(false);f.store.submit(f.args('queued'));await tick();
    f.store.cancel({conversation_id:'chat',id:'queued'});f.c.branch_id='other';
    const listed=f.store.list({conversation_id:'chat'});assert.deepEqual(listed.map(i=>i.id),['native']);
    assert.equal(f.store.get({conversation_id:'chat',id:'queued'}).status,'cancelled');
  }finally{await f.close();}
});

test('Queued inputs can be paused for editing, edited in place including attachment removal, and reject edits when dispatching or accepted',async()=>{
  const f=fixture();f.setCapability(false);
  f.db.exec('CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,path TEXT NOT NULL,hash TEXT NOT NULL,bytes INTEGER NOT NULL,created_at TEXT NOT NULL,metadata_json TEXT)');
  const now=new Date().toISOString();
  f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)').run('art-1','project','a.txt','sha256:0001',10,now,null);
  f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)').run('art-2','project','b.txt','sha256:0002',12,now,null);
  try {
    f.store.submit({...f.args('q1'),mode:'queue',text:'Original draft',attachments:[{artifact_id:'art-1'},{artifact_id:'art-2'}]});
    const paused=f.store.pauseItem({conversation_id:'chat',id:'q1'});
    assert.equal(paused.status,'paused');
    assert.equal(paused.error?.code,'EDITING');
    // Idempotent pause on already-paused item
    assert.equal(f.store.pauseItem({conversation_id:'chat',id:'q1'}).status,'paused');
    // Cannot drain while locked in paused state
    f.c.active_session_id=null;f.c.status='idle';await f.store.reconcile();
    assert.equal(f.sends.length,0);
    // Removing one attachment while clearing text is valid because one attachment remains
    const removedOne=f.store.edit({conversation_id:'chat',id:'q1',text:'',remove_attachment_ids:['art-1']});
    assert.equal(removedOne.text,'');
    assert.deepEqual(removedOne.attachments.map(a=>a.artifact_id),['art-2']);
    assert.equal(removedOne.status,'paused');
    // Removing the last remaining attachment with empty text is rejected
    assert.throws(()=>f.store.edit({conversation_id:'chat',id:'q1',text:'   ',remove_attachment_ids:['art-2']}),{code:'INVALID_INPUT'});
    // Edit text and resume immediately drains updated text and remaining attachment
    const edited=f.store.edit({conversation_id:'chat',id:'q1',text:'Refined draft',resume:true});
    assert.equal(edited.text,'Refined draft');
    assert.equal(edited.status,'queued');
    await tick();
    assert.equal(f.sends.length,1);
    assert.equal(f.sends[0].text,'Refined draft');
    assert.deepEqual(f.sends[0].attachments,[{artifact_id:'art-2'}]);
    // Already accepted cannot be edited, paused, or sent now
    assert.throws(()=>f.store.edit({conversation_id:'chat',id:'q1',text:'Too late'}),{code:'BUSY'});
    assert.throws(()=>f.store.pauseItem({conversation_id:'chat',id:'q1'}),{code:'BUSY'});
    assert.throws(()=>f.store.sendNow({conversation_id:'chat',id:'q1'}),{code:'BUSY'});
    // Dispatching native item also rejects edit / pause / sendNow with BUSY
    f.c.active_session_id='turn';f.c.status='running';f.setCapability(true);
    let resolveDelivery!:(r:NativeInterjectionResult)=>void;
    f.delivery(()=>new Promise(r=>{resolveDelivery=r;}));
    const inflight=f.store.submit({...f.args('d1'),mode:'auto',text:'In flight'});
    assert.equal(inflight.status,'dispatching');
    assert.throws(()=>f.store.edit({conversation_id:'chat',id:'d1',text:'Nope'}),{code:'BUSY'});
    assert.throws(()=>f.store.pauseItem({conversation_id:'chat',id:'d1'}),{code:'BUSY'});
    assert.throws(()=>f.store.sendNow({conversation_id:'chat',id:'d1'}),{code:'BUSY'});
    resolveDelivery({status:'accepted',delivery:'current_turn',native_message_id:'n-d1'});
    await tick();
  } finally {await f.close();}
});

test('sendNow jumps ahead of earlier queued items and only interrupts when interrupt_if_unsteerable is true',async()=>{
  const f=fixture();f.setCapability(false);
  try {
    f.store.submit({...f.args('q1'),mode:'queue',text:'First queued'});
    f.store.submit({...f.args('q2'),mode:'queue',text:'Second queued'});
    f.store.submit({...f.args('q3'),mode:'queue',text:'Third queued'});
    assert.equal(f.interrupts.length,0);
    // sendNow with interrupt_if_unsteerable: false promotes q3 without interrupting the running turn
    const noInterrupt=f.store.sendNow({conversation_id:'chat',id:'q3',interrupt_if_unsteerable:false});
    assert.equal(noInterrupt.status,'queued');
    assert.deepEqual(f.interrupts,[]);
    // Promote q2 with sendNow + interrupt_if_unsteerable: true interrupts running turn and jumps ahead of q3 and q1
    const promoted=f.store.sendNow({conversation_id:'chat',id:'q2',interrupt_if_unsteerable:true});
    assert.equal(promoted.status,'queued');
    assert.deepEqual(f.interrupts,[{conversationId:'chat',sessionId:'turn'}]);
    f.c.active_session_id=null;f.c.status='cancelled';
    await f.store.reconcile();
    assert.equal(f.sends.length,1);
    assert.equal(f.sends[0].text,'Second queued');
    // Once promoted turn finishes cleanly, q3 (higher priority than q1) drains next, then q1
    f.c.active_session_id=null;f.c.status='idle';
    await f.store.reconcile();
    assert.equal(f.sends.length,2);
    assert.equal(f.sends[1].text,'Third queued');
    f.c.active_session_id=null;f.c.status='idle';
    await f.store.reconcile();
    assert.equal(f.sends.length,3);
    assert.equal(f.sends[2].text,'First queued');
  } finally {await f.close();}
});

test('Steer mode alone never interrupts the running reply when native delivery is rejected or runtime is unsteerable',async()=>{
  const f=fixture();
  f.delivery(async()=>({status:'rejected',delivery:'current_turn',reason:'TURN_NOT_READY'}));
  try {
    f.store.submit({...f.args('q-normal'),mode:'queue',text:'Normal queued'});
    f.store.submit({...f.args('steer-plain'),mode:'steer',text:'Small correction'});
    await tick();
    assert.deepEqual(f.interrupts,[]);
    assert.equal(f.store.get({conversation_id:'chat',id:'steer-plain'}).status,'queued');
    // A runtime that cannot steer at all queues the steer ahead of normal items instead of killing the reply.
    f.setCapability(false);
    f.store.submit({...f.args('steer-unsteerable'),mode:'steer',text:'Another correction'});
    await tick();
    assert.deepEqual(f.interrupts,[]);
    assert.equal(f.store.get({conversation_id:'chat',id:'steer-unsteerable'}).status,'queued');
    // When the running turn finishes naturally, the steered items drain ahead of normal queued items.
    f.c.active_session_id=null;f.c.status='idle';
    await f.store.reconcile();
    assert.equal(f.sends[0].text,'Another correction');
  } finally {await f.close();}
});

test('Steer mode with an explicit interrupt falls back to interrupt when native delivery returns a retryable rejection, but explicit Stop still pauses it',async()=>{
  const f=fixture();
  f.delivery(async()=>({status:'rejected',delivery:'current_turn',reason:'TURN_NOT_READY'}));
  try {
    f.store.submit({...f.args('steer-1'),mode:'steer',interrupt_if_unsteerable:true,text:'Urgent correction'});
    await tick();
    assert.deepEqual(f.interrupts,[{conversationId:'chat',sessionId:'turn'}]);
    assert.equal(f.store.get({conversation_id:'chat',id:'steer-1'}).status,'queued');
    // Explicit user Stop overrides steer and pauses the item
    f.store.pause('chat','OWNER_STOPPED');
    assert.equal(f.store.get({conversation_id:'chat',id:'steer-1'}).status,'paused');
    f.c.active_session_id=null;f.c.status='cancelled';
    await f.store.reconcile();
    assert.equal(f.sends.length,0);
  } finally {await f.close();}
});

test('An automatic message joins the running turn behind one still being delivered, but never overtakes a waiting one',async()=>{
  const f=fixture();
  f.delivery(()=>new Promise(()=>{}));
  try {
    assert.equal(f.store.submit(f.args('one')).status,'dispatching');
    assert.equal(f.store.submit(f.args('two')).status,'dispatching');
    f.store.submit({...f.args('waits'),mode:'queue'});
    assert.equal(f.store.submit(f.args('behind')).status,'queued');
  } finally {f.db.exec('PRAGMA user_version');f.db.close();}
});

test('Flush steers every queued message in order when the turn can take them',async()=>{
  const f=fixture();const delivered:string[]=[];
  f.delivery(async(_c:string,_s:string,input:any)=>{delivered.push(input.text);return {status:'accepted',delivery:'current_turn'};});
  try {
    for(const id of ['a','b','c'])f.store.submit({...f.args(id),mode:'queue',text:id});
    assert.deepEqual(f.store.flush({conversation_id:'chat',interrupt:'if_unsteerable',session_id:'turn'}),{sent:3,interrupted:false});
    for(let i=0;i<5;i++)await tick();
    assert.deepEqual(delivered,['a','b','c']);
    assert.deepEqual(f.interrupts,[]);
    assert.deepEqual(f.store.list({conversation_id:'chat'}).map(row=>row.status),['accepted','accepted','accepted']);
    assert.deepEqual(f.store.flush({conversation_id:'chat',interrupt:'if_unsteerable'}),{sent:0,interrupted:false});
  } finally {await f.close();}
});

test('Flush interrupts once and starts one turn with everything when the turn cannot be steered',async()=>{
  const f=fixture();f.setCapability(false);
  const refs=(name:string)=>`${name}\n\n<crossnode_directory_refs>\nnote\n${JSON.stringify(['C:/'+name])}\n</crossnode_directory_refs>`;
  try {
    f.store.submit({...f.args('a'),mode:'queue',text:refs('a')});
    f.store.submit({...f.args('b'),mode:'queue',text:refs('b')});
    f.store.submit({...f.args('held'),mode:'queue',text:'held'});
    f.store.pauseItem({conversation_id:'chat',id:'held'});
    assert.deepEqual(f.store.flush({conversation_id:'chat',interrupt:'if_unsteerable',session_id:'turn'}),{sent:2,interrupted:true});
    assert.deepEqual(f.interrupts,[{conversationId:'chat',sessionId:'turn'}]);
    f.c.active_session_id=null;f.c.status='cancelled';await f.store.reconcile();
    assert.equal(f.sends.length,1);
    assert.equal(f.sends[0].text,'a\n\nb\n\n<crossnode_directory_refs>\nnote\n["C:/a","C:/b"]\n</crossnode_directory_refs>');
    const rows=f.store.list({conversation_id:'chat'});
    assert.deepEqual(rows.map(row=>row.status),['accepted','accepted','paused']);
    assert.equal(rows[0].delivered_session_id,f.sends[0].id);
    assert.equal(rows[1].delivered_session_id,f.sends[0].id);
  } finally {await f.close();}
});

test('A flushed message the runtime cannot take yet holds the later ones back with it',async()=>{
  const f=fixture();const delivered:string[]=[];
  f.delivery(async(_c:string,_s:string,input:any)=>{delivered.push(input.text);
    return input.text==='b'?{status:'rejected',delivery:'current_turn',reason:'TURN_NOT_READY'}:{status:'accepted',delivery:'current_turn'};});
  try {
    for(const id of ['a','b','c'])f.store.submit({...f.args(id),mode:'queue',text:id});
    f.store.flush({conversation_id:'chat',interrupt:'if_unsteerable'});
    for(let i=0;i<5;i++)await tick();
    assert.deepEqual(delivered,['a','b']);
    assert.equal(f.interrupts.length,1);
    f.c.active_session_id=null;f.c.status='cancelled';await f.store.reconcile();
    assert.deepEqual(f.sends.map(send=>send.text),['b\n\nc']);
  } finally {await f.close();}
});

test('Escape always interrupts the turn it saw, sends the queue next, and never stops a newer turn',async()=>{
  const f=fixture();
  try {
    f.store.submit({...f.args('a'),mode:'queue',text:'a'});
    f.store.submit({...f.args('command'),mode:'queue',text:'/compact'});
    assert.deepEqual(f.store.flush({conversation_id:'chat',interrupt:'always',session_id:'older-turn'}),{sent:2,interrupted:false});
    assert.deepEqual(f.store.flush({conversation_id:'chat',interrupt:'always',session_id:'turn'}),{sent:2,interrupted:true});
    assert.equal(f.interrupts.length,1);
    f.c.active_session_id=null;f.c.status='cancelled';await f.store.reconcile();
    f.c.active_session_id=null;f.c.status='idle';await f.store.reconcile();
    assert.deepEqual(f.sends.map(send=>send.text),['a','/compact'],'a command keeps its own turn');
  } finally {await f.close();}
});

test('Take back withdraws everything undelivered except a message open in its own editor',async()=>{
  const f=fixture();
  try {
    f.store.submit({...f.args('a'),mode:'queue',text:'a'});
    f.store.submit({...f.args('editing'),mode:'queue',text:'editing'});
    f.store.pauseItem({conversation_id:'chat',id:'editing'});
    f.store.submit({...f.args('b'),mode:'queue',text:'b'});
    const returned=f.store.takeBack({conversation_id:'chat'});
    assert.deepEqual(returned.map(row=>[row.text,row.status,row.error?.code]),[['a','cancelled','TAKEN_BACK'],['b','cancelled','TAKEN_BACK']]);
    assert.equal(f.store.get({conversation_id:'chat',id:'editing'}).status,'paused');
    assert.deepEqual(f.store.takeBack({conversation_id:'chat'}),[]);
    f.c.active_session_id=null;f.c.status='idle';await f.store.reconcile();
    assert.equal(f.sends.length,0);
  } finally {await f.close();}
});

test('Attachments steer with scoped artifact refs plus inline previews when supported, while visual images stay queued without image steering',async()=>{
  const f=fixture();
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cn-ij-img-'));
  const artifactsDir=path.join(dir,'artifacts');
  await fs.mkdir(artifactsDir,{recursive:true});
  const png=testPng();
  const pngHash='sha256:'+createHash('sha256').update(png).digest('hex');
  const pdfBytes=Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n','utf8');
  const pdfHash='sha256:'+createHash('sha256').update(pdfBytes).digest('hex');
  const mp4Bytes=Buffer.from([0x00,0x00,0x00,0x18,0x66,0x74,0x79,0x70,0x69,0x73,0x6f,0x6d]);
  const mp4Hash='sha256:'+createHash('sha256').update(mp4Bytes).digest('hex');
  const zipBytes=Buffer.from('PK\x03\x04demozip','binary');
  const zipHash='sha256:'+createHash('sha256').update(zipBytes).digest('hex');
  await fs.writeFile(path.join(artifactsDir,'art-img'),png);
  await fs.writeFile(path.join(artifactsDir,'art-pdf'),pdfBytes);
  await fs.writeFile(path.join(artifactsDir,'art-mp4'),mp4Bytes);
  await fs.writeFile(path.join(artifactsDir,'art-zip'),zipBytes);
  f.db.exec('CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,project_id TEXT,path TEXT,hash TEXT,bytes INTEGER,created_at TEXT,metadata_json TEXT,storage_id TEXT)');
  const now=new Date().toISOString();
  f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)')
    .run('art-img','project','attachment/shot.png',pngHash,png.length,now,JSON.stringify({name:'shot.png',mime_type:'image/png',kind:'image'}),null);
  f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)')
    .run('art-pdf','project','attachment/doc.pdf',pdfHash,pdfBytes.length,now,JSON.stringify({name:'doc.pdf',mime_type:'application/pdf',kind:'file'}),null);
  f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)')
    .run('art-mp4','project','attachment/clip.mp4',mp4Hash,mp4Bytes.length,now,JSON.stringify({name:'clip.mp4',mime_type:'video/mp4',kind:'video'}),null);
  f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)')
    .run('art-zip','project','attachment/pkg.zip',zipHash,zipBytes.length,now,JSON.stringify({name:'pkg.zip',mime_type:'application/zip',kind:'file'}),null);
  (f.ports as any).host=()=>({
    closed:false,maintenance:false,
    config:{workspace:{id:'project'},state_dir:dir},
    store:{hasUnresolvedMutations:()=>false},
  });
  const delivered:any[]=[];
  f.delivery(async(_conv:string,_sess:string,input:any)=>{
    delivered.push(input);
    return {status:'accepted',delivery:'current_turn',native_message_id:'agy-img-'+delivered.length};
  });
  try {
    // Without capability.images, pure image AND mixed image+PDF interjections queue for next_turn (never dropping vision).
    f.setImageCapability(false);
    const queuedImg=f.store.submit({...f.args('img-queued'),text:'',attachments:[{artifact_id:'art-img'}]});
    assert.equal(queuedImg.status,'queued');
    assert.equal(queuedImg.delivery,'next_turn');
    const queuedMixedImgPdf=f.store.submit({...f.args('img-pdf-queued'),mode:'steer',text:'look at both',attachments:[{artifact_id:'art-img'},{artifact_id:'art-pdf'}]});
    assert.equal(queuedMixedImgPdf.status,'queued');
    assert.equal(queuedMixedImgPdf.delivery,'next_turn');
    assert.equal(delivered.length,0);

    const waitSettled=async(id:string)=>{
      for(let i=0;i<100 && f.store.get({conversation_id:'chat',id}).status==='dispatching';i++){
        await new Promise(r=>setTimeout(r,5));
      }
    };

    // Without embeddedContext, PDF and ZIP still steer via scoped_artifact + artifact_ids + manifest!
    const pdfScoped=f.store.submit({...f.args('pdf-scoped'),mode:'steer',text:'read pdf and zip',attachments:[{artifact_id:'art-pdf'},{artifact_id:'art-zip'}]});
    assert.equal(pdfScoped.status,'dispatching');
    await waitSettled('pdf-scoped');
    assert.equal(f.store.get({conversation_id:'chat',id:'pdf-scoped'}).status,'accepted');
    assert.equal(delivered.length,1);
    assert.deepEqual(delivered[0].artifact_ids,['art-pdf','art-zip']);
    assert.equal(delivered[0].images,undefined);
    assert.equal(delivered[0].embeddedContexts,undefined);
    assert.match(delivered[0].text,/^read pdf and zip\n\n<crossnode_message_attachments>/);
    assert.match(delivered[0].text,/"artifact_id":"art-pdf".*"delivery":"scoped_artifact"/);
    assert.match(delivered[0].text,/"artifact_id":"art-zip".*"delivery":"scoped_artifact"/);

    // Enabling capability.images lets sendNow steer that queued pure-image draft natively with artifact_ids + manifest (unlocking artifacts_save).
    f.setImageCapability(true);
    const sentNow=f.store.sendNow({conversation_id:'chat',id:'img-queued',interrupt_if_unsteerable:true});
    assert.equal(sentNow.status,'dispatching');
    await waitSettled('img-queued');
    assert.equal(f.interrupts.length,0);
    assert.equal(f.store.get({conversation_id:'chat',id:'img-queued'}).status,'accepted');
    assert.equal(f.store.get({conversation_id:'chat',id:'img-queued'}).delivery,'current_turn');
    assert.equal(delivered.length,2);
    assert.deepEqual(delivered[1].artifact_ids,['art-img']);
    assert.match(delivered[1].text,/<crossnode_message_attachments>/);
    assert.match(delivered[1].text,/"artifact_id":"art-img".*"delivery":"native_image"/);
    assert.equal(delivered[1].images.length,1);
    assert.equal(delivered[1].images[0].mime_type,'image/png');
    assert.equal(delivered[1].images[0].sha256,pngHash);

    // Fresh image + text interjection steers directly when capability.images is true.
    const steered=f.store.submit({...f.args('img-direct'),mode:'steer',text:'check screenshot',attachments:[{artifact_id:'art-img'}]});
    assert.equal(steered.status,'dispatching');
    await waitSettled('img-direct');
    assert.equal(f.store.get({conversation_id:'chat',id:'img-direct'}).status,'accepted');
    assert.equal(delivered.length,3);
    assert.match(delivered[2].text,/^check screenshot\n\n<crossnode_message_attachments>/);
    assert.equal(delivered[2].images[0].image_base64,png.toString('base64'));
    assert.deepEqual(delivered[2].artifact_ids,['art-img']);

    // Native audio + UTF-8 embeddedContext + PDF/MP4 resource.blob + ZIP scoped_artifact all steer in one message when advertised.
    const wav=Buffer.from('RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00','binary');
    const wavHash='sha256:'+createHash('sha256').update(wav).digest('hex');
    const noteText='hello embedded context\n';
    const noteBuf=Buffer.from(noteText,'utf8');
    const noteHash='sha256:'+createHash('sha256').update(noteBuf).digest('hex');
    await fs.writeFile(path.join(artifactsDir,'art-wav'),wav);
    await fs.writeFile(path.join(artifactsDir,'art-txt'),noteBuf);
    f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)')
      .run('art-wav','project','attachment/clip.wav',wavHash,wav.length,now,JSON.stringify({name:'clip.wav',mime_type:'audio/wav'}),null);
    f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)')
      .run('art-txt','project','attachment/notes.txt',noteHash,noteBuf.length,now,JSON.stringify({name:'notes.txt',mime_type:'text/plain'}),null);

    f.setAudioCapability(true);
    f.setEmbeddedContextCapability(true);
    const mixed=f.store.submit({...f.args('mixed-steer'),mode:'steer',text:'check all formats',attachments:[
      {artifact_id:'art-img'},{artifact_id:'art-wav'},{artifact_id:'art-txt'},{artifact_id:'art-pdf'},{artifact_id:'art-mp4'},{artifact_id:'art-zip'},
    ]});
    assert.equal(mixed.status,'dispatching');
    await waitSettled('mixed-steer');
    assert.equal(f.store.get({conversation_id:'chat',id:'mixed-steer'}).status,'accepted');
    assert.equal(delivered.length,4);
    assert.deepEqual(delivered[3].artifact_ids,['art-img','art-wav','art-txt','art-pdf','art-mp4','art-zip']);
    assert.equal(delivered[3].images[0].sha256,pngHash);
    assert.equal(delivered[3].audio[0].mime_type,'audio/wav');
    assert.equal(delivered[3].audio[0].sha256,wavHash);
    assert.equal(delivered[3].embeddedContexts.length,3);
    assert.equal(delivered[3].embeddedContexts[0].text,noteText);
    assert.equal(delivered[3].embeddedContexts[1].mime_type,'application/pdf');
    assert.equal(delivered[3].embeddedContexts[1].blob_base64,pdfBytes.toString('base64'));
    assert.equal(delivered[3].embeddedContexts[2].mime_type,'video/mp4');
    assert.equal(delivered[3].embeddedContexts[2].blob_base64,mp4Bytes.toString('base64'));
    assert.match(delivered[3].text,/"artifact_id":"art-pdf".*"delivery":"embedded_context"/);
    assert.match(delivered[3].text,/"artifact_id":"art-mp4".*"delivery":"embedded_context"/);
    assert.match(delivered[3].text,/"artifact_id":"art-zip".*"delivery":"scoped_artifact"/);

    // Wire text exceeding 100,000 chars even with compact manifest stays queued for next_turn.
    const nearLimit=f.store.submit({...f.args('wire-too-long'),mode:'steer',text:'x'.repeat(99_900),attachments:[{artifact_id:'art-zip'}]});
    assert.equal(nearLimit.status,'queued');
    assert.equal(nearLimit.delivery,'next_turn');
    assert.equal(delivered.length,4);

    // A preview decoding failure preserves the original; a changed original must
    // never trigger next_turn or interrupt an otherwise healthy running turn.
    const badPdf = Buffer.from('not PDF');
    await fs.writeFile(path.join(artifactsDir, 'bad-pdf'), badPdf);
    f.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)').run('bad-pdf', 'project', 'attachment/test.pdf',
      'sha256:' + createHash('sha256').update(badPdf).digest('hex'), badPdf.length, now, null, null);
    const pdfOnly = { mode: 'steer', text: '', interrupt_if_unsteerable: true, attachments: [{ artifact_id: 'bad-pdf' }] };
    f.store.submit({ ...f.args('unsupported-preview'), ...pdfOnly });
    await waitSettled('unsupported-preview');
    assert.equal(delivered.length, 5);
    assert.deepEqual(delivered[4].artifact_ids, ['bad-pdf']);
    assert.equal(delivered[4].embeddedContexts, undefined);
    assert.match(delivered[4].text, /"delivery":"scoped_artifact"/);
    await fs.writeFile(path.join(artifactsDir, 'bad-pdf'), Buffer.from('changed'));
    f.store.submit({ ...f.args('changed-original'), ...pdfOnly });
    await waitSettled('changed-original');
    const bad = f.store.get({ conversation_id: 'chat', id: 'changed-original' });
    assert.equal(bad.status, 'rejected');
    assert.equal(bad.error?.code, 'VERSION_CONFLICT');
    assert.deepEqual(f.interrupts, []);
    assert.equal(delivered.length, 5);
  } finally {
    await f.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
});
