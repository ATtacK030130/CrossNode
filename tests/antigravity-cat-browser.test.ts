import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';

const painted = (page: Page) =>
  page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.composer-mascot path')]
      .filter((item) => item.getAttribute('fill-opacity') !== '0')
      .map((item) => item.getBoundingClientRect());
    return {
      left: Math.min(...boxes.map((b) => b.left)),
      right: Math.max(...boxes.map((b) => b.right)),
      top: Math.min(...boxes.map((b) => b.top)),
      bottom: Math.max(...boxes.map((b) => b.bottom)),
    };
  });

const watch = async (page: Page, ms: number) => {
  let top = Infinity;
  let bottom = -Infinity;
  const seen = new Set<string>();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const box = await painted(page);
    top = Math.min(top, box.top);
    bottom = Math.max(bottom, box.bottom);
    seen.add(await page.locator('.composer-mascot svg').innerHTML());
    await page.waitForTimeout(30);
  }
  return { top, bottom, frames: seen.size };
};

const bodyPoint = (page: Page) =>
  page.evaluate(() => {
    const paths = [...document.querySelectorAll('.composer-mascot path')].filter(
      (item) => item.getAttribute('fill-opacity') !== '0',
    );
    for (const item of paths) {
      const box = item.getBoundingClientRect();
      for (const [fx, fy] of [
        [0.5, 0.5],
        [0.5, 0.7],
        [0.45, 0.6],
        [0.55, 0.6],
      ] as const) {
        const x = box.left + box.width * fx;
        const y = box.top + box.height * fy;
        if (document.elementFromPoint(x, y)?.closest('.composer-mascot')) return { x, y };
      }
    }
    throw new Error('no clickable cat pixel');
  });

test(
  'the Antigravity prism cat trots onto the composer, sparkles on click, keeps focus, and supports attached banners',
  { timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { ChatComposer } from ${JSON.stringify(src + '/ui-conversation.tsx')};
          import { AntigravityCat } from ${JSON.stringify(src + '/ui-antigravity-cat.tsx')};
          import { Notice, Button } from ${JSON.stringify(src + '/ui-kit.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};
          function Fixture() {
            const [banner, setBanner] = useState(location.search.includes('banner=1'));
            return (
              <div className="chat-foot" style={{ width: 760, margin: '160px auto 0', position: 'relative' }}>
                <ChatComposer
                  mascot={<AntigravityCat />}
                  topBanner={banner ? (
                    <div className="chat-composer-banners">
                      <Notice tone="unknown" title="上一轮已中断，原上下文仍保留" action={<Button small onClick={() => setBanner(false)}>已知晓</Button>}>
                        直接发送下一条消息即可恢复续聊。
                      </Notice>
                    </div>
                  ) : null}
                  onSend={async () => true}
                />
              </div>
            );
          }
          createRoot(document.getElementById('root')!).render(<Fixture />);
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      loader: {
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.mp4': 'empty',
        '.svg': 'empty',
        '.woff': 'empty',
        '.woff2': 'empty',
      },
    });
    const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(js);
      } else if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css');
        res.end(css);
      } else {
        res.setHeader('Content-Type', 'text/html');
        res.end(
          '<html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });
    const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;

    const page = await browser.newPage({ viewport: { width: 1000, height: 420 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.locator('.composer-mascot svg').waitFor();
    const form = (await page.locator('form.chat-composer').boundingBox())!;
    const foot = (await page.locator('.chat-foot').boundingBox())!;
    const edge = form.y;

    const arrival = await watch(page, 1400);
    assert.ok(arrival.frames >= 5, 'plays arrival walk & blink');
    assert.equal((await watch(page, 350)).frames, 1, 'settles into still resting pose');

    const rest = await painted(page);
    assert.ok(Math.abs(rest.bottom - edge) < 1.5, 'paws rest on the composer top edge');
    assert.ok(rest.top >= foot.y, 'the footer does not clip the cat');

    const input = page.getByRole('textbox');
    await input.focus();
    const body = await bodyPoint(page);
    await page.mouse.click(body.x, body.y);
    assert.equal(
      await page.evaluate(() => document.activeElement?.tagName),
      'TEXTAREA',
      'body click keeps textarea focus',
    );
    const sparkle = await watch(page, 1200);
    assert.ok(sparkle.frames >= 4, 'body click animates head tilt & sparkles');
    assert.deepEqual(await painted(page), rest, 'returns to exact resting pose');

    const mascotBox = (await page.locator('.composer-mascot').boundingBox())!;
    assert.equal(
      await page.evaluate(
        ({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.composer-mascot'),
        { x: mascotBox.x + 2, y: mascotBox.y + 2 },
      ),
      false,
      'transparent canvas passes clicks through',
    );

    await page.goto(url + '?banner=1');
    await page.locator('.chat-composer-banners .notice').waitFor();
    const boxRect = (await page.locator('.chat-composer-box').boundingBox())!;
    const bannerRect = (await page.locator('.chat-composer-banners').boundingBox())!;
    assert.ok(Math.abs(bannerRect.x - boxRect.x) <= 2, 'banner attaches flush to composer box');
    assert.ok(Math.abs(bannerRect.y - boxRect.y) <= 2, 'banner sits at top of composer box');
    await page.getByRole('button', { name: '已知晓' }).click();
    assert.equal(await page.locator('.chat-composer-banners').count(), 0);
    assert.deepEqual(errors, []);

    const reduced = await browser.newPage({
      reducedMotion: 'reduce',
      viewport: { width: 1000, height: 420 },
    });
    reduced.setDefaultTimeout(8000);
    await reduced.goto(url);
    await reduced.locator('.composer-mascot svg').waitFor();
    await reduced.waitForTimeout(100);
    const still = await reduced.locator('.composer-mascot svg').innerHTML();
    assert.deepEqual(await painted(reduced), rest, 'reduced motion shows resting pose at once');
    const quiet = await bodyPoint(reduced);
    await reduced.mouse.click(quiet.x, quiet.y);
    await reduced.waitForTimeout(300);
    assert.equal(await reduced.locator('.composer-mascot svg').innerHTML(), still);
  },
);
