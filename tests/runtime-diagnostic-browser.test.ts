import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

/** Replayed `crossnode.error` events render the same expandable rows as live ones (buildSteps is the only source). */
async function fixture(t: TestContext) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import{StepRow}from ${JSON.stringify(src + '/ui-steps.tsx')};
    import{buildSteps}from ${JSON.stringify(src + '/lib-steps.ts')};
    import{readRuntimeDiagnostic}from ${JSON.stringify(src + '/lib-runtime-diagnostic.ts')};
    import{RuntimeCompatibilityCard}from ${JSON.stringify(src + '/ui-runtime-diagnostic.tsx')};
    import${JSON.stringify(src + '/styles.css')};import${JSON.stringify(src + '/styles-theme.css')};
    const base={version:1,provider:'dsh',phase:'initializing_agent',code:'DSH_VERSION_UNSUPPORTED',underlying_code:'DSH_TOOLS_MODE',
      dsh_version:'0.3.0-rc.4',supported_range:'>=0.2.2 <0.3.0',node_version:'v24.1.0',required_node_range:'^24.22.3',
      compatibility:'incompatible',adapter_recipe:'dsh-0.2',exit_code:1,diagnostic_id:'diag_01'};
    const rows=['not_submitted','confirmed',undefined].map((state,index)=>({...buildSteps('dsh',[{sequence:1,kind:'native.event',
      payload:{native:{type:'crossnode.error',code:'DSH_SESSION_FAILED',message:'DSH 版本不受支持',
        diagnostic:{...base,submission_state:state,stderr:'SECRET_STDERR',stack:'PRIVATE_STACK'}}}}],true)[0],id:'row'+index}));
    createRoot(document.getElementById('root')).render(<main style={{maxWidth:760,margin:'20px auto'}}>
      <ol className="steps-list">{rows.map(step=><StepRow key={step.id} step={step} projectId="p1"/>)}</ol>
      <RuntimeCompatibilityCard diagnostic={readRuntimeDiagnostic({...base,compatibility:'compatible'})}/></main>);
  ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty', '.json': 'json' } });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
    else if (req.url === '/app.css') res.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    else res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });t.after(() => browser.close());
  return { browser, url: 'http://127.0.0.1:' + (server.address() as { port: number }).port };
}

test('runtime error rows expand into structured facts with three submission states and no raw stderr',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const f = await fixture(t), page = await f.browser.newPage();
    page.setDefaultTimeout(5000);const errors: string[] = [];page.on('pageerror', e => errors.push(e.message));
    await page.goto(f.url);
    const rows = page.locator('.step[data-kind="error"]');await rows.first().waitFor();
    assert.equal(await rows.count(), 3);
    for (let index = 0; index < 3; index++) {
      const line = rows.nth(index).locator('.step-line');
      assert.equal(await line.isDisabled(), false, 'diagnostic rows are expandable');
      assert.doesNotMatch(await line.innerText(), /DSH_[A-Z_]+/, 'codes stay out of the collapsed summary');
      await line.click();
    }
    const detail = (index: number) => rows.nth(index).locator('.runtime-diag').innerText();
    const first = await detail(0);
    assert.match(first, /本轮未提交给模型，可手动重试/);
    assert.match(first, /DSH_VERSION_UNSUPPORTED \/ DSH_TOOLS_MODE/);
    assert.match(first, /0\.3\.0-rc\.4 \(支持 >=0\.2\.2 <0\.3\.0\)/);
    assert.match(first, /v24\.1\.0 \(要求 \^24\.22\.3\)/);
    assert.match(first, /diag_01/);
    assert.match(first, /前往成员档案检查兼容性/);
    assert.match(await detail(1), /SDK 已接收本轮消息/);
    assert.doesNotMatch(await detail(1), /重试/);
    assert.match(await detail(2), /提交状态未确认/);
    assert.doesNotMatch(await page.locator('main').innerText(), /SECRET_STDERR|PRIVATE_STACK/);
    const card = page.locator('.runtime-compat');
    assert.equal(await card.getAttribute('data-status'), 'compatible');
    assert.match(await card.innerText(), /运行环境兼容性[\s\S]*兼容[\s\S]*dsh-0\.2[\s\S]*diag_01/);
    assert.deepEqual(errors, []);
  });
