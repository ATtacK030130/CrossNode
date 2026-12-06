import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('DSH project preflight failures remain visible as not executed while real command failure and unknown outcomes retain their meaning',{timeout:30000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/'),events:unknown[]=[];
  const add=(id:string,name:string,result:unknown)=>{
    events.push({sequence:events.length+1,kind:'native.event',payload:{native:{method:'session.event',params:{event:{type:'tool/call',data:{callId:id,name:'mcp__crossnode__'+name,arguments:{idempotency_key:id}}}}}}});
    events.push({sequence:events.length+1,kind:'native.event',payload:{native:{method:'session.event',params:{event:{type:'tool/result',data:{message:{toolCallId:id,isError:true,content:[{type:'text',text:JSON.stringify({data:{id,status:'failed',tool:name,result}})}]}}}}}}});
  };
  const block={executed:false,phase:'workspace_preflight',error:{code:'STATE_UNKNOWN',message:'An earlier project operation needs verification.'},workspace_recovery:{blocked:true,blocking_operations:[],next_action:'owner_reconcile'}};
  add('command-preflight','commands_exec',block);add('browser-preflight','browser_open',block);
  add('busy','commands_exec',{...block,error:{code:'BUSY',message:'Another project operation is active.'}});
  add('actual-command','commands_exec',{exit_code:2,stderr:'Compiler rejected the source'});
  const built=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from'react';import{createRoot}from'react-dom/client';import{TurnSteps}from${JSON.stringify(source+'/ui-steps.tsx')};
    import${JSON.stringify(source+'/styles.css')};import${JSON.stringify(source+'/styles-theme.css')};import${JSON.stringify(source+'/styles-extra.css')};
    import${JSON.stringify(source+'/styles-feedback.css')};import${JSON.stringify(source+'/styles-chat.css')};import${JSON.stringify(source+'/styles-redesign.css')};
    window.requests=[];window.IntersectionObserver=class{constructor(callback){this.callback=callback;}observe(){this.callback([{isIntersecting:true}]);}disconnect(){}};
    window.fetch=async(url,init)=>{const q=JSON.parse(init.body);window.requests.push(q.method);if(q.method!=='sessions.events')throw Error('Unexpected mutation');return new Response(JSON.stringify({ok:true,api_version:'1',request_id:q.request_id,data:q.params.after?[]:${JSON.stringify(events)}}),{headers:{'Content-Type':'application/json'}});};
    createRoot(document.getElementById('root')).render(<TurnSteps projectId="project" provider="dsh" sessionId="fixture" live={false}/>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const server=createServer((req,res)=>{
    const extension=req.url==='/app.js'?'.js':req.url==='/app.css'?'.css':undefined;
    if(extension){res.setHeader('Content-Type',extension==='.js'?'text/javascript':'text/css');res.end(built.outputFiles.find(file=>file.path.endsWith(extension))!.contents);return;}
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><main style="max-width:1050px;margin:36px auto"><h2>执行记录</h2><div id="root"></div></main><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const page=await browser.newPage({viewport:{width:1180,height:760}}),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+(server.address() as{port:number}).port);await page.locator('.steps-head').click();
  assert.equal(await page.locator('.step').count(),4);assert.equal(await page.locator('.step[data-failure="workspace_blocked"]').count(),2);
  for(const row of await page.locator('.step[data-failure="workspace_blocked"]').all())assert.match(await row.locator('.step-status').innerText(),/Project state needs review · not executed.*earlier project operation/);
  assert.match(await page.locator('.step[data-failure="busy"] .step-status').innerText(),/Project busy · not executed/);
  assert.match(await page.locator('.step[data-failure="command_failed"] .step-status').innerText(),/Exit 2/);
  assert.match(await page.locator('.steps-head').innerText(),/Ran 1 command.*3 actions not executed/);
  const blocked=page.locator('.step[data-failure="workspace_blocked"]').first();await blocked.locator('.step-line').click();
  assert.match(await blocked.locator('.step-detail').innerText(),/workspace_recovery/);
  assert.deepEqual(await page.evaluate(()=>[...new Set((window as unknown as{requests:string[]}).requests)]),['sessions.events']);assert.deepEqual(errors,[]);
  await fs.mkdir('.scratch/dsh-workspace-recovery-20261113',{recursive:true});
  await page.screenshot({path:'.scratch/dsh-workspace-recovery-20261113/preflight-failure-presentation.png',fullPage:true});
});
