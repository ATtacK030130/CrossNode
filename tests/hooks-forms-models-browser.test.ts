import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { testBrowser } from './helpers/browser.ts';
test(
  'model collection settles after menu closes; draft result returns when configuration matches again',
  { timeout: 30000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;
    const b = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
 import {useState} from 'react';import {createRoot} from 'react-dom/client';
 import {useModelCatalog} from './packages/workbench/src/ui-model-options.tsx';
 import {DraftTestPanel} from './packages/workbench/src/form-profile-tests.tsx';
 const base={name:'Fixture',provider:'claude',node_id:'local',executable:'/fixture/claude',executable_args:[],environment_keys:[],web_search:'disabled'};
 window.calls=[];window.results=0;
 window.fetch=async(url,init)=>{const q=JSON.parse(init.body);window.calls.push(q);let data;
 if(q.method==='system.capabilities')data={features:{agent_draft_connection_tests:true}};
 else if(q.method==='agent_profiles.test.start')data={id:q.params.id,state:'succeeded',mode:'configuration',updated_at:new Date().toISOString(),test_overrides:{}};
 else if(q.method==='agent_profiles.models'){
 const empty={provider:'claude',source:'unavailable',reason:'MODEL_CATALOG_PENDING',models:[],current_model:null,current_reasoning_effort:null};
 data=q.params.cached_only?empty:await new Promise(resolve=>window.finishModels=()=>resolve({...empty,source:'agent',reason:null,models:[{id:'sample',name:'Sample',reasoning_efforts:[]}]}));
 }else throw Error(q.method);
 return new Response(JSON.stringify({api_version:'1',ok:true,request_id:q.request_id,data}),{headers:{'Content-Type':'application/json'}})};
 function Fixture(){const [enabled,setEnabled]=useState(true),[model,setModel]=useState('one');
 const c=useModelCatalog(base,{enabled,cache:false});
 return <><button onClick={()=>setEnabled(v=>!v)}>Toggle menu</button><output id='catalog'>{c.loading?'loading':c.catalog?.models.map(m=>m.name).join(',')}</output>
 <button onClick={()=>setModel(m=>m==='one'?'two':'one')}>Change configuration</button>
 <DraftTestPanel profile={{...base,model}} provider='claude' node={null} problem={null} onResult={()=>{window.results++}}/>
 </>}
 createRoot(document.getElementById('root')).render(<Fixture/>);
 `,
      },
      plugins: process.env.HOOKS_FORMS_BASELINE
        ? [
            {
              name: 'baseline',
              setup(b) {
                b.onLoad(
                  { filter: /(?:ui-model-options|form-profile-tests)\.tsx$/ },
                  async (args) => {
                    const name = path.basename(args.path);
                    if (!name.startsWith(process.env.HOOKS_FORMS_BASELINE!)) return;
                    return {
                      contents: await fs.readFile(
                        path.join('.scratch/hooks-audit-20261110/before', name),
                        'utf8',
                      ),
                      loader: 'tsx',
                      resolveDir: path.dirname(args.path),
                    };
                  },
                );
              },
            },
          ]
        : [],
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      jsx: 'automatic',
      loader: {
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.mp4': 'empty',
        '.svg': 'empty',
      },
    });
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(b.outputFiles.find((f) => f.path.endsWith('.js'))!.contents);
      } else res.end('<div id="root"></div><script type="module" src="/app.js"></script>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    t.after(
      () =>
        new Promise<void>((r) => {
          server.closeAllConnections();
          server.close(() => r());
        }),
    );
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.waitForFunction(() => !!(window as any).finishModels);
    await page.getByRole('button', { name: 'Toggle menu' }).click();
    await page.evaluate(() => (window as any).finishModels());
    await page.waitForFunction(() => document.querySelector('#catalog')?.textContent === 'Sample');
    await page.getByRole('button', { name: 'Toggle menu' }).click();
    assert.equal(
      await page.evaluate(
        () =>
          (window as any).calls.filter(
            (q: any) => q.method === 'agent_profiles.models' && !q.params.cached_only,
          ).length,
      ),
      1,
    );
    await page.getByRole('button', { name: /检查 CLI|Check CLI/ }).click();
    await page.waitForFunction(() => (window as any).results === 1);
    await page.getByRole('button', { name: 'Change configuration' }).click();
    await page.getByText(/结果已失效|Result outdated/, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => (window as any).results), 1);
    await page.getByRole('button', { name: 'Change configuration' }).click();
    await page.waitForFunction(() => (window as any).results === 2);
    assert.equal(
      await page.evaluate(
        () =>
          (window as any).calls.filter((q: any) => q.method === 'agent_profiles.test.start').length,
      ),
      1,
    );
    assert.deepEqual(errors, []);
  },
);
