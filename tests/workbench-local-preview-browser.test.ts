import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'Owner address bar opens URL-only local previews with local labels and independent public-web display state',
  { timeout: 30000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
      import React from 'react'; import { createRoot } from 'react-dom/client';
      import { TaskBrowserWorkspace } from ${JSON.stringify(src + '/ui-task-browser.tsx')};
      import { browserAddress } from ${JSON.stringify(src + '/lib-browser-input.ts')};
      window.calls=[]; window.tabs=[]; window.normalizeAddress=browserAddress;
      window.fetch=async (_url,init)=>{
        const req=JSON.parse(init.body); window.calls.push(req); let data;
        if(req.method==='task_browsers.list') data={tabs:window.tabs,services:[],service_ids:[],auto_open:false,web_enabled:false};
        else if(req.method==='task_browsers.open') {
          const p=req.params, url=new URL(p.url), source=url.hostname==='localhost'?'local':'web';
          data={browser_id:p.id,service_id:'',source,title:'',url:p.url,active:true,status:'running',state:null,
            ...(source==='local'?{local_preview:{origin:url.origin,authorization:'owner'}}:{})};
          window.tabs.push(data);
        } else throw new Error('Unexpected RPC '+req.method);
        return new Response(JSON.stringify({api_version:'1',ok:true,request_id:req.request_id,data}),{headers:{'Content-Type':'application/json'}});
      };
      createRoot(document.getElementById('root')).render(<div style={{width:1000,height:650}}>
        <TaskBrowserWorkspace projectId="project" target={{kind:'conversation',id:'chat'}} initiallyOpen>
          <textarea aria-label="Chat draft" />
        </TaskBrowserWorkspace>
      </div>);
    `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      platform: 'browser',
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
      plugins: [
        {
          name: 'preview-fixture-panes',
          setup(builder) {
            builder.onLoad({ filter: /ui-terminal\.tsx$/ }, () => ({
              contents: 'export function TerminalPane(){return null}',
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
            builder.onLoad({ filter: /ui-browser-live\.tsx$/ }, () => ({
              contents: `import React from 'react'; export function LiveBrowser({agentEnabled}) {return <section aria-label="Fixture browser" data-agent-enabled={String(agentEnabled)}>Preview page</section>}`,
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
          },
        },
      ],
    });
    const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(js);
      } else if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css');
        res.end(css);
      } else {
        res.setHeader('Content-Type', 'text/html');
        res.end(
          '<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.getByRole('textbox', { name: '网站地址' }).fill('localhost:5173/demo');
    await page.getByRole('button', { name: '打开网页', exact: true }).click();
    await page.getByRole('tab', { name: '本地预览', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '关闭 本地预览', exact: true }).count(), 1);
    assert.equal(
      await page
        .getByRole('region', { name: 'Fixture browser' })
        .getAttribute('data-agent-enabled'),
      'true',
    );
    const opened = await page.evaluate(() =>
      (window as any).calls.filter((call: any) => call.method === 'task_browsers.open'),
    );
    assert.equal(opened.length, 1);
    assert.equal(opened[0].params.url, 'http://localhost:5173/demo');
    assert.equal('service_id' in opened[0].params, false);
    assert.deepEqual(opened[0].params.target, { kind: 'conversation', id: 'chat' });

    const addresses = await page.evaluate(() => {
      const normalize = (window as any).normalizeAddress;
      return [
        '127.0.0.1:5173/path',
        '[::1]:5173/',
        '//localhost:5173/',
        'https://localhost:5173/',
        'example.com',
      ].map((value) => normalize(value));
    });
    assert.deepEqual(addresses, [
      'http://127.0.0.1:5173/path',
      'http://[::1]:5173/',
      'http://localhost:5173/',
      'https://localhost:5173/',
      'https://example.com/',
    ]);
    for (const invalid of [
      'javascript:alert(1)',
      'file:///C:/private',
      'http://user:pass@localhost:5173',
    ]) {
      assert.equal(
        await page.evaluate((value) => {
          try {
            (window as any).normalizeAddress(value);
            return false;
          } catch {
            return true;
          }
        }, invalid),
        true,
      );
    }
    await page.getByRole('button', { name: '新标签', exact: true }).click();
    await page.getByRole('textbox', { name: '网站地址' }).fill('example.com');
    await page.getByRole('button', { name: '打开网页', exact: true }).click();
    await page.getByRole('tab', { name: '网页', exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole('region', { name: 'Fixture browser' })
        .getAttribute('data-agent-enabled'),
      'false',
    );
    await page.getByRole('tab', { name: '本地预览', exact: true }).click();
    assert.equal(
      await page
        .getByRole('region', { name: 'Fixture browser' })
        .getAttribute('data-agent-enabled'),
      'true',
    );
    assert.deepEqual(errors, []);
  },
);
