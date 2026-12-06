import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('master-detail pages lock both panes to viewport on desktop and unlock cleanly on narrow screens', { timeout: 30000 }, async (t) => {
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-connections.css')};
        import ${JSON.stringify(source + '/styles-history-memory.css')};
        import ${JSON.stringify(source + '/styles-settings.css')};
        import ${JSON.stringify(source + '/styles-agents.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    platform: 'browser',
    format: 'esm',
  });

  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(css);
    } else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div></body></html>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  t.after(() => browser.close());

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1. Memories view (desktop)
  await page.evaluate(() => {
    const rows = Array.from({ length: 18 }, (_, i) => `<button class="memory-row"><b>Memory ${i}</b><span>Summary line ${i}</span></button>`).join('');
    const paragraphs = Array.from({ length: 45 }, (_, i) => `<p>Long detail paragraph ${i} with plenty of markdown content.</p>`).join('');
    document.getElementById('root')!.innerHTML = `
      <div class="app">
        <aside class="rail"></aside>
        <main class="main" id="main">
          <div class="page memory-page master-detail-page">
            <header class="page-head"><div class="titles"><h1 class="h1">持久化记忆</h1><p class="lede">Subtitle</p></div></header>
            <div class="memory-manager">
              <div class="memory-toolbar"><div>Toolbar</div></div>
              <div class="memory-layout">
                <div class="memory-list">${rows}</div>
                <div class="memory-detail-card">${paragraphs}</div>
              </div>
            </div>
          </div>
        </main>
      </div>
    `;
  });

  const memDesktop = await page.evaluate(() => {
    const main = document.getElementById('main')!;
    const pageEl = document.querySelector('.page.memory-page')! as HTMLElement;
    const list = document.querySelector('.memory-list')! as HTMLElement;
    const detail = document.querySelector('.memory-detail-card')! as HTMLElement;
    const headBefore = document.querySelector('.page-head')!.getBoundingClientRect().top;
    const listBefore = list.getBoundingClientRect().top;
    detail.scrollTop = 400;
    return {
      mainOverflow: main.scrollHeight - main.clientHeight,
      pageWidth: pageEl.getBoundingClientRect().width,
      listScrollable: list.scrollHeight > list.clientHeight,
      detailScrollable: detail.scrollHeight > detail.clientHeight,
      detailScrolled: detail.scrollTop > 0,
      headMoved: document.querySelector('.page-head')!.getBoundingClientRect().top !== headBefore,
      listMoved: list.getBoundingClientRect().top !== listBefore,
      detailBottomInsideMain: detail.getBoundingClientRect().bottom <= main.getBoundingClientRect().bottom + 1,
    };
  });
  assert.ok(memDesktop.mainOverflow <= 1, `memory-page #main should not overflow vertically, got ${memDesktop.mainOverflow}`);
  assert.ok(memDesktop.pageWidth > 960, `memory-page should exceed 944px column width, got ${memDesktop.pageWidth}`);
  assert.equal(memDesktop.listScrollable, true);
  assert.equal(memDesktop.detailScrollable, true);
  assert.equal(memDesktop.detailScrolled, true);
  assert.equal(memDesktop.headMoved, false);
  assert.equal(memDesktop.listMoved, false);
  assert.equal(memDesktop.detailBottomInsideMain, true);

  // 2. Agents view (desktop)
  await page.evaluate(() => {
    const items = Array.from({ length: 20 }, (_, i) => `<button class="agents-roster-item">Agent ${i}</button>`).join('');
    const body = Array.from({ length: 45 }, (_, i) => `<p>Profile section ${i}</p>`).join('');
    document.getElementById('root')!.innerHTML = `
      <div class="app">
        <aside class="rail"></aside>
        <main class="main" id="main">
          <div class="page agents-page master-detail-page">
            <header class="page-head"><div class="titles"><h1 class="h1">成员档案</h1></div></header>
            <div class="agents-studio">
              <aside class="agents-roster-card">
                <div class="agents-roster-head"><span>Members</span></div>
                <div class="agents-roster-list">${items}</div>
              </aside>
              <section class="agents-detail-card">
                <header class="agents-detail-head"><h2>Claude</h2></header>
                <div class="tabs"><button>Overview</button></div>
                <div class="agents-detail-body">${body}</div>
              </section>
            </div>
          </div>
        </main>
      </div>
    `;
  });

  const agentsDesktop = await page.evaluate(() => {
    const main = document.getElementById('main')!;
    const rosterList = document.querySelector('.agents-roster-list')! as HTMLElement;
    const detailBody = document.querySelector('.agents-detail-body')! as HTMLElement;
    const detailHead = document.querySelector('.agents-detail-head')! as HTMLElement;
    const headTopBefore = detailHead.getBoundingClientRect().top;
    detailBody.scrollTop = 300;
    return {
      mainOverflow: main.scrollHeight - main.clientHeight,
      rosterScrollable: rosterList.scrollHeight > rosterList.clientHeight,
      bodyScrollable: detailBody.scrollHeight > detailBody.clientHeight,
      bodyScrolled: detailBody.scrollTop > 0,
      detailHeadPinned: detailHead.getBoundingClientRect().top === headTopBefore,
    };
  });
  assert.ok(agentsDesktop.mainOverflow <= 1, `agents-page #main should not overflow vertically, got ${agentsDesktop.mainOverflow}`);
  assert.equal(agentsDesktop.rosterScrollable, true);
  assert.equal(agentsDesktop.bodyScrollable, true);
  assert.equal(agentsDesktop.bodyScrolled, true);
  assert.equal(agentsDesktop.detailHeadPinned, true);

  // 3. Connections view (desktop)
  await page.evaluate(() => {
    const nodes = Array.from({ length: 20 }, (_, i) => `<button class="connection-node">Node ${i}</button>`).join('');
    const sections = Array.from({ length: 45 }, (_, i) => `<div class="connection-detail-section">Task ${i}</div>`).join('');
    document.getElementById('root')!.innerHTML = `
      <div class="app">
        <aside class="rail"></aside>
        <main class="main" id="main">
          <div class="page connection-page master-detail-page">
            <header class="page-head"><div class="titles"><h1 class="h1">连接与调度</h1></div></header>
            <section class="connection-scheduler-card"><div class="connection-metrics"><div><span>Active</span><b>3</b></div></div></section>
            <div class="connection-layout">
              <aside class="connection-node-list">
                <div class="connection-list-head">Nodes</div>
                <div class="connection-node-items">${nodes}</div>
              </aside>
              <section class="connection-node-detail">${sections}</section>
            </div>
          </div>
        </main>
      </div>
    `;
  });

  const connDesktop = await page.evaluate(() => {
    const main = document.getElementById('main')!;
    const nodeItems = document.querySelector('.connection-node-items')! as HTMLElement;
    const detail = document.querySelector('.connection-node-detail')! as HTMLElement;
    detail.scrollTop = 300;
    return {
      mainOverflow: main.scrollHeight - main.clientHeight,
      nodeItemsScrollable: nodeItems.scrollHeight > nodeItems.clientHeight,
      detailScrollable: detail.scrollHeight > detail.clientHeight,
      detailScrolled: detail.scrollTop > 0,
    };
  });
  assert.ok(connDesktop.mainOverflow <= 1, `connection-page #main should not overflow vertically, got ${connDesktop.mainOverflow}`);
  assert.equal(connDesktop.nodeItemsScrollable, true);
  assert.equal(connDesktop.detailScrollable, true);
  assert.equal(connDesktop.detailScrolled, true);

  // 4. Narrow screen fallback unlocks to single-column outer scroll
  await page.setViewportSize({ width: 780, height: 900 });
  const connMobile = await page.evaluate(() => {
    const pageEl = document.querySelector('.page.connection-page')! as HTMLElement;
    const detail = document.querySelector('.connection-node-detail')! as HTMLElement;
    return {
      pageDisplay: getComputedStyle(pageEl).display,
      detailOverflowY: getComputedStyle(detail).overflowY,
    };
  });
  assert.equal(connMobile.pageDisplay, 'block');
  assert.notEqual(connMobile.detailOverflowY, 'auto');
});
