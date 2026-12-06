import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const sourceRoot = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const output = path.resolve('.scratch/skill-install-ui');
const bundle = build({
  stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';
    import{ExtensionsView}from${JSON.stringify(sourceRoot + '/view-extensions.tsx')};
    import${JSON.stringify(sourceRoot + '/styles.css')};
    import${JSON.stringify(sourceRoot + '/styles-theme.css')};
    import${JSON.stringify(sourceRoot + '/styles-extra.css')};
    import${JSON.stringify(sourceRoot + '/styles-feedback.css')};
    createRoot(document.getElementById('root')).render(<ExtensionsView/>);`,
    resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, outfile: 'app.js', format: 'esm', platform: 'browser', jsx: 'automatic',
  loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty' },
});

async function setup(t: TestContext, initialState = 'authentication_required') {
  await fs.mkdir(output, { recursive: true });
  const built = await bundle;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : req.url === '/app.css' ? 'text/css' : 'text/html');
    res.end(req.url === '/app.js' ? built.outputFiles.find(file => file.path.endsWith('.js'))!.contents
      : req.url === '/app.css' ? built.outputFiles.find(file => file.path.endsWith('.css'))!.contents
      : '<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [], calls: Array<{ method: string; params: any }> = [];
  const jobs: any[] = [];
  let nextState = initialState;
  let loginFails = false;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/v1/rpc', async route => {
    const request = route.request().postDataJSON(); calls.push(request);
    let data: unknown;
    if (request.method === 'extensions.list') data = [];
    else if (request.method === 'extension_bindings.list') data = [];
    else if (request.method === 'extensions.discover_local') data = { skills: [], mcps: [] };
    else if (request.method === 'extensions.probe_cache') data = {};
    else if (request.method === 'projects.list') data = [{ id: 'project-a', name: '本地宣传片项目', open: true }];
    else if (request.method === 'agent_profiles.list') data = [{ id: 'remote-claude', name: 'Linux Claude', node_id: 'server', provider: 'claude', archived_at: null }];
    else if (request.method === 'skills.installs') data = jobs;
    else if (request.method === 'skills.install') {
      const now = new Date().toISOString();
      const job: any = { id: 'install-' + (jobs.length + 1), source: request.params.source,
        scope: request.params.scope ?? null, state: nextState, created_at: now, updated_at: now,
        warnings: [], applies_to: request.params.scope ? 'new_sessions' : 'library_only' };
      if (nextState === 'authentication_required') job.auth = { verification_url: 'https://skillry.dev/activate?user_code=FIXTURE-CODE', user_code: 'FIXTURE-CODE', expires_at: new Date(Date.now() + 300000).toISOString() };
      if (nextState === 'failed') job.error = { code: 'SKILL_DOWNLOAD_FAILED', message: 'The download could not complete.' };
      jobs.push(job); data = job;
    } else if (request.method === 'skills.install_status') data = jobs.find(job => job.id === request.params.install_id);
    else if (request.method === 'skills.open_login') {
      if (loginFails) {
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ api_version: '1', request_id: request.request_id,
          ok: false, error: { code: 'BROWSER_OPEN_FAILED', message: 'The system browser could not open.', outcome: 'rejected' } }) });
        return;
      }
      data = { opened: true };
    }
    else if (request.method === 'skills.install_cancel') {
      const job = jobs.find(job => job.id === request.params.install_id); job.state = 'cancelled'; delete job.auth; data = job;
    } else throw new Error('Unexpected request: ' + request.method);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data }) });
  });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await page.goto(`http://127.0.0.1:${address.port}/#/p/project-a/extensions`);
  await page.getByRole('button', { name: '从链接安装', exact: true }).click();
  await page.getByLabel('项目', { exact: true }).selectOption('project-a');
  return { page, jobs, calls, errors, setNextState: (state: string) => { nextState = state; }, failLogin: () => { loginFails = true; } };
}

test('Skill installation uses local Crossnode, restores pending login, and reports assignment on completion', { timeout: 30000 }, async t => {
  const f = await setup(t);
  await f.page.getByLabel('技能链接', { exact: true }).fill('skillry:bs-plush-crew-launch-video');
  await f.page.getByRole('button', { name: '下载并安装', exact: true }).click();
  const card = f.page.locator('[data-install-id="install-1"]');
  await card.getByText('等待登录', { exact: true }).waitFor();
  assert.equal(await f.page.getByRole('button', { name: '下载并安装', exact: true }).isEnabled(), false, 'the same pending source is not submitted twice');
  assert.deepEqual(f.calls.find(call => call.method === 'skills.install')?.params, {
    source: 'skillry:bs-plush-crew-launch-video', scope: { type: 'project', target_id: 'project-a' },
  });
  assert.equal(f.calls.filter(call => call.method === 'skills.open_login').length, 0, 'sign-in is never requested automatically');
  assert.equal(f.page.context().pages().length, 1, 'sign-in never opens without a user click');
  await card.getByRole('button', { name: '打开 Skillry 登录' }).click();
  await f.page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
  assert.deepEqual(f.calls.filter(call => call.method === 'skills.open_login').map(call => call.params), [{ install_id: 'install-1' }]);
  assert.equal(await card.getByRole('button', { name: '复制登录链接' }).isVisible(), true);
  await f.page.screenshot({ path: path.join(output, 'waiting-login-light.png') });
  await f.page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click();
  assert.equal(f.calls.filter(call => call.method === 'skills.install_cancel').length, 0, 'closing preserves the install');
  await f.page.getByRole('button', { name: '从链接安装', exact: true }).click();
  await card.getByText('等待登录', { exact: true }).waitFor();
  assert.equal(f.calls.filter(call => call.method === 'skills.open_login').length, 1, 'reopening the dialog does not reopen the browser');
  f.jobs[0].state = 'installed'; f.jobs[0].extension_id = 'bs-plush-crew-launch-video'; f.jobs[0].file_count = 6; delete f.jobs[0].auth;
  await card.getByText('已安装', { exact: true }).waitFor();
  assert.match(await card.innerText(), /新启动的会话可使用/);
  assert.equal(f.calls.filter(call => call.method === 'skills.install').length, 1);
  const storage = await f.page.evaluate(() => JSON.stringify(localStorage));
  assert.doesNotMatch(storage, /FIXTURE-CODE|skillry:bs-plush/);
  assert.deepEqual(f.errors, []);
});

test('A failed local-browser launch remains visible and the full sign-in link can be copied', { timeout: 30000 }, async t => {
  const f = await setup(t);
  f.failLogin();
  await f.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { (window as any).__copiedLogin = text; },
    } });
  });
  await f.page.getByLabel('技能链接', { exact: true }).fill('skillry:bs-plush-crew-launch-video');
  await f.page.getByRole('button', { name: '下载并安装', exact: true }).click();
  const card = f.page.locator('[data-install-id="install-1"]');
  await card.getByRole('button', { name: '打开 Skillry 登录' }).click();
  await f.page.getByText('BROWSER_OPEN_FAILED', { exact: true }).waitFor();
  await card.getByRole('button', { name: '复制登录链接' }).click();
  assert.equal(await f.page.evaluate(() => (window as any).__copiedLogin), 'https://skillry.dev/activate?user_code=FIXTURE-CODE');
  assert.equal(f.calls.filter(call => call.method === 'skills.open_login').length, 1);
  assert.equal(f.jobs[0].state, 'authentication_required');
  assert.deepEqual(f.errors, []);
});

test('Failed skill installs can be retried, cancelled, and viewed without narrow-layout overflow', { timeout: 30000 }, async t => {
  const f = await setup(t, 'failed');
  await f.page.getByLabel('安装后分配给', { exact: true }).selectOption('library');
  await f.page.getByLabel('技能链接', { exact: true }).fill('https://github.com/example/repo/tree/main/skills/video');
  await f.page.getByRole('button', { name: '下载并安装', exact: true }).click();
  const failed = f.page.locator('[data-install-id="install-1"]');
  await failed.getByText('安装失败', { exact: true }).waitFor();
  f.setNextState('downloading');
  await failed.getByRole('button', { name: '重新安装', exact: true }).click();
  const retry = f.page.locator('[data-install-id="install-2"]');
  await retry.getByText('正在下载', { exact: true }).waitFor();
  assert.equal(f.calls.filter(call => call.method === 'skills.install').length, 2);
  assert.equal(f.jobs[1].scope, null);
  await retry.getByRole('button', { name: '取消安装', exact: true }).click();
  await retry.getByText('已取消', { exact: true }).waitFor();
  await f.page.setViewportSize({ width: 390, height: 844 });
  await f.page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await f.page.screenshot({ path: path.join(output, 'cancelled-narrow-dark.png') });
  assert.ok(await f.page.getByRole('dialog').evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  assert.deepEqual(f.errors, []);
});
