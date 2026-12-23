import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('Pi shows its own spinner everywhere a reply is pending, counts tokens live, and rests on the composer', { timeout: 60000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { TurnTimeline } from ${JSON.stringify(source + '/ui-turn-timeline.tsx')};
        import { ChatComposer, ChatMessage } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import { PiMascot } from ${JSON.stringify(source + '/ui-pi-mascot.tsx')};
        import { pixelMascotUrl } from ${JSON.stringify(source + '/ui-pixel-mascot.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};

        const usage = (sequence, inputTokens, outputTokens) => ({ sequence, kind: 'native.event', payload: { native: {
          method: 'crossnode/pi', params: { event: 'message_usage', counts: { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 } },
        } } });
        const events = [usage(1, 1200, 340), usage(2, 1500, 460)];
        window.fetch = async (_url, init = {}) => {
          const req = JSON.parse(init.body);
          const data = req.method === 'sessions.events' ? events.filter(e => e.sequence > (req.params.after ?? 0)) : {};
          return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: req.request_id, data }),
            { headers: { 'Content-Type': 'application/json' } });
        };
        window.pixelFace = pixelMascotUrl('pi');

        const output = { version: 1, messages: [], final_message_id: null, status: 'streaming', truncated: false };
        const startedAt = new Date().toISOString();
        createRoot(document.getElementById('root')).render(
          <div style={{ padding: 24, maxWidth: 760 }}>
            <div id="timeline">
              <TurnTimeline
                element={<ChatMessage role="agent" who="Pi" seedId="pi-1" provider="pi" hideHeader text="" assistantOutput={output} streaming pending />}
                parts={[{ kind: 'reply', text: '', output }]}
                projectId="proj-1"
                execution={{ provider: 'pi', sessionId: 'sess-pi', live: true, startedAt }}
                renderInput={() => null}
                onQuestionChanged={() => {}}
              />
            </div>
            <div id="output"><ChatMessage role="agent" who="Pi" seedId="pi-1" provider="pi" text="" assistantOutput={output} streaming pending /></div>
            <div id="plain"><ChatMessage role="agent" who="Pi" seedId="pi-1" provider="pi" text="" pending /></div>
            <div className="chat-foot" style={{ width: 700, margin: '120px auto 0' }}><ChatComposer mascot={<PiMascot />} onSend={async () => true} /></div>
          </div>,
        );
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
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(js);
    } else if (req.url === '/app.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(css);
    } else {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 960, height: 760 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  for (const site of ['#timeline', '#output', '#plain']) {
    await page.locator(`${site} .turn-work[data-provider="pi"] .live-icon .pv-pi-blocks`).waitFor();
    assert.equal(await page.locator(`${site} .turn-work`).count(), 1, `${site} shows one live row`);
    assert.equal(await page.locator(`${site} .msg-pending`).count(), 0, `${site} does not fall back to the plain dots`);
  }
  // Two requests of 340 and 460 output tokens add up to the turn's 800.
  await page.waitForFunction(() => /800/.test(document.querySelector('#timeline .live-meta')?.textContent ?? ''));

  assert.match(await page.evaluate(() => (window as unknown as { pixelFace: string }).pixelFace), /^data:image\/png/);

  const mascot = page.locator('.composer-mascot-pi');
  await mascot.waitFor();
  await page.locator('.composer-mascot-pi:not([data-phase="arrive"]):not([data-action])').waitFor();
  const form = (await page.locator('form.chat-composer').boundingBox())!;
  const blocks = (await page.locator('.composer-pi-blue').boundingBox())!;
  assert.ok(blocks.x >= form.x && blocks.x + blocks.width <= form.x + form.width, 'stands over the composer');
  assert.ok(Math.abs(blocks.y + blocks.height - form.y) <= 2, 'feet rest on the top edge: ' + JSON.stringify({ form, blocks }));
  assert.equal(await page.locator('.composer-mascot-slot').evaluate(el => el.contains(document.activeElement)), false);
  if (process.env.PI_UI_SHOT) await page.screenshot({ path: process.env.PI_UI_SHOT });
  assert.deepEqual(errors, []);
});
