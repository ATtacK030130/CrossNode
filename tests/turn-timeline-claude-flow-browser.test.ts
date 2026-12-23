import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('a running Claude turn has one live row that names the work and settles where it stands', { timeout: 45000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { TurnTimeline } from ${JSON.stringify(source + '/ui-turn-timeline.tsx')};
        import { ChatMessage } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        import ${JSON.stringify(source + '/styles-conversation-motion.css')};
        import ${JSON.stringify(source + '/styles-step-detail.css')};

        const longThought = [
          'First I will scan the backend module structure and docstrings.',
          'Then I will cross-check key modules directly against the source code.',
          'Finally I will update the architecture doc cleanly.',
        ].join('\\n');

        const longContent = Array.from({ length: 24 }, (_, i) => 'line ' + (i + 1) + ': verified module summary').join('\\n');

        window.sessionEvents = [];
        window.fetch = async (_url, init = {}) => {
          const req = JSON.parse(init.body);
          if (req.method === 'sessions.events') {
            const after = req.params.after ?? 0;
            const batch = window.sessionEvents.filter(e => e.sequence > after);
            return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: req.request_id, data: batch }),
              { headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: req.request_id, data: {} }),
            { headers: { 'Content-Type': 'application/json' } });
        };

        function Harness() {
          const [live, setLive] = useState(true);
          const [messages, setMessages] = useState([]);
          const [finalId, setFinalId] = useState(null);
          const [rev, setRev] = useState(0);

          window.setStage = (stage) => {
            if (stage === 'thinking') {
              window.sessionEvents = [
                { sequence: 1, kind: 'native.event', payload: { native: { type: 'assistant', message: { id: 'm1', content: [
                  { type: 'thinking', thinking: longThought },
                ] } } } },
              ];
              setMessages([]);
              setFinalId(null);
              setLive(true);
            } else if (stage === 'running-cmd') {
              window.sessionEvents = [
                ...window.sessionEvents,
                { sequence: 3, kind: 'native.event', payload: { native: { type: 'assistant', message: { id: 'm1', content: [
                  { type: 'thinking', thinking: longThought },
                  { type: 'text', text: '我用脚本提取每个模块的文档字符串，再核实源码。' },
                  { type: 'tool_use', id: 'cmd-1', name: 'Bash', input: { command: 'python scripts/extract_docs.py --all' } },
                ] } } } },
              ];
              setMessages([
                { id: 'claude:m1', text: '我用脚本提取每个模块的文档字符串，再核实源码。', channel: 'progress', status: 'complete', basis: 'protocol', event_sequence: 2 },
              ]);
              setLive(true);
            } else if (stage === 'running-search-and-write') {
              window.sessionEvents = [
                ...window.sessionEvents,
                { sequence: 4, kind: 'native.event', payload: { native: { type: 'user', message: { content: [
                  { type: 'tool_result', tool_use_id: 'cmd-1', content: 'Extracted 18 modules' },
                ] } } } },
                { sequence: 5, kind: 'native.event', payload: { native: { type: 'assistant', message: { id: 'm2', content: [
                  { type: 'tool_use', id: 'search-1', name: 'Grep', input: { pattern: 'StepGroup', path: 'packages/workbench/src' } },
                  { type: 'tool_use', id: 'write-1', name: 'Write', input: { file_path: 'docs/DIRECTORY_STATS.md', content: longContent } },
                ] } } } },
              ];
              setLive(true);
            } else if (stage === 'beat-two-and-done') {
              window.sessionEvents = [
                ...window.sessionEvents,
                { sequence: 6, kind: 'native.event', payload: { native: { type: 'user', message: { content: [
                  { type: 'tool_result', tool_use_id: 'search-1', content: 'ui-steps.tsx:562:StepGroup' },
                  { type: 'tool_result', tool_use_id: 'write-1', content: 'Wrote 24 lines' },
                ] } } } },
              ];
              setMessages([
                { id: 'claude:m1', text: '我用脚本提取每个模块的文档字符串，再核实源码。', channel: 'progress', status: 'complete', basis: 'protocol', event_sequence: 2 },
                { id: 'claude:m3', text: '核实完成，已生成目录统计文档并核对核心模块职责。', channel: 'answer', status: 'complete', basis: 'protocol', event_sequence: 7 },
              ]);
              setFinalId('claude:m3');
              setLive(false);
            }
            setRev(r => r + 1);
          };

          const output = {
            version: 1,
            messages,
            final_message_id: finalId,
            status: live ? 'streaming' : 'completed',
            truncated: false,
          };
          const parts = [{ kind: 'reply', text: '', output }];
          return (
            <div className="chat-page" style={{ padding: 24, maxWidth: 760 }} data-rev={rev}>
              <TurnTimeline
                element={<ChatMessage role="agent" who="Claude" hideHeader text="" assistantOutput={output} streaming={live} pending={live && !messages.length} />}
                parts={parts}
                projectId="proj-1"
                execution={{ provider: 'claude', sessionId: 'sess-flow-' + (rev === 0 ? '0' : '1'), live }}
                renderInput={() => null}
                onQuestionChanged={() => {}}
              />
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<Harness />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))?.contents ?? bundle.outputFiles[0].contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.contents ?? '';
  const server = createServer((req, res) => {
    if (req.url === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(js);
    } else if (req.url === '/app.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(css);
    } else {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 960, height: 760 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  const live = page.locator('.turn-steps[data-live="1"]');
  const words = live.locator('.live-text:not(.live-ghost)');

  // Stage 1: while Claude only thinks, the turn is one row: its mark, a verb and the elapsed time.
  await page.evaluate(() => (window as any).setStage('thinking'));
  await live.locator('.claude-mark').waitFor();
  assert.equal(await live.count(), 1);
  assert.match((await words.textContent())!, /^\w\S*\.{3}$/);
  assert.deepEqual(await words.locator('.live-dots > i').evaluateAll(dots => dots.map(dot => [getComputedStyle(dot).animationName, getComputedStyle(dot).animationDelay])),
    [['live-dot-hop', '0s'], ['live-dot-hop', '0.14s'], ['live-dot-hop', '0.28s']], 'the dots hop one after the other');
  assert.match(await live.locator('.live-meta').innerText(), /^\d+s/);
  assert.equal(await page.locator('.timeline-thinking, .status-dot').count(), 0, 'the thought itself waits until it is over');

  // Stage 2: narrative + running command arrives -> the thought becomes a settled line above the text;
  // the one live row, now below the text, names the command, and details open only on demand.
  await page.evaluate(() => (window as any).setStage('running-cmd'));
  await words.getByText('python scripts/extract_docs.py --all').waitFor();
  assert.match(await words.innerText(), /^Running/);
  assert.equal(await live.count(), 1);
  assert.equal(await page.locator('.turn-timeline > .turn-steps').last().getAttribute('data-live'), '1', 'the live row closes the turn');
  assert.match(await page.locator('.timeline-thinking-preview').innerText(), /scan the backend module structure/);
  assert.equal(await page.locator('.timeline-thinking').getAttribute('data-open'), '0', 'settled thinking folds once work moves on');
  assert.equal(await page.locator('.timeline-thinking-body').count(), 0);
  assert.equal(await page.locator('.turn-steps .steps-body, .turn-steps .step-detail').count(), 0, 'live operations stay folded');
  await page.locator('.turn-steps .steps-head').click();
  assert.match(await words.innerText(), /^Running\s+python/, 'opening the list does not change the words');
  assert.equal(await page.locator('.step-detail').count(), 0, 'opening the group does not open its rows');
  await page.locator('.step[data-status="running"] .step-line').click();
  assert.match(await page.locator('.step[data-status="running"] .step-detail .step-code').innerText(), /python scripts\/extract_docs\.py --all/);
  await page.locator('.turn-steps .steps-head').click();
  assert.equal(await page.locator('.turn-steps .steps-body').count(), 0, 'the reader can fold the group again');

  // Stage 3: Command finishes while search + write start running -> everything stays folded;
  // opened on demand, the running search shows its query (NOT "No matches").
  await page.evaluate(() => (window as any).setStage('running-search-and-write'));
  await words.getByText('DIRECTORY_STATS.md').waitFor();
  assert.match(await words.innerText(), /^Writing/);
  assert.equal(await live.getAttribute('data-open'), '0');
  await live.evaluate(node => { (window as any).liveRow = node; });
  await page.locator('.turn-steps .steps-head').click();
  await page.locator('.step[data-kind="change"][data-status="running"]').waitFor();
  assert.equal(await page.locator('.step-detail').count(), 0, 'running steps never auto-expand');
  await page.locator('.step[data-kind="search"][data-status="running"] .step-line').click();
  const searchPreview = await page.locator('.step[data-kind="search"][data-status="running"] .step-detail').innerText();
  assert.match(searchPreview, /StepGroup/, 'running search shows its query');
  assert.doesNotMatch(searchPreview, /No matches/, 'running search never prematurely says No matches');
  await page.locator('.step[data-kind="search"][data-status="running"] .step-line').click();
  assert.equal(await page.locator('.step-detail').count(), 0, 'user can collapse a running step');
  await page.locator('.turn-steps .steps-head').click();

  // Stage 4: Turn finishes -> the step group stays a single quiet summary line,
  // thinking stays collapsed to 1 line (and still expands on click), final answer renders cleanly.
  await page.evaluate(() => (window as any).setStage('beat-two-and-done'));
  await page.locator('.timeline-message[data-final="1"]').waitFor();
  const settled = page.locator('.turn-steps:has(.steps-head)');
  assert.equal(await live.count(), 0);
  assert.equal(await settled.evaluate(node => node === (window as any).liveRow), true, 'the live row settles as the same element');
  assert.equal(await settled.getAttribute('data-open'), '0');
  assert.equal(await page.locator('.turn-steps .steps-body').count(), 0, 'finished step group stays folded');
  assert.match(await page.locator('.turn-steps .steps-head').innerText(), /Wrote DIRECTORY_STATS\.md, ran 1 command, searched once/);
  await page.locator('.live-icon').waitFor({ state: 'detached' });

  // Clicking collapsed thinking or collapsed step group still opens full detail on demand.
  await page.locator('.timeline-thinking-toggle').click();
  assert.equal(await page.locator('.timeline-thinking').getAttribute('data-open'), '1');
  await page.locator('.turn-steps .steps-head').click();
  assert.equal(await settled.getAttribute('data-open'), '1');
  assert.equal(await page.locator('.turn-steps .step').count(), 3);

  assert.deepEqual(errors, []);
});
