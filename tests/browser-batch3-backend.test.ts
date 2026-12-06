import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { inflateSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { TaskBrowsers } from '../packages/coordinator/src/task-browsers.ts';
import { Services } from '../packages/coordinator/src/services.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { browserPoint, browserRectToCanvas } from '../packages/workbench/src/lib-browser-input.ts';

async function until(check: () => boolean | Promise<boolean>, timeout = 6000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) assert.fail('Condition did not become true before deadline.');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Pure-Node RFC 2083 PNG RGBA/RGB pixel decoder for verifying exact cropped screenshot pixels. */
function decodePng(png: Buffer): { width: number; height: number; pixel(x: number, y: number): [number, number, number] } {
  assert.equal(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), true, 'Valid PNG signature');
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idats: Buffer[] = [];
  let offset = 8;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  assert.equal(bitDepth, 8);
  assert.ok(colorType === 2 || colorType === 6, `Unsupported PNG colorType ${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idats));
  const out = Buffer.alloc(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[srcStart + i]!;
      const a = i >= bpp ? out[dstStart + i - bpp]! : 0;
      const b = y > 0 ? out[dstStart - stride + i]! : 0;
      const c = i >= bpp && y > 0 ? out[dstStart - stride + i - bpp]! : 0;
      let recon = x;
      if (filter === 1) recon = (x + a) & 0xff;
      else if (filter === 2) recon = (x + b) & 0xff;
      else if (filter === 3) recon = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (x + paeth(a, b, c)) & 0xff;
      out[dstStart + i] = recon;
    }
  }
  return {
    width,
    height,
    pixel(x: number, y: number): [number, number, number] {
      const idx = y * stride + x * bpp;
      return [out[idx]!, out[idx + 1]!, out[idx + 2]!];
    },
  };
}

test('C1 coordinate math: browserRectToCanvas is the exact inverse of browserPoint under letterboxing and HiDPI', () => {
  const frame = { width: 1600, height: 1200, viewport_width: 800, viewport_height: 600 };
  // Wide container -> horizontal letterboxing
  const container = { left: 100, top: 50, width: 1000, height: 400 };
  const cssRect = { x: 120, y: 180, width: 200, height: 60 };
  const mapped = browserRectToCanvas(cssRect, container, frame);
  assert.ok(mapped);
  const topLeft = browserPoint(container.left + mapped.left, container.top + mapped.top, container, frame);
  const bottomRight = browserPoint(
    container.left + mapped.left + mapped.width,
    container.top + mapped.top + mapped.height,
    container,
    frame,
  );
  assert.ok(topLeft && bottomRight);
  assert.ok(Math.abs(topLeft.x - cssRect.x) < 0.5);
  assert.ok(Math.abs(topLeft.y - cssRect.y) < 0.5);
  assert.ok(Math.abs(bottomRight.x - (cssRect.x + cssRect.width)) < 0.5);
  assert.ok(Math.abs(bottomRight.y - (cssRect.y + cssRect.height)) < 0.5);
});

test(
  'C1 + C2 streamed backend: picks scrolled element without clicking it, redacts passwords/inputs/query secrets, captures clipped PNG, and rejects stale page/viewport',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t: TestContext) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batch3-stream-'));
    const fixture = await createFixture(path.join(dir, 'fixture'));
    const host = await Host.open(fixture.config);
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, deleted_at TEXT);`);
    db.prepare('INSERT INTO conversations(id,project_id,deleted_at) VALUES(?,?,NULL)').run('chat-1', host.config.workspace.id);
    const artifacts = new Artifacts(db);
    const browsers = new Browsers(artifacts, db);
    const services = { list: () => [], get: () => { throw new Error('no service'); } } as unknown as Services;
    const taskBrowsers = new TaskBrowsers(db, browsers, services);
    const target = { kind: 'conversation' as const, id: 'chat-1' };

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.url?.startsWith('/other')) {
        res.end('<!doctype html><title>Other</title><main>Other page</main>');
        return;
      }
      res.end(`<!doctype html>
        <title>Settings Page</title>
        <style>
          body { margin: 0; font-family: sans-serif; }
          .spacer { height: 500px; }
          #save-btn { margin-left: 40px; width: 160px; height: 44px; background: #d95d39; color: #fff; border: 0; }
          #pw, #api-key { display: block; margin: 12px 40px; width: 240px; height: 32px; }
        </style>
        <div class="spacer">Top spacer</div>
        <form id="settings-form" onsubmit="event.preventDefault(); window.submittedCount = (window.submittedCount||0) + 1;">
          <label for="pw">管理员密码</label>
          <input id="pw" type="password" value="TOP_SECRET_PASSWORD_999" />
          <input id="api-key" type="text" placeholder="API Key" value="sk-live-secret-123" />
          <button id="save-btn" type="submit" onclick="window.clickedCount = (window.clickedCount||0) + 1;">保存更改</button>
        </form>
        <div class="spacer">Bottom spacer</div>
        <script>
          window.clickedCount = 0;
          window.submittedCount = 0;
        </script>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    t.after(async () => {
      await taskBrowsers.closeFilePreviews().catch(() => {});
      await browsers.closeAll().catch(() => {});
      await host.close().catch(() => {});
      db.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    });

    await taskBrowsers.open(host, target, {
      id: 'stream-b3',
      url: `${origin}/settings?token=super_secret_token#section`,
      width: 800,
      height: 600,
    });
    const surface = browsers.live.get('stream-b3')!;
    // Scroll down so the target button is visible in the scrolled viewport
    await surface.page.evaluate(() => window.scrollTo(0, 420));
    const btnBox = await surface.page.evaluate(() => {
      const r = document.getElementById('save-btn')!.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, width: r.width, height: r.height };
    });
    const pwBox = await surface.page.evaluate(() => {
      const r = document.getElementById('pw')!.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    });
    const keyBox = await surface.page.evaluate(() => {
      const r = document.getElementById('api-key')!.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    });

    // 1. Start picker on streamed page
    const started = await browsers.pickElement(host, 'stream-b3', { action: 'start' });
    assert.equal(started.state.picker?.active, true);
    assert.equal(started.state.picker?.strategy, 'stream');
    const rev = started.state.page_revision;
    const vpEpoch = started.state.viewport_epoch;

    // 2. Hover button -> returns accurate rect & descriptor
    const hovered = await browsers.pickElement(host, 'stream-b3', {
      action: 'hover',
      x: btnBox.cx,
      y: btnBox.cy,
      page_revision: rev,
      viewport_epoch: vpEpoch,
    });
    assert.equal(hovered.page_changed, false);
    assert.equal(hovered.hit?.tag, 'button');
    assert.equal(hovered.hit?.name, '保存更改');
    assert.equal(hovered.hit?.selector, '#save-btn');

    // 3. Select button -> does NOT click or submit underlying form, strips URL query/hash secrets
    const selected = await browsers.pickElement(host, 'stream-b3', {
      action: 'select',
      x: btnBox.cx,
      y: btnBox.cy,
      page_revision: rev,
      viewport_epoch: vpEpoch,
    });
    assert.equal(selected.picked?.tag, 'button');
    assert.equal(selected.picked?.name, '保存更改');
    assert.equal(selected.picked?.selector, '#save-btn');
    assert.equal(selected.picked?.url, `${origin}/settings`);
    assert.equal(selected.picked?.pathname, '/settings');
    assert.ok(!selected.picked!.url.includes('super_secret_token'));
    const counts = await surface.page.evaluate(() => ({
      clicked: (window as any).clickedCount,
      submitted: (window as any).submittedCount,
    }));
    assert.deepEqual(counts, { clicked: 0, submitted: 0 });

    // 4. Capture clipped element screenshot -> valid PNG artifact smaller than full viewport
    const shot = await browsers.pickElement(host, 'stream-b3', {
      action: 'screenshot',
      page_revision: selected.picked!.page_revision,
      viewport_epoch: selected.picked!.viewport_epoch,
      rect: selected.picked!.rect,
      label: selected.picked!.tag,
    });
    assert.ok(shot.screenshot);
    assert.equal(shot.screenshot.kind, 'image');
    assert.equal(shot.screenshot.mime_type, 'image/png');
    const pngData = await artifacts.read(host, shot.screenshot.artifact_id, 0, 1024 * 1024);
    const pngBuf = Buffer.from(pngData.content, 'base64');
    assert.equal(pngBuf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), true);
    const imgWidth = pngBuf.readUInt32BE(16);
    const imgHeight = pngBuf.readUInt32BE(20);
    assert.ok(imgWidth > 0 && imgWidth < 800, `clipped width ${imgWidth} should be smaller than viewport 800`);
    assert.ok(imgHeight > 0 && imgHeight < 600, `clipped height ${imgHeight} should be smaller than viewport 600`);

    // 5. Password & text input values must NEVER leak into picked name or selector
    const pwPicked = await browsers.pickElement(host, 'stream-b3', {
      action: 'select',
      x: pwBox.cx,
      y: pwBox.cy,
      page_revision: rev,
      viewport_epoch: vpEpoch,
    });
    assert.equal(pwPicked.picked?.name, '管理员密码');
    assert.ok(!JSON.stringify(pwPicked.picked).includes('TOP_SECRET_PASSWORD_999'));

    const keyPicked = await browsers.pickElement(host, 'stream-b3', {
      action: 'select',
      x: keyBox.cx,
      y: keyBox.cy,
      page_revision: rev,
      viewport_epoch: vpEpoch,
    });
    assert.equal(keyPicked.picked?.name, 'API Key');
    assert.ok(!JSON.stringify(keyPicked.picked).includes('sk-live-secret-123'));

    // 6. C2: Viewport resize invalidates stale viewport_epoch for select & screenshot
    const resized = await browsers.configureViewport(host, 'stream-b3', {
      viewer_id: 'viewer-1',
      width: 640,
      height: 480,
      device_scale_factor: 1,
    });
    assert.notEqual(resized.viewport_epoch, vpEpoch);
    await assert.rejects(
      browsers.pickElement(host, 'stream-b3', {
        action: 'screenshot',
        page_revision: rev,
        viewport_epoch: vpEpoch,
        rect: selected.picked!.rect,
      }),
      { code: 'BROWSER_PICK_STALE' },
    );
    const staleHover = await browsers.pickElement(host, 'stream-b3', {
      action: 'hover',
      x: btnBox.cx,
      y: btnBox.cy,
      page_revision: rev,
      viewport_epoch: vpEpoch,
    });
    assert.equal(staleHover.page_changed, true);
    assert.equal(staleHover.hit, null);

    // 7. C2: Navigating bumps page_revision and rejects stale page_revision
    const latestVp = resized.viewport_epoch;
    await surface.page.goto(`${origin}/other`, { waitUntil: 'domcontentloaded' });
    await until(() => browsers.liveState(host, 'stream-b3').page_revision > rev);
    await assert.rejects(
      browsers.pickElement(host, 'stream-b3', {
        action: 'select',
        x: 10,
        y: 10,
        page_revision: rev,
        viewport_epoch: latestVp,
      }),
      { code: 'BROWSER_PICK_STALE' },
    );
  },
);

test(
  'R2: cropped element PNG contains exact element pixels across unscrolled, vertically scrolled, horizontally scrolled, and HiDPI views, and rejects post-pick scroll/layout shifts',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t: TestContext) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-r2-png-'));
    const fixture = await createFixture(path.join(dir, 'fixture'));
    const host = await Host.open(fixture.config);
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, deleted_at TEXT);`);
    db.prepare('INSERT INTO conversations(id,project_id,deleted_at) VALUES(?,?,NULL)').run('chat-r2', host.config.workspace.id);
    const artifacts = new Artifacts(db);
    const browsers = new Browsers(artifacts, db);
    const services = { list: () => [], get: () => { throw new Error('no service'); } } as unknown as Services;
    const taskBrowsers = new TaskBrowsers(db, browsers, services);
    const target = { kind: 'conversation' as const, id: 'chat-r2' };

    const server = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html>
        <title>R2 Pixel Test</title>
        <style>
          html, body { margin: 0; padding: 0; background: rgb(17, 17, 17); width: 2200px; height: 2200px; overflow: auto; }
          .swatch { position: absolute; width: 140px; height: 70px; background: rgb(20, 202, 64); border: 0; padding: 0; margin: 0; color: transparent; }
          #btn-top { left: 80px; top: 80px; }
          #btn-scrolled { left: 100px; top: 820px; }
          #btn-xy { left: 680px; top: 920px; }
        </style>
        <button id="btn-top" class="swatch" aria-label="顶部按钮"></button>
        <button id="btn-scrolled" class="swatch" aria-label="纵向滚动按钮"></button>
        <button id="btn-xy" class="swatch" aria-label="双向滚动按钮"></button>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    t.after(async () => {
      await taskBrowsers.closeFilePreviews().catch(() => {});
      await browsers.closeAll().catch(() => {});
      await host.close().catch(() => {});
      db.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    });

    await taskBrowsers.open(host, target, {
      id: 'stream-r2',
      url: `${origin}/`,
      width: 640,
      height: 480,
    });
    const surface = browsers.live.get('stream-r2')!;

    const expectGreenCenterAndDarkMargin = async (selector: string, scrollX: number, scrollY: number, label: string) => {
      await surface.page.evaluate(({ sx, sy }) => window.scrollTo(sx, sy), { sx: scrollX, sy: scrollY });
      const box = await surface.page.evaluate((sel) => {
        const r = document.querySelector(sel)!.getBoundingClientRect();
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      }, selector);
      const started = await browsers.pickElement(host, 'stream-r2', { action: 'start' });
      const selected = await browsers.pickElement(host, 'stream-r2', {
        action: 'select',
        x: box.cx,
        y: box.cy,
        page_revision: started.state.page_revision,
        viewport_epoch: started.state.viewport_epoch,
      });
      assert.equal(selected.picked?.selector, selector);
      const shot = await browsers.pickElement(host, 'stream-r2', {
        action: 'screenshot',
        page_revision: selected.picked!.page_revision,
        viewport_epoch: selected.picked!.viewport_epoch,
        rect: selected.picked!.rect,
        label: selected.picked!.tag,
      });
      assert.ok(shot.screenshot);
      const pngData = await artifacts.read(host, shot.screenshot.artifact_id, 0, 2 * 1024 * 1024);
      const decoded = decodePng(Buffer.from(pngData.content, 'base64'));
      const center = decoded.pixel(Math.floor(decoded.width / 2), Math.floor(decoded.height / 2));
      const margin = decoded.pixel(2, 2);
      assert.deepEqual(center, [20, 202, 64], `${label}: center pixel must be green RGB(20,202,64), got ${center}`);
      assert.deepEqual(margin, [17, 17, 17], `${label}: margin pixel must be dark background RGB(17,17,17), got ${margin}`);
      return selected.picked!;
    };

    // 1. Unscrolled DPR=1
    await expectGreenCenterAndDarkMargin('#btn-top', 0, 0, 'unscrolled DPR=1');

    // 2. Vertically scrolled 700px DPR=1
    await expectGreenCenterAndDarkMargin('#btn-scrolled', 0, 700, 'scrollY=700 DPR=1');

    // 3. Horizontally (520px) + vertically (760px) scrolled DPR=1
    await expectGreenCenterAndDarkMargin('#btn-xy', 520, 760, 'scrollX=520,scrollY=760 DPR=1');

    // 4. HiDPI DPR=2 + scrolled (origin must NOT be double-multiplied by DPR!)
    await browsers.configureViewport(host, 'stream-r2', {
      viewer_id: 'viewer-r2',
      width: 640,
      height: 480,
      device_scale_factor: 2,
    });
    const hiDpiPicked = await expectGreenCenterAndDarkMargin('#btn-xy', 520, 760, 'scrollX=520,scrollY=760 DPR=2');

    // 5. Post-pick scroll invalidates screenshot (BROWSER_PICK_STALE)
    await surface.page.evaluate(() => window.scrollTo(0, 0));
    await assert.rejects(
      browsers.pickElement(host, 'stream-r2', {
        action: 'screenshot',
        page_revision: hiDpiPicked.page_revision,
        viewport_epoch: hiDpiPicked.viewport_epoch,
        rect: hiDpiPicked.rect,
      }),
      { code: 'BROWSER_PICK_STALE' },
    );

    // 6. Post-pick layout shift (without scrolling) also invalidates screenshot (BROWSER_PICK_STALE)
    const topPicked = await expectGreenCenterAndDarkMargin('#btn-top', 0, 0, 'pre-shift baseline');
    await surface.page.evaluate(() => {
      (document.getElementById('btn-top') as HTMLElement).style.top = '220px';
    });
    await assert.rejects(
      browsers.pickElement(host, 'stream-r2', {
        action: 'screenshot',
        page_revision: topPicked.page_revision,
        viewport_epoch: topPicked.viewport_epoch,
        rect: topPicked.rect,
      }),
      { code: 'BROWSER_PICK_STALE' },
    );
  },
);
