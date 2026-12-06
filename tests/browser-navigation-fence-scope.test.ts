import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';
import type {ToolName} from '../packages/contracts/src/index.ts';
import {BROWSER_CLEANUP_UNCONFIRMED} from '../packages/contracts/src/browser-recovery.ts';

async function fixture(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-navigation-fence-'));
  const f=await createFixture(path.join(directory,'project'));f.config.grants[0].permission_mode='full_access';
  const host=await Host.open(f.config),backend=new Backend(host,{connectionServiceDirectory:path.join(directory,'service')});
  backend.teamService.scheduler.ports.availableSlots=()=>0;backend.teamService.scheduler.tick=async()=>{};
  t.after(async()=>{await backend.close();await host.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const call=async(tool:ToolName,args:Record<string,unknown>)=>(await host.invoke(f.token,{protocol_version:'0.1',tool,arguments:args}) as {data:any}).data;
  const browser=(id:string,overrides:Record<string,unknown>={})=>{
    const row={project_id:host.config.workspace.id,origin:'https://github.com',navigation_mode:'public_web',...overrides};
    backend.db.prepare('INSERT INTO browser_instances(id,project_id,origin,status,created_at,navigation_mode) VALUES(?,?,?,?,?,?)')
      .run(id,String(row.project_id),String(row.origin),'closed_after_restart',new Date().toISOString(),String(row.navigation_mode));
    backend.db.prepare(`INSERT INTO task_browser_tabs(browser_id,project_id,kind,target_id,service_id,request_hash,created_at)
      VALUES(?,?,'conversation','old-conversation','','fixture',?)`).run(id,String(row.project_id),new Date().toISOString());
  };
  const unknown=(id='old-operation',browserId='old-browser',tool='browser_navigate',url='https://github.com/farion1231/cc-switch')=>{
    const operation=host.store.create('old-grant',tool,id,{browser_id:browserId,url,idempotency_key:id}).operation;
    host.store.finish(operation.id,'running',null);host.store.recover();return host.store.localGet(operation.id);
  };
  return{...f,host,backend,call,browser,unknown};
}

test('an old restarted browser navigation preserves history without blocking subsequent browser operations or commands',async t=>{
  const f=await fixture(t);f.browser('old-browser');const old=f.unknown();
  assert.equal(old.status,'unknown');
  assert.equal(f.host.store.hasBlockingOperationsForCompact('old-grant'),false);
  const info=await f.call('workspace_info',{});
  assert.equal(info.recovery.blocked,false);assert.deepEqual(info.recovery.blocking_operations,[]);
  const calls:Array<{tool:string;args:Record<string,unknown>}>=[];
  f.host.scopedResourceTool=async(_grant,tool,args,before)=>{await before?.();calls.push({tool,args});return{ok:true};};
  const newPage=await f.call('browser_open',{url:'https://github.com/other/project',idempotency_key:'new-public-page'});
  assert.equal(newPage.status,'succeeded');assert.equal(calls.length,1);
  const sameURL=await f.call('browser_open',{url:'https://github.com/farion1231/cc-switch',idempotency_key:'same-url-new-key'});
  assert.equal(sameURL.status,'succeeded');assert.equal(calls.length,2);
  const otherBrowserSameURL=await f.call('browser_navigate',{browser_id:'another-browser',url:'https://github.com/farion1231/cc-switch',idempotency_key:'same-url-other-browser'});
  assert.equal(otherBrowserSameURL.status,'succeeded');assert.equal(calls.length,3);
  const sameBrowser=await f.call('browser_navigate',{browser_id:'old-browser',url:'https://github.com/another/project',idempotency_key:'same-browser-new-url'});
  assert.equal(sameBrowser.status,'succeeded');assert.equal(calls.length,4);
  const sameBrowserAction=await f.call('browser_action',{browser_id:'old-browser',action:'click',selector:'button',idempotency_key:'same-browser-click'});
  assert.equal(sameBrowserAction.status,'succeeded');assert.equal(calls.length,5);
  const command=await f.call('commands_start',{profile_id:'probe',idempotency_key:'read-project-probe'});
  assert.notEqual(command.status,'failed');
  for(let i=0;i<200&&['running','accepted'].includes(f.host.store.localGet(command.id).status);i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(f.host.store.localGet(command.id).status,'succeeded');
  const nodeCommand=await f.call('commands_exec',{executable:process.execPath,args:['-e','process.stdout.write("fixture-ok")'],idempotency_key:'node-command-after-old-navigation'});
  assert.notEqual(nodeCommand.status,'failed');
  assert.equal((await f.call('commands_status',{operation_id:nodeCommand.id,wait_ms:5000})).status,'succeeded');
  assert.deepEqual(f.host.store.localGet(old.id),old);assert.equal(f.host.store.reconciliation(old.id),null);
});

for(const condition of ['no-callback','foreign-project','service-mode','local-origin','registered-service','local-attachment','owner-preview','file-changes','cleanup-unconfirmed','malformed-result','different-error','browser-action'] as const){
  test('unknown browser navigation preserves unreconciled evidence without fencing for '+condition,async t=>{
    const f=await fixture(t);
    f.browser('old-browser',condition==='foreign-project'?{project_id:'another-project'}:condition==='service-mode'?{navigation_mode:'service'}:condition==='local-origin'?{origin:'http://127.0.0.1:3000'}:{});
    if(condition==='no-callback')f.host.store.publicBrowserNavigationScope=undefined;
    if(condition==='registered-service')f.backend.db.prepare("UPDATE task_browser_tabs SET service_id='registered' WHERE browser_id='old-browser'").run();
    if(condition==='local-attachment')f.backend.db.prepare("UPDATE task_browser_tabs SET local_origin='http://localhost:3000' WHERE browser_id='old-browser'").run();
    if(condition==='owner-preview')f.backend.db.prepare("UPDATE task_browser_tabs SET local_owner_authorized=1 WHERE browser_id='old-browser'").run();
    const old=f.unknown('original','old-browser',condition==='browser-action'?'browser_action':'browser_navigate');
    if(condition==='file-changes')f.host.store.db.prepare('INSERT INTO file_changes VALUES(?,?,?,?,?)').run(old.id,'x',null,'hash','prepared');
    if(condition==='cleanup-unconfirmed')f.host.store.finish(old.id,'unknown',{error:{code:'BROWSER_EFFECT_UNKNOWN',message:BROWSER_CLEANUP_UNCONFIRMED},files:[]});
    if(condition==='malformed-result')f.host.store.db.prepare("UPDATE operations SET result_json='{bad json' WHERE id=?").run(old.id);
    if(condition==='different-error')f.host.store.finish(old.id,'unknown',{error:{code:'TRANSPORT_UNKNOWN',message:'An unspecified effect is unknown.'},files:[]});
    const row=f.host.store.db.prepare('SELECT status,grant_id FROM operations WHERE id=?').get(old.id) as {status:string;grant_id:string};
    assert.equal(row.status,'unknown');assert.equal(row.grant_id,'old-grant');
    assert.equal(f.host.store.reconciliation(old.id),null);
    assert.equal(f.host.store.hasBlockingOperationsForCompact('old-grant'),false);
    assert.equal((await f.call('workspace_info',{})).recovery.blocked,false);
    f.host.scopedResourceTool=async(_grant,_tool,_args,before)=>{await before?.();return{ok:true};};
    const next=await f.call('browser_navigate',{browser_id:'old-browser',url:'https://github.com/another/project',idempotency_key:'after-'+condition});
    assert.equal(next.status,'succeeded');
  });
}

function filePreview(f:Awaited<ReturnType<typeof fixture>>,id:string,tab:Record<string,unknown>={},instance:Record<string,unknown>={}){
  const origin='http://127.0.0.1:65433';
  f.backend.db.prepare('INSERT INTO browser_instances(id,project_id,origin,status,created_at,navigation_mode) VALUES(?,?,?,?,?,?)')
    .run(id,f.host.config.workspace.id,String(instance.origin??origin),'running',new Date().toISOString(),String(instance.navigation_mode??'service'));
  f.backend.db.prepare(`INSERT INTO task_browser_tabs(browser_id,project_id,kind,target_id,service_id,request_hash,created_at,
    local_origin,local_operation_id,local_profile_id,local_owner_authorized,local_file_url) VALUES(?,?,'conversation','old-conversation',?,'fixture',?,?,?,?,?,?)`)
    .run(id,f.host.config.workspace.id,String(tab.service_id??''),new Date().toISOString(),origin,
      (tab.local_operation_id as string|undefined)??null,(tab.local_profile_id as string|undefined)??null,Number(tab.local_owner_authorized??0),
      tab.local_file_url===undefined?'file:///D:/project/out/index.html':tab.local_file_url as string|null);
}
const navigationUnknown=(f:Awaited<ReturnType<typeof fixture>>,browserId:string,url='http://127.0.0.1:65433/out/index.html?d=2')=>{
  const op=f.host.store.create('old-grant','browser_navigate','preview-'+browserId,{browser_id:browserId,url,idempotency_key:'preview-'+browserId}).operation;
  f.host.store.finish(op.id,'unknown',{error:{code:'BROWSER_EFFECT_UNKNOWN',message:'Navigation may have started. Inspect the current page before another attempt.'},files:[]});
  return op;
};

test('an uncertain navigation inside a project-file preview preserves evidence without fencing commands',async t=>{
  const f=await fixture(t);filePreview(f,'preview-browser');const op=navigationUnknown(f,'preview-browser');
  assert.equal(f.host.store.localGet(op.id).status,'unknown');
  assert.equal(f.host.store.hasBlockingOperationsForCompact('old-grant'),false);
  assert.equal((await f.call('workspace_info',{})).recovery.blocked,false);
  const nodeCommand=await f.call('commands_exec',{executable:process.execPath,args:['-e','process.stdout.write("ok")'],idempotency_key:'command-after-preview-navigation'});
  assert.notEqual(nodeCommand.status,'failed');
  assert.equal((await f.call('commands_status',{operation_id:nodeCommand.id,wait_ms:5000})).status,'succeeded');
  assert.equal(f.host.store.reconciliation(op.id),null);
});

for(const condition of ['dev-server','command-listener','owner-preview','registered-service','origin-mismatch','no-callback','file-changes'] as const){
  test('uncertain project-file preview navigation does not fence workspace for '+condition,async t=>{
    const f=await fixture(t);
    filePreview(f,'preview-browser',
      condition==='dev-server'?{local_file_url:null}:condition==='command-listener'?{local_operation_id:'op_dev',local_profile_id:'node-command'}
        :condition==='owner-preview'?{local_owner_authorized:1}:condition==='registered-service'?{service_id:'web'}:{},
      condition==='origin-mismatch'?{origin:'http://127.0.0.1:3000'}:{});
    if(condition==='no-callback')f.host.store.projectFilePreviewScope=undefined;
    const op=navigationUnknown(f,'preview-browser');
    if(condition==='file-changes')f.host.store.db.prepare('INSERT INTO file_changes VALUES(?,?,?,?,?)').run(op.id,'x',null,'hash','prepared');
    assert.equal(f.host.store.localGet(op.id).status,'unknown');
    assert.equal(f.host.store.reconciliation(op.id),null);
    assert.equal(f.host.store.hasBlockingOperationsForCompact('old-grant'),false);
    assert.equal((await f.call('workspace_info',{})).recovery.blocked,false);
    f.host.scopedResourceTool=async(_grant,_tool,_args,before)=>{await before?.();return{ok:true};};
    const next=await f.call('browser_navigate',{browser_id:'preview-browser',url:'http://127.0.0.1:65433/out/index.html?d=3',idempotency_key:'after-'+condition});
    assert.equal(next.status,'succeeded');
  });
}

test('new public navigation errors remain unreconciled without fencing even after tab metadata changes',async t=>{
  const f=await fixture(t);f.browser('old-browser');
  const op=f.host.store.create('old-grant','browser_navigate','navigation-error',{browser_id:'old-browser',url:'https://example.org/',idempotency_key:'navigation-error'}).operation;
  f.host.store.finish(op.id,'unknown',{error:{code:'BROWSER_EFFECT_UNKNOWN',message:'Navigation may have started.'},files:[]});
  assert.equal(f.host.store.localGet(op.id).status,'unknown');
  assert.equal((await f.call('workspace_info',{})).recovery.blocked,false);
  f.backend.db.prepare("UPDATE task_browser_tabs SET local_file_url='file:///project/page.html' WHERE browser_id='old-browser'").run();
  assert.equal((await f.call('workspace_info',{})).recovery.blocked,false);
  assert.equal(f.host.store.localGet(op.id).status,'unknown');
  assert.equal(f.host.store.reconciliation(op.id),null);
  f.host.scopedResourceTool=async(_grant,_tool,_args,before)=>{await before?.();return{ok:true};};
  assert.equal((await f.call('browser_navigate',{browser_id:'old-browser',url:'https://example.org/next',idempotency_key:'after-metadata-change'})).status,'succeeded');
});
