import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

async function fixture() {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const built = await build({
    stdin: {
      contents: `import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import ${JSON.stringify(src + '/styles.css')};
      import ${JSON.stringify(src + '/styles-theme.css')};
      import ${JSON.stringify(src + '/styles-extra.css')};
      import ${JSON.stringify(src + '/styles-feedback.css')};
      import ${JSON.stringify(src + '/styles-conversation-lifecycle.css')};
      import { Button, Dialog, Field } from ${JSON.stringify(src + '/ui-kit.tsx')};
      import { Segmented } from ${JSON.stringify(src + '/ui-forms.tsx')};

      function Harness() {
        const mode = new URLSearchParams(location.search).get('mode') || 'fixed';
        const [open, setOpen] = useState(true);
        const [tab, setTab] = useState<'short' | 'long'>('short');
        const [extra, setExtra] = useState<'none' | 'tall' | 'loading' | 'overflow'>('none');
        const [longHint, setLongHint] = useState(false);

        if (mode === 'fixed') {
          return (
            <Dialog
              open={open}
              layout="fixed"
              height="md"
              title="新建会话"
              subHeader={
                <div className="conversation-service-picker">
                  <Segmented
                    label="会话类型"
                    value={tab}
                    onChange={setTab}
                    options={[['short', '使用编队'], ['long', '单个 Agent']]}
                  />
                </div>
              }
              onClose={() => setOpen(false)}
              footer={
                <>
                  <span className="grow" style={{ fontSize: 12.5 }}>
                    {longHint
                      ? '这是一段非常长的表单验证错误提示文案，用于验证窄空间下底部提示栏单行省略而不会把 footer 撑高两行导致窗口弹变。'
                      : ''}
                  </span>
                  <Button variant="quiet" onClick={() => setLongHint((v) => !v)}>切换长提示</Button>
                  <Button variant="primary" onClick={() => setOpen(false)}>创建会话</Button>
                </>
              }
            >
              {tab === 'short' ? (
                <div data-testid="short-body" style={{ height: 120 }}>短内容</div>
              ) : (
                <div data-testid="long-body" style={{ height: 900 }}>长内容，会触发内部滚动</div>
              )}
            </Dialog>
          );
        }

        if (mode === 'drawer') {
          return (
            <Dialog open={open} layout="drawer" title="子任务详情" onClose={() => setOpen(false)}>
              <Button onClick={() => setExtra(extra === 'tall' ? 'none' : 'tall')}>切换内容</Button>
              <div style={{ height: extra === 'tall' ? 1100 : 120 }}>抽屉内容</div>
            </Dialog>
          );
        }

        const lock = mode === 'auto-lock';
        return (
          <>
            <Button onClick={() => setOpen(true)}>重新打开</Button>
            <Dialog
              open={open}
              layout="auto"
              lockMinHeight={lock}
              title="确认操作"
              onClose={() => setOpen(false)}
              footer={
                <>
                  <Button variant="quiet" onClick={() => setOpen(false)}>取消</Button>
                  <Button variant="primary" onClick={() => setOpen(false)}>确认</Button>
                </>
              }
            >
              <Field label="控制项" group>
                <div className="row">
                  <Button onClick={() => setExtra('none')}>默认</Button>
                  <Button onClick={() => setExtra('tall')}>展开</Button>
                  <Button onClick={() => setExtra('loading')}>加载态</Button>
                  <Button onClick={() => setExtra('overflow')}>超高</Button>
                </div>
              </Field>
              {extra === 'none' ? <div style={{ height: 60 }}>基础内容</div> : null}
              {extra === 'tall' ? <div style={{ height: 240 }}>展开后的详细内容</div> : null}
              {extra === 'loading' ? <div style={{ height: 28 }}>正在重新读取…</div> : null}
              {extra === 'overflow' ? <div style={{ height: 1400 }}>非常长的内容用于测试滚动与底部不裁切</div> : null}
            </Dialog>
          </>
        );
      }

      createRoot(document.getElementById('root')!).render(<Harness />);`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    outdir: 'in-memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const script = built.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = built.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/app.js')) {
      response.setHeader('Content-Type', 'text/javascript');
      response.end(script);
    } else if (request.url?.startsWith('/app.css')) {
      response.setHeader('Content-Type', 'text/css');
      response.end(css);
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    });
  } catch (error) {
    server.closeAllConnections();
    server.close();
    throw error;
  }
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  return {
    page,
    url: `http://127.0.0.1:${port}/`,
    errors,
    close: async () => {
      await browser.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function measureRect(locator: ReturnType<Awaited<ReturnType<typeof fixture>>['page']['locator']>) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height, clientWidth: el.clientWidth };
  });
}

test('fixed dialog with subHeader never moves on tab switch, scroll, overflow, or long footer hint', { timeout: 30000 }, async (t) => {
  const f = await fixture();
  t.after(f.close);
  await f.page.goto(f.url + '?mode=fixed');
  const dialog = f.page.locator('dialog.dlg');
  const header = dialog.locator('header');
  const subhead = dialog.locator('.dlg-subhead');
  const body = dialog.locator('.dlg-body');
  const footer = dialog.locator('footer');
  await dialog.waitFor();

  const beforeDlg = await measureRect(dialog);
  const beforeHeader = await measureRect(header);
  const beforeSub = await measureRect(subhead);
  const beforeBody = await measureRect(body);
  const beforeFooter = await measureRect(footer);

  // Switch from short content (no scrollbar) to tall overflowing content (scrollbar active)
  await f.page.getByRole('button', { name: '单个 Agent' }).click();
  await f.page.getByTestId('long-body').waitFor();

  const afterDlg = await measureRect(dialog);
  const afterHeader = await measureRect(header);
  const afterSub = await measureRect(subhead);
  const afterBody = await measureRect(body);
  const afterFooter = await measureRect(footer);

  assert.ok(Math.abs(afterDlg.top - beforeDlg.top) <= 0.5, `dialog top shifted: ${beforeDlg.top} -> ${afterDlg.top}`);
  assert.ok(Math.abs(afterDlg.height - beforeDlg.height) <= 0.5, `dialog height changed: ${beforeDlg.height} -> ${afterDlg.height}`);
  assert.ok(Math.abs(afterHeader.top - beforeHeader.top) <= 0.5, 'header shifted');
  assert.ok(Math.abs(afterSub.top - beforeSub.top) <= 0.5, 'subHeader shifted');
  assert.ok(Math.abs(afterFooter.top - beforeFooter.top) <= 0.5, 'footer shifted');
  assert.ok(Math.abs(afterBody.clientWidth - beforeBody.clientWidth) <= 0.5, `body clientWidth jittered on scrollbar toggle: ${beforeBody.clientWidth} -> ${afterBody.clientWidth}`);

  // Scroll the body: subHeader and footer must stay pinned
  await body.evaluate((el) => { el.scrollTop = 260; });
  assert.ok((await body.evaluate((el) => el.scrollTop)) > 0, 'body should scroll');
  const scrolledSub = await measureRect(subhead);
  const scrolledFooter = await measureRect(footer);
  assert.ok(Math.abs(scrolledSub.top - beforeSub.top) <= 0.5, 'subHeader moved while scrolling');
  assert.ok(Math.abs(scrolledFooter.top - beforeFooter.top) <= 0.5, 'footer moved while scrolling');

  // Toggle a very long footer status hint: footer must remain single-line height on desktop
  await f.page.getByRole('button', { name: '切换长提示' }).click();
  const longHintFooter = await measureRect(footer);
  assert.ok(Math.abs(longHintFooter.height - beforeFooter.height) <= 0.5, `footer grew on long hint: ${beforeFooter.height} -> ${longHintFooter.height}`);

  // Narrow viewport: fits cleanly with no horizontal overflow
  await f.page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
  assert.deepEqual(f.errors, []);
});

test('auto dialog stays top-anchored on growth, clamps overflow cleanly, and lockMinHeight prevents loading collapse', { timeout: 30000 }, async (t) => {
  const f = await fixture();
  t.after(f.close);
  await f.page.goto(f.url + '?mode=auto-lock');
  const dialog = f.page.locator('dialog.dlg');
  const header = dialog.locator('header');
  const body = dialog.locator('.dlg-body');
  const footer = dialog.locator('footer');
  await dialog.waitFor();
  await f.page.waitForTimeout(60);

  const initialDlg = await measureRect(dialog);
  const initialHeader = await measureRect(header);

  // Expand content: top edge and header stay locked; dialog grows downward
  await f.page.getByRole('button', { name: '展开', exact: true }).click();
  await f.page.waitForTimeout(260);
  const expandedDlg = await measureRect(dialog);
  const expandedHeader = await measureRect(header);
  assert.ok(Math.abs(expandedDlg.top - initialDlg.top) <= 0.5, `auto dialog top jumped on expand: ${initialDlg.top} -> ${expandedDlg.top}`);
  assert.ok(Math.abs(expandedHeader.top - initialHeader.top) <= 0.5, 'header shifted on expand');
  assert.ok(expandedDlg.height > initialDlg.height + 100, 'dialog should grow for taller content');

  // Switch to a tiny loading state: lockMinHeight prevents collapse-and-bounce
  await f.page.getByRole('button', { name: '加载态', exact: true }).click();
  await f.page.waitForTimeout(260);
  const loadingDlg = await measureRect(dialog);
  assert.ok(Math.abs(loadingDlg.top - initialDlg.top) <= 0.5, 'top shifted during loading');
  assert.ok(Math.abs(loadingDlg.height - expandedDlg.height) <= 1, `lockMinHeight failed to hold peak height: ${expandedDlg.height} -> ${loadingDlg.height}`);

  // Overflow viewport height: body scrolls and footer stays inside viewport
  await f.page.getByRole('button', { name: '超高', exact: true }).click();
  await f.page.waitForTimeout(260);
  const overflowDlg = await measureRect(dialog);
  const overflowFooter = await measureRect(footer);
  assert.ok(Math.abs(overflowDlg.top - initialDlg.top) <= 0.5, 'top shifted on overflow');
  assert.ok(overflowFooter.bottom <= 900, `footer clipped outside viewport: ${overflowFooter.bottom}`);
  assert.equal(await body.evaluate((el) => el.scrollHeight > el.clientHeight), true, 'overflow body must scroll');

  // Closing and reopening clears the high-water mark
  await f.page.getByRole('button', { name: '默认', exact: true }).click();
  await f.page.getByRole('button', { name: '取消', exact: true }).click();
  await f.page.getByRole('button', { name: '重新打开', exact: true }).click();
  await dialog.waitFor();
  await f.page.waitForTimeout(60);
  const reopenedDlg = await measureRect(dialog);
  assert.ok(Math.abs(reopenedDlg.height - initialDlg.height) <= 2, `reopened height kept stale peak: ${initialDlg.height} -> ${reopenedDlg.height}`);
  assert.deepEqual(f.errors, []);
});

test('drawer dialog stays right-anchored at full height when content changes', { timeout: 30000 }, async (t) => {
  const f = await fixture();
  t.after(f.close);
  await f.page.goto(f.url + '?mode=drawer');
  const dialog = f.page.locator('dialog.dlg');
  await dialog.waitFor();

  const before = await measureRect(dialog);
  await f.page.getByRole('button', { name: '切换内容' }).click();
  const after = await measureRect(dialog);

  assert.ok(Math.abs(after.top - before.top) <= 0.5, 'drawer top moved');
  assert.ok(Math.abs(after.height - before.height) <= 0.5, 'drawer height changed');
  assert.ok(Math.abs(after.right - (1360 - 12)) <= 1, `drawer not right-anchored: right=${after.right}`);
  assert.deepEqual(f.errors, []);
});
