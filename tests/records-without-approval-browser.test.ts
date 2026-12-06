import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('records remove grant management and load read-only credential diagnostics only on demand', {timeout:35000},async t=>{
 const browser=await testBrowser(t);if(!browser)return;
 const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import React from 'react';import {createRoot} from 'react-dom/client';
 import {RecordsView} from ${JSON.stringify(source+'/view-records.tsx')};
 import {useRoute} from ${JSON.stringify(source+'/lib-hooks.ts')};
 import ${JSON.stringify(source+'/styles.css')};import ${JSON.stringify(source+'/styles-theme.css')};import ${JSON.stringify(source+'/styles-redesign.css')};
 function Fixture(){const[route]=useRoute();window.route=route;
  return <RecordsView project={{id:'project',name:'work',node_id:'local-test',root:'C:/fixture',open:true}} focus={route.item}/>;}
 createRoot(document.getElementById('root')).render(<Fixture/>);
 `},plugins:[{name:'isolated-record-context',setup(b){
  b.onResolve({filter:/view-shell\.tsx$/},()=>({path:'app-context',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const useApp=()=>({projectTick:0,systemTick:0});export const Beacon=()=>null;',loader:'js'}));
 }}],bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.svg':'empty','.mp4':'empty','.woff':'empty','.woff2':'empty'}});
 const now=new Date().toISOString();
 const operations=[
  {id:'legacy-operation',tool:'changes_apply',status:'awaiting_approval',key:'legacy',result:{executed:false}},
  {id:'command-operation',tool:'commands_exec',status:'succeeded',key:'command',result:{exit_code:0}},
  {id:'uncertain-operation',tool:'changes_apply',status:'unknown',key:'unknown',result:{}},
 ].map(op=>({...op,grant_id:'grant-fixture',request_hash:'sha256:'+'a'.repeat(64),created_at:now,updated_at:now,reconciliation:null}));
 const requests:Array<{method:string;params:any}>=[];
 const server=createServer(async(req,res)=>{
  if(req.url==='/app.js'||req.url==='/app.css'){
   const ext=req.url.endsWith('.js')?'.js':'.css';res.setHeader('Content-Type',ext==='.js'?'text/javascript':'text/css');
   res.end(bundle.outputFiles.find(file=>file.path.endsWith(ext))!.contents);return;
  }
  if(req.url==='/api/v1/rpc'){
   let bytes='';for await(const chunk of req)bytes+=chunk;const request=JSON.parse(bytes);requests.push(request);let data:any=[];
   if(request.method==='operations.page')data={operations,next_cursor:null};
   if(request.method==='operations.get')data=operations.find(op=>op.id===request.params.operation_id);
   if(request.method==='projects.inspect')data={fenced:false};
   if(request.method==='operations.inspect')data={files:[],inspection_hash:'sha256:'+'b'.repeat(64)};
   if(request.method==='grants.get')data={id:'grant-fixture',session_id:'original-session',modes:['read','execute'],command_profiles:[],permission_mode:'auto',revoked:true,revocation_reason:'session_finished',session_managed:false,expires_at:now,original_expires_at:now};
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',request_id:request.request_id,ok:true,data}));return;
  }
  res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve())}));
 const page=await browser.newPage({viewport:{width:1360,height:920}});page.setDefaultTimeout(5000);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port+'/#/p/project/approvals/legacy-operation');
 await page.getByRole('heading',{name:'记录',exact:true}).waitFor();await page.getByRole('region',{name:'操作详情'}).waitFor();
 assert.deepEqual(await page.evaluate(()=>(window as any).route),{project:'project',view:'records',item:'legacy-operation'});
 assert.equal(await page.getByRole('button',{name:'待审批',exact:true}).count(),0);
 assert.equal(await page.getByRole('link',{name:/审批|批准/}).count(),0);
 assert.equal(await page.getByRole('button',{name:/审批|批准/}).count(),0);
 assert.equal(await page.getByRole('tab',{name:'授权',exact:true}).count(),0);
 assert.equal(requests.some(r=>r.method.startsWith('grants.')),false,'records do not load the full grant list or diagnostics eagerly');
 const diagnostic=page.locator('.execution-authorization-diagnostic');
 await diagnostic.locator('summary').click();await diagnostic.getByText('本轮完成后自动收回',{exact:true}).waitFor();
 assert.equal(requests.filter(r=>r.method==='grants.get').length,1);
 assert.deepEqual(requests.find(r=>r.method==='grants.get')!.params,{project_id:'project',grant_id:'grant-fixture'});
 assert.equal(await diagnostic.getByRole('link',{name:'original-session',exact:true}).count(),1);
 assert.equal(await diagnostic.getByRole('button',{name:/撤销|签发|续期/}).count(),0);
 await diagnostic.getByRole('button',{name:'刷新诊断',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('.execution-authorization-diagnostic button[disabled]'));
 assert.equal(requests.filter(r=>r.method==='grants.get').length,2);
 assert.equal(await page.getByRole('option').count(),3);
 const filters=page.getByRole('group',{name:'筛选',exact:true});
 assert.deepEqual(await filters.getByRole('button').allTextContents(),['全部','未确定','命令']);
 await filters.getByRole('button',{name:'命令',exact:true}).click();
 assert.equal(await page.getByRole('option').count(),1);assert.match(await page.getByRole('option').innerText(),/command-ope/);
 await filters.getByRole('button',{name:'未确定',exact:true}).click();assert.equal(await page.getByRole('option').count(),1);
 await page.getByRole('option').click();
 await page.getByRole('region',{name:'操作详情'}).getByText('uncertain-operation',{exact:false}).waitFor();
 assert.equal(await page.getByText('核对这次不确定的操作',{exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'记录核对（保留当前状态）',exact:true}).count(),0);
 assert.equal(await page.getByText('项目有未核对的不确定操作',{exact:true}).count(),0);
 assert.equal(await page.getByText('需审批：',{exact:false}).count(),0);assert.equal(await page.getByRole('button',{name:'撤销',exact:true}).count(),0);
 assert.equal(requests.some(r=>r.method.startsWith('approvals.')),false);
 assert.equal(requests.some(r=>/decide|reconcile|revoke/.test(r.method)),false);
 assert.equal(requests.some(r=>['grants.list','grants.issue','grants.revoke'].includes(r.method)),false);
 assert.deepEqual(errors,[]);
 const folder=path.resolve('.scratch/grant-diagnostics-20261113');await fs.mkdir(folder,{recursive:true});
 await page.screenshot({path:path.join(folder,'records.png'),fullPage:true});
});
