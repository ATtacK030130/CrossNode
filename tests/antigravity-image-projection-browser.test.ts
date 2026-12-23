import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { testPng } from './fixtures/png.ts';

test('Antigravity Host receipt thumbnails survive refresh and open immutable tool-returned images', async t => {
  const bytes = testPng();
  const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const requestId = randomUUID();
  const events = [{ sequence: 1, kind: 'host.tool_result', payload: {
    tool: 'images_read', input: { paths: ['red.png'] }, result: { data: {} }, projection: {
      source: 'host_tool_receipt', version: 1, receipt_id: 'fixture-grant/' + requestId, request_id: requestId,
      images: [{ path: 'red.png', artifact: { id: 'artifact_isolated', sha256, mime_type: 'image/png', bytes: bytes.length } }],
    },
  } }];
  events.push({ ...events[0], sequence: 2 });
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import{buildSteps}from${JSON.stringify(source + '/lib-steps.ts')};
    import{StepImages}from${JSON.stringify(source + '/ui-step-images.tsx')};
    const steps=buildSteps('antigravity',${JSON.stringify(events)},true);
    createRoot(document.getElementById('root')).render(<div style={{margin:80,width:600}}><StepImages projectId="fixture" images={steps.flatMap(s=>s.images??[])}/></div>);
  ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic' });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const imageRequests: string[] = [];
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/api/v1/attachments/')) {
      imageRequests.push(request.url);
      assert.equal(new URL(request.url, 'http://fixture').searchParams.get('project_id'), 'fixture');
      response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(bytes);
    } else if (request.url === '/app.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
    else if (request.url === '/app.css') response.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    else if (request.url?.startsWith('/api/')) { response.writeHead(400).end(); }
    else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html lang="zh-CN" data-locale="zh-CN"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 720 } });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const evidence = path.resolve('.scratch/antigravity-bridge-20261111');
  await fs.mkdir(evidence, { recursive: true });
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  for (let round = 0; round < 2; round++) {
    const trigger = page.locator('.step-image-trigger');
    await trigger.waitFor();
    assert.equal(await trigger.count(), 1, 'receipt replay remains one thumbnail');
    await trigger.hover();
    const preview = page.getByRole('dialog', { name: 'Image preview' });
    await preview.locator('[data-image-state="ready"]').waitFor();
    assert.equal((await preview.innerText()).trim(), 'red.png', 'a lone image needs no position');
    const src = await preview.locator('img').getAttribute('src');
    assert.match(src!, /^\/api\/v1\/attachments\/artifact_isolated\?project_id=fixture$/);
    if (!round) await page.screenshot({ path: path.join(evidence, 'image-hover-browser.png') });
    await trigger.click();
    await page.locator('.step-image-viewer').waitFor();
    assert.match(await page.locator('.step-image-viewer img').getAttribute('src') ?? '', /attachments\/artifact_isolated/);
    assert.match(await page.locator('.step-image-viewer').innerText(), /工具返回图片|Tool-returned image/);
    await page.keyboard.press('Escape');
    if (!round) await page.reload();
  }
  assert.deepEqual(errors, []);
  assert.ok(imageRequests.length >= 2, 'refresh reloads the persisted asset; hover/viewer may reuse decoded bytes');
  await page.screenshot({ path: path.join(evidence, 'image-thumbnail-browser.png') });
});
