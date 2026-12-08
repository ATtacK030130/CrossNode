import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs/promises';
import { testBrowser } from './helpers/browser.ts';
import { testPng } from './fixtures/png.ts';

test('assistant image cards distinguish generating, fetching, live reveal, terminal states, and reduced motion', { timeout: 25000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;

  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  let releaseFetch: (() => void) | undefined;
  const fetchGate = new Promise<void>(resolve => {
    releaseFetch = resolve;
  });

  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { AssistantImages } from ${JSON.stringify(source + '/ui-assistant-images.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};

        const now = Date.now();
        const iso = (offsetMs) => new Date(now - offsetMs).toISOString();
        const asset = (id) => ({
          artifact_id: 'artifact_' + id,
          asset_url: '/api/v1/attachments/artifact_' + id + '?project_id=fixture',
          mime_type: 'image/png',
          bytes: 67,
          width: 400,
          height: 300,
        });

        function Harness() {
          const [liveStatus, setLiveStatus] = useState('generating');
          const images = [
            {
              id: 'gen-early',
              status: liveStatus,
              started_at: iso(3000),
              updated_at: iso(0),
              ...(liveStatus === 'completed' ? { asset: asset('live') } : {}),
            },
            {
              id: 'gen-mid',
              status: 'generating',
              started_at: iso(20000),
              updated_at: iso(0),
            },
            {
              id: 'gen-late',
              status: 'generating',
              started_at: iso(45000),
              updated_at: iso(0),
            },
            {
              id: 'fetching-card',
              status: 'completed',
              started_at: iso(8000),
              updated_at: iso(1000),
              asset: asset('slow'),
            },
            {
              id: 'cancelled-card',
              status: 'cancelled',
              started_at: iso(6000),
              updated_at: iso(2000),
            },
          ];
          return (
            <main style={{ width: 680, margin: 24 }}>
              <button id="complete-live" type="button" onClick={() => setLiveStatus('completed')}>complete</button>
              <AssistantImages images={images} />
            </main>
          );
        }

        createRoot(document.getElementById('root')).render(<Harness />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });

  const server = createServer((request, response) => {
    if (request.url === '/app.js' || request.url === '/app.css') {
      const extension = request.url.endsWith('.js') ? '.js' : '.css';
      response.setHeader('Content-Type', extension === '.js' ? 'text/javascript' : 'text/css');
      response.end(bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents);
      return;
    }
    if (request.url?.startsWith('/api/v1/attachments/artifact_slow')) {
      void fetchGate.then(() => {
        response.writeHead(200, { 'Content-Type': 'image/png' }).end(testPng());
      });
      return;
    }
    if (request.url?.startsWith('/api/v1/attachments/')) {
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(testPng());
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>',
    );
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    releaseFetch?.();
    return new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  });

  const page = await browser.newPage({ viewport: { width: 900, height: 1100 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  const cards = page.locator('.assistant-image-card');
  await cards.nth(4).waitFor();

  // 1. Generating cards show staged copy, progressive blur, distinct stagger offsets, and active aura/progress.
  assert.equal(await cards.nth(0).getAttribute('data-phase'), 'generating');
  assert.equal(await cards.nth(1).getAttribute('data-phase'), 'generating');
  assert.equal(await cards.nth(2).getAttribute('data-phase'), 'generating');
  assert.match(await cards.nth(0).locator('.assistant-image-placeholder-text').innerText(), /图片生成中/);
  assert.match(await cards.nth(1).locator('.assistant-image-placeholder-text').innerText(), /细节绘制中/);
  assert.match(await cards.nth(2).locator('.assistant-image-placeholder-text').innerText(), /即将完成/);

  const blurs = await cards.evaluateAll(nodes =>
    nodes.slice(0, 3).map(node => getComputedStyle(node).getPropertyValue('--assistant-image-blur').trim()),
  );
  assert.ok(parseInt(blurs[0]!, 10) > parseInt(blurs[1]!, 10), `expected blur to tighten from early (${blurs[0]}) to mid (${blurs[1]})`);
  assert.ok(parseInt(blurs[1]!, 10) > parseInt(blurs[2]!, 10), `expected blur to tighten from mid (${blurs[1]}) to late (${blurs[2]})`);

  const staggers = await cards.evaluateAll(nodes =>
    nodes.slice(0, 3).map(node => getComputedStyle(node).getPropertyValue('--assistant-image-stagger').trim()),
  );
  assert.equal(new Set(staggers).size, 3, `expected distinct stagger delays, got ${staggers.join(', ')}`);

  assert.equal(await cards.nth(0).locator('.assistant-image-status-icon').getAttribute('data-spinning'), 'true');
  assert.equal(await cards.nth(0).locator('.assistant-image-progress').getAttribute('data-phase'), 'generating');

  // 2. Fetching card is distinct from generating: phase="fetching", sparkle hidden, clean loading label.
  assert.equal(await cards.nth(3).getAttribute('data-phase'), 'fetching');
  assert.equal(await cards.nth(3).locator('.assistant-image-placeholder-text').innerText(), '正在载入图片');
  assert.equal(await cards.nth(3).locator('.assistant-image-progress').getAttribute('data-phase'), 'fetching');
  assert.equal(await cards.nth(3).locator('.assistant-image-sparkle').evaluate(el => getComputedStyle(el).opacity), '0');

  // 3. Cancelled card has idle progress bar and non-spinning status icon.
  assert.equal(await cards.nth(4).getAttribute('data-phase'), 'cancelled');
  assert.equal(await cards.nth(4).locator('.assistant-image-progress').getAttribute('data-phase'), 'idle');
  assert.equal(await cards.nth(4).locator('.assistant-image-status-icon').getAttribute('data-spinning'), 'false');

  if (process.env.CROSSNODE_UI_EVIDENCE) {
    await fs.mkdir(process.env.CROSSNODE_UI_EVIDENCE, { recursive: true });
    await page.screenshot({ path: path.join(process.env.CROSSNODE_UI_EVIDENCE, 'assistant-images-generating-light.png') });
  }

  // 4. Live generating -> completed triggers freshly-generated reveal sheen; slow-fetched historical image does not.
  await page.locator('#complete-live').click();
  await cards.nth(0).locator('.assistant-image-original').waitFor();
  assert.equal(await cards.nth(0).getAttribute('data-phase'), 'ready');
  assert.equal(await cards.nth(0).getAttribute('data-freshly-generated'), 'true');
  assert.equal(await cards.nth(0).locator('.assistant-image-reveal-flash').count(), 1);
  assert.equal(await cards.nth(0).locator('.assistant-image-status-icon').getAttribute('data-pop'), 'true');

  releaseFetch?.();
  await cards.nth(3).locator('.assistant-image-original').waitFor();
  assert.equal(await cards.nth(3).getAttribute('data-phase'), 'ready');
  assert.equal(await cards.nth(3).getAttribute('data-freshly-generated'), 'false');
  assert.equal(await cards.nth(3).locator('.assistant-image-reveal-flash').count(), 0);

  // 5. Reduced motion disables animations and hides sheen overlays.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reduced = await cards.nth(1).evaluate(card => {
    const blob = card.querySelector('.assistant-image-blob.is-a')!;
    const sheen = card.querySelector('.assistant-image-sheen')!;
    return {
      blobAnim: getComputedStyle(blob).animationName,
      sheenDisplay: getComputedStyle(sheen).display,
    };
  });
  assert.equal(reduced.blobAnim, 'none');
  assert.equal(reduced.sheenDisplay, 'none');

  assert.deepEqual(errors, []);
});

test('generated assistant images support right-click copy menu, inline copy button, and do not bubble to parent reply menu', { timeout: 25000 }, async t => {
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
        import { AssistantImages } from ${JSON.stringify(source + '/ui-assistant-images.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};

        window.__parentMenuCount = 0;
        window.__copiedBlobs = [];
        window.ClipboardItem = class MockClipboardItem {
          constructor(items) { this.items = items; }
        };
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            write: async (items) => {
              for (const item of items) {
                const blob = item.items['image/png'];
                window.__copiedBlobs.push({ type: blob?.type ?? null, size: blob?.size ?? 0 });
              }
            },
          },
        });

        const now = new Date().toISOString();
        const images = [{
          id: 'done-1',
          status: 'completed',
          started_at: now,
          updated_at: now,
          asset: {
            artifact_id: 'artifact_copy_1',
            asset_url: '/api/v1/attachments/artifact_copy_1?project_id=fixture',
            mime_type: 'image/png',
            bytes: 67,
            width: 400,
            height: 300,
          },
        }];

        createRoot(document.getElementById('root')).render(
          <div className="msg-agent" onContextMenu={(e) => { if (!e.defaultPrevented) window.__parentMenuCount++; }}>
            <AssistantImages images={images} />
          </div>
        );
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });

  const server = createServer((request, response) => {
    if (request.url === '/app.js' || request.url === '/app.css') {
      const extension = request.url.endsWith('.js') ? '.js' : '.css';
      response.setHeader('Content-Type', extension === '.js' ? 'text/javascript' : 'text/css');
      response.end(bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents);
      return;
    }
    if (request.url?.startsWith('/api/v1/attachments/')) {
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(testPng());
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>',
    );
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  const stage = page.locator('.assistant-image-stage');
  await page.locator('.assistant-image-original').waitFor();

  // 1. Right-clicking on the image opens the image menu (not parent reply menu) and copies PNG.
  await stage.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '查看大图' }).waitFor();
  await page.getByRole('menuitem', { name: '保存图片' }).waitFor();
  await page.getByRole('menuitem', { name: '复制图片' }).click();
  await page.waitForFunction(() => (window as any).__copiedBlobs.length === 1);
  assert.equal(await page.evaluate(() => (window as any).__parentMenuCount), 0);

  // 2. Clicking the inline "复制图片" button below the image also copies PNG directly.
  await page.locator('.assistant-image-actions').getByRole('button', { name: '复制图片' }).click();
  await page.waitForFunction(() => (window as any).__copiedBlobs.length === 2);

  // 3. Opening the viewer from the right-click menu and right-clicking inside it does not leak to parent menu.
  await stage.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '查看大图' }).click();
  const viewer = page.locator('dialog.step-image-viewer');
  await viewer.waitFor({ state: 'visible' });
  await viewer.locator('img').click({ button: 'right' });
  assert.equal(await page.evaluate(() => (window as any).__parentMenuCount), 0);

  const copied = await page.evaluate(() => (window as any).__copiedBlobs as Array<{ type: string; size: number }>);
  assert.equal(copied.length, 2);
  assert.equal(copied[0]?.type, 'image/png');
  assert.ok((copied[0]?.size ?? 0) > 0);
  assert.equal(copied[1]?.type, 'image/png');
  assert.ok((copied[1]?.size ?? 0) > 0);
  assert.deepEqual(errors, []);
});
