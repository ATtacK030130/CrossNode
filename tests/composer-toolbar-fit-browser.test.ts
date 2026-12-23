import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

// The composer toolbar is one row that must never wrap or crowd. As the pane narrows it gives up
// secondary detail first (setting tags, ornament), then readings, and the model's name last.
test('a narrowing composer toolbar drops setting tags before readings and keeps the model name', { timeout: 60000 }, async t => {
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const from = (file: string) => JSON.stringify(`${source}/${file}`);
  const efforts = ['low', 'high', 'max'].map(id => ({ id, name: id }));
  const at = new Date().toISOString();
  const catalog = { provider: 'claude', source: 'agent', reason: null, model_called: false, checked_at: at,
    current_model: 'opus', current_reasoning_effort: 'high',
    models: [{ id: 'opus', name: 'Opus 5.6', is_default: true, reasoning_efforts: efforts, default_reasoning_effort: 'high' }] };
  const bundle = await build({ stdin: { resolveDir: source, loader: 'tsx', contents: `
    import React,{useRef,useState}from'react';import{createRoot}from'react-dom/client';
    import ${from('styles.css')};import ${from('styles-theme.css')};import ${from('styles-chat.css')};
    import ${from('styles-dashboard.css')};import ${from('styles-native-permissions.css')};
    import{ModelMenu}from ${from('ui-composer-controls.tsx')};import{useToolbarFit}from ${from('lib-toolbar-fit.ts')};
    import ${from('styles-redesign.css')};
    window.fetch=async(url,init)=>{const r=JSON.parse(init.body);
      return new Response(JSON.stringify({api_version:'1',ok:true,request_id:r.request_id,data:r.method==='system.capabilities'?{features:{}}:${JSON.stringify(catalog)}}),{headers:{'Content-Type':'application/json'}})};
    const profile={id:'p',name:'Claude',provider:'claude',node_id:'n',model:'opus',executable:'/x',executable_args:[],environment_keys:[],web_search:'disabled',native_config:{kind:'claude',config_dir:'/x'}};
    function App(){const bar=useRef(null);useToolbarFit(bar);
      const[modes,setModes]=useState({provider:'claude',output_style:'Learning',advisor_model:'opus'});window.setModes=setModes;
      return <div id="pane" style={{width:1000,display:'grid',gridTemplateColumns:'minmax(0,1fr)'}}><div className="chat-composer-toolbar" ref={bar}>
        <div className="chat-composer-start"><button type="button" className="btn quiet sm native-permission-trigger"><span className="native-permission-label">Bypass permissions</span></button><button type="button" id="beside" className="btn quiet sm" style={{flex:'none',width:26}}/></div>
        <div className="chat-composer-end">
          <div className="session-dashboard"><button type="button" className="dashboard-metric dashboard-usage">
            <span className="dashboard-compact-context"><svg width="16" height="16"/><span className="dashboard-usage-percent">52.9%</span></span>
            <span className="dashboard-usage-quota">5h 31%</span><span className="dashboard-usage-quota">7d 31%</span>
            <span className="dashboard-usage-speed"><svg width="16" height="10"/><span className="dashboard-speed-value">163.8 tok/s</span></span>
          </button></div>
          <ModelMenu profile={profile} model="opus" modelProvider={null} effort="high" subagentPolicy="balanced" onChangeSubagentPolicy={()=>{}}
            webSearch="disabled" onChangeWebSearch={()=>{}} claudeModes={{output_styles:['default','Learning'],advisor_models:['off','opus']}}
            claudeNativeControls={modes} onChangeClaudeModes={()=>{}} onChange={()=>{}}/>
        </div></div></div>}
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const output = (extension: string) => bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(output('.js')); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(output('.css')); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html data-theme="dark" data-locale="en"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await testBrowser(t); if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 1200, height: 300 } });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  await page.locator('.model-trigger-tag').first().waitFor();
  await page.evaluate(() => document.fonts.ready);

  const at_ = async (width: number) => {
    await page.evaluate(async width => {
      document.getElementById('pane')!.style.width = `${width}px`;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, width);
    return page.evaluate(() => {
      const bar = document.querySelector<HTMLElement>('.chat-composer-toolbar')!;
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const seen = (selector: string) => box(selector).width > 0;
      return {
        fit: Number(bar.dataset.fit),
        overflow: bar.scrollWidth - bar.clientWidth,
        gap: box('.chat-composer-end').left - box('.chat-composer-start').right,
        tagText: seen('.model-trigger-tag-text'), tagMark: seen('.model-trigger-tag > svg'),
        speed: seen('.dashboard-speed-value'), quota: seen('.dashboard-usage-quota'), percent: seen('.dashboard-usage-percent'),
        clearance: box('.chat-composer-end').left - box('#beside').right,
        modes: [...document.querySelectorAll('.mode-button')].filter(button => button.getBoundingClientRect().width >= 20).length,
        name: box('.model-trigger-name').width, permission: box('.native-permission-label').width,
      };
    });
  };

  const wide = await at_(1000);
  assert.deepEqual([wide.fit, wide.tagText, wide.tagMark, wide.speed], [0, true, false, true], 'room to spare: tags are worded');

  const seen: Array<Awaited<ReturnType<typeof at_>> & { width: number }> = [];
  for (let width = 1000; width >= 320; width -= 20) seen.push({ width, ...await at_(width) });
  for (const row of seen) {
    const where = `at ${row.width}px: ${JSON.stringify(row)}`;
    assert(row.overflow <= 1, `nothing spills out ${where}`);
    assert(row.clearance >= 0, `a control beside the permission label is never overlapped ${where}`);
    assert.equal(row.modes, 2, `the subagent and web search buttons never go ${where}`);
    if (row.width >= 360) assert(row.name >= wide.name - 0.01, `the model name is whole ${where}`);
    if (row.fit < 4) assert(row.gap >= 39, `the two groups keep their distance ${where}`);
    if (!row.speed || !row.quota || !row.percent) assert(!row.tagText, `no reading goes while a tag is still worded ${where}`);
    if (row.permission > 40) assert(row.name >= wide.name - 0.01, `the model name stays whole until the permission label is a stub ${where}`);
  }
  assert(seen.some(row => row.tagMark && row.speed && row.quota && row.percent), 'tags become marks with every reading still there');
  assert(seen.some(row => row.fit === 4), 'the narrowest widths reach the last level');

  // A setting shown only as a mark is still named for the tooltip and assistive technology.
  await page.getByRole('button', { name: /Style: Learning.*Advisor: opus/ }).waitFor();

  // Widening again restores everything, and turning a setting off removes its tag.
  assert.deepEqual(await at_(1000), wide);
  await page.evaluate(() => (window as any).setModes({ provider: 'claude' }));
  await page.waitForFunction(() => !document.querySelector('.model-trigger-tag'));
  assert.deepEqual(errors, []);
});
