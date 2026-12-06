import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('native slash commands retain complete text and use submission instead of legacy handlers', {timeout:30000},async t=>{
 const browser=await testBrowser(t);if(!browser)return;
 const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
 const built=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`import React from 'react';import{createRoot}from'react-dom/client';import{ChatComposer}from${JSON.stringify(source+'/ui-conversation.tsx')};window.sent=[];window.legacy=[];createRoot(document.getElementById('root')).render(<ChatComposer onSend={async text=>{window.sent.push(text);return true;}} slashCommands={[{name:'plan',description:'Plan',nativeInput:true,preserveArgument:true,run:a=>window.legacy.push(a)},{name:'goal',description:'Goal',nativeInput:a=>!a.trim()||/^(pause|resume|clear|edit)(?:\\s|$)/.test(a.trim()),acceptsArgument:true,requiresArgument:true,run:a=>window.legacy.push(a)}]}/>);`},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'dataurl','.jpg':'dataurl','.webp':'dataurl','.mp4':'dataurl','.woff2':'dataurl','.svg':'dataurl'}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.contents;
 const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?js:'<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
 const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('/pl');await page.getByRole('option').filter({hasText:'plan'}).click();await page.waitForFunction(()=>(window as any).sent.length===1);assert.deepEqual(await page.evaluate(()=>(window as any).sent),['/plan']);await page.evaluate(()=>(window as any).sent=[]);
 const input=page.getByRole('textbox',{name:'消息',exact:true});
 let count=0;for(const text of ['/plan off','/plan Inspect this code','/goal','/goal pause','/goal edit Revised objective']){await input.fill(text);await input.press('Enter');await page.waitForFunction(n=>(window as any).sent.length===n,++count);await input.waitFor();}
 assert.deepEqual(await page.evaluate(()=>(window as any).sent),['/plan off','/plan Inspect this code','/goal','/goal pause','/goal edit Revised objective']);
 assert.deepEqual(await page.evaluate(()=>(window as any).legacy),[]);
 await input.fill('/goal A new objective');await input.press('Enter');await page.waitForFunction(()=>(window as any).legacy.length===1);assert.deepEqual(await page.evaluate(()=>(window as any).legacy),['A new objective']);assert.deepEqual(errors,[]);
});

test('staged optional-argument slash commands insert a chip before sending and /plan with args sends in one step', {timeout:30000}, async t => {
 const browser=await testBrowser(t);if(!browser)return;
 const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
 const built=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`import React from 'react';import{createRoot}from'react-dom/client';import{ChatComposer}from${JSON.stringify(source+'/ui-conversation.tsx')};window.sent=[];window.planCalls=[];createRoot(document.getElementById('root')).render(<ChatComposer onSend={async text=>{window.sent.push(text);return true;}} slashCommands={[{name:'boost',description:'Boost',argumentHint:'[task]',acceptsArgument:true,stageArgument:true,nativeInput:true,run:()=>true},{name:'plan',description:'Plan',argumentHint:'[optional task]',acceptsArgument:true,run:arg=>{window.planCalls.push(arg);return true;}}]}/>);`},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'dataurl','.jpg':'dataurl','.webp':'dataurl','.mp4':'dataurl','.woff2':'dataurl','.svg':'dataurl'}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.contents;
 const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?js:'<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
 const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
 const input=page.getByRole('textbox',{name:'消息',exact:true});
 // 1) Clicking /boost stages the chip instead of sending bare /boost immediately.
 await input.fill('/bo');
 await page.getByRole('option').filter({hasText:'boost'}).click();
 await page.locator('.chat-slash-chip').waitFor();
 assert.equal(await page.evaluate(()=>(window as any).sent.length),0);
 // Pressing Enter on the staged empty chip sends bare /boost.
 await input.press('Enter');
 await page.waitForFunction(()=>(window as any).sent.length===1);
 assert.deepEqual(await page.evaluate(()=>(window as any).sent),['/boost']);
 // 2) Staging /boost, typing args, then pressing Enter sends `/boost audit`.
 await input.fill('/bo');
 await page.getByRole('option').filter({hasText:'boost'}).click();
 await page.locator('.chat-slash-chip').waitFor();
 await input.fill('audit');
 await input.press('Enter');
 await page.waitForFunction(()=>(window as any).sent.length===2);
 assert.deepEqual(await page.evaluate(()=>(window as any).sent),['/boost','/boost audit']);
 // 3) `/plan refactor auth` invokes plan handler with argument and clears composer in one step.
 await input.fill('/plan refactor auth');
 await input.press('Enter');
 await page.waitForFunction(()=>(window as any).planCalls.length===1);
 assert.deepEqual(await page.evaluate(()=>(window as any).planCalls),['refactor auth']);
 assert.equal(await input.inputValue(),'');
 assert.deepEqual(errors,[]);
});

test('typing / at the beginning of non-empty textarea or inline-quote composer opens slash menu and stages command before existing content', {timeout:30000}, async t => {
 const browser=await testBrowser(t);if(!browser)return;
 const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
 const built=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
   import React, { useState } from 'react';
   import { createRoot } from 'react-dom/client';
   import { ChatComposer } from ${JSON.stringify(source+'/ui-conversation.tsx')};
   window.sent = [];
   window.planCalls = [];
   window.newCalls = 0;
   const commands = [
     { name: 'plan', description: 'Plan', argumentHint: '[optional task]', acceptsArgument: true, run: (arg) => { window.planCalls.push(arg); return true; } },
     { name: 'boost', description: 'Boost', argumentHint: '[task]', acceptsArgument: true, stageArgument: true, nativeInput: true, run: () => true },
     { name: 'new', description: 'New conversation', run: () => { window.newCalls++; return true; } },
   ];
   function App() {
     const [mode, setMode] = useState('plain');
     const [quoteReq, setQuoteReq] = useState(null);
     window.setMode = setMode;
     window.insertQuote = (id, text) => setQuoteReq({ id, capture: { text } });
     return mode === 'plain'
       ? <ChatComposer key="plain" onSend={async text => { window.sent.push(text); return true; }} slashCommands={commands} />
       : <ChatComposer key="rich" inlineQuoteKey="test-slash-rich" quoteInsertRequest={quoteReq} onSend={async text => { window.sent.push(text); return true; }} slashCommands={commands} />;
   }
   createRoot(document.getElementById('root')).render(<App />);
 `},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'dataurl','.jpg':'dataurl','.webp':'dataurl','.mp4':'dataurl','.woff2':'dataurl','.svg':'dataurl'}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.contents;
 const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?js:'<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
 const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);

 // Part A: Plain textarea with existing CJK text -> move caret to start, type `/`, stage `/plan`, keep text, then send.
 const input=page.getByRole('textbox',{name:'消息',exact:true});
 await input.fill('请帮我详细剖析这部分逻辑');
 await input.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(0, 0); });
 await page.keyboard.type('/');
 const menu = page.locator('.chat-slash-menu');
 await menu.waitFor({ state: 'visible' });
 assert.equal(await menu.getByRole('option', { name: '/plan' }).getAttribute('aria-disabled'), null);
 assert.equal(await menu.getByRole('option', { name: '/new' }).getAttribute('aria-disabled'), 'true');
 await page.keyboard.type('pl');
 await menu.getByRole('option', { name: '/plan' }).click();
 await page.locator('.chat-slash-chip').waitFor({ state: 'visible' });
 // Selecting `/plan` while existing content is present stages the chip instead of immediately sending.
 assert.equal(await page.evaluate(() => (window as any).planCalls.length), 0);
 assert.equal(await input.inputValue(), '请帮我详细剖析这部分逻辑');
 // Backspace at start removes the chip while preserving the existing text.
 await page.keyboard.press('Backspace');
 await page.locator('.chat-slash-chip').waitFor({ state: 'detached' });
 assert.equal(await input.inputValue(), '请帮我详细剖析这部分逻辑');
 // Type `/` again at start, press Enter on `/plan` to stage, then press Enter again to execute with full text.
 await page.keyboard.type('/');
 await menu.waitFor({ state: 'visible' });
 await page.keyboard.press('Enter');
 await page.locator('.chat-slash-chip').waitFor({ state: 'visible' });
 assert.equal(await page.evaluate(() => (window as any).planCalls.length), 0);
 await page.keyboard.press('Enter');
 await page.waitForFunction(() => (window as any).planCalls.length === 1);
 assert.deepEqual(await page.evaluate(() => (window as any).planCalls), ['请帮我详细剖析这部分逻辑']);

 // Part B: Rich InlineQuoteInput with two inline quotes + CJK text (user screenshot scenario).
 await page.evaluate(() => (window as any).setMode('rich'));
 const richInput = page.locator('.chat-input.composer-rich-input');
 await richInput.waitFor({ state: 'visible' });
 await page.evaluate(() => (window as any).insertQuote('q1', '非 self 的内置子 Agent 默认 mcpServers: []'));
 await richInput.locator('.composer-quote-inline').first().waitFor({ state: 'visible' });
 await page.keyboard.type(' 再详细给我剖析一下这部分内容；');
 await page.keyboard.press('Shift+Enter');
 await page.evaluate(() => (window as any).insertQuote('q2', 'Crossnode 这边的错位在于：即使用户真实项目有 Git'));
 await page.waitForFunction(() => document.querySelectorAll('.composer-quote-inline').length === 2);
 await page.keyboard.type(' 这部分有办法解决么');

 // Return caret to offset 0 (before the first quote) and type `/`
 await richInput.evaluate((root) => {
   const sel = window.getSelection();
   if (!sel) return;
   const range = document.createRange();
   range.setStart(root, 0);
   range.collapse(true);
   sel.removeAllRanges();
   sel.addRange(range);
 });
 await page.keyboard.type('/');
 await menu.waitFor({ state: 'visible' });
 await page.keyboard.type('pl');
 await menu.getByRole('option', { name: '/plan' }).click();
 await page.locator('.chat-slash-chip').waitFor({ state: 'visible' });
 assert.equal(await richInput.locator('.composer-quote-inline').count(), 2);
 assert.equal(await page.evaluate(() => (window as any).planCalls.length), 1);

 // Press Enter to submit `/plan` with both inline quotes + text preserved in Markdown
 await page.keyboard.press('Enter');
 await page.waitForFunction(() => (window as any).planCalls.length === 2);
 const planArgWithQuotes: string = await page.evaluate(() => (window as any).planCalls[1]);
 assert.match(planArgWithQuotes, /> 非 self 的内置子 Agent 默认 mcpServers: \[\]/);
 assert.match(planArgWithQuotes, /再详细给我剖析一下这部分内容；/);
 assert.match(planArgWithQuotes, /> Crossnode 这边的错位在于：即使用户真实项目有 Git/);
 assert.match(planArgWithQuotes, /这部分有办法解决么/);

 // Part C: Native slash command (`/boost`) prepended before an inline quote separates blockquote cleanly.
 await page.evaluate(() => (window as any).insertQuote('q3', '引用上下文片段'));
 await richInput.locator('.composer-quote-inline').first().waitFor({ state: 'visible' });
 await page.keyboard.type(' 帮我深入分析');
 await richInput.evaluate((root) => {
   const sel = window.getSelection();
   if (!sel) return;
   const range = document.createRange();
   range.setStart(root, 0);
   range.collapse(true);
   sel.removeAllRanges();
   sel.addRange(range);
 });
 await page.keyboard.type('/bo');
 await menu.getByRole('option', { name: '/boost' }).click();
 await page.locator('.chat-slash-chip').waitFor({ state: 'visible' });
 await page.keyboard.press('Enter');
 await page.waitForFunction(() => (window as any).sent.length === 1);
 const sentBoost: string = await page.evaluate(() => (window as any).sent[0]);
 assert.ok(sentBoost.startsWith('/boost\n\n> 引用上下文片段'));
 assert.match(sentBoost, /帮我深入分析/);
 assert.deepEqual(errors, []);
});

test('staged slash chip indents only the first line while wrapped and multiline text flows full-width beneath it', {timeout:30000}, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const built = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        const commands = [
          { name: 'boost', description: 'Boost', argumentHint: '[task]', acceptsArgument: true, stageArgument: true, nativeInput: true, run: () => true },
          { name: 'plan', description: 'Plan', argumentHint: '[optional task]', acceptsArgument: true, run: () => true },
        ];
        function App() {
          const [mode, setMode] = useState('rich');
          const [quoteReq, setQuoteReq] = useState(null);
          window.setMode = setMode;
          window.insertQuote = (id, text) => setQuoteReq({ id, capture: { text } });
          return (
            <div style={{ width: 640, padding: 20 }}>
              {mode === 'rich'
                ? <ChatComposer key="rich" provider="antigravity" attachmentProjectId="proj-1" inlineQuoteKey="test-slash-layout-rich" quoteInsertRequest={quoteReq} onSend={async () => true} slashCommands={commands} />
                : <ChatComposer key="plain" provider="codex" onSend={async () => true} slashCommands={commands} />}
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.mp4': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
  });
  const js = built.outputFiles.find(f => f.path.endsWith('.js'))!.contents;
  const css = built.outputFiles.find(f => f.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 760, height: 600 } });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1) Rich composer with attachment button: wrapped multiline text starts after /boost on line 1
  //    and wraps back to the normal left edge directly beneath /boost on line 2.
  const richInput = page.locator('.chat-input.composer-rich-input');
  await richInput.click();
  await page.keyboard.type('/boost 现在agy的插话逻辑做的还是不对啊，刚才说了一句插话，半天没有真正发出去，我还是手动暂停后再触发继续才发出去');
  const chip = page.locator('.chat-slash-chip');
  await chip.waitFor({ state: 'visible' });

  const wrappedLayout = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('.chat-input-row')!;
    const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    const chipEl = document.querySelector<HTMLElement>('.chat-slash-chip')!;
    const range = document.createRange();
    range.selectNodeContents(input.firstChild!);
    const lines = Array.from(range.getClientRects()).map(r => ({ x: r.x, y: r.y, right: r.right, bottom: r.bottom }));
    const chipRect = chipEl.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    return {
      rowWidth: rowRect.width,
      inputWidth: inputRect.width,
      chip: { x: chipRect.x, y: chipRect.y, right: chipRect.right, bottom: chipRect.bottom },
      lines,
    };
  });
  assert.ok(Math.abs(wrappedLayout.inputWidth - wrappedLayout.rowWidth) <= 1, 'rich input must keep full row width');
  assert.ok(wrappedLayout.lines.length >= 2, 'text should wrap across at least two lines');
  assert.ok(wrappedLayout.lines[0]!.x >= wrappedLayout.chip.right + 4, 'line 1 must start clear to the right of /boost chip');
  assert.ok(Math.abs(wrappedLayout.lines[1]!.x - wrappedLayout.chip.x) <= 2, 'line 2 must wrap back under the /boost chip left edge');
  assert.ok(wrappedLayout.lines[1]!.y >= wrappedLayout.chip.bottom - 1, 'line 2 must not overlap the /boost chip');

  // 2) Scrolling a long message translates the chip up with line 1 so it never overlaps visible lines.
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    el.focus();
    const lines = Array.from({ length: 18 }, (_, i) => `Line ${i + 1}: long scrollable composer content`).join('\n');
    document.execCommand('insertText', false, '\n' + lines);
  });
  const scrollMetrics = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('.chat-input-row')!;
    const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    const chipEl = document.querySelector<HTMLElement>('.chat-slash-chip')!;
    input.scrollTop = 0;
    input.dispatchEvent(new Event('scroll'));
    const beforeTop = chipEl.getBoundingClientRect().top - row.getBoundingClientRect().top;
    input.scrollTop = 64;
    input.dispatchEvent(new Event('scroll'));
    const afterTop = chipEl.getBoundingClientRect().top - row.getBoundingClientRect().top;
    return { scrollTop: input.scrollTop, beforeTop, afterTop };
  });
  assert.ok(scrollMetrics.scrollTop >= 60, 'tall composer content should scroll');
  assert.ok(Math.abs((scrollMetrics.beforeTop - scrollMetrics.afterTop) - scrollMetrics.scrollTop) <= 2, 'slash chip should translate up with scrollTop');

  // Dismissing the chip clears text-indent back to 0px.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    input.scrollTop = 0;
    input.dispatchEvent(new Event('scroll'));
  });
  await page.locator('.chat-slash-chip-dismiss').click();
  await chip.waitFor({ state: 'detached' });
  assert.equal(await richInput.evaluate(el => getComputedStyle(el).textIndent), '0px');

  // 3) Inline quote after staged /plan chip must not inherit text-indent inside the quote preview,
  //    and wrapped text after it must return to the normal left margin.
  await richInput.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await page.evaluate(() => (window as any).insertQuote('q-layout', '简短引用摘录'));
  await richInput.locator('.composer-quote-inline').first().waitFor({ state: 'visible' });
  await page.keyboard.type(' 后面跟着一段需要换行的中文说明，确认第二行会回到最左边而不是被命令芯片整体往右顶。');
  await richInput.evaluate(root => {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.setStart(root, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await page.keyboard.type('/pl');
  await page.locator('.chat-slash-menu [role="option"]', { hasText: '/plan' }).click();
  await chip.waitFor({ state: 'visible' });
  const quoteLayout = await page.evaluate(() => {
    const chipRect = document.querySelector<HTMLElement>('.chat-slash-chip')!.getBoundingClientRect();
    const quoteEl = document.querySelector<HTMLElement>('.composer-quote-inline')!;
    const quoteRect = quoteEl.getBoundingClientRect();
    const previewRect = quoteEl.querySelector<HTMLElement>('.composer-quote-preview')!.getBoundingClientRect();
    const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    const range = document.createRange();
    range.selectNodeContents(input.lastChild!);
    const textLines = Array.from(range.getClientRects()).map(r => ({ x: r.x, y: r.y }));
    return { chipRect: { x: chipRect.x, right: chipRect.right }, quoteX: quoteRect.x, previewOffset: previewRect.x - quoteRect.x, textLines };
  });
  assert.ok(quoteLayout.quoteX >= quoteLayout.chipRect.right + 4, 'inline quote should start after /plan chip');
  assert.ok(quoteLayout.previewOffset < 30, 'inline quote preview must not inherit slash chip text-indent');
  assert.ok(quoteLayout.textLines.length >= 2, 'text after inline quote should wrap onto line 2');
  assert.ok(Math.abs(quoteLayout.textLines.at(-1)!.x - quoteLayout.chipRect.x) <= 2, 'wrapped line after inline quote must align with normal left edge');

  // 4) Plain textarea mode (without attachment button): textarea keeps full row width and indents only line 1.
  await page.evaluate(() => (window as any).setMode('plain'));
  const textarea = page.locator('textarea.chat-input');
  await textarea.waitFor({ state: 'visible' });
  await textarea.fill('/boost 这是一段纯文本输入框中的多行测试内容，用于验证没有被整体往右顶');
  await chip.waitFor({ state: 'visible' });
  const plainMetrics = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('.chat-input-row')!.getBoundingClientRect();
    const ta = document.querySelector<HTMLTextAreaElement>('textarea.chat-input')!;
    const taRect = ta.getBoundingClientRect();
    const chipRect = document.querySelector<HTMLElement>('.chat-slash-chip')!.getBoundingClientRect();
    const style = getComputedStyle(ta);
    return {
      rowWidth: row.width,
      taWidth: taRect.width,
      paddingLeft: parseFloat(style.paddingLeft),
      textIndent: parseFloat(style.textIndent),
      chipWidth: chipRect.width,
    };
  });
  assert.ok(Math.abs(plainMetrics.taWidth - plainMetrics.rowWidth) <= 1, 'textarea must keep full row width');
  assert.equal(plainMetrics.paddingLeft, 14);
  assert.ok(plainMetrics.textIndent >= plainMetrics.chipWidth + 4, 'textarea first line must indent past slash chip');
  assert.deepEqual(errors, []);
});
