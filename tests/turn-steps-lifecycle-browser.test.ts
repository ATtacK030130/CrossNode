import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('finished historical steps stop polling after catch-up while failed reads can retry', { timeout: 30000 }, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import{TurnSteps}from ${JSON.stringify(source + '/ui-steps.tsx')};
    window.polls=new Map();window.visibilityListeners=new Set();window.requests=[];let nextPoll=100000,failed=false;
    const interval=window.setInterval.bind(window),clear=window.clearInterval.bind(window);
    window.setInterval=(callback,delay,...args)=>{if(delay!==5000)return interval(callback,delay,...args);const id=++nextPoll;window.polls.set(id,callback);return id;};
    window.clearInterval=id=>{if(!window.polls.delete(id))clear(id);};
    const add=document.addEventListener.bind(document),remove=document.removeEventListener.bind(document);
    document.addEventListener=(name,listener,...args)=>{if(name==='visibilitychange')window.visibilityListeners.add(listener);return add(name,listener,...args);};
    document.removeEventListener=(name,listener,...args)=>{if(name==='visibilitychange')window.visibilityListeners.delete(listener);return remove(name,listener,...args);};
    window.IntersectionObserver=class{constructor(callback){this.callback=callback;}observe(){this.callback([{isIntersecting:true}]);}disconnect(){}};
    window.fetch=async(url,init={})=>{
      const request=JSON.parse(init.body);window.requests.push(request.params);
      const {session_id,after}=request.params;let data=[];
      if(request.method==='sessions.events'){
        if(after===0)data=[{sequence:1,kind:'session.event',payload:{native:{type:'assistant',message:{content:[{type:'tool_use',id:'call',name:'files_read',input:{paths:[session_id+'.ts']}}]}}}}];
        else if(after===1){
          if(session_id==='turn-39'&&!failed){failed=true;throw new Error('Temporary read failure');}
          data=[{sequence:2,kind:'host.tool_result',payload:{tool:'files_read',input:{paths:[session_id+'.ts']},result:{data:{text:'receipt-final'}}}}];
        }
      }
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data}),{headers:{'Content-Type':'application/json'}});
    };
    const root=createRoot(document.getElementById('root'));window.unmount=()=>root.unmount();
    root.render(<>{Array.from({length:40},(_,i)=><section key={i} id={'turn-'+i}><TurnSteps projectId='project' provider='claude' sessionId={'turn-'+i} live={false}/></section>)}</>);
  ` }, bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/app.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/app.js' ? bundle.outputFiles[0].contents : '<div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.getByText(/TRANSPORT_UNKNOWN ·/).waitFor().catch(async error => {
    console.error({errors, body: await page.locator('body').innerText(), requests: await page.evaluate(() => (window as any).requests)});
    throw error;
  });
  const pending = await page.evaluate(() => ({ polls: (window as any).polls.size, listeners: (window as any).visibilityListeners.size }));
  t.diagnostic(JSON.stringify(pending));
  assert.deepEqual(pending, { polls: 1, listeners: 1 }, 'only the failed catch-up needs a retry timer');
  await page.evaluate(() => { for (const poll of (window as any).polls.values()) poll(); });
  // A finished turn of one call shows that call as its own row, with no group heading.
  await page.locator('#turn-39 .step[data-status="ok"]').waitFor();
  assert.equal(await page.locator('#turn-39 .steps-head').count(), 0);
  assert.deepEqual(await page.evaluate(() => ({ polls: (window as any).polls.size, listeners: (window as any).visibilityListeners.size })),
    { polls: 0, listeners: 0 }, 'completed historical turns retain no polling timers or visibility listeners');
  assert.equal(await page.locator('#turn-39 .step[data-status="ok"]').count(), 1, 'the final catch-up receipt is preserved');
  await page.locator('#turn-39 .step-line').click();
  assert.match(await page.locator('#turn-39').innerText(), /receipt-final/);
  const reads = await page.evaluate(() => (window as any).requests.length);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await page.evaluate(() => (window as any).requests.length), reads);
  await page.evaluate(() => (window as any).unmount());
  assert.deepEqual(errors, []);
});
