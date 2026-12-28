import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

test('an unknown reply is archived with the latest revision, and a running one says it must stop first', {timeout:25000}, async t=>{
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import{createRoot}from'react-dom/client';
    import{ConversationActionDialog}from ${JSON.stringify(source+'/ui-conversation-actions.tsx')};
    import ${JSON.stringify(source+'/styles.css')};
    window.calls=[];window.changes=[];
    const status=new URLSearchParams(location.search).get('status');
    window.fetch=async(url,init)=>{
      const request=JSON.parse(init.body);window.calls.push(request);
      const chat={id:'chat',project_id:'project',title:'Fixture chat',revision:7,deleted:false,status,
        active_session_id:status==='running'?'active-turn':null};
      if(request.method==='conversations.archive'&&status==='running')
        return new Response(JSON.stringify({api_version:'1',ok:false,request_id:request.request_id,error:{code:'CONVERSATION_BUSY',message:'busy',outcome:'rejected'}}),{headers:{'Content-Type':'application/json'}});
      const data=request.method==='conversations.get'?chat:request.method==='conversations.archive'?{...chat,archived:true,revision:8}:null;
      if(!data)throw Error('Unexpected RPC '+request.method);
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data}),{headers:{'Content-Type':'application/json'}});
    };
    createRoot(document.getElementById('root')).render(<ConversationActionDialog target={{kind:'agent',routeId:'chat',conversationId:'chat',title:'Fixture chat'}} choice="archive" onChanged={change=>window.changes.push(change)} onClose={()=>window.didClose=true}/>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.contents;
  const css=bundle.outputFiles.find(file=>file.path.endsWith('.css'))!.contents;
  const server=createServer((req,res)=>{
    if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js);}
    else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css);}
    else{res.setHeader('Content-Type','text/html');res.end('<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});});
  const page=await browser.newPage();page.setDefaultTimeout(4000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  for(const status of ['running','unknown']){
    await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port+'/?status='+status);
    const confirm=page.getByRole('button',{name:'归档会话',exact:true});
    assert.equal(await confirm.isEnabled(),true);
    assert.equal(await page.getByText('请先停止正在进行的回复，或处理尚未确认的结果。',{exact:true}).count(),0);
    await confirm.click();
    if(status==='running'){
      await page.getByText('请先停止正在进行的回复，或处理尚未确认的结果。',{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(()=>[(window as any).changes.length,!!(window as any).didClose]),[0,false]);
      continue;
    }
    await page.waitForFunction(()=>(window as any).changes.length===1);
    const state=await page.evaluate(()=>({calls:(window as any).calls,changes:(window as any).changes,closed:(window as any).didClose}));
    assert.deepEqual(state.calls.map((call:any)=>call.method),['conversations.get','conversations.archive']);
    assert.deepEqual(state.calls[1].params,{conversation_id:'chat',expected_revision:7,archived:true});
    assert.equal(state.changes[0].archived,true);assert.equal(state.changes[0].deleted,false);assert.equal(state.changes[0].revision,8);
    assert.equal(state.closed,true);
  }
  assert.deepEqual(errors,[]);
});
