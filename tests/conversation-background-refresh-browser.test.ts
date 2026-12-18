import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('the mounted conversation follows A to background B and C via notifications, waiting polls and focus', {timeout:45000}, async t => {
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{ConversationDetail}from ${JSON.stringify(source+'/view-sessions.tsx')};
    const time='2026-11-03T00:00:00.000Z';
    const profile={id:'agent',name:'Test Agent',provider:'claude',revision:1,node_id:'local',archived_at:null,model:'synthetic'};
    const settings={work_mode:'default',authorization:{modes:['read'],command_profiles:[],browser_ids:[],visual_origins:[],artifact_ids:[],approval_tools:[],ttl_seconds:3600},disabled_extension_ids:[],timeout_ms:null,auto_renew_grant:true,idle_warning_ms:900000};
    const makeTurn=(id,text,status='succeeded')=>({id,session_id:id,conversation_id:'chat',text:'User task',assistant_text:text,
      attachments:[],input_anchors:[],status,created_at:time,updated_at:time,kind:'message',context_reset:false,error:null,output_truncated:false,
      background_resume:id!=='A',background_source_session_id:id==='A'?null:'A',background_task_turn_id:'A',approval_resume:false,
      timing:{accepted_at:time,started_at:time,finished_at:status==='running'?null:time,response_completed_at:status==='running'?null:time,cleanup_pending:false,elapsed_ms:1000},
      session:{id,project_id:'project',provider:'claude',status,native_session_id:'native',created_at:time,updated_at:time,result:{},agent_profile:{profile_id:'agent'},runtime:{}},
      assistant_output:{version:1,messages:[{id:id+'-message',text,channel:'answer',status:status==='running'?'streaming':'complete',basis:'protocol'}],final_message_id:id+'-message',status:status==='running'?'streaming':'completed',truncated:false}});
    const saved=JSON.parse(sessionStorage.getItem('background-fixture')||'null');
    window.makeTurn=makeTurn;window.calls=[];window.streams=[];window.stage=saved?.stage??'A';window.turnHistory=saved?.history??[makeTurn('A','A original render started')];window.updated=saved?.updated??0;
    window.chat=()=>({id:'chat',project_id:'project',agent_profile_id:'agent',agent_profile:profile,expected_profile_revision:1,title:'Background fixture',title_source:'manual',revision:1,
      runtime_options:{},settings,created_at:time,updated_at:new Date(Date.parse(time)+window.updated*1000).toISOString(),turn_count:window.turnHistory.length,
      last_session_id:window.turnHistory.at(-1).id,active_session_id:window.stage.endsWith('running')?window.turnHistory.at(-1).id:null,
      status:window.stage.endsWith('running')?'running':'idle',cleanup_pending:false,unread:false,attention:'none',archived:false,deleted:false,
      forked:false,native_fork_pending:false,branch_id:null,branch_count:0,
      background_resume_state:window.stage==='done'?null:{state:'waiting',source_session_id:window.turnHistory.at(-1).id,operation_ids:['op'],task_turn_id:'A'}});
    window.fetch=async(url,init={})=>{
      if(String(url).includes('/session-events?')){
        let controller;const body=new ReadableStream({start(c){controller=c;}});const sessionId=new URL(String(url),location.origin).searchParams.get('session_id');
        const stream={sessionId,emit:(kind)=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({sequence:++window.updated,session_id:sessionId,kind,payload:{}})+'\\n\\n'))};window.streams.push(stream);
        init.signal?.addEventListener('abort',()=>{try{controller.close()}catch{}});
        return new Response(body,{headers:{'Content-Type':'text/event-stream'}});
      }
      const request=JSON.parse(init.body);window.calls.push(request.method);
      let data;
      if(request.method==='conversations.get')data=window.chat();
      else if(request.method==='conversations.messages')data=structuredClone(window.turnHistory);
      else if(request.method==='conversations.changes_summary')data={files:[],files_count:0,additions:0,deletions:0};
      else if(request.method==='agent_profiles.controls')data={provider:'claude',permissions:[],functions:{compact:{supported:false},plan:{supported:false},goal:{supported:false}}};
      else if(request.method==='system.capabilities')data={features:{}};
      else if(request.method==='agents.models'||request.method==='agent_profiles.models')data={models:[]};
      else data=[];
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data}),{headers:{'Content-Type':'application/json'}});
    };
    function Fixture(){const[systemTick,setSystemTick]=useState(0);window.notify=()=>setSystemTick(n=>n+1);
      const [pending,setPending]=useState({projects:[{project_id:'project',approvals:0}]});
      window.setPending=setPending;
      window.appState={pending,projectTick:0,systemTick,go:()=>{},project:{id:'project',name:'Fixture',root:'C:/synthetic',open:true},projects:[],route:{project:'project',view:'sessions',item:'chat'}};
      return <ConversationDetail project={window.appState.project} conversationId='chat' managementTick={0} onChanged={()=>{}} listToggle={null}/>;
    }createRoot(document.getElementById('root')).render(<Fixture/>);
  `},plugins:[{name:'detail-fixture',setup(b){
    b.onLoad({filter:/view-sessions\.tsx$/},async args=>({contents:(await fs.readFile(args.path,'utf8')).replace('function ConversationDetail(', 'export function ConversationDetail('),loader:'tsx',resolveDir:path.dirname(args.path)}));
    b.onResolve({filter:/view-shell\.tsx$/},()=>({path:'app-context',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const useApp=()=>window.appState;export const Beacon=()=>null;',loader:'js'}));
    b.onResolve({filter:/ui-dashboard\.tsx$/},()=>({path:'dashboard',namespace:'fixture-chrome'}));
    b.onLoad({filter:/.*/,namespace:'fixture-chrome'},()=>({contents:'export const SessionDashboard=()=>null;',loader:'js'}));
  }}],bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty','.png':'empty','.jpg':'empty','.webp':'empty','.svg':'empty','.mp4':'empty','.woff':'empty','.woff2':'empty'}});
  const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?bundle.outputFiles[0].contents:'<div id="root"></div><script type="module" src="/app.js"></script>');});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});});
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  await page.getByText('A original render started',{exact:true}).waitFor().catch(async error=>{
    console.error({errors,body:(await page.locator('body').innerText()).slice(0,2000),calls:await page.evaluate(()=>(window as any).calls)});throw error;
  });
  await page.evaluate(()=>{const w=window as any;w.turnHistory.push(w.makeTurn('B','B automatic continuation running','running'));w.stage='B-running';w.updated++;w.notify();});
  // Management notifications must update the detail before the 2-second polling fallback.
  await page.getByText('B automatic continuation running',{exact:true}).waitFor({timeout:1200}).catch(async error=>{
    console.error({errors,body:(await page.locator('body').innerText()).slice(-2500),calls:await page.evaluate(()=>(window as any).calls)});throw error;
  });
  await page.waitForFunction(()=>(window as any).streams.some((s:any)=>s.sessionId==='B'));
  await page.evaluate(()=>{const w=window as any;w.turnHistory[1]=w.makeTurn('B','B fixed clock and started rerender');w.stage='B';w.updated++;w.streams.findLast((s:any)=>s.sessionId==='B').emit('session.succeeded');});
  await page.getByText('B fixed clock and started rerender',{exact:true}).waitFor();
  // The command finishes without a management notification while no session stream exists.
  await page.evaluate(()=>{const w=window as any;w.turnHistory.push(w.makeTurn('C','C followup discovered by background polling'));w.stage='C';w.updated++;});
  await page.getByText('C followup discovered by background polling',{exact:true}).waitFor();
  // A completed callback can be missed while the window is away; focus must catch up even when idle.
  await page.evaluate(()=>{const w=window as any;w.turnHistory[2]=w.makeTurn('C','C final answer');w.stage='done';w.updated++;window.dispatchEvent(new Event('focus'));});
  await page.getByText('C final answer',{exact:true}).waitFor();
  assert.equal(await page.getByText('等待后台命令完成',{exact:true}).count(),0);
  const text=await page.getByRole('log',{name:'对话消息'}).innerText();
  assert.ok(text.indexOf('A original')<text.indexOf('B fixed'));
  assert.ok(text.indexOf('B fixed')<text.indexOf('C final'));
  assert.equal(await page.getByText('后台命令完成，继续处理',{exact:true}).count(),2);
  await page.evaluate(()=>{const w=window as any;sessionStorage.setItem('background-fixture',JSON.stringify({stage:w.stage,history:w.turnHistory,updated:w.updated}));});
  await page.reload();
  await page.getByText('C final answer',{exact:true}).waitFor();
  assert.equal(await page.getByText('A original render started',{exact:true}).count(),1);
  assert.equal(await page.getByText('B fixed clock and started rerender',{exact:true}).count(),1);
  assert.equal(await page.getByText('后台命令完成，继续处理',{exact:true}).count(),2);
  assert.equal(await page.getByText('等待后台命令完成',{exact:true}).count(),0);
  await page.waitForTimeout(250);
  const reads=await page.evaluate(()=>(window as any).calls.filter((method:string)=>method==='conversations.messages').length);
  await page.waitForTimeout(2200);
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((method:string)=>method==='conversations.messages').length),reads,
    'finished idle conversations must not keep polling their message history');
  assert.equal(await page.evaluate(()=>(window as any).calls.some((method:string)=>method.startsWith('approvals.'))),false,
    'conversation rendering, notifications, focus and polling do not request a manual approval queue');
  // Only an explicit project zero permits skipping the history lookup.
  for (const value of [undefined, {projects:[]}, {projects:[{project_id:'project',approvals:null}]},
    {projects:[{project_id:'project',approvals:1}]}]) {
    await page.evaluate((summary) => {
      const w=window as any;
      w.calls=[];
      w.setPending(summary);
    },value);
    await page.waitForFunction(() => (window as any).calls.includes('approvals.list'));
    await page.evaluate(() => (window as any).setPending({projects:[{project_id:'project',approvals:0}]}));
    await page.waitForFunction(() => (window as any).appState.pending?.projects?.[0]?.approvals === 0);
  }
  assert.deepEqual(errors,[]);
});
