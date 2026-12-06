import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test(
  'CNS readiness distinguishes SSH, progress, current service and legacy metadata',
  { timeout: 30000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
    import {useState}from'react';import{createRoot}from'react-dom/client';
    import{CnsReadiness}from'./packages/workbench/src/ui-cns-readiness.tsx';
    window.calls=[];window.fetch=(...args)=>{window.calls.push(args);throw Error('CNS status must not issue requests')};
    function Fixture(){const[value,setValue]=useState({connected:true});window.update=setValue;
      return <><p>{value.connected?'SSH 已连接':'SSH 未连接'}</p><CnsReadiness {...value}/></>}
    createRoot(document.getElementById('root')).render(<Fixture/>);
  `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      jsx: 'automatic',
      loader: {
        '.png': 'empty',
        '.jpg': 'empty',
        '.mp4': 'empty',
        '.webp': 'empty',
        '.svg': 'empty',
      },
    });
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents);
      } else
        res.end(
          '<html><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>',
        );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.getByText('CNS 待检查', { exact: true }).waitFor();
    assert.equal(await page.getByText('SSH 已连接', { exact: true }).count(), 1);
    const update = (value: unknown) =>
      page.evaluate((value) => (window as any).update(value), value);
    for (const [phase, label] of [
      ['checking', '正在检查 CNS'],
      ['uploading', '正在更新 CNS'],
      ['verifying', '正在校验 CNS'],
      ['connecting', '正在连接 CNS'],
    ]) {
      await update({ connected: true, readiness: { state: 'checking', phase } });
      await page.getByText(label, { exact: true }).waitFor();
      assert.equal(await page.getByText('CNS 可用', { exact: true }).count(), 0);
    }
    const readiness = {
      state: 'ready',
      desired_version: 'bundle-new',
      installed_version: 'bundle-new',
      running_version: 'controller-different-hash',
      service_epoch: 'epoch-a',
      bundle_directory: '/fixture/bundles/new',
      checked_at: '2026-11-10T10:00:00Z',
    };
    await update({ connected: true, readiness });
    await page.getByText('CNS 可用', { exact: true }).waitFor();
    await page.getByText('CNS 版本详情', { exact: true }).click();
    assert.equal(await page.getByText('bundle-new', { exact: true }).count(), 2);
    await page.getByText('controller-different-hash', { exact: true }).waitFor();
    await page.getByText('epoch-a', { exact: true }).waitFor();
    await update({ connected: false, readiness });
    await page.getByText('CNS 未连接', { exact: true }).waitFor();
    assert.equal(
      await page.getByText('CNS 可用', { exact: true }).count(),
      0,
      'old ready snapshot cannot certify a disconnected node',
    );
    await update({
      connected: true,
      readiness: {
        state: 'failed',
        phase: 'connecting',
        error: { code: 'FIXTURE', message: '隔离握手失败' },
      },
    });
    await page.getByText('CNS 准备失败', { exact: true }).waitFor();
    await page.getByText('隔离握手失败', { exact: true }).waitFor();
    await update({ connected: true, readiness: { state: 'ready' } });
    await page.getByText('CNS 可用', { exact: true }).waitFor();
    assert.equal(
      await page.getByText('CNS 版本详情', { exact: true }).count(),
      0,
      'old Host readiness remains compatible',
    );
    assert.deepEqual(await page.evaluate(() => (window as any).calls), []);
    assert.deepEqual(errors, []);
  },
);
