import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';
import { mergeDashboardReading } from '../packages/workbench/src/lib-dashboard-reading.ts';
import type { DashboardSnapshot } from '../packages/contracts/src/dashboard.ts';

const emptyContext = {used_tokens:null,window_tokens:null,used_percent:null,quality:'unavailable',observed_at:null,stale:false} as const;
function sample(): DashboardSnapshot {
  return {schema_version:1,project_id:'project',conversation_id:'fresh',team_conversation_id:null,
    session_id:null,agent_profile_id:'claude',provider:'claude',model:'model-a',revision:0,members:[],
    context_phase:'initializing',context:{...emptyContext},
    speed:{tokens_per_second:null,output_tokens:null,duration_ms:null,quality:'unavailable',phase:'idle',basis:'generation',observed_at:null,stale:false},
    quota:{status:'available',windows:[{id:'five_hour',unit:'percent',used_percent:10}],observed_at:'2026-11-11T00:00:00Z',stale:false,shared:false}};
}

test('invalidated initial context drops the old configuration reading while retaining account allowance',()=>{
  const first=sample();first.context_phase='initial';first.context={used_tokens:12000,window_tokens:1000000,used_percent:1.2,quality:'estimated',observed_at:'2026-11-11T00:00:00Z',stale:false};
  const next=sample();next.quota={...next.quota,status:'unavailable',windows:[]};
  const merged=mergeDashboardReading(mergeDashboardReading(undefined,first),next);
  assert.equal(merged.context.used_tokens,null);assert.equal(merged.context.window_tokens,null);
  assert.equal(merged.context_phase,'initializing');assert.equal(merged.quota.windows[0].used_percent,10);
  const turn={...sample(),session_id:'first-turn',context_phase:undefined};
  assert.equal(mergeDashboardReading(first,turn).context.used_tokens,null,'an initial reading is not an unobserved first-turn usage');
});

test('new conversation shows initialization then real initial usage without a user message', {timeout:45000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import{createRoot}from'react-dom/client';
    import{SessionDashboard}from'./packages/workbench/src/ui-dashboard.tsx';
    import{OverviewContextSection}from'./packages/workbench/src/ui-overview-context.tsx';
    import'./packages/workbench/src/styles.css';
    localStorage.setItem('crossnode.overview.context.expanded.v1','1');
    window.sample=${JSON.stringify(sample())};window.calls=[];
    window.IntersectionObserver=class{constructor(cb){this.cb=cb}observe(){this.cb([{isIntersecting:true}])}disconnect(){}};
    window.fetch=async(url,init)=>{const r=JSON.parse(init.body);window.calls.push(r.method);
      const data=r.method==='system.capabilities'?{features:{agent_dashboard:true,dashboard_quota_refresh:true}}:window.sample;
      if(!['system.capabilities','dashboard.get'].includes(r.method))throw Error('Unexpected mutation: '+r.method);
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:r.request_id,data}),{headers:{'Content-Type':'application/json'}})};
    const host={project:{id:'project'},conversationId:'fresh',provider:'claude',active:false};
    createRoot(document.getElementById('root')).render(<>
      <aside id="overview"><OverviewContextSection host={host} projectId="project"/></aside>
      <SessionDashboard projectId="project" conversationId="fresh"/>
    </>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic'});
  const server=createServer((req,res)=>{
    const extension=req.url==='/app.js'?'.js':req.url==='/app.css'?'.css':null;
    if(extension){res.setHeader('Content-Type',extension==='.js'?'text/javascript':'text/css');res.end(bundle.outputFiles.find(f=>f.path.endsWith(extension))!.contents);}
    else res.end('<html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  // Context is in the Overview sidebar and on the status-bar ring; prompt cache is in the panel.
  const overview=page.locator('#overview .overview-section-context');
  await overview.getByText('正在建立 Claude 会话并读取初始上下文…',{exact:true}).waitFor();
  assert.equal(await overview.locator('.overview-context-pct').count(),0,'no fabricated 0% while initializing');
  assert.equal(await page.locator('.session-dashboard .dashboard-context-ring').count(),1);
  // Initializing is not a reading: the bar stays folded to its icons and the tooltip says why.
  const bar=page.locator('.session-dashboard .dashboard-usage');
  assert.equal(await bar.getAttribute('data-compact-empty'),'true');
  assert.equal((await bar.innerText()).trim(),'');
  assert.match(await bar.locator('.dashboard-compact-context').getAttribute('title')??'',/正在建立 Claude 会话并读取初始上下文/);
  const ready=sample();ready.context_phase='initial';ready.context={used_tokens:12345,window_tokens:1000000,used_percent:1.2345,quality:'estimated',observed_at:'2026-11-11T00:00:01Z',stale:false};
  await page.evaluate(value=>{(window as any).sample=value;},ready);
  await page.waitForFunction(()=>document.querySelector('#overview .overview-context-pct')?.textContent==='1.2%');
  assert.match(await overview.locator('.overview-context-tokens').innerText(),/12\.3K.*1M/);
  // The first reading unfolds it; a speed nobody has measured yet leaves no dash behind.
  assert.equal(await bar.getAttribute('data-compact-empty'),null);
  assert.doesNotMatch(await bar.innerText(),/—/);
  assert.equal(await page.getByText('估算',{exact:true}).count(),0);
  const changed=sample();changed.model='model-b';
  await page.evaluate(value=>{(window as any).sample=value;},changed);
  await overview.getByText('正在建立 Claude 会话并读取初始上下文…',{exact:true}).waitFor();
  assert.equal(await page.getByText('12.3K / 1M',{exact:true}).count(),0);
  const unavailable=sample();unavailable.context_phase='unavailable';
  await page.evaluate(value=>{(window as any).sample=value;},unavailable);
  await overview.getByText('初始上下文尚未就绪，可以继续发送消息。',{exact:true}).waitFor();
  assert.deepEqual([...new Set(await page.evaluate(()=>(window as any).calls))].sort(),['dashboard.get','system.capabilities']);
  assert.deepEqual(errors,[]);
});
