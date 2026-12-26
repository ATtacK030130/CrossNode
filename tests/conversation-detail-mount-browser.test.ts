import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { createFixture } from '../scripts/fixture.ts';
import { publishWorkbench } from '../scripts/workbench-output.ts';
import { testBrowser } from './helpers/browser.ts';

test(
  'creating a new conversation transitions ConversationDetail from loading to ready without hook errors, and Agents + System settings views render cleanly',
  { timeout: 60000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-new-conv-load-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const assetsRoot = path.join(directory, 'workbench');
    const connectionServiceDirectory = path.join(directory, 'service');
    await fs.mkdir(assetsRoot, { recursive: true });
    await fs.mkdir(connectionServiceDirectory, { recursive: true });

    const compiled = await build({
      entryPoints: ['packages/workbench/src/app.tsx'],
      outdir: assetsRoot,
      bundle: true,
      preserveSymlinks: true,
      write: false,
      metafile: true,
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]',
      format: 'esm',
      target: 'es2022',
      jsx: 'automatic',
      loader: {
        '.woff': 'file',
        '.woff2': 'file',
        '.png': 'file',
        '.jpg': 'file',
        '.webp': 'file',
        '.svg': 'file',
        '.mp4': 'file',
      },
      assetNames: 'assets/[name]-[hash]',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    await publishWorkbench(
      compiled,
      assetsRoot,
      await fs.readFile(path.resolve('packages/workbench/src/index.html')),
      {
        extraFiles: [
          {
            path: path.join(assetsRoot, 'boot.js'),
            contents: await fs.readFile(path.resolve('packages/workbench/src/boot.js')),
          },
        ],
      },
    );

    const host = await Host.open(fixture.config);
    const server = new WorkbenchServer(host, {
      assetsRoot,
      connectionServiceDirectory,
      allowWsTransport: false,
    });
    t.after(async () => {
      await server.close();
      await host.close();
      await fs.rm(directory, { recursive: true, force: true });
    });
    await host.listen();
    const { launch_url } = await server.listen();

    server.backend.agentProfiles.create({
      id: 'fixture-agent',
      name: 'Fixture Agent',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [],
    });

    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(12000);
    const pageErrors: string[] = [];
    const loadedSystemChunks: number[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      if (/\/chunks\/view-system-[A-Z0-9]{8}\.js$/.test(new URL(response.url()).pathname)) {
        loadedSystemChunks.push(response.status());
      }
    });

    await page.goto(launch_url, { waitUntil: 'domcontentloaded' });
    const buildMeta = await page
      .locator('meta[name="crossnode-build"]')
      .getAttribute('content');
    assert.match(buildMeta ?? '', /^[a-f0-9]{16}$/);

    // Open New Conversation dialog and create a brand-new conversation so ConversationDetail
    // renders first while loading (!currentConversation) and then once conversations.get resolves.
    await page.getByRole('button', { name: /新建会话|New chat/ }).first().click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /创建会话|Create conversation/ }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });

    // The chat composer must mount and ViewLoadBoundary must NOT appear.
    await page.locator('[contenteditable="true"], textarea').first().waitFor({ state: 'visible' });
    assert.equal(await page.getByText(/此区域暂时无法加载|This area could not be loaded/).count(), 0);

    // Clicking "设置" enters the default management view (AgentsView / 成员档案); wait for actual content.
    await page.getByRole('button', { name: /设置|Settings/ }).click();
    await page.getByRole('button', { name: /返回会话|Back to chats/ }).waitFor({ state: 'visible' });
    await page.locator('.agents-roster-item', { hasText: 'Fixture Agent' }).first().waitFor({ state: 'visible' });
    assert.equal(await page.getByText(/此区域暂时无法加载|This area could not be loaded/).count(), 0);

    // Navigate explicitly into System settings (view-system) and wait for its actual settings categories nav.
    await page.locator('aside.rail a').filter({ hasText: /^设置$|^Settings$/ }).first().click();
    await page
      .getByRole('navigation', { name: /设置分类|Settings categories/ })
      .waitFor({ state: 'visible' });
    assert.deepEqual(loadedSystemChunks, [200]);
    assert.equal(await page.getByText(/此区域暂时无法加载|This area could not be loaded/).count(), 0);

    assert.deepEqual(pageErrors, []);
  },
);
