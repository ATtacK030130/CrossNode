import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('compacting shows its own glyph everywhere and leaves a line with the sizes in the transcript', { timeout: 60000 }, async t => {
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
        import { ConversationStatus } from ${JSON.stringify(source + '/ui-conversation-status.tsx')};
        import { CompactTurn } from ${JSON.stringify(source + '/ui-session-controls.tsx')};
        import { setLocale } from ${JSON.stringify(source + '/lib-i18n.ts')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        import ${JSON.stringify(source + '/styles-conversation-motion.css')};
        import ${JSON.stringify(source + '/styles-step-detail.css')};
        setLocale('zh-CN');

        const native = (sequence, value) => ({ sequence, kind: 'native.event', payload: { native: value } });
        const boundary = (sequence, trigger, pre_tokens, post_tokens) =>
          native(sequence, { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger, pre_tokens, post_tokens } });
        window.sessionEvents = {
          turn: [
            native(1, { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'src/app.ts' } }] } }),
            native(2, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'ok' }] } }),
          ],
          manual: [boundary(1, 'manual', 354680, 7541)],
        };
        window.compacted = () => { window.sessionEvents.turn = [...window.sessionEvents.turn, boundary(4, 'auto', 367807, 22333)]; };
        window.fetch = async (_url, init = {}) => {
          const req = JSON.parse(init.body);
          const data = req.method === 'sessions.events'
            ? (window.sessionEvents[req.params.session_id] ?? []).filter(e => e.sequence > (req.params.after ?? 0)) : {};
          return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: req.request_id, data }),
            { headers: { 'Content-Type': 'application/json' } });
        };

        const output = { version: 1, messages: [], final_message_id: null, status: 'streaming', truncated: false };
        const parts = [{ kind: 'reply', text: '', output }];
        function Harness() {
          const [view, setView] = useState({ phase: 'waiting_model', live: true, at: 0, manual: 'running' });
          window.show = (next) => setView(previous => ({ ...previous, ...next }));
          const manual = { id: 'manual', kind: 'compact', status: view.manual, session: { id: 'manual', provider: 'claude' } };
          return (
            <div className="chat-page" style={{ padding: 24, maxWidth: 760 }}>
              <aside><ConversationStatus state="working" provider="claude" sessionId="turn" /></aside>
              <TurnTimeline key={view.at}
                element={<ChatMessage role="agent" who="Claude" hideHeader text="" assistantOutput={output} streaming={view.live} pending={view.live} />}
                parts={parts} projectId="proj"
                execution={{ provider: 'claude', sessionId: 'turn', live: view.live, activity: { phase: view.phase } }}
                renderInput={() => null} onQuestionChanged={() => {}}
              />
              <section><CompactTurn turn={manual} projectId="proj" /></section>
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
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.contents ?? '';
  const server = createServer((req, res) => {
    const [type, body] = req.url === '/app.js' ? ['text/javascript', js] : req.url === '/app.css' ? ['text/css', css]
      : ['text/html', '<!doctype html><html data-theme="dark"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'];
    res.setHeader('Content-Type', type);
    res.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 960, height: 520 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  const show = (next: Record<string, unknown>) => page.evaluate(value => (window as any).show(value), next);
  const live = page.locator('.turn-work[data-live="1"]');
  const line = page.locator('.turn-timeline > .compact-mark');

  // While it compacts, the live row, the conversation list and a manual /compact all show the same glyph.
  await live.locator('.steps-chev').waitFor();
  await show({ phase: 'compacting_context' });
  await live.locator('.claude-mark[data-state="pack"]').waitFor();
  assert.match(await live.locator('.live-text:not(.live-ghost)').innerText(), /^Compacting context/);
  const listed = page.locator('.cs-slot');
  assert.equal(await listed.getAttribute('data-work'), 'pack');
  assert.equal(await listed.getAttribute('aria-label'), '正在压缩上下文');
  assert.equal(await page.locator('.session-compact-label .claude-mark').getAttribute('data-state'), 'pack');
  assert.equal(await line.count(), 0, 'nothing is claimed before the agent confirms it');

  // Confirmed: the line goes in above the live row, below the work it came after, and the row runs on.
  await live.evaluate(node => { (window as any).liveRow = node; });
  await page.evaluate(() => (window as any).compacted());
  await line.waitFor();
  await show({ phase: 'waiting_model', manual: 'succeeded' });
  assert.equal(await line.innerText(), '上下文已压缩\n367.8K→22.3K');
  assert.equal(await line.getAttribute('data-fresh'), '1');
  assert.equal(await live.evaluate(node => node === (window as any).liveRow), true, 'the live row stays one element');
  assert.deepEqual(await page.locator('.turn-timeline > :is(.turn-work, .compact-mark)').evaluateAll(rows =>
    rows.map(row => row.matches('.compact-mark') ? 'line' : row.hasAttribute('data-live') ? 'live' : 'work')), ['work', 'line', 'live']);
  await live.locator('.claude-mark[data-state="think"]').waitFor();
  await page.locator('.session-compact-event .compact-mark-size').waitFor();
  assert.equal(await page.locator('.session-compact-event .compact-mark-size').innerText(), '354.7K→7.5K');

  // Opened again later it is simply there.
  await show({ live: false, at: 1 });
  await line.waitFor();
  assert.equal(await line.getAttribute('data-fresh'), null);
  assert.equal(await line.innerText(), '上下文已压缩\n367.8K→22.3K');
  assert.deepEqual(errors, []);
});
