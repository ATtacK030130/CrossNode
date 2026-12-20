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
    if(query.get('orphans')){window.state.capabilities={list_orphans:true,reveal_checkpoint:true};
      window.orphans=[{id:'orph_1',path:'D:\\\\Crossnode\\\\checkpoints\\\\orph_1',bytes:1048576,reason:'missing_manifest'}];}
    window.publish=patch=>{window.state={...window.state,...patch};window.dispatchEvent(new CustomEvent('crossnode:update',{detail:{...window.state}}));};
    if(mode!=='web')window.crossnodeUpdates={status:async()=>{window.calls.push('status');return{...window.state};},
      check:async()=>{window.calls.push('check');window.publish({phase:'checking'});return new Promise(resolve=>{window.finishCheck=()=>{window.publish({phase:'available',version:'0.2.1',notes:'修复浏览器预览\\n<script>window.injected=true</script>',error:null});resolve({...window.state});};});},
      download:async()=>{window.calls.push('download');window.publish({phase:'downloading',downloaded_bytes:2097152,total_bytes:null});return new Promise(resolve=>{window.finishDownload=()=>{window.publish({phase:'ready',downloaded_bytes:4194304,total_bytes:4194304});resolve({...window.state});};window.cancelDownload=()=>resolve({...window.state});});},
      cancel:async()=>{window.calls.push('cancel');if(window.state.phase==='preparing'){window.publish({cancelling:true});return{...window.state};}window.publish({phase:'available',downloaded_bytes:0,total_bytes:null,error:null,blockers:[]});window.cancelDownload?.();return{...window.state};},
      install:async()=>{window.calls.push('install');window.publish({phase:'deferred',error:{code:'UPDATE_HOST_BUSY',message:'Host is busy'},blockers:[{code:'SESSION_ACTIVE',count:2,message:'backend label'},{code:'TERMINAL_ACTIVE',count:1,message:'backend terminal'}]});return{...window.state};},
      restart:async()=>{window.calls.push('restart');},
      revealCheckpoint:async id=>{window.calls.push('reveal:'+id);return{ok:true};},
      listOrphanCheckpoints:async()=>{window.calls.push('orphans');return window.orphans??[];}};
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

test('a failed preparation is an error with cleanup-gated retry, not a deferral',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const f = await fixture(t), page = await f.browser.newPage();
    page.setDefaultTimeout(5000);const errors: string[] = [];page.on('pageerror', e => errors.push(e.message));
    await page.goto(f.url);
    await page.getByText('检查新版本', { exact: true }).waitFor();
    const failed = (details: Record<string, unknown>, patch: Record<string, unknown> = {}) => page.evaluate(([details, patch]) =>
      (window as any).publish({ phase: 'error', version: '0.2.1', has_downloaded_package: true, blockers: [],
        capabilities: { reveal_checkpoint: true },
        error: { code: 'UPDATE_PREPARE_FAILED', message: 'Preparation failed.', details }, ...patch }), [details, patch] as const);
    const base = { stage: 'backup', cause_code: 'ERR_FS_FILE_TOO_LARGE', checkpoint_id: 'ckpt_1', database_kind: 'project', retryable: true, retry_hint: 'retry_now' };
    const retry = page.getByRole('button', { name: '重新尝试安装', exact: true });

    await failed({ ...base, cleanup: { status: 'pending' } });
    await page.getByText('更新未完成', { exact: true }).waitFor();
    assert.equal(await page.getByText('暂时无法安装', { exact: true }).count(), 0);
    assert.equal(await page.locator('.app-updates-blockers').count(), 0);
    assert.match(await page.locator('.app-updates-error').innerText(), /数据库文件超过了当前备份方式支持的大小/);
    assert.match(await page.locator('.app-updates-cleanup').innerText(), /正在确认清理结果/);
    assert.equal(await retry.isDisabled(), true, 'pending cleanup blocks retry');
    assert.doesNotMatch(await page.locator('.app-updates-error > p').first().innerText(), /ERR_FS_FILE_TOO_LARGE/);

    await failed({ ...base, cleanup: { status: 'removed' } });
    await page.getByText('已删除本次不完整的备份，没有占用额外空间。', { exact: true }).waitFor();
    assert.equal(await retry.isDisabled(), false, 'the downloaded package is retried without downloading again');
    await retry.click();
    const dialog = page.getByRole('dialog', { name: '安装更新并重启 Crossnode', exact: true });await dialog.waitFor();
    assert.doesNotMatch(await dialog.innerText(), /备份文件还在磁盘上/);
    await dialog.getByRole('button', { name: '继续工作', exact: true }).click();

    await failed({ ...base, cleanup: { status: 'failed', residual_paths: ['D:\\Crossnode\\checkpoints\\ckpt_1\\project.db.partial'], residual_bytes: 2147483648 } });
    const cleanup = page.locator('.app-updates-cleanup[data-status="failed"]');await cleanup.waitFor();
    const cleanupText = await cleanup.innerText();
    assert.match(cleanupText, /project\.db\.partial/);
    assert.match(cleanupText, /逻辑大小：2\.00 GB/);
    assert.doesNotMatch(cleanupText, /可释放/);
    assert.equal(await cleanup.locator('code').evaluate(node => getComputedStyle(node).fontFamily.length > 0), true);
    await cleanup.getByRole('button', { name: '在资源管理器中显示', exact: true }).click();
    assert.ok((await page.evaluate(() => (window as any).calls)).includes('reveal:ckpt_1'), 'reveal passes only the checkpoint id');
    await retry.click();await dialog.waitFor();
    assert.match(await dialog.innerText(), /上次失败留下的备份文件还在磁盘上/, 'retry after failed cleanup asks again');
    await dialog.getByRole('button', { name: '继续工作', exact: true }).click();
    await page.locator('.app-updates-error summary', { hasText: '技术详情' }).click();
    const facts = await page.locator('.app-updates-facts').innerText();
    for (const value of ['UPDATE_PREPARE_FAILED', 'ERR_FS_FILE_TOO_LARGE', 'backup', 'project', 'ckpt_1']) assert.match(facts, new RegExp(value));

    await failed({ ...base, cause_code: 'ENOSPC', retry_hint: 'free_disk_space', cleanup: { status: 'removed' } });
    await page.getByText('磁盘空间不足，安装前的数据备份没有完成。', { exact: true }).waitFor();
    await page.getByText('请先释放磁盘空间，再重新尝试安装。', { exact: true }).waitFor();

    await failed({ ...base, retryable: false, retry_hint: 'await_fix', cleanup: { status: 'removed' } });
    await page.getByText('这个问题需要后续版本修复，现在重试不会改变结果。', { exact: true }).waitFor();
    assert.equal(await retry.count(), 0, 'non-retryable failures do not invite a blind retry');
    await page.getByRole('button', { name: '重新检查', exact: true }).waitFor();

    await failed({ ...base, cleanup: { status: 'removed' } }, { has_downloaded_package: false });
    await page.getByRole('button', { name: '重新检查', exact: true }).waitFor();
    assert.equal(await retry.count(), 0);

    await page.evaluate(() => (window as any).publish({ phase: 'deferred', blockers: [], error: null }));
    await page.getByText('暂时无法安装', { exact: true }).waitFor();
    assert.equal(await retry.count(), 0, 'deferred offers a retry only with blockers to resolve');
    await page.evaluate(() => (window as any).publish({ blockers: [{ code: 'SESSION_ACTIVE', count: 1 }] }));
    await retry.waitFor();
    assert.ok(!(await page.evaluate(() => (window as any).calls)).includes('install'));
    assert.deepEqual(errors, []);
  });

test('preparation shows honest progress per attempt and a cancel request only when supported',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const f = await fixture(t), page = await f.browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(f.url);
    await page.getByText('检查新版本', { exact: true }).waitFor();
    const progress = (value: Record<string, unknown>, patch: Record<string, unknown> = {}) => page.evaluate(([value, patch]) =>
      (window as any).publish({ phase: 'preparing', version: '0.2.1', preparation_progress: { attempt_id: 'a1', ...value }, ...patch }), [value, patch] as const);
    const cancel = page.getByRole('button', { name: '请求取消（等待当前步骤结束）', exact: true });

    await progress({ stage: 'backup', db_kind: 'project', db_index: 0, db_count: 2, bytes_done: 1073741824, bytes_total: 2147483648 });
    const bar = page.getByRole('progressbar', { name: '安装准备进度' });await bar.waitFor();
    assert.equal(await bar.getAttribute('value'), '1073741824');
    const text = await page.locator('.app-updates-progress').innerText();
    assert.match(text, /备份数据库 · 项目数据库 1\/2/);
    assert.match(text, /1\.00 GB \/ 2\.00 GB/);
    assert.equal(await cancel.count(), 0, 'no cancel without the native capability');

    await progress({ stage: 'checksum', bytes_done: 0, bytes_total: 2147483648, indeterminate: true }, { capabilities: { cancel_prepare: true } });
    await page.locator('.app-updates-progress[data-stage="checksum"]').waitFor();
    assert.equal(await bar.getAttribute('value'), null, 'indeterminate progress never invents a percentage');
    assert.doesNotMatch(await page.locator('.app-updates-progress').innerText(), /\//);
    await cancel.click();
    await page.getByText('正在取消安装准备', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '正在取消，等待当前步骤结束' }).isDisabled(), true);
    assert.equal((await page.evaluate(() => (window as any).calls)).filter((x: string) => x === 'cancel').length, 1);
    await page.evaluate(() => (window as any).publish({ phase: 'ready', cancelling: false, preparation_progress: null }));
    await page.getByRole('button', { name: '安装并重启', exact: true }).waitFor();
    assert.equal(await page.locator('.app-updates-progress').count(), 0);
  });

test('legacy checkpoint leftovers are listed once, read-only, and located by id',
  { skip: process.platform !== 'win32', timeout: 20000 }, async t => {
    const f = await fixture(t), page = await f.browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(f.url + '/?orphans=1');
    const orphans = page.locator('.app-updates-orphans');await orphans.waitFor();
    assert.match(await orphans.locator('summary').innerText(), /发现未验证的检查点残留（1）/);
    await orphans.locator('summary').click();
    assert.match(await orphans.innerText(), /orph_1[\s\S]*逻辑大小：1\.0 MB/);
    assert.equal(await orphans.getByRole('button', { name: /删除|Delete|清理/ }).count(), 0, 'no delete action');
    await orphans.getByRole('button', { name: '在资源管理器中显示', exact: true }).click();
    for (const phase of ['checking', 'available', 'idle']) await page.evaluate(phase => (window as any).publish({ phase }), phase);
    const calls = await page.evaluate(() => (window as any).calls);
    assert.equal(calls.filter((x: string) => x === 'orphans').length, 1, 'status updates do not poll leftovers');
    assert.ok(calls.includes('reveal:orph_1'));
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
