import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { chatSendPrefix, chatStorageEndpoint } from '../packages/workbench/chat-storage-contract.ts';

const message = '跨端口草稿 </script> $&';

test('drafts, uploaded attachments and a lost send receipt survive a new Host origin', { timeout: 45000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-chat-restart-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const assetsRoot = path.join(directory, 'assets');
  const connectionServiceDirectory = path.join(directory, 'service');
  await fs.mkdir(assetsRoot);
  await fs.mkdir(connectionServiceDirectory);
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {ChatComposer} from ${JSON.stringify(src + '/ui-conversation.tsx')};
      import {intents, mutate, replayIntent} from ${JSON.stringify(src + '/lib-api.ts')};
      import {useStore} from ${JSON.stringify(src + '/lib-store.ts')};
      function App() {
        const [failure, setFailure] = useState('');
        const [saved] = useStore(intents).filter(intent => intent.method === 'conversations.send' && intent.error);
        return <>
          {failure && <output>{failure}</output>}
          {saved && <button onClick={() => void replayIntent(saved)}>核对原请求</button>}
          <ChatComposer attachmentProjectId="p0-workspace" draftKey="conversation:one" onSend={async (text, ids) => {
            setFailure('');
            try {
              await mutate('conversations.send', {conversation_id:'one',id:'session-one',expected_revision:1,
                idempotency_key:'turn-one',text,attachments:ids.map(artifact_id=>({artifact_id}))}, '发送消息');
              return true;
            } catch (error) { setFailure(error.code); return false; }
          }} />
        </>;
      }
      createRoot(document.getElementById('root')).render(<App/>);
    ` },
    bundle: true, outdir: assetsRoot, entryNames: 'app', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  await fs.writeFile(path.join(assetsRoot, 'index.html'), '<html><head></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  let running: { host: Host; server: WorkbenchServer } | undefined;
  t.after(async () => {
    await browser.close();
    if (running) { await running.server.close(); await running.host.close(); }
    await fs.rm(directory, { recursive: true, force: true });
  });
  async function start() {
    const host = await Host.open(fixture.config);
    // This test injects HTTP faults via Playwright page.route('/api/v1/rpc' | '/api/v1/chat-storage').
    const server = new WorkbenchServer(host, { assetsRoot, connectionServiceDirectory, allowWsTransport: false });
    running = { host, server };
    await host.listen();
    return server.listen();
  }
  const first = await start();
  const route = '/api/v1/rpc';
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  let original: { request_id: string; method: string; params: { text: string; attachments: Array<{ artifact_id: string }> } } | undefined;
  let repeated: typeof original;
  await page.route('**' + route, async request => {
    const rpc = request.request().postDataJSON() as NonNullable<typeof original>;
    if (rpc.method !== 'conversations.send') return request.continue();
    if (!original) {
      original = rpc;
      assert.ok(running?.server.backend.db.prepare('SELECT 1 FROM workbench_chat_storage WHERE key=?').get(chatSendPrefix + rpc.request_id));
      return request.abort();
    }
    repeated = rpc;
    return request.fulfill({ json: { api_version: '1', request_id: rpc.request_id, ok: true, data: {} } });
  });
  await page.goto(first.launch_url);
  const composer = () => page.getByRole('textbox', { name: '消息' });
  await composer().fill(message);
  await page.locator('input[type=file]').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('attachment') });
  await page.locator('.chat-attachment[data-state="ready"]').waitFor();
  const storageRoute = '**' + chatStorageEndpoint;
  await page.route(storageRoute, route => {
    if (route.request().postDataJSON().key.startsWith(chatSendPrefix)) return route.fulfill({ status: 503 });
    return route.continue();
  });
  await composer().press('Enter');
  await page.getByText('CHAT_STORAGE_UNAVAILABLE', { exact: true }).waitFor();
  assert.equal(Boolean(original), false, 'A send must wait for its recovery record');
  assert.equal(await composer().inputValue(), message);
  assert.equal(await page.locator('.chat-attachment[data-state="ready"]').count(), 1);
  await page.unroute(storageRoute);
  await composer().press('Enter');
  await page.getByRole('button', { name: '核对原请求' }).waitFor();
  assert.equal(original?.params.text, message);
  assert.equal(original?.params.attachments.length, 1);

  const old = running!;
  await old.server.close();
  await old.host.close();
  running = undefined;
  const second = await start();
  assert.notEqual(second.endpoint, first.endpoint);
  const anonymous = await fetch(second.endpoint + chatStorageEndpoint, {
    method: 'POST', headers: { Origin: second.endpoint, 'Content-Type': 'application/json', 'X-Crossnode-Control': '1' },
    body: JSON.stringify({ key: 'crossnode.chat-text.v1.' + fixture.config.workspace.id + '.conversation%3Aone', value: null }),
  });
  assert.equal(anonymous.status, 401);
  await page.goto(second.launch_url);
  await page.locator('.chat-attachment[data-state="ready"]').waitFor();
  assert.equal(await composer().inputValue(), message);
  assert.equal(await page.getByText('note.txt').count(), 1);
  await page.getByRole('button', { name: '核对原请求' }).waitFor();
  assert.equal(repeated, undefined, 'Opening the recovered conversation must not re-submit it');
  const cleared = (prefix: string) => page.waitForResponse(response => {
    if (!response.url().endsWith(chatStorageEndpoint) || response.status() !== 204) return false;
    const write = response.request().postDataJSON() as { key: string; value: unknown };
    return write.key.startsWith(prefix) && write.value === null;
  });
  await Promise.all([cleared(chatSendPrefix), page.getByRole('button', { name: '核对原请求' }).click()]);
  assert.deepEqual(repeated, original);
  await Promise.all([cleared('crossnode.chat-attachments.'), page.getByRole('button', { name: '移除 note.txt' }).click()]);
  await Promise.all([cleared('crossnode.chat-text.'), composer().fill('')]);
  await page.reload();
  assert.equal(await composer().inputValue(), '');
  assert.equal(await page.locator('.chat-attachment').count(), 0);
  assert.equal(await page.getByRole('button', { name: '核对原请求' }).count(), 0);
});
