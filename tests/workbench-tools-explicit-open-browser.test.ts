import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

test('saved tool state and background browser tabs never open tools; explicit opens stay in Owner',{timeout:30000},async t=>{
  const src=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import{createRoot}from'react-dom/client';
    import{TaskBrowserWorkspace,TaskBrowserHeaderTools}from ${JSON.stringify(src+'/ui-task-browser.tsx')};
    import ${JSON.stringify(src+'/styles.css')};import ${JSON.stringify(src+'/styles-theme.css')};
    import ${JSON.stringify(src+'/styles-redesign.css')};
    const tool=new URLSearchParams(location.search).get('saved')??'terminal';
    localStorage.setItem('crossnode.task-browser.v1.project.conversation.chat',JSON.stringify({open:true,tool,width:480,selected:'existing',revealed:['existing']}));
    window.calls=[];window.dockCalls=[];window.terminalMounts=0;window.loaded=false;
    window.browserTabs=[{browser_id:'existing',active:true,status:'running',title:'Existing page',url:'http://localhost',service_id:'',state:null}];
    window.crossnodeDesktop={getBrowserDock:async()=>({mode:'detached',target:{project_id:'project',kind:'conversation',id:'chat'},sequence:0,main_width:1000,panel_width:480,gap:12,user_adjusted:false}),setBrowserDock:async input=>{window.dockCalls.push(input);return{mode:input.open?'detached':'closed',target:input.target,sequence:window.dockCalls.length,main_width:1000,panel_width:480,gap:12,user_adjusted:false};}};
    window.fetch=async(url,init)=>{const req=JSON.parse(init.body);window.calls.push(req);if(req.method!=='task_browsers.list')throw Error('Unexpected call '+req.method);window.loaded=true;return new Response(JSON.stringify({api_version:'1',ok:true,request_id:req.request_id,data:{tabs:window.browserTabs,services:[],service_ids:[],auto_open:true,web_enabled:true}}),{headers:{'Content-Type':'application/json'}});};
    createRoot(document.getElementById('root')).render(<div style={{height:650,width:'calc(100vw - 40px)'}}><TaskBrowserWorkspace projectId="project" target={{kind:'conversation',id:'chat'}}><TaskBrowserHeaderTools/><textarea aria-label="Chat draft" style={{width:'100%',height:'100%'}}/></TaskBrowserWorkspace></div>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'},plugins:[{name:'synthetic-tool-panes',setup(build){
    build.onLoad({filter:/ui-terminal\.tsx$/},()=>({contents:"import React,{useEffect}from'react';export function TerminalPane({active}){useEffect(()=>{window.terminalMounts++},[]);return <section aria-label='Fixture terminal' hidden={!active}>Terminal fixture</section>}",loader:'tsx',resolveDir:process.cwd()}));
    build.onLoad({filter:/ui-browser-live\.tsx$/},()=>({contents:`import React from'react';export function LiveBrowser(){return <section>Browser fixture</section>}`,loader:'tsx',resolveDir:process.cwd()}));
  }}]});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.contents,css=bundle.outputFiles.find(file=>file.path.endsWith('.css'))!.contents;
  const server=createServer((req,res)=>{if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js);}else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css);}else{res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');}});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});});
  const page=await browser.newPage({viewport:{width:1280,height:800}});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const url='http://127.0.0.1:'+(server.address() as {port:number}).port;
  // Saved open sidebar browser restores inside the Owner pane without opening a separate native dock window.
  await page.goto(url+'/?saved=browser');
  await page.waitForFunction(()=>(window as any).loaded&&(window as any).dockCalls.length>0);
  await page.locator('[data-tool-layout="split"]').waitFor();
  assert.equal(await page.locator('.task-browser-panel').getAttribute('data-active-tool'),'browser');
  assert.equal(await page.evaluate(()=>(window as any).terminalMounts),0);
  assert.equal(await page.evaluate(()=>(window as any).dockCalls.some((call:any)=>call.open)),false);

  // Saved terminal still never auto-opens or mounts a PTY until explicitly clicked.
  await page.goto(url+'/?saved=terminal');
  await page.waitForFunction(()=>(window as any).loaded&&(window as any).dockCalls.length>0);
  assert.equal(await page.locator('[data-tool-layout]').count(),0);
  assert.equal(await page.evaluate(()=>(window as any).terminalMounts),0);
  assert.equal(await page.evaluate(()=>(window as any).dockCalls.some((call:any)=>call.open)),false);
  const before=await page.getByLabel('Chat draft').boundingBox();
  await page.getByRole('button',{name:'终端',exact:true}).click();
  await page.locator('[data-tool-layout="split"]').waitFor();
  await page.getByRole('region',{name:'Fixture terminal'}).waitFor();
  const after=await page.getByLabel('Chat draft').boundingBox();assert.ok(after!.width<before!.width-300);
  assert.equal(await page.evaluate(()=>(window as any).dockCalls.some((call:any)=>call.open)),false);
  await page.evaluate(()=>{(window as any).browserTabs.push({browser_id:'background',active:true,status:'running',title:'Background page',url:'http://localhost',service_id:'',state:null});});
  await page.waitForFunction(()=>(window as any).calls.length>=2);
  assert.equal(await page.locator('.task-browser-panel').getAttribute('data-active-tool'),'terminal');
  assert.equal(await page.getByRole('button',{name:'终端',exact:true}).getAttribute('aria-expanded'),'true');
  await page.setViewportSize({width:600,height:800});
  await page.locator('[data-tool-layout="overlay"]').waitFor();
  assert.equal(await page.evaluate(()=>(window as any).terminalMounts),1);
  assert.equal(await page.evaluate(()=>(window as any).dockCalls.some((call:any)=>call.open)),false);
  await page.getByRole('button',{name:'收起工具栏',exact:true}).click();
  await page.evaluate(()=>{(window as any).browserTabs.push({browser_id:'later',active:true,status:'running',title:'Later page',url:'http://localhost',service_id:'',state:null});});
  const calls=await page.evaluate(()=>(window as any).calls.length);
  await page.waitForFunction(previous=>(window as any).calls.length>previous,calls);
  assert.equal(await page.locator('[data-tool-layout]').count(),0);
  assert.equal(await page.evaluate(()=>(window as any).dockCalls.some((call:any)=>call.open)),false);
  assert.deepEqual(errors,[]);
});

test('the first Agent browser page opens the panel once, then manual collapse keeps later pages unread',{timeout:30000},async t=>{
  const src=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import{createRoot}from'react-dom/client';
    import{TaskBrowserWorkspace,TaskBrowserHeaderTools}from ${JSON.stringify(src+'/ui-task-browser.tsx')};
    import ${JSON.stringify(src+'/styles.css')};import ${JSON.stringify(src+'/styles-theme.css')};
    import ${JSON.stringify(src+'/styles-redesign.css')};
    localStorage.clear();window.calls=[];window.dockCalls=[];window.browserTabs=[];
    window.crossnodeDesktop={setBrowserDock:async input=>{window.dockCalls.push(input);return{mode:input.open?'expanded':'closed',target:input.target,sequence:window.dockCalls.length,main_width:1000,panel_width:480,gap:12,user_adjusted:false};}};
    window.fetch=async(url,init)=>{const req=JSON.parse(init.body);window.calls.push(req);if(req.method!=='task_browsers.list')throw Error('Unexpected RPC '+req.method);return new Response(JSON.stringify({api_version:'1',ok:true,request_id:req.request_id,data:{tabs:window.browserTabs,services:[],service_ids:[],auto_open:false,web_enabled:false}}),{headers:{'Content-Type':'application/json'}});};
    createRoot(document.getElementById('root')).render(<div style={{height:650,width:1000}}><TaskBrowserWorkspace projectId="project" target={{kind:'conversation',id:'chat'}}><TaskBrowserHeaderTools/><textarea aria-label="Chat draft"/></TaskBrowserWorkspace></div>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'},plugins:[{name:'synthetic-tool-panes',setup(build){
    build.onLoad({filter:/ui-terminal\\.tsx$/},()=>({contents:"import React from'react';export function TerminalPane(){return <section>Terminal fixture</section>}",loader:'tsx',resolveDir:process.cwd()}));
    build.onLoad({filter:/ui-browser-live\\.tsx$/},()=>({contents:`import React from'react';export function LiveBrowser(){return <section>Browser fixture</section>}`,loader:'tsx',resolveDir:process.cwd()}));
  }}]});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.contents,css=bundle.outputFiles.find(file=>file.path.endsWith('.css'))!.contents;
  const server=createServer((req,res)=>{if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js);}else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css);}else{res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');}});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});});
  const page=await browser.newPage({viewport:{width:1280,height:800}});page.setDefaultTimeout(6000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  await page.waitForFunction(()=> (window as any).calls.length>0);
  assert.equal(await page.locator('[data-tool-layout]').count(),0);
  await page.evaluate(()=>{(window as any).browserTabs=[{browser_id:'first-page',active:true,status:'running',title:'First page',url:'http://localhost',service_id:'',state:null}];});
  await page.locator('[data-tool-layout]').waitFor();
  assert.equal(await page.locator('.task-browser-panel').getAttribute('data-active-tool'),'browser');
  assert.equal(await page.getByRole('button',{name:'浏览器',exact:true}).getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('[aria-label="新页面"]').count(),0);
  await page.getByRole('button',{name:'收起工具栏',exact:true}).click();
  assert.equal(await page.locator('[data-tool-layout]').count(),0);
  await page.evaluate(()=>{(window as any).browserTabs.push({browser_id:'later-page',active:true,status:'running',title:'Later page',url:'http://localhost/later',service_id:'',state:null});});
  const calls=await page.evaluate(()=>(window as any).calls.length);
  await page.waitForFunction(previous=>(window as any).calls.length>previous,calls);
  assert.equal(await page.locator('[data-tool-layout]').count(),0);
  await page.locator('[aria-label="新页面"]').waitFor();
  assert.equal(await page.locator('[aria-label="新页面"]').count(),1);
  assert.equal(await page.evaluate(()=>(window as any).dockCalls.filter((call:any)=>call.open).length),0);
  assert.deepEqual(errors,[]);
});
