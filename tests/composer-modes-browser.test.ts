import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

// Subagent policy and web search are two buttons beside the model, not entries of its menu.
test('subagent policy and web search are changed from their own toolbar buttons', { timeout: 60000 }, async t => {
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const from = (file: string) => JSON.stringify(`${source}/${file}`);
  const at = new Date().toISOString();
  const catalog = { source: 'agent', reason: null, model_called: false, checked_at: at, current_model: 'one', current_reasoning_effort: 'high',
    models: [{ id: 'one', name: 'Model One', is_default: true, reasoning_efforts: [{ id: 'high', name: 'high' }], default_reasoning_effort: 'high' }] };
  const bundle = await build({ stdin: { resolveDir: source, loader: 'tsx', contents: `
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import ${from('styles.css')};import ${from('styles-theme.css')};import ${from('styles-chat.css')};
    import{ModelMenu}from ${from('ui-composer-controls.tsx')};
    window.fetch=async(url,init)=>{const r=JSON.parse(init.body);const provider=r.params?.profile?.provider;
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:r.request_id,data:r.method==='system.capabilities'?{features:{}}:{...${JSON.stringify(catalog)},provider}}),{headers:{'Content-Type':'application/json'}})};
    window.log=[];
    function App(){
      const[state,setState]=useState({provider:'claude',web_search:'disabled',policy:null,web:null,running:false,offered:true});
      window.patch=next=>setState(old=>({...old,...next}));
      const profile={id:state.provider,name:'A',provider:state.provider,node_id:'n',model:'one',executable:'/x',executable_args:[],environment_keys:[],web_search:state.web_search,native_config:{kind:state.provider,config_dir:'/x'}};
      const offered=state.offered?{onChangeSubagentPolicy:policy=>{window.log.push(['policy',policy]);window.patch({policy})},onChangeWebSearch:web=>{window.log.push(['web',web]);window.patch({web})}}:{};
      return <div style={{padding:'340px 0 0 500px'}}><ModelMenu key={state.provider} profile={profile} model="one" modelProvider={null} effort="high"
        subagentPolicy={state.policy} webSearch={state.web} {...offered} disabled={state.running} running={state.running} onChange={()=>{}}/></div>}
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const output = (extension: string) => bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(output('.js')); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(output('.css')); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html data-theme="dark" data-locale="zh-CN" lang="zh-CN"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await testBrowser(t); if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 1000, height: 500 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  const patch = (next: object) => page.evaluate(async next => {
    (window as any).patch(next);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, next);
  const taken = () => page.evaluate(() => (window as any).log.splice(0));
  const places = () => page.evaluate(() => [...document.querySelectorAll('.model-effort-pair > *, .mode-button')].map(el => { const b = el.getBoundingClientRect(); return [b.left, b.width]; }));
  const subagents = page.getByRole('button', { name: /^子任务策略：/ });
  const web = page.getByRole('button', { name: /^联网搜索/ });
  await page.getByRole('button', { name: /Model One/ }).waitFor();
  await page.evaluate(() => document.fonts.ready);

  // One click turns web search on; turning it back to the member's default clears the override.
  const before = await places();
  assert.equal(await web.getAttribute('aria-pressed'), 'false');
  await web.click();
  assert.deepEqual(await taken(), [['web', 'live']]);
  assert.equal(await web.getAttribute('aria-pressed'), 'true');
  await web.click();
  assert.deepEqual(await taken(), [['web', null]]);
  // With a default of on, it is the other way round.
  await patch({ web_search: 'live' });
  assert.equal(await web.getAttribute('aria-pressed'), 'true');
  await web.click();
  assert.deepEqual(await taken(), [['web', 'disabled']]);
  await patch({ web_search: 'disabled', web: null });

  // Three subagent levels; the number of lit strokes says which, and nothing moves.
  const lit = () => page.locator('.mode-lane[data-on]').count();
  assert.equal(await lit(), 1);
  for (const [name, saved, strokes] of [['优先并行', 'aggressive', 2], ['单兵', 'off', 0], ['平衡', null, 1]] as const) {
    await subagents.click();
    assert.equal(await page.getByRole('menuitemradio').count(), 3);
    await page.getByRole('menuitemradio', { name: new RegExp('^' + name) }).click();
    assert.deepEqual(await taken(), [['policy', saved]]);
    assert.equal(await lit(), strokes);
    assert.deepEqual(await places(), before);
  }

  // The model menu no longer repeats them.
  await page.getByRole('button', { name: /Model One/ }).click();
  await page.getByRole('menuitemradio', { name: /Model One/ }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: /子任务|联网/ }).count(), 0);
  await page.keyboard.press('Escape');

  await patch({ running: true });
  assert.deepEqual([await subagents.isDisabled(), await web.isDisabled()], [true, true]);
  await patch({ running: false });

  // Codex has a third level, so its button opens a menu.
  await patch({ provider: 'codex' });
  await web.click();
  assert.equal(await page.getByRole('menuitemradio').count(), 3);
  await page.getByRole('menuitemradio', { name: /^缓存优先/ }).click();
  assert.deepEqual(await taken(), [['web', 'cached']]);
  await page.getByRole('button', { name: '联网搜索：缓存优先' }).waitFor();

  // Where the settings are not offered (choosing an Agent to call) there are no buttons.
  await patch({ offered: false });
  assert.equal(await page.locator('.mode-buttons').count(), 0);
  assert.deepEqual(errors, []);
});
