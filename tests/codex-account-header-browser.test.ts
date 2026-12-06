import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('Codex account header keeps local snapshots across conversations and uses the correct account source',{timeout:30000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import{useState}from'react';import{createRoot}from'react-dom/client';
    import{ClaudeAccount}from'./packages/workbench/src/ui-claude-account.tsx';
    import{handleClaudeAccountEvent}from'./packages/workbench/src/lib-claude-account-cache.ts';
    import'./packages/workbench/src/styles.css';import'./packages/workbench/src/styles-theme.css';
    window.requests=[];window.reply={source:'codex_account_read',status:'available',email:'codex@example.invalid',subscription:'pro',auth_method:'chatgpt',workspace_name:'Research',requires_openai_auth:true,observed_at:'2026-11-13T01:00:00Z',checked_at:'2026-11-13T01:00:00Z',stale:false,scope_key:'codex-scope'};
    window.invoke=(method,params)=>{window.requests.push({method,params});if(window.denied)return Promise.reject({httpStatus:window.denied});return Promise.resolve(structuredClone(window.reply));};
    window.updated=()=>handleClaudeAccountEvent({kind:'agent_account.updated',payload:{scope_key:window.reply.scope_key,profile_ids:['shared-profile']}});
    function Fixture(){const[chat,setChat]=useState(0),[provider,setProvider]=useState('codex');window.chat=setChat;window.provider=setProvider;return<section data-chat={chat}><ClaudeAccount key={chat+':'+provider} provider={provider} profileId="shared-profile"/></section>}
    createRoot(document.getElementById('root')).render(<Fixture/>);
  `},plugins:[{name:'account-api',setup(build){build.onResolve({filter:/\.\/lib-api\.ts$/},()=>({path:'api',namespace:'account-test'}));build.onLoad({filter:/.*/,namespace:'account-test'},()=>({contents:'export const read=(...args)=>window.invoke(...args);',loader:'js'}));}}],bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic'});
  const server=createServer((req,res)=>{
    if(req.url==='/app.js'||req.url==='/app.css'){const extension=req.url.endsWith('.js')?'.js':'.css';res.setHeader('Content-Type',extension==='.js'?'text/javascript':'text/css');res.end(bundle.outputFiles.find(file=>file.path.endsWith(extension))!.contents);}
    else res.end('<!doctype html><html data-theme="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root" style="max-width:700px;margin:8px"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const page=await browser.newPage({viewport:{width:800,height:600}});page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port);
  await page.getByText('codex@example.invalid',{exact:true}).waitFor();
  assert.equal(await page.locator('.gx-plan-label').textContent(),'ChatGPT Pro');
  assert.equal(await page.locator('.gx-token .provider-mark[data-provider="codex"]').count(),1);assert.equal(await page.locator('.gx-plan .provider-mark[data-provider="codex"]').count(),1);
  assert.equal(await page.locator('.gx-plan .provider-mark').evaluate(element=>getComputedStyle(element).color),await page.locator('.gx-plan').evaluate(element=>getComputedStyle(element).color));
  assert.equal(await page.getByText('服务器当前账号 · Research',{exact:true}).count(),1);
  assert.equal(await page.getByRole('button',{name:'刷新 Claude 账号',exact:true}).count(),0);
  if(process.env.CROSSNODE_UI_EVIDENCE){await fs.mkdir(process.env.CROSSNODE_UI_EVIDENCE,{recursive:true});await page.locator('section').screenshot({path:path.join(process.env.CROSSNODE_UI_EVIDENCE,'codex-account.png')});}
  assert.equal(await page.locator('.gx-plan').getAttribute('data-rank'),'premium');
  for(const [subscription,label,tier,rank,note,at] of [
    ['plus','ChatGPT Plus','plus','standard','服务器当前账号 · Research','2026-11-13T01:10:00Z'],
    ['team','ChatGPT Team','team','workspace','Research','2026-11-13T01:20:00Z'],
    ['self_serve_business_prolite','ChatGPT Business','business','workspace','Research · Pro Lite 席位','2026-11-13T01:22:00Z'],
    ['self_serve_business_usage_based','ChatGPT Business','business','workspace','Research · 按量计费','2026-11-13T01:24:00Z'],
  ] as const){
    await page.evaluate(([subscription,at])=>{Object.assign((window as any).reply,{subscription,checked_at:at});(window as any).updated();},[subscription,at]);
    await page.waitForFunction(([label,note])=>document.querySelector('.gx-plan-label')?.textContent===label&&document.querySelector('.gx-note-text')?.textContent===note,[label,note]);
    assert.equal(await page.locator('.gx-plan').getAttribute('data-tier'),tier);assert.equal(await page.locator('.gx-plan').getAttribute('data-rank'),rank);
    assert.equal(await page.locator('.gx-plan .provider-mark').count(),1);assert.equal(await page.locator('.gx-note-org').count(),rank==='workspace'?1:0);
  }
  await page.evaluate(()=>{Object.assign((window as any).reply,{subscription:'self_serve_future_tier',checked_at:'2026-11-13T01:26:00Z'});(window as any).updated();});
  await page.waitForFunction(()=>document.querySelector('.gx-plan')?.textContent==='Self Serve Future Tier');assert.equal(await page.locator('.gx-plan').getAttribute('data-tier'),'other');
  for(const [subscription,at] of [['unknown','2026-11-13T01:27:00Z'],[null,'2026-11-13T01:28:00Z']] as const){
    await page.evaluate(([subscription,at])=>{Object.assign((window as any).reply,{subscription,checked_at:at});(window as any).updated();},[subscription,at]);
    await page.waitForFunction(()=>!document.querySelector('.gx-plan'));assert.equal(await page.locator('.gx-card').getAttribute('data-badge'),'false');assert.equal(await page.getByText('套餐未知').count(),0);
  }
  await page.evaluate(()=>{Object.assign((window as any).reply,{subscription:'pro',workspace_name:'LongWorkspace'.repeat(30),checked_at:'2026-11-13T01:30:00Z'});(window as any).updated();});
  await page.waitForFunction(()=>document.querySelector('.gx-note-text')?.textContent?.includes('LongWorkspace'));
  for(const theme of ['light','dark']){await page.setViewportSize({width:320,height:600});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
  await page.setViewportSize({width:800,height:600});
  await page.evaluate(()=>{Object.assign((window as any).reply,{email:null,workspace_name:null,checked_at:'2026-11-13T01:40:00Z'});(window as any).updated();});
  await page.getByText('ChatGPT 账号已登录',{exact:true}).waitFor();assert.equal(await page.getByText('账号信息暂不可用',{exact:true}).count(),0);
  const count=await page.evaluate(()=>(window as any).requests.length);
  await page.evaluate(()=>(window as any).chat(2));await page.locator('section[data-chat="2"]').waitFor();
  assert.equal(await page.evaluate(()=>(window as any).requests.length),count,'remount is not another account read');
  await page.evaluate(()=>Object.assign((window as any).reply,{email:null,subscription:null,workspace_name:null,auth_method:'apiKey',checked_at:'2026-11-13T02:00:00Z'}));
  await page.getByRole('button',{name:'刷新 Codex 账号',exact:true}).click();await page.getByText('API 认证',{exact:true}).waitFor();
  assert.equal(await page.locator('.gx-plan').count(),0);assert.equal(await page.getByText('codex@example.invalid',{exact:true}).count(),0);
  await page.evaluate(()=>Object.assign((window as any).reply,{auth_method:'external_provider',requires_openai_auth:false,checked_at:'2026-11-13T03:00:00Z'}));
  await page.getByRole('button',{name:'刷新 Codex 账号',exact:true}).click();await page.getByText('使用当前模型服务认证',{exact:true}).waitFor();
  await page.evaluate(()=>{Object.assign((window as any).reply,{status:'unavailable',auth_method:null,reason:'ACCOUNT_RUNTIME_SCOPED',checked_at:'2026-11-13T03:30:00Z'});(window as any).updated();});
  await page.getByText('账号仅属于当前运行实例，无法用于成员账号快照。',{exact:true}).waitFor();assert.equal(await page.getByText('Codex 未登录',{exact:true}).count(),0);assert.equal(await page.getByText('仅限当前运行实例',{exact:true}).count(),1);
  await page.evaluate(()=>{Object.assign((window as any).reply,{status:'unauthenticated',auth_method:null,reason:undefined,checked_at:'2026-11-13T04:00:00Z'});(window as any).updated();});
  await page.getByText('Codex 未登录',{exact:true}).waitFor();
  await page.evaluate(()=>{(window as any).reply={source:'claude_auth_status',status:'available',email:'claude@example.invalid',subscription:'max',auth_method:'claude.ai',observed_at:'2026-11-13T05:00:00Z',checked_at:'2026-11-13T05:00:00Z',stale:false,scope_key:'claude-scope'};(window as any).provider('claude');});
  await page.getByText('claude@example.invalid',{exact:true}).waitFor();assert.equal(await page.locator('.cl-plan-label').textContent(),'Claude Max');assert.equal(await page.getByRole('button',{name:'刷新 Codex 账号',exact:true}).count(),0);
  await page.evaluate(()=>(window as any).denied=403);await page.getByRole('button',{name:'刷新 Claude 账号',exact:true}).click();await page.getByText('未能读取账号',{exact:true}).waitFor();assert.equal(await page.getByText('claude@example.invalid',{exact:true}).count(),0);
  const calls=await page.evaluate(()=>(window as any).requests);assert.ok(calls.every((call:{method:string})=>call.method==='agent_profiles.account'));assert.equal(calls.filter((call:{params:{refresh:boolean}})=>call.params.refresh).length,3);assert.deepEqual(errors,[]);
});
