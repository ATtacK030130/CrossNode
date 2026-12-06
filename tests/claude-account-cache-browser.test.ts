import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('account snapshots survive conversation remounts and update only from background events or manual refresh', { timeout: 45000 }, async t => {
  const browser = await testBrowser(t);if (!browser) return;
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import{useState}from'react';import{createRoot}from'react-dom/client';
    import{ClaudeAccount}from'./packages/workbench/src/ui-claude-account.tsx';
    import{handleClaudeAccountEvent}from'./packages/workbench/src/lib-claude-account-cache.ts';
    import'./packages/workbench/src/styles.css';import'./packages/workbench/src/styles-theme.css';
    window.requests=[];window.spins=0;window.changes=[];
    window.reply={status:'available',email:'first@example.invalid',subscription:'pro',auth_method:'claude.ai',observed_at:'2026-11-11T10:00:00Z',checked_at:'2026-11-11T10:00:00Z',stale:false,scope_key:'shared'};
    window.invoke=(method,params)=>{window.requests.push({method,params});if(window.denied)return Promise.reject({httpStatus:window.denied});if(window.hold){window.hold=false;return new Promise(r=>window.finish=r);}return Promise.resolve(structuredClone(window.reply));};
    window.updated=(scope='shared',ids=['a','b'])=>handleClaudeAccountEvent({kind:'agent_account.updated',payload:{scope_key:scope,node_id:'fixture',profile_ids:ids}});
    function Fixture(){const[id,set]=useState('a'),[chat,switchChat]=useState(0);window.profile=set;window.conversation=switchChat;return <section data-conversation={chat}><ClaudeAccount key={id+':'+chat} profileId={id}/></section>;}
    const root=document.getElementById('root');
    new MutationObserver(records=>{window.changes.push(root.textContent);for(const r of records)if(r.type==='attributes'&&r.attributeName==='data-sweep'&&r.target.dataset.sweep==='true')window.spins++;}).observe(root,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['data-sweep']});
    createRoot(root).render(<Fixture/>);
  ` }, plugins: [{ name:'account-snapshot-api', setup(b) {
    b.onResolve({filter:/\.\/lib-api\.ts$/},()=>({path:'api',namespace:'account-test'}));
    b.onLoad({filter:/.*/,namespace:'account-test'},()=>({contents:'export const read=(...args)=>window.invoke(...args);',loader:'js'}));
  }}], bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic' });
  const server=createServer((req,res)=>{
    if(req.url==='/app.js')res.writeHead(200,{'Content-Type':'text/javascript'}).end(bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text);
    else if(req.url==='/app.css')res.writeHead(200,{'Content-Type':'text/css'}).end(bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.text);
    else res.end('<html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root" style="max-width:760px;margin:30px"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  await page.getByText('first@example.invalid',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).requests.length),1);
  await page.evaluate(()=>{(window as any).changes=[];});
  for(let chat=1;chat<=4;chat++){
    await page.evaluate(chat=>(window as any).conversation(chat),chat);
    await page.locator('section[data-conversation="'+chat+'"]').waitFor();
    assert.equal(await page.getByText('first@example.invalid',{exact:true}).count(),1);
  }
  assert.equal(await page.evaluate(()=>(window as any).requests.length),1,'changing conversations reuses the same account snapshot');
  assert.equal(await page.evaluate(()=>(window as any).changes.some((text:string)=>text.includes('正在读取账号'))),false);
  await page.evaluate(()=>{(window as any).reply.checked_at='2026-11-11T11:00:00Z';(window as any).reply.observed_at='2026-11-11T11:00:00Z';(window as any).updated();});
  await page.waitForFunction(()=>(window as any).requests.length===2&&!document.querySelector('button[aria-busy="true"]'));
  assert.equal(await page.evaluate(()=>(window as any).spins),0,'unchanged background readings do not animate');
  await page.evaluate(()=>{Object.assign((window as any).reply,{email:'second@example.invalid',subscription:'max',checked_at:'2026-11-11T12:00:00Z'});(window as any).updated();});
  await page.getByText('second@example.invalid',{exact:true}).waitFor();
  await page.waitForFunction(()=>(window as any).spins===1);
  await page.waitForFunction(()=>!document.querySelector('.claude-plan[data-sweep]'));
  await page.evaluate(()=>(window as any).profile('b'));
  await page.waitForFunction(()=>(window as any).requests.length===4&&!document.querySelector('button[aria-busy="true"]'));
  await page.evaluate(()=>(window as any).profile('a'));
  await page.getByText('second@example.invalid',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).requests.length),4);
  const refresh=page.getByRole('button',{name:'刷新 Claude 账号'});
  for(const status of [401,403]){
    await page.evaluate(status=>(window as any).denied=status,status);await refresh.click();
    await page.waitForFunction(()=>!document.querySelector('button[aria-busy="true"]'));
    assert.equal(await page.getByText('second@example.invalid',{exact:true}).count(),0);
    assert.equal(await page.locator('.claude-plan').count(),0);
    await page.evaluate(()=>{(window as any).denied=0;});await refresh.click();
    await page.getByText('second@example.invalid',{exact:true}).waitFor();
  }
  await page.evaluate(()=>{(window as any).hold=true;});await refresh.click();
  await page.waitForFunction(()=>typeof (window as any).finish==='function');
  await page.evaluate(()=>{Object.assign((window as any).reply,{email:'new-source@example.invalid',subscription:'ultra',scope_key:'different',checked_at:'2026-11-11T13:00:00Z'});(window as any).updated('different',['a']);});
  await page.getByText('new-source@example.invalid',{exact:true}).waitFor();
  await page.evaluate(()=>(window as any).finish({...(window as any).reply,email:'late-old-source@example.invalid',scope_key:'shared'}));
  await page.waitForFunction(()=>!document.querySelector('button[aria-busy="true"]'));
  assert.equal(await page.getByText('late-old-source@example.invalid',{exact:true}).count(),0);
  await page.evaluate(()=>{(window as any).reply={status:'unavailable',email:null,subscription:null,auth_method:null,reason:'ACCOUNT_NOT_CHECKED',checked_at:'2026-11-11T13:00:00Z',observed_at:null,stale:false,scope_key:'pending'};(window as any).profile('c');});
  await page.getByText('等待后台读取账号',{exact:true}).waitFor();
  const beforePending=await page.evaluate(()=>(window as any).requests.length);
  await page.evaluate(()=>(window as any).conversation(5));await page.locator('section[data-conversation="5"]').waitFor();
  assert.equal(await page.evaluate(()=>(window as any).requests.length),beforePending,'an empty Host snapshot is not a mount-triggered cloud refresh');
  await page.evaluate(()=>{(window as any).reply={...(window as any).reply,status:'available',email:'background-ready@example.invalid',subscription:'pro',reason:null};(window as any).updated('pending',['c']);});
  await page.getByText('background-ready@example.invalid',{exact:true}).waitFor();
  const calls=await page.evaluate(()=>(window as any).requests);
  assert.ok(calls.every((r:{method:string})=>r.method==='agent_profiles.account'));
  assert.equal(calls.filter((r:{params:{refresh:boolean}})=>r.params.refresh).length,5,'only explicit refresh clicks request cloud collection');
  assert.deepEqual(errors,[]);
});
