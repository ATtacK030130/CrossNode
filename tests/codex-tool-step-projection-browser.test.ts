import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('Codex dynamic tool failures render one step per call with concrete execution evidence',{timeout:30000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const event=(sequence:number,method:string,params:unknown)=>({sequence,kind:'native.event',payload:{native:{method,params}}});
  const invalid={error:{code:'INVALID_REQUEST',message:'executable: expected a string'},executed:false,phase:'input_validation'};
  const values=[
    event(1,'crossnode/toolResult',{callId:'invalid',tool:'commands_exec',result:invalid}),
    event(2,'item/completed',{item:{id:'invalid',type:'dynamicToolCall',tool:'crossnode_commands_exec',arguments:{executable:42},status:'failed',success:false,contentItems:[{type:'inputText',text:JSON.stringify(invalid)}]}}),
    event(3,'item/tool/call',{callId:'failed',tool:'crossnode_commands_exec',arguments:{executable:'tool.exe'}}),
    event(4,'crossnode/toolResult',{callId:'failed',tool:'commands_exec',result:{data:{id:'actual-op',status:'failed',result:{exit_code:7,stderr:'Compiler rejected the source'}}}}),
    event(5,'item/completed',{item:{id:'failed',type:'dynamicToolCall',tool:'crossnode_commands_exec',arguments:{executable:'tool.exe'},status:'failed',success:false,contentItems:[]}}),
    event(6,'item/tool/call',{callId:'unknown',tool:'crossnode_commands_exec',arguments:{executable:'unknown.exe'}}),
    event(7,'crossnode/toolResult',{callId:'unknown',tool:'commands_exec',result:{data:{id:'unknown-op',status:'unknown',error:{code:'TRANSPORT_UNKNOWN',message:'Original operation outcome is unconfirmed'}}}}),
    event(8,'item/completed',{item:{id:'unknown',type:'dynamicToolCall',tool:'crossnode_commands_exec',arguments:{executable:'unknown.exe'},status:'failed',success:false,contentItems:[]}}),
  ];
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from'react';import{createRoot}from'react-dom/client';import{TurnSteps}from${JSON.stringify(source+'/ui-steps.tsx')};
    import${JSON.stringify(source+'/styles.css')};import${JSON.stringify(source+'/styles-theme.css')};import${JSON.stringify(source+'/styles-extra.css')};
    import${JSON.stringify(source+'/styles-feedback.css')};import${JSON.stringify(source+'/styles-chat.css')};import${JSON.stringify(source+'/styles-redesign.css')};
    window.requests=[];window.IntersectionObserver=class{constructor(callback){this.callback=callback;}observe(){this.callback([{isIntersecting:true}]);}disconnect(){}};
    window.fetch=async(url,init)=>{const q=JSON.parse(init.body);window.requests.push(q.method);if(q.method!=='sessions.events')throw Error('Unexpected mutation');return new Response(JSON.stringify({ok:true,api_version:'1',request_id:q.request_id,data:q.params.after?[]:${JSON.stringify(values)}}),{headers:{'Content-Type':'application/json'}});};
    createRoot(document.getElementById('root')).render(<TurnSteps projectId="fixture" provider="codex" sessionId="fixture" live={false}/>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const server=createServer((req,res)=>{
    const extension=req.url==='/app.js'?'.js':req.url==='/app.css'?'.css':null;
    if(extension){res.setHeader('Content-Type',extension==='.js'?'text/javascript':'text/css');res.end(bundle.outputFiles.find(file=>file.path.endsWith(extension))!.contents);return;}
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><main style="max-width:980px;margin:40px auto"><h2>执行记录</h2><div id="root"></div></main><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const page=await browser.newPage({viewport:{width:1100,height:750}});const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port);await page.locator('.steps-head').click();
  assert.equal(await page.locator('.step').count(),3);assert.match(await page.locator('.steps-head').innerText(),/2 failed/);assert.match(await page.locator('.steps-head').innerText(),/1 action not executed/);
  const parameter=page.locator('.step[data-failure="invalid_input"]');assert.equal(await parameter.count(),1);
  assert.match(await parameter.locator('.step-status').innerText(),/Invalid parameters · not executed.*executable: expected a string/);
  assert.match(await page.locator('.step[data-failure="command_failed"] .step-status').innerText(),/Exit 7.*Compiler rejected/);
  assert.match(await page.locator('.step[data-failure="connection_lost"] .step-status').innerText(),/Connection interrupted · outcome unconfirmed/);
  assert.equal(await page.locator('.step[data-failure="connection_lost"]').getAttribute('data-status'),'incomplete');
  await parameter.locator('.step-line').click();assert.match(await parameter.locator('.step-detail').innerText(),/input_validation/);
  assert.deepEqual(await page.evaluate(()=>[...new Set((window as unknown as{requests:string[]}).requests)]),['sessions.events']);assert.deepEqual(errors,[]);
  const evidence='.scratch/codex-ui-phase5';await fs.mkdir(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,'codex-tool-failure-projection.png'),fullPage:true});
});

test('Codex native commandExecution, fileChange, mcpToolCall, webSearch, and imageView steps render expanded details',{timeout:30000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const scope={threadId:'thread-native',turnId:'turn-native'};
  const event=(sequence:number,method:string,params:unknown)=>({sequence,kind:'native.event',payload:{native:{method,params}}});
  const values=[
    event(1,'item/started',{...scope,item:{id:'cmd-1',type:'commandExecution',command:'npm test',cwd:'D:\\repo',status:'inProgress'}}),
    event(2,'item/commandExecution/outputDelta',{...scope,itemId:'cmd-1',delta:'12 tests passed\n'}),
    event(3,'item/completed',{...scope,item:{id:'cmd-1',type:'commandExecution',command:'npm test',cwd:'D:\\repo',status:'completed',exitCode:0,aggregatedOutput:'12 tests passed\n'}}),
    event(4,'item/started',{...scope,item:{id:'fc-ok',type:'fileChange',status:'inProgress',changes:[{path:'src/app.ts',kind:{type:'update'},diff:'@@ -1,2 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n'}]}}),
    event(5,'item/completed',{...scope,item:{id:'fc-ok',type:'fileChange',status:'completed',changes:[{path:'src/app.ts',kind:{type:'update'},diff:'@@ -1,2 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n'}]}}),
    event(6,'item/completed',{...scope,item:{id:'fc-fail',type:'fileChange',status:'failed',changes:[{path:'src/broken.ts',kind:{type:'update'},diff:'@@ -1 +1 @@\n-old\n+new\n'}]}}),
    event(7,'item/started',{...scope,item:{id:'mcp-1',type:'mcpToolCall',server:'github',tool:'get_pr',arguments:{number:42},status:'inProgress'}}),
    event(8,'item/completed',{...scope,item:{id:'mcp-1',type:'mcpToolCall',server:'github',tool:'get_pr',arguments:{number:42},status:'completed',result:{content:[{type:'text',text:'PR #42 merged'}]},error:null}}),
    event(9,'item/started',{...scope,item:{id:'ws-1',type:'webSearch',query:'codex native items',action:{type:'search',query:'codex native items'}}}),
    event(10,'item/completed',{...scope,item:{id:'ws-1',type:'webSearch',query:'codex native items',action:{type:'search',query:'codex native items'}}}),
    event(11,'item/started',{...scope,item:{id:'img-1',type:'imageView',path:'screenshots/view.png'}}),
    event(12,'item/completed',{...scope,item:{id:'img-1',type:'imageView',path:'screenshots/view.png'}}),
  ];
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from'react';import{createRoot}from'react-dom/client';import{TurnSteps}from${JSON.stringify(source+'/ui-steps.tsx')};
    import${JSON.stringify(source+'/styles.css')};import${JSON.stringify(source+'/styles-theme.css')};import${JSON.stringify(source+'/styles-extra.css')};
    import${JSON.stringify(source+'/styles-feedback.css')};import${JSON.stringify(source+'/styles-chat.css')};import${JSON.stringify(source+'/styles-redesign.css')};
    window.IntersectionObserver=class{constructor(callback){this.callback=callback;}observe(){this.callback([{isIntersecting:true}]);}disconnect(){}};
    window.fetch=async(url,init)=>{const q=JSON.parse(init.body);if(q.method==='sessions.events')return new Response(JSON.stringify({ok:true,api_version:'1',request_id:q.request_id,data:q.params.after?[]:${JSON.stringify(values)}}),{headers:{'Content-Type':'application/json'}});return new Response(JSON.stringify({ok:false,error:{code:'NOT_FOUND',message:'fixture'}}),{status:404,headers:{'Content-Type':'application/json'}});};
    createRoot(document.getElementById('root')).render(<TurnSteps projectId="fixture" provider="codex" sessionId="fixture" live={false}/>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const tinyPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const server=createServer((req,res)=>{
    const extension=req.url==='/app.js'?'.js':req.url==='/app.css'?'.css':null;
    if(extension){res.setHeader('Content-Type',extension==='.js'?'text/javascript':'text/css');res.end(bundle.outputFiles.find(file=>file.path.endsWith(extension))!.contents);return;}
    if(req.url?.includes('/api/v1/')){res.setHeader('Content-Type','image/png');res.end(tinyPng);return;}
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><main style="max-width:980px;margin:40px auto"><h2>Codex Native Steps</h2><div id="root"></div></main><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const page=await browser.newPage({viewport:{width:1100,height:750}});const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port);await page.locator('.steps-head').click();
  assert.equal(await page.locator('.step').count(),6);

  const cmd=page.locator('.step[data-kind="command"]');
  await cmd.locator('.step-line').click();
  assert.match(await cmd.locator('.step-view[data-view="command"]').innerText(),/npm test[\s\S]*12 tests passed/);

  const okChange=page.locator('.step[data-kind="change"][data-status="ok"]');
  assert.match(await okChange.locator('.diff-stats').innerText(),/\+2[\s\S]*[−-]1/);
  await okChange.locator('.step-line').click();
  assert.equal(await okChange.locator('.step-view[data-view="diff"] .step-diff-line[data-op="add"]').count(),2);
  assert.equal(await okChange.locator('.step-view[data-view="diff"] .step-diff-line[data-op="del"]').count(),1);

  const failedChange=page.locator('.step[data-kind="change"][data-status="failed"]');
  assert.equal(await failedChange.locator('.diff-stats').count(),0);

  const mcp=page.locator('.step[data-kind="tool"]');
  await mcp.locator('.step-line').click();
  assert.match(await mcp.locator('.step-detail').innerText(),/"number":\s*42[\s\S]*PR #42 merged/);

  const search=page.locator('.step[data-kind="search"]');
  assert.match(await search.locator('.step-line').innerText(),/codex native items/);
  await search.locator('.step-line').click();
  assert.match(await search.locator('.step-detail').innerText(),/"query":\s*"codex native items"/);

  const img=page.locator('.step[data-kind="read"]');
  assert.match(await img.locator('.step-line').innerText(),/view\.png/);
  assert.equal(await img.locator('.step-images').count(),1);
  assert.deepEqual(errors,[]);
});
