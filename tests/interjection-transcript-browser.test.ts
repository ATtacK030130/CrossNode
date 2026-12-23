import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('DSH submitted and consumed positions keep one user bubble stable through streamed tables, completion and refresh', { timeout: 30000 }, async t => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { contents: `
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{InterleavedReply}from ${JSON.stringify(src + '/ui-interleaved-reply.tsx')};
    import{ConversationInterjections}from ${JSON.stringify(src + '/ui-conversation-interjections.tsx')};
    import{ChatMessage,AssistantActions}from ${JSON.stringify(src + '/ui-conversation.tsx')};
    import{replyTimelineParts}from ${JSON.stringify(src + '/lib-interjection-transcript.ts')};
    import ${JSON.stringify(src + '/styles.css')};
    import ${JSON.stringify(src + '/styles-theme.css')};
    import ${JSON.stringify(src + '/styles-chat.css')};
    import ${JSON.stringify(src + '/styles-redesign.css')};
    const table='| Shot | Description |\\n| --- | --- |\\n'+Array.from({length:60},(_,i)=>'| '+(i+1)+' | Frame '+(i+1)+' |').join('\\n');
    const item={id:'input',conversation_id:'chat',branch_id:'branch',target_session_id:'turn',delivered_session_id:'turn',
      native_message_id:'native-input',status:'accepted',delivery:'current_turn',text:'Use a light interface.',attachments:[],
      created_at:'2026-11-02T01:00:00Z',updated_at:'2026-11-02T01:00:01Z',error:null};
    function Fixture(){const retraction=location.search==='?retraction=1';const submission=retraction||location.search==='?submission=1';
      const storageKey=retraction?'retraction-stage':submission?'submission-stage':'read-stage';
      const[stage,setStage]=useState(Number(localStorage.getItem(storageKey)||0));
      const complete=stage>=2;const answer=complete?'Light interface confirmed.':'Light interface';
      const offset=table.indexOf('| 8 |')+9;
      const body=submission&&stage===0?table.slice(0,offset):table;
      const shown=submission?{...item,status:stage===0?'dispatching':'accepted',delivery:stage===0?null:'current_turn',
        display_anchor:{session_id:'turn',message_id:'dsh:8:3',offset,event_sequence:4,
          previous:retraction?[{message_id:'checkpoint',offset:16}]:[]}}:item;
      const advance=value=>{localStorage.setItem(storageKey,String(value));setStage(value)};
      const output={version:1,status:complete?'completed':'streaming',truncated:false,final_message_id:complete?'dsh:8:5':null,
        messages:[...(retraction?[{id:'checkpoint',text:'Earlier progress',channel:'progress',status:'complete',basis:'sequence'}]:[]),
          ...(!(retraction&&stage===3)?[{id:'dsh:8:3',text:body,channel:'progress',status:submission&&stage===0?'streaming':'complete',basis:'sequence',event_sequence:retraction?undefined:2}]:[]),
          ...(!submission||stage>=2?[{id:'dsh:8:5',text:answer,channel:complete?'answer':'unclassified',status:complete?'complete':'streaming',basis:'sequence',event_sequence:retraction?undefined:12}]:[])],
        input_anchors:!submission||stage>=2?[{id:'native-input',message_id:'dsh:8:3',offset:table.length,event_sequence:8}]:[]};
      const parts=replyTimelineParts({text:body+answer,output,anchors:[{id:'native-input',offset:0}],items:[shown],sessionId:'turn'});
      return <><button onClick={()=>advance(1)}>Continue output</button><button onClick={()=>advance(2)}>Complete</button><button onClick={()=>advance(3)}>Retract attempt</button>
        <main className='chat-page'><InterleavedReply projectId='project' parts={parts} execution={{provider:'dsh',sessionId:'turn',live:!complete}} element={<ChatMessage role='assistant' text={table+answer}
          assistantOutput={output} agentName='DSH' pending={!complete} streaming={!complete} hideHeader
          footer={complete?<AssistantActions text={table+answer}/>:undefined}/>}
          renderInput={entry=><ConversationInterjections items={[entry]} projectId='project' onCancel={()=>{}} onResume={()=>{}} onReload={()=>{}}/>}/></main></>;
    }createRoot(document.getElementById('root')).render(<Fixture/>);`, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((request, response) => {
    if (request.url === '/app.js') {
      response.setHeader('Content-Type', 'text/javascript');
      response.end(js);
    } else if (request.url === '/app.css') {
      response.setHeader('Content-Type', 'text/css');
      response.end(css);
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { (window as any).__copied = text; },
    } });
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const toolEvents = [
    { sequence: 3, kind: 'native.event', payload: { native: { method: 'session.event', params: { event: {
      type: 'tool/call', data: { callId: 'read', name: 'files_read', arguments: { paths: ['layout.ts'] } },
    } } } } },
    { sequence: 4, kind: 'native.event', payload: { native: { method: 'session.event', params: { event: {
      type: 'tool/result', data: { message: { toolCallId: 'read', isError: true, content: [{ type: 'text', text: 'Recorded read error' }] } },
    } } } } },
  ];
  await page.route('**/rpc', async route => {
    const { request_id, params } = route.request().postDataJSON();
    await route.fulfill({ json: { request_id, api_version: '1', ok: true, data: toolEvents.filter(event => event.sequence > params.after) } });
  });
  await page.route('**/session-events?*', route => route.fulfill({ contentType: 'text/event-stream', body: '' }));
  const assertTimeline = async () => {
    await page.locator('main .msg-user').waitFor();
    await page.locator('main tbody tr').last().waitFor();
    assert.equal(await page.locator('main .msg-user').count(), 1);
    assert.equal(await page.locator('main tbody tr').count(), 60, 'table rows remain intact and appear only once');
    assert.equal(await page.locator('main .msg-user-bubble').innerText(), 'Use a light interface.');
    assert.deepEqual(await page.locator('main').evaluate(root => {
      const before = root.querySelector('[data-message-id="dsh:8:3"]')!;
      const input = root.querySelector('.msg-user')!;
      const after = root.querySelector('[data-message-id="dsh:8:5"]')!;
      return { before: !!(before.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING),
        after: !!(input.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) };
    }), { before: true, after: true });
  };
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await assertTimeline();
  // One finished call is its own row (no group heading); it starts closed and marks the failure.
  // The only heading is the live row at the foot of the running turn.
  const steps = page.locator('main .turn-steps .step-line');
  await steps.waitFor();
  assert.equal(await page.locator('main .turn-steps:not([data-live]) .steps-head').count(), 0);
  assert.equal(await page.locator('main .turn-steps[data-live="1"] .steps-head').count(), 1);
  assert.equal(await steps.getAttribute('aria-expanded'), 'false', 'tools start collapsed during execution');
  assert.equal(await page.locator('main .step').getAttribute('data-status'), 'failed');
  assert.equal(await page.locator('main .assistant-process, main .step-detail').count(), 0);
  assert.equal(await steps.evaluate(heading => {
    const preceding = heading.closest('.turn-steps')?.previousElementSibling;
    return !!preceding?.querySelector('[data-message-id="dsh:8:3"]');
  }), true, 'tool summary follows the visible progress');
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await steps.press('Enter');
  assert.equal(await steps.evaluate(heading => getComputedStyle(heading).outlineStyle), 'solid');
  await page.getByText('Recorded read error', { exact: true }).waitFor();
  assert.equal(await page.locator('main .step-detail').evaluate(body => body.getBoundingClientRect().right <= innerWidth), true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
  const answer = page.getByText('Light interface confirmed.', { exact: true });
  await answer.hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('main .msg-agent-actions')!).opacity === '1');
  await assertTimeline();
  assert.equal(await steps.getAttribute('aria-expanded'), 'true', 'completion preserves the user’s expansion');
  await steps.click();
  await page.reload();
  await page.getByText('Light interface confirmed.', { exact: true }).waitFor();
  await assertTimeline();
  assert.equal(await steps.getAttribute('aria-expanded'), 'false', 'history reopens with steps collapsed');
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port + '?submission=1');
  // Delivery is told by the text colour and the always-reserved time line, never by an extra row.
  const time = page.locator('main .conversation-interjection .msg-time');
  await time.filter({ hasText: '正在送达' }).waitFor({ state: 'attached' });
  const bubble = () => page.locator('main .conversation-interjection').evaluate(node => ({
    height: node.getBoundingClientRect().height,
    color: getComputedStyle(node.querySelector('.msg-user-bubble')!).color,
    rows: node.querySelectorAll('.conversation-interjection-state').length,
  }));
  const sending = await bubble();
  assert.equal(sending.rows, 0);
  const assertSubmission = async (rows: number) => {
    await page.waitForFunction(expected => document.querySelectorAll('main tbody tr').length === expected, rows);
    assert.equal(await page.locator('main .msg-user').count(), 1);
    assert.equal(await page.locator('main table').count(), 2, 'the growing table continues with its own header');
    assert.equal(await page.locator('main table').first().locator('tbody tr').count(), 7, 'the bubble stays after the submitted complete row');
    assert.equal(await page.locator('main tbody tr').count(), rows, 'every generated row appears exactly once');
    assert.deepEqual(await page.locator('main').evaluate(root => {
      const tables = root.querySelectorAll('table'), input = root.querySelector('.msg-user')!;
      return { before: !!(tables[0].compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING),
        after: !!(input.compareDocumentPosition(tables[1]) & Node.DOCUMENT_POSITION_FOLLOWING) };
    }), { before: true, after: true });
  };
  await assertSubmission(8);
  await page.getByRole('button', { name: 'Continue output', exact: true }).click();
  await time.filter({ hasText: '已送入当前回合' }).waitFor({ state: 'attached' });
  for (let sample = 0; sample < 6; sample += 1) {
    const current = await bubble();
    assert.equal(current.height, sending.height, 'delivery never changes the height of the message');
    assert.equal(current.rows, 0);
    await page.waitForTimeout(100);
  }
  assert.notEqual((await bubble()).color, sending.color, 'the text turns from gray to normal once read');
  await assertSubmission(60);
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
  await page.getByText('Light interface confirmed.', { exact: true }).waitFor();
  await assertSubmission(60);
  const assertOriginalCopy = async () => {
    const copy = page.locator('main').getByRole('button', { name: '复制', exact: true });
    assert.equal(await copy.count(), 1, 'only the original reply footer supplies copy');
    await copy.click();
    const original = '| Shot | Description |\n| --- | --- |\n' +
      Array.from({ length: 60 }, (_, index) => '| ' + (index + 1) + ' | Frame ' + (index + 1) + ' |').join('\n') + 'Light interface confirmed.';
    assert.equal(await page.evaluate(() => (window as any).__copied), original,
      'copy contains the exact original full reply, with no display-only continuation header');
  };
  await assertOriginalCopy();
  await page.reload();
  await page.getByText('Light interface confirmed.', { exact: true }).waitFor();
  await assertSubmission(60);
  await assertOriginalCopy();
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port + '?retraction=1');
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
  await page.getByText('Light interface confirmed.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Retract attempt', exact: true }).click();
  const assertRetracted = async () => {
    await page.locator('main [data-message-id="checkpoint"]').waitFor({ state: 'attached' });
    assert.equal(await page.locator('main .msg-user').count(), 1);
    assert.equal(await page.locator('main [data-message-id="dsh:8:3"]').count(), 0);
    assert.deepEqual(await page.locator('main').evaluate(root => {
      const before=root.querySelector('[data-message-id="checkpoint"]')!, input=root.querySelector('.msg-user')!,
        after=root.querySelector('[data-message-id="dsh:8:5"]')!;
      return { before: !!(before.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING),
        after: !!(input.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) };
    }), { before: true, after: true });
  };
  await assertRetracted();
  await page.reload();
  await assertRetracted();
  assert.deepEqual(errors, []);
});
