import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

// The native page is a separate window above the workbench: it only looks attached to the panel
// while its bounds follow the panel within a frame. A drag that re-renders the conversation on
// every pointer move starves that update, and the page visibly floats over the chat.
for (const split of [false, true]) test('dragging the tools panel follows the pointer without re-rendering the conversation' +
  (split ? ' in a split workspace' : ''),
  { timeout: 45000 }, async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React, { useState } from 'react'; import { createRoot } from 'react-dom/client';
      import { TaskBrowserWorkspace, useTaskBrowserTools } from ${JSON.stringify(src + '/ui-task-browser.tsx')};
      import ${JSON.stringify(src + '/styles.css')};
      import ${JSON.stringify(src + '/styles-theme.css')};
      import ${JSON.stringify(src + '/styles-redesign.css')};
      import ${JSON.stringify(src + '/styles-split-workspace.css')};
      localStorage.clear();
      window.chatRenders=0; window.prefWrites=0; window.sent=null; window.samples=[]; window.calls=[];
      const write=Storage.prototype.setItem;
      Storage.prototype.setItem=function(...args){window.prefWrites++;return write.apply(this,args);};
      window.crossnodeDesktop={
        getBrowserDock:async()=>({mode:'closed',target:null,sequence:0,main_width:1600,panel_width:0,gap:12,user_adjusted:false}),
        setBrowserDock:async()=>({mode:'closed',target:null,sequence:0,main_width:1600,panel_width:0,gap:12,user_adjusted:false}),
        setBrowserView:async input=>{
          await new Promise(resolve=>setTimeout(resolve,6));
          window.sent=input;window.calls.push(input);
          return {...input,attachment_epoch:1};
        },
        releaseBrowserView:async()=>{}, focusBrowserView:async()=>{},
      };
      const state={browser_id:'browser-one',mode:'agent',control_epoch:1,owner_id:null,
        owner_control_mode:null,controller_session_id:null,page_revision:1,viewport_epoch:1,
        width:480,height:708.6666666666666,device_scale_factor:1.5,title:'Native page',url:'https://example.com/',
        streaming:false,watchers:0,closed:false,navigation_mode:'public_web',
        presentation:'native',native_focused:false,owner_lease_expires_at:null,agent_lease_expires_at:null};
      window.fetch=async(url,init)=>{
        const req=JSON.parse(init.body);
        if(!['task_browsers.list','task_browsers.state'].includes(req.method))throw Error('Unexpected RPC '+req.method);
        const data=req.method==='task_browsers.list'?{tabs:[{browser_id:state.browser_id,active:true,
          status:'running',title:state.title,url:state.url,service_id:'',source:'public_web',state}],
          services:[],service_ids:[],auto_open:true,web_enabled:true}:state;
        return new Response(JSON.stringify({api_version:'1',ok:true,request_id:req.request_id,data}),
          {headers:{'Content-Type':'application/json'}});
      };
      // A long conversation: reading the tools context makes it render with the panel, and that is slow.
      function Chat(){
        useTaskBrowserTools(); window.chatRenders++;
        const end=performance.now()+40; while(performance.now()<end);
        return <textarea aria-label="Chat draft"/>;
      }
      window.watchDrag=()=>{
        window.samples=[];window.watching=true;
        const surface=()=>document.querySelector('[data-native-surface]').getBoundingClientRect();
        const step=()=>{if(!window.watching)return;
          if(window.sent)window.samples.push(Math.abs(window.sent.rect.x-surface().left));requestAnimationFrame(step);};
        requestAnimationFrame(step);
      };
      // The dock contract of SplitWorkspace: a shared host on the right, as wide as the pane reports.
      const bounds={top:0,bottom:20,width:1600,right:1600,callReserve:0,minChatWidth:372};
      function Split(){
        const [host,setHost]=useState(null), [width,setWidth]=useState(0);
        return <div className="split-workspace-shell" data-split="1" style={{display:'flex',height:'100%'}}>
          <div style={{flex:'1 1 0',minWidth:0}}>
            <TaskBrowserWorkspace projectId="project" target={{kind:'conversation',id:'chat'}} initiallyOpen
              dockHostElement={host} dockHostRect={bounds} onDockReservedWidth={setWidth}><Chat/></TaskBrowserWorkspace>
          </div>
          <div ref={setHost} className="split-dock-host" data-open={width?'1':'0'} style={{width,flexBasis:width}}/>
        </div>;
      }
      createRoot(document.getElementById('root')).render(<div style={{height:'calc(100vh - 20px)',width:'100%'}}>
        {${split}?<Split/>:<TaskBrowserWorkspace projectId="project" target={{kind:'conversation',id:'chat'}} initiallyOpen>
          <Chat/>
        </TaskBrowserWorkspace>}</div>);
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
      else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5 });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.getByText('就绪', { exact: true }).waitFor();
    await page.waitForFunction(() => (window as any).sent?.visible === true);
    assert.equal(await page.locator('[data-stream-size]').textContent(), '480×709 · 1.5x');
    await page.waitForTimeout(300);

    const separator = page.getByRole('separator', { name: '调整工具栏宽度' });
    const box = (await separator.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + 160;
    const start = Number(await separator.getAttribute('aria-valuenow'));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(100);
    const before = await page.evaluate(() => {
      (window as any).watchDrag();
      return { renders: (window as any).chatRenders, writes: (window as any).prefWrites };
    });
    // About 1000 CSS px per second, out and back, ending 200 px wider.
    // Like a real hand, the pointer does not wait for the page to catch up.
    const moves: Promise<void>[] = [];
    for (let i = 1; i <= 60; i++) {
      moves.push(page.mouse.move(x - (i <= 40 ? i * 10 : 400 - (i - 40) * 10), y));
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await Promise.all(moves);
    const during = await page.evaluate(() => ({ renders: (window as any).chatRenders, writes: (window as any).prefWrites }));
    await page.waitForTimeout(60);
    const live = await page.evaluate(() => {
      const dock = document.querySelector('.task-browser-dock')!.getBoundingClientRect();
      const space = document.querySelector('[data-tool-layout-space], .split-dock-host')!.getBoundingClientRect();
      return { dock: dock.width, left: dock.left, space: space.left };
    });
    await page.mouse.up();
    const samples = await page.evaluate(() => { (window as any).watching = false; return (window as any).samples as number[]; });
    const sorted = [...samples].sort((a, b) => a - b);
    t.diagnostic(JSON.stringify({ frames: samples.length, renders: during.renders - before.renders,
      writes: during.writes - before.writes, worst_gap: sorted.at(-1), median_gap: sorted[sorted.length >> 1] }));
    assert.equal(live.dock, start + 200, 'The panel follows the pointer before release.');
    assert.equal(live.left, live.space, 'The reserved chat space moves with the panel.');
    // The panel list may poll once while the pointer is down.
    assert.ok(during.renders - before.renders <= 1, 'Pointer moves must not render the conversation.');
    assert.ok(during.writes - before.writes <= 1, 'Pointer moves must not write preferences.');
    await page.waitForFunction((width) => document.querySelector('.task-browser-resizer')!.getAttribute('aria-valuenow') === String(width), start + 200);
    await page.waitForFunction(() => {
      const surface = document.querySelector('[data-native-surface]')!.getBoundingClientRect(), sent = (window as any).sent.rect;
      return Math.abs(sent.x - surface.left) < 1 && Math.abs(sent.width - surface.width) < 1;
    });
    assert.equal(await page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([, value]) => value.includes('"width"'))![1]).width), start + 200);

    // A panel that slides in must not leave the page behind at a half-way position.
    await page.evaluate(() => {
      const dock = document.querySelector<HTMLElement>('.task-browser-dock')!;
      dock.style.transform = 'translateX(300px)';
      dock.getBoundingClientRect();
      (window as any).calls = [];
      dock.style.transition = 'transform 250ms ease-out';
      dock.style.transform = 'translateX(0)';
    });
    await page.waitForFunction(() => (window as any).calls.at(-1)?.visible === true);
    const slide = await page.evaluate(() => {
      const left = document.querySelector('[data-native-surface]')!.getBoundingClientRect().left;
      return (window as any).calls.filter((call: any) => call.visible).map((call: any) => Math.abs(call.rect.x - left));
    });
    assert.ok(slide.every((gap: number) => gap < 1), 'The page only appears once the panel has settled.');
    assert.deepEqual(errors, []);
  });
