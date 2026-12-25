import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { RememberedRoute } from '../packages/workbench/src/lib-navigation-memory.ts';

test('project removal fences queued navigation, preserves failures and allows explicit folder restoration', { timeout: 45000 }, async t => {
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from'react';import{createRoot}from'react-dom/client';
    import{useResource,useRoute}from ${JSON.stringify(source + '/lib-hooks.ts')};
    import{read}from ${JSON.stringify(source + '/lib-api.ts')};
    import{useNavigationMemory}from ${JSON.stringify(source + '/lib-navigation-memory.ts')};
    function App(){const[route,go]=useRoute();const projects=useResource('projects',signal=>read('projects.list',{},signal));
      const memory=useNavigationMemory(route,projects.data,projects.reload);
      window.go=go;window.lifecycle=memory.lifecycle;window.reload=projects.reload;
      window.navigation={route,ready:memory.ready,project:memory.project,projects:memory.projects};
      return <pre>{JSON.stringify(window.navigation)}</pre>;}
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic' });
  type Project = { id: string; name: string; open: boolean };
  let projects: Project[] = [{ id: 'first', name: 'First', open: true }, { id: 'last', name: 'Last', open: true }];
  let remembered: RememberedRoute | null = { project_id: 'first', view: 'sessions', item: 'chat-initial' };
  const calls: Array<{ method: string; params: any }> = [];
  let holdWrites = false, holdLists = false, rejectOpen = false;
  const writes: Array<() => void> = [], lists: Array<() => void> = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].contents); return; }
    if (req.url !== '/api/v1/rpc') {
      res.setHeader('Content-Type', 'text/html'); res.end('<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); return;
    }
    let body = ''; for await (const chunk of req) body += chunk;
    const request = JSON.parse(body); calls.push(request);
    const send = (data: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ api_version: '1', ok: true, request_id: request.request_id, data })); };
    const missing = () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ api_version: '1', ok: false,
      request_id: request.request_id, error: { code: 'NOT_FOUND', message: 'Project removed', retryable: false, outcome: 'rejected' } })); };
    const prefs = () => ({ locale: 'zh-CN', smart_titles: false, last_route: remembered });
    if (request.method === 'projects.list') { if (holdLists) lists.push(() => send(projects)); else send(projects); }
    else if (request.method === 'system.preferences.get') send(prefs());
    else if (request.method === 'system.preferences.set') {
      const apply = () => {
        if (!projects.some(project => project.id === request.params.last_route?.project_id && project.open)) { missing(); return; }
        remembered = request.params.last_route; send(prefs());
      };
      if (holdWrites) writes.push(apply); else apply();
    } else if (request.method === 'projects.open') {
      if (rejectOpen) { projects = projects.filter(project => project.id !== request.params.project_id); missing(); }
      else { const project = projects.find(project => project.id === request.params.project_id)!; project.open = true; send(project); }
    } else { res.statusCode = 400; res.end('unexpected ' + request.method); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(5000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const flush = () => page.waitForTimeout(80);
  await page.goto(origin + '/#/p/first/sessions/chat-initial');
  await page.waitForFunction(() => (window as any).navigation?.ready);

  holdWrites = true;
  await page.evaluate(() => (window as any).go({ item: 'chat-slow' }));
  await flush(); assert.equal(writes.length, 1);
  await page.evaluate(() => (window as any).go({ project: 'last', item: 'chat-queued-before-remove' }));
  await flush();
  await page.evaluate(() => (window as any).lifecycle.removing('last'));
  projects = projects.filter(project => project.id !== 'last');
  await page.evaluate(() => (window as any).lifecycle.removed('last'));
  await page.waitForFunction(() => (window as any).navigation.route.project === 'first' && !(window as any).navigation.projects.some((project: any) => project.id === 'last'));
  holdWrites = false; writes.splice(0).forEach(release => release());
  await flush();
  assert.equal(calls.some(call => call.method === 'system.preferences.set' && call.params.last_route.item === 'chat-queued-before-remove'), false,
    'a queued save is rechecked when dispatched and must not revive the removed selection');
  assert.deepEqual(remembered, { project_id: 'first', view: 'sessions', item: null });

  await page.evaluate(() => { (window as any).lifecycle.removing('first'); (window as any).go({ item: 'chat-busy-refusal' }); });
  await flush();
  await page.evaluate(() => (window as any).lifecycle.removalFailed('first', false));
  await flush();
  assert.equal(remembered?.item, 'chat-busy-refusal', 'a definite refusal resumes normal saving without changing the conversation');

  // A confirmed removal hides the stale catalogue, but explicitly reopening the
  // same folder can restore the original ID before an absent list is observed.
  holdLists = true;
  await page.evaluate(() => { (window as any).lifecycle.removing('first'); (window as any).lifecycle.removed('first'); });
  await page.waitForFunction(() => (window as any).navigation.route.project === null && (window as any).navigation.route.view === 'projects');
  assert.equal(await page.evaluate(() => localStorage.getItem('crossnode.project')), null);
  await page.evaluate(() => { (window as any).lifecycle.restored('first'); (window as any).go({ project: 'first', view: 'sessions', item: 'chat-restored' }); });
  await page.waitForFunction(() => (window as any).navigation.project?.id === 'first');
  holdLists = false; lists.splice(0).forEach(release => release());
  await flush(); assert.equal(remembered?.item, 'chat-restored');

  projects.push({ id: 'other', name: 'Other', open: true });
  await page.evaluate(() => (window as any).reload());
  await page.waitForFunction(() => (window as any).navigation.projects.length === 2);
  await page.evaluate(() => (window as any).lifecycle.removing('other'));
  projects = projects.filter(project => project.id !== 'other');
  await page.evaluate(() => (window as any).lifecycle.removed('other'));
  await flush();
  assert.equal((await page.evaluate(() => (window as any).navigation.route)).item, 'chat-restored', 'removing another project preserves the active chat');

  const saveCount = calls.filter(call => call.method === 'system.preferences.set').length;
  await page.evaluate(() => { (window as any).lifecycle.removing('first'); (window as any).lifecycle.removalFailed('first', true); (window as any).go({ item: 'chat-uncertain' }); });
  await flush();
  assert.equal(calls.filter(call => call.method === 'system.preferences.set').length, saveCount, 'an uncertain removal is never silently retried or overwritten by navigation');
  assert.equal((await page.evaluate(() => (window as any).navigation.route)).item, 'chat-uncertain');
  projects = []; remembered = null;
  await page.evaluate(() => (window as any).reload());
  await page.waitForFunction(() => (window as any).navigation.route.project === null && (window as any).navigation.route.view === 'projects');
  assert.equal(await page.evaluate(() => localStorage.getItem('crossnode.project')), null);

  // Startup read/open race: a stale catalogue can contain the saved closed
  // project, while projects.open correctly rejects its completed removal.
  projects = [{ id: 'first', name: 'First', open: true }, { id: 'last', name: 'Last', open: false }];
  remembered = { project_id: 'last', view: 'team', item: 'chat-removed' }; rejectOpen = true;
  await page.goto(origin + '/?startup-removal');
  await page.waitForFunction(() => (window as any).navigation?.ready && (window as any).navigation.route.project === 'first');
  assert.equal((await page.evaluate(() => (window as any).navigation.route)).item, null);
  assert.equal(calls.filter(call => call.method === 'projects.open').length, 1, 'opening the missing saved target is attempted once, never re-registered');
  assert.deepEqual(errors, []);
});
