import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('message and pending attachment images preview in-app without opening popups or upscaling small images',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { MessageAttachments, PendingAttachments } from ${JSON.stringify(source + '/ui-chat-attachments.tsx')};
          import ${JSON.stringify(source + '/styles.css')};
          import ${JSON.stringify(source + '/styles-theme.css')};
          import ${JSON.stringify(source + '/styles-file-viewer.css')};
          const attachments = [
            { artifact_id: 'artifact_small', name: 'small-shot.png', bytes: 1200, mime_type: 'image/png', kind: 'image' },
            { artifact_id: 'artifact_large', name: 'large-shot.png', bytes: 48000, mime_type: 'image/png', kind: 'image' },
            { artifact_id: 'artifact_doc', name: 'notes.txt', bytes: 300, mime_type: 'text/plain', kind: 'file' },
          ];
          const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((letter, index) => ({
            artifact_id: index % 2 ? 'artifact_large' : 'artifact_small', name: 'deck-' + letter + '.png', bytes: 1000, mime_type: 'image/png', kind: 'image',
          }));
          const pending = {
            items: [{
              key: 'pending-1',
              requestId: 'req-1',
              file: new File([], 'draft-preview.png', { type: 'image/png' }),
              preview: '/api/v1/attachments/artifact_small?project_id=project',
              state: 'ready',
              artifact: attachments[0],
            }],
            error: '',
            reportError: () => {},
            dismissError: () => {},
            add: () => {},
            remove: () => {},
            clear: () => {},
            retry: () => {},
            ready: true,
            ids: ['artifact_small'],
          };
          createRoot(document.getElementById('root')!).render(
            <main style={{ margin: '24px auto', width: 720 }}>
              <MessageAttachments projectId="project" attachments={attachments} />
              <PendingAttachments value={pending} />
              <section id="deck" style={{ marginTop: 40 }}><MessageAttachments projectId="project" attachments={many} /></section>
              <section id="compact" style={{ marginTop: 40 }}><MessageAttachments compact projectId="project" attachments={many} /></section>
            </main>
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
    const smallSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#2d4f3e"/></svg>';
    const largeSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="2535" height="1365"><rect width="2535" height="1365" fill="#4f2d3e"/></svg>';
    const server = createServer((request, response) => {
      if (request.url?.startsWith('/api/v1/attachments/artifact_small')) {
        response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(smallSvg);
      } else if (request.url?.startsWith('/api/v1/attachments/artifact_large')) {
        response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(largeSvg);
      } else if (request.url === '/app.js') {
        response.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' }).end(js);
      } else if (request.url === '/app.css') {
        response.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(css);
      } else {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          '<!doctype html><html data-locale="zh-CN" data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>',
        );
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const browser = await chromium.launch({ channel: 'msedge', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    const errors: string[] = [];
    let popups = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('popup', () => { popups++; });
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

    assert.equal(await page.locator('.message-attachments a[target="_blank"]').count(), 0, 'attachments never use target=_blank');
    const firstTrigger = page.locator('main > .message-attachments .attachment-image').first();
    const thumbBox = (await firstTrigger.boundingBox())!;
    assert.ok(thumbBox.width <= 64 && thumbBox.height <= 64, `message images render as small thumbnails (got ${thumbBox.width}x${thumbBox.height})`);
    await firstTrigger.click();
    const viewer = page.getByRole('dialog', { name: '查看大图', exact: true });
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    assert.equal(popups, 0, 'clicking an image attachment never opens a browser popup');
    assert.match(await viewer.innerText(), /small-shot\.png/);
    assert.match(await viewer.innerText(), /1\/2/);
    assert.equal(await viewer.getByRole('button', { name: '复制图片', exact: true }).count(), 1);
    assert.equal(await viewer.locator('a[download="small-shot.png"]').count(), 1);

    const smallBox = (await viewer.locator('img').boundingBox())!;
    assert.ok(smallBox.width <= 241 && smallBox.height <= 161, `small images must not upscale in fit mode (got ${smallBox.width}x${smallBox.height})`);

    await viewer.press('ArrowRight');
    await viewer.locator('img[alt="large-shot.png"]').waitFor();
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    assert.match(await viewer.innerText(), /2\/2/);
    const largeBox = (await viewer.locator('img').boundingBox())!;
    assert.ok(largeBox.width < 1000 && largeBox.height < 800, `large images fit inside viewport (got ${largeBox.width}x${largeBox.height})`);

    await viewer.press('Escape');
    assert.equal(await viewer.count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'attachment-image');

    // At fractional zoom, rounding the viewport into canvas pixels can toggle scrollbars every frame.
    await page.setViewportSize({ width: 1690, height: 910 });
    await page.evaluate(() => { document.documentElement.style.zoom = '0.9'; });
    await page.locator('main > .message-attachments .attachment-image').nth(1).click();
    await viewer.locator('img[alt="large-shot.png"]').waitFor();
    const viewport = viewer.locator('.step-image-viewer-viewport');
    const assertStable = async () => {
      const frames = await viewport.evaluate(async node => {
        const image = node.querySelector('img')!;
        const sizes = [];
        for (let i = 0; i < 10; i++) {
          await new Promise(requestAnimationFrame);
          const box = image.getBoundingClientRect();
          sizes.push([node.clientWidth, node.clientHeight, box.width, box.height]);
        }
        return sizes.slice(2);
      });
      for (const frame of frames) assert.deepEqual(frame, frames[0], 'image and viewport stay stable across frames');
      return frames[0][2];
    };
    const fitWidth = await assertStable();
    await viewer.press('-');
    assert.ok(await assertStable() < fitWidth);
    await viewer.getByRole('button', { name: '按 100% 查看' }).click();
    assert.ok(await viewport.evaluate(node => {
      node.scrollTo(50, 50);
      return node.scrollLeft > 0 && node.scrollTop > 0;
    }), 'original size still allows panning');
    await viewer.getByRole('button', { name: '适应窗口' }).click();
    assert.equal(await assertStable(), fitWidth);
    await viewer.press('Escape');
    await page.evaluate(() => { document.documentElement.style.zoom = ''; });
    await page.setViewportSize({ width: 1000, height: 800 });

    await page.locator('.chat-attachment-thumb').click();
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    assert.match(await viewer.innerText(), /draft-preview\.png/);
    await viewer.press('Escape');
    assert.equal(await viewer.count(), 0);

    // More than three images fold into a fixed-width deck; the pointer scrubs which one lifts.
    const deck = page.locator('#deck .attachment-images');
    assert.equal(await deck.getAttribute('data-folded'), '1');
    const deckBox = (await deck.boundingBox())!;
    assert.ok(deckBox.width < 6 * 60, `folded deck stays narrower than six thumbnails (got ${deckBox.width})`);
    const liftedAt = async (ratio: number) => {
      await page.mouse.move(deckBox.x + deckBox.width * ratio, deckBox.y + deckBox.height / 2);
      return page.locator('#deck .attachment-image[data-lift="top"]').getAttribute('data-index');
    };
    assert.equal(await liftedAt(0.05), '0');
    assert.equal(await liftedAt(0.55), '3');
    assert.equal(await liftedAt(0.97), '5');
    if (process.env.ATTACH_SHOT) await page.screenshot({ path: process.env.ATTACH_SHOT });
    await page.mouse.click(deckBox.x + deckBox.width * 0.55, deckBox.y + deckBox.height / 2);
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    assert.match(await viewer.innerText(), /deck-d\.png/);
    assert.match(await viewer.innerText(), /4\/6/);
    await viewer.press('Escape');
    await page.mouse.click(5, 5);
    assert.equal(await page.locator('#deck .attachment-image[data-lift]').count(), 0, 'leaving the deck lowers every card');

    // Keyboard: arrows move the lifted card, Enter opens it.
    await page.locator('#deck .attachment-image[tabindex="0"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    assert.match(await viewer.innerText(), /deck-c\.png/);
    await viewer.press('Escape');

    const compactBox = (await page.locator('#compact .attachment-image').first().boundingBox())!;
    assert.ok(compactBox.height <= 30, `compact thumbnails stay one text line tall (got ${compactBox.height})`);
    // Reproduce the Files pane ancestry. Its thumbnail's pointer-events rule must
    // not apply to buttons in the top-layer dialog, which remains a DOM descendant.
    await firstTrigger.click();
    await viewer.locator('img').waitFor({ state: 'visible' });
    await viewer.evaluate(dialog => {
      dialog.parentElement!.classList.add('file-pane-image');
      Object.defineProperty(navigator, 'clipboard', { value: { write: async () => {} } });
    });
    await viewer.getByRole('button', { name: '复制图片', exact: true }).click();
    await viewer.getByText('已复制图片', { exact: true }).waitFor();
    const download = page.waitForEvent('download');
    await viewer.locator('a[download]').click();
    assert.equal((await download).suggestedFilename(), 'small-shot.png');
    await viewer.getByText('已请求下载图片', { exact: true }).waitFor();
    await viewer.getByRole('button', { name: '放大图片' }).click();
    assert.equal(await viewer.locator('.step-image-viewer-viewport').getAttribute('data-zoom'), 'zoomed');
    await viewer.getByRole('button', { name: '缩小图片' }).click();
    await viewer.getByRole('button', { name: '适应窗口' }).click();
    assert.equal(await viewer.locator('.step-image-viewer-viewport').getAttribute('data-zoom'), 'fit');
    await viewer.locator('.step-image-viewer-close').click();
    await viewer.waitFor({ state: 'detached' });
    // In the Windows shell both entry points use a picker. Cancellation and
    // write errors must never turn into a second, automatic download.
    let automaticDownloads = 0;
    page.on('download', () => automaticDownloads++);
    await page.evaluate(() => {
      Object.defineProperty(Reflect.get(window, 'chrome'), 'webview', { value: {} });
      const calls: string[] = [];
      Object.assign(window, {
        pickerCalls: calls,
        showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
          calls.push(suggestedName);
          if (calls.length === 1) throw new DOMException('canceled', 'AbortError');
          const fail = calls.length === 2;
          return {
            createWritable: async () => {
              const chunks: BlobPart[] = [];
              return new WritableStream({
                write(chunk) { chunks.push(chunk); },
                async close() {
                  if (fail) throw new Error('disk full');
                  Reflect.set(window, 'saved', await new Blob(chunks).text());
                },
              });
            },
          };
        },
      });
    });
    await firstTrigger.click();
    const save = viewer.getByRole('button', { name: '图片另存为' });
    await save.click();
    await viewer.getByText('已取消保存', { exact: true }).waitFor();
    assert.equal(await viewer.locator('a[download]').count(), 0);
    await save.click();
    await viewer.getByText('图片保存失败，请重试', { exact: true }).waitFor();
    assert.equal(await viewer.getByText('图片已保存', { exact: true }).count(), 0);
    await viewer.locator('img').click({ button: 'right' });
    await viewer.locator('[data-item-id="save-image"]').click();
    await viewer.getByText('图片已保存', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'pickerCalls')), Array(3).fill('small-shot.png'));
    assert.equal(await page.evaluate(() => Reflect.get(window, 'saved')), smallSvg);
    await page.evaluate(() => { Reflect.set(window, 'showSaveFilePicker', undefined); });
    await save.click();
    await viewer.getByText('当前版本不支持另存为，请更新 WebView2', { exact: true }).waitFor();
    assert.equal(automaticDownloads, 0);
    assert.equal(popups, 0);
    assert.deepEqual(errors, []);
  });
