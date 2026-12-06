import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'Device discovery shows partial results, retains form input, releases old work and accepts extra locations',
  { timeout: 30000 },
  async (t) => {
    const source = path
      .resolve('packages/workbench/src/form-profile-tests.tsx')
      .replaceAll('\\', '/');
    const built = await build({
      stdin: {
        contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{LocalDiscovery}from ${JSON.stringify(source)};
      function Fixture(){const[node,setNode]=useState('local');const[provider,setProvider]=useState('claude');const[selected,setSelected]=useState('');const[open,setOpen]=useState(true);return <><input aria-label="名称" defaultValue="我的成员"/><select aria-label="设备" value={node} onChange={e=>setNode(e.target.value)}><option value="local">本机</option><option value="server">服务器</option></select><select aria-label="产品" value={provider} onChange={e=>setProvider(e.target.value)}><option value="claude">Claude</option><option value="codex">Codex</option></select><button onClick={()=>setOpen(false)}>关闭表单</button>{open&&<LocalDiscovery provider={provider} nodeId={node} autoRun adopted={()=>false} onAdopt={c=>setSelected(c.node_id+' '+c.executable)} compact/>}<output>{selected}</output></>};createRoot(document.getElementById('root')).render(<React.StrictMode><Fixture/></React.StrictMode>);`,
        resolveDir: process.cwd(),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      loader: {
        '.css': 'empty',
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.mp4': 'empty',
        '.svg': 'empty',
      },
    });
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : 'text/html');
      res.end(
        req.url === '/app.js'
          ? built.outputFiles[0].contents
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
    const browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const pageErrors: string[] = [],
      cancelled: string[] = [],
      calls: { method: string; params: any }[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    let next = 0;
    let remoteStarts = 0;
    const jobs = new Map<string, any>();
    const makeReport = (node: string) => ({
      node_id: node,
      checked_at: new Date().toISOString(),
      providers: [],
      scan: { complete: true, phase: 'complete', directories_checked: 300, truncated: false },
      candidates: [
        {
          candidate_id: node + '-claude',
          provider: 'claude',
          node_id: node,
          name: node === 'local' ? '本机 Claude' : '云端 Claude',
          executable: node === 'local' ? 'C:/agents/claude.exe' : '/home/dev/.local/bin/claude',
          executable_args: [],
          supported: true,
          profile_draft: {},
          sources: [],
          requires_configuration: [],
          detected_paths: [],
          version: '2.0',
        },
      ],
    });
    await page.route('**/api/v1/rpc', async (route) => {
      const request = route.request().postDataJSON();
      calls.push(request);
      let data: any;
      if (request.method === 'system.capabilities')
        data = { features: { local_agent_discovery: true, agent_discovery_jobs: true } };
      else if (request.method === 'agent_profiles.discovery.start') {
        assert.equal(request.params.providers, undefined, 'all products share a device scan');
      const node = request.params.node_id;
        const remoteIndex = node === 'server' ? ++remoteStarts : 0;
        data = {
          scan_id: 'scan-' + ++next,
          node_id: node,
          state: remoteIndex > 1 ? 'completed' : 'running',
          report: node === 'server' && remoteIndex === 1 ? null : makeReport(node),
          error: null,
          cached: node === 'local',
          updated_at: '',
        };
        jobs.set(data.scan_id, data);
      } else if (request.method === 'agent_profiles.discovery.get') {
        data = jobs.get(request.params.scan_id);
        if (data.node_id === 'server')
          data = {
            ...data,
            state: 'failed',
            error: { code: 'SSH_CONNECTION_LOST', message: '服务器暂时不可用' },
          };
      } else if (request.method === 'agent_profiles.discovery.cancel') {
        cancelled.push(request.params.scan_id);
        data = { ...jobs.get(request.params.scan_id), state: 'cancelled' };
      } else
        throw new Error('Discovery must not load, register or call an agent: ' + request.method);
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data }),
      });
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await page.goto('http://127.0.0.1:' + address.port);
    await page.getByText('本机 Claude · 2.0', { exact: true }).waitFor();
    await page.getByLabel('名称').fill('改名不丢失扫描结果');
    assert.equal(await page.getByRole('button', { name: '加载', exact: true }).count(), 1);
    const startsBeforeProduct = calls.filter(c => c.method === 'agent_profiles.discovery.start').length;
  const cancelsBeforeProduct = cancelled.length;
  await page.getByLabel('产品').selectOption('codex');
  assert.equal(await page.getByText('本机 Claude · 2.0', { exact: true }).count(), 0);
  await page.getByLabel('产品').selectOption('claude');
  await page.getByText('本机 Claude · 2.0', { exact: true }).waitFor();
  assert.equal(calls.filter(c => c.method === 'agent_profiles.discovery.start').length, startsBeforeProduct);
  assert.equal(cancelled.length, cancelsBeforeProduct, 'product selection only filters the existing scan');
  await page.getByLabel('设备').selectOption('server');
    await page.getByText('暂时无法检查该设备', { exact: true }).waitFor();
    assert.equal(await page.getByText('本机 Claude · 2.0', { exact: true }).count(), 0);
    assert.equal(
      await page.getByText(/未发现/).count(),
      0,
      'disconnect must not be shown as absent installation',
    );
    assert.equal(await page.getByLabel('名称').inputValue(), '改名不丢失扫描结果');
    assert.ok(cancelled.length >= 1, 'old device scan released');
    await page.getByRole('button', { name: '重新扫描', exact: true }).click();
    await page.getByText('云端 Claude · 2.0', { exact: true }).waitFor();
    await page.getByRole('button', { name: '加载', exact: true }).click();
    assert.equal(await page.locator('output').textContent(), 'server /home/dev/.local/bin/claude');
    await page.getByRole('button', { name: '补充位置', exact: true }).click();
    const roots = Array.from({ length: 22 }, (_, i) => '/opt/custom-' + i);
    await page.getByLabel('补充安装目录').fill(roots.join('\n'));
    await page.getByRole('button', { name: '查找', exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector('[role="status"]')?.textContent === '发现 1 处安装',
    );
    const explicit = calls
      .filter(
        (c) => c.method === 'agent_profiles.discovery.start' && c.params.additional_directories,
      )
      .at(-1);
    assert.deepEqual(explicit?.params.additional_directories, roots);
    await page.getByRole('button', { name: '扩大搜索', exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector('[role="status"]')?.textContent === '发现 1 处安装',
    );
    assert.equal(
      calls.filter((c) => c.method === 'agent_profiles.discovery.start').at(-1)?.params.search,
      'expanded',
    );
    await page.getByLabel('设备').selectOption('local');
    await page.getByText('本机 Claude · 2.0', { exact: true }).waitFor();
    await page.getByRole('button', { name: '补充位置', exact: true }).click();
    await page.getByLabel('补充安装目录').fill('\\\\server\\agents');
    assert.equal(
      await page.getByRole('button', { name: '查找', exact: true }).isEnabled(),
      true,
      'explicit network paths are not arbitrarily rejected',
    );
    const countBeforeClose = cancelled.length;
    await page.getByRole('button', { name: '关闭表单', exact: true }).click();
    await page.waitForTimeout(100);
    assert.ok(cancelled.length > countBeforeClose);
    assert.deepEqual(pageErrors, []);
  },
);
