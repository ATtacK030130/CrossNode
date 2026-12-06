import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('server account header refreshes without sessions, fences late reads and clears signed-out identities', { timeout: 30000 }, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import{useState}from'react';import{createRoot}from'react-dom/client';
    import{ClaudeAccount}from'./packages/workbench/src/ui-claude-account.tsx';
    import'./packages/workbench/src/styles.css';
    window.requests=[];window.reply={status:'available',email:'first@example.invalid',subscription:'pro',auth_method:'claude.ai',observed_at:'2026-11-10T10:00:00Z',stale:false};
    window.invoke=(method,params)=>{window.requests.push({method,params});if(window.hold)return new Promise(r=>window.finish=r);return Promise.resolve(window.reply)};
    function Fixture(){const[id,set]=useState('a');window.change=set;return <div style={{maxWidth:700,margin:8}}><ClaudeAccount key={id} profileId={id}/></div>}
    createRoot(document.getElementById('root')).render(<Fixture/>);
  ` }, plugins: [{ name: 'account-api', setup(b) {
    b.onResolve({ filter: /\.\/lib-api\.ts$/ }, () => ({ path: 'api', namespace: 'account-test' }));
    b.onLoad({ filter: /.*/, namespace: 'account-test' }, () => ({ contents: 'export const read=(...args)=>window.invoke(...args);export const toApiError=e=>e;', loader: 'js' }));
  }}], bundle:true, write:false, outdir:'memory', format:'esm', jsx:'automatic' });
  const server=createServer((req,res)=>{
    if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text);}
    else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.text);}
    else res.end('<html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  const page=await browser.newPage(); const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  await page.getByText('first@example.invalid',{exact:true}).waitFor();
  const refresh=page.getByRole('button',{name:'刷新 Claude 账号'});
  await page.evaluate(()=>{(window as any).reply={...(window as any).reply,email:'second@example.invalid',subscription:'max'};});
  await refresh.focus();await page.keyboard.press('Enter');
  await page.getByText('second@example.invalid',{exact:true}).waitFor();
  assert.equal(await page.locator('.claude-plan').getAttribute('data-tier'),'max');
  await page.locator('.claude-plan[data-sweep="true"]').waitFor();
  assert.equal(await page.locator('.claude-plan-label').textContent(),'Claude Max');
  assert.equal(await page.locator('.claude-plan-star').evaluate(el=>getComputedStyle(el).animationName),'claude-plan-spin');
  assert.equal(await page.locator('.claude-plan-tier').evaluate(el=>getComputedStyle(el).animationName),'claude-plan-sheen');
  await page.waitForFunction(()=>!document.querySelector('.claude-plan[data-sweep]'));
  assert.equal(await page.getByText('first@example.invalid',{exact:true}).count(),0);
  await page.evaluate(()=>{(window as any).reply={...(window as any).reply,status:'unavailable',stale:true};});
  await refresh.click();await page.getByText('未能更新 · 上次读取',{exact:true}).waitFor();
  await page.evaluate(()=>{(window as any).reply={status:'unauthenticated',email:null,subscription:null,stale:false};});
  await refresh.click();await page.getByText('Claude 未登录',{exact:true}).waitFor();
  assert.equal(await page.locator('.claude-plan').count(),0);
  await page.evaluate(()=>{(window as any).hold=true;});await refresh.click();
  await page.evaluate(()=>{(window as any).hold=false;(window as any).reply={status:'available',email:'new@example.invalid',subscription:'ultra'};(window as any).change('b');});
  await page.getByText('new@example.invalid',{exact:true}).waitFor();
  assert.equal(await page.locator('.claude-plan').getAttribute('data-sweep'),null);
  assert.equal(await page.locator('.claude-plan').evaluate(el=>getComputedStyle(el).animationName),'none');
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.locator('.claude-plan').evaluate(el=>getComputedStyle(el).animationName),'none');
  assert.equal(await page.locator('.claude-plan-tier').evaluate(el=>getComputedStyle(el).animationName),'none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  assert.equal(await page.locator('.claude-plan').evaluate(el=>getComputedStyle(el).animationPlayState),'paused');
  assert.equal(await page.locator('.claude-plan-tier').evaluate(el=>getComputedStyle(el).animationPlayState),'paused');
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  assert.equal(await page.locator('.claude-plan').evaluate(el=>getComputedStyle(el).animationPlayState),'running');
  await page.evaluate(()=>{(window as any).finish({status:'available',email:'late@example.invalid',subscription:'pro'});});
  assert.equal(await page.getByText('late@example.invalid',{exact:true}).count(),0);
  await page.evaluate(()=>{(window as any).reply={status:'available',email:'very-long-'.repeat(35)+'@example.invalid',subscription:'Enterprise Custom'};});await refresh.click();
  await page.getByText('Enterprise Custom',{exact:true}).waitFor();
  assert.equal(await page.locator('.claude-plan').getAttribute('data-tier'),'other');
  for(const theme of ['light','dark']){await page.setViewportSize({width:320,height:600});await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
  const calls=await page.evaluate(()=>(window as any).requests);
  assert.ok(calls.every((r:{method:string})=>r.method==='agent_profiles.account'));
  assert.equal(calls[0].params.refresh,false);assert.equal(calls[1].params.refresh,true);
  assert.deepEqual(errors,[]);
});
