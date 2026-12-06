import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

// Streaming events only change the newest turn. The detail must re-read that one turn,
// keep every other row object (so their timeline/markdown is not rebuilt), and read the
// full page again only when the turn finishes.
test('streaming deltas re-read only the newest turn and keep the rest of the transcript', { timeout: 45000 }, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from'react';import{createRoot}from'react-dom/client';
    import{ConversationDetail}from ${JSON.stringify(source + '/view-sessions.tsx')};
    window.timelineCalls=0;window.reads=[];window.streams=[];let sequence=0;
    const time='2026-11-03T00:00:00.000Z';
    const profile={id:'agent',name:'Test Agent',provider:'claude',revision:1,node_id:'local',archived_at:null,model:'synthetic'};
    const settings={work_mode:'default',authorization:{modes:['read'],command_profiles:[],browser_ids:[],visual_origins:[],artifact_ids:[],approval_tools:[],ttl_seconds:3600},disabled_extension_ids:[],timeout_ms:null,auto_renew_grant:true,idle_warning_ms:900000};
    const makeTurn=(id,text,status)=>{const running=status==='running';return {id,session_id:id,conversation_id:'chat',text:'User task '+id,assistant_text:text,
      attachments:[],input_anchors:[],status,created_at:time,updated_at:time,kind:'message',context_reset:false,error:null,output_truncated:false,
      timing:{accepted_at:time,started_at:time,finished_at:running?null:time,response_completed_at:running?null:time,cleanup_pending:false,elapsed_ms:1000},
      session:{id,project_id:'project',provider:'claude',status,native_session_id:'native',created_at:time,updated_at:time,result:{},agent_profile:{profile_id:'agent'},runtime:{}},
      assistant_output:{version:1,messages:[{id:id+'-message',text,channel:'answer',status:running?'streaming':'complete',basis:'protocol'}],final_message_id:id+'-message',status:running?'streaming':'completed',truncated:false}};};
    window.makeTurn=makeTurn;
    window.turnHistory=[...Array.from({length:30},(_,i)=>makeTurn('turn-'+i,'Final answer '+i,'succeeded')),makeTurn('S','Streaming part 0','running')];
    window.active='S';
    const chat=()=>({id:'chat',project_id:'project',agent_profile_id:'agent',agent_profile:profile,expected_profile_revision:1,title:'Streaming',title_source:'manual',revision:1,
      runtime_options:{},settings,created_at:time,updated_at:time,turn_count:window.turnHistory.length,last_session_id:'S',active_session_id:window.active,
      status:window.active?'running':'idle',cleanup_pending:false,unread:false,attention:'none',archived:false,deleted:false,forked:false,native_fork_pending:false,branch_id:null,branch_count:0});
    window.fetch=async(url,init={})=>{
      if(String(url).includes('/session-events?')){
        let controller;const body=new ReadableStream({start(c){controller=c;}});const sessionId=new URL(String(url),location.origin).searchParams.get('session_id');
        window.streams.push({sessionId,emit:(kind)=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({sequence:++sequence,session_id:sessionId,kind,payload:{}})+'\\n\\n'))});
        init.signal?.addEventListener('abort',()=>{try{controller.close()}catch{}});
        return new Response(body,{headers:{'Content-Type':'text/event-stream'}});
      }
      const request=JSON.parse(init.body);let data=[];
      if(request.method==='conversations.get')data=chat();
      else if(request.method==='conversations.messages'){const limit=request.params?.limit??100;window.reads.push(limit);data=structuredClone(window.turnHistory.slice(-limit));}
      else if(request.method==='conversations.changes_summary')data={files:[],files_count:0,additions:0,deletions:0};
      else if(request.method==='agent_profiles.controls')data={provider:'claude',permissions:[],functions:{compact:{supported:false},plan:{supported:false},goal:{supported:false}}};
      else if(request.method==='system.capabilities')data={features:{}};
      else if(request.method==='agents.models'||request.method==='agent_profiles.models')data={models:[]};
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data}),{headers:{'Content-Type':'application/json'}});
    };
    const project={id:'project',name:'Fixture',root:'C:/synthetic',open:true};
    window.appState={projectTick:0,systemTick:0,go:()=>{},project,projects:[],route:{project:'project',view:'sessions',item:'chat'}};
    createRoot(document.getElementById('root')).render(<ConversationDetail project={project} conversationId='chat' managementTick={0} onChanged={()=>{}} listToggle={null}/>);
  ` }, plugins: [{ name: 'streaming-tail-fixture', setup(b) {
    b.onLoad({ filter: /(?:view-sessions|ConversationDetail)\.tsx$/ }, async args => ({ contents: (await fs.readFile(args.path, 'utf8'))
      .replaceAll('replyTimelineParts({', '(window.timelineCalls++, replyTimelineParts)({'), loader: 'tsx', resolveDir: path.dirname(args.path) }));
    b.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useApp=()=>window.appState;export const Beacon=()=>null;', loader: 'js' }));
    b.onResolve({ filter: /ui-dashboard\.tsx$/ }, () => ({ path: 'dashboard', namespace: 'fixture-chrome' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture-chrome' }, () => ({ contents: 'export const SessionDashboard=()=>null;', loader: 'js' }));
  } }], bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))?.contents ?? bundle.outputFiles[0].contents;
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/app.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/app.js' ? js : '<div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const page = await browser.newPage(); page.setDefaultTimeout(5000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.getByText('Final answer 29', { exact: true }).waitFor().catch(async error => {
    console.error({ errors, body: (await page.locator('body').innerText()).slice(-2500), reads: await page.evaluate(() => (window as any).reads) });
    throw error;
  });
  await page.getByText('Streaming part 0', { exact: true }).waitFor();
  await page.waitForFunction(() => (window as any).streams.some((s: any) => s.sessionId === 'S'));
  // Let the initial reads settle before measuring.
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => ({ reads: (window as any).reads.length, timeline: (window as any).timelineCalls }));
  for (let i = 1; i <= 5; i++) {
    await page.evaluate((n) => {
      const w = window as any;
      w.turnHistory[w.turnHistory.length - 1] = w.makeTurn('S', 'Streaming part ' + n, 'running');
      w.streams.filter((s: any) => s.sessionId === 'S').forEach((s: any) => s.emit('message.delta'));
    }, i);
    await page.getByText('Streaming part ' + i, { exact: true }).waitFor().catch(async error => {
      console.error({ errors, hidden: await page.evaluate(() => document.visibilityState), tail: (await page.locator('body').innerText()).replace(/\s+/g,' ').slice(-300), reads: await page.evaluate(() => (window as any).reads), streams: await page.evaluate(() => (window as any).streams.map((s: any) => s.sessionId)) });
      throw error;
    });
  }
  const during = await page.evaluate(() => ({ reads: (window as any).reads, timeline: (window as any).timelineCalls }));
  const streamingReads = during.reads.slice(before.reads);
  const recomputed = during.timeline - before.timeline;
  t.diagnostic(JSON.stringify({ streamingReads, recomputed }));
  assert.ok(streamingReads.length >= 1, 'deltas refreshed the newest turn');
  assert.deepEqual(streamingReads.filter((limit: number) => limit !== 1), [], 'deltas never re-read the whole page');
  assert.ok(recomputed <= streamingReads.length, 'only the newest turn rebuilt its timeline (' + recomputed + ' for ' + streamingReads.length + ' reads)');
  // Earlier turns keep their content.
  await page.getByText('Final answer 0', { exact: true }).waitFor({ state: 'attached' });

  const finishedFrom = during.reads.length;
  await page.evaluate(() => {
    const w = window as any;
    w.turnHistory[w.turnHistory.length - 1] = w.makeTurn('S', 'Streaming finished', 'succeeded');
    w.active = null;
    w.streams.filter((s: any) => s.sessionId === 'S').forEach((s: any) => s.emit('session.succeeded'));
  });
  await page.getByText('Streaming finished', { exact: true }).waitFor();
  const after = await page.evaluate(() => (window as any).reads);
  assert.ok(after.slice(finishedFrom).some((limit: number) => limit > 1), 'the terminal event re-reads the full page');
  assert.deepEqual(errors, []);
});
