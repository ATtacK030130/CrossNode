import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'Sent leading slash commands render as inline controls with hover tooltip inside user bubbles',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { ChatMessage } from ${JSON.stringify(src + '/ui-conversation.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          const slashCommands = [
            { name: 'boost', description: 'Invoke the Boost multi-agent orchestrator for complex tasks.' },
            { name: 'deploy-preview', description: 'Deploy a staging preview build.' },
          ];

          createRoot(document.getElementById('root')!).render(
            <div className="chat-page" style={{ maxWidth: 720, margin: '72px auto 24px', padding: '0 24px', display: 'grid', gap: 18 }}>
              <div id="case-inline">
                <ChatMessage
                  role="user"
                  agentName="Antigravity"
                  provider="antigravity"
                  text="/boost 我们今天的任务是给cross node设计一个类似/swarm的多agent协作功能，我需要你协助我来设计这个功能(算法)，我们可以慢点来，这部分并不简单，因为我们的cross node是跨厂商agent协作，它会有同厂商所无法预见的边界问题"
                  slashCommands={slashCommands}
                />
              </div>
              <div id="case-non-agy">
                <ChatMessage
                  role="user"
                  agentName="Claude"
                  provider="claude"
                  text="/code-review 检查这一轮改动"
                  slashCommands={slashCommands}
                />
              </div>
              <div id="case-quote">
                <ChatMessage
                  role="user"
                  agentName="Antigravity"
                  provider="antigravity"
                  text={"/boost\\n\\n> 非 self 的内置子 Agent 默认 mcpServers: []\\n\\n帮我结合这段继续设计"}
                  slashCommands={slashCommands}
                />
              </div>
              <div id="case-custom">
                <ChatMessage
                  role="user"
                  agentName="Antigravity"
                  provider="antigravity"
                  text="/deploy-preview check staging"
                  slashCommands={slashCommands}
                />
              </div>
              <div id="case-path">
                <ChatMessage
                  role="user"
                  agentName="Antigravity"
                  provider="antigravity"
                  text="/usr/bin/env python3 和 /tmp 目录下有什么"
                  slashCommands={slashCommands}
                />
              </div>
            </div>
          );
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
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(js);
        return;
      }
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });

    const page = await browser.newPage({ viewport: { width: 920, height: 680 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    await page.goto(baseUrl);

    // 1. Inline /boost renders as an Antigravity-exclusive blue-violet gradient chip, while mid-sentence /swarm stays text
    const inlineChip = page.locator('#case-inline .msg-user-slash');
    await inlineChip.waitFor();
    assert.equal(await inlineChip.count(), 1);
    assert.equal(await inlineChip.getAttribute('data-command'), 'boost');
    assert.equal(await inlineChip.getAttribute('data-provider'), 'antigravity');
    assert.equal((await inlineChip.innerText()).trim(), 'boost');
    assert.equal(await inlineChip.locator('svg').count(), 1);
    const agyNameStyle = await inlineChip.locator('.msg-user-slash-name').evaluate((el) => {
      const s = getComputedStyle(el);
      return { bgImage: s.backgroundImage, bgClip: s.backgroundClip || s.webkitBackgroundClip };
    });
    assert.match(agyNameStyle.bgImage, /linear-gradient/);
    assert.equal(agyNameStyle.bgClip, 'text');
    const inlineBubbleText = await page.locator('#case-inline .msg-user-bubble').innerText();
    assert.match(inlineBubbleText, /类似\/swarm的多agent协作功能/);
    assert.doesNotMatch(inlineBubbleText, /^\/boost/);

    // Non-AGY providers keep neutral treatment instead of Antigravity's exclusive blue-violet gradient
    const claudeChip = page.locator('#case-non-agy .msg-user-slash');
    assert.equal(await claudeChip.getAttribute('data-provider'), 'claude');
    const claudeNameBg = await claudeChip.locator('.msg-user-slash-name').evaluate((el) => getComputedStyle(el).backgroundImage);
    assert.equal(claudeNameBg, 'none');

    // Hovering chip opens floating tooltip above it
    await inlineChip.hover();
    const tip = page.locator('.msg-user-slash-tip[role="tooltip"]');
    await tip.waitFor();
    assert.equal(await tip.getAttribute('data-provider'), 'antigravity');
    assert.match(await tip.innerText(), /深度思考|Boost/);
    const chipBox = (await inlineChip.boundingBox())!;
    const tipBox = (await tip.boundingBox())!;
    assert.ok(tipBox.y + tipBox.height <= chipBox.y + 1, 'tooltip should appear above the chip');

    // Moving mouse away hides tooltip
    await page.mouse.move(10, 10);
    await tip.waitFor({ state: 'detached' });

    // 2. Slash + quote renders both the chip and the quote card cleanly
    assert.equal(await page.locator('#case-quote .msg-user-slash').count(), 1);
    assert.equal(await page.locator('#case-quote .msg-user-quote').count(), 1);

    // 3. Advertised custom slash command renders with its advertised description
    const customChip = page.locator('#case-custom .msg-user-slash');
    assert.equal((await customChip.innerText()).trim(), 'deploy-preview');
    await customChip.hover();
    await tip.waitFor();
    assert.equal((await tip.innerText()).trim(), 'Deploy a staging preview build.');
    await page.mouse.move(10, 10);
    await tip.waitFor({ state: 'detached' });

    // 4. Filesystem paths never turn into slash chips
    assert.equal(await page.locator('#case-path .msg-user-slash').count(), 0);
    assert.match(await page.locator('#case-path .msg-user-bubble').innerText(), /^\/usr\/bin\/env python3/);

    assert.deepEqual(errors, []);
  },
);
