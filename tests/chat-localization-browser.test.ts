import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('live language switching preserves a real composer draft, input node, and permission choice', {timeout:30000}, async t => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle = await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{ChatComposer}from ${JSON.stringify(src+'/ui-conversation.tsx')};
    import{PermissionModePicker}from ${JSON.stringify(src+'/ui-permissions.tsx')};
    import{setLocale}from ${JSON.stringify(src+'/lib-i18n.ts')};
    import ${JSON.stringify(src+'/styles.css')};import ${JSON.stringify(src+'/styles-theme.css')};
    function App(){const[permission,setPermission]=useState('read_only');const[sent,setSent]=useState('');return <>
      <button onClick={()=>setLocale('en')}>English</button><button onClick={()=>setLocale('zh-CN')}>中文</button>
      <ChatComposer onSend={async text=>{setSent(text);return true}} toolbarStart={<PermissionModePicker compact value={permission} onChange={setPermission}/>}/>
      <output aria-label="sent">{sent}</output><output aria-label="permission">{permission}</output>
    </>};createRoot(document.getElementById('root')).render(<App/>);`}, bundle:true,write:false,outdir:'memory',format:'esm',platform:'browser',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'}});
  const js=bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.contents;
  const css=bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.contents;
  const server=createServer((req,res)=>{if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js)}else if(req.url==='/app.css'){res.setHeader('Content-Type','text/css');res.end(css)}else {res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>')}});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(async()=>{await browser.close();await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve())})});
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  const draft='用户中文草稿 /plan and unchanged model IDs';
  await page.getByRole('textbox',{name:'消息',exact:true}).fill(draft);
  await page.evaluate(()=>{(window as any).draftNode=document.querySelector('textarea')});
  await page.getByRole('button',{name:'English',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).inputValue(),draft);
  assert.equal(await page.evaluate(()=>(window as any).draftNode===document.querySelector('textarea')),true);
  await page.getByRole('button',{name:'Read only',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:/Automatic mode.*registered commands/}).count(),0);
  await page.getByRole('button',{name:/Automatic mode.*file tools ask before editing outside the workspace/}).waitFor();
  await page.getByRole('button',{name:/Full access.*command sandbox enabled for the project/}).waitFor();
  await page.getByRole('button',{name:/Project access Edit files and run commands.*file tools ask before editing outside the workspace/}).click();
  assert.equal(await page.getByRole('status',{name:'permission'}).textContent(),'ask');
  await page.getByRole('button',{name:'中文',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'消息',exact:true}).inputValue(),draft);
  assert.equal(await page.evaluate(()=>(window as any).draftNode===document.querySelector('textarea')),true);
  await page.getByRole('button',{name:'项目访问',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:/自动模式.*已登记命令/}).count(),0);
  await page.getByRole('button',{name:/自动模式.*文件工具修改工作区外文件前会先请求确认/}).waitFor();
  await page.getByRole('button',{name:/完全访问.*可直接读写整个执行节点.*项目启用了命令沙箱时，命令仍受其限制/}).click();
  assert.equal(await page.getByRole('status',{name:'permission'}).textContent(),'full_access');
  assert.equal(await page.getByRole('dialog',{name:'启用完全访问',exact:true}).count(),0,'Selected access applies without a second confirmation');
  assert.equal(await page.getByRole('textbox',{name:'消息',exact:true}).inputValue(),draft);
  await page.getByRole('textbox',{name:'消息',exact:true}).press('Enter');
  await page.getByRole('status',{name:'sent'}).filter({hasText:draft}).waitFor();
  assert.deepEqual(errors,[]);
});
