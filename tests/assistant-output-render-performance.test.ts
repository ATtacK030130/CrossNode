import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import type { Browser } from 'playwright-core';
import { testBrowser } from './helpers/browser.ts';

async function fixture(browser: Browser) {
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React, {useState, Profiler} from 'react';import{createRoot}from'react-dom/client';
    import{AssistantOutputBody}from ${JSON.stringify(source + '/ui-assistant-output.tsx')};
    const measurements=[];window.measurements=measurements;window.longTasks=[];window.inputPaint=[];window.inputAt=[];window.fullProcessCommit=null;
    new PerformanceObserver(list=>window.longTasks.push(...list.getEntries().map(entry=>entry.duration))).observe({type:'longtask',buffered:true});
    const processText=Array.from({length:12},(_,i)=>'### Finding '+i+'\\n\\n**Evidence**: inspect [module](https://example.com) and file.ts.\\n\\n- First result\\n- Second result\\n\\n').join('');
    const progress=Array.from({length:120},(_,i)=>({id:'progress-'+i,text:'Process item '+i+'\\n\\n'+processText,channel:'progress',status:'complete',basis:'protocol'}));
    const answer={id:'final',text:'Final answer remains visible.',channel:'answer',status:'complete',basis:'protocol'};
    function App(){const[version,setVersion]=useState(0);const[draft,setDraft]=useState('');window.update=()=>setVersion(v=>v+1);
      const output={version:1,status:'completed',final_message_id:'final',truncated:false,messages:[...progress,{...answer,text:answer.text+' '+version}]};
      return <><Profiler id='reply' onRender={(_id,_phase,duration)=>{measurements.push(duration);if(!window.fullProcessCommit&&document.querySelectorAll('.assistant-process-list .assistant-output-part').length===120)window.fullProcessCommit=performance.now();}}>
      <AssistantOutputBody output={output} streaming={false} pendingLabel='Pending'/></Profiler><textarea aria-label='Composer' value={draft} onChange={event=>{setDraft(event.target.value);const start=performance.now();window.inputAt.push(start);requestAnimationFrame(()=>window.inputPaint.push(performance.now()-start));}}/></>}
    createRoot(document.getElementById('root')).render(<App/>);` }, bundle: true, write: false,
    format: 'esm', platform: 'browser', jsx: 'automatic', outdir: 'memory',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const server = createServer((request, response) => {
    if (request.url === '/app.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(js); }
    else { response.setHeader('Content-Type', 'text/html'); response.end('<html><head><style>.assistant-process-list{max-height:500px;overflow:auto}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as {port: number}).port);
  await page.getByText('Final answer remains visible. 0', {exact: true}).waitFor();
  const cdp = await page.context().newCDPSession(page);
  return {page, cdp, errors, close: async () => { await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }); }};
}

test('collapsed assistant process keeps a small DOM and mounts the full history only on demand', { timeout: 60000 }, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const f = await fixture(browser); t.after(f.close);
  const stats = await f.page.evaluate(() => ({ nodes: document.querySelectorAll('*').length,
    hiddenParts: document.querySelectorAll('.assistant-process-list .assistant-output-part').length,
    mount_ms: (window as any).measurements[0] }));
  t.diagnostic(JSON.stringify(stats));
  assert.ok(stats.nodes < 100, 'collapsed process does not instantiate hidden Markdown trees');
  assert.equal(stats.hiddenParts, 0);
  await f.page.locator('summary').click();
  await f.page.locator('.assistant-process-list .assistant-output-part').last().waitFor();
  assert.equal(await f.page.locator('.assistant-process-list .assistant-output-part').count(), 120);
  assert.match(await f.page.locator('.assistant-process-list').innerText(), /Process item 119/);
  await f.page.locator('summary').click();
  await f.page.waitForFunction(() => document.querySelectorAll('.assistant-process-list .assistant-output-part').length === 0);
  await f.page.evaluate(() => (window as any).update());
  await f.page.getByText('Final answer remains visible. 1', {exact: true}).waitFor();
  assert.ok(await f.page.locator('*').count() < 100);
  await f.cdp.send('HeapProfiler.collectGarbage');
  const beforeHeap = (await f.cdp.send('Runtime.getHeapUsage')).usedSize;
  const cycles: Record<string, number>[] = [];
  for (let cycle = 0; cycle < 3; cycle++) {
    await f.page.evaluate(() => { (window as any).measurements.length = 0; (window as any).longTasks.length = 0; });
    await f.page.locator('summary').click();
    await f.page.locator('.assistant-process-list .assistant-output-part').last().waitFor();
    const expandMs = await f.page.evaluate(() => (window as any).measurements[0] as number);
    const scrollFrames = await f.page.locator('.assistant-process-list').evaluate(async list => {
      const deltas: number[] = [];
      await new Promise<void>(resolve => { let count = 0, last = performance.now(); const next = (now: number) => {
        if (count > 0) deltas.push(now - last); last = now;
        list.scrollTop = (list.scrollHeight - list.clientHeight) * count / 30;
        if (++count > 30) resolve(); else requestAnimationFrame(next);
      }; requestAnimationFrame(next); });
      return { max: Math.max(...deltas), median: deltas.sort((a, b) => a - b)[Math.floor(deltas.length / 2)] };
    });
    const expandTaskMax = await f.page.evaluate(() => Math.max(0, ...(window as any).longTasks));
    await f.page.locator('summary').click();
    await f.page.waitForFunction(() => !document.querySelector('.assistant-process-list'));
    await f.page.evaluate(() => { (window as any).inputPaint = []; });
    await f.page.getByRole('textbox', { name: 'Composer' }).pressSequentially('Smooth input ' + cycle);
    await f.page.waitForFunction(() => (window as any).inputPaint.length >= 14);
    const inputPaintMax = await f.page.evaluate(() => Math.max(...(window as any).inputPaint));
    await f.cdp.send('HeapProfiler.collectGarbage');
    cycles.push({ expand_render_ms: expandMs, expand_longtask_max_ms: expandTaskMax, scroll_frame_median_ms: scrollFrames.median, scroll_frame_max_ms: scrollFrames.max,
      input_to_raf_max_ms: inputPaintMax, collapsed_nodes: await f.page.locator('*').count(),
      collapsed_heap_bytes: (await f.cdp.send('Runtime.getHeapUsage')).usedSize });
    assert.ok(cycles[cycle].collapsed_nodes < 100, 'repeated collapse releases every hidden Markdown tree');
  }
  await f.page.getByRole('textbox', { name: 'Composer' }).focus();
  await f.page.evaluate(() => {
    const w = window as any; w.inputAt = []; w.inputPaint = []; w.fullProcessCommit = null;
    document.querySelector('summary')!.click();
  });
  await f.page.keyboard.type('While expanding', { delay: 5 });
  await f.page.locator('.assistant-process-list .assistant-output-part').last().waitFor();
  const duringExpand = await f.page.evaluate(() => {
    const w = window as any; return { input_before_full_mount: w.inputAt[0] < w.fullProcessCommit,
      input_to_raf_max_ms: Math.max(...w.inputPaint) };
  });
  assert.equal(duringExpand.input_before_full_mount, true, 'large process expansion yields to composer input');
  await f.page.locator('summary').click();
  await f.page.waitForFunction(() => !document.querySelector('.assistant-process-list'));
  t.diagnostic(JSON.stringify({ before_heap_bytes: beforeHeap, cycles, during_expansion: duringExpand }));
  assert.deepEqual(f.errors, []);
});
