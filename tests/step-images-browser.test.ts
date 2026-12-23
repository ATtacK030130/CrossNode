import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { testPng } from './fixtures/png.ts';

test('image tool thumbnails stay bounded, preserve row actions and preview lazily across mouse, keyboard and narrow layouts',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const paths = ['wide.png', 'layout.png', 'missing.png', 'sheet.png', 'preview.png', 'capsule.png', 'team.png', 'scene.png'];
    const events: unknown[] = [];
    const emit = (event: unknown) => events.push({ sequence: events.length + 1, kind: 'native.event',
      payload: { native: { method: 'session.event', params: { event } } } });
    for (const [id, files, isError] of [['images', paths, false], ['again', ['capsule.png'], false], ['failed', ['denied.png'], true]] as const) {
      emit({ type: 'tool/call', data: { callId: id, name: 'mcp__crossnode__images_read', arguments: JSON.stringify({ paths: files }) } });
      emit({ type: 'tool/result', data: { message: { toolCallId: id, isError, content: [{ type: 'text',
        text: JSON.stringify(isError ? { error: { code: 'NOT_FOUND', message: 'Missing' } } : { data: { files: files.map(path => ({ path })) } }),
      }] } } });
    }
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useState} from 'react';import{createRoot}from'react-dom/client';
      import{TurnSteps}from${JSON.stringify(source + '/ui-steps.tsx')};
      import{StepImages}from${JSON.stringify(source + '/ui-step-images.tsx')};
      import${JSON.stringify(source + '/styles.css')};import${JSON.stringify(source + '/styles-chat.css')};
      import${JSON.stringify(source + '/styles-theme.css')};
      const originalFetch=window.fetch;
      window.fetch=async(url,options)=>{if(!options?.body)return originalFetch(url,options);const req=JSON.parse(options.body);
        if(req.method!=='sessions.events')throw Error('Unexpected RPC');
        return new Response(JSON.stringify({ok:true,api_version:'1',request_id:req.request_id,data:req.params.after?[]:${JSON.stringify(events)}}),{headers:{'Content-Type':'application/json'}});};
      const root=createRoot(document.getElementById('root'));window.dispose=()=>root.unmount();
      function Corner(){const[images,setImages]=useState([{path:'missing.png'},{path:'wide.png'}]);
        window.prependCorner=()=>setImages(items=>[{path:'arrived.png'},...items]);
        window.resetCorner=()=>setImages([{path:'missing.png'},{path:'wide.png'}]);
        return <StepImages projectId="project" images={images}/>;}
      const inlinePng=${JSON.stringify(testPng().toString('base64'))};
      root.render(<><main style={{margin:'24px auto',width:'min(700px, calc(100vw - 32px))'}}>
        <h3 style={{fontWeight:500}}>Crossnode · 图片读取</h3><TurnSteps projectId="project" provider="dsh" sessionId="session" live={false}/>
        <div id="remote-fallback"><StepImages projectId="project" images={[
          {path:'/tmp/remote/broken.png'},
          {path:'/tmp/remote/5.png',inline:{mime_type:'image/png',base64:inlinePng}},
        ]}/></div>
        <button id="outside" style={{position:'fixed',bottom:8,left:8}}>继续对话</button></main>
        <div id="corner" style={{position:'fixed',bottom:8,right:8,width:180,display:'flex',justifyContent:'flex-end'}}>
          <Corner/></div></>);
    ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
      loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
    const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
    const actualImage = await fs.readFile('output/promo/gasolina-v9-probe/review/capsule-40.60.png').catch(() => null);
    const image = actualImage ?? testPng();
    const loaded: string[] = [];
    const fullLoaded: string[] = [];
    let missingAvailable = false;
    const server = createServer((request, response) => {
      if (request.url?.startsWith('/api/v1/project-image-preview?')) {
        const url = new URL(request.url, 'http://localhost');
        assert.equal(url.searchParams.get('project_id'), 'project');
        const file = url.searchParams.get('path')!; loaded.push(file);
        if (url.searchParams.get('view') === 'full') fullLoaded.push(file);
        if (file === 'missing.png' && !missingAvailable) { response.writeHead(404, { 'Cache-Control': 'no-store' }).end(); return; }
        if (file === '/tmp/remote/broken.png') { response.writeHead(403, { 'Cache-Control': 'no-store' }).end(); return; }
        if (file === 'wide.png') { response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="200"><rect width="1000" height="200" fill="#3f472b"/><text x="50" y="125" font-size="65" fill="#f4e7a7">Sprite sheet · 5 frames</text></svg>'); return; }
        if (!actualImage && url.searchParams.get('view') === 'full') { response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="720"><rect width="1200" height="720" fill="#57432b"/><text x="120" y="360" font-size="72" fill="#f4e7a7">Full image fixture</text></svg>'); return; }
        response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(image); return;
      }
      if (request.url === '/app.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
      else if (request.url === '/app.css') response.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
      else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN" data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const browser = await chromium.launch({ channel: 'msedge', headless: true }); t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
    const errors: string[] = [];page.on('pageerror', error => errors.push(error.message));page.setDefaultTimeout(5000);
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    const summary = page.locator('.steps-heading');
    await summary.locator('.step-image-trigger').first().waitFor();
    assert.equal(await summary.locator('.step-image-trigger').count(), 3);
    assert.equal(await summary.locator('.step-image-more').innerText(), '+5', 'repeated reads are deduplicated and failed reads excluded');
    await summary.locator('img').first().waitFor();
    // Laid out as in Claude Code: "+N", then square tiles, closing the row at its right edge.
    assert.deepEqual(await summary.locator('.step-image-trigger img').evaluateAll(nodes => nodes.map(node => (node as HTMLImageElement).alt)),
      ['capsule.png', 'team.png', 'scene.png'], 'the newest images stay visible');
    const layout = await summary.evaluate(node => {
      const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
      const more = box('.step-image-more'), tile = box('.step-image-trigger'), group = box('.step-images');
      return { moreFirst: more.right <= tile.left, size: [tile.width, tile.height], endGap: Math.abs(node.getBoundingClientRect().right - group.right),
        fit: getComputedStyle(node.querySelector('.step-image-trigger img')!).objectFit };
    });
    assert.deepEqual(layout, { moreFirst: true, size: [24, 24], endGap: 0, fit: 'cover' });
    // Unpreviewable remote/project-outside thumbnail hides itself, while inline tool-returned image loads directly.
    const remoteFallback = page.locator('#remote-fallback');
    await page.waitForFunction(() => document.querySelectorAll('#remote-fallback .step-image-trigger').length === 1);
    assert.equal(await remoteFallback.locator('.step-image-trigger img').getAttribute('alt'), '5.png');
    assert.match(await remoteFallback.locator('.step-image-trigger img').getAttribute('src') ?? '', /^data:image\/png;base64,/);
    assert.ok(!loaded.includes('/tmp/remote/5.png'), 'inline image does not call project-image-preview');
    assert.ok(!loaded.includes('layout.png') && !loaded.includes('denied.png'), 'hidden image files are not eagerly requested');
    assert.equal(await page.locator('.step-line button, .steps-head button').count(), 0);
    const first = summary.locator('.step-image-trigger').first();
    await first.hover();
    const dialog = page.getByRole('dialog', { name: 'Image preview' });
    await dialog.locator('[data-image-state="ready"]').waitFor();
    assert.match(await dialog.innerText(), /capsule\.png\s+6 of 8/);
    assert.equal(await dialog.getByRole('button', { name: /关闭/ }).count(), 0, 'small hover has no close control');
    assert.equal(fullLoaded.length, 0, 'hover never requests the full-size resource');
    await dialog.hover(); await page.waitForTimeout(190);
    assert.equal(await dialog.count(), 1, 'pointer can cross the hover gap into the card');
    const artifactDir = path.resolve('.scratch/step-images-ui-20261103');await fs.mkdir(artifactDir, { recursive: true });
    await page.screenshot({ path: path.join(artifactDir, 'collapsed-hover.png') });
    await page.mouse.move(20, 400); await dialog.waitFor({ state: 'detached' });
    await first.hover();
    await page.waitForFunction(() => !document.querySelector('.step-image-preview')!.getAnimations().length);
    const stage = (await dialog.boundingBox())!;
    await summary.locator('.step-image-trigger').nth(1).hover();
    assert.match(await dialog.innerText(), /team.png/);
    await page.waitForFunction(() => {
      const tile = document.querySelectorAll('.steps-heading .step-image-trigger')[1].getBoundingClientRect();
      return Math.abs(document.querySelector('.step-image-preview')!.getBoundingClientRect().right - tile.right) < 1;
    });
    const moved = (await dialog.boundingBox())!;
    assert.deepEqual([moved.width, moved.height, moved.y], [stage.width, stage.height, stage.y], 'the open card follows the pointer without changing size');
    await page.mouse.move(20, 400); await dialog.waitFor({ state: 'detached' });
    await first.click();
    assert.equal(await summary.locator('.steps-head').getAttribute('aria-expanded'), 'false', 'thumbnail clicks never toggle the tool list');
    const viewer = page.getByRole('dialog', { name: '查看大图', exact: true });
    await viewer.locator('img').waitFor();
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.naturalWidth > 360);
    assert.deepEqual([...new Set(fullLoaded)], ['capsule.png'], 'only the clicked full image is loaded');
    assert.equal(await dialog.count(), 0);
    assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
    await viewer.press('Escape');await page.waitForTimeout(130);
    assert.equal(await dialog.count(), 0, 'closing while the pointer stays over the thumbnail does not reopen hover');
    await first.click();
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    await viewer.getByRole('button', { name: '按 100% 查看', exact: true }).click();
    assert.equal(await viewer.locator('.step-image-viewer-viewport').getAttribute('data-zoom'), 'zoomed');
    let before = (await viewer.locator('img').boundingBox())!;
    await viewer.getByRole('button', { name: '放大图片', exact: true }).click();
    assert.ok((await viewer.locator('img').boundingBox())!.width > before.width);
    await viewer.locator('img').click({ position: { x: 100, y: 100 } });
    assert.equal(await viewer.count(), 1, 'clicking a zoomed image does not count as a backdrop click');
    await viewer.getByRole('button', { name: '适应窗口', exact: true }).click();
    await page.screenshot({ path: path.join(artifactDir, 'large-viewer.png') });
    await viewer.press('Tab');
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.step-image-viewer')));
    await viewer.press('ArrowRight');
    await viewer.locator('img[alt="team.png"]').waitFor();
    await viewer.press('ArrowLeft');
    await viewer.locator('img[alt="capsule.png"]').waitFor();
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    await viewer.press('Escape');assert.equal(await viewer.count(), 0);
    assert.equal(await page.evaluate(() => document.body.style.overflow), '');
    assert.equal(await dialog.count(), 0, 'restoring trigger focus does not reopen hover');
    await page.locator('#corner .step-image-trigger').hover();
    assert.equal(await dialog.count(), 1, 'only one group may show a preview');
    await dialog.locator('[data-image-state="ready"]').waitFor();
    let box = (await dialog.boundingBox())!;
    const corner = (await page.locator('#corner').boundingBox())!;
    assert.ok(box.y + box.height <= corner.y && box.x >= 0 && box.x + box.width <= 1000);
    assert.ok((await dialog.locator('img').boundingBox())!.height < 90, 'wide sheets keep their natural short aspect ratio');
    await page.locator('#corner .step-image-trigger').click();
    await viewer.locator('img[alt="wide.png"]').waitFor();
    await page.evaluate(() => (window as any).prependCorner());
    assert.match(await viewer.innerText(), /wide.png/);
    assert.match(await viewer.innerText(), /3\/3/);
    assert.ok(!fullLoaded.includes('arrived.png'), 'new parallel receipts do not change the selected image');
    await page.evaluate(() => (window as any).resetCorner());
    await viewer.locator('.step-image-viewer-viewport').click({ position: { x: 4, y: 4 } });
    assert.equal(await viewer.count(), 0, 'clicking the empty canvas closes the viewer');
    await page.locator('#outside').click();assert.equal(await dialog.count(), 0);
    await first.focus();await first.press('Enter');
    await viewer.press('ArrowRight');assert.match(await viewer.innerText(), /7\/8/);
    await viewer.press('Escape');assert.equal(await viewer.count(), 0);
    await summary.locator('.step-image-more').click();assert.match(await viewer.innerText(), /1\/8/);
    await viewer.getByRole('button', { name: '下一张图片', exact: true }).click();
    assert.match(await viewer.innerText(), /2\/8/);
    await viewer.getByRole('button', { name: '关闭大图', exact: true }).click();
    await summary.locator('.steps-head').click();
    assert.equal(await summary.locator('.step-images').count(), 0);
    const row = page.locator('.step').first();
    assert.equal(await row.locator('.step-image-trigger').count(), 3);
    await row.locator('.step-image-trigger').first().click();
    assert.equal(await row.locator('.step-line').getAttribute('aria-expanded'), 'false');
    await viewer.press('Escape');
    await row.locator('.step-line').click();
    assert.equal(await row.locator('.step-line').getAttribute('aria-expanded'), 'true');
    await row.locator('.step-image-trigger').first().hover();
    await page.screenshot({ path: path.join(artifactDir, 'expanded-hover.png') });
    await page.locator('main').evaluate(element => { element.style.width = '620px'; });
    await row.locator('.step-image-trigger').first().hover();
    await page.waitForFunction(() => {
      const trigger = document.querySelector('.step .step-image-trigger')!.getBoundingClientRect();
      const card = document.querySelector('.step-image-preview')!.getBoundingClientRect();
      return Math.abs(card.right - trigger.right) < 2;
    });
    assert.equal(await row.locator('.step-image-trigger').count(), 3, 'pane resizing repositions even when visible image count stays unchanged');
    await page.locator('main').evaluate(element => { element.style.width = 'min(700px, calc(100vw - 32px))'; });
    await page.setViewportSize({ width: 375, height: 650 });
    await row.locator('.step-image-trigger').first().hover();
    await page.waitForTimeout(80);
    // Thumbnails follow the row's own width: under 340px one, under 520px two.
    const rowWidth = await row.locator('.step-row-heading').evaluate(element => element.clientWidth);
    assert.ok(rowWidth < 520, 'a phone-width row is narrow');
    assert.equal(await row.locator('.step-image-trigger').count(), rowWidth < 340 ? 1 : 2);
    box = (await dialog.boundingBox())!;
    assert.ok(box.x >= 8 && box.x + box.width <= 367 && box.y >= 8 && box.y + box.height <= 642);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.screenshot({ path: path.join(artifactDir, 'narrow-hover.png') });
    await dialog.getByRole('button', { name: 'Open full image', exact: true }).click();
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    box = (await viewer.boundingBox())!; assert.ok(box.width <= 375 && box.height <= 650);
    await page.screenshot({ path: path.join(artifactDir, 'narrow-large-viewer.png') });
    await viewer.press('Escape');
    await page.locator('#corner .step-image-more').click();
    await viewer.getByText('图片暂不可用', { exact: true }).waitFor();
    missingAvailable = true;
    await viewer.getByRole('button', { name: '重新加载', exact: true }).click();
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    await page.evaluate(() => (window as any).dispose());
    assert.equal(await dialog.count(), 0, 'changing conversation/unmount removes the portal');
    assert.equal(await viewer.count(), 0);assert.equal(await page.evaluate(() => document.body.style.overflow), '');
    assert.deepEqual(errors, []);
  });

test('an animated image plays in its tile, the hover card and the viewer, while its receipt stays a still',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const animated = await fs.readFile('docs/assets/card-claude.webp');
    const width = animated.readUIntLE(24, 3) + 1, height = animated.readUIntLE(27, 3) + 1;
    const artifact = (id: string) => ({ id: 'artifact_' + id, sha256: 'sha256:' + 'b'.repeat(64), mime_type: 'image/png', bytes: 70 });
    const images = [
      { path: 'overwritten.webp', artifact: artifact('overwritten') },
      { path: 'still.webp', artifact: artifact('still') },
      { path: 'card.webp', artifact: artifact('card') },
    ];
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { StepImages } from ${JSON.stringify(source + '/ui-step-images.tsx')};
      import ${JSON.stringify(source + '/styles.css')};
      import ${JSON.stringify(source + '/styles-chat.css')};
      import ${JSON.stringify(source + '/styles-theme.css')};
      createRoot(document.getElementById('root')!).render(<><main style={{ margin: 24, width: 700, display: 'flex' }}>
        <StepImages projectId="project" images={${JSON.stringify(images)}} /></main>
        <div id="scroller" style={{ height: 100, width: 700, overflow: 'auto' }}><div style={{ height: 2000 }} />
          <StepImages projectId="project" images={${JSON.stringify([
            { path: 'huge.webp', artifact: artifact('huge') }, { path: 'below.webp', artifact: artifact('below') }])}} /></div></>);
    ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
      loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
    const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
    const still = Buffer.from(animated); still[20] &= ~0x02;
    const media: Array<[string, string | undefined]> = [];
    const server = createServer((request, response) => {
      const url = new URL(request.url!, 'http://localhost');
      if (url.pathname === '/api/v1/project-media') {
        const file = url.searchParams.get('path')!, body = file === 'still.webp' ? still : animated;
        const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
        media.push([file, request.headers.range]);
        if (range) response.writeHead(206, { 'Content-Type': 'image/webp', 'Content-Range': `bytes ${range[1]}-${range[2]}/${file === 'huge.webp' ? 9 * 1024 * 1024 : body.length}` })
          .end(body.subarray(Number(range[1]), Number(range[2]) + 1));
        else response.writeHead(200, { 'Content-Type': 'image/webp' }).end(body);
        return;
      }
      if (url.pathname.startsWith('/api/v1/attachments/')) {
        // The still of the overwritten file has another shape than the file now on disk.
        const [w, h] = url.pathname.endsWith('overwritten') ? [900, 200] : [width, height];
        response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#57432b"/></svg>`);
        return;
      }
      if (url.pathname === '/app.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
      else if (url.pathname === '/app.css') response.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
      else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 900, height: 600 }, reducedMotion: 'no-preference' });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));page.setDefaultTimeout(8000);
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.waitForFunction(() => document.querySelectorAll('main .step-image-mini[data-image-state="ready"]').length === 3);
    const tiles = page.locator('main .step-image-trigger'), stage = page.locator('.step-image-stage');
    const moves = async (target: typeof stage) => {
      const frame = await target.screenshot();
      for (let attempt = 0; attempt < 30; attempt++) {
        await page.waitForTimeout(150);
        if (!frame.equals(await target.screenshot())) return true;
      }
      return false;
    };
    await tiles.nth(2).locator('[data-playing="1"]').waitFor();
    assert.ok(await moves(tiles.nth(2)), 'the tile itself plays');
    const tile = await tiles.nth(2).evaluate(node => {
      const motion = node.querySelector('.step-image-motion')!, box = motion.getBoundingClientRect(), outer = node.getBoundingClientRect();
      return { size: [outer.width, outer.height], covers: box.width === node.clientWidth && box.height === node.clientHeight, fit: getComputedStyle(motion).objectFit };
    });
    assert.deepEqual(tile, { size: [24, 24], covers: true, fit: 'cover' }, 'playing leaves the tile as it was');
    await page.waitForFunction(() => (document.querySelector('main .step-image-motion') as HTMLImageElement)?.naturalWidth > 0);
    assert.equal(await page.locator('main [data-playing]').count(), 1, 'the still and the overwritten file do not play');

    assert.ok(!media.some(([file]) => file === 'below.webp' || file === 'huge.webp'), 'nothing is fetched for tiles out of view');
    await page.locator('#scroller').evaluate(node => { node.scrollTop = node.scrollHeight; });
    await page.locator('#scroller [data-playing="1"]').waitFor();
    await page.waitForTimeout(200);
    assert.deepEqual(media.filter(([file]) => file === 'huge.webp'), [['huge.webp', 'bytes=0-63']], 'a tile does not download a large original');

    await tiles.nth(2).hover();
    await page.locator('.step-image-stage[data-playing="1"]').waitFor();
    assert.ok(await moves(stage), 'the hover card shows moving frames');

    await tiles.nth(1).hover();
    await page.locator('.step-image-stage[data-image-state="ready"] img[alt="still.webp"]').waitFor();
    await page.waitForTimeout(250);
    assert.deepEqual(media.filter(([file]) => file === 'still.webp'), [['still.webp', 'bytes=0-63']], 'a still costs one small range request');
    assert.equal(await page.locator('.step-image-stage[data-playing]').count(), 0);

    await tiles.nth(0).hover();
    await page.locator('img[alt="overwritten.webp"]').last().waitFor();
    await page.waitForFunction(() => (document.querySelector('.step-image-stage .step-image-motion') as HTMLImageElement)?.naturalWidth > 0);
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.step-image-stage[data-playing]').count(), 0, 'a file overwritten since the read never replaces what the agent saw');

    await tiles.nth(2).click();
    const viewer = page.locator('.step-image-viewer');
    await viewer.locator('img').waitFor();
    assert.match(await viewer.locator('img').getAttribute('src') ?? '', /project-media\?project_id=project&path=card\.webp/);
    assert.match(await viewer.innerText(), /当前文件/);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    media.length = 0;
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('main .step-image-mini[data-image-state="ready"]').length === 3);
    await page.waitForTimeout(250);
    assert.equal(media.length, 0, 'reduced motion keeps tiles still');
    assert.deepEqual(errors, []);
  });

test('step thumbnails survive conversation switch remounts even after temp files are deleted or an artifact load briefly fails',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { StepImages } from ${JSON.stringify(source + '/ui-step-images.tsx')};
      import ${JSON.stringify(source + '/styles.css')};
      import ${JSON.stringify(source + '/styles-chat.css')};
      import ${JSON.stringify(source + '/styles-theme.css')};
      const images = [
        { path: 'temp-shot.png' },
        { path: 'persisted.png', artifact: { id: 'artifact_persisted', sha256: 'sha256:' + 'a'.repeat(64), mime_type: 'image/png', bytes: 70 } },
      ];
      function App() {
        const [conv, setConv] = useState<'a' | 'b'>('a');
        (window as any).switchConv = (next: 'a' | 'b') => setConv(next);
        return <main style={{ margin: 24, width: 600 }}>
          {conv === 'a'
            ? <div id="conv-a"><StepImages key="conv-a" projectId="project" images={images} /></div>
            : <div id="conv-b">Other conversation</div>}
        </main>;
      }
      createRoot(document.getElementById('root')!).render(<App />);
    ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
      loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
    const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
    const image = testPng();
    let tempDeleted = false;
    let failArtifactOnce = false;
    const server = createServer((request, response) => {
      if (request.url?.startsWith('/api/v1/project-image-preview?')) {
        if (tempDeleted) { response.writeHead(404, { 'Cache-Control': 'no-store' }).end(); return; }
        response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(image);
        return;
      }
      if (request.url?.startsWith('/api/v1/attachments/artifact_persisted')) {
        if (failArtifactOnce) {
          failArtifactOnce = false;
          response.writeHead(503, { 'Cache-Control': 'no-store' }).end();
          return;
        }
        response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(image);
        return;
      }
      if (request.url === '/app.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
      else if (request.url === '/app.css') response.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
      else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

    // Wait for both thumbnails to load in conversation A.
    await page.waitForFunction(() => document.querySelectorAll('#conv-a [data-image-state="ready"]').length === 2);

    // Switch to conversation B; meanwhile the temp file is deleted and the artifact hits a transient 503 on first retry.
    await page.evaluate(() => (window as any).switchConv('b'));
    await page.locator('#conv-b').waitFor();
    tempDeleted = true;
    failArtifactOnce = true;

    // Switch back to conversation A: both thumbnails must remain visible and ready!
    await page.evaluate(() => (window as any).switchConv('a'));
    await page.waitForFunction(() => document.querySelectorAll('#conv-a [data-image-state="ready"]').length === 2);
    assert.equal(await page.locator('#conv-a .step-image-trigger').count(), 2);
    assert.deepEqual(errors, []);
  });

test('historical unbacked path-only previews with deleted temp files probe quietly without flashing loading boxes and skip repeat 404 storms',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { StepImages } from ${JSON.stringify(source + '/ui-step-images.tsx')};
      import ${JSON.stringify(source + '/styles.css')};
      import ${JSON.stringify(source + '/styles-chat.css')};
      import ${JSON.stringify(source + '/styles-theme.css')};
      const deletedGroup = [
        { path: '.tmp-kyoto-shots/t1-overview-dusk.png' },
        { path: '.tmp-kyoto-shots/t2-street-dusk.png' },
        { path: '.tmp-kyoto-shots/t3-rooftop-dusk.png' },
        { path: '.tmp-kyoto-shots/t4-overview-midnight.png' },
      ];
      function App() {
        const [conv, setConv] = useState<'old' | 'other'>('old');
        (window as any).switchConv = (next: 'old' | 'other') => setConv(next);
        return <main style={{ margin: 24, width: 600 }}>
          {conv === 'old'
            ? <div id="conv-old">
                <span>Viewed t1-overview-dusk.png</span>
                <StepImages key="summary" projectId="project" images={deletedGroup} />
                <StepImages key="row" projectId="project" images={[deletedGroup[0]]} />
              </div>
            : <div id="conv-other">Other conversation</div>}
        </main>;
      }
      createRoot(document.getElementById('root')!).render(<App />);
    ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
      loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
    const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
    let previewRequests = 0;
    let release404!: () => void;
    const gate404 = new Promise<void>(resolve => { release404 = resolve; });
    const server = createServer((request, response) => {
      if (request.url?.startsWith('/api/v1/project-image-preview?')) {
        previewRequests += 1;
        void gate404.then(() => {
          if (!response.writableEnded) response.writeHead(404, { 'Cache-Control': 'no-store' }).end();
        });
        return;
      }
      if (request.url === '/app.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
      else if (request.url === '/app.css') response.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
      else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

    // While slow 404 responses are still in flight, unbacked path-only groups stay invisible (opacity: 0) instead of flashing eye boxes / +1 badges.
    await page.waitForFunction(() => document.querySelectorAll('#conv-old .step-images').length === 2);
    const opacities = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#conv-old .step-images')).map(el => getComputedStyle(el).opacity),
    );
    assert.deepEqual(opacities, ['0', '0']);

    // Release 404s: all missing thumbnails collapse cleanly to 0 elements.
    release404();
    await page.waitForFunction(() => document.querySelectorAll('#conv-old .step-images').length === 0);
    const initialRequests = previewRequests;
    assert.ok(initialRequests > 0);

    // Switching away and back to the historical conversation skips re-requesting confirmed-missing previews.
    await page.evaluate(() => (window as any).switchConv('other'));
    await page.locator('#conv-other').waitFor();
    await page.evaluate(() => (window as any).switchConv('old'));
    await page.locator('#conv-old').waitFor();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('#conv-old .step-images').count(), 0);
    assert.equal(previewRequests, initialRequests, 'remounting known-missing historical previews does not repeat 404 HTTP requests');
    assert.deepEqual(errors, []);
  });
