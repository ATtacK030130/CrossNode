import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test(
  'UI clocks share one timer, pause when hidden, and update only the timing leaf',
  { timeout: 30000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
      import {useState} from 'react';import {createRoot} from 'react-dom/client';
      import {useNow} from './packages/workbench/src/lib-hooks.ts';
      import {SoloAgentStrip} from './packages/workbench/src/ui-solo-agent-strip.tsx';
      const started=new Date(Date.now()-1000).toISOString();
      function Clock(){return <output>{useNow(1000)}</output>}
      function Parent(){window.parentRenders++;const [live,setLive]=useState(true);
        return <><button onClick={()=>setLive(false)}>Finish</button>
          <SoloAgentStrip profileId="fixture" name="Fixture" state="working" activityLabel="Thinking"
            activityTone="working" timing={{status:live?'running':'succeeded',accepted_at:started,
              finished_at:live?null:new Date().toISOString()}}/>
          {live&&Array.from({length:20},(_,i)=><Clock key={i}/>)}</>;
      }
      const root=createRoot(document.getElementById('root'));window.unmount=()=>root.unmount();
      root.render(<Parent/>);
    `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      jsx: 'automatic',
      plugins: [
        {
          name: 'isolated-avatar',
          setup(b) {
            b.onResolve({ filter: /ui-avatar\.tsx$/ }, () => ({
              path: 'avatar',
              namespace: 'fixture',
            }));
            b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents: 'export const Avatar=()=>null;',
              loader: 'js',
            }));
          },
        },
      ],
    });
    const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(js);
      } else
        res.end('<html><div id="root"></div><script type="module" src="/app.js"></script></html>');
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
    await page.clock.install();
    await page.addInitScript(() => {
      const w = window as any;
      w.parentRenders = 0;
      w.liveTimers = new Set();
      const originalSet = window.setInterval,
        originalClear = window.clearInterval;
      window.setInterval = ((handler: TimerHandler, ms?: number, ...args: any[]) => {
        const id = originalSet(handler, ms, ...args);
        if (ms === 1000) w.liveTimers.add(id);
        return id;
      }) as typeof window.setInterval;
      window.clearInterval = ((id?: number) => {
        w.liveTimers.delete(id);
        originalClear(id);
      }) as typeof window.clearInterval;
      w.visibility = (hidden: boolean) => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.locator('output').nth(19).waitFor();
    const parentRenders = await page.evaluate(() => (window as any).parentRenders);
    const before = await page.locator('.ts-state').textContent();
    assert.equal(await page.evaluate(() => (window as any).liveTimers.size), 1);
    await page.clock.runFor(3000);
    assert.notEqual(await page.locator('.ts-state').textContent(), before);
    assert.equal(await page.evaluate(() => (window as any).parentRenders), parentRenders);
    await page.evaluate(() => (window as any).visibility(true));
    assert.equal(await page.evaluate(() => (window as any).liveTimers.size), 0);
    const hidden = await page.locator('.ts-state').textContent();
    await page.clock.runFor(5000);
    assert.equal(await page.locator('.ts-state').textContent(), hidden);
    await page.evaluate(() => (window as any).visibility(false));
    assert.notEqual(await page.locator('.ts-state').textContent(), hidden);
    assert.equal(await page.evaluate(() => (window as any).liveTimers.size), 1);
    await page.getByRole('button', { name: 'Finish' }).click();
    assert.equal(await page.evaluate(() => (window as any).liveTimers.size), 0);
    await page.evaluate(() => (window as any).unmount());
    assert.deepEqual(errors, []);
  },
);
