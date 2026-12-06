import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer, type ServerResponse } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { RememberedRoute } from '../packages/workbench/src/lib-navigation-memory.ts';

test('navigation survives a new desktop origin, preserves deep links, reopens only the remembered project and saves in order', { timeout: 45000 }, async t => {
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from'react';import{createRoot}from'react-dom/client';
    import{useResource,useRoute}from ${JSON.stringify(source + '/lib-hooks.ts')};
    import{read}from ${JSON.stringify(source + '/lib-api.ts')};
    import{useNavigationMemory}from ${JSON.stringify(source + '/lib-navigation-memory.ts')};
    if(new URLSearchParams(location.search).has('legacy'))localStorage.setItem('crossnode.project','first');
    window.initialLocal=localStorage.getItem('crossnode.project');
    function App(){const[route,go]=useRoute();const projects=useResource('projects',signal=>read('projects.list',{},signal));
      const memory=useNavigationMemory(route,projects.data,projects.reload);window.go=go;
      window.navigation={route,ready:memory.ready,project:memory.project};
      return <pre id="navigation">{JSON.stringify(window.navigation)}</pre>;}
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic' });
  const js = bundle.outputFiles[0].contents;
  let remembered: RememberedRoute | null = { project_id: 'last', view: 'sessions', item: 'chat-normal' };
  const projects = [{ id: 'first', name: 'First', open: true, is_primary: false },
    { id: 'primary', name: 'Old primary', open: true, is_primary: true },
    { id: 'last', name: 'Last', open: false, is_primary: false }];
  const calls: Array<{ method: string; params: any }> = [];
  let holdRead = true, holdWrite = false;
  const reads: Array<() => void> = [], writes: Array<() => void> = [];
  const handler = async (req: any, res: ServerResponse) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
    if (req.url === '/api/v1/rpc') {
      let body = ''; for await (const chunk of req) body += chunk;
      const request = JSON.parse(body); calls.push(request);
      const send = (data: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ api_version: '1', ok: true, request_id: request.request_id, data })); };
      const prefs = () => ({ locale: 'zh-CN', smart_titles: false, last_route: remembered });
      if (request.method === 'projects.list') send(projects);
      else if (request.method === 'system.preferences.get') {
        if (holdRead) reads.push(() => send(prefs())); else send(prefs());
      } else if (request.method === 'projects.open') {
        const project = projects.find(project => project.id === request.params.project_id)!;
        project.open = true; send(project);
      } else if (request.method === 'system.preferences.set') {
        const apply = () => { remembered = request.params.last_route; send(prefs()); };
        if (holdWrite) writes.push(apply); else apply();
      } else { res.statusCode = 400; res.end('unexpected ' + request.method); }
      return;
    }
    res.setHeader('Content-Type', 'text/html'); res.end('<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  };
  const servers = [createServer(handler), createServer(handler)];
  for (const server of servers) await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { for (const server of servers) await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }); });
  const origins = servers.map(server => 'http://127.0.0.1:' + (server.address() as { port: number }).port);
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(5000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(origins[0] + '/?legacy');
  await page.waitForFunction(() => !!(window as any).navigation);
  assert.equal((await page.evaluate(() => (window as any).navigation)).ready, false);
  assert.equal(calls.filter(call => call.method === 'system.preferences.set').length, 0);
  assert.equal(calls.filter(call => call.method === 'projects.open').length, 0);
  holdRead = false; for (const release of reads.splice(0)) release();
  await page.waitForFunction(() => (window as any).navigation.ready && (window as any).navigation.route.item === 'chat-normal');
  assert.equal((await page.evaluate(() => (window as any).navigation.route)).project, 'last');
  assert.deepEqual(calls.filter(call => call.method === 'projects.open').map(call => call.params.project_id), ['last']);
  assert.equal(calls.filter(call => call.method === 'system.preferences.set').length, 0, 'startup restoration must not write an empty default');

  await page.evaluate(() => (window as any).go({ view: 'sessions', item: 'chat-latest' }));
  await page.waitForFunction(() => (window as any).navigation.route.item === 'chat-latest');
  await page.waitForTimeout(100);
  assert.equal(remembered?.item, 'chat-latest');
  await page.goto(origins[1]);
  await page.waitForFunction(() => (window as any).navigation.ready && (window as any).navigation.route.item === 'chat-latest');
  assert.equal(await page.evaluate(() => (window as any).initialLocal), null, 'new port has a different localStorage origin');
  const saved = JSON.stringify(remembered);
  await page.evaluate(() => (window as any).go({ view: 'system' }));
  await page.waitForFunction(() => (window as any).navigation.route.view === 'system');
  await page.waitForTimeout(50);
  assert.equal(JSON.stringify(remembered), saved, 'settings must not replace the last conversation');

  holdRead = true;
  await page.goto(origins[1] + '/?deep=1#/p/first/sessions/chat-external');
  await page.waitForFunction(() => (window as any).navigation?.route.item === 'chat-external');
  const beforeDeep = calls.filter(call => call.method === 'system.preferences.set').length;
  holdRead = false; for (const release of reads.splice(0)) release();
  await page.waitForFunction(() => (window as any).navigation.ready);
  assert.equal((await page.evaluate(() => (window as any).navigation.route)).item, 'chat-external');
  await page.waitForTimeout(100);
  assert.equal(calls.filter(call => call.method === 'system.preferences.set').length, beforeDeep + 1);
  assert.equal(remembered?.project_id, 'first');

  holdWrite = true;
  await page.evaluate(() => (window as any).go({ project: 'last', view: 'sessions', item: 'chat-slow' }));
  await page.waitForFunction(() => (window as any).navigation.route.item === 'chat-slow');
  await page.waitForTimeout(50);
  assert.equal(writes.length, 1);
  await page.evaluate(() => (window as any).go({ project: 'first', view: 'sessions', item: 'chat-final' }));
  await page.waitForFunction(() => (window as any).navigation.route.item === 'chat-final');
  assert.equal(writes.length, 1, 'later preference writes wait for the earlier write');
  holdWrite = false; writes.splice(0).forEach(release => release());
  await page.waitForTimeout(150);
  assert.equal(remembered?.item, 'chat-final');

  projects.find(project => project.id === 'last')!.open = false;
  const openCalls = calls.filter(call => call.method === 'projects.open').length;
  const savedCalls = calls.filter(call => call.method === 'system.preferences.set').length;
  await page.goto(origins[0] + '/?closed=1#/p/last/sessions/chat-closed');
  await page.waitForFunction(() => (window as any).navigation.ready);
  assert.equal((await page.evaluate(() => (window as any).navigation.project)).open, false);
  assert.equal(calls.filter(call => call.method === 'projects.open').length, openCalls, 'explicit links never implicitly reopen projects');
  assert.equal(calls.filter(call => call.method === 'system.preferences.set').length, savedCalls, 'a closed project cannot overwrite the saved open conversation');

  holdRead = true;
  await page.goto(origins[0] + '/?move-before-preferences=1');
  await page.waitForFunction(() => !!(window as any).navigation);
  await page.evaluate(() => (window as any).go({ project: 'primary', view: 'sessions', item: 'chat-manual' }));
  holdRead = false; reads.splice(0).forEach(release => release());
  await page.waitForFunction(() => (window as any).navigation.ready && (window as any).navigation.route.item === 'chat-manual');
  await page.waitForTimeout(100);
  assert.equal(remembered?.item, 'chat-manual', 'navigation made while hydration is pending wins over saved preferences');
  assert.deepEqual(errors, []);
});
