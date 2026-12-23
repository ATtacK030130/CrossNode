import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
const now='2026-12-23T12:00:00.000Z';
const agent=(id:string,name:string,extra:Record<string,unknown>={})=>({id,name,provider:'claude',node_id:'local',revision:1,archived_at:null,
  model:id+'-model',executable:'C:/fixture/claude.exe',...extra});
const profiles=[agent('first','First Agent'),agent('second','Second Agent'),agent('other','Other Product',{provider:'codex'}),agent('remote','Remote Agent',{node_id:'node-b'})];
const session={id:'session-original',project_id:'project',node_id:'local',grant_id:'grant-original',provider:'claude',status:'succeeded',created_at:now,updated_at:now,
  native_session_id:'native-original',result:null,extensions:null,attachments:[],next_options:{revision:2,options:{model:'picked-for-first'}},
  agent_profile:{profile_id:'first',profile_revision:1,name:'First Agent',provider:'claude',node_id:'local',model:'first-model',runtime:{}}};

test('continuing a session can switch to another profile of the same Agent and node, starting from its own model',{timeout:40000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const result=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from'react';import{createRoot}from'react-dom/client';
    import{NewSessionDialog}from${JSON.stringify(source+'/sessions/SessionDialogs.tsx')};
    import{setLocale}from${JSON.stringify(source+'/lib-i18n.ts')};setLocale('zh-CN');
    const project={id:'project',name:'Fixture',node_id:'local',root:'C:/fixture',open:true};
    createRoot(document.getElementById('root')).render(<NewSessionDialog project={project} resume={${JSON.stringify(session)}} onClose={()=>{}} onCreated={value=>window.created=value}/>);
  `},plugins:[{name:'model-options',setup(b){
    b.onResolve({filter:/ui-model-options\.tsx$/},()=>({path:'model-options',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const ModelOptions=({model})=><output data-testid="model">{model}</output>;export const effortName=id=>id;export const useModelCatalog=()=>({loading:false,reload(){}});',loader:'jsx',resolveDir:process.cwd()}));
  }}],bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',
    loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.svg':'empty','.mp4':'empty','.woff':'empty','.woff2':'empty'}});
  const requests:Array<{method:string;params:any}>=[];
  const server=createServer(async(req,res)=>{
    if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(result.outputFiles.find(file=>file.path.endsWith('.js'))!.contents);return;}
    if(req.url==='/api/v1/rpc'){
      let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body);requests.push(request);let data:any=[];
      if(request.method==='agent_profiles.list')data=profiles;
      if(request.method==='extensions.preview')data={blocking_issues:[],snapshot:{extensions:[]},effective_hash:'sha256:'+'e'.repeat(64)};
      if(request.method==='grants.issue')data={id:'grant-new',expires_at:now};
      if(request.method==='sessions.create')data={...session,id:request.params.id,status:'accepted'};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',request_id:request.request_id,ok:true,data}));return;
    }
    res.setHeader('Content-Type','text/html');res.end('<div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const page=await browser.newPage({viewport:{width:1280,height:1100}});page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
  const card=(name:RegExp)=>page.getByRole('button',{name});
  await card(/First Agent/).waitFor();
  const model=page.getByTestId('model');
  assert.equal(await model.innerText(),'picked-for-first');
  assert.equal(await card(/Other Product/).isDisabled(),true);
  assert.equal(await card(/Remote Agent/).isDisabled(),true);

  await card(/Second Agent/).click();
  assert.equal(await card(/Second Agent/).getAttribute('aria-pressed'),'true');
  assert.equal(await model.innerText(),'second-model');
  await page.getByLabel(/^要它做什么/).fill('Synthetic task without a real model call');
  for(let step=0;step<3;step++)await page.getByRole('button',{name:'下一步',exact:true}).click();
  await page.getByRole('button',{name:'启动会话',exact:true}).click();
  await page.waitForFunction(()=>!!(window as any).created);
  const sent=requests.find(request=>request.method==='sessions.create')!.params;
  assert.equal(sent.agent_profile_id,'second');
  assert.equal(sent.resume_from,session.id);
  assert.equal(sent.runtime_options,undefined,'the previous profile\'s model choice is not carried over');
});
