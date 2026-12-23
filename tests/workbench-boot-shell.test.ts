import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';

test('index.html carries the same boot shell that React renders next', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-boot-shell-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const outfile = path.join(dir, 'shell.cjs');
  await build({
    stdin: {
      contents: `import { createElement } from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { BootShell } from './packages/workbench/src/ui-boot-stage.tsx';
        export const html = renderToStaticMarkup(createElement(BootShell));`,
      resolveDir: process.cwd(), loader: 'tsx',
    },
    bundle: true, outfile, platform: 'node', format: 'cjs', jsx: 'automatic', loader: { '.css': 'empty' },
  });
  const { html } = createRequire(import.meta.url)(outfile) as { html: string };
  const page = await fs.readFile('packages/workbench/src/index.html', 'utf8');
  const shell = page.match(/<div id="root"><!--[^]*?-->([^]*)<\/div><script type="module"/)?.[1];
  assert.ok(shell, 'static shell is inside #root');
  // CSP drops style attributes, so the document must not rely on any.
  assert.doesNotMatch(page, / style="/);
  const label = /<p class="boot-label">[^]*?<\/p>/;
  assert.equal(shell.replace(label, ''), html.replace(/ style="[^"]*"/g, '').replace(label, ''));
  assert.match(html, /<p class="boot-label">正在启动<\/p>/);
  assert.match(shell, /<span lang="zh-CN">正在启动<\/span>/);
  const { toTraditionalZh } = await import('../packages/workbench/src/lib-zh-tw.ts');
  assert.ok(shell.includes(`<span lang="zh-TW">${toTraditionalZh('正在启动')}</span>`));
});

test('boot.js lets the frameless desktop window be moved and closed before React mounts', async () => {
  const source = await fs.readFile('packages/workbench/src/boot.js', 'utf8');
  const calls: string[] = [];
  const control = (name: string) => () => { calls.push(name); return Promise.reject(new Error('unavailable')); };
  const listeners: Record<string, (event: unknown) => void> = {};
  const dataset: Record<string, string> = {};
  vm.runInNewContext(source, {
    crossnodeDesktop: { windowControls: { minimize: control('minimize'), toggleMaximize: control('toggleMaximize'),
      close: control('close'), startDragging: control('startDragging') } },
    document: { documentElement: { dataset, style: { setProperty() {} } },
      addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; } },
    location: { hash: '' }, localStorage: { getItem: () => null }, innerWidth: 1920, screen: { availWidth: 1920 },
  });
  assert.equal(dataset.bootControls, 'true');
  assert.equal(dataset.bootMaximized, 'true');
  const inside = (selectors: string[], action?: string) =>
    ({ closest: (selector: string) => selectors.includes(selector) ? { dataset: { action } } : null });
  for (const action of ['minimize', 'maximize', 'close', 'other'])
    listeners.click({ target: inside(['.boot-controls .win-ctrl'], action) });
  listeners.click({ target: inside([]) });
  assert.deepEqual(calls.splice(0), ['minimize', 'toggleMaximize', 'close']);
  const bar = inside(['.boot-titlebar']);
  listeners.mousedown({ button: 0, detail: 1, target: bar });
  listeners.mousedown({ button: 0, detail: 2, target: bar });
  listeners.mousedown({ button: 2, detail: 1, target: bar });
  listeners.mousedown({ button: 0, detail: 1, target: inside(['.boot-titlebar', '.boot-controls .win-ctrl'], 'close') });
  listeners.mousedown({ button: 0, detail: 1, target: inside([]) });
  assert.deepEqual(calls, ['startDragging', 'toggleMaximize']);
});

test('boot.js applies only valid saved appearance and survives blocked storage', async () => {
  const source = await fs.readFile('packages/workbench/src/boot.js', 'utf8');
  const run = (stored: Record<string, string> | null, hash = '') => {
    const properties: Record<string, string> = {};
    const root = { dataset: {} as Record<string, string>,
      style: { setProperty: (name: string, value: string) => { properties[name] = value; } } };
    vm.runInNewContext(source, {
      document: { documentElement: root }, location: { hash },
      localStorage: { getItem(key: string) { if (!stored) throw new Error('blocked'); return stored[key] ?? null; } },
    });
    assert.match(properties['--boot-phase'], /^-\d{1,4}ms$/);
    assert.match(properties['--boot-glide-phase'], /^-\d{1,4}ms$/);
    return { ...root.dataset };
  };
  const defaults = { theme: 'auto', lightPalette: 'ivory' };
  assert.deepEqual(run({}), defaults);
  assert.deepEqual(run(null), defaults);
  assert.deepEqual(run({ 'crossnode.theme': 'not json', 'crossnode.lightPalette': '"other"' }), defaults);
  assert.deepEqual(run({ 'crossnode.theme': '"dark"', 'crossnode.lightPalette': '"classic"', 'crossnode.sidebar.open.v1': 'false' }),
    { theme: 'dark', lightPalette: 'classic', bootRail: 'closed' });
  assert.deepEqual(run({}, '#/browser-dock/p/conversation/c'), { ...defaults, bootShell: 'off' });
});
