import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createElicitationFixture } from './helpers/elicitation-fixture.ts';

async function fixture() {
  const fixture = await createElicitationFixture();
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 1000 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  return { ...fixture, page, browser, errors, close: async () => { await browser.close(); await fixture.close(); } };
}

test('MCP form uses typed defaults, explicit submit, optional omission, validation and existing question cards', { timeout: 30000 }, async t => {
  const { page, url, requests, errors, close } = await fixture(); t.after(close);
  await page.goto(url);
  await page.getByLabel('项目名称', { exact: true }).waitFor();
  assert.equal(requests.length, 0, 'Rendering defaults must not submit them');
  await page.getByLabel('项目名称', { exact: true }).fill('');
  await page.getByRole('button', { name: '提交信息', exact: true }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(requests.length, 0, 'Shared schema validation must reject invalid input before dispatch');
  assert.equal(await page.getByLabel('项目名称', { exact: true }).getAttribute('aria-invalid'), 'true');
  await page.getByLabel('项目名称', { exact: true }).fill('海岛');
  assert.equal(await page.getByLabel('项目名称', { exact: true }).evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))), true, 'IME confirmation must remain available to the input');
  await page.getByLabel('项目名称', { exact: true }).press('Enter');
  assert.equal(requests.length, 0, 'Text entry Enter must not accidentally submit defaults');
  await page.getByRole('checkbox', { name: '视频封面', exact: true }).check();
  await page.getByRole('button', { name: '切换可见性', exact: true }).click();
  await page.getByRole('button', { name: '切换可见性', exact: true }).click();
  assert.equal(await page.getByLabel('项目名称', { exact: true }).inputValue(), '海岛', 'Conversation switching retains memory-only drafts');
  await page.getByRole('button', { name: '提交信息', exact: true }).click();
  await page.getByText('补充信息已提交给工具。', { exact: true }).waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'questions.respond');
  assert.deepEqual(requests[0].params.response, { action: 'accept', content: { title: '海岛', count: 0, enabled: false, format: 'png', tags: ['still', 'cover'] } });
  await page.getByRole('button', { name: '原有问题卡', exact: true }).click();
  await page.getByRole('radio', { name: '继续', exact: true }).check();
  await page.getByRole('button', { name: /^提交/ }).click();
  await page.getByText('Claude Code · 已回答', { exact: true }).waitFor();
  assert.equal(requests[1].method, 'questions.answer');
  assert.deepEqual(errors, []);
});

test('URL requests never navigate automatically and opening a page does not submit or claim completion', { timeout: 30000 }, async t => {
  const { page, browser, url, requests, close, errors } = await fixture(); t.after(close);
  await page.context().route('https://example.test/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Isolated fixture website</h1>' }));
  await page.goto(url + '?mode=url');
  const open = page.getByRole('link', { name: '打开 example.test' });
  await open.waitFor();
  assert.equal(browser.contexts()[0].pages().length, 1);
  assert.equal(requests.length, 0);
  assert.equal(await open.getAttribute('title'), null);
  assert.doesNotMatch(await page.locator('body').innerText(), /synthetic-secret|synthetic-private-path/);
  const popupPromise = page.waitForEvent('popup'); await open.click(); const popup = await popupPromise;
  await popup.waitForLoadState();
  assert.equal(requests.length, 0, 'Opening the requested website must not submit accept');
  assert.equal(await page.getByRole('button', { name: '已处理网页，继续', exact: true }).isVisible(), true);
  await popup.close();
  await page.getByRole('button', { name: '已处理网页，继续', exact: true }).click();
  await page.getByText('已通知工具继续，正在等待网页步骤完成通知。', { exact: true }).waitFor();
  assert.deepEqual(requests[0].params.response, { action: 'accept' });
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  assert.doesNotMatch(storage, /synthetic-secret|synthetic-private-path/);
  assert.deepEqual(errors, []);
});

test('unknown response disables changes and reconciles the same request once; decline and cancel remain separate', { timeout: 30000 }, async t => {
  const { page, url, requests, failNext, close, errors } = await fixture(); t.after(close);
  await page.goto(url);
  failNext();
  await page.getByRole('button', { name: '提交信息', exact: true }).click();
  await page.getByRole('button', { name: '核对原提交', exact: true }).waitFor();
  assert.equal(await page.getByLabel('项目名称', { exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: '拒绝提供', exact: true }).isDisabled(), true);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /海岛故事|fixture-project|questions.respond/);
  await page.getByRole('button', { name: '核对原提交', exact: true }).click();
  await page.getByText('补充信息已提交给工具。', { exact: true }).waitFor();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].request_id, requests[0].request_id);
  assert.deepEqual(requests[1].params, requests[0].params);
  await page.goto(url + '?mode=url');
  await page.getByRole('button', { name: '拒绝提供', exact: true }).click();
  await page.getByText('已拒绝提供', { exact: true }).waitFor();
  assert.deepEqual(requests[2].params.response, { action: 'decline' });
  await page.goto(url + '?mode=url');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByText('已取消本次请求', { exact: true }).waitFor();
  assert.deepEqual(requests[3].params.response, { action: 'cancel' });
  assert.deepEqual(errors, []);
});

test('elicitation cards fit narrow and desktop layouts in both themes', { timeout: 30000 }, async t => {
  const { page, url, close, errors } = await fixture(); t.after(close);
  const evidence = path.resolve('.scratch/claude-elicitation-20261110/ui'); await fs.mkdir(evidence, { recursive: true });
  for (const [width, mode, theme] of [[1000, 'form', 'light'], [360, 'form', 'dark'], [360, 'url', 'light']] as const) {
    await page.setViewportSize({ width, height: 1000 }); await page.goto(url + '?mode=' + mode);
    await page.locator('.elicitation-card').waitFor();
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${mode} at ${width}px must not overflow the page`);
    const box = await page.locator('.elicitation-card').boundingBox(); assert.ok(box && box.x >= 0 && box.x + box.width <= width);
    await page.screenshot({ path: path.join(evidence, `${mode}-${width}-${theme}.png`), fullPage: true });
  }
  assert.deepEqual(errors, []);
});
