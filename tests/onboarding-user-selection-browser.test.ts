import{test}from'node:test';
import assert from'node:assert/strict';
import fs from'node:fs/promises';
import path from'node:path';
import{createServer}from'node:http';
import{build}from'esbuild';
import{chromium}from'playwright-core';

async function fixture(scenario='regular'){
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from'react';import{createRoot}from'react-dom/client';
    import{OnboardingWizard}from'./packages/workbench/src/view-onboarding.tsx';
    import{ApiError}from'./packages/workbench/src/lib-api.ts';
    import'./packages/workbench/src/styles.css';import'./packages/workbench/src/styles-theme.css';import'./packages/workbench/src/styles-onboarding.css';
    const scenario=${JSON.stringify(scenario)},calls=[];window.calls=calls;let record;
    const nativeTimer=window.setTimeout;window.setTimeout=(fn,ms,...args)=>nativeTimer(fn,ms===15000?35:ms,...args);
    const users=[{username:'root',uid:0,home:'/root',shell:'/bin/bash',kind:'root',selectable:scenario!=='non-root'},
      ...(scenario==='root-only'?[]:[{username:'dev',uid:1000,home:'/home/dev',shell:'/bin/bash',kind:'regular',selectable:true}]),
      ...(scenario==='existing-crossnode'?[{username:'crossnode',uid:1001,home:'/home/crossnode',shell:'/bin/bash',kind:'regular',selectable:true}]:[]),
      {username:'daemon',uid:1,home:'/usr/sbin',shell:'/usr/sbin/nologin',kind:'system',selectable:scenario!=='non-root',reason:scenario==='non-root'?'SSH_USER_SWITCH_UNAVAILABLE':undefined}];
    const config=user=>({id:'node-test',name:'Fixture',host:'example.test',port:22,username:scenario==='non-root'?'dev':'root',execution_user:user,host_key_sha256:'SHA256:fixture',remote_root:user==='root'?'/root/.crossnode':'/home/'+user+'/.crossnode',remote_node:'/usr/bin/node'});
    const api={simulated:true,
      async hostKey(host,port){calls.push({method:'hostKey'});return{id:'probe',host,port,trust:'known',fingerprint:'SHA256:fixture',revoked:false,known_fingerprints:['SHA256:fixture'],existing_node_ids:[]};},
      async nodes(){return[]},async credentialStatus(){return{available:false,saved:false}},async forgetCredentials(){return{forgotten:false}},
      async start(params){calls.push({method:'start',params});record={id:params.id,state:'choosing_user',host:'example.test',port:22,username:params.username,execution_user:params.username,name:'Fixture',created_at:new Date().toISOString(),updated_at:new Date().toISOString(),expires_at:new Date(Date.now()+600000).toISOString(),host_key_sha256:'SHA256:fixture',trust:'known',existing_node_ids:[],reason:null,remote_changes_started:false,model_called:false,agent_authentication_checked:false,execution_users:users,recommended_execution_user:scenario==='root-only'?'crossnode':'dev',can_create_execution_user:scenario!=='non-root'};window.record=record;return structuredClone(record);},
      async get(id){calls.push({method:'get',id});const snapshot=structuredClone(record);if(window.deferPoll){window.deferPoll=false;window.pollWaiting=true;await new Promise(resolve=>window.releasePoll=resolve);}return snapshot;},
      async selectUser(params){calls.push({method:'selectUser',params});if(window.rejectSelection){window.rejectSelection=false;throw new ApiError('SSH_CHANNEL_FAILED','fixture selection failed',null,false);}
        record={...record,state:'needs_setup',execution_user:params.username,execution_user_setup:params.create===true,plan_hash:'sha256:'+params.username,
          inspection:{platform:'Linux',architecture:'x86_64',execution_user:params.username,home:config(params.username).remote_root,libc:'glibc 2.35',executables:{node:'/usr/bin/node'}},node_version:'v24.0.0',
          configuration:config(params.username),plan:{action:'install',directory:config(params.username).remote_root,requires_node:false,can_install_node:false,node_install_reason:null,bundle_hash:'hash',remote_changes:params.create?['create_private_execution_user']:[]}};
        window.record=record;if(window.loseSelectionReply){window.loseSelectionReply=false;throw new ApiError('CONNECTION_LOST','Fixture response lost',null,true);}return structuredClone(record);},
      async prepare(params){calls.push({method:'prepare',params});return{...record,state:'preparing',remote_changes_started:true};},
      async finish(params){calls.push({method:'finish',params});throw Error('Unexpected finish');},async cancel(){return{...record,state:'cancelled'}}
    };
    createRoot(document.getElementById('root')).render(<OnboardingWizard api={api} setupAvailable={true} savedSupported={false} onClose={()=>{}} onChanged={()=>{}} onOpenAgents={()=>{}} onAdvanced={()=>{}}/>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.contents,css=bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.contents;
  const server=createServer((req,res)=>{if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js);}else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css);}else{res.setHeader('Content-Type','text/html');res.end('<html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');}});
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  const page=await browser.newPage({viewport:{width:1100,height:1000}});page.setDefaultTimeout(7000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port);
  const connect=async()=>{await page.getByPlaceholder('203.0.113.7 或 dev.example.com').fill('example.test');await page.getByPlaceholder('root 或 ubuntu').fill(scenario==='non-root'?'dev':'root');await page.locator('input[type=password]').fill('fixture-only-password');await page.getByRole('button',{name:'检测服务器',exact:true}).click();await page.getByRole('heading',{name:'选择执行用户',exact:true}).waitFor();await page.waitForFunction(()=>!!document.querySelector('input[name=onboarding-execution-user]:checked'));};
  return{page,errors,connect,close:async()=>{await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}};
}

test('root SSH credentials connect first, then dev is selected without changing the login or creating a user',{timeout:30000},async t=>{
  const f=await fixture();t.after(f.close);await f.connect();
  const start=(await f.page.evaluate(()=>(window as any).calls)).find((c:any)=>c.method==='start');assert.equal(start.params.username,'root');assert.equal(start.params.credentials.password,'fixture-only-password');assert.equal(start.params.choose_execution_user,true);
  await f.page.waitForFunction(()=>document.querySelector<HTMLInputElement>('input[type=radio][value=dev]')?.checked===true);
  await f.page.locator('summary').filter({hasText:'查看系统账户'}).click();await f.page.getByText('daemon',{exact:true}).waitFor();
  const dir=path.resolve('.scratch/onboarding-user-selection-ui');await fs.mkdir(dir,{recursive:true});await f.page.screenshot({path:path.join(dir,'root-dev-selection.png')});
  await f.page.getByRole('button',{name:'使用所选用户并继续',exact:true}).click();await f.page.getByRole('button',{name:'确认，开始初始化',exact:true}).waitFor();
  const calls=await f.page.evaluate(()=>(window as any).calls);assert.deepEqual(calls.find((c:any)=>c.method==='selectUser').params,{id:start.params.id,username:'dev'});assert.equal(calls.some((c:any)=>c.method==='prepare'||c.method==='finish'),false);
  assert.equal((await f.page.evaluate(()=>(window as any).record)).configuration.username,'root');assert.equal((await f.page.evaluate(()=>(window as any).record)).configuration.execution_user,'dev');assert.deepEqual(f.errors,[]);
});

test('root-only server recommends crossnode creation but creates nothing until initialization is confirmed',{timeout:30000},async t=>{
  const f=await fixture('root-only');t.after(f.close);await f.connect();
  assert.equal(await f.page.locator('input[value="create:crossnode"]').isChecked(),true);
  await f.page.getByRole('button',{name:'使用所选用户并继续',exact:true}).click();await f.page.getByRole('button',{name:'确认，开始初始化',exact:true}).waitFor();
  let calls=await f.page.evaluate(()=>(window as any).calls);assert.equal(calls.find((c:any)=>c.method==='selectUser').params.create,true);assert.equal(calls.some((c:any)=>c.method==='prepare'),false);
  await f.page.getByRole('button',{name:'确认，开始初始化',exact:true}).click();calls=await f.page.evaluate(()=>(window as any).calls);assert.equal(calls.filter((c:any)=>c.method==='prepare').length,1);assert.deepEqual(f.errors,[]);
});

test('selection failure retries the same connected setup and an old polling result cannot overwrite the new user',{timeout:30000},async t=>{
  const f=await fixture();t.after(f.close);await f.connect();await f.page.evaluate(()=>{(window as any).rejectSelection=true;});
  await f.page.getByRole('button',{name:'使用所选用户并继续',exact:true}).click();await f.page.getByText('SSH_CHANNEL_FAILED',{exact:true}).waitFor();
  await f.page.evaluate(()=>{(window as any).deferPoll=true;});await f.page.waitForFunction(()=>(window as any).pollWaiting===true);
  await f.page.getByRole('button',{name:'使用所选用户并继续',exact:true}).click();await f.page.getByRole('button',{name:'确认，开始初始化',exact:true}).waitFor();
  await f.page.evaluate(()=>{(window as any).releasePoll();});await f.page.waitForTimeout(120);
  assert.equal(await f.page.getByRole('heading',{name:'选择执行用户',exact:true}).count(),0);
  const calls=await f.page.evaluate(()=>(window as any).calls);assert.equal(calls.filter((c:any)=>c.method==='start').length,1);assert.equal(calls.filter((c:any)=>c.method==='selectUser').length,2);
  assert.deepEqual(calls.filter((c:any)=>c.method==='selectUser')[0].params,calls.filter((c:any)=>c.method==='selectUser')[1].params);assert.deepEqual(f.errors,[]);
});

test('user can change execution identity before setup; root remains visible with its bypass explanation',{timeout:30000},async t=>{
  const f=await fixture();t.after(f.close);await f.connect();await f.page.locator('input[type=radio][value=root]').check();
  await f.page.getByText('Claude Code 的 bypass 模式不能以 root 运行。需要该模式时，请选择 dev 等普通用户，或创建 crossnode。',{exact:true}).waitFor();
  await f.page.getByRole('button',{name:'使用所选用户并继续',exact:true}).click();await f.page.getByRole('button',{name:'更换执行用户',exact:true}).click();
  await f.page.locator('input[type=radio][value=dev]').check();await f.page.getByRole('button',{name:'使用所选用户并继续',exact:true}).click();await f.page.getByRole('button',{name:'确认，开始初始化',exact:true}).waitFor();
  const calls=await f.page.evaluate(()=>(window as any).calls);assert.deepEqual(calls.filter((c:any)=>c.method==='selectUser').map((c:any)=>c.params.username),['root','dev']);assert.equal(calls.some((c:any)=>c.method==='prepare'),false);assert.deepEqual(f.errors,[]);
});

test('non-root login still lists every account and explains unavailable user switches',{timeout:30000},async t=>{
  const f=await fixture('non-root');t.after(f.close);await f.connect();
  assert.equal(await f.page.locator('input[value=root]').isDisabled(),true);assert.equal(await f.page.locator('input[value=dev]').isChecked(),true);
  assert.equal(await f.page.locator('input[value="create:crossnode"]').count(),0);await f.page.locator('summary').filter({hasText:'查看系统账户'}).click();await f.page.getByText('当前 SSH 账号不能切换到此用户。',{exact:true}).waitFor();assert.deepEqual(f.errors,[]);
});

test('an existing crossnode account is selectable and never offered as another account to create',{timeout:30000},async t=>{
  const f=await fixture('existing-crossnode');t.after(f.close);await f.connect();
  assert.equal(await f.page.locator('input[value=crossnode]').count(),1);assert.equal(await f.page.locator('input[value="create:crossnode"]').count(),0);
  await f.page.locator('input[value=crossnode]').check();await f.page.getByRole('button',{name:'使用所选用户并继续',exact:true}).click();await f.page.getByRole('button',{name:'确认，开始初始化',exact:true}).waitFor();
  const selected=(await f.page.evaluate(()=>(window as any).calls)).find((c:any)=>c.method==='selectUser');assert.equal(selected.params.username,'crossnode');assert.equal(selected.params.create,undefined);assert.deepEqual(f.errors,[]);
});

test('a lost selection reply is recovered by reading the same setup and never repeats login or selection',{timeout:30000},async t=>{
  const f=await fixture();t.after(f.close);await f.connect();await f.page.evaluate(()=>{(window as any).loseSelectionReply=true;});
  await f.page.getByRole('button',{name:'使用所选用户并继续',exact:true}).click();await f.page.getByRole('button',{name:'确认，开始初始化',exact:true}).waitFor();
  const calls=await f.page.evaluate(()=>(window as any).calls);assert.equal(calls.filter((c:any)=>c.method==='start').length,1);assert.equal(calls.filter((c:any)=>c.method==='selectUser').length,1);
  assert.equal(await f.page.getByText('结果未确认',{exact:true}).count(),0);assert.equal((await f.page.evaluate(()=>(window as any).record)).execution_user,'dev');assert.deepEqual(f.errors,[]);
});

test('onboarding dialog stays anchored while the form changes stage',{timeout:30000},async t=>{
  const f=await fixture();t.after(f.close);
  const before=await f.page.locator('dialog.dlg').evaluate((el:any)=>{const r=el.getBoundingClientRect();return{top:r.top,height:r.height,width:r.width};});
  await f.connect();
  const after=await f.page.locator('dialog.dlg').evaluate((el:any)=>{const r=el.getBoundingClientRect();return{top:r.top,height:r.height,width:r.width};});
  assert.ok(Math.abs(after.top-before.top)<=1,`dialog moved vertically: ${before.top} -> ${after.top}`);
  assert.ok(Math.abs(after.height-before.height)<=1,`dialog height changed: ${before.height} -> ${after.height}`);
  assert.equal(after.width,before.width);
  assert.ok(await f.page.locator('.ob-hero').evaluate((el:any)=>el.getBoundingClientRect().height>=74));
  assert.deepEqual(f.errors,[]);
});
