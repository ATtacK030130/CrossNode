import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

async function fixture(t: TestContext) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import{AppUpdates,AppUpdateObserver}from ${JSON.stringify(src + '/ui-app-updates.tsx')};
    import${JSON.stringify(src + '/styles.css')};import${JSON.stringify(src + '/styles-theme.css')};
    import${JSON.stringify(src + '/styles-feedback.css')};
    const query=new URLSearchParams(location.search),mode=query.get('mode')||'native';
    window.calls=[];window.state={phase:mode==='disabled'?'disabled':'idle',configured:mode!=='disabled',
      reason:query.get('reason')||'DEVELOPMENT_BUILD',current_version:'0.2.0',downloaded_bytes:0};
    if(query.get('attempt'))window.state.last_check_attempt_at=Date.now()-Number(query.get('attempt'));
    window.publish=patch=>{window.state={...window.state,...patch};window.dispatchEvent(new CustomEvent('crossnode:update',{detail:{...window.state}}));};
    if(mode!=='web')window.crossnodeUpdates={status:async()=>{window.calls.push('status');return{...window.state};},
      check:async()=>{window.calls.push('check');window.publish({phase:'checking'});return new Promise(resolve=>{window.finishCheck=()=>{window.publish({phase:'available',version:'0.2.1',notes:'修复浏览器预览\\n<script>window.injected=true</script>',error:null});resolve({...window.state});};});},
      download:async()=>{window.calls.push('download');window.publish({phase:'downloading',downloaded_bytes:2097152,total_bytes:null});return new Promise(resolve=>{window.finishDownload=()=>{window.publish({phase:'ready',downloaded_bytes:4194304,total_bytes:4194304});resolve({...window.state});};window.cancelDownload=()=>resolve({...window.state});});},
      cancel:async()=>{window.calls.push('cancel');window.publish({phase:'available',downloaded_bytes:0,total_bytes:null,error:null,blockers:[]});window.cancelDownload?.();return{...window.state};},
      install:async()=>{window.calls.push('install');window.publish({phase:'deferred',error:{code:'UPDATE_HOST_BUSY',message:'Host is busy'},blockers:[{code:'SESSION_ACTIVE',count:2,message:'backend label'},{code:'TERMINAL_ACTIVE',count:1,message:'backend terminal'}]});return{...window.state};},
      restart:async()=>{window.calls.push('restart');}};
    createRoot(document.getElementById('root')).render(<><AppUpdateObserver/><AppUpdateObserver/>
      <main style={{maxWidth:780,margin:'20px auto',padding:16}}><AppUpdates/></main></>);
  ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
    else if (req.url === '/app.css') res.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    else res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN" data-theme="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });t.after(() => browser.close());
  return { browser, url: 'http://127.0.0.1:' + (server.address() as { port: number }).port };
}

test('update settings distinguish availability, unknown download size, user confirmation and authoritative blockers',
  { skip: process.platform !== 'win32', timeout: 45000 }, async t => {
    const f = await fixture(t), page = await f.browser.newPage({ viewport: { width: 1100, height: 820 } });
    page.setDefaultTimeout(5000);const errors: string[] = [];page.on('pageerror', e => errors.push(e.message));
    await page.goto(f.url);
    await page.getByText('检查新版本', { exact: true }).waitFor();
    assert.equal(await page.getByText('已是最新版本', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await page.getByText('正在检查更新', { exact: true }).waitFor();
    assert.equal(await page.locator('dialog').count(), 1, 'closed native dialog exists without opening automatically');
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await page.evaluate(() => (window as any).finishCheck());
    await page.getByRole('button', { name: '下载更新', exact: true }).waitFor();
    assert.match(await page.locator('.app-updates-notes').innerText(), /<script>/);
    assert.equal(await page.evaluate(() => (window as any).injected), undefined);
    await page.getByRole('button', { name: '下载更新', exact: true }).click();
    const progress = page.getByRole('progressbar');await progress.waitFor();
    assert.equal(await progress.getAttribute('value'), null);
    assert.match(await page.locator('.app-updates-progress').innerText(), /2.0 MB.*总大小未知/);
    await page.getByRole('button', { name: '取消下载', exact: true }).click();
    await page.getByRole('button', { name: '下载更新', exact: true }).waitFor();
    assert.ok(!(await page.evaluate(() => (window as any).calls)).includes('install'));
    await page.getByRole('button', { name: '下载更新', exact: true }).click();
    await page.evaluate(() => (window as any).publish({ downloaded_bytes: 3145728, total_bytes: 4194304 }));
    assert.equal(await progress.getAttribute('value'), '3145728');
    await page.evaluate(() => (window as any).finishDownload());
    await page.getByRole('button', { name: '安装并重启', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '安装更新并重启 Crossnode', exact: true });await dialog.waitFor();
    const confirmation = await dialog.innerText();
    assert.match(confirmation, /安装会重启界面/);
    assert.match(confirmation, /请先发送或另行保存未发送的文字和附件，并保存终端中的工作/);
    assert.match(confirmation, /仍有 Agent、命令或其他活动时会暂缓安装/);
    assert.doesNotMatch(confirmation, /聊天草稿会保留/);
    assert.ok(!(await page.evaluate(() => (window as any).calls)).includes('install'));
    await dialog.getByRole('button', { name: '继续工作', exact: true }).click();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await page.getByRole('button', { name: '安装并重启', exact: true }).click();
    await dialog.getByRole('button', { name: '确认安装并重启', exact: true }).click();
    await page.getByText('暂时无法安装', { exact: true }).waitFor();
    assert.match(await page.locator('.app-updates-blockers').innerText(), /会话仍在运行.*\(2\)/);
    assert.match(await page.locator('.app-updates-blockers').innerText(), /终端仍在运行.*\(1\)/);
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'install').length, 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    const dir = path.resolve('.scratch/app-updates-ui-20261104');await fs.mkdir(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, 'deferred-dark-narrow.png') });
    await page.getByRole('button', { name: '暂不安装', exact: true }).click();
    await page.evaluate(() => (window as any).publish({ phase: 'error', error: { code: 'UPDATE_DOWNLOAD_FAILED', message: 'Network failure' } }));
    await page.getByRole('button', { name: '重新检查', exact: true }).waitFor();
    await page.evaluate(() => (window as any).publish({ phase: 'error', can_restart: true,
      error: { code: 'UPDATE_INSTALL_FAILED', message: 'Installer returned failure after Host shutdown.' } }));
    await page.getByRole('button', { name: '重新打开当前版本', exact: true }).waitFor();
    assert.ok(!(await page.evaluate(() => (window as any).calls)).includes('restart'));
    await page.getByRole('button', { name: '重新打开当前版本', exact: true }).click();
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'restart').length, 1);
    assert.deepEqual(errors, []);
  });

test('web and disabled development builds explain their update mode without invoking update commands',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const f = await fixture(t), page = await f.browser.newPage();
    for (const [query, text] of [
      ['mode=web', '仅适用于 Crossnode 桌面安装版'],
      ['mode=disabled&reason=DEVELOPMENT_BUILD', '不会覆盖开发目录'],
      ['mode=disabled&reason=UPDATE_KEY_MISSING', '尚未配置更新签名验证'],
      ['mode=disabled&reason=UNSUPPORTED_PLATFORM', '当前平台暂不支持'],
    ]) {
      await page.goto(f.url + '/?' + query);
      await page.getByText(text, { exact: false }).waitFor();
      assert.equal(await page.getByRole('button', { name: /检查更新|下载更新|安装并重启/ }).count(), 0);
      assert.ok((await page.evaluate(() => (window as any).calls)).every((name: string) => name === 'status'));
    }
  });

test('startup observer checks once after the delay, stays quiet and respects its daily throttle',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const f = await fixture(t), page = await f.browser.newPage();
    await page.clock.install();
    await page.goto(f.url);
    await page.getByText('检查新版本', { exact: true }).waitFor();
    await page.clock.fastForward(14000);
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'check').length, 0);
    await page.clock.fastForward(1100);
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'check').length, 1);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await page.evaluate(() => (window as any).finishCheck());
    assert.ok(!(await page.evaluate(() => (window as any).calls)).some((x: string) => x === 'download' || x === 'install'));
    await page.reload();await page.getByText('检查新版本', { exact: true }).waitFor();
    await page.clock.fastForward(20000);
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'check').length, 0);
  });

test('native persisted check attempts throttle a fresh origin without implying success or preventing manual checks',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const f = await fixture(t), page = await f.browser.newPage();
    await page.clock.install();
    // No localStorage survives this new browser context / Owner origin.
    await page.goto(f.url + '/?attempt=3600000');
    await page.getByText('检查新版本', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('crossnode.update.lastBackgroundCheck')), null);
    assert.equal(await page.getByText('已是最新版本', { exact: true }).count(), 0);
    await page.clock.fastForward(20000);
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'check').length, 0);
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'check').length, 1);
    await page.evaluate(() => (window as any).finishCheck());
    await page.getByRole('button', { name: '下载更新', exact: true }).waitFor();
    // An older attempt does not suppress the next daily background check.
    await page.goto(f.url + '/?attempt=90000000');
    await page.getByText('检查新版本', { exact: true }).waitFor();
    await page.clock.fastForward(16000);
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'check').length, 1);
  });

test('historical update blockers retain operation counts without exposing retired approval wording',
  { skip: process.platform !== 'win32', timeout: 20000 }, async t => {
    const f=await fixture(t),page=await f.browser.newPage();
    await page.goto(f.url);
    await page.getByText('检查新版本',{exact:true}).waitFor();
    await page.evaluate(()=>(window as any).publish({phase:'deferred',blockers:[
      {kind:'approvals',count:2,message:'old approval text'},
      {code:'OPERATIONS_PENDING',count:3,message:'old approval message'},
    ]}));
    const blockers=page.locator('.app-updates-blockers');await blockers.waitFor();
    const text=await blockers.innerText();
    assert.match(text,/有旧版操作尚未结束 \(2\)/);
    assert.match(text,/操作或用户问题尚未结束 \(3\)/);
    assert.doesNotMatch(text,/审批|批准|approval/i);
    assert.ok((await page.evaluate(()=>(window as any).calls)).every((name:string)=>name==='status'));
  });
