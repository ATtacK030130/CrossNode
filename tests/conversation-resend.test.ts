import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Conversations} from '../packages/coordinator/src/conversations.ts';
import {conversationProcedures} from '../packages/coordinator/src/conversation-contracts.ts';

function fixture(t:TestContext) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,provider TEXT,
    updated_at TEXT,native_session_id TEXT,runtime_directory TEXT,request_json TEXT,result_json TEXT,project_id TEXT DEFAULT 'project',node_id TEXT DEFAULT 'local');
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT,tool TEXT,updated_at TEXT,created_at TEXT,result_json TEXT);
    CREATE TABLE file_changes(operation_id TEXT,status TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);`);
  const launches:any[]=[],grants:any[]=[],closed:string[]=[];
  const profile={id:'profile',name:'Fixture',revision:1,provider:'claude',archived_at:null};
  const sessions={live:new Map(),get:(id:string)=>{
    const row=db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!;
    return {...row,result:JSON.parse(String(row.result_json??'{}'))};
  },conversationRuntimes:{closeConversation:async(id:string)=>{closed.push(id);}},
    recoveryEligibility:(_id:string)=>({available:false,reason:'interruption_unclassified'}),
    forkEligibility:(_id:string)=>({allowed:true,reason:null,message:null})};
  const host={closed:false,maintenance:false,config:{grants,command_profiles:[],node_id:'local',workspace:{root:process.cwd()}},checkouts:{list:()=>[{checkout_id:'primary',code_root:process.cwd()}]},store:{db}};
  const ports={assertProject:()=>{},host:()=>host,validate:async()=>{},
    issueGrant:async(input:any)=>{grants.push({...input,id:'grant-'+input.session_id});return {id:'grant-'+input.session_id};},
    abandonGrant:async()=>{},launch:(input:any)=>{
      launches.push(input);const now=new Date().toISOString();
      db.prepare('INSERT INTO agent_sessions(id,key,status,grant_id,provider,updated_at,native_session_id,runtime_directory,request_json,result_json) VALUES(?,?,?,?,?,?,?,?,?,?)').run(input.id,input.idempotency_key,'failed',input.grant_id,'claude',now,
        null,'/fixture-runtime',JSON.stringify(input),JSON.stringify({model_started:false}));
      return sessions.get(input.id);
    }};
  let chat=new Conversations(db,sessions as any,{get:()=>profile} as any,ports as any);
  chat.create({id:'chat',project_id:'project',agent_profile_id:'profile',expected_profile_revision:1});
  const history=(id:string,started=true,chatId='chat')=>{
    const now=new Date().toISOString();
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id,chatId,id,'fixture',id,'reply-'+id,'failed',now,now);
    db.prepare('INSERT INTO agent_sessions(id,key,status,grant_id,provider,updated_at,native_session_id,runtime_directory,request_json,result_json) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,id,'failed',null,'claude',now,started?'native-shared':null,
      '/fixture-runtime',JSON.stringify({}),JSON.stringify({model_started:started}));
    chat.branchStore.append(chatId,id);
  };
  const resend=(id:string,source='b',text='edited')=>({conversation_id:'chat',turn_id:source,id,
    expected_revision:chat.get('chat').revision,text,attachments:[],idempotency_key:id});
  return {db,sessions,ports,history,resend,launches,grants,closed,get chat(){return chat;},reopen(){chat=new Conversations(db,sessions as any,{get:()=>profile} as any,ports as any);}};
}

test('edit resend forks immutable history, switches versions without execution, and survives reopening',async t=>{
  const f=fixture(t);f.history('a');f.history('b');f.history('c');
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'fork');
  const request=f.resend('edited-b');const result=await f.chat.resend(request);
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','edited-b']);
  assert.deepEqual(f.launches[0].fork_from,{session_id:'b'});
  assert.equal(f.launches[0].resume_from,undefined);
  assert.equal(f.db.prepare('SELECT text FROM conversation_turns WHERE id=?').get('b')!.text,'b');
  assert.equal(f.db.prepare('SELECT assistant_text FROM conversation_turns WHERE id=?').get('c')!.assistant_text,'reply-c');
  const branches=f.chat.branches({conversation_id:'chat'});assert.equal(branches.length,2);
  assert.equal(result.conversation.turn_count,2);assert.equal(result.conversation.branch_count,2);
  const original=branches.find(branch=>!branch.current)!;
  const selected=await f.chat.selectBranch({conversation_id:'chat',branch_id:original.id,expected_revision:result.conversation.revision});
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','b','c']);
  assert.equal(f.launches.length,1);assert.equal(f.grants.length,1);assert.equal(f.closed.length,2);
  assert.deepEqual(await f.chat.selectBranch({conversation_id:'chat',branch_id:original.id,expected_revision:result.conversation.revision}),selected);
  f.reopen();assert.equal(f.chat.get('chat').branch_id,original.id);
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','b','c']);
});

test('rewind cuts the version before a message without executing, retries idempotently and forks the next send there',async t=>{
  const f=fixture(t);f.history('a');f.history('b');f.history('c');
  const preview=f.chat.rewindPreview({conversation_id:'chat',turn_id:'b'});
  assert.equal(preview.allowed,true);assert.equal(preview.removed_turns,2);assert.deepEqual(preview.session_ids,['b','c']);
  const revision=f.chat.get('chat').revision;
  const rewound=await f.chat.rewind({conversation_id:'chat',turn_id:'b',expected_revision:revision});
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a']);
  assert.equal(rewound.revision,revision+1);assert.equal(rewound.branch_count,2);
  assert.equal(f.launches.length,0);assert.equal(f.closed.length,1);
  // A retry of the same request returns the same version instead of failing on the bumped revision.
  assert.deepEqual(await f.chat.rewind({conversation_id:'chat',turn_id:'b',expected_revision:revision}),rewound);
  await assert.rejects(f.chat.rewind({conversation_id:'chat',turn_id:'a',expected_revision:revision}),/VERSION_CONFLICT|会话已更新/);
  await f.chat.send({conversation_id:'chat',id:'after-rewind',text:'again',idempotency_key:'after-rewind',expected_revision:rewound.revision});
  assert.deepEqual(f.launches[0].fork_from,{session_id:'b'});
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','after-rewind']);
  const original=f.chat.branches({conversation_id:'chat'}).find(branch=>branch.parent_branch_id===null)!;
  await f.chat.selectBranch({conversation_id:'chat',branch_id:original.id,expected_revision:f.chat.get('chat').revision});
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','b','c']);
});

test('rewinding to the first message leaves an empty version that starts a fresh context',async t=>{
  const f=fixture(t);f.history('a');f.history('b');
  const rewound=await f.chat.rewind({conversation_id:'chat',turn_id:'a',expected_revision:f.chat.get('chat').revision});
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),[]);
  assert.equal(rewound.turn_count,0);
  assert.equal(conversationProcedures['conversations.rewind'].safeParse({conversation_id:'chat',turn_id:'a'}).success,false);
});

const antigravity=(f:ReturnType<typeof fixture>)=>{
  f.db.prepare("UPDATE agent_sessions SET provider='antigravity'").run();
  // Antigravity ACP has no fork: any attempt to use one must fail the test.
  f.sessions.forkEligibility=()=>({allowed:false,reason:'CONVERSATION_FORK_UNAVAILABLE',message:'no fork'} as any);
};

test('Antigravity resends its latest unanswered message in place by resuming that native session',async t=>{
  const f=fixture(t);f.history('a');f.history('b');antigravity(f);
  f.db.prepare("UPDATE conversation_turns SET assistant_text='' WHERE id='b'").run();
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'in_place');
  await f.chat.resend(f.resend('agy-retry'));
  assert.equal(f.launches.length,1);assert.equal(f.launches[0].resume_from,'b');assert.equal(f.launches[0].fork_from,undefined);
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','agy-retry']);
});

test('Antigravity cannot rewind because its native context cannot be cut',async t=>{
  const f=fixture(t);f.history('a');f.history('b');antigravity(f);
  f.db.prepare("UPDATE conversation_turns SET assistant_text='' WHERE id='b'").run();
  assert.equal(f.chat.rewindPreview({conversation_id:'chat',turn_id:'b'}).allowed,false);
  await assert.rejects(f.chat.rewind({conversation_id:'chat',turn_id:'b',expected_revision:f.chat.get('chat').revision}));
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','b']);
});

test('Antigravity cannot resend an earlier, answered or file-changing message',async t=>{
  const f=fixture(t);f.history('a');f.history('b');antigravity(f);
  const preview=(id:string)=>f.chat.editPreview({conversation_id:'chat',turn_id:id});
  assert.equal(preview('a').allowed,false);assert.match(preview('a').message!,/最后一条/);
  assert.match(preview('b').message!,/已有回复/);
  f.db.prepare("UPDATE conversation_turns SET assistant_text='' WHERE id='b'").run();
  f.db.exec('CREATE TABLE IF NOT EXISTS conversation_file_changes(session_id TEXT NOT NULL,change_id TEXT NOT NULL,payload_json TEXT NOT NULL,PRIMARY KEY(session_id,change_id))');
  f.db.prepare("INSERT INTO conversation_file_changes VALUES('b','change','{}')").run();
  assert.match(preview('b').message!,/已修改文件/);
  await assert.rejects(f.chat.resend(f.resend('agy-blocked')),{code:'CONVERSATION_FORK_UNAVAILABLE'});
  assert.equal(f.launches.length,0);
});

test('known unsubmitted failures resend without a native fork while preserving exact request idempotency',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'retry');
  const request=f.resend('retry-b');await f.chat.resend(request);
  assert.equal(f.launches[0].resume_from,'a');assert.equal(f.launches[0].fork_from,undefined);
  await f.chat.resend(request);assert.equal(f.launches.length,1);
  await assert.rejects(f.chat.resend({...request,text:'different'}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','retry-b']);
  const normal=await f.chat.send({conversation_id:'chat',id:'next',text:'next',idempotency_key:'next',expected_revision:f.chat.get('chat').revision});
  assert.equal(normal.turn.id,'next');assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','retry-b','next']);
});

for(const status of ['awaiting_approval','unknown','partial','accepted','running'])
test('historical '+status+' tool records do not lock editing a stopped, unsubmitted message',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);
  f.db.prepare("UPDATE agent_sessions SET grant_id='historical-grant' WHERE id='a'").run();
  f.db.prepare('INSERT INTO operations(id,grant_id,status) VALUES(?,?,?)').run('historical-operation','historical-grant',status);
  const before=f.db.prepare('SELECT * FROM operations WHERE id=?').get('historical-operation');
  assert.deepEqual(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}),{
    allowed:true,reason:null,message:null,strategy:'retry',branch_id:f.chat.get('chat').branch_id,
  });
  const request=f.resend('retry-with-'+status);await f.chat.resend(request);await f.chat.resend(request);
  assert.equal(f.launches.length,1);assert.equal(f.launches[0].resume_from,'a');
  assert.deepEqual(f.db.prepare('SELECT * FROM operations WHERE id=?').get('historical-operation'),before);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM reconciliations').get()!.n,0);
  const oldSequence=f.db.prepare("SELECT sequence FROM conversation_turns WHERE id='b'").get()!.sequence;
  assert.equal(f.db.prepare("SELECT through_sequence FROM conversation_auto_resume_boundaries WHERE conversation_id='chat'").get()!.through_sequence,oldSequence);
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a',request.id]);
});

test('historical operation updates during idle-runtime disposal do not restore the edit lock',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);
  f.sessions.conversationRuntimes.closeConversation=async()=>{
    f.db.prepare("UPDATE agent_sessions SET grant_id='old-grant' WHERE id='a'").run();
    f.db.prepare("INSERT INTO operations(id,grant_id,status) VALUES('old-question','old-grant','awaiting_approval')").run();
  };
  await f.chat.resend(f.resend('retry-after-disposal'));
  assert.equal(f.launches.length,1);assert.equal(f.launches[0].resume_from,'a');
  assert.equal(f.db.prepare("SELECT status FROM operations WHERE id='old-question'").get()!.status,'awaiting_approval');
});

test('a first unsubmitted failure can be edited with a fresh context',async t=>{
  const f=fixture(t);f.history('first',false);
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'first'}).strategy,'new_context');
  const result=await f.chat.resend(f.resend('new-first','first','new question'));
  assert.equal(result.turn.context_reset,true);assert.equal(f.launches[0].fork_from,undefined);assert.equal(f.launches[0].resume_from,undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_turns').get()!.n,2);
});

test('unknown, active, missing native anchors, foreign messages and stale revisions cannot trigger resubmission',async t=>{
  const f=fixture(t);f.history('a');f.history('b');
  f.db.prepare("UPDATE agent_sessions SET status='unknown' WHERE id='b'").run();
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).allowed,false);
  await assert.rejects(f.chat.resend(f.resend('blocked')),{code:'CONVERSATION_BUSY'});
  f.db.prepare("UPDATE agent_sessions SET status='failed' WHERE id='b'").run();
  f.sessions.live.set('b',{});await assert.rejects(f.chat.resend(f.resend('busy')),{code:'CONVERSATION_BUSY'});f.sessions.live.clear();
  f.sessions.forkEligibility=()=>({allowed:false,reason:'NATIVE_FORK_UNSUPPORTED',message:'Unavailable'} as any);
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).reason,'NATIVE_FORK_UNSUPPORTED');
  assert.throws(()=>f.chat.editPreview({conversation_id:'chat',turn_id:'foreign'}),{code:'SCOPE_DENIED'});
  await assert.rejects(f.chat.resend({...f.resend('stale'),expected_revision:999}),{code:'VERSION_CONFLICT'});
  assert.equal(f.launches.length,0);assert.equal(f.chat.branches({conversation_id:'chat'}).length,0);
});

test('branch cursors cannot reach excluded turns and replaced native failures retain their fork prefix for a fresh explicit message',async t=>{
  const f=fixture(t);f.history('a');f.history('b');f.history('c');
  await f.chat.resend(f.resend('replacement'));
  assert.throws(()=>f.chat.messages({conversation_id:'chat',before:'c'}),{code:'SCOPE_DENIED'});
  await f.chat.send({conversation_id:'chat',id:'fresh-explicit',text:'fresh message',idempotency_key:'fresh-explicit',expected_revision:f.chat.get('chat').revision});
  assert.deepEqual(f.launches[1].fork_from,{session_id:'b'});assert.equal(f.launches[1].prompt,'fresh message');
  assert.equal(f.chat.get('chat').turn_count,3);
});

test('edited branches authorize only attachments in their retained prefix and do not auto-continue historical approvals',async t=>{
  const f=fixture(t);f.history('a');f.history('b');f.history('c');
  for(const id of ['a','b','c'])f.db.prepare('UPDATE conversation_turns SET attachments_json=? WHERE id=?')
    .run(JSON.stringify([{artifact_id:id+'-attachment'}]),id);
  await f.chat.resend(f.resend('edited-with-prefix'));
  assert.deepEqual(f.grants[0].artifact_ids,['a-attachment']);
  const boundary=f.db.prepare('SELECT through_sequence FROM conversation_auto_resume_boundaries WHERE conversation_id=?').get('chat');
  const originalSequence=f.db.prepare('SELECT sequence FROM conversation_turns WHERE id=?').get('c')!.sequence;
  assert.equal(boundary!.through_sequence,originalSequence);
  const original=f.chat.branches({conversation_id:'chat'})[0];
  assert.equal(original.parent_branch_id,null);
  await f.chat.selectBranch({conversation_id:'chat',branch_id:original.id,expected_revision:f.chat.get('chat').revision});
  assert.equal(f.db.prepare('SELECT through_sequence FROM conversation_auto_resume_boundaries WHERE conversation_id=?').get('chat')!.through_sequence,
    f.db.prepare('SELECT MAX(sequence) AS n FROM conversation_turns').get()!.n);
  assert.equal(f.launches.length,1);
});

test('a concurrent metadata update during idle-runtime disposal rejects resend before committing a branch',async t=>{
  const f=fixture(t);f.history('a');f.history('b');
  f.sessions.conversationRuntimes.closeConversation=async()=>{
    f.db.prepare('UPDATE conversations SET revision=revision+1 WHERE id=?').run('chat');
  };
  await assert.rejects(f.chat.resend(f.resend('changed-in-flight')),{code:'VERSION_CONFLICT'});
  assert.equal(f.chat.branches({conversation_id:'chat'}).length,0);assert.equal(f.launches.length,0);
});

test('resend and branch schemas require scope, revisions and a nonempty edited message',()=>{
  assert.equal(conversationProcedures['conversations.resend'].safeParse({conversation_id:'chat',turn_id:'a',id:'b',expected_revision:1,idempotency_key:'b'}).success,false);
  assert.equal(conversationProcedures['conversations.branch.select'].safeParse({conversation_id:'chat',branch_id:'b'}).success,false);
});

test('editing an unsubmitted message cuts later appends to its retained native context',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);f.history('c');
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'fork');
  await f.chat.resend(f.resend('retry-earlier'));
  assert.deepEqual(f.launches[0].fork_from,{session_id:'c'});
  assert.equal(f.launches[0].resume_from,undefined);
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','retry-earlier']);
});

test('a later independent context is not used as the fork boundary for an earlier unsubmitted message',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);f.history('c');
  f.db.prepare("UPDATE agent_sessions SET native_session_id='native-independent' WHERE id='c'").run();
  f.db.prepare("UPDATE conversation_turns SET context_reset=1 WHERE id='c'").run();
  await f.chat.resend(f.resend('retry-before-reset'));
  assert.equal(f.launches[0].resume_from,'a');
  assert.equal(f.launches[0].fork_from,undefined);
});

test('editing a failed new-context message preserves its reset even with older native history',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);f.history('c');
  f.db.prepare("UPDATE conversation_turns SET context_reset=1 WHERE id='b'").run();
  f.db.prepare("UPDATE agent_sessions SET native_session_id='native-new' WHERE id='c'").run();
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'new_context');
  await f.chat.resend(f.resend('retry-reset'));
  assert.equal(f.launches[0].resume_from,undefined);
  assert.equal(f.launches[0].fork_from,undefined);
  assert.equal(f.chat.getTurn('retry-reset').context_reset,true);
});

test('editing an executed context reset starts empty and does not inherit older attachment authority',async t=>{
  const f=fixture(t);f.history('a');f.history('b');f.history('c');
  f.db.prepare("UPDATE conversation_turns SET attachments_json=? WHERE id='a'").run(JSON.stringify([{artifact_id:'old-context-file'}]));
  f.db.prepare("UPDATE conversation_turns SET context_reset=1 WHERE id='b'").run();
  f.db.prepare("UPDATE agent_sessions SET native_session_id='native-new' WHERE id IN ('b','c')").run();
  f.sessions.forkEligibility=()=>({allowed:false,reason:'NATIVE_FORK_UNSUPPORTED',message:'Unavailable'} as any);
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'new_context');
  await f.chat.resend(f.resend('reset-replacement'));
  assert.equal(f.launches[0].fork_from,undefined);assert.equal(f.launches[0].resume_from,undefined);
  assert.deepEqual(f.grants[0].artifact_ids,[]);
  assert.equal(f.chat.getTurn('reset-replacement').context_reset,true);
});

test('reediting a failed fork retains its exact cut instead of resuming the old source',async t=>{
  const f=fixture(t);f.history('a');f.history('b');f.history('c');
  await f.chat.resend(f.resend('failed-fork'));
  await f.chat.resend(f.resend('failed-fork-again','failed-fork'));
  assert.deepEqual(f.launches[1].fork_from,{session_id:'b'});
  assert.equal(f.launches[1].resume_from,undefined);
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','failed-fork-again']);
});

test('a fork intent survives validation failure before session creation and a subsequent explicit message',async t=>{
  const f=fixture(t);f.history('a');f.history('b');f.history('c');
  f.ports.validate=async()=>{throw new Error('Fixture rejects before session creation');};
  await f.chat.resend(f.resend('no-session-yet'));
  assert.equal(f.db.prepare("SELECT 1 FROM agent_sessions WHERE id='no-session-yet'").get(),undefined);
  f.ports.validate=async()=>{};
  await f.chat.send({conversation_id:'chat',id:'explicit-after-rejection',text:'new instruction',idempotency_key:'explicit-after-rejection',expected_revision:f.chat.get('chat').revision});
  assert.deepEqual(f.launches[0].fork_from,{session_id:'b'});
  assert.equal(f.launches[0].resume_from,undefined);
});

test('returning to the original branch cannot resume edits appended to its shared native session',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);
  await f.chat.resend(f.resend('edited-b'));
  f.db.prepare("UPDATE agent_sessions SET native_session_id='native-shared',result_json=? WHERE id='edited-b'")
    .run(JSON.stringify({model_started:true}));
  const original=f.chat.branches({conversation_id:'chat'})[0];
  await f.chat.selectBranch({conversation_id:'chat',branch_id:original.id,expected_revision:f.chat.get('chat').revision});
  // Legacy failed launches may have their parent only in the original request.
  f.db.prepare("UPDATE agent_sessions SET request_json=? WHERE id='b'").run(JSON.stringify({resume_from:'a'}));
  await f.chat.send({conversation_id:'chat',id:'original-continues',text:'continue original',idempotency_key:'original-continues',expected_revision:f.chat.get('chat').revision});
  assert.deepEqual(f.launches[1].fork_from,{session_id:'edited-b'});
  assert.equal(f.launches[1].resume_from,undefined);
});

test('missing exact anchors on a later excluded native turn blocks retry without creating a branch',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);f.history('c');
  f.sessions.forkEligibility=()=>({allowed:false,reason:'NATIVE_FORK_UNSUPPORTED',message:'Unavailable'} as any);
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).allowed,false);
  await assert.rejects(f.chat.resend(f.resend('cannot-guess')),{code:'NATIVE_FORK_UNSUPPORTED'});
  assert.equal(f.launches.length,0);assert.equal(f.chat.branches({conversation_id:'chat'}).length,0);
});

test('an unknown historical message remains non-replayable after a later explicit context reset',async t=>{
  const f=fixture(t);f.history('a');f.history('b');
  f.db.prepare("UPDATE agent_sessions SET status='unknown' WHERE id='a'").run();
  f.db.prepare("UPDATE conversation_turns SET context_reset=1 WHERE id IN ('a','b')").run();
  assert.notEqual(f.chat.get('chat').status,'unknown');
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'a'}).reason,'CONVERSATION_RESULT_UNKNOWN');
  await assert.rejects(f.chat.resend(f.resend('unknown-retry','a')),{code:'CONVERSATION_RESULT_UNKNOWN'});
  assert.equal(f.launches.length,0);
});

function compactHistory(f:ReturnType<typeof fixture>,id:string,parent='a') {
  f.history(id);
  f.db.prepare("UPDATE conversation_turns SET kind='compact',status='succeeded',parent_session_id=?,context_json=? WHERE id=?")
    .run(parent,JSON.stringify({resume_from:parent}),id);
  f.db.prepare("UPDATE agent_sessions SET status='succeeded',request_json=?,result_json=? WHERE id=?")
    .run(JSON.stringify({control:'compact',resume_from:parent}),JSON.stringify({final_event:{status:'completed'}}),id);
}

test('editing an unsubmitted message after successful compaction resumes its original native context without a nonexistent input cut',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);compactHistory(f,'compact');
  const before=f.db.prepare("SELECT * FROM conversation_turns WHERE id='compact'").get();
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'retry');
  const request=f.resend('retry-after-compact');await f.chat.resend(request);await f.chat.resend(request);
  assert.equal(f.launches.length,1);assert.equal(f.launches[0].resume_from,'compact');
  assert.equal(f.launches[0].fork_from,undefined);assert.equal(f.launches[0].new_context,undefined);
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','compact','retry-after-compact']);
  assert.deepEqual(f.db.prepare("SELECT * FROM conversation_turns WHERE id='compact'").get(),before);
});

for(const next of ['resend','send'] as const)test('a persisted unsubmitted compact fork is repaired on explicit '+next+' after reopening',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);compactHistory(f,'compact');
  f.history('poisoned',false);
  const context={fork_from:{session_id:'compact'}};
  f.db.prepare("UPDATE conversation_turns SET context_json=?,parent_session_id='compact' WHERE id='poisoned'").run(JSON.stringify(context));
  f.db.prepare("UPDATE agent_sessions SET request_json=? WHERE id='poisoned'").run(JSON.stringify(context));
  // The existing failed edit's visible path excludes the compact just as in the reported incident.
  f.chat.branchStore.ensure('chat');
  const branch=f.chat.get('chat').branch_id!;
  f.db.prepare('UPDATE conversation_branches SET path_json=? WHERE id=?').run(JSON.stringify(['a','poisoned']),branch);
  f.reopen();
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'poisoned'}).strategy,'retry');
  if(next==='resend')await f.chat.resend(f.resend('next-explicit','poisoned'));
  else await f.chat.send({conversation_id:'chat',id:'next-explicit',text:'continue',expected_revision:f.chat.get('chat').revision,idempotency_key:'next-explicit'});
  assert.equal(f.launches[0].resume_from,'compact');assert.equal(f.launches[0].fork_from,undefined);
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),
    next==='send'?['a','compact','poisoned','next-explicit']:['a','compact','next-explicit']);
  assert.deepEqual(JSON.parse(String(f.db.prepare("SELECT context_json FROM conversation_turns WHERE id='poisoned'").get()!.context_json)),context,'historic intent remains audit evidence');
});

test('compaction does not hide a later real input when retrying an earlier unsubmitted message',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);compactHistory(f,'compact');f.history('later-input');
  assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'fork');
  await f.chat.resend(f.resend('retry-before-later'));
  assert.deepEqual(f.launches[0].fork_from,{session_id:'later-input'});assert.equal(f.launches[0].resume_from,undefined);
});

test('restored compaction precedes newer retained failures and stays unique across reediting',async t=>{
  const f=fixture(t);f.history('a');f.history('b',false);compactHistory(f,'compact');
  f.history('retained-failure',false);f.history('target-failure',false);
  for(const id of ['retained-failure','target-failure']){
    f.db.prepare('UPDATE conversation_turns SET context_json=? WHERE id=?').run(JSON.stringify({resume_from:'a'}),id);
  }
  f.chat.branchStore.ensure('chat');
  f.db.prepare('UPDATE conversation_branches SET path_json=? WHERE id=?')
    .run(JSON.stringify(['a','retained-failure','target-failure']),f.chat.get('chat').branch_id!);
  await f.chat.resend(f.resend('edited-target','target-failure'));
  assert.equal(f.launches[0].resume_from,'compact');
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','compact','retained-failure','edited-target']);
  await f.chat.resend(f.resend('edited-again','edited-target'));
  assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','compact','retained-failure','edited-again']);
  assert.equal(f.chat.messages({conversation_id:'chat'}).filter(turn=>turn.id==='compact').length,1);
});

test('compact labels without successful same-context control evidence cannot erase an actual fork boundary',async t=>{
  for(const invalid of ['failed','message','different-native','foreign-parent']){
    const f=fixture(t);f.history('a');f.history('b',false);compactHistory(f,'compact');
    if(invalid==='failed')f.db.prepare("UPDATE agent_sessions SET status='failed' WHERE id='compact'").run();
    if(invalid==='message')f.db.prepare("UPDATE conversation_turns SET kind='message' WHERE id='compact'").run();
    if(invalid==='different-native')f.db.prepare("UPDATE agent_sessions SET native_session_id='other-context' WHERE id='a'").run();
    if(invalid==='foreign-parent')f.db.prepare("UPDATE agent_sessions SET request_json=? WHERE id='compact'").run(JSON.stringify({control:'compact',resume_from:'foreign'}));
    if(invalid==='different-native'){
      assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'retry');
    }else{
      assert.equal(f.chat.editPreview({conversation_id:'chat',turn_id:'b'}).strategy,'fork');
      await f.chat.resend(f.resend('still-needs-boundary'));
      assert.deepEqual(f.launches[0].fork_from,{session_id:'compact'});
    }
  }
});

test('Antigravity cancelled resumed turn without persisted native_session_id recovers its bound parent context on resend, send, and compact',async t=>{
  const setupCancelledResumed=()=>{
    const f=fixture(t);f.history('a');f.history('b');antigravity(f);
    f.db.prepare("UPDATE conversation_turns SET status='succeeded' WHERE id='a'").run();
    f.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id='a'").run();
    f.db.prepare("UPDATE conversation_turns SET status='cancelled',assistant_text='',context_json=? WHERE id='b'")
      .run(JSON.stringify({resume_from:'a'}));
    f.db.prepare("UPDATE agent_sessions SET status='cancelled',native_session_id=NULL,request_json=?,result_json=? WHERE id='b'")
      .run(JSON.stringify({resume_from:'a'}),JSON.stringify({stop_reason:'cancelled'}));
    return f;
  };
  {
    const f=setupCancelledResumed();
    const preview=f.chat.editPreview({conversation_id:'chat',turn_id:'b'});
    assert.equal(preview.allowed,true);assert.equal(preview.strategy,'in_place');
    await f.chat.resend(f.resend('agy-resend-recovered'));
    assert.equal(f.launches.length,1);assert.equal(f.launches[0].resume_from,'a');assert.equal(f.launches[0].fork_from,undefined);
    assert.deepEqual(f.chat.messages({conversation_id:'chat'}).map(turn=>turn.id),['a','agy-resend-recovered']);
  }
  {
    const f=setupCancelledResumed();
    await f.chat.send({conversation_id:'chat',id:'agy-send-recovered',text:'continue',idempotency_key:'agy-send-recovered',
      expected_revision:f.chat.get('chat').revision});
    assert.equal(f.launches.length,1);assert.equal(f.launches[0].resume_from,'a');assert.equal(f.launches[0].fork_from,undefined);
  }
  {
    const f=setupCancelledResumed();
    await f.chat.compact({conversation_id:'chat',id:'agy-compact-recovered',idempotency_key:'agy-compact-recovered',
      expected_revision:f.chat.get('chat').revision});
    assert.equal(f.launches.length,1);assert.equal(f.launches[0].resume_from,'a');
  }
});

test('Antigravity editPreview rejects unavailable native context upfront when no valid resumed parent exists',async t=>{
  // Case 1: first turn cancelled without native_session_id and no resume_from
  {
    const f=fixture(t);f.history('first');antigravity(f);
    f.db.prepare("UPDATE conversation_turns SET status='cancelled',assistant_text='' WHERE id='first'").run();
    f.db.prepare("UPDATE agent_sessions SET status='cancelled',native_session_id=NULL,result_json=? WHERE id='first'")
      .run(JSON.stringify({stop_reason:'cancelled'}));
    const preview=f.chat.editPreview({conversation_id:'chat',turn_id:'first'});
    assert.equal(preview.allowed,false);assert.equal(preview.reason,'CONVERSATION_CONTEXT_UNAVAILABLE');
    await assert.rejects(f.chat.resend(f.resend('blocked-first','first')),{code:'CONVERSATION_CONTEXT_UNAVAILABLE'});
  }
  // Case 2: backup-restored conversation with cleared runtime_directory
  {
    const f=fixture(t);f.history('a');f.history('b');antigravity(f);
    f.db.prepare("UPDATE conversation_turns SET status='cancelled',assistant_text='',context_json=? WHERE id='b'")
      .run(JSON.stringify({resume_from:'a'}));
    f.db.prepare("UPDATE agent_sessions SET runtime_directory=NULL WHERE id IN ('a','b')").run();
    f.db.prepare("UPDATE agent_sessions SET status='cancelled',native_session_id=NULL,request_json=?,result_json=? WHERE id='b'")
      .run(JSON.stringify({resume_from:'a'}),JSON.stringify({stop_reason:'cancelled'}));
    const preview=f.chat.editPreview({conversation_id:'chat',turn_id:'b'});
    assert.equal(preview.allowed,false);assert.equal(preview.reason,'CONVERSATION_CONTEXT_UNAVAILABLE');
    await assert.rejects(f.chat.send({conversation_id:'chat',id:'blocked-backup',text:'hi',idempotency_key:'blocked-backup',
      expected_revision:f.chat.get('chat').revision}),{code:'CONVERSATION_CONTEXT_UNAVAILABLE'});
  }
  // Case 3: native_session_mismatch or context_reset must never fall back to prior turn
  for(const kind of ['mismatch','reset'] as const){
    const f=fixture(t);f.history('a');f.history('b');antigravity(f);
    f.db.prepare("UPDATE conversation_turns SET status='cancelled',assistant_text=?,context_reset=?,context_json=? WHERE id='b'")
      .run('',kind==='reset'?1:0,JSON.stringify({resume_from:'a'}));
    f.db.prepare("UPDATE agent_sessions SET status='cancelled',native_session_id=NULL,request_json=?,result_json=? WHERE id='b'")
      .run(JSON.stringify({resume_from:'a'}),JSON.stringify(kind==='mismatch'?{stop_reason:'native_session_mismatch'}:{stop_reason:'cancelled'}));
    const preview=f.chat.editPreview({conversation_id:'chat',turn_id:'b'});
    assert.equal(preview.allowed,false);assert.equal(preview.reason,'CONVERSATION_CONTEXT_UNAVAILABLE');
  }
});
