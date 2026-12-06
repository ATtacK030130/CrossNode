import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

test('terminal restart recovery is local, explicit-open-only, idempotent and separate from exited history',{timeout:45000},async t=>{
  const src=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{TerminalPane}from ${JSON.stringify(src+'/ui-terminal.tsx')};
    import ${JSON.stringify(src+'/styles.css')};import ${JSON.stringify(src+'/styles-theme.css')};
    const scenario=new URLSearchParams(location.search).get('case')??'restart';
    const remote=scenario==='remote',node=remote?'remote':'local',now=new Date().toISOString();
    const code=scenario==='legacy'?undefined:scenario==='app'?'TERMINAL_APP_CLOSED':scenario==='project'?'TERMINAL_PROJECT_CLOSED':'TERMINAL_RESTARTED';
    const old={id:'old-terminal',project_id:'project',target:{kind:'conversation',id:'chat'},node_id:node,name:'Terminal 7',shell:remote?'bash':'pwsh',cwd:'fixture',status:['exit','closed','mixed-stop','dismissed-last'].includes(scenario)?'exited':scenario==='failed'?'failed':'disconnected',epoch:'old-epoch',last_seq:0,exit_code:scenario==='exit'?0:null,created_at:now,updated_at:now,...(code?{error:{code,message:'Old process ended'}}:{})};
    window.calls=[];window.terminals=[...(['mixed-recover','mixed-stop','dismissed-last'].includes(scenario)?[{...old,id:'older-terminal',name:'Terminal 6',status:scenario==='mixed-recover'?'exited':'disconnected',created_at:'2026-01-01T00:00:00.000Z',updated_at:'2026-01-01T00:00:00.000Z'}]:[]),old];window.sockets=[];
    localStorage.setItem('crossnode.terminals.v1.project.conversation.chat',JSON.stringify({node_id:node,selected:old.id,dismissed:['closed','dismissed-last'].includes(scenario)?[old.id]:[]}));
    window.fetch=async(url,init)=>{const req=JSON.parse(init.body),p=req.params;window.calls.push(req);let data;
      if(req.method==='terminals.targets')data={default_node_id:'local',targets:[{node_id:'local',name:'Local',kind:'local',connected:true},{node_id:'remote',name:'Remote',kind:'remote',connected:false}]};
      else if(req.method==='terminals.list')data={terminals:window.terminals};
      else if(req.method==='terminals.get')data=window.terminals.find(item=>item.id===p.terminal_id);
      else if(req.method==='terminals.ensure'||req.method==='terminals.create'){
        data=window.terminals.find(item=>item.id===p.id)||(req.method==='terminals.ensure'?window.terminals.find(item=>item.node_id===p.node_id&&['running','starting'].includes(item.status)):null);
        if(!data){data={...old,id:p.id,node_id:p.node_id,name:'Terminal 1',status:'running',epoch:'new-'+p.id,error:undefined,last_seq:0,created_at:new Date().toISOString()};window.terminals.push(data);}
      }else throw Error('Unexpected RPC '+req.method);
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:req.request_id,data}),{headers:{'Content-Type':'application/json'}});
    };
    class FakeSocket{static OPEN=1;readyState=0;sent=[];onmessage;onclose;constructor(url){this.url=String(url);window.sockets.push(this);setTimeout(()=>{this.readyState=1;const id=decodeURIComponent(new URL(this.url).pathname.split('/')[4]);const terminal=window.terminals.find(item=>item.id===id);this.onmessage?.({data:JSON.stringify({type:'ready',epoch:terminal.epoch,terminal})});},0);}send(data){this.sent.push(JSON.parse(data));}close(){this.readyState=3;this.onclose?.({code:1000});}}
    window.WebSocket=FakeSocket;
    function Fixture(){const[active,setActive]=useState(false),[mounted,setMounted]=useState(true);return <><button onClick={()=>setActive(true)}>Open tools</button><button onClick={()=>setActive(false)}>Hide tools</button><button onClick={()=>setMounted(value=>!value)}>Remount</button><div style={{height:550,width:700}}>{mounted?<TerminalPane base={{project_id:'project',target:{kind:'conversation',id:'chat'}}} active={active}/>:null}</div></>}
    createRoot(document.getElementById('root')).render(<React.StrictMode><Fixture/></React.StrictMode>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.contents,css=bundle.outputFiles.find(file=>file.path.endsWith('.css'))!.contents;
  const server=createServer((req,res)=>{if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js);}else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css);}else{res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');}});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});});
  const page=await browser.newPage();page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const url='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const ensureCount=()=>page.evaluate(()=>(window as any).calls.filter((call:any)=>call.method==='terminals.ensure').length);
  for(const scenario of ['restart','app','project','legacy','mixed-recover']){
    await page.goto(url+'/?case='+scenario);
    await page.waitForFunction(()=>(window as any).calls.some((call:any)=>call.method==='terminals.list'));
    assert.equal(await ensureCount(),0);assert.equal(await page.evaluate(()=>(window as any).sockets.length),0);
    await page.getByRole('button',{name:'Open tools',exact:true}).click();
    await page.getByRole('tab',{name:'Terminal 1',exact:true}).waitFor();
    assert.equal(await ensureCount(),1);
    const request=await page.evaluate(()=>(window as any).calls.find((call:any)=>call.method==='terminals.ensure').params);
    assert.notEqual(request.id,'old-terminal');assert.equal(request.node_id,'local');assert.equal(request.input,undefined);
    assert.equal(await page.getByRole('tab',{name:/Terminal 7/}).count(),0);
    await page.getByRole('button',{name:'Hide tools',exact:true}).click();await page.getByRole('button',{name:'Open tools',exact:true}).click();
    await page.getByRole('button',{name:'Remount',exact:true}).click();await page.getByRole('button',{name:'Remount',exact:true}).click();
    await page.getByRole('tab',{name:'Terminal 1',exact:true}).waitFor();assert.equal(await ensureCount(),1);
    assert.equal(await page.evaluate(()=>(window as any).sockets.some((socket:any)=>socket.url.includes('old-terminal'))),false);
  }
  for(const scenario of ['remote','exit','closed','failed','mixed-stop','dismissed-last']){
    await page.goto(url+'/?case='+scenario);await page.getByRole('button',{name:'Open tools',exact:true}).click();
    await page.waitForFunction(()=>(window as any).calls.filter((call:any)=>call.method==='terminals.list').length>0);
    await page.waitForTimeout(120);
    assert.equal(await ensureCount(),0);assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.method==='terminals.create').length),0);
    assert.equal(await page.evaluate(()=>(window as any).sockets.length),0);
    if(scenario==='remote'){
      await page.getByRole('button',{name:'重新打开终端',exact:true}).click();
      await page.getByRole('tab',{name:'Terminal 1',exact:true}).waitFor();
      assert.equal(await ensureCount(),1);
      assert.equal(await page.evaluate(()=>(window as any).calls.find((call:any)=>call.method==='terminals.ensure').params.node_id),'remote');
    }
  }
  assert.deepEqual(errors,[]);
});
