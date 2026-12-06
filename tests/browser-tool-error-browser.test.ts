import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('browser failure row is readable and expanded diagnostics retain the original code and receipt',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const result = 'Error: ' + JSON.stringify({ execution_node_id: 'local-fixture', data: {
      id: 'op-fixture', status: 'failed', result: { error: { code: 'BROWSER_PAGE_CHANGED',
        message: 'The page changed since it was observed. Read the current page before acting.',
        browser_recovery: { action_executed: false, expected_revision: 3, current_revision: 6, next_action: 'review_snapshot',
          snapshot: { page_revision: 6, page_changed: false } },
      } },
    } });
    const event = (sequence: number, data: unknown) => ({ sequence, kind: 'native.event', payload: {
      native: { method: 'session.event', params: { event: data } },
    } });
    const events = [
      event(1, { type: 'tool/call', data: { callId: 'click', name: 'mcp__crossnode__browser_action',
        arguments: JSON.stringify({ browser_id: 'tab-fixture', action: 'click', selector: 'button', expected_revision: 3 }) } }),
      event(2, { type: 'tool/result', data: { message: { toolCallId: 'click', isError: true, content: [{ type: 'text', text: result }] } } }),
      event(3, { type: 'tool/call', data: { callId: 'command', name: 'mcp__crossnode__commands_exec',
        arguments: JSON.stringify({ executable: 'pwsh.exe', args: ['-Command', 'ffmpeg'], idempotency_key: 'command' }) } }),
      event(4, { type: 'tool/result', data: { message: { toolCallId: 'command', content: [{ type: 'text',
        text: JSON.stringify({ data: { id: 'op-command', status: 'running' } }) }] } } }),
      event(5, { type: 'tool/call', data: { callId: 'command-status', name: 'mcp__crossnode__commands_status',
        arguments: JSON.stringify({ operation_id: 'op-command' }) } }),
      event(6, { type: 'tool/result', data: { message: { toolCallId: 'command-status', content: [{ type: 'text',
        text: JSON.stringify({ data: { id: 'op-command', status: 'failed', result: {
          exit_code: 7, stdout: 'diagnostic output', stderr: 'real command failure',
        } } }) }] } } }),
    ];
    const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client';
      import {TurnSteps} from ${JSON.stringify(source + '/ui-steps.tsx')};
      import ${JSON.stringify(source + '/styles.css')};
      window.fetch=async(url,options)=>{const request=JSON.parse(options.body);
        if(request.method!=='sessions.events')throw Error('Unexpected request '+request.method);
        return new Response(JSON.stringify({ok:true,api_version:'1',request_id:request.request_id,
          data:request.params.after?[]:${JSON.stringify(events)}}),{headers:{'Content-Type':'application/json'}});};
      createRoot(document.getElementById('root')).render(<TurnSteps projectId="project" provider="dsh" sessionId="session" live={false}/>);
    ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
      loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
    const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.contents;
    const server = createServer((request, response) => {
      if (request.url === '/app.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
      else if (request.url === '/app.css') response.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
      else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.locator('.steps-head').click();
    const row = page.locator('.step[data-kind="browser"] .step-line');
    await row.waitFor();
    const text = await row.innerText();
    assert.match(text, /Page changed; action not performed\. A fresh snapshot is available\./);
    assert.match(text, /revision 3 → 6/);
    assert.doesNotMatch(text, /execution_node_id|Error:|request_hash/);
    await row.click();
    const details = await page.locator('.step[data-kind="browser"] .step-detail').innerText();
    assert.match(details, /BROWSER_PAGE_CHANGED/);
    assert.match(details, /op-fixture/);
    assert.match(details, /local-fixture/);
    assert.match(details, /"action_executed": false/);
    const command = page.locator('.step[data-kind="command"]');
    assert.match(await command.locator('.step-line').innerText(), /Exit 7/);
    await command.locator('.step-line').click();
    const final = await command.locator('.step-detail').innerText();
    assert.match(final, /Latest execution result/);
    assert.match(final, /"status": "failed"/);
    assert.match(final, /"exit_code": 7/);
    assert.match(final, /diagnostic output/);
    assert.match(final, /real command failure/);
    assert.doesNotMatch(final, /"status": "running"/);
    await command.getByText('Initial launch receipt', { exact: true }).click();
    assert.match(await command.locator('.step-initial-receipt').innerText(), /"status": "running"/);
    assert.deepEqual(errors, []);
  });
