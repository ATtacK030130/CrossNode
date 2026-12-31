import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import {testBrowser} from './helpers/browser.ts';
import {codexFastModePatch,codexPermissionOption,grokFastModePatch,nativePermissionPatch,selectedNativePermission,type NativeControlCapabilities} from '../packages/workbench/src/lib-native-controls.ts';

const capabilities:NativeControlCapabilities={provider:'codex',permissions:[
  {id:'read-only',label:'Read-only',description:'Read-only sandbox; escalation requests are denied',controls:{provider:'codex',permission_mode:'read-only',sandbox_mode:'read-only',approval_policy:'never'},legacy_mode:'read_only',available:true},
  {id:'full',label:'Full access',description:'No native file sandbox; no ordinary approval prompts',controls:{provider:'codex',permission_mode:'danger-full-access',sandbox_mode:'danger-full-access',approval_policy:'never'},legacy_mode:'full_access',available:true},
],functions:{plan:{supported:true,implementation:'native'},goal:{supported:true,implementation:'native'},compact:{supported:true,implementation:'native'}}};

test('profile/default UI patches retain the complete project authorization and plan selection',()=>{
  const previous={work_mode:'plan' as const,native_controls:capabilities.permissions[0].controls,
    authorization:{permission_mode:'read_only' as const,full_access_confirmed:false,modes:['read'],approval_tools:['changes_apply'],command_profiles:[],ttl_seconds:1200}};
  for(const choice of [{mode:'profile' as const,id:'not-a-scope-description'},{mode:'default' as const}]) {
    const patch=nativePermissionPatch(codexPermissionOption(choice,'full_access'),previous);
    assert.deepEqual({...previous.authorization,...patch.authorization},previous.authorization);assert.equal(patch.work_mode,'plan');
    const edited={...previous.authorization,ttl_seconds:2400};assert.deepEqual({...edited,...patch.authorization},edited,'A native profile patch cannot undo separately edited project tool settings');
    assert.equal(patch.native_controls.permission_mode,undefined);assert.equal(patch.native_controls.sandbox_mode,undefined);
    assert.equal(selectedNativePermission(capabilities,patch.native_controls)?.id,choice.mode==='default'?'codex-native-default':'codex-profile:'+choice.id);
  }
});

test('Codex Fast mode keeps the conversation permission controls and survives permission changes',()=>{
  const profile={provider:'codex' as const,codex_permissions:{mode:'profile' as const,id:':workspace'},approval_policy:'on-request'};
  assert.deepEqual(codexFastModePatch(profile,true),{...profile,fast_mode:true});
  assert.deepEqual(codexFastModePatch({...profile,fast_mode:true},null),profile,'Clearing Fast removes the field instead of sending false');
  const legacy=capabilities.permissions[0].controls;
  assert.deepEqual(codexFastModePatch(legacy,true),{...legacy,fast_mode:true});
  assert.deepEqual(codexFastModePatch(undefined,true,'auto'),{provider:'codex',permission_mode:'workspace-write',sandbox_mode:'workspace-write',approval_policy:'on-request',fast_mode:true});
  assert.equal(codexFastModePatch({provider:'claude',permission_mode:'default',fast_mode:true},true,'read_only').permission_mode,'read-only','Claude controls never leak into Codex');
  const previous={work_mode:'default' as const,native_controls:{...legacy,fast_mode:true},authorization:{permission_mode:'read_only' as const}};
  assert.equal(nativePermissionPatch(capabilities.permissions[1],previous).native_controls.fast_mode,true);
  assert.equal(nativePermissionPatch(codexPermissionOption({mode:'default'}),previous).native_controls.fast_mode,true);
  assert.equal(nativePermissionPatch(capabilities.permissions[1],{...previous,native_controls:legacy}).native_controls.fast_mode,undefined);
});

test('Grok Fast mode keeps the permission mode and survives permission changes',()=>{
  const saved={provider:'grok' as const,permission_mode:'auto'};
  assert.deepEqual(grokFastModePatch(saved,true),{...saved,fast_mode:true});
  assert.deepEqual(grokFastModePatch({...saved,fast_mode:true},null),saved);
  assert.deepEqual(grokFastModePatch(undefined,true),{provider:'grok',permission_mode:'default',fast_mode:true});
  assert.equal(grokFastModePatch({provider:'codex',permission_mode:'danger-full-access'},true,'read_only').permission_mode,'read_only','Codex controls never leak into Grok');
  const option=(permission_mode:string)=>({id:permission_mode,label:permission_mode,description:'',controls:{provider:'grok' as const,permission_mode},legacy_mode:'ask' as const,available:true});
  assert.equal(nativePermissionPatch(option('full_access'),{native_controls:{...saved,fast_mode:true}}).native_controls.fast_mode,true);
  assert.deepEqual(nativePermissionPatch(option('plan'),{native_controls:{...saved,fast_mode:true}}).native_controls,{...saved,fast_mode:true});
  assert.equal(nativePermissionPatch(option('auto'),{native_controls:{provider:'claude',permission_mode:'default',fast_mode:true}}).native_controls.fast_mode,undefined);
});

test('profile defaults offer Codex native configuration and named profiles beside the fixed presets',{timeout:30000},async t=>{
  const browser=await testBrowser(t);if(!browser)return;
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from'react';import{createRoot}from'react-dom/client';
    import{ProfileSessionDefaults}from${JSON.stringify(source+'/ui-profile-defaults.tsx')};
    import${JSON.stringify(source+'/styles.css')};import${JSON.stringify(source+'/styles-theme.css')};import${JSON.stringify(source+'/styles-extra.css')};
    const profile={id:'codex-member',provider:'codex',name:'Codex',node_id:'local',revision:1,archived_at:null,created_at:'2026-12-01T00:00:00Z',updated_at:'2026-12-01T00:00:00Z'};
    createRoot(document.getElementById('root')).render(<ProfileSessionDefaults profile={profile} onSaved={()=>{}}/>);`},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.svg':'empty','.mp4':'empty','.woff':'empty','.woff2':'empty','.json':'json','.lottie':'empty'}});
  let stored:string|null=null;const sets:any[]=[];
  const caps=()=>({...capabilities,default_permission_id:stored,
    default_controls:stored==='codex-native-default'?{provider:'codex',codex_permissions:{mode:'default'}}
      :stored?.startsWith('codex-profile:')?{provider:'codex',codex_permissions:{mode:'profile',id:stored.slice('codex-profile:'.length)}}
      :stored==='full'?capabilities.permissions[1].controls
      :{provider:'codex',permission_mode:'workspace-write',sandbox_mode:'workspace-write',approval_policy:'on-request'}});
  const server=createServer(async(req,res)=>{
    if(req.url==='/app.js'||req.url==='/app.css'){const ext=req.url.endsWith('.js')?'.js':'.css';res.setHeader('Content-Type',ext==='.js'?'text/javascript':'text/css');res.end(bundle.outputFiles.find(file=>file.path.endsWith(ext))!.contents);return;}
    if(req.url==='/api/v1/rpc'){
      let bytes='';for await(const chunk of req)bytes+=chunk;const request=JSON.parse(bytes);res.setHeader('Content-Type','application/json');
      const ok=(data:unknown)=>res.end(JSON.stringify({api_version:'1',request_id:request.request_id,ok:true,data}));
      if(request.method==='agent_profiles.controls'){ok(caps());return;}
      if(request.method==='agent_profiles.permission_default.set'){sets.push(request.params);stored=request.params.permission_id;ok({agent_profile_id:'codex-member',permission_id:stored});return;}
      res.end(JSON.stringify({api_version:'1',request_id:request.request_id,ok:false,error:{code:'NOT_FOUND',message:'Not part of this fixture.',outcome:'rejected'}}));return;
    }
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root" style="max-width:720px;margin:24px"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const page=await browser.newPage({viewport:{width:900,height:800}});page.setDefaultTimeout(6000);
  await page.goto('http://127.0.0.1:'+(server.address()as{port:number}).port);
  const trigger=page.locator('button[title^="默认权限："]');
  await trigger.click();
  await page.getByRole('menuitemradio',{name:/Read-only|只读/}).waitFor();
  assert.equal(await page.getByRole('menuitemradio',{name:/Full access|完全访问/}).count(),1,'Legacy presets stay available');
  await page.getByRole('menuitemradio',{name:/跟随原生配置/}).click();
  await page.waitForFunction(()=>document.querySelector('button[title^="默认权限："]')?.textContent?.includes('跟随原生配置'));
  assert.deepEqual(sets.at(-1),{agent_profile_id:'codex-member',permission_id:'codex-native-default'});
  await trigger.click();
  assert.equal(await page.getByRole('menuitemradio',{name:/跟随原生配置/}).getAttribute('aria-checked'),'true');
  await page.getByRole('menuitem',{name:'指定原生配置…'}).click();
  const input=page.getByLabel('配置 ID',{exact:true});
  await input.fill('bad id');assert.equal(await page.getByRole('button',{name:'保存',exact:true}).isDisabled(),true);
  await input.fill(':workspace');await page.getByRole('button',{name:'保存',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('button[title^="默认权限："]')?.textContent?.includes(':workspace'));
  assert.deepEqual(sets.at(-1),{agent_profile_id:'codex-member',permission_id:'codex-profile::workspace'});
  await trigger.click();
  assert.equal(await page.getByRole('menuitemradio',{name:/:workspace/}).getAttribute('aria-checked'),'true');
  let dialogs=0;
  page.on('dialog',dialog=>{dialogs+=1;void dialog.dismiss();});
  await page.getByRole('menuitemradio',{name:/Full access|完全访问/}).click();
  await page.waitForFunction(()=>document.querySelector('button[title^="默认权限："]')?.textContent?.includes('Full access'));
  assert.equal(dialogs,0,'Selecting full access as default must not open window.confirm');
  assert.deepEqual(sets.at(-1),{agent_profile_id:'codex-member',permission_id:'full'});
  assert.equal(sets.length,3);
});

async function fixture(t:TestContext,conversationId:string|null='chat'){
  const browser=await testBrowser(t);if(!browser)return;
  const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{NativePermissionPicker}from${JSON.stringify(source+'/ui-native-controls.tsx')};
    import{nativePermissionPatch}from${JSON.stringify(source+'/lib-native-controls.ts')};
    import${JSON.stringify(source+'/styles.css')};import${JSON.stringify(source+'/styles-theme.css')};import${JSON.stringify(source+'/styles-extra.css')};
    window.changes=[];
    function App(){const[value,setValue]=useState(${JSON.stringify(capabilities.permissions[0].controls)}),[receipt,setReceipt]=useState(),[chat,setChat]=useState(${JSON.stringify(conversationId)}),[running,setRunning]=useState(false);
      window.setReceipt=setReceipt;window.setValue=setValue;window.setChat=setChat;window.setRunning=setRunning;
      return <NativePermissionPicker compact capabilities={${JSON.stringify(capabilities)}} value={value} workMode="default" codexState={receipt}
        conversationId={chat} bridgePermission="read_only" disabled={running} running={running} onChange={option=>{const before={native_controls:value,work_mode:'default',authorization:{permission_mode:'read_only',modes:['read'],full_access_confirmed:false,ttl_seconds:1200}};const patch=nativePermissionPatch(option,before);window.changes.push({...patch,authorization:{...before.authorization,...patch.authorization}});setValue(option.controls);}}/>;
    }createRoot(document.getElementById('root')).render(<App/>);`},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'empty','.jpg':'empty','.webp':'empty','.svg':'empty','.mp4':'empty','.woff':'empty','.woff2':'empty'}});
  let unavailable=false,delayed=false;const pending:Array<()=>void>=[];const requests:any[]=[];
  const server=createServer(async(req,res)=>{
    if(req.url==='/app.js'||req.url==='/app.css'){const ext=req.url.endsWith('.js')?'.js':'.css';res.setHeader('Content-Type',ext==='.js'?'text/javascript':'text/css');res.end(bundle.outputFiles.find(file=>file.path.endsWith(ext))!.contents);return;}
    if(req.url==='/api/v1/rpc'){
      let bytes='';for await(const chunk of req)bytes+=chunk;const request=JSON.parse(bytes);requests.push(request);assert.equal(request.method,'conversations.mcp.status');
      const send=()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({api_version:'1',request_id:request.request_id,ok:true,data:{conversation_id:request.params.conversation_id,conversation_revision:1,session_id:'turn',native_session_id:'native',status:'available',reconnect_allowed:false,observed_at:new Date().toISOString(),servers:[],
        permission_profiles:unavailable?{status:'unavailable',profiles:[],reason:'NATIVE_PERMISSION_PROFILES_UNAVAILABLE'}:{status:'available',profiles:[{id:'research-lab',description:'Read project references and run the configured tools.',allowed:true},{id:'blocked-profile',description:'Managed selection disabled.',allowed:false}]}}}));};
      if(delayed)pending.push(send);else send();return;
    }
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>body{padding:180px 40px}</style><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{pending.splice(0).forEach(send=>send());server.closeAllConnections();server.close(()=>resolve());}));
  const page=await browser.newPage({viewport:{width:950,height:950}});page.setDefaultTimeout(6000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));t.after(()=>assert.deepEqual(errors,[]));
  const url='http://127.0.0.1:'+(server.address()as{port:number}).port;
  await page.goto(url);
  return {page,requests,open:()=>page.getByRole('button',{name:/^(Read-only|research-lab|跟随原生配置)/}).click(),unavailable:()=>unavailable=true,delay:()=>delayed=true,release:()=>{delayed=false;pending.splice(0).forEach(send=>send());}};
}

test('Codex profile menu reads only on open and keeps selection separate from the actual native receipt',{timeout:30000},async t=>{
  const f=await fixture(t);if(!f)return;
  assert.equal(f.requests.length,0);await f.open();await f.page.getByRole('menuitemradio',{name:/research-lab/}).waitFor();
  assert.equal(await f.page.getByRole('menuitemradio',{name:/blocked-profile/}).isDisabled(),true);
  await f.page.getByRole('menuitemradio',{name:/research-lab/}).click();
  const changes=await f.page.evaluate(()=>(window as any).changes);
  assert.equal(changes.length,1);assert.deepEqual(changes[0].native_controls,{provider:'codex',codex_permissions:{mode:'profile',id:'research-lab'}});
  assert.equal(changes[0].authorization.permission_mode,'read_only');assert.deepEqual(changes[0].authorization.modes,['read']);
  assert.equal(await f.page.getByText('确认启用',{exact:true}).count(),0);
  await f.open();await f.page.getByText('已选择，下轮由 Codex 确认生效。',{exact:true}).waitFor();
  await f.page.evaluate(()=>{(window as any).setReceipt({status:'confirmed',receipt:{selection:{provider:'codex',codex_permissions:{mode:'profile',id:'other'}},native_session_id:'native',active_permission_profile:{id:'other'},mode:'default'}});});
  assert.equal(await f.page.getByText('已选择，下轮由 Codex 确认生效。',{exact:true}).count(),1,'An old receipt cannot confirm a new selection');
  await f.page.evaluate(()=>{(window as any).setReceipt({status:'confirmed',receipt:{selection:{provider:'codex',codex_permissions:{mode:'profile',id:'research-lab'}},native_session_id:'native',active_permission_profile:{id:'research-lab'},mode:'default'}});});
  await f.page.getByText('上次原生确认：research-lab',{exact:true}).waitFor();
  await f.page.evaluate(()=>{(window as any).setReceipt({status:'confirmed',receipt:{selection:{provider:'codex',codex_permissions:{mode:'profile',id:'research-lab'}},native_session_id:'native',active_permission_profile:{id:'research-lab'},sandbox_mode:'workspace-write',approval_policy:'on-request',mode:'default'}});});
  await f.page.getByText('上次原生确认：research-lab · 工作区可写沙箱 · 按需审批',{exact:true}).waitFor();
  assert.equal(await f.page.locator('.native-permission-receipt[data-kind="sandbox"]').textContent(),' · 工作区可写沙箱');
  await f.page.evaluate(()=>{(window as any).setReceipt({status:'confirmed',receipt:{selection:{provider:'codex',codex_permissions:{mode:'profile',id:'research-lab'}},native_session_id:'native',active_permission_profile:{id:'research-lab'},sandbox_mode:'read-only',approval_policy:{granular:{sandbox_approval:true,rules:true,mcp_elicitations:false}},mode:'default'}});});
  await f.page.getByText('上次原生确认：research-lab · 只读沙箱 · 细粒度审批',{exact:true}).waitFor();
  if(process.env.CROSSNODE_UI_EVIDENCE){await fs.mkdir(process.env.CROSSNODE_UI_EVIDENCE,{recursive:true});await f.page.screenshot({path:path.join(process.env.CROSSNODE_UI_EVIDENCE,'codex-permission-profile.png')});}
  for(const theme of ['light','dark']){await f.page.setViewportSize({width:360,height:850});await f.page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);assert.equal(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
});

test('manual Codex profile works before a resident conversation exists and does not infer broad access',{timeout:30000},async t=>{
  const f=await fixture(t,null);if(!f)return;
  await f.open();await f.page.getByRole('menuitem',{name:'手动指定原生配置…',exact:true}).click();
  await f.page.getByLabel('配置 ID',{exact:true}).fill('custom project profile');
  assert.equal(await f.page.getByLabel('原生审批方式',{exact:true}).count(),0);
  assert.equal(await f.page.getByRole('combobox').count(),0);
  await f.page.getByRole('button',{name:'保存选择',exact:true}).click();
  const changes=await f.page.evaluate(()=>(window as any).changes);
  assert.equal(changes.length,1);assert.equal(changes[0].native_controls.codex_permissions.id,'custom project profile');assert.equal(changes[0].native_controls.approval_policy,undefined);
  assert.equal(changes[0].authorization.permission_mode,'read_only');assert.equal(changes[0].authorization.full_access_confirmed,false);assert.equal(f.requests.length,0);
});

test('manual Codex profile editing preserves the existing native policy without an approval editor',{timeout:30000},async t=>{
  const f=await fixture(t,null);if(!f)return;
  await f.page.evaluate(()=>{(window as any).setValue({provider:'codex',codex_permissions:{mode:'profile',id:'research-lab'},approval_policy:'on-request'});});
  await f.open();await f.page.getByRole('menuitem',{name:'手动指定原生配置…',exact:true}).click();
  assert.equal(await f.page.getByRole('combobox').count(),0);
  assert.equal(await f.page.getByLabel('配置 ID',{exact:true}).inputValue(),'research-lab');
  await f.page.getByLabel('配置 ID',{exact:true}).fill('updated-profile');
  await f.page.getByRole('button',{name:'保存选择',exact:true}).click();
  const changes=await f.page.evaluate(()=>(window as any).changes);
  assert.deepEqual(changes[0].native_controls,{provider:'codex',codex_permissions:{mode:'profile',id:'updated-profile'},approval_policy:'on-request'});
  assert.equal(changes[0].authorization.permission_mode,'read_only');assert.deepEqual(changes[0].authorization.modes,['read']);
  assert.equal(f.requests.length,0);
});

test('native default clears explicit native approval override and a loading catalog does not block it',{timeout:30000},async t=>{
  const f=await fixture(t);if(!f)return;f.delay();
  await f.page.evaluate(()=>{(window as any).setValue({provider:'codex',codex_permissions:{mode:'profile',id:'research-lab'},approval_policy:'never'});});
  await f.open();await f.page.getByRole('menuitemradio',{name:/跟随原生配置/}).click();f.release();
  const changes=await f.page.evaluate(()=>(window as any).changes);assert.deepEqual(changes[0].native_controls,{provider:'codex',codex_permissions:{mode:'default'}});assert.equal(changes[0].authorization.permission_mode,'read_only');
});

test('full-access selection applies immediately and a conversation change closes a draft native profile',{timeout:30000},async t=>{
  const f=await fixture(t);if(!f)return;await f.open();
  await f.page.getByRole('menuitemradio',{name:/Full access/}).click();
  const changes=await f.page.evaluate(()=>(window as any).changes);
  assert.equal(changes.length,1);assert.equal(changes[0].native_controls.sandbox_mode,'danger-full-access');
  assert.equal(await f.page.getByRole('menuitem',{name:'确认启用',exact:true}).count(),0);
  await f.page.getByRole('button',{name:/Full access/}).click();
  await f.page.getByRole('menuitem',{name:'手动指定原生配置…',exact:true}).click();await f.page.getByLabel('配置 ID',{exact:true}).fill('old-chat-profile');
  await f.page.evaluate(()=>(window as any).setChat('other-chat'));
  await f.page.getByRole('dialog').waitFor({state:'hidden'});assert.equal((await f.page.evaluate(()=>(window as any).changes)).length,1);
});

test('running turn disables native permission picker and closes open popover and manual dialog',{timeout:30000},async t=>{
  const f=await fixture(t);if(!f)return;
  const trigger=f.page.getByRole('button',{name:/^(Read-only|research-lab|跟随原生配置)/});
  await f.open();
  await f.page.getByRole('menuitem',{name:'手动指定原生配置…',exact:true}).click();
  await f.page.getByRole('dialog').waitFor();
  await f.page.evaluate(()=>(window as any).setRunning(true));
  await f.page.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await trigger.isDisabled(),true);
  assert.match(await trigger.getAttribute('title') ?? '',/回复进行中，停止后可更改|Reply in progress; stop to change/);
  await f.page.evaluate(()=>(window as any).setRunning(false));
  assert.equal(await trigger.isDisabled(),false);
});
