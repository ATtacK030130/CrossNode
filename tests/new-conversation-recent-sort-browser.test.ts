import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { agentControlCapabilities } from '../packages/agent-host/src/native-controls.ts';

const baseProfile = {
  provider: 'claude',
  node_id: 'local',
  executable: 'C:/fixture/claude.exe',
  executable_args: [],
  environment_keys: [],
  web_search: 'disabled',
  revision: 1,
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
  archived_at: null,
};

const profiles = [
  { ...baseProfile, id: 'agent-a', name: 'Alpha Agent' },
  { ...baseProfile, id: 'agent-b', name: 'Beta Agent' },
  { ...baseProfile, id: 'agent-c', name: 'Gamma Agent' },
];

let bundle: Promise<Uint8Array> | undefined;
function application() {
  return (bundle ??= (async () => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const result = await build({
      stdin: {
        contents: `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NewConversationDialog } from ${JSON.stringify(src + '/ui-conversation.tsx')};
import { mutate } from ${JSON.stringify(src + '/lib-api.ts')};
const profiles = ${JSON.stringify(profiles)};
function Fixture() {
  const [open, setOpen] = useState(true);
  return <>
    <button type="button" data-testid="reopen" onClick={() => setOpen(true)}>Reopen</button>
    {open && (
      <NewConversationDialog
        profiles={profiles}
        onClose={() => setOpen(false)}
        onCreate={async (choice) => {
          await mutate('conversations.create', { ...choice, project_id: 'project-fixture' }, 'Create fixture conversation');
          setOpen(false);
        }}
      />
    )}
  </>;
}
createRoot(document.getElementById('root')).render(<Fixture />);`,
        resolveDir: process.cwd(),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      loader: {
        '.css': 'empty',
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.mp4': 'empty',
        '.svg': 'empty',
      },
    });
    return result.outputFiles[0].contents;
  })());
}

test('NewConversationDialog keeps Agent recency and omits the retired squad choice', { timeout: 30000 }, async (t) => {
  const js = await application();
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/app.js' ? 'text/javascript' : 'text/html');
    response.end(
      request.url === '/app.js'
        ? js
        : '<!doctype html><html data-locale="zh-CN"><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  let failNextCreate = false;
  page.on('pageerror', (error) => errors.push(error.message));

  t.after(async () => {
    await browser.close();
    server.close();
  });

  await page.route('**/api/v1/rpc', async (route) => {
    const request = JSON.parse(route.request().postData() ?? '{}');
    const ok = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data }),
      });
    if (request.method === 'agent_profiles.get') {
      const found = profiles.find((item) => item.id === request.params.id) ?? profiles[0];
      return ok(found);
    }
    if (request.method === 'agent_profiles.controls') {
      return ok(agentControlCapabilities('claude'));
    }
    if (request.method === 'conversations.create') {
      if (failNextCreate) {
        failNextCreate = false;
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            api_version: '1',
            request_id: request.request_id,
            ok: false,
            error: { code: 'INVALID_REQUEST', message: 'Simulated failure', outcome: 'rejected' },
          }),
        });
      }
      return ok({ id: request.params.id, revision: 1 });
    }
    return route.fulfill({ status: 404, body: 'unexpected ' + request.method });
  });

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await page.goto(`http://127.0.0.1:${address.port}/`);

  const readTitles = async () =>
    page.locator('.nc-list .nc-title').evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim()));

  // Initial order preserves profile list order, with first item selected.
  await page.getByRole('radio', { name: /Alpha Agent/ }).waitFor({ state: 'visible' });
  assert.deepEqual(await readTitles(), ['Alpha Agent', 'Beta Agent', 'Gamma Agent']);
  assert.equal(await page.getByRole('radio', { name: /Alpha Agent/ }).getAttribute('aria-checked'), 'true');

  // Clicking Gamma Agent selects it without reordering the open dialog.
  await page.getByRole('radio', { name: /Gamma Agent/ }).click();
  assert.deepEqual(await readTitles(), ['Alpha Agent', 'Beta Agent', 'Gamma Agent']);
  assert.equal(await page.getByRole('radio', { name: /Gamma Agent/ }).getAttribute('aria-checked'), 'true');

  // Create conversation with Gamma Agent, then reopen -> Gamma Agent is first and pre-selected.
  await page.getByRole('button', { name: '创建会话', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByTestId('reopen').click();
  await page.getByRole('radio', { name: /Gamma Agent/ }).waitFor({ state: 'visible' });
  assert.deepEqual(await readTitles(), ['Gamma Agent', 'Alpha Agent', 'Beta Agent']);
  assert.equal(await page.getByRole('radio', { name: /Gamma Agent/ }).getAttribute('aria-checked'), 'true');

  // A rejected creation does not reorder the list.
  failNextCreate = true;
  await page.getByRole('radio', { name: /Beta Agent/ }).click();
  await page.getByRole('button', { name: '创建会话', exact: true }).click();
  await page.getByText('Simulated failure').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByTestId('reopen').click();
  await page.getByRole('radio', { name: /Gamma Agent/ }).waitFor({ state: 'visible' });
  assert.deepEqual(await readTitles(), ['Gamma Agent', 'Alpha Agent', 'Beta Agent']);

  // Creating with Beta Agent moves it ahead of Gamma Agent (preserving Gamma ahead of Alpha).
  await page.getByRole('radio', { name: /Beta Agent/ }).click();
  await page.getByRole('button', { name: '创建会话', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByTestId('reopen').click();
  await page.getByRole('radio', { name: /Beta Agent/ }).waitFor({ state: 'visible' });
  assert.deepEqual(await readTitles(), ['Beta Agent', 'Gamma Agent', 'Alpha Agent']);
  assert.equal(await page.getByRole('radio', { name: /Beta Agent/ }).getAttribute('aria-checked'), 'true');

  assert.equal(await page.getByRole('button', { name: '使用编队', exact: true }).count(), 0);

  assert.deepEqual(errors, []);
});
