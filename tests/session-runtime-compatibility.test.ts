import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import type { AgentRuntimeSnapshot } from '../packages/coordinator/src/agent-runtime.ts';
import { nativeContentHash, readDshProviderReference, readDshProviderCatalogue } from '../packages/agent-host/src/native-config.ts';
import { captureDshResumeEvidence } from '../packages/agent-host/src/dsh-resume-compatibility.ts';
import { buildResumeCompatibility } from '../packages/coordinator/src/runtime-compatibility.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
test('legacy DSH resumes after an app/catalog update and another restart without replacing history or launching an incompatible account',
  { skip: process.platform !== 'win32', timeout: 20000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-resume-migration-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const db = new DatabaseSync(path.join(directory, 'catalogue.sqlite'));
    const nodes = new Nodes(db), profiles = new AgentProfiles(db);
    let sessions = new Sessions(db, nodes, profiles);
    t.after(async () => {
      await sessions.close(); await nodes.close(); await host.close(); db.close();
      assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-resume-migration-'));
      await fs.rm(directory, { recursive: true });
    });
    const nativeHome = path.join(directory, 'native');
    const config = path.join(nativeHome, 'profiles/web/cordis.yml');
    await fs.mkdir(path.dirname(config), { recursive: true });
    const provider = { apiKeyEnv: 'ROUTE_KEY', api: 'openai-completions', baseURL: 'https://example.invalid/v1',
      models: [{ id: 'model-a', contextWindow: 100000, reasoningEfforts: { high: 'high', max: 'max' } }] };
    const writeNative = async (key: string, extra: boolean) => fs.writeFile(config, JSON.stringify([
      { id: 'model', name: '@deepseek-ai/dsh-agent-default-model', config: { provider: 'route', model: 'model-a', reasoningEffort: 'high' } },
      { id: 'pi', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: {
        route: { ...provider, apiKeyEnv: key }, ...(extra ? { unused: { ...provider, apiKeyEnv: 'UNUSED_KEY' } } : {}),
      } } },
    ]));
    await writeNative('ROUTE_KEY', false);
    const oldPin = nativeContentHash(JSON.stringify({ provider, defaults: { model: 'model-a', reasoningEffort: 'max' } }));
    const input = { id: 'dsh-fixture', name: 'DSH', node_id: 'local', provider: 'dsh', executable: process.execPath,
      executable_args: [path.join(directory, 'dsh.mjs')], model: 'model-a', reasoning_effort: 'max', model_provider: 'route',
      environment_keys: ['ROUTE_KEY'], native_config: { kind: 'dsh', home: nativeHome, profile: 'web', provider: 'route', provider_sha256: oldPin },
      dsh: { home: path.join(directory, 'controlled'), profile: 'crossnode', provider: 'route', patches: [] } };
    const record = profiles.create(input);
    const previous = previewAgentProfile(record, nodes);
    const history = JSON.stringify(previous), at = new Date().toISOString();
    db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,runtime_directory,agent_profile_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('old', host.config.workspace.id, 'local', 'old-grant', 'dsh', 'old', 'old-hash', '{}',
        'succeeded', 'retained-native-session', at, at, path.join(directory, 'old-runtime'), history);
    await writeNative('ROUTE_KEY', true);
    const ref = record.native_config! as Extract<NonNullable<typeof record.native_config>, {kind:'dsh'}>;
    const selected = await readDshProviderReference(ref, false), catalog = await readDshProviderCatalogue(ref);
    let updated = profiles.update(record.id, 1, { ...input, environment_keys: ['ROUTE_KEY', 'UNUSED_KEY'],
      native_config: { ...ref, provider_sha256: selected.contentHash, catalog_sha256: catalog.contentHash } });
    const admitted: string[] = [];
    const mockAdmission = () => t.mock.method(sessions as any, 'launchAdmitted', async (args: any, _host: any, _state: any, snapshot: any) => {
      admitted.push(args.id);
      assert.equal(args.resume_from, 'old');
      assert.equal(snapshot.resume_compatibility.version, 1);
      assert.equal(snapshot.resume_compatibility.dsh.route, 'route');
      db.prepare('UPDATE agent_sessions SET status=?,native_session_id=?,result_json=? WHERE id=?')
        .run('succeeded', 'retained-native-session', JSON.stringify({ model_started: false }), args.id);
    });
    const request = (id: string) => {
      host.config.grants[0] = { ...host.config.grants[0], id: 'grant-' + id, session_id: id };
      return { id, project_id: host.config.workspace.id, grant_id: host.config.grants[0].id, agent_profile_id: record.id,
        expected_profile_revision: updated.revision, runtime_options: { model: 'model-a', reasoning_effort: 'max', model_provider: 'route' },
        prompt: 'must not reach any model', resume_from: 'old', idempotency_key: id };
    };
    const finished = async (id: string) => { for (let n = 0; n < 1000 && sessions.live.has(id); n++) await new Promise(r => setTimeout(r, 5));
      assert.equal(sessions.live.has(id), false); return sessions.get(id); };
    mockAdmission(); sessions.create(request('continued'), host);
    const first = await finished('continued');
    assert.equal(first.status, 'succeeded');
    assert.equal(first.native_session_id, 'retained-native-session');
    assert.equal(db.prepare('SELECT agent_profile_json FROM agent_sessions WHERE id=?').get('old')!.agent_profile_json, history);
    assert.equal(db.prepare('SELECT count(*) AS n FROM session_resume_compatibility').get()!.n, 1);
    await sessions.close(); sessions = new Sessions(db, nodes, profiles); mockAdmission();
    sessions.create(request('after-restart'), host);
    assert.equal((await finished('after-restart')).status, 'succeeded');
    assert.deepEqual(admitted, ['continued', 'after-restart']);
    // An old sidecar must not overwrite a future contract carried by the snapshot itself.
    const futureSnapshot = { ...JSON.parse(history), resume_compatibility: {
      version: 2, binding_hash: 'sha256:' + 'f'.repeat(64),
    } };
    db.prepare('UPDATE agent_sessions SET agent_profile_json=? WHERE id=?').run(JSON.stringify(futureSnapshot), 'old');
    assert.throws(() => sessions.create(request('future-contract'), host), { code: 'AGENT_PROFILE_CHANGED' });
    assert.equal(db.prepare('SELECT id FROM agent_sessions WHERE id=?').get('future-contract'), undefined);
    assert.deepEqual(admitted, ['continued', 'after-restart']);
    db.prepare('UPDATE agent_sessions SET agent_profile_json=? WHERE id=?').run(history, 'old');
    // A newly selected credential is a genuine account change even when the route/model match.
    await writeNative('OTHER_KEY', true);
    const changedPin = await readDshProviderReference(ref, false), changedCatalog = await readDshProviderCatalogue(ref);
    updated = profiles.update(record.id, updated.revision, { ...input, environment_keys: ['OTHER_KEY', 'UNUSED_KEY'],
      native_config: { ...ref, provider_sha256: changedPin.contentHash, catalog_sha256: changedCatalog.contentHash } });
    sessions.create(request('changed-account'), host);
    const refused = await finished('changed-account');
    assert.equal(refused.status, 'failed');
    assert.equal(refused.result.model_started, false);
    assert.equal(refused.result.error.code, 'AGENT_PROFILE_CHANGED');
    assert.deepEqual(admitted, ['continued', 'after-restart']);
  });

test('an explicit Owner DSH provider change passes pinned preparation, audits the route and preserves native history',
  { timeout: 20000 }, async t => {
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-provider-resume-'));
    const fixture=await createFixture(path.join(directory,'fixture'));
    const host=await Host.open(fixture.config), db=new DatabaseSync(path.join(directory,'catalogue.sqlite'));
    const nodes=new Nodes(db), profiles=new AgentProfiles(db), sessions=new Sessions(db,nodes,profiles);
    t.after(async()=>{await sessions.close();await nodes.close();await host.close();db.close();
      assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-provider-resume-'));
      await fs.rm(directory,{recursive:true});});
    const nativeHome=path.join(directory,'native'), config=path.join(nativeHome,'profiles/web/cordis.yml');
    await fs.mkdir(path.dirname(config),{recursive:true});
    const write=async(route:string, model:string)=>fs.writeFile(config,JSON.stringify([
      {id:'model',name:'@deepseek-ai/dsh-agent-default-model',config:{provider:route,model,reasoningEffort:'high'}},
      {id:'providers',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{
        first:{apiKeyEnv:'FIRST_KEY',api:'openai-completions',baseURL:'https://first.invalid/v1',models:[{id:'model-a'}]},
        second:{apiKeyEnv:'SECOND_KEY',api:'openai-completions',baseURL:'https://second.invalid/v1',models:[{id:'model-b'}]},
      }}},
    ]));
    await write('first','model-a');
    const ref={kind:'dsh' as const,home:nativeHome,profile:'web',provider:'first'};
    const selected=await readDshProviderReference(ref,false),catalog=await readDshProviderCatalogue(ref);
    const input={id:'provider-switch',name:'DSH',provider:'dsh',node_id:'local',executable:process.execPath,
      executable_args:[path.join(directory,'never-run.mjs')],model:'model-a',environment_keys:['FIRST_KEY','SECOND_KEY'],
      native_config:{...ref,provider_sha256:selected.contentHash,catalog_sha256:catalog.contentHash},
      dsh:{home:path.join(directory,'controlled'),profile:'crossnode',provider:'first',patches:[]}};
    const record=profiles.create(input), old:AgentRuntimeSnapshot=previewAgentProfile(record,nodes);
    old.resume_compatibility=buildResumeCompatibility(old,await captureDshResumeEvidence(old));
    const history=JSON.stringify(old),at=new Date().toISOString();
    db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,runtime_directory,agent_profile_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('old',host.config.workspace.id,'local','old-grant','dsh','old','old-hash','{}',
        'failed','same-native-id',at,at,path.join(directory,'old-runtime'),history);
    await write('second','model-b');
    const nextRef={...ref,provider:'second'}, nextPin=await readDshProviderReference(nextRef,false), nextCatalog=await readDshProviderCatalogue(nextRef);
    const current=profiles.update(record.id,record.revision,{...input,model:'model-b',
      native_config:{...nextRef,provider_sha256:nextPin.contentHash,catalog_sha256:nextCatalog.contentHash},
      dsh:{...input.dsh,provider:'second'}});
    const admitted:any[]=[];
    t.mock.method(sessions as any,'launchAdmitted',async(args:any,_host:any,state:any,snapshot:any)=>{
      admitted.push(args);assert.equal(args.resume_from,'old');assert.equal(state.resumeProviderChange,true);
      assert.equal(snapshot.resume_compatibility.dsh.route,'second');
      db.prepare('UPDATE agent_sessions SET status=?,native_session_id=?,result_json=? WHERE id=?')
        .run('succeeded','same-native-id',JSON.stringify({model_started:false}),args.id);
    });
    const request=(id:string,explicit=true)=>{
      host.config.grants[0]={...host.config.grants[0],id:'grant-'+id,session_id:id};
      return{id,project_id:host.config.workspace.id,grant_id:host.config.grants[0].id,agent_profile_id:record.id,
        expected_profile_revision:current.revision,prompt:'Only this new input',resume_from:'old',idempotency_key:id,
        runtime_options:{model:'model-b',...(explicit?{model_provider:'second'}:{})}};
    };
    assert.throws(()=>sessions.create(request('implicit',false),host),{code:'AGENT_PROFILE_CHANGED'});
    assert.equal(db.prepare('SELECT id FROM agent_sessions WHERE id=?').get('implicit'),undefined);
    sessions.create(request('explicit'),host);
    for(let n=0;n<1000&&sessions.live.has('explicit');n++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(sessions.live.has('explicit'),false);
    const finished=sessions.get('explicit');
    assert.equal(finished.status,'succeeded');assert.equal(finished.native_session_id,'same-native-id');
    assert.equal(admitted.length,1);assert.equal(admitted[0].prompt,'Only this new input');
    assert.equal(db.prepare('SELECT agent_profile_json FROM agent_sessions WHERE id=?').get('old')!.agent_profile_json,history);
    const audit=JSON.parse(String(db.prepare("SELECT payload_json FROM session_events WHERE session_id=? AND kind='session.provider_changed'").get('explicit')!.payload_json));
    assert.deepEqual([audit.previous_route,audit.route],['first','second']);
    assert.equal(audit.original_context_preserved,true);assert.equal(audit.same_account_asserted,false);
  });
