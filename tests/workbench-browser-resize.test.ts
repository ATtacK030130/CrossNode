import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { toApiError } from '../packages/workbench/src/lib-api.ts';

test('native bridge errors retain their code and readable message', () => {
  const error = toApiError({ code: 'STALE_BROWSER_VIEW', message: 'This browser mount has been replaced.' });
  assert.equal(error.code, 'STALE_BROWSER_VIEW');
  assert.equal(error.message, 'This browser mount has been replaced.');
  assert.equal(error.uncertain, false);
  assert.equal(toApiError({ code: 'NATIVE_BROWSER_ERROR', message: 'Operation failed.' }, 'request', true).uncertain, true);
  assert.equal(toApiError({ message: 'unstructured' }).code, 'RESPONSE_UNREADABLE');
});

test('dragging the embedded browser keeps its mount and never closes the retired legacy dock',
  { timeout: 45000 }, async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react'; import { createRoot } from 'react-dom/client';
      import { TaskBrowserWorkspace, TaskBrowserHeaderTools } from ${JSON.stringify(src + '/ui-task-browser.tsx')};
      import ${JSON.stringify(src + '/styles.css')};
      import ${JSON.stringify(src + '/styles-theme.css')};
      import ${JSON.stringify(src + '/styles-redesign.css')};
      localStorage.clear();
      window.nativeCalls=[]; window.dockCalls=[]; window.pendingNative=0; window.maxPendingNative=0;
      let attachment=null; const retired=new Set();
      const dock={mode:'closed',target:null,sequence:0,main_width:1600,panel_width:0,gap:12,user_adjusted:false};
      window.crossnodeDesktop={
        getBrowserDock:async()=>dock,
        setBrowserDock:async input=>{
          window.dockCalls.push(input);
          // Model the old shell: even an already-closed legacy dock retired the embedded page.
          if(!input.open&&attachment)retired.add(attachment.mount_id);
          return dock;
        },
        setBrowserView:async input=>{
          window.nativeCalls.push({kind:'set',...input});
          window.maxPendingNative=Math.max(window.maxPendingNative,++window.pendingNative);
          await new Promise(resolve=>setTimeout(resolve,18));window.pendingNative--;
          if(retired.has(input.mount_id))throw {code:'STALE_BROWSER_VIEW',message:'This browser mount has been replaced.'};
          attachment={...input,attachment_epoch:1};
          return attachment;
        },
        releaseBrowserView:async input=>{window.nativeCalls.push({kind:'release',...input});},
        focusBrowserView:async input=>{window.nativeCalls.push({kind:'focus',...input});}
      };
      const state={browser_id:'browser-one',mode:'agent',control_epoch:1,owner_id:null,
        owner_control_mode:null,controller_session_id:null,page_revision:1,viewport_epoch:1,
        width:480,height:600,device_scale_factor:1,title:'Existing native page',url:'https://example.com/',
        streaming:false,watchers:0,closed:false,navigation_mode:'public_web',
        presentation:'native',native_focused:false,owner_lease_expires_at:null,agent_lease_expires_at:null};
      window.streamAttempts=0;
      window.WebSocket=class{constructor(){window.streamAttempts++;throw Error('Unexpected frame socket')}};
      window.fetch=async(url,init)=>{
        if(String(url).includes('browser-stream'))window.streamAttempts++;
        const req=JSON.parse(init.body);
        const data=req.method==='task_browsers.list'?{tabs:[{browser_id:state.browser_id,active:true,
          status:'running',title:state.title,url:state.url,service_id:'',source:'public_web',state}],
          services:[],service_ids:[],auto_open:true,web_enabled:true}:state;
        if(!['task_browsers.list','task_browsers.state'].includes(req.method))throw Error('Unexpected RPC '+req.method);
        return new Response(JSON.stringify({api_version:'1',ok:true,request_id:req.request_id,data}),
          {headers:{'Content-Type':'application/json'}});
      };
      createRoot(document.getElementById('root')).render(<div style={{height:'calc(100vh - 20px)',width:'100%'}}>
        <TaskBrowserWorkspace projectId="project" target={{kind:'conversation',id:'chat'}} initiallyOpen>
          <TaskBrowserHeaderTools/><textarea aria-label="Chat draft"/>
        </TaskBrowserWorkspace></div>);
    ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
      loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
      plugins: [{ name: 'unused-terminal', setup(builder) {
        builder.onLoad({ filter: /ui-terminal\.tsx$/ }, () => ({ contents: 'export function TerminalPane(){return null}', loader: 'tsx' }));
      } }] });
    const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
      else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
      else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.25 });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.getByText('就绪', { exact: true }).waitFor();
    await page.getByLabel('Chat draft').fill('Keep this draft while resizing');
    const mount = await page.evaluate(() => (window as any).nativeCalls.find((call: any) => call.kind === 'set').mount_id);
    const separator = page.getByRole('separator', { name: '调整工具栏宽度' });
    for (const width of [680, 340, 750, 440]) {
      const box = (await separator.boundingBox())!;
      const current = Number(await separator.getAttribute('aria-valuenow'));
      await page.mouse.move(box.x + box.width / 2, box.y + 160);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + current - width, box.y + 160, { steps: 24 });
      await page.mouse.up();
      await page.waitForFunction(() => {
        const latest = (window as any).nativeCalls.filter((call: any) => call.kind === 'set').at(-1);
        const surface = document.querySelector('[data-native-surface]')!.getBoundingClientRect();
        return (window as any).pendingNative === 0 && Math.abs(latest.rect.width - surface.width) < 1;
      });
      assert.equal(await separator.getAttribute('aria-valuenow'), String(width));
      assert.equal(await page.locator('.task-browser-native-note[role="alert"]').count(), 0);
    }
    // Responsive reflow also changes bounds without replacing the native page.
    await page.setViewportSize({ width: 600, height: 800 });
    await page.locator('[data-tool-layout="overlay"]').waitFor();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.locator('[data-tool-layout="split"]').waitFor();
    await page.waitForFunction(() => (window as any).pendingNative === 0);
    await page.getByText('就绪', { exact: true }).waitFor();
    assert.equal(await page.locator('.task-browser-live canvas').count(), 0);
    assert.equal(await page.evaluate(() => (window as any).streamAttempts), 0);
    await page.evaluate(() => document.body.appendChild(document.createElement('dialog')).showModal());
    await page.waitForFunction(() => (window as any).nativeCalls.at(-1)?.visible === false);
    await page.evaluate(() => document.querySelector('dialog')!.close());
    await page.waitForFunction(() => (window as any).nativeCalls.at(-1)?.visible === true);
    const records = await page.evaluate(() => ({ native: (window as any).nativeCalls,
      dock: (window as any).dockCalls, maxPending: (window as any).maxPendingNative }));
    assert.equal(records.dock.length, 0, 'An already-closed legacy dock never receives a destructive close.');
    assert.ok(records.native.filter((call: any) => call.kind === 'set').length > 5);
    assert.equal(records.maxPending, 1, 'Native bounds updates remain serialized during rapid dragging.');
    assert.ok(records.native.every((call: any) => call.mount_id === mount), 'Dragging/reflow keep the same attachment.');
    assert.equal(records.native.some((call: any) => call.kind === 'release'), false);
    assert.equal(await page.getByLabel('Chat draft').inputValue(), 'Keep this draft while resizing');
    assert.deepEqual(errors, []);
  });
