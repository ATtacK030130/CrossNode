import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('the queue tray folds shut in one motion with no leftover gap', { timeout: 30000 }, async t => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { contents: `
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{ConversationInterjections,QueueTrayFold}from ${JSON.stringify(src + '/ui-conversation-interjections.tsx')};
    import ${JSON.stringify(src + '/styles.css')};
    import ${JSON.stringify(src + '/styles-theme.css')};
    import ${JSON.stringify(src + '/styles-chat.css')};
    import ${JSON.stringify(src + '/styles-redesign.css')};
    const item={id:'q',conversation_id:'chat',branch_id:'b',target_session_id:'t',delivered_session_id:null,native_message_id:null,
      status:'queued',delivery:'next_turn',text:'Queued',attachments:[],created_at:'2026-11-02T01:00:00Z',updated_at:'2026-11-02T01:00:00Z',error:null};
    function Fixture(){const[open,setOpen]=useState(false);window.setOpen=setOpen;
      return <div className='chat-foot'><div className='chat-column stack'><div className='chat-queue-group'><QueueTrayFold>{open?<div className='chat-queue'>
        <ConversationInterjections compact items={[item]} projectId='p' onCancel={()=>{}} onResume={()=>{}} onReload={()=>{}}/></div>:null}</QueueTrayFold>
        <div className='stack chat-queue-rest'><div id='composer' style={{height:60}}/></div></div></div></div>}
    createRoot(document.getElementById('root')).render(<Fixture/>);`, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('http://fixture.test/', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('http://fixture.test/');
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ type: 'module', content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text });
  await page.locator('#composer').waitFor({ state: 'attached' });
  const height = () => page.locator('.chat-queue-group').evaluate(node => node.getBoundingClientRect().height);
  assert.equal(await height(), 60, 'an empty tray takes no space');
  await page.evaluate(() => (window as any).setOpen(true));
  await page.locator('.interjection-queue-item').waitFor();
  await page.waitForTimeout(300);
  const open = await height();
  assert.ok(open > 100);
  const samples = await page.evaluate(() => new Promise<number[]>(resolve => {
    const group = document.querySelector('.chat-queue-group')!, heights: number[] = [], start = performance.now();
    (window as any).setOpen(false);
    const sample = () => {
      heights.push(group.getBoundingClientRect().height);
      if (performance.now() - start < 500) requestAnimationFrame(sample); else resolve(heights);
    };
    requestAnimationFrame(sample);
  }));
  assert.ok(samples.every((value, index) => !index || value <= samples[index - 1]), 'height only ever decreases');
  assert.ok(samples.some(value => value > 60 && value < open), 'the space eases shut');
  assert.equal(samples.at(-1), 60, 'nothing is left behind');
  // Easing out means the last visible step is small; a leftover gap would show up as a final jump.
  const last = samples.filter(value => value > 60).at(-1)!;
  assert.ok(last - 60 < 6, `final step was ${last - 60}px`);
});
