import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { createFixture } from '../scripts/fixture.ts';
import { testBrowser } from './helpers/browser.ts';

test(
  'creating a new conversation transitions ConversationDetail from loading to ready without hook errors, and Settings loads cleanly',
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

    await build({
      entryPoints: ['packages/workbench/src/app.tsx'],
      outdir: assetsRoot,
      bundle: true,
      preserveSymlinks: true,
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
    await fs.copyFile(
      path.resolve('packages/workbench/src/boot.js'),
      path.join(assetsRoot, 'boot.js'),
    );
    await fs.copyFile(
      path.resolve('packages/workbench/src/index.html'),
      path.join(assetsRoot, 'index.html'),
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
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto(launch_url, { waitUntil: 'domcontentloaded' });

    // Open New Conversation dialog and create a brand-new conversation so ConversationDetail
    // renders first while loading (!currentConversation) and then once conversations.get resolves.
    await page.getByRole('button', { name: /新建会话|New chat/ }).first().click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /创建会话|Create conversation/ }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });

    // The chat composer must mount and ViewLoadBoundary must NOT appear.
    await page.locator('[contenteditable="true"], textarea').first().waitFor({ state: 'visible' });
    assert.equal(await page.getByText(/此区域暂时无法加载|This area could not be loaded/).count(), 0);

    // Navigate to Settings and verify no ViewLoadBoundary error appears.
    await page.getByRole('button', { name: /设置|Settings/ }).click();
    await page.getByRole('button', { name: /返回会话|Back to chats/ }).waitFor({ state: 'visible' });
    await page.waitForTimeout(300);
    assert.equal(await page.getByText(/此区域暂时无法加载|This area could not be loaded/).count(), 0);

    assert.deepEqual(pageErrors, []);
  },
);
