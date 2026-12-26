import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('session task tray stays docked above composer when idle, folds to one line, renders skipped/failed/blocked/parallel states, and supports dismiss + reappear', { timeout: 45000 }, async (t) => {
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
        import { PlanCard } from ${JSON.stringify(source + '/ui-plan.tsx')};
        import { planSignature } from ${JSON.stringify(source + '/lib-plan.ts')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        import ${JSON.stringify(source + '/styles-plan.css')};

        const initialPlan = {
          id: 'plan:1',
          sequence: 1,
          scope: 'session',
          items: [
            { key: 'task:1', taskId: '1', text: 'Inspect protocol', status: 'completed' },
            { key: 'task:2', taskId: '2', text: 'Update backend', activeText: 'Updating backend', status: 'in_progress' },
            { key: 'task:3', taskId: '3', text: 'Update frontend', activeText: 'Updating frontend', status: 'in_progress' },
            { key: 'task:4', taskId: '4', text: 'Skip legacy path', status: 'skipped' },
            { key: 'task:5', taskId: '5', text: 'Deploy build', status: 'pending', blockedBy: ['2'] },
          ],
        };

        function Harness() {
          const [plan, setPlan] = useState(initialPlan);
          const [live, setLive] = useState(true);
          const [openPref, setOpenPref] = useState(null);
          const [dismissed, setDismissed] = useState(null);

          window.settleIncomplete = () => {
            setLive(false);
            setOpenPref(null);
            setPlan({
              ...initialPlan,
              items: [
                { key: 'task:1', taskId: '1', text: 'Inspect protocol', status: 'completed' },
                { key: 'task:2', taskId: '2', text: 'Update backend', status: 'failed' },
                { key: 'task:4', taskId: '4', text: 'Skip legacy path', status: 'skipped' },
                { key: 'task:5', taskId: '5', text: 'Deploy build', status: 'pending', blockedBy: ['2'] },
              ],
            });
          };
          window.pushNewUpdate = () => {
            setPlan({
              ...initialPlan,
              items: [
                { key: 'task:1', taskId: '1', text: 'Inspect protocol', status: 'completed' },
                { key: 'task:2', taskId: '2', text: 'Update backend', status: 'completed' },
                { key: 'task:4', taskId: '4', text: 'Skip legacy path', status: 'skipped' },
                { key: 'task:5', taskId: '5', text: 'Deploy build', status: 'completed' },
              ],
            });
          };

          const sig = planSignature('sess-1', plan);
          const hidden = !live && dismissed === sig;
          return (
            <div style={{ padding: 20, maxWidth: 680 }}>
              {!hidden ? (
                <div className="chat-plan-dock">
                  <PlanCard
                    plan={plan}
                    live={live}
                    docked
                    open={openPref}
                    onOpenChange={setOpenPref}
                    onDismiss={
                      !live
                        ? () => {
                            setDismissed(sig);
                            setOpenPref(null);
                          }
                        : undefined
                    }
                  />
                </div>
              ) : null}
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
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
    else if (req.url === '/app.css') res.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    else res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1. Live docked tray starts open, shows skipped and blocked tags, and no dismiss button while live.
  const card = page.locator('.chat-plan-dock .turn-plan');
  await card.waitFor();
  assert.equal(await card.getAttribute('data-open'), '1');
  assert.equal(await card.locator('.turn-plan-dismiss').count(), 0);
  assert.equal(await card.locator('.turn-plan-item[data-status="skipped"]').count(), 1);
  assert.equal(await card.locator('.turn-plan-item[data-blocked="1"]').count(), 1);
  assert.match(await card.locator('.turn-plan-item[data-blocked="1"]').innerText(), /等待 #2/);

  // 2. Collapsing while live shows parallel active indicator (+1).
  await card.locator('.turn-plan-head').click();
  assert.equal(await card.getAttribute('data-open'), '0');
  assert.match(await card.locator('.turn-plan-title').innerText(), /Updating backend \(\+1\)/);

  // 3. Settling with a failed item keeps card docked & auto-collapsed with failed pill and dismiss button.
  await page.evaluate(() => (window as any).settleIncomplete());
  await page.waitForFunction(() => document.querySelector('.chat-plan-dock .turn-plan')?.getAttribute('data-state') === 'failed');
  assert.equal(await card.getAttribute('data-open'), '0');
  assert.equal(await card.getAttribute('data-state'), 'failed');
  assert.match(await card.locator('.turn-plan-state').innerText(), /有失败/);
  assert.equal(await card.locator('.turn-plan-dismiss').count(), 1);

  // Expand to inspect failed badge.
  await card.locator('.turn-plan-head').click();
  assert.equal(await card.getAttribute('data-open'), '1');
  assert.equal(await card.locator('.turn-plan-item[data-status="failed"]').count(), 1);

  // 4. Dismissing idle tray hides it; a new plan update automatically re-shows it.
  await card.locator('.turn-plan-dismiss').click();
  assert.equal(await page.locator('.chat-plan-dock').count(), 0);
  await page.evaluate(() => (window as any).pushNewUpdate());
  await card.waitFor();
  assert.equal(await card.getAttribute('data-state'), 'done');
  assert.equal(await card.getAttribute('data-open'), '0');
  assert.deepEqual(errors, []);
});
