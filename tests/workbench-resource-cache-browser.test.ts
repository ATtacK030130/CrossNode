import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import type { Route } from 'playwright-core';
import { testBrowser } from './helpers/browser.ts';

test(
  'actual catalog hooks share requests, keep cached UI on remount and isolate filters during late responses',
  { timeout: 30000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;
    const built = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
      import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {useAgentProfiles,useAppearances} from ${JSON.stringify(path.resolve('packages/workbench/src/lib-catalog-resources.ts'))};
      function Consumer({id,all}) {
        const profiles=useAgentProfiles(all), appearances=useAppearances();
        return <section data-testid={id}>
          <output data-testid={id+'-profiles'}>{profiles.data?.map(p=>p.name).join(',')??'empty'}</output>
          <output data-testid={id+'-appearances'}>{appearances.data?.map(p=>p.appearance.label).join(',')??'empty'}</output>
          <output data-testid={id+'-loading'}>{String(profiles.loading)}</output>
          <button onClick={profiles.reload}>refresh {id}</button>
        </section>;
      }
      function Fixture(){const[shown,setShown]=useState(true),[all,setAll]=useState(false);
        return <><button onClick={()=>setShown(v=>!v)}>toggle</button>
        <button onClick={()=>setAll(v=>!v)}>filter</button>
        {shown&&<><Consumer id='a' all={all}/><Consumer id='b' all={false}/><Consumer id='c' all={true}/></>}</>;
      }
      createRoot(document.getElementById('root')).render(<Fixture/>);
    `,
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
    });
    const script = built.outputFiles[0]!.contents;
    const server = createServer((req, res) => {
      res.setHeader('content-type', req.url === '/app.js' ? 'text/javascript' : 'text/html');
      res.end(
        req.url === '/app.js'
          ? script
          : '<div id="root"></div><script type="module" src="/app.js"></script>',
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
    page.on('pageerror', (error) => errors.push(error.message));
    const requests: Array<{ route: Route; kind: string; requestId: string }> = [];
    await page.route('**/api/v1/rpc', (route) => {
      const body = route.request().postDataJSON();
      requests.push({
        route,
        kind:
          body.method === 'appearances.list'
            ? 'appearance'
            : body.params.include_archived
              ? 'all'
              : 'active',
        requestId: body.request_id,
      });
    });
    async function waitRequests(count: number) {
      const end = Date.now() + 5000;
      while (requests.length < count && Date.now() < end)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(requests.length, count);
    }
    async function reply(index: number, name: string) {
      const req = requests[index]!;
      const data =
        req.kind === 'appearance' ? [{ appearance: { label: name } }] : [{ id: name, name }];
      await req.route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ api_version: '1', request_id: req.requestId, ok: true, data }),
      });
    }
    async function text(id: string, expected: string) {
      await page.waitForFunction(
        ({ id, expected }) =>
          document.querySelector(`[data-testid="${id}"]`)?.textContent === expected,
        { id, expected },
      );
    }
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    await waitRequests(3);
    assert.deepEqual(requests.map((r) => r.kind).sort(), ['active', 'all', 'appearance']);
    for (let i = 0; i < 3; i++) await reply(i, requests[i]!.kind + '-v1');
    await text('a-profiles', 'active-v1');
    await text('b-profiles', 'active-v1');
    await text('c-profiles', 'all-v1');
    await text('a-appearances', 'appearance-v1');

    await page.getByRole('button', { name: 'toggle', exact: true }).click();
    await page.getByRole('button', { name: 'toggle', exact: true }).click();
    await waitRequests(6);
    // Every replacement response is deliberately still pending here.
    await text('a-profiles', 'active-v1');
    await text('a-loading', 'true');
    await text('c-profiles', 'all-v1');
    await text('a-appearances', 'appearance-v1');
    for (let i = 3; i < 6; i++) await reply(i, requests[i]!.kind + '-v2');
    await text('a-profiles', 'active-v2');
    await text('c-profiles', 'all-v2');

    // The same reload callback used after an edit refreshes both mounted filters.
    await page.getByRole('button', { name: 'refresh a', exact: true }).click();
    await waitRequests(8);
    assert.deepEqual(
      requests
        .slice(6)
        .map((r) => r.kind)
        .sort(),
      ['active', 'all'],
    );
    for (let i = 6; i < 8; i++) await reply(i, requests[i]!.kind + '-edited');
    await text('a-profiles', 'active-edited');
    await text('b-profiles', 'active-edited');
    await text('c-profiles', 'all-edited');

    await page.getByRole('button', { name: 'refresh a', exact: true }).click();
    await waitRequests(10);
    await page.getByRole('button', { name: 'filter', exact: true }).click();
    await text('a-profiles', 'all-edited');
    const activeLate = requests.findIndex((r, i) => i >= 8 && r.kind === 'active');
    await reply(activeLate, 'active-late');
    await text('b-profiles', 'active-late');
    assert.equal(await page.getByTestId('a-profiles').innerText(), 'all-edited');
    await page.getByRole('button', { name: 'toggle', exact: true }).click();
    const allLate = requests.findIndex((r, i) => i >= 8 && r.kind === 'all');
    await reply(allLate, 'all-aborted');
    await page.getByRole('button', { name: 'toggle', exact: true }).click();
    await waitRequests(13);
    await text('a-profiles', 'all-edited');
    for (let i = 10; i < 13; i++) await reply(i, requests[i]!.kind + '-final');
    await text('a-profiles', 'all-final');
    await text('b-profiles', 'active-final');
    assert.deepEqual(errors, []);
  },
);
