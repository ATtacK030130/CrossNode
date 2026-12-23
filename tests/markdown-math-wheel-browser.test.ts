import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

// Formulas, tables and code blocks only scroll sideways. A vertical wheel over
// them must reach the transcript, natively, without the shell's JS forwarder.
test('vertical wheel over formulas, tables and code scrolls the transcript', { timeout: 60000 }, async (t) => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { Markdown } from ${JSON.stringify(src + '/ui-markdown.tsx')};
        import ${JSON.stringify(src + '/styles.css')};
        import ${JSON.stringify(src + '/styles-theme.css')};
        import ${JSON.stringify(src + '/styles-chat.css')};
        import ${JSON.stringify(src + '/styles-redesign.css')};
        const long = Array.from({ length: 60 }, (_, i) => 'x_{' + i + '}').join('+');
        const filler = Array.from({ length: 30 }, (_, i) => 'Paragraph ' + i).join('\\n\\n');
        const text = [
          filler,
          '$$\\nUAR_{\\\\text{DFEW}}=\\\\frac{1}{5}\\\\sum_{i=1}^{5}UAR_i\\n$$',
          '$$\\n' + long + '\\n$$',
          'Inline display $$\\\\frac{1}{5}\\\\sum_{i=1}^{5}WAR_i$$ in a sentence.',
          '| a | b |\\n| --- | --- |\\n| 1 | 2 |',
          '\`\`\`text\\n' + 'code '.repeat(200) + '\\n\`\`\`',
          filler,
        ].join('\\n\\n');
        createRoot(document.getElementById('root')).render(
          <div className="chat-log" style={{ height: 600, width: 800 }}>
            <div className="chat-column"><Markdown text={text} /></div>
          </div>,
        );
      `,
    },
    bundle: true,
    write: false,
    outdir: 'out',
    format: 'esm',
    jsx: 'automatic',
    loader: Object.fromEntries(
      ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp4', '.webm', '.mp3', '.wav', '.woff', '.woff2', '.ttf'].map(
        (extension) => [extension, 'empty' as const],
      ),
    ),
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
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
        '<!doctype html><html data-theme="dark"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.setDefaultTimeout(5000);
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  await page.locator('.md-math-block math').nth(1).waitFor();

  const targets = {
    'paragraph (control)': page.locator('.md > p').nth(29),
    formula: page.locator('.md-math-block').nth(0),
    'wide formula': page.locator('.md-math-block').nth(1),
    'inline display formula': page.locator('.md-math-inline-display').first(),
    table: page.locator('.md-table').first(),
    code: page.locator('.md-pre pre').first(),
  };
  const log = page.locator('.chat-log');
  const stuck: string[] = [];
  for (const [name, target] of Object.entries(targets)) {
    for (const delta of [120, -120]) {
      await target.evaluate((node) => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
      const box = (await target.boundingBox())!;
      await page.mouse.move(box.x + Math.min(box.width, 700) / 2, box.y + box.height / 2);
      const before = await log.evaluate((node) => node.scrollTop);
      await page.mouse.wheel(0, delta);
      await page.waitForTimeout(500);
      const moved = (await log.evaluate((node) => node.scrollTop)) - before;
      if (Math.abs(moved - delta) > 2) stuck.push(`${name} ${delta} -> ${moved}`);
    }
  }
  assert.deepEqual(stuck, []);

  // The inline display box hides vertical overflow, so nothing may stick out of it.
  assert.ok(await targets['inline display formula'].evaluate((node) => node.scrollHeight <= node.clientHeight));

  // Wide formulas still scroll sideways on their own.
  const wide = targets['wide formula'];
  await wide.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const box = (await wide.boundingBox())!;
  await page.mouse.move(box.x + 100, box.y + box.height / 2);
  await page.mouse.wheel(150, 0);
  await page.waitForTimeout(500);
  assert.ok((await wide.evaluate((node) => node.scrollLeft)) > 100);
});
