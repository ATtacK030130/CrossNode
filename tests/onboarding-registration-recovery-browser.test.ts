import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { recoverySearchDirectories, type OnboardingRecord } from '../packages/workbench/src/lib-onboarding.ts';

async function fixture(scenario:string){
 const src=path.resolve('packages/workbench/src').replaceAll('\\','/');
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import React from 'react';import{createRoot}from'react-dom/client';
 import{OnboardingWizard}from ${JSON.stringify(src+'/view-onboarding.tsx')};
 import{ApiError}from ${JSON.stringify(src+'/lib-api.ts')};
 import ${JSON.stringify(src+'/styles.css')};import ${JSON.stringify(src+'/styles-theme.css')};import ${JSON.stringify(src+'/styles-onboarding.css')};
 const scenario=${JSON.stringify(scenario)};const calls=[];window.calls=calls;
 const config={id:'registered',name:'Server',host:'example.test',port:22,username:'root',execution_user:'root',host_key_sha256:'SHA256:example',private_key_file:null,remote_root:'/srv/custom-crossnode-42',remote_node:'/srv/custom-crossnode-42/node/bin/node'};
 const rec={id:'original',state:scenario==='unknown'?'unknown':scenario==='preparing'?'preparing':['incomplete','different'].includes(scenario)?'needs_setup':'ready',name:'Server',host:'example.test',port:22,username:'root',execution_user:'root',created_at:new Date().toISOString(),updated_at:new Date().toISOString(),expires_at:new Date(Date.now()+600000).toISOString(),reason:scenario==='unknown'?'ONBOARDING_TIMEOUT':null,plan_hash:'sha256:aaa',configuration:config,plan:{action:'initialize',directory:config.remote_root,requires_node:true,can_install_node:true,remote_changes:[]},created_directory:config.remote_root,remote_changes_started:true,existing_node_ids:[],model_called:false,agent_authentication_checked:false};
 if(scenario==='windows-unknown'){rec.state='unknown';rec.remote_platform='windows';rec.created_directory='C:/Users/名字 Here/.crossnode/runtime';rec.configuration={...config,remote_platform:'windows',remote_root:rec.created_directory,remote_node:'C:/Program Files/nodejs/node.exe'};rec.plan.directory=rec.created_directory;}
 if(scenario==='preparing'){rec.node_package={version:'v24.10.0',sha256:'hash',source:'https://nodejs.org/'};rec.progress={phase:'remote_downloading',last_progress_at:new Date().toISOString()};}if(['incomplete','different'].includes(scenario)){rec.plan.action='repair_side_by_side';rec.plan.requires_node=false;rec.node_version='v24.10.0';rec.installations=[{directory:'/srv/previous',status:scenario==='incomplete'?'incomplete':'different_version',installation_id:'previous'}];}
 if(scenario==='runtime-base'){
  config.execution_user='dev';config.remote_root='/home/dev/.local/share/crossnode-eb1216c5-9477-416c-b858-6f80ed58f28d';config.remote_node=config.remote_root+'/node/bin/node';
  rec.state='needs_setup';rec.execution_user='dev';rec.runtime_layout='content_addressed';rec.node_version='v24.22.2';rec.created_directory=undefined;rec.remote_changes_started=false;
  rec.inspection={platform:'linux',architecture:'x86_64',libc:'glibc 2.35',execution_user:'dev',executables:{claude:'/home/dev/.local/bin/claude'}};
  rec.searched_directories=[config.remote_root];rec.plan={action:'update_runtime',directory:config.remote_root,requires_node:false,can_install_node:false,remote_changes:['prepare_existing_cns']};
  rec.installations=[{directory:config.remote_root,status:'runtime_base',installation_id:null}];
 }
 window.record=rec;
 window.target={...config,revision:3,remote_node:'/usr/bin/node',authentication:'ephemeral_password',connected:false};
 let count=0;const api={simulated:true,
 async get(id){calls.push({method:'get',id});return structuredClone(rec)},
 async nodes(){calls.push({method:'nodes'});return scenario==='revision'?[structuredClone(window.target)]:rec.state==='registered'?[{...config,revision:1,connected:true,authentication:'ephemeral_password'}]:[]},
 async finish(params){calls.push({method:'finish',params});count++;if(count===1&&scenario==='conflict')throw new ApiError('VERSION_CONFLICT','Node revision changed',null,false);if(scenario==='runtime-base')await new Promise(resolve=>{window.completeRegistration=resolve});rec.state='registered';rec.node_id='registered';if(scenario==='lost'&&count===1)throw new ApiError('VERSION_CONFLICT','Outdated reply',null,false);return structuredClone(rec)},
 async start(params){calls.push({method:'start',params});throw Error('Unexpected start')},async prepare(params){calls.push({method:'prepare',params});if(scenario==='runtime-base'){rec.state='preparing';rec.remote_changes_started=true;rec.progress={phase:'checking_runtime',last_progress_at:new Date().toISOString()};return structuredClone(rec)}throw Error('Unexpected prepare')},
 async credentialStatus(){return {available:false,saved:false}},async forgetCredentials(){return{forgotten:false}},async cancel(){return rec},async hostKey(){throw Error('Unexpected probe')}
 };
 createRoot(document.getElementById('root')).render(<OnboardingWizard api={api} setupAvailable={true} savedSupported={false} resume={{id:'original',host:'example.test',port:22,username:'root',name:'Server',at:''}} onClose={()=>{}} onChanged={()=>{}} onOpenAgents={()=>{}} onAdvanced={()=>{}}/>);
 `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
 const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.contents,css=bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.contents;
 const server=createServer((req,res)=>{if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js)}else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css)}else{res.setHeader('Content-Type','text/html');res.end('<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>')}});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});const page=await browser.newPage();page.setDefaultTimeout(6000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
 return{page,errors,close:async()=>{await browser.close();await new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r())});}};
}

test('a registration conflict refreshes the original ready setup without detecting or installing again',{timeout:30000},async t=>{
 const f=await fixture('conflict');t.after(f.close);
 await f.page.getByRole('button',{name:'更新登记信息',exact:true}).click();
 await f.page.getByText('已接入',{exact:true}).waitFor();
 const calls=await f.page.evaluate(()=>(window as any).calls);
 assert.equal(calls.filter((c:any)=>c.method==='finish').length,2);
 assert.equal(calls.some((c:any)=>c.method==='start'||c.method==='prepare'),false);
 assert.ok(calls.filter((c:any)=>c.method==='finish').every((c:any)=>c.params.id==='original'&&c.params.expected_plan_hash==='sha256:aaa'));
 assert.deepEqual(f.errors,[]);
});

test('a stale conflict response cannot undo an already registered original record',{timeout:30000},async t=>{
 const f=await fixture('lost');t.after(f.close);await f.page.getByText('已接入',{exact:true}).waitFor();
 assert.equal(await f.page.getByRole('button',{name:'更新登记信息',exact:true}).count(),0);
 assert.equal((await f.page.evaluate(()=>(window as any).calls)).filter((c:any)=>c.method==='finish').length,1);
 assert.deepEqual(f.errors,[]);
});

test('unknown recovery preserves the actual nonstandard runtime directory for the next inspection',{timeout:30000},async t=>{
 const f=await fixture('unknown');t.after(f.close);
 await f.page.getByRole('button',{name:'重新检查这台服务器',exact:true}).click();
 assert.equal(await f.page.locator('textarea').inputValue(),'/srv/custom-crossnode-42');
 assert.equal((await f.page.evaluate(()=>(window as any).calls)).some((c:any)=>c.method==='start'||c.method==='prepare'),false);
 assert.deepEqual(f.errors,[]);
});

test('node revision changes require reviewing the new revision instead of silently updating it',{timeout:30000},async t=>{
 const f=await fixture('revision');t.after(f.close);
 await f.page.getByRole('button',{name:'确认更新节点 r3',exact:true}).waitFor();
 await f.page.evaluate(()=>{(window as any).target.revision=4;(window as any).target.remote_node='/new/node';});
 await f.page.getByRole('button',{name:'确认更新节点 r3',exact:true}).click();
 await f.page.getByRole('button',{name:'确认更新节点 r4',exact:true}).waitFor();
 assert.equal((await f.page.evaluate(()=>(window as any).calls)).filter((c:any)=>c.method==='finish').length,0);
 await f.page.getByRole('button',{name:'确认更新节点 r4',exact:true}).click();
 await f.page.getByText('已接入',{exact:true}).waitFor();
 const finish=(await f.page.evaluate(()=>(window as any).calls)).find((c:any)=>c.method==='finish');assert.equal(finish.params.expected_revision,4);
 assert.deepEqual(f.errors,[]);
});

test('recovery search hints are unique, preserve actual paths first, and exclude malformed paths',()=>{
 const rec={created_directory:'/srv/recovered',configuration:{remote_root:'/srv/recovered'},plan:{directory:'/tmp/../bad'}} as unknown as OnboardingRecord;
 assert.equal(recoverySearchDirectories(rec,'/user/first\nrelative\n/user/first\n/user/second'),'/srv/recovered\n/user/first\n/user/second');
 assert.equal(recoverySearchDirectories(rec,Array.from({length:10},(_,i)=>'/user/'+i).join('\n')).split('\n').length,8);
  assert.equal(recoverySearchDirectories({ ...rec, created_directory: 'C:/Users/名字 Here/.crossnode/run' }, ''),
    'C:/Users/名字 Here/.crossnode/run\n/srv/recovered');
});

test('Windows onboarding recovery retains the operating system and Unicode directory',{timeout:30000},async t=>{
 const f=await fixture('windows-unknown');t.after(f.close);
 await f.page.getByRole('button',{name:'重新检查这台服务器',exact:true}).click();
 assert.equal(await f.page.getByRole('button',{name:'Windows',exact:true}).getAttribute('aria-pressed'),'true');
 await f.page.locator('summary').filter({hasText:'更多选项'}).click();
 assert.match(await f.page.locator('textarea').inputValue(),/C:\/Users\/名字 Here\/\.crossnode\/runtime/);
 assert.deepEqual(f.errors,[]);
});


test('known package metadata and a created directory do not claim the Node runtime is installed',{timeout:30000},async t=>{
 const f=await fixture('preparing');t.after(f.close);
 const row=f.page.locator('.ob-trail li').filter({hasText:'准备 Node 24 运行时'});
 await row.waitFor();assert.equal(await row.getAttribute('data-state'),'now');
 await f.page.getByText('服务器正在下载 Node 24',{exact:true}).waitFor();
 assert.equal(await f.page.getByText('环境已就绪',{exact:true}).count(),0);
 await f.page.evaluate(()=>{(window as any).record.node_version='v24.10.0';(window as any).record.progress.phase='checking_runtime';});
 await f.page.waitForFunction(()=>Array.from(document.querySelectorAll('.ob-trail li')).some(el=>el.textContent?.includes('准备 Node 24 运行时')&&el.getAttribute('data-state')==='done'));
 assert.deepEqual(f.errors,[]);
});


test('incomplete and outdated installations show accurate plans and verified Node reuse',{timeout:30000},async t=>{
 for(const scenario of ['incomplete','different']){
  const f=await fixture(scenario);
  try{
   await f.page.getByRole('heading',{name:scenario==='incomplete'?'上次安装未完成':'准备兼容的运行组件',exact:true}).waitFor();
   await f.page.getByText('现有 Node 已验证，可复用；将在新目录中补齐运行组件。',{exact:true}).waitFor();
   assert.equal(await f.page.getByText('发现的旧安装不能直接使用',{exact:true}).count(),0);
   assert.deepEqual(f.errors,[]);
  }finally{await f.close();}
 }
});

test('existing content-addressed CNS uses its original directory and Node through plan, preparation and registration',{timeout:30000},async t=>{
 const f=await fixture('runtime-base');t.after(f.close);
 await f.page.setViewportSize({width:1500,height:1250});
 await f.page.getByRole('heading',{name:'已找到现有 CNS',exact:true}).waitFor();
 await f.page.getByText('检查并更新所需的 CNS 组件，保留当前安装位置、会话目录与现有 Node。',{exact:true}).waitFor();
 await f.page.getByText('v24.22.2',{exact:true}).waitFor();
 const root='/home/dev/.local/share/crossnode-eb1216c5-9477-416c-b858-6f80ed58f28d';
 assert.equal(await f.page.getByText('CNS 运行目录',{exact:true}).count(),1);
 assert.equal(await f.page.getByText('新的运行目录',{exact:true}).count(),0);
 assert.equal(await f.page.getByText('（待建立）',{exact:true}).count(),0);
 assert.equal(await f.page.getByText('目录存在，但不是 Crossnode',{exact:true}).count(),0);
 assert.equal(await f.page.getByText('兼容，可直接使用',{exact:true}).count(),0);
 assert.match(await f.page.locator('[aria-current="step"]').innerText(),/准备 CNS/);
 assert.equal(await f.page.getByText('· 未在这些位置发现，不代表其他位置一定没有',{exact:true}).count(),0);
 assert.equal((await f.page.evaluate(()=>(window as any).calls)).some((c:any)=>c.method==='start'||c.method==='prepare'||c.method==='finish'),false);
 const evidence=process.env.CROSSNODE_ONBOARDING_EVIDENCE_DIR;
 if(evidence){await mkdir(evidence,{recursive:true});await f.page.screenshot({path:path.join(evidence,'runtime-base-plan.png'),fullPage:true});}
 await f.page.getByRole('button',{name:'确认，检查并更新 CNS',exact:true}).click();
 const preparing=f.page.locator('.ob-trail li').filter({hasText:'检查并更新 CNS 组件'});
 await preparing.waitFor();assert.equal(await preparing.getAttribute('data-state'),'now');
 const reuse=f.page.locator('.ob-trail li').filter({hasText:'复用现有 CNS 运行目录与 Node'});
 assert.equal(await reuse.getAttribute('data-state'),'done');assert.ok((await reuse.textContent())?.includes(root));
 assert.equal(await f.page.getByText('创建独立运行目录',{exact:true}).count(),0);
 assert.equal(await f.page.getByText('准备 Node 24 运行时',{exact:true}).count(),0);
 await f.page.getByRole('button',{name:'取消更新',exact:true}).waitFor();
 if(evidence)await f.page.screenshot({path:path.join(evidence,'runtime-base-preparing.png'),fullPage:true});
 const calls=await f.page.evaluate(()=>(window as any).calls);
 assert.deepEqual(calls.filter((c:any)=>c.method==='prepare').map((c:any)=>c.params),[{id:'original',expected_plan_hash:'sha256:aaa',confirm_remote_changes:true,install_node:false}]);
 await f.page.evaluate(()=>{(window as any).record.state='ready';(window as any).record.progress.phase='complete';});
 await f.page.getByText('现有 CNS 组件已就绪，原目录已保留',{exact:true}).waitFor();
 if(evidence)await f.page.screenshot({path:path.join(evidence,'runtime-base-ready.png'),fullPage:true});
 await f.page.evaluate(()=>(window as any).completeRegistration());
 await f.page.getByText('已接入',{exact:true}).waitFor();
 await f.page.getByText('CNS 组件已就绪，保留了现有安装与会话目录',{exact:true}).waitFor();
 assert.equal(await f.page.getByText(root,{exact:true}).count(),1);
 const finalCalls=await f.page.evaluate(()=>(window as any).calls);
 assert.equal(finalCalls.filter((c:any)=>c.method==='finish').length,1);
 assert.equal(finalCalls.some((c:any)=>c.method==='start'),false);
 assert.deepEqual(f.errors,[]);
});
