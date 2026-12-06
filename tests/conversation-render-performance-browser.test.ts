import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('a long conversation does not reconstruct its transcript for unrelated view updates', { timeout: 45000 }, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React,{useState,Profiler}from'react';import{createRoot}from'react-dom/client';
    import{ConversationDetail}from ${JSON.stringify(source + '/view-sessions.tsx')};
    import ${JSON.stringify(source + '/styles.css')};import ${JSON.stringify(source + '/styles-chat.css')};
    window.timelineCalls=0;window.renders=[];window.inputPaint=[];window.start=performance.now();
    const time='2026-11-03T00:00:00.000Z';
    const profile={id:'agent',name:'Test Agent',provider:'claude',revision:1,node_id:'local',archived_at:null,model:'synthetic'};
    const settings={work_mode:'default',authorization:{modes:['read'],command_profiles:[],browser_ids:[],visual_origins:[],artifact_ids:[],approval_tools:[],ttl_seconds:3600},disabled_extension_ids:[],timeout_ms:null,auto_renew_grant:true,idle_warning_ms:900000};
    const progress=Array.from({length:8},(_,i)=>({id:'progress-'+i,text:('### Finding '+i+'\\n\\n**Evidence** and [reference](https://example.com).\\n\\n- First result\\n- Second result\\n\\n').repeat(6),channel:'progress',status:'complete',basis:'protocol'}));
    const history=Array.from({length:50},(_,index)=>{const id='turn-'+index,text='Final answer '+index+'\\n\\n'+('A readable answer with **evidence** and several paragraphs.\\n\\n').repeat(4);return {id,session_id:id,conversation_id:'chat',text:'User task '+index,assistant_text:text,
      attachments:[],input_anchors:[],status:'succeeded',created_at:time,updated_at:time,kind:'message',context_reset:false,error:null,output_truncated:false,
      timing:{accepted_at:time,started_at:time,finished_at:time,response_completed_at:time,cleanup_pending:false,elapsed_ms:1000},
      session:{id,project_id:'project',provider:'claude',status:'succeeded',native_session_id:'native',created_at:time,updated_at:time,result:{},agent_profile:{profile_id:'agent'},runtime:{}},
      changes_summary:{additions:0,deletions:0,files:[],members:[]},
      assistant_output:{version:1,messages:[...progress,{id:id+'-message',text,channel:'answer',status:'complete',basis:'protocol'}],final_message_id:id+'-message',status:'completed',truncated:false}};});
    const chat={id:'chat',project_id:'project',agent_profile_id:'agent',agent_profile:profile,expected_profile_revision:1,title:'Long conversation',title_source:'manual',revision:1,
      runtime_options:{},settings,created_at:time,updated_at:time,turn_count:history.length,last_session_id:history.at(-1).id,active_session_id:null,
      status:'idle',cleanup_pending:false,unread:false,attention:'none',archived:false,deleted:false,forked:false,native_fork_pending:false,branch_id:null,branch_count:0};
    window.turnChangeRpcCount=0;
    window.fetch=async(url,init={})=>{
      const request=JSON.parse(init.body);let data=[];
      if(request.method==='conversations.get')data=chat;
      else if(request.method==='conversations.messages')data=history;
      else if(request.method==='conversations.changes_summary'){if(request.params?.session_id)window.turnChangeRpcCount++;data={files:[],files_count:0,additions:0,deletions:0,members:[]};}
      else if(request.method==='agent_profiles.controls')data={provider:'claude',permissions:[],functions:{compact:{supported:false},plan:{supported:false},goal:{supported:false}}};
      else if(request.method==='system.capabilities')data={features:{}};
      else if(request.method==='agents.models'||request.method==='agent_profiles.models')data={models:[]};
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data}),{headers:{'Content-Type':'application/json'}});
    };
    const project={id:'project',name:'Fixture',root:'C:/synthetic',open:true};
    window.appState={projectTick:0,systemTick:0,go:()=>{},project,projects:[],route:{project:'project',view:'sessions',item:'chat'}};
    function Fixture(){const[tick,setTick]=useState(0);window.rerender=()=>setTick(n=>n+1);
      return <Profiler id='conversation' onRender={(_id,_phase,duration)=>{window.renders.push(duration);if(!window.ready&&document.querySelectorAll('.msg-agent').length===50)window.ready=performance.now()-window.start;}}>
      <ConversationDetail project={project} conversationId='chat' managementTick={0} onChanged={()=>{}} listToggle={null}/></Profiler>;}
    document.addEventListener('input',()=>{const start=performance.now();requestAnimationFrame(()=>window.inputPaint.push(performance.now()-start));});
    createRoot(document.getElementById('root')).render(<Fixture/>);
  ` }, plugins: [{ name: 'conversation-performance-fixture', setup(b) {
    b.onLoad({ filter: /(?:view-sessions|ConversationDetail)\.tsx$/ }, async args => ({ contents: (await fs.readFile(args.path, 'utf8'))
      .replaceAll('replyTimelineParts({', '(window.timelineCalls++, replyTimelineParts)({'), loader: 'tsx', resolveDir: path.dirname(args.path) }));
    b.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useApp=()=>window.appState;export const Beacon=()=>null;', loader: 'js' }));
    b.onResolve({ filter: /ui-dashboard\.tsx$/ }, () => ({ path: 'dashboard', namespace: 'fixture-chrome' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture-chrome' }, () => ({ contents: 'export const SessionDashboard=()=>null;', loader: 'js' }));
  } }], bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((request, response) => {
    if (request.url === '/app.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(js); }
    else if (request.url === '/app.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); }
    else { response.setHeader('Content-Type', 'text/html'); response.end('<html><head><link rel="stylesheet" href="/app.css"><style>html,body,#root{height:100%;margin:0}.chat-pane{height:100%}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.getByText('Final answer 49', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.msg-agent').length === 50);
  // Opening a long conversation lands at the bottom and stays pinned even if async images/cards
  // grow scrollHeight before queued scroll events fire.
  await page.waitForFunction(() => {
    const log = document.querySelector<HTMLElement>('.chat-log');
    return !!log && log.scrollHeight - log.scrollTop - log.clientHeight <= 2;
  });
  const afterAsyncGrowth = await page.locator('.chat-log').evaluate(async (log) => {
    const column = log.firstElementChild as HTMLElement;
    const asyncCard = document.createElement('div');
    asyncCard.style.height = '900px';
    column.appendChild(asyncCard);
    log.dispatchEvent(new Event('scroll'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const distanceWhilePinned = log.scrollHeight - log.scrollTop - log.clientHeight;
    const jumpWhilePinned = !!document.querySelector('.chat-jump-bottom');
    // A single upward wheel notch (< 80px) detaches immediately and stays detached on further growth.
    log.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, bubbles: true, cancelable: true }));
    log.scrollTop = Math.max(0, log.scrollTop - 60);
    log.dispatchEvent(new Event('scroll'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const savedNotchTop = log.scrollTop;
    const notchCard = document.createElement('div');
    notchCard.style.height = '320px';
    column.appendChild(notchCard);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const topAfterNotchGrowth = log.scrollTop;
    // Scrolling back down to the bottom re-attaches auto-follow.
    log.scrollTop = log.scrollHeight - log.clientHeight;
    log.dispatchEvent(new Event('scroll'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const reattachedCard = document.createElement('div');
    reattachedCard.style.height = '240px';
    column.appendChild(reattachedCard);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const distanceAfterReattach = log.scrollHeight - log.scrollTop - log.clientHeight;
    // Genuine upward user scroll detaches from the bottom and stays detached on further growth.
    log.scrollTop = Math.max(0, log.scrollTop - 600);
    log.dispatchEvent(new Event('scroll'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const savedTop = log.scrollTop;
    const laterCard = document.createElement('div');
    laterCard.style.height = '400px';
    column.appendChild(laterCard);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const topAfterDetachedGrowth = log.scrollTop;
    // Above-viewport growth keeps the visible turn stationary via native scroll anchoring (not pushed down).
    const turnsNodes = [...log.querySelectorAll<HTMLElement>('.chat-turn')];
    const logRect = log.getBoundingClientRect();
    const visibleTurn = turnsNodes.find(node => node.getBoundingClientRect().top >= logRect.top + 20 && node.getBoundingClientRect().top < logRect.bottom - 100);
    const visibleTopBefore = visibleTurn ? visibleTurn.getBoundingClientRect().top : 0;
    const aboveGrowth = document.createElement('div');
    aboveGrowth.style.height = '240px';
    turnsNodes[0].prepend(aboveGrowth);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const visibleTopAfter = visibleTurn ? visibleTurn.getBoundingClientRect().top : 0;
    aboveGrowth.remove();
    asyncCard.remove();
    notchCard.remove();
    reattachedCard.remove();
    laterCard.remove();
    return {
      distanceWhilePinned,
      jumpWhilePinned,
      savedNotchTop,
      topAfterNotchGrowth,
      distanceAfterReattach,
      savedTop,
      topAfterDetachedGrowth,
      anchorDrift: Math.abs(visibleTopAfter - visibleTopBefore),
      turnChangeRpcCount: (window as any).turnChangeRpcCount,
    };
  });
  assert.equal(afterAsyncGrowth.turnChangeRpcCount, 0, 'pre-hydrated turns do not fire N+1 per-turn changes_summary RPCs');
  assert.ok(afterAsyncGrowth.anchorDrift <= 2, `above-viewport growth keeps reading position anchored (drift ${afterAsyncGrowth.anchorDrift}px)`);
  assert.ok(afterAsyncGrowth.distanceWhilePinned <= 2, `stays pinned at bottom after async growth (${afterAsyncGrowth.distanceWhilePinned}px)`);
  assert.equal(afterAsyncGrowth.jumpWhilePinned, false, 'jump-to-bottom button does not falsely appear during async settle');
  assert.equal(Math.round(afterAsyncGrowth.topAfterNotchGrowth), Math.round(afterAsyncGrowth.savedNotchTop), 'single upward wheel notch (< 80px) stays detached on streaming growth');
  assert.ok(afterAsyncGrowth.distanceAfterReattach <= 2, `scrolling down to bottom re-attaches auto-follow (${afterAsyncGrowth.distanceAfterReattach}px)`);
  assert.equal(Math.round(afterAsyncGrowth.topAfterDetachedGrowth), Math.round(afterAsyncGrowth.savedTop), 'detached reader is not yanked back to bottom');
  const initial = await page.evaluate(() => ({ first_content_ms: (window as any).ready, nodes: document.querySelectorAll('*').length,
    render_ms: (window as any).renders, timeline_calls: (window as any).timelineCalls }));
  t.diagnostic(JSON.stringify({ initial }));
  const before = await page.evaluate(() => (window as any).timelineCalls);
  for (let i = 0; i < 3; i++) await page.evaluate(() => new Promise<void>(resolve => {
    (window as any).rerender(); requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  const recomputations = await page.evaluate(() => (window as any).timelineCalls) - before;
  t.diagnostic(JSON.stringify({ unrelated_update_timeline_recomputations: recomputations }));
  assert.equal(recomputations, 0, 'unchanged history, interjections and questions reuse their timeline');
  const scrolling = await page.locator('.chat-log').evaluate(async log => {
    const deltas: number[] = [];
    await new Promise<void>(resolve => { let count = 0, previous = performance.now(); const next = (now: number) => {
      if (count) deltas.push(now - previous); previous = now;
      log.scrollTop = (log.scrollHeight - log.clientHeight) * (1 - count / 40);
      if (++count > 40) resolve(); else requestAnimationFrame(next);
    }; requestAnimationFrame(next); });
    return { frame_median_ms: deltas.sort((a, b) => a - b)[20], frame_max_ms: Math.max(...deltas), scrollable: log.scrollHeight > log.clientHeight };
  });
  assert.equal(scrolling.scrollable, true);
  await page.getByRole('textbox', { name: '消息' }).pressSequentially('Typing in a long conversation');
  await page.waitForFunction(() => (window as any).inputPaint.length >= 29);
  t.diagnostic(JSON.stringify({ scrolling, input_to_raf_max_ms: await page.evaluate(() => Math.max(...(window as any).inputPaint)) }));
  assert.deepEqual(errors, []);
});

