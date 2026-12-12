import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('Codex network controls compare both routes, save independently and fit narrow inspectors',{timeout:30000},async t=>{
  const browser=await testBrowser(t);
  if (!browser) return;
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {CodexNetworkSettings} from './packages/workbench/src/ui-codex-network.tsx';
    import './packages/workbench/src/styles.css';
    import './packages/workbench/src/styles-theme.css';
    import './packages/workbench/src/styles-agents.css';
    createRoot(document.getElementById('root')).render(<CodexNetworkSettings id="local-codex" revision={7}/>);
  `},outdir:'memory',write:false,bundle:true,platform:'browser',jsx:'automatic',format:'esm',
    loader:{'.woff2':'empty','.woff':'empty','.webp':'empty','.png':'empty','.svg':'empty','.mp4':'empty','.jpg':'empty'}});
  const requests:any[]=[];
  let state:any={supported:true,mode:'auto',effective:'system',revision:0,checking:false,result:null};
  const http=createServer(async(req,res)=>{
    if(req.url==='/app.js'||req.url==='/app.css'){
      const css=req.url.endsWith('css');
      res.setHeader('content-type',css?'text/css':'text/javascript');
      res.end(bundle.outputFiles.find(f=>f.path.endsWith(css?'.css':'.js'))!.contents);
    } else if(req.url==='/api/v1/rpc'){
      let raw='';for await(const chunk of req)raw+=chunk;
      const q=JSON.parse(raw);requests.push(q);
      if(q.method.endsWith('.set')) state={...state,mode:q.params.mode,effective:q.params.mode,revision:state.revision+1};
      if(q.method.endsWith('.check')){
        state={...state,checking:true};
        setTimeout(()=>{state={...state,checking:false,result:{checked_at:Date.now(),
          standard:{http:true,websocket:false,ms:210},system:{http:true,websocket:true,ms:1135}}}},200);
      }
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({api_version:'1',request_id:q.request_id,ok:true,data:state}));
    }else{
      res.setHeader('content-type','text/html');
      res.end('<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><link rel="stylesheet" href="/app.css"><body><div id="root" style="padding:12px"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>(r=>http.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise<void>(r=>{http.closeAllConnections();http.close(()=>r())}));
  const page=await browser.newPage({viewport:{width:510,height:720}});
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(4500);
  await page.goto('http://127.0.0.1:'+(http.address() as {port:number}).port);
  await page.getByText('下次启动 · 系统代理').waitFor();
  await page.getByRole('button',{name:'检测网络'}).click();
  await page.getByText('WebSocket 1135 ms').waitFor();
  await page.getByText('WebSocket 失败').waitFor();
  for (const [index,choice] of ['跟随 Codex 默认设置','使用系统代理'].entries()) {
    await page.locator('.agents-spec-trigger').click();
    await page.getByRole('menuitemradio',{name:new RegExp(choice)}).click();
    await page.locator('.agents-spec-trigger',{hasText:choice}).waitFor();
    assert.deepEqual(requests.filter(q=>q.method.endsWith('.set'))[index].params,{
      id:'local-codex',expected_revision:7,network_revision:index,mode:index?'system':'default'});
  }
  await page.reload();await page.locator('.agents-spec-trigger',{hasText:'使用系统代理'}).waitFor();
  for(const width of [510,320]){
    await page.setViewportSize({width,height:700});
    assert.equal(await page.locator('.codex-network').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
  }
  for(const location of ['linux','windows']){
    state={...state,location,mode:'auto',effective:'default',result:null};
    await page.reload();
    await page.getByText('Codex 节点连接策略',{exact:true}).waitFor();
    assert.equal(await page.locator('.codex-network').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    await page.locator('.agents-spec-trigger').click();
    await page.getByRole('menuitemradio').first().waitFor();
    assert.equal(await page.getByRole('menuitemradio').count(),location==='windows'?3:2);
    if(location==='windows')await page.getByRole('menuitemradio',{name:/使用节点系统代理/}).waitFor();
    await page.keyboard.press('Escape');
  }
  assert.equal(requests.filter(q=>q.method.endsWith('.check')).length,1);
  assert.ok(requests.every(q=>q.method.startsWith('agent_profiles.codex_network.')));
  assert.deepEqual(errors,[]);
});
