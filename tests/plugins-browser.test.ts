import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { testBrowser } from './helpers/browser.ts';

const shots = path.resolve('.scratch/plugins-ui');
const clientSource = (title: string, address: string) => `export default function (cn) {
  const { h, React, ui } = cn;
  function Page({ projectId }) {
    const [note, setNote] = React.useState('');
    const [pushed, setPushed] = React.useState('');
    React.useEffect(() => cn.onHost('pushed', setPushed), []);
    return h('div', { className: 'page', id: 'demo-page' },
      h('h1', { className: 'h1' }, ${JSON.stringify(title)}),
      h('p', { id: 'demo-project' }, projectId),
      h(ui.Button, { onClick: async () => setNote(await cn.host('greet', 'cn')) }, 'Ask host'),
      h(ui.Button, { onClick: async () => setNote(await (await fetch(${JSON.stringify(address)})).text()) }, 'Ask network'),
      h('p', { id: 'demo-note' }, note), h('p', { id: 'demo-pushed' }, pushed));
  }
  cn.addPage({ id: 'main', title: ${JSON.stringify(title)}, icon: '🧩', render: Page });
  cn.addPage({ id: 'broken', title: 'Broken page', render: () => { throw new Error('render exploded'); } });
  cn.addPanel({ title: 'Demo panel', icon: 'flag', mount: (el, props) => { el.textContent = 'panel for ' + props.conversationId; return () => { window.panelClosed = true; }; } });
  cn.addTitlebarItem({ title: 'Demo popover', icon: 'usage', width: 300, render: ({ projectId, close }) => h('div', { id: 'demo-popover' }, h(cn.ProviderMark, { provider: 'claude' }), 'popover for ' + projectId, h(ui.Button, { onClick: close }, 'Close it')) });
  cn.addComposerItem({ render: (composer) => h(ui.Button, { small: true, variant: 'quiet', onClick: () => composer.insertText('from button') }, 'Demo item') });
  cn.addCommand({ name: 'demo-say', description: 'Demo command', argumentHint: '<text>', run: (argument, composer) => composer.setText('said ' + argument) });
  cn.addCommand({ name: 'demo-fail', description: 'Demo failure', run: () => { throw new Error('command exploded'); } });
  cn.addStyle('#demo-page { --demo: added; }');
  return () => { window.demoStopped = (window.demoStopped ?? 0) + 1; };
}`;

test('a plugin adds pages, panels, composer items and commands to the real workbench, and never locks the owner out', { timeout: 180_000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  await fs.mkdir(shots, { recursive: true });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-plugins-ui-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const assetsRoot = path.join(directory, 'assets');
  await build({
    entryPoints: ['packages/workbench/src/app.tsx'], bundle: true, outdir: assetsRoot, minify: true,
    splitting: true, chunkNames: 'chunks/[name]-[hash]', target: 'es2022',
    platform: 'browser', format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  for (const name of ['index.html', 'boot.js']) await fs.copyFile('packages/workbench/src/' + name, path.join(assetsRoot, name));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host, { assetsRoot, connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false });
  const outside = createServer((_, res) => { res.setHeader('Access-Control-Allow-Origin', '*'); res.end('from outside'); });
  await new Promise<void>((resolve) => outside.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    outside.closeAllConnections();
    outside.close();
    await server.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  const { backend } = server;
  backend.catalogRefresh?.stop();
  backend.accountRefresh?.stop();
  backend.prepareFreshClaudeConversation = async () => {};
  t.mock.method(backend, 'prewarmRuntime', () => {});
  await server.listen();
  const project = fixture.config.workspace.id;
  backend.agentProfiles.create({ id: 'profile', name: 'Test', provider: 'claude', node_id: 'local', executable: path.join(directory, 'unused-agent.exe') });
  backend.conversations.create({ id: 'chat-plugin', project_id: project, agent_profile_id: 'profile', expected_profile_revision: 1 });
  backend.preferences.set('zh-CN', { project_id: project, view: 'sessions', item: 'chat-plugin' });

  const address = `http://127.0.0.1:${(outside.address() as AddressInfo).port}/`;
  const plugin = path.join(directory, 'demo');
  await fs.mkdir(plugin);
  await fs.writeFile(path.join(plugin, 'plugin.json'), JSON.stringify({ id: 'demo', name: 'Demo plugin', version: '1.2.3', description: 'Shows every slot.' }));
  await fs.writeFile(path.join(plugin, 'client.js'), clientSource('Demo page', address));
  await fs.writeFile(path.join(plugin, 'client.css'), '#demo-page { outline-style: dashed; }');
  await fs.writeFile(path.join(plugin, 'host.mjs'), `export default (cn) => { cn.handle('greet', (name) => { cn.emit('pushed', 'pushed ' + name); return 'hello ' + name; }); }`);

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const foot = page.locator('.rail-workspace-foot');
  const row = page.locator('[data-plugin="demo"]');
  const isOn = (item: typeof row, checked: boolean) => item.getByRole('switch', { checked }).and(item.locator(':enabled')).waitFor();
  const open = (view: string) => page.evaluate((hash) => { location.hash = hash; }, `#/p/${project}/${view}`);

  // Install from the management page.
  await page.goto(server.issueLaunchLink());
  await foot.getByRole('button', { name: '设置', exact: true }).click();
  await page.locator('.nav-manage-list').getByRole('link', { name: '插件', exact: true }).click();
  await page.getByText('还没有插件').waitFor();
  await page.screenshot({ path: path.join(shots, 'empty.png') });
  await page.getByLabel('插件地址').fill(path.join(directory, 'nowhere'));
  await page.getByRole('button', { name: '安装', exact: true }).click();
  await page.getByText(/找不到文件夹/).waitFor();
  assert.equal(await page.getByText(/结果未确认/).count(), 0, 'nothing was installed, and the message is certain about it');
  // Written before the page reloads by itself, and still there afterwards.
  await open('sessions/chat-plugin');
  await page.locator('.chat-composer .chat-input:visible').first().fill('kept draft');
  await open('plugins');
  await page.evaluate(() => { (window as any).sameLoad = true; });
  await page.getByLabel('插件地址').fill(plugin);
  await page.getByRole('button', { name: '安装', exact: true }).click();
  await isOn(row, true);
  assert.equal(await page.getByText(/找不到文件夹/).count(), 0);
  await page.locator('.nav-manage-list').getByRole('link', { name: 'Demo page' }).waitFor();
  await page.screenshot({ path: path.join(shots, 'list.png') });

  // The first plugin needs one reload before pages may use the network. The page did that itself.
  await page.waitForFunction(() => !(window as any).sameLoad && document.querySelector('meta[name="crossnode-plugins"]'));
  await isOn(row, true);
  assert.equal(await page.getByText('刷新一次，插件才能访问网络').count(), 0);
  await page.locator('.nav-manage-list').getByRole('link', { name: 'Demo page' }).click();
  assert.equal(await page.locator('#demo-project').innerText(), project);
  await page.getByRole('button', { name: 'Ask host' }).click();
  await page.waitForFunction(() => document.querySelector('#demo-note')?.textContent === 'hello cn');
  await page.waitForFunction(() => document.querySelector('#demo-pushed')?.textContent === 'pushed cn');
  await page.getByRole('button', { name: 'Ask network' }).click();
  await page.waitForFunction(() => document.querySelector('#demo-note')?.textContent === 'from outside');
  assert.deepEqual(await page.locator('#demo-page').evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.outlineStyle, style.getPropertyValue('--demo').trim()];
  }), ['dashed', 'added']);
  await page.screenshot({ path: path.join(shots, 'page.png') });

  // The titlebar button opens its popover below itself; Escape, a click elsewhere, the button and the plugin all close it.
  const popoverButton = page.locator('.app-titlebar-left').getByRole('button', { name: 'Demo popover' });
  const popover = page.getByRole('dialog', { name: 'Demo popover' });
  await popoverButton.click();
  await popover.getByText('popover for ' + project).waitFor();
  assert.equal(await popover.locator('.provider-mark').count(), 1);
  const [buttonBox, popoverBox] = [(await popoverButton.boundingBox())!, (await popover.boundingBox())!];
  assert.equal(popoverBox.width, 300);
  assert.ok(popoverBox.y >= buttonBox.y + buttonBox.height && popoverBox.x === Math.round(buttonBox.x), 'the popover hangs from its button');
  await page.screenshot({ path: path.join(shots, 'titlebar.png') });
  await popover.getByText('popover for').click();
  assert.equal(await popover.count(), 1, 'a click inside keeps it open');
  for (const dismiss of [
    () => page.keyboard.press('Escape'),
    () => page.locator('#demo-page h1').click(),
    () => popoverButton.click(),
    () => popover.getByRole('button', { name: 'Close it' }).click(),
  ]) {
    if (!(await popover.count())) await popoverButton.click();
    await popover.waitFor();
    await dismiss();
    await popover.waitFor({ state: 'detached' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await popoverButton.click();
  await popover.waitFor();
  assert.ok(await popover.evaluate((element) => element.getBoundingClientRect().right <= innerWidth), 'a narrow window keeps the button and its popover');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 900 });

  // One broken page keeps to itself.
  await page.locator('.nav-manage-list').getByRole('link', { name: 'Broken page' }).click();
  await page.getByText('render exploded').waitFor();
  assert.equal(await page.locator('.nav-manage-list').getByRole('link', { name: 'Demo page' }).count(), 1);

  // The conversation: toolbar item, commands and side panel.
  await open('sessions/chat-plugin');
  const input = page.locator('.chat-composer .chat-input:visible').first();
  const text = () => input.evaluate((element) => (element instanceof HTMLTextAreaElement ? element.value : element.textContent ?? '').trim());
  await page.getByRole('button', { name: 'Demo item' }).waitFor();
  assert.equal(await text(), 'kept draft', 'the reload kept the unsent message');
  await input.fill('');
  await page.getByRole('button', { name: 'Demo item' }).click();
  assert.equal(await text(), 'from button');
  await page.screenshot({ path: path.join(shots, 'conversation.png') });
  await input.fill('');
  await input.pressSequentially('/demo-');
  await page.getByText('Demo command').first().waitFor();
  await page.screenshot({ path: path.join(shots, 'command.png') });
  await input.pressSequentially('say hi');
  await input.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-composer .chat-input')].some((element) =>
    ((element as HTMLTextAreaElement).value ?? element.textContent).trim() === 'said hi'));
  await input.fill('');
  await input.pressSequentially('/demo-fail');
  await input.press('Enter');
  await page.locator('.toast').getByText(/command exploded/).waitFor();
  assert.equal(await text(), '/demo-fail', 'a failed command gives the text back');
  await input.fill('');
  await page.getByRole('button', { name: 'Demo panel' }).first().click();
  await page.getByText('panel for chat-plugin').waitFor();
  await page.screenshot({ path: path.join(shots, 'panel.png') });

  // Edited files take effect without a page reload, and the old version is cleaned up.
  await fs.writeFile(path.join(plugin, 'client.js'), clientSource('Edited page', address));
  await open('plugins');
  await row.getByRole('button', { name: '重新加载' }).click();
  await page.locator('.nav-manage-list').getByRole('link', { name: 'Edited page' }).waitFor();
  assert.equal(await page.locator('.nav-manage-list').getByRole('link', { name: 'Demo page' }).count(), 0);
  assert.equal(await popoverButton.count(), 1, 'the reloaded plugin replaces its titlebar button');
  assert.deepEqual(await page.evaluate(() => [(window as any).demoStopped, (window as any).panelClosed]), [1, true]);

  // A client.js that cannot load is reported in the list.
  await fs.writeFile(path.join(plugin, 'client.js'), 'export default () => { throw new Error("client exploded"); }');
  await row.getByRole('button', { name: '重新加载' }).click();
  await row.getByText('client exploded').waitFor();
  await row.getByText('出错', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(shots, 'error.png') });
  await fs.writeFile(path.join(plugin, 'client.js'), clientSource('Demo page', address));
  await row.getByRole('button', { name: '重新加载' }).click();
  await row.getByText('出错', { exact: true }).waitFor({ state: 'detached' });
  await isOn(row, true);

  // Two starts that never settled: the third opens without plugin code and says so.
  await page.waitForFunction(() => !localStorage.getItem('crossnode.plugins.boot'));
  await page.evaluate(() => window.addEventListener('pagehide', () => localStorage.setItem('crossnode.plugins.boot', '2')));
  await page.reload();
  await page.getByText('插件的界面部分已暂停').waitFor();
  assert.equal(await page.getByRole('link', { name: 'Demo page' }).count(), 0);
  await page.getByRole('button', { name: '恢复并刷新' }).click();
  await page.locator('.nav-manage-list').getByRole('link', { name: 'Demo page' }).waitFor();

  // One switch turns it off, on and off again. It moves at once, before the Host has answered.
  const pluginPage = page.locator('.nav-manage-list').getByRole('link', { name: 'Demo page' });
  const setEnabled = backend.plugins.setEnabled.bind(backend.plugins);
  let answer = () => {};
  const slow = t.mock.method(backend.plugins, 'setEnabled', async (id: string, enabled: boolean) => {
    await new Promise<void>((resolve) => { answer = resolve; });
    return setEnabled(id, enabled);
  });
  await row.getByRole('switch').click();
  await row.getByRole('switch', { checked: false }).waitFor();
  assert.equal(await pluginPage.count(), 1, 'the Host has not answered yet');
  for (let i = 0; !slow.mock.callCount() && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  slow.mock.restore();
  answer();
  await pluginPage.waitFor({ state: 'detached' });
  await isOn(row, false);
  assert.equal(await popoverButton.count(), 0);
  assert.equal(await row.locator('b').evaluate((element) => getComputedStyle(element).textDecorationLine), 'line-through');
  await page.screenshot({ path: path.join(shots, 'off.png') });
  // A plugin that cannot be turned on puts the switch back and says why.
  await fs.rename(path.join(plugin, 'plugin.json'), path.join(plugin, 'moved.json'));
  await row.getByRole('switch').click();
  await page.locator('.plugins-page [role=alert]').getByText(/plugin\.json/).waitFor();
  await isOn(row, false);
  await fs.rename(path.join(plugin, 'moved.json'), path.join(plugin, 'plugin.json'));
  await row.getByRole('switch').click();
  await pluginPage.waitFor();
  await isOn(row, true);
  await row.getByRole('switch').click();
  await isOn(row, false);

  // Off and removed.
  await page.waitForFunction(() => !document.querySelector('.nav-manage-list a[href*="/plugin/"]'));
  await open('plugin/demo%3Amain');
  await page.getByText('这个插件没有在运行').waitFor();
  await page.getByRole('link', { name: '打开插件列表' }).click();
  await row.getByRole('button', { name: '卸载 Demo plugin' }).click();
  await row.getByRole('button', { name: '卸载', exact: true }).click();
  await page.getByText('还没有插件').waitFor();

  // The starter plugin, made and used from the page.
  await page.getByRole('button', { name: '新建插件' }).click();
  await page.getByLabel('id', { exact: false }).first().fill('starter');
  await page.getByLabel('放在哪个文件夹下（可选）').fill(directory);
  await page.screenshot({ path: path.join(shots, 'create.png') });
  await page.getByRole('button', { name: '新建', exact: true }).click();
  await page.locator('.nav-manage-list').getByRole('link', { name: 'starter' }).click();
  await page.locator('.page textarea').fill('remember me');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.toast').getByText('已保存').waitFor();
  await page.screenshot({ path: path.join(shots, 'starter.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await open('plugins');
  await page.locator('[data-plugin="starter"]').waitFor();
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1), 'the list fits a narrow window');
  await page.screenshot({ path: path.join(shots, 'narrow.png') });

  // An upload under way would be lost, so then the page leaves the reload to the user.
  await page.setViewportSize({ width: 1440, height: 900 });
  const starter = page.locator('[data-plugin="starter"]');
  await starter.getByRole('switch').click();
  await isOn(starter, false);
  await page.reload();
  await starter.waitFor();
  assert.equal(await page.locator('meta[name="crossnode-plugins"]').count(), 0);
  await open('sessions/chat-plugin');
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let uploading = false;
  await page.route((url) => url.pathname === '/api/v1/attachments/upload', async (route) => {
    uploading = true;
    await held;
    await route.abort().catch(() => {});
  });
  await page.locator('.chat-composer input[type=file]').first()
    .setInputFiles({ name: 'large.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(17 * 1024 * 1024, 1) });
  for (let i = 0; !uploading && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(uploading, 'the upload is under way');
  await open('plugins');
  await page.evaluate(() => { (window as any).sameLoad = true; });
  await starter.getByRole('switch').click();
  await page.getByText('刷新一次，插件才能访问网络').waitFor();
  await page.getByText(/所以没有自动刷新/).waitFor();
  await page.screenshot({ path: path.join(shots, 'reload-held.png') });
  assert.equal(await page.evaluate(() => (window as any).sameLoad), true);
  release();
  assert.deepEqual(errors, []);
});
