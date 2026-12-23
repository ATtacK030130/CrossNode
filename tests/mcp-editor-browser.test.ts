import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import path from 'node:path';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

const definition={id:'test-tools',kind:'mcp',name:'Test tools',node_id:'local',enabled:true,
  transport:{type:'stdio',command:'C:/tools/node.exe',args:['server.mjs'],cwd:'C:/tools',environment_keys:[]},
  allowed_tools:['lookup','retired'],approval:'never',trust:'owner_trusted'};
const offered=[{name:'lookup',description:'Find a record'},{name:'render',description:'Draw a chart'},{name:'purge',description:'Delete everything'}];

async function openEditor(t:TestContext,record:unknown){
  const browser=await testBrowser(t);if(!browser)return null;
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import{createRoot}from'react-dom/client';
    import{ExtensionEditor}from${JSON.stringify(source+'/form-extension.tsx')};
    import${JSON.stringify(source+'/styles.css')};import${JSON.stringify(source+'/styles-theme.css')};import${JSON.stringify(source+'/styles-history-memory.css')};
    createRoot(document.getElementById('root')).render(<ExtensionEditor kind="mcp" record={${JSON.stringify(record)}}
      onClose={()=>{}} onDone={()=>{window.saved=true}}/>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.svg':'empty','.mp4':'empty','.woff':'empty','.woff2':'empty'}});
  const requests:Array<{method:string;params:any}>=[];
  const server=createServer(async(req,res)=>{
    if(req.url==='/app.js'||req.url==='/app.css'){
      const extension=req.url.endsWith('.js')?'.js':'.css';res.setHeader('Content-Type',extension==='.js'?'text/javascript':'text/css');
      res.end(bundle.outputFiles.find(file=>file.path.endsWith(extension))!.contents);return;
    }
    if(req.url==='/api/v1/rpc'){
      let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body);requests.push(request);
      const data=request.method==='extensions.probe_draft'
        ?{resolved_transport:{...request.params.transport,command:'C:/tools/node.exe',cwd:'C:/tools'},tools:offered}
        :request.method==='extensions.update'||request.method==='extensions.create'?{definition:request.params.definition??request.params,revision:5}:[];
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',request_id:request.request_id,ok:true,data}));return;
    }
    res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve())}));
  const page=await browser.newPage({viewport:{width:1100,height:900}});page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port);
  await page.getByRole('dialog').waitFor();
  const sent=(method:string)=>requests.filter(request=>request.method===method);
  return{page,sent};
}

test('detecting tools never widens an existing allow list and flags tools the server dropped',{timeout:30000},async t=>{
  const ui=await openEditor(t,{definition,revision:4});if(!ui)return;const{page,sent}=ui;
  // Focus must not start on the enable switch, where Space would disable the server.
  assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'INPUT');
  await page.getByRole('button',{name:'自动探测工具',exact:true}).click();
  await page.getByText('Delete everything').waitFor();
  assert.equal(await page.getByRole('checkbox',{name:'lookup',exact:true}).isChecked(),true);
  assert.equal(await page.getByRole('checkbox',{name:'purge',exact:true}).isChecked(),false);
  await page.getByText('服务未提供',{exact:true}).waitFor();
  await page.getByRole('checkbox',{name:'retired',exact:true}).uncheck();
  await page.getByRole('checkbox',{name:'render',exact:true}).check();
  await page.getByRole('switch',{name:'启用',exact:true}).click();
  await page.getByRole('button',{name:'保存为新修订',exact:true}).click();
  await page.waitForFunction(()=>(window as any).saved===true);
  assert.deepEqual(sent('extensions.update')[0].params.definition,{...definition,enabled:false,allowed_tools:['lookup','render']});
});

test('changing what runs asks for trust again; renaming does not',{timeout:30000},async t=>{
  const ui=await openEditor(t,{definition,revision:4});if(!ui)return;const{page,sent}=ui;
  const save=page.getByRole('button',{name:'保存为新修订',exact:true});
  const trust=page.getByRole('checkbox',{name:/我信任这个服务/});
  await page.getByLabel('名称',{exact:true}).fill('Renamed');
  assert.equal(await trust.count(),0);assert.equal(await save.isEnabled(),true);
  await page.getByLabel(/^参数/).fill('other.mjs');
  assert.equal(await trust.isChecked(),false);assert.equal(await save.isDisabled(),true);
  await trust.check();await save.click();
  await page.waitForFunction(()=>(window as any).saved===true);
  assert.deepEqual(sent('extensions.update')[0].params.definition.transport.args,['other.mjs']);
});

test('an invalid advanced value opens its section, and Enter adds a tool without submitting',{timeout:30000},async t=>{
  const ui=await openEditor(t,{definition:{...definition,startup_timeout_ms:5},revision:4});if(!ui)return;const{page,sent}=ui;
  const save=page.getByRole('button',{name:'保存为新修订',exact:true});
  const timeout=page.getByLabel(/^启动超时/);
  await timeout.waitFor();assert.equal(await save.isDisabled(),true);
  await timeout.fill('30000');assert.equal(await save.isEnabled(),true);
  const add=page.getByRole('textbox',{name:'手动添加工具名',exact:true});
  await add.fill('manual.tool');assert.equal(await save.isDisabled(),true);
  await add.press('Enter');
  assert.equal(await page.getByRole('checkbox',{name:'manual.tool',exact:true}).isChecked(),true);
  assert.equal(sent('extensions.update').length,0);
});

test('registering resolves a bare command and allows every detected tool',{timeout:30000},async t=>{
  const ui=await openEditor(t,null);if(!ui)return;const{page,sent}=ui;
  await page.getByRole('textbox',{name:/^ID/}).fill('fresh');
  await page.getByLabel('名称',{exact:true}).fill('Fresh');
  await page.getByLabel('命令',{exact:true}).fill('node');
  await page.getByRole('button',{name:'自动探测工具',exact:true}).click();
  await page.getByText('Delete everything').waitFor();
  assert.equal(await page.getByLabel('命令',{exact:true}).inputValue(),'C:/tools/node.exe');
  await page.getByRole('checkbox',{name:/我信任这个服务/}).check();
  await page.getByRole('button',{name:'登记',exact:true}).click();
  await page.waitForFunction(()=>(window as any).saved===true);
  assert.deepEqual(sent('extensions.create')[0].params.allowed_tools,['lookup','render','purge']);
});
