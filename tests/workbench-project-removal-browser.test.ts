import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('Project overflow menus and one-step removal preserve files, keyboard focus and failure state', { timeout: 45000 }, async t => {
  const frontendRoot = path.resolve(process.env.CROSSNODE_TEST_FRONTEND_ROOT ?? '.');
  const source = path.join(frontendRoot, 'packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: frontendRoot, loader: 'tsx', contents: `
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{ProjectsView}from ${JSON.stringify(source + '/view-projects.tsx')};
    import{ProjectSwitcher}from ${JSON.stringify(source + '/ui-project-switcher.tsx')};
    import{ProjectActionDialog}from ${JSON.stringify(source + '/ui-project-actions.tsx')};
    import ${JSON.stringify(source + '/styles.css')};import ${JSON.stringify(source + '/styles-theme.css')};
    import ${JSON.stringify(source + '/styles-feedback.css')};
    ${process.env.CROSSNODE_TEST_FRONTEND_ROOT ? 'import ' + JSON.stringify(source + '/styles-redesign.css') + ';' : ''}
    window.calls=[];window.lifecycle=[];window.failure=null;window.routes=[];
    window.original=[{id:'first',name:'Crossnode',root:'D:/Projects/Crossnode',node_id:'local',open:true},
      {id:'second',name:'Research notes',root:'D:/Projects/Research notes',node_id:'local',open:false},
      {id:'third',name:'Sandbox',root:'D:/Projects/Sandbox',node_id:'local',open:true}];
    window.catalog=[...window.original];
    window.fetch=async(url,init)=>{
      const request=JSON.parse(init.body);window.calls.push(request);
      const reply=data=>new Response(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data}),{headers:{'Content-Type':'application/json'}});
      if(request.method==='system.capabilities')return reply({features:{local_file_picker:false}});
      if(request.method==='projects.remove'){
        if(window.failure==='unknown')throw Error('Synthetic transport interruption');
        if(window.failure==='busy')return new Response(JSON.stringify({api_version:'1',ok:false,request_id:request.request_id,error:{code:'BUSY',message:'Synthetic running session',outcome:'rejected'}}),{status:409,headers:{'Content-Type':'application/json'}});
        window.catalog=window.catalog.filter(p=>p.id!==request.params.project_id);return reply({removed:true,project_id:request.params.project_id});
      }
      if(request.method==='projects.open'){
        window.catalog=window.catalog.map(p=>p.id===request.params.project_id?{...p,open:true}:p);return reply({});
      }
      if(request.method==='projects.register'){
        const project=window.original.find(p=>p.root===request.params.root);window.catalog=[...window.catalog,{...project,open:true}];return reply({id:project.id,root:project.root,open:true});
      }
      throw Error('Unexpected method '+request.method);
    };
    function App(){
      const[projects,setProjects]=useState(window.catalog),[route,setRoute]=useState({project:'first',view:'projects',item:null}),[request,setRequest]=useState(null);
      const project=projects.find(p=>p.id===route.project)??null;
      const go=next=>{window.routes.push(next);setRoute(value=>({...value,...next}));};
      const reloadProjects=()=>setProjects([...window.catalog]);
      const lifecycle={removing:id=>window.lifecycle.push(['removing',id]),restored:id=>window.lifecycle.push(['restored',id]),
        removalFailed:(id,uncertain)=>window.lifecycle.push(['failed',id,uncertain]),
        removed:id=>{window.lifecycle.push(['removed',id]);reloadProjects();if(route.project===id)go({project:window.catalog.find(p=>p.open)?.id??null,view:'projects',item:null});}};
      window.appState={projects,project,route,go,reloadProjects,projectLifecycle:lifecycle};
      const succeeded=target=>{setRequest(null);lifecycle.removed(target.id);};
      return <><div className="fixture-switcher"><ProjectSwitcher projects={projects}current={project}onSelect={id=>go({project:id})}manageHref="#projects"
        onProjectAction={(target,action)=>{if(action==='open'){go({project:target.id});return;}setRequest({target,action});}}/></div><ProjectsView/>
        {request&&<ProjectActionDialog project={request.target}onClose={()=>setRequest(null)}onSuccess={succeeded}
          onStart={p=>lifecycle.removing(p.id)}onFailure={(p,e)=>lifecycle.removalFailed(p.id,e.uncertain)}/>}</>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, plugins: [{ name: 'isolated-project-context', setup(builder) {
    builder.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'project-context', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useApp=()=>window.appState;', loader: 'js' }));
    builder.onResolve({ filter: /\.(?:jpg|png|mp4|webm|webp)$/ }, () => ({ path: 'unused-avatar-media', namespace: 'fixture-media' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture-media' }, () => ({ contents: 'export default "";', loader: 'js' }));
  } }], bundle: true, write: false, outdir: 'memory', platform: 'browser', format: 'esm', jsx: 'automatic' });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else { res.setHeader('Content-Type', 'text/html'); res.end('<html data-theme="light"><head><link rel="stylesheet" href="/app.css"><style>body{padding:24px}.fixture-switcher{width:280px;margin-bottom:28px}.projects-page{margin:0;max-width:980px}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1180, height: 850 } }); page.setDefaultTimeout(4000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  const first = page.getByRole('article', { name: 'Crossnode', exact: true });
  const firstMenu = first.getByRole('button', { name: '项目操作：Crossnode', exact: true });
  await firstMenu.click();
  const menu = page.getByRole('menu', { name: '项目操作：Crossnode', exact: true });
  await menu.waitFor();
  // One line under the header and one before the group of its own that removing has.
  assert.equal(await menu.getByRole('separator').count(), 2);
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['项目设置…', '移除项目…']);
  assert.equal(await menu.getByRole('menuitem', { name: /关闭项目|Close project/ }).count(), 0);
  assert.equal(await menu.getByRole('menuitem', { name: '移除项目…', exact: true }).getAttribute('data-danger'), 'true');
  const screenshots = path.resolve(process.env.CROSSNODE_TEST_SCREENSHOT_DIR ?? '.scratch/project-removal-20261101');
  await fs.mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: path.join(screenshots, 'project-menu.png') });
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.getByRole('menuitem', { name: '移除项目…', exact: true }).evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Escape');
  assert.equal(await firstMenu.evaluate(el => el === document.activeElement), true);
  assert.equal(await page.getByRole('menu').count(), 0);
  // A right-click on the card opens the same menu; Shift leaves the browser's.
  await first.locator('h2').click({ button: 'right' });
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['项目设置…', '移除项目…']);
  await page.keyboard.press('Escape');
  assert.equal(await firstMenu.evaluate(el => el === document.activeElement), true);
  await first.locator('h2').click({ button: 'right', modifiers: ['Shift'] });
  assert.equal(await page.getByRole('menu').count(), 0);

  const removeFromRow = async (name: string) => {
    await page.getByRole('article', { name, exact: true }).getByRole('button', { name: '项目操作：' + name, exact: true }).click();
    await page.getByRole('menuitem', { name: '移除项目…', exact: true }).click();
  };
  await removeFromRow('Crossnode');
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Crossnode/);
  assert.match(await dialog.innerText(), /D:\/Projects\/Crossnode/);
  assert.match(await dialog.innerText(), /文件和历史记录都会保留/);
  assert.equal(await dialog.locator('input').count(), 0);
  await page.screenshot({ path: path.join(screenshots, 'project-remove-confirmation.png') });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await page.evaluate(() => (window as any).calls.filter((r: any) => r.method === 'projects.remove').length), 0);
  assert.equal(await page.evaluate(() => (window as any).lifecycle.length), 0);

  await page.evaluate(() => { (window as any).failure = 'busy'; });
  await removeFromRow('Crossnode');
  await dialog.getByRole('button', { name: '移除项目', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('dialog')?.textContent?.includes('Synthetic running session'));
  assert.match(await dialog.innerText(), /请先结束此项目运行中的会话、命令或服务/);
  assert.equal(await first.count(), 1);
  assert.equal(await page.evaluate(() => (window as any).appState.project.id), 'first');
  assert.deepEqual(await page.evaluate(() => (window as any).lifecycle.at(-1)), ['failed', 'first', false]);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();

  // Switcher actions have their own grid cell; keyboard operations never select
  // a different project or close the popover before its action menu is usable.
  await page.locator('.psw-trigger').focus(); await page.keyboard.press('ArrowDown');
  await page.getByRole('grid').waitFor();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter');
  await menu.waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('grid').count(), 1);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Shift+F10');
  await menu.waitFor(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await dialog.waitFor();
  assert.equal(await page.getByRole('grid').count(), 0);
  await page.evaluate(() => { (window as any).failure = null; });
  await dialog.getByRole('button', { name: '移除项目', exact: true }).click();
  await page.waitForFunction(() => (window as any).appState.project?.id === 'third');
  assert.equal(await first.count(), 0);
  assert.deepEqual(await page.evaluate(() => (window as any).routes.at(-1)), { project: 'third', view: 'projects', item: null });

  await page.setViewportSize({ width: 380, height: 800 });
  await page.getByRole('article', { name: 'Research notes', exact: true }).getByRole('button', { name: '项目操作：Research notes', exact: true }).click();
  await page.getByRole('menuitem', { name: '打开项目', exact: true }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: /关闭项目|Close project/ }).count(), 0);
  assert.equal(await page.getByRole('menu').getByRole('separator').count(), 2);
  const bounds = await page.getByRole('menu').boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 380);
  await page.getByRole('menuitem', { name: '移除项目…', exact: true }).click();
  await dialog.getByRole('button', { name: '移除项目', exact: true }).click();
  await page.waitForFunction(() => (window as any).catalog.length === 1);
  assert.equal(await page.evaluate(() => (window as any).appState.project.id), 'third');
  await removeFromRow('Sandbox');
  await dialog.getByRole('button', { name: '移除项目', exact: true }).click();
  await page.waitForFunction(() => (window as any).appState.project === null);
  assert.match(await page.locator('.projects-page').innerText(), /还没有项目/);
  assert.equal(await page.getByRole('article').count(), 0);

  await page.locator('.page-head').getByRole('button', { name: '打开项目', exact: true }).click();
  await dialog.getByLabel('项目文件夹', { exact: true }).fill('D:/Projects/Crossnode');
  await dialog.getByRole('button', { name: '打开项目', exact: true }).click();
  await page.waitForFunction(() => (window as any).appState.project?.id === 'first');
  assert.ok(await page.evaluate(() => (window as any).lifecycle.some((item: any) => item[0] === 'restored' && item[1] === 'first')));
  await page.evaluate(() => { (window as any).failure = 'unknown'; });
  await removeFromRow('Crossnode');
  await dialog.getByRole('button', { name: '移除项目', exact: true }).click();
  await page.waitForFunction(() => (window as any).lifecycle.at(-1)?.[2] === true);
  assert.equal(await dialog.getByRole('button', { name: '移除项目', exact: true }).isDisabled(), true);
  assert.equal(await first.count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  assert.deepEqual(errors, []);
});
