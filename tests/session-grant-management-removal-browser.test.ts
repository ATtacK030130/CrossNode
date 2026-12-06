import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
const now='2026-11-13T12:00:00.000Z';
const profile={id:'fixture-agent',name:'Fixture Agent',provider:'claude',node_id:'local',revision:1,archived_at:null,model:'synthetic',executable:'C:/fixture/claude.exe'};
const authorization={permission_mode:'read_only',modes:['read'],command_profiles:[],browser_ids:[],visual_origins:[],artifact_ids:[],approval_tools:[],ttl_seconds:1337};
const settings={work_mode:'default',native_controls:{provider:'claude',permission_mode:'default'},authorization,disabled_extension_ids:[],timeout_ms:null,idle_warning_ms:900000,auto_renew_grant:false};
const session={id:'session-original',project_id:'project',node_id:'local',grant_id:'grant-original',provider:'claude',status:'running',
  created_at:now,updated_at:now,native_session_id:'native-original',result:null,extensions:null,attachments:[],
  agent_profile:{profile_id:profile.id,profile_revision:1,name:profile.name,runtime_hash:'sha256:'+'a'.repeat(64),model:'synthetic',runtime:{}},
  run_policy:{timeout_ms:null,idle_warning_ms:900000,auto_renew_grant:false},runtime:{grant_expires_at:'2026-11-13T13:00:00.000Z',last_activity_at:now,activity:{phase:'thinking'}}};

let built:ReturnType<typeof build>;
function bundle(){return built??=build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import React from'react';import{createRoot}from'react-dom/client';
 import{ConversationSettingsDialog,NewSessionDialog,SessionDetail}from${JSON.stringify(source+'/view-sessions.tsx')};
 import{client}from${JSON.stringify(source+'/lib-api.ts')};
 import{setLocale}from${JSON.stringify(source+'/lib-i18n.ts')};setLocale('zh-CN');
 import${JSON.stringify(source+'/styles.css')};import${JSON.stringify(source+'/styles-theme.css')};
 client.sessionEvents=async function*(_id,_after,signal,onOpen){onOpen?.({epoch:'fixture'});await new Promise(resolve=>{if(signal?.aborted)resolve();else signal?.addEventListener('abort',resolve,{once:true});});};
 window.confirm=()=>true;const mode=new URL(location.href).searchParams.get('case');
 const project={id:'project',name:'Fixture',node_id:'local',root:'C:/fixture',open:true};
 const profile=${JSON.stringify(profile)},settings=${JSON.stringify(settings)},session=${JSON.stringify(session)};
 const onClose=()=>window.closedDialog=true,onCreated=value=>window.created=value,onSaved=()=>window.saved=true;
 const view=mode==='settings'?<ConversationSettingsDialog conversation={{id:'chat-fixture',revision:3,expected_profile_revision:1,agent_profile:profile,settings}} project={project} onClose={onClose} onSaved={onSaved}/>
  :mode==='detail'?<SessionDetail project={project} sessionId={session.id} profiles={[profile]} onChanged={()=>{}} onResume={()=>{}}/>
  :<NewSessionDialog project={project} resume={mode==='resume'?session:null} onClose={onClose} onCreated={onCreated}/>;
 createRoot(document.getElementById('root')).render(view);
 `},plugins:[{name:'expose-grant-consumers',setup(b){
  b.onLoad({filter:/view-sessions\.tsx$/},async file=>({contents:(await fs.readFile(file.path,'utf8'))
   .replace('function ConversationSettingsDialog(','export function ConversationSettingsDialog(')
   .replace('function NewSessionDialog(','export function NewSessionDialog(')
   .replace('function SessionDetail(','export function SessionDetail('),loader:'tsx',resolveDir:path.dirname(file.path)}));
  b.onResolve({filter:/view-shell\.tsx$/},()=>({path:'app-context',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const useApp=()=>({projectTick:0,systemTick:0,go:()=>{}});export const Beacon=()=>null;',loader:'js'}));
  b.onResolve({filter:/ui-model-options\.tsx$/},()=>({path:'model-options',namespace:'fixture-model'}));
  b.onLoad({filter:/.*/,namespace:'fixture-model'},()=>({contents:'export const ModelOptions=()=>null;export const SessionModelSettings=()=>null;export const TeamModelSettings=()=>null;export const effortName=(id)=>id;export const useModelCatalog=()=>({loading:false,reload:()=>{}});',loader:'js'}));
 }}],bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.svg':'empty','.mp4':'empty','.woff':'empty','.woff2':'empty'}});}

async function fixture(t:TestContext,kind:string){
 const browser=await testBrowser(t);if(!browser)return;
 const result=await bundle(),requests:Array<{method:string;params:any}>=[];let starts=0;
 const server=createServer(async(req,res)=>{
  if(req.url==='/app.js'||req.url==='/app.css'){
   const ext=req.url.endsWith('.js')?'.js':'.css';res.setHeader('Content-Type',ext==='.js'?'text/javascript':'text/css');
   res.end(result.outputFiles!.find(file=>file.path.endsWith(ext))!.contents);return;
  }
  if(req.url==='/api/v1/rpc'){
   let bytes='';for await(const chunk of req)bytes+=chunk;const request=JSON.parse(bytes);requests.push(request);let data:any=[];
   if(request.method==='agent_profiles.list')data=[profile];
   if(request.method==='agent_profiles.controls')data={provider:'claude',permissions:[],functions:{plan:{supported:true},goal:{supported:true},compact:{supported:true}}};
   if(request.method==='extensions.preview')data={blocking_issues:[],snapshot:{extensions:[]},effective_hash:'sha256:'+'e'.repeat(64)};
   if(request.method==='sessions.get')data=session;
   if(request.method==='connections.events')data={events:[],history_truncated:false};
   if(request.method==='grants.issue')data={id:'grant-prepared',expires_at:'2026-11-13T13:00:00.000Z'};
   if(request.method==='grants.get')data={id:'grant-original',session_id:session.id,modes:['read'],command_profiles:[],expires_at:null,original_expires_at:'2026-11-13T13:00:00.000Z',session_managed:true,lifetime_kind:'session',revoked:false,revocation_reason:null};
   if(request.method==='sessions.create'){
    if(++starts===1){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',request_id:request.request_id,ok:false,outcome:'rejected',error:{code:'BUSY',message:'Synthetic startup rejection'}}));return;}
    data={...session,id:request.params.id,status:'accepted'};
   }
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',request_id:request.request_id,ok:true,data}));return;
  }
  res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve())}));
 const page=await browser.newPage({viewport:{width:1280,height:1100}});page.setDefaultTimeout(6000);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));t.after(()=>assert.deepEqual(errors,[]));
 await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port+'/?case='+kind);
 return{page,requests};
}

test('ordinary settings hide grant administration and preserve the existing lifetime and renewal policy',{timeout:25000},async t=>{
 const f=await fixture(t,'settings');if(!f)return;
 await f.page.getByRole('button',{name:'保存设置',exact:true}).waitFor();
 assert.equal(await f.page.getByLabel('授权有效期',{exact:true}).count(),0);
 assert.equal(await f.page.getByRole('checkbox',{name:/续期/}).count(),0);
 await f.page.getByText('运行时限与提醒',{exact:true}).click();
 await f.page.locator('label.field').filter({has:f.page.locator('span').filter({hasText:/^运行时限$/})}).locator('select').selectOption('600000');
 await f.page.getByRole('button',{name:'保存设置',exact:true}).click();await f.page.waitForFunction(()=>(window as any).saved===true);
 const request=f.requests.find(r=>r.method==='conversations.update')!;assert.ok(request);
 assert.equal(request.params.settings.authorization.ttl_seconds,1337);assert.equal(request.params.settings.auto_renew_grant,false);
 assert.equal(request.params.settings.timeout_ms,600000);assert.deepEqual(request.params.settings.authorization.modes,['read']);
 assert.equal(f.requests.some(r=>r.method.startsWith('grants.')),false);
});

for(const kind of ['new','resume'])test(kind+' execution starts automatically with the same grant and intent on retry',{timeout:25000},async t=>{
 const f=await fixture(t,kind);if(!f)return;
 await f.page.getByRole('button',{name:/Fixture Agent/}).waitFor();
 if(kind==='new')await f.page.getByRole('button',{name:/Fixture Agent/}).click();
 await f.page.getByLabel(/^要它做什么/).fill('Synthetic task without a real model call');
 await f.page.getByRole('button',{name:'下一步',exact:true}).click();
 assert.equal(await f.page.getByLabel('授权有效期',{exact:true}).count(),0);assert.equal(await f.page.getByRole('checkbox',{name:/续期/}).count(),0);
 await f.page.getByRole('button',{name:'下一步',exact:true}).click();
 await f.page.getByRole('button',{name:'下一步',exact:true}).click();
 await f.page.getByRole('button',{name:'启动会话',exact:true}).click();
 await f.page.getByText('Synthetic startup rejection',{exact:false}).waitFor();
 assert.equal(await f.page.getByRole('link',{name:'核对执行记录',exact:true}).count(),1);
 const first=f.requests.find(r=>r.method==='sessions.create')!;
 assert.equal(await f.page.getByRole('link',{name:'核对执行记录',exact:true}).getAttribute('href'),'#/p/project/sessions/'+first.params.id);
 assert.equal((await f.page.locator('body').innerText()).includes('记录 → 授权'),false);
 await f.page.getByRole('button',{name:'继续启动',exact:true}).click();await f.page.waitForFunction(()=>!!(window as any).created);
 const grants=f.requests.filter(r=>r.method==='grants.issue'),attempts=f.requests.filter(r=>r.method==='sessions.create');
 assert.equal(grants.length,1);assert.equal(attempts.length,2);assert.deepEqual(attempts[0].params,attempts[1].params);
 assert.equal(attempts[0].params.auto_renew_grant,kind==='new');assert.equal(attempts[0].params.grant_id,'grant-prepared');
 if(kind==='resume')assert.equal(attempts[0].params.resume_from,session.id);
 assert.equal(f.requests.some(r=>r.method==='grants.revoke'),false);
});

test('execution details read grant diagnostics only on expansion and keep the normal stop action',{timeout:25000},async t=>{
 const f=await fixture(t,'detail');if(!f)return;
 await f.page.getByRole('button',{name:'停止会话',exact:true}).waitFor();
 assert.equal(f.requests.some(r=>r.method==='grants.get'),false);assert.equal(await f.page.getByText('grant-original',{exact:true}).count(),0);
 assert.equal(await f.page.getByRole('button',{name:/撤销授权|续期/}).count(),0);
 await f.page.getByText('执行凭据诊断',{exact:true}).click();await f.page.getByText('grant-original',{exact:true}).waitFor();
 await f.page.getByText('随本轮执行生效，结束或停止后收回',{exact:true}).waitFor();
 assert.equal(await f.page.getByText('当前到期时间',{exact:true}).count(),0);
 assert.equal(await f.page.getByText('已过期',{exact:true}).count(),0);
 const read=f.requests.find(r=>r.method==='grants.get')!;assert.deepEqual(read.params,{project_id:'project',grant_id:'grant-original'});
 await f.page.getByRole('button',{name:'停止会话',exact:true}).click();
 for(let i=0;i<40&&!f.requests.some(r=>r.method==='sessions.cancel');i++)await new Promise(r=>setTimeout(r,20));
 assert.deepEqual(f.requests.find(r=>r.method==='sessions.cancel')?.params,{session_id:session.id});
 assert.equal(f.requests.some(r=>r.method==='grants.revoke'||r.method==='grants.issue'),false);
});
