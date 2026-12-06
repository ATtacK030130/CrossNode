import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('Project management treats the initial and other projects equally and keeps only the current marker', { timeout: 30000 }, async t => {
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useState}from'react';import{createRoot}from'react-dom/client';
      import{ProjectsView}from ${JSON.stringify(source + '/view-projects.tsx')};
      import{ProjectSwitcher}from ${JSON.stringify(source + '/ui-project-switcher.tsx')};
      import{setLocale}from ${JSON.stringify(source + '/lib-i18n.ts')};
      import ${JSON.stringify(source + '/styles.css')};
      window.calls=[];window.routes=[];window.rejectRemove=false;window.locale=setLocale;
      window.catalog=[{id:'first',name:'First project',root:'C:/projects/first',node_id:'local',open:true},
        {id:'second',name:'Second project',root:'C:/projects/second',node_id:'local',open:false}];
      window.fetch=async(url,init)=>{
        const request=JSON.parse(init.body);window.calls.push(request);
        const reply=data=>new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data}),{headers:{'Content-Type':'application/json'}});
        if(request.method==='system.capabilities')return reply({features:{local_file_picker:false}});
        if(request.method==='projects.remove'){
          if(window.rejectRemove)return new Response(JSON.stringify({api_version:'1',ok:false,request_id:request.request_id,error:{code:'BUSY',message:'Synthetic running session',outcome:'rejected'}}),{status:409,headers:{'Content-Type':'application/json'}});
          window.catalog=window.catalog.filter(p=>p.id!==request.params.project_id);return reply({removed:true,project_id:request.params.project_id});
        }
        if(request.method==='projects.open'){
          window.catalog=window.catalog.map(p=>p.id===request.params.project_id?{...p,open:true}:p);return reply({});
        }
        throw Error('Unexpected method '+request.method);
      };
      function App(){
        const[projects,setProjects]=useState(window.catalog),[route,setRoute]=useState({project:'first',view:'projects',item:null});
        const project=projects.find(p=>p.id===route.project)??null;
        const go=next=>{window.routes.push(next);setRoute(current=>({...current,...next}));};
        window.appState={projects,project,route,go,reloadProjects:()=>setProjects([...window.catalog])};
        return <><ProjectSwitcher projects={projects}current={project}onSelect={id=>go({project:id})}manageHref="#projects"/><ProjectsView/></>;
      }
      createRoot(document.getElementById('root')).render(<App/>);
    ` },
    plugins: [{ name: 'isolated-project-context', setup(builder) {
      builder.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'project-context', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useApp=()=>window.appState;', loader: 'js' }));
      builder.onResolve({ filter: /\.(?:jpg|png|mp4|webm|webp)$/ }, () => ({ path: 'unused-avatar-media', namespace: 'fixture-media' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture-media' }, () => ({ contents: 'export default "";', loader: 'js' }));
    } }],
    bundle: true, write: false, outdir: 'memory', platform: 'browser', format: 'esm', jsx: 'automatic',
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else { res.setHeader('Content-Type', 'text/html'); res.end('<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(4000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  const first = page.getByRole('article', { name: 'First project', exact: true });
  const second = page.getByRole('article', { name: 'Second project', exact: true });
  await first.waitFor();
  assert.equal(await first.getByRole('button', { name: '项目操作：First project', exact: true }).isEnabled(), true);
  assert.equal(await second.getByRole('button', { name: '项目操作：Second project', exact: true }).isEnabled(), true);
  assert.match(await first.innerText(), /当前项目/);
  assert.doesNotMatch(await page.locator('body').innerText(), /主项目|附加项目/);
  await page.locator('.psw-trigger').click();
  assert.equal(await page.getByRole('grid').getByRole('row').count(), 2);
  assert.doesNotMatch(await page.locator('.psw-pop').innerText(), /主项目|附加项目|Primary|Additional/);
  await page.keyboard.press('Escape');

  await first.getByRole('button', { name: '项目操作：First project', exact: true }).click();
  assert.equal(await page.getByRole('menuitem').count(), 1);
  assert.equal(await page.getByRole('menuitem', { name: /关闭项目|Close project/ }).count(), 0);
  await page.getByRole('menuitem', { name: '移除项目…', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /文件和历史记录都会保留/);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await page.evaluate(() => (window as any).calls.length), 0);

  await page.evaluate(() => { (window as any).rejectRemove = true; });
  await first.getByRole('button', { name: '项目操作：First project', exact: true }).click();
  await page.getByRole('menuitem', { name: '移除项目…', exact: true }).click();
  await dialog.getByRole('button', { name: '移除项目', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('dialog')?.textContent?.includes('Synthetic running session'));
  assert.match(await first.innerText(), /已打开/);
  assert.equal(await page.evaluate(() => (window as any).routes.length), 0);
  await page.evaluate(() => { (window as any).rejectRemove = false; });
  await dialog.getByRole('button', { name: '移除项目', exact: true }).click();
  await page.waitForFunction(() => (window as any).appState.project === null);
  assert.equal(await first.count(), 0);
  assert.deepEqual(await page.evaluate(() => (window as any).routes.at(-1)), { project: null, view: 'projects', item: null });

  await second.getByRole('button', { name: '项目操作：Second project', exact: true }).click();
  assert.equal(await page.getByRole('menuitem').count(), 2);
  assert.equal(await page.getByRole('menuitem', { name: /关闭项目|Close project/ }).count(), 0);
  await page.getByRole('menuitem', { name: '打开项目', exact: true }).click();
  await page.waitForFunction(() => (window as any).routes.at(-1)?.view === 'sessions');
  assert.deepEqual(await page.evaluate(() => (window as any).routes.at(-1)), { project: 'second', view: 'sessions', item: null });
  await page.evaluate(() => (window as any).locale('en'));
  await second.getByRole('button', { name: 'Project actions: Second project', exact: true }).click();
  assert.equal(await page.getByRole('menuitem').count(), 1);
  assert.equal(await page.getByRole('menuitem', { name: /Close project/ }).count(), 0);
  await page.keyboard.press('Escape');
  assert.doesNotMatch(await page.locator('body').innerText(), /Primary|Additional|Main project/);
  assert.match(await second.innerText(), /Current/);
  await page.setViewportSize({ width: 380, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.deepEqual(errors, []);
});
