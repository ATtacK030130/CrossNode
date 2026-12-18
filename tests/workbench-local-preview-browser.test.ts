import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { describeBrowserFailure, inferFailureCategory } from '../packages/workbench/src/lib-browser-diagnostics.ts';

test('DNS recovery is explicit, public-host only and independent of uncertain effects', () => {
  const url = 'https://example.invalid/private?query=value#section';
  const detail = 'Lookup failed.';
  for (const [code, expected] of [
    ['BROWSER_DNS_FAILED', 'dns'], ['BROWSER_PROXY_DNS_UNSUPPORTED', 'dns'],
    ['BROWSER_PROXY_UNAVAILABLE', 'proxy'], ['BROWSER_PROXY_UNSUPPORTED', 'proxy'],
    ['BROWSER_NETWORK_UNAVAILABLE', 'network'], ['SCOPE_DENIED', 'scope_denied'],
  ]) {
    const category = inferFailureCategory(code, detail);
    assert.equal(category, expected);
    const view = describeBrowserFailure(category, { code, detail, url, uncertain: false });
    assert.equal(view.canCheckStatus, false);
    assert.equal(view.searchHost, expected === 'dns' ? 'example.invalid' : undefined);
  }
  const after = describeBrowserFailure('dns', { code: 'BROWSER_EFFECT_UNKNOWN', detail, url });
  assert.equal(after.canCheckStatus, true);
  assert.doesNotMatch(after.summary, /页面尚未加载/);
  assert.equal(describeBrowserFailure('dns', { detail, url, isLocalOrService: true }).searchHost, undefined);
});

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
      import { useReplyActions } from ${JSON.stringify(src + '/ui-file-refs.tsx')};
      import { toasts } from ${JSON.stringify(src + '/lib-store.ts')};
      function ChatLink() {
        const actions = useReplyActions();
        return <button onClick={() => actions.openUrlInPanel('https://chat.example/')}>Chat link</button>;
      }
      const mode = location.search.slice(1);
      if (mode && mode !== 'noBridge') window.crossnodeDesktop = {setBrowserView(){},releaseBrowserView(){},focusBrowserView(){}};
      const capabilities = !mode || mode === 'old' ? undefined : {native_view:true,persistent_public_web:mode !== 'unsupported'};
      const recent_previews = mode === 'desktop' || mode === 'noBridge' ? [
        {key:'temporary',owner_profile:'temporary'}, {key:'agent'},
        {key:'fallback',owner_profile:'temporary',owner_only:true}, {key:'project',owner_profile:'project'}
      ].map(entry=>({...entry,source:'web',url:'https://'+entry.key+'.example/',action:'reopen_web'})) : [];
      window.calls=[]; window.tabs=[]; window.normalizeAddress=browserAddress; window.toasts=toasts;
      window.fetch=async (_url,init)=>{
        const req=JSON.parse(init.body); window.calls.push(req); let data;
        if(req.method==='task_browsers.list') {
          if(mode==='desktop' && !window.finishFirstList) await new Promise(resolve=>{window.finishFirstList=resolve});
          data={tabs:window.tabs,services:[],service_ids:[],auto_open:false,web_enabled:!!mode,capabilities,recent_previews};
        } else if(req.method==='task_browsers.clear_profile') {
          window.tabs=window.tabs.filter(tab=>tab.owner_profile!=='project');
          data={cleared:true,cleanup_pending:true};
        } else if(req.method==='task_browsers.open') {
          const p=req.params, url=new URL(p.url), source=url.hostname==='localhost'?'local':'web';
          if (url.hostname === 'github') return new Response(JSON.stringify({
            api_version:'1', ok:false, request_id:req.request_id,
            error:{code:'BROWSER_DNS_FAILED',message:'DNS lookup failed.',outcome:'rejected'}
          }),{headers:{'Content-Type':'application/json'}});
          data={browser_id:p.id,service_id:'',source,title:mode?url.hostname:'',url:p.url,active:true,status:'running',state:null,
            ...(url.hostname==='fallback.example'?{owner_profile:'temporary',owner_only:true}:{owner_profile:p.owner_profile}),
            ...(source==='local'?{local_preview:{origin:url.origin,authorization:'owner'}}:{})};
          window.tabs.push(data);
        } else throw new Error('Unexpected RPC '+req.method);
        return new Response(JSON.stringify({api_version:'1',ok:true,request_id:req.request_id,data}),{headers:{'Content-Type':'application/json'}});
      };
      createRoot(document.getElementById('root')).render(<div style={{width:1000,height:650}}>
        <TaskBrowserWorkspace projectId="project" target={{kind:'conversation',id:'chat'}} initiallyOpen>
          <textarea aria-label="Chat draft" /><ChatLink />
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
              contents: `import React from 'react'; export function LiveBrowser({agentEnabled,ownerProfile}) {return <section aria-label="Fixture browser" data-profile={ownerProfile} data-agent-enabled={String(agentEnabled)}>Preview page</section>}`,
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
    assert.equal('device_scale_factor' in opened[0].params, false, 'Older Hosts do not accept a launch scale');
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
    const openFromAddress = async (value: string) => {
      await page.getByRole('button', { name: '新标签', exact: true }).click();
      const input = page.getByRole('textbox', { name: '网站地址' });
      await input.fill(value);
      await input.press('Enter');
    };
    const searchUrl = 'https://www.bing.com/search?q=github';
    await openFromAddress('github');
    await page.waitForFunction(url => (window as any).tabs.at(-1)?.url === url, searchUrl);
    await openFromAddress('https://github/a/b?x=123#fragment');
    const failure = page.locator('[data-open-failure-category="dns"][data-failure-uncertain="false"]');
    await failure.waitFor();
    assert.match(await failure.innerText(), /页面尚未加载/);
    assert.equal(await failure.getByText('核对状态').count(), 0);
    assert.equal(await failure.getByText('重新打开').count(), 1);
    await failure.getByRole('button', { name: '用必应搜索域名' }).click();
    await page.waitForFunction(() => (window as any).tabs.length === 4);
    assert.deepEqual(await page.evaluate(() => (window as any).calls
      .filter((call: any) => call.method === 'task_browsers.open').slice(2).map((call: any) => call.params.url)),
      [searchUrl, 'https://github/a/b?x=123#fragment', searchUrl], 'search only the hostname, once per user action');
    assert.deepEqual(errors, []);

    const fixtureUrl = page.url();
    const calls = (method: string): Promise<Record<string, unknown>[]> => page.evaluate((method) => (window as any).calls
      .filter((call: any) => call.method === method).map((call: any) => call.params), method);
    const clearData = page.getByRole('button', { name: '清除本项目网站数据', exact: true });
    const temporary = page.getByRole('checkbox', { name: '仅本次使用临时协作标签' });
    const newTab = page.getByRole('button', { name: '新标签', exact: true });
    const address = page.getByRole('textbox', { name: '网站地址' });
    const showTab = async (host: string, profile: string | null, agent: boolean) => {
      await page.getByRole('tab', { name: host, selected: true, exact: true }).waitFor();
      const live = page.getByRole('region', { name: 'Fixture browser' });
      assert.equal(await live.getAttribute('data-profile'), profile);
      assert.equal(await live.getAttribute('data-agent-enabled'), String(agent));
    };
    await t.test('old Host, unsupported Host and missing desktop bridge keep manual browsing available', async () => {
      for (const mode of ['old', 'unsupported', 'noBridge']) {
        await page.goto(fixtureUrl + '?' + mode);
        await page.getByText(mode === 'old' ? /未获取到项目登录支持/ : /当前环境不支持项目登录/).waitFor();
        assert.equal(await temporary.count(), 0);
        assert.equal(await clearData.count(), 0);
        await address.fill('example.com');
        await address.press('Enter');
        await showTab('example.com', null, true);
        assert.equal('owner_profile' in (await calls('task_browsers.open'))[0], false);
        if (mode === 'noBridge') {
          await newTab.click();
          const project = page.locator('[data-recent-preview-key="project"]');
          assert.match(await project.innerText(), /不使用项目登录/);
          await project.getByRole('button', { name: '临时打开' }).click();
          await showTab('project.example', null, true);
          assert.equal('owner_profile' in (await calls('task_browsers.open'))[1], false);
        }
      }
    });
    await t.test('desktop sign-ins are private by default; temporary and recent tabs keep their access', async () => {
      await page.goto(fixtureUrl + '?desktop');
      await page.getByText(/正在读取网站登录设置/).waitFor();
      assert.equal(await address.isEditable(), true);
      await page.getByRole('button', { name: 'Chat link' }).click();
      await showTab('chat.example', 'project', false);
      assert.equal((await calls('task_browsers.open'))[0].native_view, true);
      await page.evaluate(() => (window as any).finishFirstList());
      await newTab.click();
      await temporary.check();
      await address.fill('https://github/');
      await address.press('Enter');
      await failure.getByRole('button', { name: '重新打开' }).click();
      await page.waitForFunction(() => (window as any).calls.filter((x:any)=>x.method==='task_browsers.open').length === 3);
      await failure.getByRole('button', { name: '用必应搜索域名' }).click();
      await showTab('www.bing.com', 'temporary', true);
      assert.deepEqual((await calls('task_browsers.open')).map(p=>p.owner_profile), ['project','temporary','temporary','temporary']);
      await newTab.click();
      assert.equal(await temporary.isChecked(), false);
      await address.fill('example.com');
      await address.press('Enter');
      await showTab('example.com', 'project', false);
      await openFromAddress('localhost:5173/');
      await showTab('localhost', null, true);
      assert.equal('owner_profile' in (await calls('task_browsers.open')).at(-1)!, false);
      for (const key of ['temporary','agent','fallback','project']) {
        await newTab.click();
        await page.locator('[data-recent-preview-key="'+key+'"]').getByRole('button', {name:'重新打开'}).click();
        await showTab(key+'.example', key === 'project' ? 'project' : 'temporary', key === 'temporary' || key === 'agent');
      }
      assert.deepEqual((await calls('task_browsers.open')).slice(-4).map(p=>p.owner_profile), ['temporary','temporary','project','project']);
      await newTab.click();
      await address.fill('another.example');
      assert.equal(await page.getByRole('button', { name: '打开网页', exact: true }).isDisabled(), true);
      await clearData.click();
      await page.getByText(/临时标签和系统浏览器不受影响/).waitFor();
      await page.getByRole('button', { name: '取消', exact: true }).click();
      assert.deepEqual(await calls('task_browsers.clear_profile'), []);
      await clearData.click();
      await page.getByRole('button', { name: '确认清除' }).click();
      await page.getByRole('tab', {name:'chat.example'}).waitFor({ state:'detached' });
      assert.deepEqual(await calls('task_browsers.clear_profile'), [{project_id:'project',target:{kind:'conversation',id:'chat'}}]);
      assert.equal(await page.getByRole('tab', {name:'www.bing.com'}).count(), 1);
      assert.equal(await page.getByRole('tab', {name:'fallback.example'}).count(), 1);
      assert.match(await page.evaluate(() => (window as any).toasts.get().at(-1).text), /旧网站数据尚待清理/);
      assert.deepEqual(errors, []);
    });
  },
);
