import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

test('terminal defaults local, acknowledges rendered output, keeps shells across tool switches, and never replays input',{timeout:45000},async t=>{
  const src=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';import{createRoot}from'react-dom/client';
    import{TaskBrowserWorkspace,TaskBrowserHeaderTools}from ${JSON.stringify(src+'/ui-task-browser.tsx')};
    import ${JSON.stringify(src+'/styles.css')};import ${JSON.stringify(src+'/styles-theme.css')};
    import ${JSON.stringify(src+'/styles-redesign.css')};
    const calls=[];window.calls=calls;window.terminals=[];window.sockets=[];window.browserTabs=[];
    window.fetch=async(url,init)=>{const req=JSON.parse(init.body),p=req.params;calls.push(req);let data;
      if(req.method==='task_browsers.list')data={tabs:window.browserTabs,services:[],service_ids:[],auto_open:false,web_enabled:false};
      else if(req.method==='terminals.targets')data={default_node_id:'local',targets:[{node_id:'local',name:'Local',kind:'local',username:'owner',shell:'pwsh',connected:true},{node_id:'remote',name:'Remote server',kind:'remote',username:'ubuntu',shell:'bash',connected:false}]};
      else if(req.method==='terminals.list')data={terminals:window.terminals};
      else if(req.method==='terminals.create'||req.method==='terminals.ensure'){data=window.terminals.find(item=>item.id===p.id)||(req.method==='terminals.ensure'?window.terminals.find(item=>item.node_id===(p.node_id??'local')&&['starting','running'].includes(item.status)):null);if(!data){data={id:p.id,project_id:p.project_id,target:p.target,node_id:p.node_id??'local',name:'Terminal '+(window.terminals.length+1),username:'owner',shell:p.node_id==='remote'?'bash':'pwsh',cwd:'fixture',status:'running',epoch:'epoch-'+p.id,last_seq:0,exit_code:null,created_at:new Date().toISOString(),updated_at:new Date().toISOString()};window.terminals.push(data);}}
      else if(req.method==='terminals.close'){data=window.terminals.find(item=>item.id===p.terminal_id);data.status='exited';data.exit_code=0;}
      else throw Error('Unexpected RPC '+req.method);
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:req.request_id,data}),{status:200,headers:{'Content-Type':'application/json'}});
    };
    class FakeSocket{static OPEN=1;readyState=0;sent=[];autoAck=true;outstanding=new Set;peak=0;onmessage;onclose;onerror;constructor(url){this.url=String(url);window.sockets.push(this);setTimeout(()=>{this.readyState=1;const id=decodeURIComponent(new URL(this.url).pathname.split('/')[4]);const terminal=window.terminals.find(item=>item.id===id);this.receive({type:'ready',attachment_id:'fake',epoch:terminal.epoch,terminal});},0);}send(data){const message=JSON.parse(data);this.sent.push(message);if(message.type==='input'){this.outstanding.add(message.input_seq);this.peak=Math.max(this.peak,this.outstanding.size);if(this.autoAck)setTimeout(()=>{if(this.readyState===1)this.receive({type:'input_ack',epoch:message.epoch,input_seq:message.input_seq});},1);}}close(){if(this.readyState===3)return;this.readyState=3;this.onclose?.({code:1000});}receive(data){if(data.type==='input_ack')this.outstanding.delete(data.input_seq);this.onmessage?.({data:JSON.stringify(data)});}}
    window.WebSocket=FakeSocket;
    createRoot(document.getElementById('root')).render(<div style={{height:650,width:1000}}><TaskBrowserWorkspace projectId="project" target={{kind:'conversation',id:'chat'}}><TaskBrowserHeaderTools/><textarea aria-label="Chat draft"/></TaskBrowserWorkspace></div>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const js=bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.contents,css=bundle.outputFiles.find(file=>file.path.endsWith('.css'))!.contents;
  const server=createServer((req,res)=>{res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'nonce-terminal-fixture'; connect-src 'self'; font-src 'self'; img-src 'self' data:");if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js);}else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css);}else{res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><head><meta name="crossnode-style-nonce" content="terminal-fixture"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');}});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});});
  const page=await browser.newPage({viewport:{width:1280,height:800}});page.setDefaultTimeout(6000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  await page.getByRole('button',{name:'终端',exact:true}).click();
  await page.waitForFunction(()=> (window as any).sockets.length>0 && (window as any).sockets.at(-1).sent.some((message:any)=>message.type==='resize')).catch(async failure=>{throw new Error(JSON.stringify({errors,state:await page.evaluate(()=>({calls:(window as any).calls,text:document.body.innerText,sockets:(window as any).sockets.map((socket:any)=>socket.sent)}))}),{cause:failure});});
  assert.equal(await page.getByLabel('终端运行位置').inputValue(),'local');
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.method==='terminals.ensure').length),1);
  await page.evaluate(()=>{const ws=(window as any).sockets.at(-1),terminal=(window as any).terminals[0];ws.receive({type:'output',epoch:terminal.epoch,seq:7,data:'hello\r\n'});});
  await page.waitForFunction(()=>(window as any).sockets.at(-1).sent.some((message:any)=>message.type==='ack'&&message.seq===7));
  assert.equal(await page.locator('.xterm-helper-textarea').evaluate(el=>el===document.activeElement),true);
  const appearance=await page.locator('.xterm-rows').evaluate(el=>({color:getComputedStyle(el).color,font:getComputedStyle(el).fontFamily}));
  assert.equal(appearance.color,'rgb(230, 227, 221)');
  assert.match(appearance.font,/Cascadia Mono/);
  await page.keyboard.type('echo test');await page.keyboard.press('Enter');
  await page.waitForFunction(()=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='input').map((message:any)=>message.data).join('')==='echo test\r'&&(window as any).sockets.at(-1).outstanding.size===0);
  const inputs=await page.evaluate(()=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='input'));
  assert.equal(inputs.map((message:any)=>message.data).join(''),'echo test\r');
  assert.deepEqual(inputs.map((message:any)=>message.input_seq),inputs.map((_:unknown,index:number)=>index+1));
  const paste='中文😀\u0001\\"'.repeat(6000);
  await page.evaluate(text=>{const dt=new DataTransfer();dt.setData('text/plain',text);document.querySelector('.xterm-helper-textarea')!.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));},paste);
  await page.waitForFunction(expected=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='input').map((message:any)=>message.data).join('')==='echo test\r'+expected&&(window as any).sockets.at(-1).outstanding.size===0,paste);
  const pasted=await page.evaluate(()=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='input'));
  assert.ok(pasted.length>inputs.length+1);
  assert.ok(pasted.every((message:any)=>Buffer.byteLength(JSON.stringify(message),'utf8')<64*1024));
  assert.ok(pasted.every((message:any)=>!/[\uD800-\uDBFF]$/.test(message.data)));
  assert.equal(await page.evaluate(()=>(window as any).sockets.at(-1).peak),1);
  const beforeInterrupt=pasted.length;
  await page.evaluate(()=>{(window as any).sockets.at(-1).autoAck=false;const dt=new DataTransfer();dt.setData('text/plain','a'.repeat(30000));document.querySelector('.xterm-helper-textarea')!.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));});
  await page.keyboard.press('Control+c');
  assert.equal(await page.evaluate(()=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='input').length),beforeInterrupt+1);
  await page.evaluate(()=>{const ws=(window as any).sockets.at(-1),last=ws.sent.filter((message:any)=>message.type==='input').at(-1);ws.receive({type:'input_ack',epoch:last.epoch,input_seq:last.input_seq});});
  assert.equal(await page.evaluate(()=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='input').at(-1).data),'\x03');
  await page.evaluate(()=>{const ws=(window as any).sockets.at(-1),last=ws.sent.filter((message:any)=>message.type==='input').at(-1);ws.receive({type:'input_ack',epoch:last.epoch,input_seq:last.input_seq});ws.autoAck=true;});
  assert.equal(await page.evaluate(()=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='input').length),beforeInterrupt+2);
  await page.getByRole('button',{name:'浏览器',exact:true}).click();
  // Hidden terminals still answer shell protocol requests (e.g. cursor position).
  await page.evaluate(()=>{const ws=(window as any).sockets.at(-1),terminal=(window as any).terminals[0];ws.receive({type:'output',epoch:terminal.epoch,seq:11,data:'\x1b[6n'});});
  await page.waitForFunction(()=>(window as any).sockets.at(-1).sent.some((message:any)=>message.type==='input'&&/\x1b\[\d+;\d+R/.test(message.data)));
  await page.getByRole('button',{name:'终端',exact:true}).click();
  assert.equal(await page.evaluate(()=>(window as any).sockets.length),1);
  // A network interruption reattaches by rendered cursor, without resending input.
  await page.locator('.xterm-helper-textarea').focus();
  await page.evaluate(()=>{const ws=(window as any).sockets.at(-1);ws.autoAck=false;const dt=new DataTransfer();dt.setData('text/plain','b'.repeat(30000));document.querySelector('.xterm-helper-textarea')!.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));ws.close();});
  await page.waitForFunction(()=>(window as any).sockets.length===2&&(window as any).sockets.at(-1).readyState===1);
  assert.equal(await page.evaluate(()=>new URL((window as any).sockets.at(-1).url).searchParams.get('after')),'11');
  assert.equal(await page.evaluate(()=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='input').length),0);
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.method==='terminals.close').length),0);
  await page.evaluate(()=>{
    const ws=(window as any).sockets.at(-1),terminal=(window as any).terminals[0];
    ws.receive({type:'output',epoch:terminal.epoch,seq:12,data:' '});
    ws.receive({type:'output',epoch:terminal.epoch,seq:40000,data:'x'.repeat(32000)});
    terminal.epoch='replacement-epoch';
    ws.receive({type:'ready',attachment_id:'replaced',epoch:terminal.epoch,terminal,gap:true,replay_from:0});
    ws.receive({type:'output',epoch:terminal.epoch,seq:5,data:'new\r\n'});
    ws.receive({type:'state',terminal:{...terminal,id:'foreign-terminal',name:'Wrong terminal'}});
  });
  await page.waitForFunction(()=>(window as any).sockets.at(-1).sent.filter((message:any)=>message.type==='ack').at(-1)?.seq===5);
  assert.equal(await page.getByRole('tab',{name:'Wrong terminal',exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>(window as any).sockets.at(-1).sent.some((message:any)=>message.type==='ack'&&message.seq===40000)),false);
  await page.evaluate(()=>{(window as any).browserTabs=[{browser_id:'new-page',active:true,status:'running',title:'Preview',url:'http://localhost',service_id:'',state:null}];});
  await page.waitForTimeout(2700);
  // The first ready browser hands its result to the owner once; the existing
  // terminal shell survives, and can be selected again without replaying input.
  assert.equal(await page.locator('.task-browser-panel').getAttribute('data-active-tool'),'browser');
  assert.equal(await page.getByRole('button',{name:'浏览器',exact:true}).getAttribute('aria-expanded'),'true');
  await page.getByRole('button',{name:'终端',exact:true}).click();
  await page.getByLabel('终端运行位置').selectOption('remote');
  assert.equal(await page.getByRole('button',{name:'连接并打开终端',exact:true}).isEnabled(),true);
  await page.getByRole('button',{name:'连接并打开终端',exact:true}).click();
  await page.waitForFunction(()=>(window as any).terminals.some((terminal:any)=>terminal.node_id==='remote'));
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.method==='terminals.create').at(-1).params.node_id),'remote');
  assert.deepEqual(errors,[]);
});
