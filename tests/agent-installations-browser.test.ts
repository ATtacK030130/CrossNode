import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const sourceRoot = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const output = path.resolve('.scratch/agent-installations-20261030');
const app = build({
  stdin: {
    contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';
      import{LocalDiscovery}from ${JSON.stringify(sourceRoot + '/form-profile-tests.tsx')};
      import{Dialog,Field}from ${JSON.stringify(sourceRoot + '/ui-kit.tsx')};
      import ${JSON.stringify(sourceRoot + '/styles.css')};
      import ${JSON.stringify(sourceRoot + '/styles-theme.css')};
      import ${JSON.stringify(sourceRoot + '/styles-extra.css')};
      import ${JSON.stringify(sourceRoot + '/styles-feedback.css')};
      const mode=new URLSearchParams(location.search).get('mode');
      const profiles=mode==='ambiguous'?[]:[{id:'known-codex',name:'我的 Codex',node_id:'local',provider:'codex',executable:'C:/Users/Tester/AppData/Local/OpenAI/Codex/bin/11111111/codex.exe',executable_args:[],archived_at:null}];
      function Fixture(){const[node,setNode]=useState('local');const[provider,setProvider]=useState('codex');const[selected,setSelected]=useState('');const[chosen,setChosen]=useState(0);const[open,setOpen]=useState(true);return <Dialog open={open} onClose={()=>setOpen(false)} title="添加 Agent" wide><div className="form-grid"><Field label="名称"><input className="input" defaultValue="我的工作搭档"/></Field><Field label="设备"><select value={node} onChange={e=>{setNode(e.target.value);setSelected('')}}><option value="local">本机</option><option value="server">服务器</option></select></Field><Field label="产品"><select value={provider} onChange={e=>{setProvider(e.target.value);setSelected('')}}><option value="codex">Codex</option><option value="claude">Claude Code</option></select></Field></div><LocalDiscovery provider={provider} nodeId={node} autoRun knownProfiles={profiles} adopted={c=>selected===c.candidate_id} onAdopt={c=>{setSelected(c.candidate_id);setChosen(n=>n+1)}} compact/><output aria-label="已采用">{selected}</output><output aria-label="采用次数">{chosen}</output></Dialog>};createRoot(document.getElementById('root')).render(<Fixture/>);`,
    resolveDir: process.cwd(), loader: 'tsx',
  },
  bundle: true, write: false, outfile: 'app.js', format: 'esm', platform: 'browser', jsx: 'automatic',
  loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty' },
});

function candidate(id: string, root: string, executable: string, args: string[] = [], node = 'local') {
  return {
    candidate_id: id, installation_id: id, installation_root: root,
    provider: 'codex', name: 'Codex', node_id: node, executable, executable_args: args,
    supported: true, adoptable: true, confidence: 'filename', reason: 'NATIVE_FILENAME_ONLY',
    profile_draft: { node_id: node, provider: 'codex', executable, executable_args: args },
    sources: [], requires_configuration: [], detected_paths: [args[0] ?? executable],
    version: null, metadata: null, version_checked: false, model_verified: false,
  };
}
const desktop = candidate('desktop', 'C:/Users/Tester/AppData/Local/OpenAI/Codex/bin',
  'C:/Users/Tester/AppData/Local/OpenAI/Codex/bin/22222222/codex.exe');
const editor = candidate('editor', 'C:/Users/Tester/.vscode/extensions/openai.chatgpt-1.0/bin/windows-x86_64',
  'C:/Users/Tester/.vscode/extensions/openai.chatgpt-1.0/bin/windows-x86_64/codex.exe');
const dependency = { ...candidate('dependency', 'D:/Projects/harness/node_modules/@openai/codex',
  'C:/Program Files/nodejs/node.exe', ['D:/Projects/harness/node_modules/@openai/codex/bin/codex.js']),
  version: '0.153.4', metadata: { package_name: '@openai/codex', package_json: 'D:/Projects/harness/node_modules/@openai/codex/package.json' },
  confidence: 'package_metadata' };

async function setup(t: TestContext, mode = 'normal') {
  await fs.mkdir(output, { recursive: true });
  const built = await app;
  const script = built.outputFiles.find(file => file.path.endsWith('.js'))!;
  const css = built.outputFiles.find(file => file.path.endsWith('.css'))!;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : req.url === '/app.css' ? 'text/css' : 'text/html');
    res.end(req.url === '/app.js' ? script.contents : req.url === '/app.css' ? css.contents
      : '<!doctype html><html data-theme="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [], calls: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let finished = mode !== 'partial', sequence = 0;
  const jobs = new Map<string, string>();
  const report = (node: string) => {
    let candidates: any[] = [dependency, editor, desktop];
    if (mode === 'partial' && !finished) candidates = [dependency];
    if (mode === 'ambiguous') candidates = [candidate('a', 'D:/Tools/codex-a', 'D:/Tools/codex-a/codex.exe'), candidate('b', 'D:/Tools/codex-b', 'D:/Tools/codex-b/codex.exe')];
    if (node !== 'local') candidates = [candidate('remote', '/home/dev/codex', '/home/dev/codex/codex', [], node)];
    return { node_id: node, checked_at: new Date().toISOString(), candidates, providers: [],
      scan: { complete: finished, phase: finished ? 'complete' : 'searching', directories_checked: 250, truncated: false } };
  };
  await page.route('**/api/v1/rpc', async route => {
    const request = route.request().postDataJSON(); calls.push(request.method);
    let data: unknown;
    if (request.method === 'system.capabilities') data = { features: { local_agent_discovery: true, agent_discovery_jobs: true } };
    else if (/^agent_profiles\.discovery\.(start|get|cancel)$/.test(request.method)) {
      const start = request.method.endsWith('.start');
      const scanId = start ? 'scan-' + ++sequence : request.params.scan_id;
      const node = start ? request.params.node_id : jobs.get(scanId)!;
      jobs.set(scanId, node);
      data = { scan_id: scanId, node_id: node, state: request.method.endsWith('.cancel') ? 'cancelled' : finished ? 'completed' : 'running',
        report: report(node), error: null, cached: false, updated_at: new Date().toISOString() };
    } else throw new Error('Unexpected operation during installation choice: ' + request.method);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data }) });
  });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await page.goto(`http://127.0.0.1:${address.port}/?mode=${mode}`);
  const installation = (id: string) => page.locator(`[data-candidate-id="${id}"]`);
  const others = () => page.getByRole('button', { name: /其他.*安装/ });
  return { page, calls, errors, installation, others, finish: () => { finished = true; } };
}

test('Multiple Codex installations explain their sources and recommend the existing desktop installation without auto-loading', { timeout: 30000 }, async t => {
  const f = await setup(t);
  await f.installation('desktop').waitFor();
  assert.equal(await f.installation('dependency').isVisible(), false);
  assert.equal(await f.installation('editor').isVisible(), false);
  assert.match(await f.installation('desktop').innerText(), /推荐/);
  assert.match(await f.installation('desktop').innerText(), /桌面/);
  assert.match(await f.installation('desktop').innerText(), /已登记/);
  assert.equal(await f.page.getByLabel('采用次数').textContent(), '0');
  await f.page.screenshot({ path: path.join(output, 'recommended-light.png') });
  await f.others().click();
  await f.installation('dependency').waitFor();
  assert.match(await f.installation('dependency').innerText(), /项目依赖/);
  assert.match(await f.installation('editor').innerText(), /VS Code|编辑器/);
  await f.page.getByLabel('名称').fill('我指定的工作搭档');
  await f.page.screenshot({ path: path.join(output, 'expanded-light.png') });
  await f.installation('dependency').getByRole('button', { name: '加载', exact: true }).click();
  if (await f.others().getAttribute('aria-expanded') === 'true') await f.others().click();
  assert.equal(await f.installation('dependency').isVisible(), true);
  assert.match(await f.installation('dependency').innerText(), /已选择/);
  await f.page.getByRole('button', { name: '重新扫描', exact: true }).click();
  await f.page.waitForTimeout(150);
  assert.equal(await f.installation('dependency').isVisible(), true);
  assert.equal(await f.page.getByLabel('采用次数').textContent(), '1');
  assert.equal(await f.page.getByLabel('名称').inputValue(), '我指定的工作搭档');
  await f.page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await f.page.setViewportSize({ width: 390, height: 844 });
  await f.page.screenshot({ path: path.join(output, 'selected-narrow-dark.png') });
  assert.ok(await f.page.getByRole('dialog').evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  await f.others().click();
  await f.page.getByLabel('产品').selectOption('claude');
  await f.page.getByLabel('产品').selectOption('codex');
  assert.equal(await f.others().getAttribute('aria-expanded'), 'false');
  assert.equal(f.calls.filter(method => method === 'agent_profiles.discovery.start').length, 2);
  await f.others().click();
  await f.page.getByLabel('设备').selectOption('server');
  await f.installation('remote').waitFor();
  assert.equal(await f.installation('desktop').count(), 0);
  assert.equal(await f.page.getByLabel('采用次数').textContent(), '1');
  assert.deepEqual(f.errors, []);
});

test('Ambiguous custom installations remain available without an invented recommendation', { timeout: 15000 }, async t => {
  const f = await setup(t, 'ambiguous');
  await f.installation('a').waitFor();
  await f.installation('b').waitFor();
  assert.equal(await f.page.getByText('推荐', { exact: true }).count(), 0);
  assert.equal(await f.page.getByLabel('采用次数').textContent(), '0');
  assert.deepEqual(f.errors, []);
});

test('An unfinished scan does not recommend the first dependency it encounters', { timeout: 15000 }, async t => {
  const f = await setup(t, 'partial');
  await f.installation('dependency').waitFor();
  assert.equal(await f.page.getByText('推荐', { exact: true }).count(), 0);
  assert.equal(await f.page.getByLabel('采用次数').textContent(), '0');
  f.finish();
  await f.installation('desktop').waitFor();
  assert.match(await f.installation('desktop').innerText(), /推荐/);
  assert.equal(await f.installation('dependency').isVisible(), false);
  assert.equal(f.calls.filter(method => method === 'agent_profiles.discovery.start').length, 1);
  assert.equal(await f.page.getByLabel('采用次数').textContent(), '0');
  assert.deepEqual(f.errors, []);
});
