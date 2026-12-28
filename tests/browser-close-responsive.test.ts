import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {createServer} from 'node:http';
import fs from 'node:fs/promises';
import {build} from 'esbuild';
import path from 'node:path';
import {testBrowser} from './helpers/browser.ts';

type Request={method:string;params:any;request_id:string};
async function fixture(t:TestContext,count=2){
  const browser=await testBrowser(t);if(!browser)return;
  const src=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const result=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{TaskBrowserWorkspace}from${JSON.stringify(src+'/ui-task-browser.tsx')};
    import{intents}from${JSON.stringify(src+'/lib-api.ts')};window.intentStore=intents;
    import${JSON.stringify(src+'/styles.css')};import${JSON.stringify(src+'/styles-theme.css')};
    import${JSON.stringify(src+'/styles-redesign.css')};window.mounts=[];window.unmounts=[];window.displayEvents=[];window.closeClicks=[];
    document.addEventListener('click',event=>{if(event.target.closest('.task-browser-tab-close'))window.closeClicks.push(performance.now())},true);
    window.crossnodeDesktop={setBrowserDock:async value=>({mode:'closed',target:value.target,sequence:1,main_width:1000,panel_width:480,gap:12,user_adjusted:false})};
    function App(){const[scope,setScope]=useState('a'),[mounted,setMounted]=useState(true);return <><button onClick={()=>setScope(scope==='a'?'b':'a')}>Switch chat</button><button onClick={()=>setMounted(!mounted)}>Remount</button>
      {mounted?<div style={{height:650,width:1100}}><TaskBrowserWorkspace key={scope} projectId="project" target={{kind:'conversation',id:scope}} initiallyOpen><textarea aria-label="Chat"/></TaskBrowserWorkspace></div>:null}</>}
    createRoot(document.getElementById('root')).render(<App/>);
  `},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.mp4':'empty','.svg':'empty','.woff':'empty','.woff2':'empty'},plugins:[{name:'isolated-browser-display',setup(build){
    build.onLoad({filter:/ui-browser-live\.tsx$/},()=>({contents:`import React,{useEffect}from'react';export function LiveBrowser({browserId}){useEffect(()=>{window.mounts.push(browserId);window.displayEvents.push({browserId,phase:'mount',at:performance.now()});return()=>{window.unmounts.push(browserId);window.displayEvents.push({browserId,phase:'unmount',at:performance.now()});}},[browserId]);return <div data-fixture-native={browserId}>{browserId}</div>}`,loader:'tsx',resolveDir:process.cwd()}));
    build.onLoad({filter:/ui-terminal\.tsx$/},()=>({contents:"export function TerminalPane(){return null}",loader:'tsx',resolveDir:process.cwd()}));
  }}]});
  const requests:Request[]=[],pending=new Map<string,(outcome:'ok'|'unknown'|'rejected')=>void>();
  const tabs:Record<string,any[]>={a:[],b:[]};
  const make=(id:string)=>({browser_id:id,active:true,status:'running',cleanup_pending:false,title:id,url:'http://localhost/'+id,service_id:'',source:'web',state:{presentation:'stream'}});
  tabs.a=Array.from({length:count},(_,index)=>make('A'+index));tabs.b=[make('B0')];
  let holdList=false;let releaseList:(()=>void)|undefined;
  const server=createServer(async(req,res)=>{
    if(req.url==='/app.js'||req.url==='/app.css'){res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':'text/css');res.end(result.outputFiles.find(file=>file.path.endsWith(req.url!.endsWith('.js')?'.js':'.css'))!.contents);return;}
    if(req.url==='/api/v1/rpc'){
      let body='';for await(const data of req)body+=data;const request=JSON.parse(body)as Request;requests.push(request);
      const respond=(data:unknown)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',ok:true,request_id:request.request_id,data}));};
      const scope=request.params.target?.id??'a';
      if(request.method==='task_browsers.list'){
        const value={tabs:structuredClone(tabs[scope]),services:[],service_ids:[],auto_open:false,web_enabled:true};
        if(holdList){holdList=false;releaseList=()=>respond(value);}else respond(value);return;
      }
      if(request.method==='task_browsers.close'){
        const id=request.params.browser_id;
        tabs[scope].find(tab=>tab.browser_id===id).cleanup_pending=true;
        pending.set(id,outcome=>{
          pending.delete(id);
          if(outcome==='ok'){Object.assign(tabs[scope].find(tab=>tab.browser_id===id),{active:false,status:'closed',state:null,cleanup_pending:false});respond({closed:true});}
          else{if(outcome==='rejected')tabs[scope].find(tab=>tab.browser_id===id).cleanup_pending=false;res.statusCode=outcome==='unknown'?503:409;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',ok:false,request_id:request.request_id,error:{code:outcome==='unknown'?'DISCONNECTED':'SCOPE_DENIED',message:'Fixture close '+outcome,outcome}}));}
        });return;
      }
      if(request.method==='task_browsers.open'){const tab=make(request.params.id);tabs[scope].push(tab);respond(tab);return;}
      res.statusCode=500;res.end('Unexpected fixture request '+request.method);return;
    }
    res.setHeader('Content-Type','text/html');res.end('<html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{for(const finish of [...pending.values()])finish('unknown');releaseList?.();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  const page=await browser.newPage({viewport:{width:1400,height:800}});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);await page.locator('[data-fixture-native="A0"]').waitFor();
  const until=async(check:()=>boolean)=>{const end=Date.now()+5000;while(!check()){if(Date.now()>end)throw Error('Fixture RPC did not arrive');await new Promise(resolve=>setTimeout(resolve,10));}};
  return{page,requests,pending,tabs,errors,until,hold:()=>{holdList=true;},held:()=>!!releaseList,release:()=>{const release=releaseList;releaseList=undefined;release?.();},closeCount:()=>requests.filter(r=>r.method==='task_browsers.close').length};
}

test('closing a native tab detaches immediately while other tabs and opening remain usable',{timeout:20000},async t=>{
  const f=await fixture(t);if(!f)return;const {page}=f;
  await page.getByRole('button',{name:'关闭 A0',exact:true}).click();
  await page.locator('[data-fixture-native="A1"]').waitFor();await f.until(()=>f.pending.has('A0'));
  assert.equal(await page.locator('[data-fixture-native="A0"]').count(),0);assert.ok((await page.evaluate(()=>(window as any).unmounts)).includes('A0'));
  assert.equal(await page.locator('[data-browser-close="A0"]').getAttribute('data-close-phase'),'pending');
  t.diagnostic(JSON.stringify(await page.evaluate(()=>({unmount_after_click_ms:(window as any).displayEvents.find((event:any)=>event.browserId==='A0'&&event.phase==='unmount').at-(window as any).closeClicks[0],next_mount_after_click_ms:(window as any).displayEvents.find((event:any)=>event.browserId==='A1'&&event.phase==='mount').at-(window as any).closeClicks[0],close_rpc_still_pending:(window as any).intentStore.get().some((intent:any)=>intent.method==='task_browsers.close')}))));
  await fs.mkdir('.scratch/browser-close-20261113',{recursive:true});await page.screenshot({path:'.scratch/browser-close-20261113/pending-next-tab.png'});
  assert.equal(await page.getByRole('button',{name:'新标签',exact:true}).isEnabled(),true);
  await page.getByRole('button',{name:'关闭 A1',exact:true}).click();await f.until(()=>f.pending.has('A1'));
  assert.equal(await page.locator('[data-fixture-native]').count(),0);assert.equal(f.closeCount(),2);
  await page.getByRole('textbox',{name:'网站地址',exact:true}).fill('example.test');await page.getByRole('button',{name:'打开网页',exact:true}).click();
  await page.locator('[data-fixture-native^="task-browser-"]').waitFor();const next=await page.locator('[data-fixture-native]').getAttribute('data-fixture-native');
  f.pending.get('A0')!('ok');f.pending.get('A1')!('ok');
  await page.waitForFunction(()=>!(window as any).intentStore.get().length);
  assert.equal(await page.locator('[data-fixture-native]').getAttribute('data-fixture-native'),next);assert.deepEqual(f.errors,[]);
});

test('a stale list arriving after successful close cannot remount the retired tab',{timeout:15000},async t=>{
  const f=await fixture(t);if(!f)return;f.hold();await f.until(f.held);
  await f.page.getByRole('button',{name:'关闭 A0',exact:true}).click();await f.until(()=>f.pending.has('A0'));
  f.pending.get('A0')!('ok');await f.page.waitForFunction(()=>!(window as any).intentStore.get().length);
  f.release();await f.page.waitForTimeout(100);
  assert.equal(await f.page.locator('[data-fixture-native="A0"]').count(),0);
  assert.equal(await f.page.locator('[data-fixture-native="A1"]').count(),1);assert.equal(f.closeCount(),1);
});

test('unknown close survives remount and reload, reconciles only by reading an explicit terminal state',{timeout:20000},async t=>{
  const f=await fixture(t);if(!f)return;
  await f.page.getByRole('button',{name:'关闭 A0',exact:true}).click();await f.until(()=>f.pending.has('A0'));f.pending.get('A0')!('unknown');
  await f.page.locator('[data-browser-close="A0"][data-close-phase="unknown"]').waitFor();
  await f.page.getByRole('button',{name:'Remount',exact:true}).click();await f.page.getByRole('button',{name:'Remount',exact:true}).click();
  await f.page.locator('[data-browser-close="A0"][data-close-phase="unknown"]').waitFor();assert.equal(await f.page.locator('[data-fixture-native="A0"]').count(),0);
  await f.page.reload();await f.page.locator('[data-browser-close="A0"][data-close-phase="unknown"]').waitFor();
  assert.equal(f.closeCount(),1);
  Object.assign(f.tabs.a[0],{active:false,status:'closed_after_restart',state:null,cleanup_pending:true});
  await f.page.getByRole('button',{name:'核对关闭状态',exact:true}).click();await f.page.waitForTimeout(100);
  assert.equal(await f.page.locator('[data-browser-close="A0"][data-close-phase="unknown"]').count(),1,'A terminal tab with unfinished cleanup cannot settle the close intent');
  f.tabs.a[0].cleanup_pending=false;
  await f.page.getByRole('button',{name:'核对关闭状态',exact:true}).click();
  await f.page.locator('[data-browser-close="A0"]').waitFor({state:'detached'});
  assert.equal(await f.page.evaluate(()=>(window as any).intentStore.get().length),0);assert.equal(f.closeCount(),1);
});

test('a rejected close restores its tab and a late result cannot switch another conversation',{timeout:15000},async t=>{
  const f=await fixture(t);if(!f)return;
  await f.page.getByRole('button',{name:'关闭 A0',exact:true}).click();await f.until(()=>f.pending.has('A0'));f.pending.get('A0')!('rejected');
  await f.page.locator('[data-browser-close="A0"][data-close-phase="failed"]').waitFor();assert.equal(await f.page.getByRole('tab',{name:'A0',exact:true}).count(),1);
  await f.page.getByRole('button',{name:'关闭 A0',exact:true}).click();await f.until(()=>f.pending.has('A0'));
  await f.page.getByRole('button',{name:'Switch chat',exact:true}).click();await f.page.locator('[data-fixture-native="B0"]').waitFor();
  f.pending.get('A0')!('ok');await f.page.waitForTimeout(100);
  assert.equal(await f.page.locator('[data-fixture-native="B0"]').count(),1);assert.equal(await f.page.locator('[data-browser-close="A0"]').count(),0);assert.equal(f.closeCount(),2);
});

test('pending display removal does not invent free browser capacity or close the whole panel',{timeout:15000},async t=>{
  const f=await fixture(t,8);if(!f)return;
  await f.page.getByRole('button',{name:'关闭 A0',exact:true}).click();await f.until(()=>f.pending.has('A0'));
  assert.equal(await f.page.getByRole('button',{name:'新标签',exact:true}).isDisabled(),true);
  assert.equal(await f.page.getByRole('button',{name:'关闭 A1',exact:true}).isEnabled(),true);
  await f.page.getByRole('button',{name:'收起工具栏',exact:true}).click();assert.equal(await f.page.locator('[data-fixture-native]').count(),0);
  assert.equal(f.closeCount(),1,'Collapsing the panel must not close the remaining underlying pages');
});

const strip=(f:{page:any})=>f.page.evaluate(()=>{
  const row=document.querySelector('.task-browser-pills')!,view=row.getBoundingClientRect(),panel=document.querySelector('.task-browser-panel')!.getBoundingClientRect(),add=document.querySelector('.task-browser-add')!.getBoundingClientRect();
  return{scrollLeft:row.scrollLeft,hidden:row.scrollWidth-row.clientWidth,before:row.hasAttribute('data-more-before'),after:row.hasAttribute('data-more-after'),addInside:add.width>0&&add.right<=panel.right,
    tabs:[...row.querySelectorAll('.task-browser-pill')].map(tab=>{const box=tab.getBoundingClientRect(),label=tab.querySelector('.task-browser-tab-label')!,origin=tab.querySelector('.task-browser-tab-origin')?.getBoundingClientRect();
      return{width:box.width,label:label.clientWidth,cut:label.scrollWidth>label.clientWidth,inView:box.left>=view.left-1&&box.right<=view.right+1,origin:!!origin&&origin.bottom<=box.bottom};})};
});
const long='fix(workbench): prevent macOS chat scroll from bouncing back';

test('long titles share the row and never squeeze short titles away',{timeout:20000},async t=>{
  const f=await fixture(t,5);if(!f)return;const {page}=f;
  [long,long,long,'macOS','r'].forEach((title,index)=>{f.tabs.a[index].title=title;});
  await page.reload();await page.locator('[data-fixture-native="A0"]').waitFor();
  const crowded=await strip(f);t.diagnostic(JSON.stringify(crowded));
  await fs.mkdir('.scratch/browser-tab-strip',{recursive:true});await page.locator('.task-browser-panel').screenshot({path:'.scratch/browser-tab-strip/five.png'});
  for(const tab of crowded.tabs){assert.ok(tab.width>=103,'tab '+tab.width);assert.ok(!tab.cut||tab.label>=50,'label '+tab.label);}
  assert.equal(crowded.tabs[3].cut,false);assert.equal(crowded.tabs[4].cut,false);assert.equal(crowded.addInside,true);
  f.tabs.a.splice(2);Object.assign(f.tabs.a[1],{title:'Example',source:'local',preview:{kind:'terminal_local',node_label:'Local',original_port:5173,original_origin:'http://localhost:5173',forwarded:false}});
  await page.reload();await page.locator('[data-fixture-native="A0"]').waitFor();
  const roomy=await strip(f);
  assert.equal(roomy.hidden,0);assert.equal(roomy.before||roomy.after,false);assert.equal(roomy.tabs[1].cut,false);
  assert.ok(roomy.tabs[0].width>200&&roomy.tabs[0].width<=240,'a lone long title may use its full width: '+roomy.tabs[0].width);
  assert.equal(roomy.tabs[1].origin,true,'the origin shows when there is room');
  assert.ok(roomy.tabs[1].width<200,'a short title does not stretch: '+roomy.tabs[1].width);
  await page.locator('.task-browser-panel').screenshot({path:'.scratch/browser-tab-strip/two.png'});
  assert.deepEqual(f.errors,[]);
});

test('tabs that no longer fit scroll, and the selected one is brought into view',{timeout:20000},async t=>{
  const f=await fixture(t,8);if(!f)return;const {page}=f;
  f.tabs.a.forEach((tab,index)=>{tab.title=index%2?'Page '+index:long;});
  Object.assign(f.tabs.a[2],{source:'local',preview:{kind:'terminal_local',node_label:'Local',original_port:5173,original_origin:'http://localhost:5173',forwarded:false}});
  await page.reload();await page.locator('[data-fixture-native="A0"]').waitFor();
  const start=await strip(f);t.diagnostic(JSON.stringify(start));
  assert.ok(start.hidden>0);assert.equal(start.before,false);assert.equal(start.after,true);assert.equal(start.addInside,true);assert.equal(start.tabs[7].inView,false);
  for(const tab of start.tabs)assert.ok(!tab.cut||tab.label>=50,'label '+tab.label);
  assert.equal(start.tabs[2].origin,false,'the origin gives way to the title in a narrow tab');
  await page.locator('.task-browser-pills').hover();await page.mouse.wheel(0,60);
  await page.waitForFunction(()=>document.querySelector('.task-browser-pills')!.scrollLeft>0);
  assert.equal((await strip(f)).before,true);
  await page.locator('.task-browser-panel').screenshot({path:'.scratch/browser-tab-strip/eight-middle.png'});
  await page.getByRole('tab',{selected:true}).focus();await page.keyboard.press('ArrowLeft');
  await page.locator('[data-fixture-native="A7"]').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.task-browser-pills')!.hasAttribute('data-more-after'));
  const end=await strip(f);assert.equal(end.tabs[7].inView,true);assert.equal(end.before,true);assert.equal(end.after,false);
  await page.locator('.task-browser-panel').screenshot({path:'.scratch/browser-tab-strip/eight-end.png'});
  assert.deepEqual(f.errors,[]);
});

test('closing the last active browser tab automatically collapses the tools sidebar',{timeout:15000},async t=>{
  const f=await fixture(t,1);if(!f)return;
  assert.equal(await f.page.locator('.task-browser-workspace').getAttribute('data-open'),'true');
  await f.page.getByRole('button',{name:'关闭 A0',exact:true}).click();await f.until(()=>f.pending.has('A0'));
  f.pending.get('A0')!('ok');
  await f.page.waitForFunction(()=>document.querySelector('.task-browser-workspace')?.getAttribute('data-open')==='false');
  assert.equal(await f.page.locator('[data-fixture-native]').count(),0);
  assert.deepEqual(f.errors,[]);
});
