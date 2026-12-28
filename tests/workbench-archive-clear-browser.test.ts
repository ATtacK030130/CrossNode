import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';

/** The real archive page over an in-memory Host that enforces revisions, paging and the delete-before-purge rule. */
async function openArchive(t: { after: (run: () => unknown) => void }) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React, { useSyncExternalStore } from 'react';
      import { createRoot } from 'react-dom/client';
      import { ConversationArchive } from ${JSON.stringify(src + '/ui-conversation-trash.tsx')};
      import { Toasts } from ${JSON.stringify(src + '/ui-kit.tsx')};
      import ${JSON.stringify(src + '/styles.css')};
      import ${JSON.stringify(src + '/styles-theme.css')};
      import ${JSON.stringify(src + '/styles-extra.css')};
      import ${JSON.stringify(src + '/styles-redesign.css')};
      const query = new URLSearchParams(location.search);
      const stamp = (index) => new Date(Date.now() - index * 3600000).toISOString();
      const chat = (id, index, extra = {}) => ({ id, project_id: 'work', title: 'Chat ' + id, revision: 3,
        archived_at: stamp(index), deleted_at: null, ...extra });
      const db = new Map();
      window.db = db; window.calls = []; window.gate = null; window.busyId = null; window.dropId = null;
      window.addChat = (id, index, extra) => db.set(id, chat(id, index, extra));
      for (let index = 0; index < Number(query.get('archived') ?? 0); index++) window.addChat('a' + index, index + 1);
      for (let index = 0; index < Number(query.get('deleted') ?? 0); index++)
        window.addChat('d' + index, index + 1, { archived_at: null, deleted_at: stamp(index + 1) });
      const full = (row) => ({ ...row, archived: !!row.archived_at, deleted: !!row.deleted_at });
      const refuse = (code, message) => { throw Object.assign(new Error(message), { code }); };
      const owned = (p) => {
        const row = db.get(p.conversation_id) ?? refuse('NOT_FOUND', 'missing');
        if (row.revision !== p.expected_revision) refuse('VERSION_CONFLICT', '会话已更新');
        return row;
      };
      const listed = (tab) => [...db.values()]
        .filter((row) => tab === 'deleted' ? row.deleted_at : row.archived_at && !row.deleted_at)
        .sort((a, b) => (tab === 'deleted' ? b.deleted_at.localeCompare(a.deleted_at) : b.archived_at.localeCompare(a.archived_at)));
      const handlers = {
        'trash.count': () => ({ archived: listed('archived').length, deleted: listed('deleted').length }),
        'trash.list': (p) => {
          const rows = listed(p.tab), from = p.before ? rows.findIndex((row) => row.id === p.before) + 1 : 0;
          const items = rows.slice(from, from + p.limit).map((row) => ({ kind: 'agent', agent_name: 'Codex', status: 'idle', ...row }));
          return { items, next_cursor: rows.length > from + p.limit ? items.at(-1).id : null };
        },
        'conversations.get': (p) => full(db.get(p.conversation_id) ?? refuse('NOT_FOUND', 'missing')),
        'conversations.messages': () => [],
        'conversations.delete': (p) => { const row = owned(p); row.deleted_at = stamp(0); row.revision++; return full(row); },
        'conversations.restore': (p) => { const row = owned(p); row.deleted_at = null; row.revision++; return full(row); },
        'conversations.archive': (p) => { const row = owned(p); row.archived_at = p.archived ? stamp(0) : null; row.revision++; return full(row); },
        'conversations.purge': (p) => {
          const row = owned(p);
          if (!row.deleted_at) refuse('CONVERSATION_NOT_DELETED', 'not deleted');
          if (row.id === window.busyId) refuse('CONVERSATION_BUSY', '回复仍在停止清理中');
          db.delete(row.id);
          return { id: row.id, purged: true };
        },
      };
      window.fetch = async (input, init) => {
        const req = JSON.parse(init.body);
        window.calls.push({ method: req.method, params: req.params });
        if (req.method === 'conversations.delete' && window.gate) await window.gate;
        if (req.method === 'conversations.purge' && req.params.conversation_id === window.dropId) throw new TypeError('Failed to fetch');
        const reply = (body) => new Response(JSON.stringify({ api_version: '1', request_id: req.request_id, ...body }), { headers: { 'Content-Type': 'application/json' } });
        try { return reply({ ok: true, data: handlers[req.method](req.params) }); }
        catch (error) {
          if (!error.code) throw error;
          return reply({ ok: false, error: { code: error.code, message: error.message, outcome: 'rejected' } });
        }
      };
      const subscribe = (run) => { addEventListener('hashchange', run); return () => removeEventListener('hashchange', run); };
      function Page() {
        const hash = useSyncExternalStore(subscribe, () => location.hash);
        return <div style={{ padding: 20 }}><ConversationArchive projectId="work" projectName="work"
          tab={hash === '#trash' ? 'deleted' : 'archived'} tabHref={(tab) => tab === 'deleted' ? '#trash' : '#archive'} /><Toasts /></div>;
      }
      createRoot(document.getElementById('root')).render(<Page />);
    ` },
    bundle: true, write: false, outdir: 'memory', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'error',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.webm': 'empty', '.svg': 'empty', '.gif': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><html lang="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(async () => {
    await browser.close();
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  });
  const page = await browser.newPage({ viewport: { width: 1080, height: 720 }, locale: 'zh-CN' });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const open = (query: string) => page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port + '/?' + query);
  return { page, open, errors };
}

const ids = (page: Page) => page.evaluate(() => [...(window as any).db.keys()] as string[]);
const writes = (page: Page) => page.evaluate(() => (window as any).calls
  .filter((call: any) => !/^trash\.(list|count)$|\.(get|messages)$/.test(call.method))
  .map((call: any) => call.method + ' ' + (call.params.conversation_id ?? '')) as string[]);
const shots = process.env.ARCHIVE_SHOTS;

test('An archived chat is deleted for good only after confirming, and there is no Trash to visit', { timeout: 60000 }, async (t) => {
  const { page, open, errors } = await openArchive(t);
  await open('archived=3');
  await page.getByText('Chat a0', { exact: true }).waitFor();
  assert.equal(await page.getByText('回收站').count(), 0);
  assert.match(await page.locator('.archive-heading').innerText(), /已归档\s*3/);
  if (shots) {
    await page.screenshot({ path: path.join(shots, 'archive-light.png') });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: path.join(shots, 'archive-dark.png') });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await page.setViewportSize({ width: 390, height: 720 });
    await page.screenshot({ path: path.join(shots, 'archive-narrow.png') });
    await page.setViewportSize({ width: 1080, height: 720 });
  }

  const row = page.locator('.archive-row').filter({ hasText: 'Chat a1' });
  const dialog = page.getByRole('dialog');
  await row.getByRole('button', { name: '永久删除', exact: true }).click();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await writes(page), []);

  await row.getByRole('button', { name: '永久删除', exact: true }).click();
  await dialog.getByRole('button', { name: '永久删除', exact: true }).click();
  await row.waitFor({ state: 'detached' });
  assert.deepEqual(await writes(page), ['conversations.delete a1', 'conversations.purge a1']);
  assert.deepEqual(await ids(page), ['a0', 'a2']);

  // Refused by the Host: the reason is in the dialog and the chat is still archived.
  await page.evaluate(() => { (window as any).busyId = 'a2'; });
  await page.locator('.archive-row').filter({ hasText: 'Chat a2' }).getByRole('button', { name: '永久删除', exact: true }).click();
  await dialog.getByRole('button', { name: '永久删除', exact: true }).click();
  await dialog.getByText('回复仍在停止清理中').first().waitFor();
  assert.deepEqual(await page.evaluate(() => { const row = (window as any).db.get('a2'); return [!!row.archived_at, !!row.deleted_at]; }), [true, false]);
  assert.deepEqual(errors, []);
});

test('Clear archive deletes exactly the confirmed chats and returns a refused one to the archive', { timeout: 60000 }, async (t) => {
  const { page, open, errors } = await openArchive(t);
  await open('archived=120');
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: '清空归档', exact: true }).click();
  await dialog.getByText('永久删除全部 120 个归档会话？').waitFor();
  assert.deepEqual(await writes(page), []);
  if (shots) await page.screenshot({ path: path.join(shots, 'archive-clear-confirm.png') });
  await page.evaluate(() => {
    const w = window as any;
    w.busyId = 'a5';
    // Meanwhile elsewhere: one chat is unarchived and another one is archived.
    const kept = w.db.get('a7'); kept.archived_at = null; kept.revision++;
    w.addChat('late', 0);
  });
  await dialog.getByRole('button', { name: '全部永久删除', exact: true }).click();
  await page.getByText(/已删除 118 个，2 个没有删除/).waitFor({ timeout: 20000 });
  assert.deepEqual((await ids(page)).sort(), ['a5', 'a7', 'late']);
  assert.equal((await writes(page)).some((call) => call.startsWith('trash.clear')), false);
  await page.getByText('Chat late', { exact: true }).waitFor();
  assert.match(await page.locator('.archive-heading').innerText(), /已归档\s*2/);
  assert.equal(await page.getByText('回收站').count(), 0);

  // Without obstacles the archive ends up empty.
  await page.evaluate(() => { (window as any).busyId = null; });
  await page.getByRole('button', { name: '清空归档', exact: true }).click();
  await dialog.getByRole('button', { name: '全部永久删除', exact: true }).click();
  await page.getByText('归档已清空，删除了 2 个会话', { exact: true }).waitFor();
  await page.getByText('还没有归档会话', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '清空归档', exact: true }).count(), 0);
  assert.deepEqual(await ids(page), ['a7']);
  assert.deepEqual(errors, []);
});

test('Clearing can be stopped, and an unknown outcome ends it instead of going on', { timeout: 60000 }, async (t) => {
  const { page, open, errors } = await openArchive(t);
  await open('archived=4');
  const dialog = page.getByRole('dialog');
  await page.evaluate(() => { const w = window as any; w.gate = new Promise((resolve) => { w.openGate = resolve; }); });
  await page.getByRole('button', { name: '清空归档', exact: true }).click();
  await dialog.getByRole('button', { name: '全部永久删除', exact: true }).click();
  await dialog.getByText('正在删除 0/4').waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, 'archive-clear-progress.png') });
  await dialog.getByRole('button', { name: '停止', exact: true }).click();
  await page.evaluate(() => { const w = window as any; w.openGate(); w.gate = null; });
  await page.getByText('已停止，删除了 1 个，其余保留在归档中', { exact: true }).waitFor();
  assert.deepEqual(await ids(page), ['a1', 'a2', 'a3']);

  await page.evaluate(() => { (window as any).dropId = 'a1'; });
  await page.getByRole('button', { name: '清空归档', exact: true }).click();
  await dialog.getByRole('button', { name: '全部永久删除', exact: true }).click();
  await page.getByText(/已删除 0 个后中断/).waitFor();
  assert.equal((await writes(page)).some((call) => call.endsWith(' a2')), false);
  // The half-deleted chat is not lost: it is offered on the Trash tab.
  await page.locator('.archive-nav').getByText('回收站').click();
  await page.getByText('Chat a1', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('Chats deleted earlier stay reachable, and the Trash tab goes away with the last one', { timeout: 60000 }, async (t) => {
  const { page, open, errors } = await openArchive(t);
  await open('archived=1&deleted=2');
  await page.locator('.archive-nav').getByText('回收站').click();
  await page.getByText('Chat d0', { exact: true }).waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, 'archive-legacy-trash.png') });
  await page.locator('.archive-row').filter({ hasText: 'Chat d0' }).getByRole('button', { name: '恢复', exact: true }).click();
  await page.locator('.archive-row').filter({ hasText: 'Chat d0' }).waitFor({ state: 'detached' });
  await page.locator('.archive-row').filter({ hasText: 'Chat d1' }).getByRole('button', { name: '永久删除', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '永久删除', exact: true }).click();
  await page.getByText('Chat a0', { exact: true }).waitFor();
  await page.locator('.archive-heading').waitFor();
  assert.equal(await page.evaluate(() => location.hash), '#archive');
  assert.equal(await page.locator('.archive-nav').count(), 0);
  assert.deepEqual((await ids(page)).sort(), ['a0', 'd0']);
  assert.deepEqual(errors, []);
});
