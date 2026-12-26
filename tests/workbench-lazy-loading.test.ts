import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';
import path from 'node:path';

test('initial shell excludes routes, terminal and animation editor JavaScript', async () => {
  const result = await build({
    entryPoints: ['packages/workbench/src/app.tsx'],
    outdir: 'memory',
    bundle: true,
    write: false,
    splitting: true,
    metafile: true,
    format: 'esm',
    jsx: 'automatic',
    loader: {
      '.png': 'empty',
      '.jpg': 'empty',
      '.webp': 'empty',
      '.mp4': 'empty',
      '.svg': 'empty',
      '.woff': 'empty',
      '.woff2': 'empty',
    },
  });
  const outputs = result.metafile!.outputs;
  assert.equal(Object.keys(result.metafile!.inputs).some(input=>input.endsWith('/view-approvals.tsx')),false,
    'the removed approval page must not remain in any route chunk');
  for (const retired of [
    '/view-board.tsx',
    '/view-inspector.tsx',
    '/view-squad-bridge.tsx',
    '/form-squad-run.tsx',
    '/ui-evidence.tsx',
  ]) {
    assert.equal(
      Object.keys(result.metafile!.inputs).some((input) => input.endsWith(retired)),
      false,
      `retired legacy team module ${retired} must not remain in any route chunk`,
    );
  }
  assert.equal(
    Object.keys(result.metafile!.inputs).some((input) => input.includes('node_modules/zod/')),
    false,
    'zod must not be bundled into any initial or lazy workbench chunk',
  );
  const entry = Object.keys(outputs).find(
    (key) => outputs[key].entryPoint === 'packages/workbench/src/app.tsx',
  )!;
  const visited = new Set<string>();
  const visit = (key: string) => {
    if (visited.has(key)) return;
    visited.add(key);
    for (const item of outputs[key].imports)
      if (item.kind !== 'dynamic-import' && outputs[item.path] && item.path.endsWith('.js'))
        visit(item.path);
  };
  visit(entry);
  const inputs = [...visited].flatMap((key) => Object.keys(outputs[key].inputs));
  for (const excluded of [
    '@xterm/',
    'ui-animation-editor.tsx',
    'view-sessions.tsx',
    'view-lab.tsx',
    'view-system.tsx',
  ])
    assert.equal(
      inputs.some((input) => input.includes(excluded)),
      false,
      excluded,
    );
  assert.ok(
    Object.values(outputs).some((output) => output.entryPoint?.endsWith('ui-terminal.tsx')),
  );
  const sessions = Object.keys(outputs).find(key => outputs[key].entryPoint?.endsWith('view-sessions-entry.tsx'));
  assert.ok(sessions);
  visit(sessions);
  const preloaded = [...visited].flatMap(key => Object.keys(outputs[key].inputs));
  assert.ok(!preloaded.some(input => /opencc-js|lib-zh-tw\.ts/.test(input)), 'the default sessions route must not preload dictionaries');
  assert.ok(Object.values(outputs).some(output => output.entryPoint?.endsWith('lib-zh-tw.ts')));
});

for (const loader of ['lazyView', 'startupView']) test(
  loader + ' split feature HTTP failure retries the actual chunk without resetting sibling state',
  { timeout: 30000 },
  async (t) => {
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
    import {useState} from 'react'; import {createRoot} from 'react-dom/client';
    import {${loader} as loadView} from './packages/workbench/src/ui-lazy-view.tsx';
    const Feature = loadView(() => import('fixture-feature'), {label:()=>'Loading feature'});
    function Fixture() { const [open,setOpen]=useState(false);const [count,setCount]=useState(0);
      return <><button onClick={()=>setCount(count+1)}>Count {count}</button>
        <button onClick={()=>setOpen(true)}>Open feature</button>{open&&<Feature label="Feature ready"/>}</>;
    }
    createRoot(document.getElementById('root')).render(<Fixture/>);
  `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      splitting: true,
      format: 'esm',
      jsx: 'automatic',
      plugins: [
        {
          name: 'isolated-feature',
          setup(builder) {
            builder.onResolve({ filter: /^fixture-feature$/ }, () => ({
              path: 'fixture-feature',
              namespace: 'fixture',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents: 'export default function Feature({label}) { return <p>{label}</p>; }',
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
          },
        },
      ],
    });
    let featureRequests = 0;
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const file = bundle.outputFiles.find((file) => '/' + path.basename(file.path) === req.url);
      if (file) {
        if (req.url!.startsWith('/fixture-feature-') && ++featureRequests === 1) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('isolated temporary chunk failure');
          return;
        }
        res.setHeader('Content-Type', 'text/javascript');
        res.end(file.contents);
      } else
        res.end(
          '<html><div id="root"></div><script type="module" src="/stdin.js"></script></html>',
        );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const browser = await testBrowser(t);
    if (!browser) return;
    const page = await browser.newPage();
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.getByRole('button', { name: 'Count 0' }).click();
    assert.equal(featureRequests, 0);
    await page.getByRole('button', { name: 'Open feature' }).click();
    await page.getByRole('button', { name: /重试加载|Retry loading/ }).click();
    await page.getByText('Feature ready').waitFor();
    assert.equal(featureRequests, 2);
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Count 1' }).count(), 1);
  },
);

test(
  'lazyView recovers on unmount and remount after a failed chunk load without sticking on a rejected promise',
  { timeout: 30000 },
  async (t) => {
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { lazyView } from './packages/workbench/src/ui-lazy-view.tsx';
          const Feature = lazyView(() => import('fixture-remount'), { label: () => 'Loading feature' });
          function Fixture() {
            const [open, setOpen] = useState(false);
            return (
              <>
                <button onClick={() => setOpen((v) => !v)}>{open ? 'Close' : 'Open'}</button>
                {open ? <Feature label="Remounted OK" /> : <p>Home</p>}
              </>
            );
          }
          createRoot(document.getElementById('root')).render(<Fixture />);
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      splitting: true,
      format: 'esm',
      jsx: 'automatic',
      plugins: [
        {
          name: 'isolated-remount',
          setup(builder) {
            builder.onResolve({ filter: /^fixture-remount$/ }, () => ({
              path: 'fixture-remount',
              namespace: 'fixture',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents: 'export default function Feature({ label }) { return <p>{label}</p>; }',
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
          },
        },
      ],
    });
    let requests = 0;
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const file = bundle.outputFiles.find((file) => '/' + path.basename(file.path) === req.url);
      if (file) {
        if (req.url!.startsWith('/fixture-remount-') && ++requests === 1) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('temporary chunk failure');
          return;
        }
        res.setHeader('Content-Type', 'text/javascript');
        res.end(file.contents);
      } else {
        res.end('<html><div id="root"></div><script type="module" src="/stdin.js"></script></html>');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const browser = await testBrowser(t);
    if (!browser) return;
    const page = await browser.newPage();
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.getByRole('button', { name: 'Open' }).click();
    await page.getByRole('alert').waitFor();
    assert.equal(requests, 1);
    // Navigate away without clicking Retry, then return: lazyView must retry cleanly.
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByText('Home').waitFor();
    await page.getByRole('button', { name: 'Open' }).click();
    await page.getByText('Remounted OK').waitFor();
    assert.equal(requests, 2);
    assert.equal(await page.getByRole('alert').count(), 0);
  },
);

test(
  'lazyView distinguishes stale-build 404 (guides reload, hides retry) from same-build transient failure (keeps retry)',
  { timeout: 30000 },
  async (t) => {
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { lazyView } from './packages/workbench/src/ui-lazy-view.tsx';
          const Feature = lazyView(() => import('fixture-stale'), { label: () => 'Loading feature' });
          function Fixture() {
            const [open, setOpen] = useState(false);
            return (
              <>
                <button onClick={() => setOpen(true)}>Open</button>
                {open ? <Feature label="Recovered same build" /> : null}
              </>
            );
          }
          createRoot(document.getElementById('root')).render(<Fixture />);
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      splitting: true,
      format: 'esm',
      jsx: 'automatic',
      plugins: [
        {
          name: 'isolated-stale',
          setup(builder) {
            builder.onResolve({ filter: /^fixture-stale$/ }, () => ({
              path: 'fixture-stale',
              namespace: 'fixture',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents: 'export default function Feature({ label }) { return <p>{label}</p>; }',
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
          },
        },
      ],
    });

    let servedBuild = 'build000000000001';
    let failMode: 'stale-404' | 'transient-503' = 'stale-404';
    let featureRequests = 0;
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const file = bundle.outputFiles.find((item) => '/' + path.basename(item.path) === req.url);
      if (file) {
        if (req.url!.startsWith('/fixture-stale-')) {
          featureRequests += 1;
          if (failMode === 'stale-404') {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Asset not found.' } }));
            return;
          }
          if (failMode === 'transient-503' && featureRequests === 1) {
            res.writeHead(503, { 'Content-Type': 'text/plain' });
            res.end('temporary failure');
            return;
          }
        }
        res.setHeader('Content-Type', 'text/javascript');
        res.end(file.contents);
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          `<!doctype html><html><head><meta name="crossnode-build" content="${servedBuild}"></head><body><div id="root"></div><script type="module" src="/stdin.js"></script></body></html>`,
        );
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const browser = await testBrowser(t);
    if (!browser) return;
    const address = server.address();
    assert.ok(address && typeof address !== 'string');

    // 1. Stale build: page loaded build0001, server moved to build0002, chunk returns 404.
    const stalePage = await browser.newPage();
    await stalePage.goto(`http://127.0.0.1:${address.port}/`);
    servedBuild = 'build000000000002';
    await stalePage.getByRole('button', { name: 'Open' }).click();
    await stalePage
      .getByText(/前端已更新|The workbench has been updated/)
      .waitFor({ state: 'visible' });
    assert.equal(await stalePage.getByRole('button', { name: /重试加载|Retry loading/ }).count(), 0);
    assert.equal(await stalePage.getByRole('button', { name: /重新载入页面|Reload page/ }).count(), 1);
    await stalePage.close();

    // 2. Same build transient 503: page and server share build0002; Retry remains and recovers.
    failMode = 'transient-503';
    featureRequests = 0;
    const samePage = await browser.newPage();
    await samePage.goto(`http://127.0.0.1:${address.port}/`);
    await samePage.getByRole('button', { name: 'Open' }).click();
    await samePage.getByRole('button', { name: /重试加载|Retry loading/ }).waitFor({ state: 'visible' });
    assert.equal(await samePage.getByText(/前端已更新|The workbench has been updated/).count(), 0);
    await samePage.getByRole('button', { name: /重试加载|Retry loading/ }).click();
    await samePage.getByText('Recovered same build').waitFor({ state: 'visible' });
    assert.equal(featureRequests, 2);
    await samePage.close();
  },
);
