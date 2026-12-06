import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import path from 'node:path';
import fs from 'node:fs/promises';
import {testBrowser} from './helpers/browser.ts';
import {testPng} from './fixtures/png.ts';

test('child image cards preserve their source through refresh and use the existing image viewer', {timeout: 20000}, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const at = new Date().toISOString();
  const image = (id: string) => ({id, status: 'completed', started_at: at, updated_at: at,
    asset: {artifact_id: 'artifact_' + id, asset_url: '/api/v1/attachments/artifact_' + id + '?project_id=fixture',
      mime_type: 'image/png', bytes: testPng().length, width: 1, height: 1}});
  const images = [image('parent'), {...image('child'), agent_source: {native_id: 'child-thread', parent_native_id: 'root', title: '图片检查'}}];
  const output = {version: 1, status: 'completed', final_message_id: 'answer', truncated: false,
    messages: [{id: 'answer', text: '父任务正文保持原样。', channel: 'answer', status: 'complete', basis: 'protocol'}], images};
  const bundle = await build({stdin: {resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import{AssistantOutputBody}from${JSON.stringify(source + '/ui-assistant-output.tsx')};
    import${JSON.stringify(source + '/styles.css')};import${JSON.stringify(source + '/styles-theme.css')};
    createRoot(document.getElementById('root')).render(<main style={{width:680,margin:24}}><AssistantOutputBody output={${JSON.stringify(output)}} streaming={false} pendingLabel=""/></main>);
  `}, bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: {'.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty'}});
  const server = createServer((request, response) => {
    if (request.url === '/app.js' || request.url === '/app.css') {
      const extension = request.url.endsWith('.js') ? '.js' : '.css';
      response.setHeader('Content-Type', extension === '.js' ? 'text/javascript' : 'text/css');
      response.end(bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents);
    } else if (request.url?.startsWith('/api/v1/attachments/')) {
      assert.equal(new URL(request.url, 'http://fixture').searchParams.get('project_id'), 'fixture');
      response.writeHead(200, {'Content-Type': 'image/png'}).end(testPng());
    } else response.writeHead(200, {'Content-Type': 'text/html'}).end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const page = await browser.newPage({viewport: {width: 900, height: 900}});
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as {port: number}).port);
  for (let pass = 0; pass < 2; pass++) {
    await page.getByText('父任务正文保持原样。', {exact: true}).waitFor();
    const child = page.locator('.assistant-image-card[data-agent-source="child-thread"]');
    await child.locator('.assistant-image-original').waitFor();
    assert.equal(await page.locator('.assistant-image-card').count(), 2);
    assert.equal(await page.locator('.assistant-image-agent-source').count(), 1);
    assert.equal(await child.locator('.assistant-image-agent-source').innerText(), '子任务 · 图片检查');
    await child.getByRole('button', {name: '放大图片 2', exact: true}).click();
    await page.locator('.step-image-viewer').waitFor();
    assert.match(await page.locator('.step-image-viewer img').getAttribute('src') ?? '', /artifact_child/);
    await page.keyboard.press('Escape');
    if (!pass) await page.reload();
  }
  if (process.env.CROSSNODE_UI_EVIDENCE) {
    await fs.mkdir(process.env.CROSSNODE_UI_EVIDENCE, {recursive: true});
    await page.screenshot({path: path.join(process.env.CROSSNODE_UI_EVIDENCE, 'codex-child-image-source.png')});
  }
  assert.deepEqual(errors, []);
});
