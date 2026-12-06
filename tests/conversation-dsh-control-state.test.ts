import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Conversations } from '../packages/coordinator/src/conversations.ts';

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,provider TEXT,
    updated_at TEXT,native_session_id TEXT,runtime_directory TEXT,request_json TEXT,result_json TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);`);
  const launches: any[] = [], eligibility: any[] = [], grants: any[] = [];
  let launchSucceeds = true;
  const profile = { id: 'profile', name: 'Fixture', revision: 1, provider: 'dsh', archived_at: null };
  const sessions = {
    live: new Map(),
    get(id: string): any {
      const row = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id);
      assert.ok(row, 'fixture session exists: ' + id);
      return { ...row, result: JSON.parse(String(row.result_json ?? '{}')) };
    },
    conversationRuntimes: { closeConversation: async (_id: string) => {} },
    forkEligibility(id: string, boundary?: string): any {
      eligibility.push({ id, boundary });
      return { allowed: true, reason: null, message: null };
    },
  };
  const host = { closed: false, maintenance: false, config: { grants, command_profiles: [] }, store: { db } };
  const ports = {
    assertProject: () => {}, host: () => host, validate: async () => {},
    issueGrant: async (input: any) => {
      grants.push({ ...input, id: 'grant-' + input.session_id });
      return { id: 'grant-' + input.session_id };
    },
    abandonGrant: async () => {},
    launch(input: any) {
      launches.push(input);
      const nativeId = !launchSucceeds ? null : input.resume_from
        ? sessions.get(input.resume_from).native_session_id : 'native-' + input.id;
      db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?)').run(
        input.id, input.idempotency_key, launchSucceeds ? 'succeeded' : 'failed', input.grant_id,
        'dsh', new Date().toISOString(), nativeId, '/runtime/' + (nativeId ?? input.id),
        JSON.stringify(input), JSON.stringify({ model_started: launchSucceeds }),
      );
      return sessions.get(input.id);
    },
  };
  let chat = new Conversations(db, sessions as any, { get: () => profile } as any, ports as any);
  chat.create({ id: 'source', project_id: 'project', agent_profile_id: 'profile', expected_profile_revision: 1 });
  function history(id: string, chatId = 'source', nativeId = 'native-source') {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, chatId, id, 'fixture', id, 'reply-' + id, 'succeeded', now, now);
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?)').run(
      id, id, 'succeeded', null, 'dsh', now, nativeId, '/runtime/' + nativeId,
      JSON.stringify({}), JSON.stringify({ model_started: true }),
    );
    chat.branchStore.append(chatId, id);
  }
  const fork = (turnId = 'b', source = 'source') => chat.fork({
    conversation_id: source, turn_id: turnId, expected_revision: chat.get(source).revision,
  });
  const send = (id: string, conversationId: string, newContext = false) => chat.send({
    id, conversation_id: conversationId, text: id, idempotency_key: id,
    expected_revision: chat.get(conversationId).revision, ...(newContext ? { new_context: true } : {}),
  });
  const resend = (id: string, turnId: string, conversationId: string) => chat.resend({
    id, turn_id: turnId, conversation_id: conversationId, text: id, idempotency_key: id,
    expected_revision: chat.get(conversationId).revision,
  });
  return { db, sessions, ports, history, fork, send, resend, launches, eligibility,
    get chat() { return chat; },
    failLaunch(value: boolean) { launchSucceeds = !value; },
    reopen() { chat = new Conversations(db, sessions as any, { get: () => profile } as any, ports as any); },
  };
}

const controls = {provider:'dsh' as const,permission_mode:'workspace-write',sandbox_mode:'workspace-write',approval_policy:'ask'};
const state = () => ({provider:'dsh',native_session_id:'native-source',mode:'plan',native_controls:controls,
  source:'command',command_id:'command-1',intent:{mode:'default',native_controls:controls}});
function observe(f:ReturnType<typeof fixture>, turn:string, params=state()) {
  f.chat.observe(turn,'native.event',{native:{method:'crossnode/nativeControlState',params}});
}

test('native control observations survive reopen and pass intent without rewriting settings or grants', async t=>{
 const f=fixture(t);f.history('a'); const before=f.chat.get('source').settings;
 observe(f,'a'); assert.equal(f.chat.get('source').native_control_state?.mode,'plan');
 assert.deepEqual(f.chat.get('source').settings,before);
 f.reopen();assert.equal(f.chat.get('source').native_control_state?.mode,'plan');
 await f.send('b','source');assert.deepEqual(f.launches[0].dsh_control_intent,state().intent);
 assert.equal(f.launches[0].resume_from,'a');assert.deepEqual(f.chat.get('source').settings,before);
});

test('foreign identities and older turns cannot overwrite current native state; new contexts clear it', async t=>{
 const f=fixture(t);f.history('a');observe(f,'a');f.history('b');
 observe(f,'a',{...state(),mode:'default'});assert.equal(f.chat.get('source').native_control_state?.mode,'plan');
 observe(f,'b',{...state(),native_session_id:'foreign'});assert.equal(f.chat.get('source').native_control_state?.native_session_id,'native-source');
 await f.send('fresh','source',true);assert.equal(f.launches[0].dsh_control_intent,undefined);
 assert.equal(f.chat.get('source').native_control_state,undefined);
});

test('explicit same-value UI selection survives late old-turn telemetry and applies once', async t=>{
 const f=fixture(t);f.history('a');observe(f,'a');
 const current=f.chat.get('source');
 f.chat.update({conversation_id:'source',expected_revision:current.revision,settings:{...current.settings,work_mode:'default'}});
 observe(f,'a',{...state(),command_id:'late-old-command'});
 await f.send('b','source');assert.equal(f.launches[0].dsh_control_intent.mode,'plan');
 observe(f,'b',{...state(),mode:'default',intent:{...state().intent,mode:'default'}});
 await f.send('c','source');assert.equal(f.launches[1].dsh_control_intent.mode,'default');
});

test('rejected settings do not mutate the intent override', t=>{
 const f=fixture(t);f.history('a');observe(f,'a');const current=f.chat.get('source');
 assert.throws(()=>f.chat.update({conversation_id:'source',expected_revision:current.revision,
   settings:{...current.settings,native_controls:{provider:'claude',permission_mode:'default'}}}),{code:'INVALID_CONFIG'});
 assert.equal(f.db.prepare('SELECT dsh_control_intent_override_json AS value FROM conversations WHERE id=?').get('source')!.value,null);
});

for(const supported of [false,true])test('DSH UI plan preserves native permission policy only with actual SDK support: '+supported,async t=>{
 const f=fixture(t);(f.ports as any).nativePlanSupported=async()=>supported;
 const current=f.chat.get('source');f.chat.update({conversation_id:'source',expected_revision:current.revision,
   settings:{...current.settings,work_mode:'plan',native_controls:controls,authorization:{...current.settings.authorization,permission_mode:'ask'}}});
 await f.send('a','source');const grant=(f.ports.host().config.grants as any[])[0];
 assert.equal(grant.modes.includes('edit'),supported);
 assert.equal(f.launches[0].dsh_native_plan,supported?true:undefined);
});

test('consecutive field selections merge pending intent and ignore defaults inserted by parsing', async t=>{
 const f=fixture(t);f.history('a');const ro={...controls,permission_mode:'read-only',sandbox_mode:'read-only'};
 const actual={...controls,permission_mode:'danger-full-access',sandbox_mode:'danger-full-access',approval_policy:'never'};
 observe(f,'a',{...state(),native_controls:actual,intent:{mode:'default',native_controls:ro}});
 const current=f.chat.get('source');
 const {native_controls: omitted,...base}=current.settings;
 f.chat.update({conversation_id:'source',expected_revision:current.revision,settings:{...base,work_mode:'default'}});
 const changed=f.chat.get('source');const {work_mode: modeOmitted,...permissionOnly}=changed.settings;
 f.chat.update({conversation_id:'source',expected_revision:changed.revision,settings:{...permissionOnly,native_controls:ro}});
 observe(f,'a',{...state(),native_controls:actual,intent:{mode:'default',native_controls:ro},command_id:'late'});
 await f.send('b','source');
 assert.equal(f.launches[0].dsh_control_intent.mode,'plan');
 assert.equal(f.launches[0].dsh_control_intent.native_controls.sandbox_mode,'danger-full-access');
 assert.equal(f.launches[0].dsh_control_requested.mode,'default');
 assert.equal(f.launches[0].native_controls.sandbox_mode,'read-only');
});

test('retained native permissions are admitted as actual controls without expanding the project grant', async t=>{
 const f=fixture(t);const ro={...controls,permission_mode:'read-only',sandbox_mode:'read-only'};
 let current=f.chat.get('source');f.chat.update({conversation_id:'source',expected_revision:current.revision,
   settings:{...current.settings,native_controls:ro}});
 f.history('a');const actual={...controls,permission_mode:'danger-full-access',sandbox_mode:'danger-full-access',approval_policy:'never'};
 observe(f,'a',{...state(),native_controls:actual,intent:{mode:'default',native_controls:ro}});
 await f.send('b','source');
 assert.equal(f.launches[0].native_controls.sandbox_mode,'danger-full-access');
 assert.equal(f.launches[0].dsh_control_requested.native_controls.sandbox_mode,'read-only');
 const grant=(f.ports.host().config.grants as any[])[0];
 assert.deepEqual(grant.modes,['read']);
 assert.equal(grant.permission_mode,'read_only');
});

for(const selected of ['mode','native_controls'] as const)test('explicit selection metadata distinguishes one picker from echoed settings: '+selected,async t=>{
 const f=fixture(t);const ro={...controls,permission_mode:'read-only',sandbox_mode:'read-only'};
 let current=f.chat.get('source');f.chat.update({conversation_id:'source',expected_revision:current.revision,
   settings:{...current.settings,native_controls:ro}});
 f.history('a');const actual={...controls,permission_mode:'danger-full-access',sandbox_mode:'danger-full-access',approval_policy:'never'};
 observe(f,'a',{...state(),native_controls:actual,intent:{mode:'default',native_controls:ro}});
 current=f.chat.get('source');f.chat.update({conversation_id:'source',expected_revision:current.revision,
   settings:{...current.settings,work_mode:'default'},dsh_control_selection:[selected]});
 await f.send('b','source');const launch=f.launches[0];
 assert.equal(launch.dsh_control_intent.mode,selected==='mode'?'plan':'default');
 assert.equal(launch.dsh_control_intent.native_controls.sandbox_mode,selected==='mode'?'read-only':'danger-full-access');
 assert.equal(launch.native_controls.sandbox_mode,selected==='mode'?'danger-full-access':'read-only');
 assert.equal((f.ports.host().config.grants as any[])[0].permission_mode,'read_only');
});

test('pending native selections remain visible until applied and are context-bound', async t=>{
 const f=fixture(t);f.history('a');observe(f,'a');let current=f.chat.get('source');
 assert.deepEqual(current.native_control_pending,{mode:false,native_controls:false});
 f.chat.update({conversation_id:'source',expected_revision:current.revision,settings:{...current.settings,work_mode:'default'},dsh_control_selection:['mode']});
 assert.deepEqual(f.chat.get('source').native_control_pending,{mode:true,native_controls:false});
 observe(f,'a',{...state(),command_id:'late'});
 assert.equal(f.chat.get('source').native_control_pending?.mode,true);
 await f.send('b','source');assert.equal(f.chat.get('source').native_control_pending?.mode,true);
 observe(f,'b',{...state(),mode:'default'});
 assert.equal(f.chat.get('source').native_control_pending?.mode,false);
 await f.send('reset','source',true);
 assert.equal(f.chat.get('source').native_control_pending,undefined);
});

for(const temporary of [true,false])test('legacy UI plan exit restores only a temporary downgrade: '+temporary,async t=>{
 const f=fixture(t);(f.ports as any).nativePlanSupported=async()=>false;
 const full={...controls,permission_mode:'danger-full-access',sandbox_mode:'danger-full-access',approval_policy:'never'};
 const ro={...controls,permission_mode:'read-only',sandbox_mode:'read-only',approval_policy:'never'};
 let current=f.chat.get('source');
 f.chat.update({conversation_id:'source',expected_revision:current.revision,settings:{...current.settings,work_mode:'plan',native_controls:full,
   authorization:{...current.settings.authorization,permission_mode:'full_access',full_access_confirmed:true}}});
 await f.send('a','source');
 observe(f,'a',{...state(),native_session_id:'native-a',native_controls:ro,intent:{mode:'plan',native_controls:full},legacy_plan_permissions:temporary} as any);
 current=f.chat.get('source');f.chat.update({conversation_id:'source',expected_revision:current.revision,
   settings:{...current.settings,work_mode:'default'},dsh_control_selection:['mode']});
 await f.send('b','source');
 assert.equal(f.launches[1].native_controls.sandbox_mode,temporary?'danger-full-access':'read-only');
 assert.equal((f.ports.host().config.grants as any[])[1].permission_mode,'full_access');
 assert.equal(f.launches[1].dsh_control_requested.native_controls.sandbox_mode,'danger-full-access');
});
