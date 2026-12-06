import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import path from 'node:path';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('legacy execution steps remain visible without approval badges or actions',{timeout:30000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const events={
    legacy:[{sequence:1,kind:'session.event',payload:{native:{type:'assistant',message:{content:[{type:'tool_use',id:'old-call',name:'changes_apply',input:{idempotency_key:'old-key',files:[{path:'file.txt'}]}}]}}}},
      {sequence:2,kind:'host.tool_result',payload:{tool:'changes_apply',input:{idempotency_key:'old-key',files:[{path:'file.txt'}]},
      result:{data:{id:'original-operation',status:'awaiting_approval'}}}}],
    native:[{sequence:1,kind:'session.event',payload:{native:{method:'item/commandExecution/requestApproval',params:{threadId:'thread',turnId:'turn',itemId:'command',command:'echo fixture'}}}},
      {sequence:2,kind:'session.event',payload:{native:{method:'crossnode/nativeApprovalDecision',params:{threadId:'thread',turnId:'turn',itemId:'command',tool_name:'item/commandExecution/requestApproval',decision:'accept'}}}}],
  };
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import{createRoot}from'react-dom/client';
    import{TurnSteps}from${JSON.stringify(source+'/ui-steps.tsx')};
    import{setLocale}from${JSON.stringify(source+'/lib-i18n.ts')};
    window.requests=[];window.setLocale=setLocale;
    window.IntersectionObserver=class{constructor(callback){this.callback=callback;}observe(){this.callback([{isIntersecting:true}]);}disconnect(){}};
    const events=${JSON.stringify(events)};
    window.fetch=async(url,init)=>{const request=JSON.parse(init.body);window.requests.push(request.method);
      if(request.method!=='sessions.events')throw Error('Unexpected interactive request '+request.method);
      const data=(events[request.params.session_id]??[]).filter(event=>event.sequence>request.params.after);
      return new Response(JSON.stringify({api_version:'1',request_id:request.request_id,ok:true,data}),{headers:{'Content-Type':'application/json'}});
    };
    createRoot(document.getElementById('root')).render(<><section id="legacy"><TurnSteps projectId="project" provider="claude" sessionId="legacy" live={false}/></section>
      <section id="native"><TurnSteps projectId="project" provider="codex" sessionId="native" live={false}/></section></>);
  `},bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty','.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?bundle.outputFiles[0].contents:'<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script>');});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port);
  // Each finished one-call turn is shown as that call's row, with no group heading to open.
  await page.locator('#legacy .step').waitFor();await page.locator('#native .step').waitFor();
  assert.equal(await page.locator('.steps-head').count(),0);
  assert.equal(await page.locator('#legacy .step[data-status="waiting"]').count(),1);
  assert.equal(await page.locator('#legacy .steps-badge').count(),0);
  const record=page.getByRole('link',{name:'View operation record',exact:true});
  assert.equal(await record.getAttribute('href'),'#/p/project/records/original-operation');
  assert.match(await page.locator('#native').innerText(),/Native permissions checked; awaiting the execution result/);
  for(const locale of ['zh-CN','en']){
    await page.evaluate(locale=>(window as any).setLocale(locale),locale);
    const text=await page.locator('body').innerText();
    assert.doesNotMatch(text,/审批|批准|Awaiting approval|Review approval|Approved;/);
    assert.equal(await page.locator('a[href*="/approvals"]').count(),0);
  }
  assert.deepEqual([...new Set(await page.evaluate(()=>(window as any).requests))],['sessions.events']);
  assert.deepEqual(errors,[]);
});
