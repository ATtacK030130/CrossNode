import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  codexNativePermissions,confirmCodexNativePermissions,codexPermissionPlan,codexPermissionThreadParams,
  codexPermissionTurnParams,confirmCodexPermissions,matchesCodexPermissions,readCodexPermissionDefault,
} from '../packages/agent-host/src/codex-native-permissions.ts';
import {nativeControlsSchema,resolveNativeControls,nativeBridgePermission,nativeRequiresFullAccess,defaultNativeControls} from '../packages/agent-host/src/native-controls.ts';

const controls={provider:'codex' as const,codex_permissions:{mode:'profile' as const,id:'read-looking-name'}};
const receipt={thread:{id:'probe'},sandbox:{type:'workspaceWrite',writableRoots:['/owned/project'],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true},
  approvalPolicy:'on-request',activePermissionProfile:{id:'read-looking-name',extends:':workspace'}};
const baseline=()=>confirmCodexPermissions({kind:'default'},receipt);

test('Codex selection is additive, strict about mutually exclusive inputs and independent of existing project authority',()=>{
  assert.deepEqual(resolveNativeControls('codex',controls),controls);
  for(const input of [{...controls,sandbox_mode:'read-only'},{...controls,permission_mode:'read-only'},
    {...controls,provider:'claude'}, {...controls,codex_permissions:{mode:'profile',id:''}},
    {...controls,codex_permissions:{mode:'default',id:'ignored'}}])assert.equal(nativeControlsSchema.safeParse(input).success,false);
  assert.throws(()=>resolveNativeControls('dsh',{codex_permissions:{mode:'default'}}));
  for(const mode of ['ask','auto','read_only','full_access'] as const){
    assert.equal(nativeBridgePermission(controls,mode),mode);
    assert.equal(nativeBridgePermission({...controls,codex_permissions:{mode:'profile',id:':danger-full-access'}},mode),mode);
  }
  assert.equal(nativeRequiresFullAccess(controls),false,'Unknown names do not imply full node access');
  assert.equal(nativeBridgePermission(controls),'ask');
  assert.deepEqual(defaultNativeControls('codex','ask'),{provider:'codex',permission_mode:'workspace-write',sandbox_mode:'workspace-write',approval_policy:'untrusted'});
  assert.equal(nativeBridgePermission(defaultNativeControls('codex','full_access')),'full_access');
});
test('legacy permissions retain their former shapes and plan behavior',()=>{
  const old=codexNativePermissions({permission_mode:'workspace-write',approval_policy:'on-request'});
  assert.deepEqual(old,{sandbox:'workspace-write',approvalPolicy:'on-request',sandboxPolicy:{type:'workspaceWrite'}});
  assert.deepEqual(confirmCodexNativePermissions(old,{sandbox:{type:'workspaceWrite'},approvalPolicy:'on-request'}),{sandbox:'workspace-write',approvalPolicy:'on-request'});
  assert.equal(codexNativePermissions({permission_mode:'danger-full-access'},'plan').sandbox,'read-only');
  assert.throws(()=>codexNativePermissions(controls),/profile selection/);
  assert.throws(()=>confirmCodexNativePermissions(old,{...receipt,activePermissionProfile:{id:'pretend-legacy'}}),{code:'NATIVE_PERMISSION_REJECTED'});
});
test('explicit profile fields never include a legacy sandbox, including plan mode',()=>{
  const selected=codexPermissionPlan(controls,'plan',baseline());
  assert.equal(selected.profileId,'read-looking-name');
  assert.deepEqual(codexPermissionThreadParams(selected),{permissions:'read-looking-name',approvalPolicy:'on-request'});
  assert.deepEqual(codexPermissionTurnParams(selected),{permissions:'read-looking-name',approvalPolicy:'on-request'});
  assert.equal(confirmCodexPermissions(selected,receipt).activePermissionProfile?.id,'read-looking-name');
  assert.equal(matchesCodexPermissions(selected,baseline()),true);
  assert.throws(()=>confirmCodexPermissions(selected,{...receipt,activePermissionProfile:null}),{code:'NATIVE_PERMISSION_REJECTED'});
  assert.throws(()=>confirmCodexPermissions(selected,{...receipt,activePermissionProfile:{id:'other'}}),{code:'NATIVE_PERMISSION_REJECTED'});
  assert.throws(()=>confirmCodexPermissions(selected,{...receipt,approvalPolicy:'never'}),{code:'NATIVE_PERMISSION_REJECTED'});
});
test('fresh defaults omit selection while resetting an existing context requires an actual native baseline',()=>{
  const request={provider:'codex' as const,codex_permissions:{mode:'default' as const}};
  const fresh=codexPermissionPlan(request);
  assert.deepEqual(codexPermissionThreadParams(fresh),{});
  assert.throws(()=>codexPermissionTurnParams(fresh),/Read the current native default/);
  const actual=confirmCodexPermissions(fresh,receipt);
  const restored=codexPermissionPlan(request,'default',actual);
  assert.deepEqual(codexPermissionTurnParams(restored),{permissions:'read-looking-name',approvalPolicy:'on-request'});
  assert.notEqual(restored.profileId,':read-only','A read-looking name does not imply a built-in policy');
});
test('legacy native defaults preserve complete policy and granular approval settings when restoring',()=>{
  const approval={granular:{sandbox_approval:true,rules:true,mcp_elicitations:false,request_permissions:false,skill_approval:true}};
  const actual=confirmCodexPermissions({kind:'default'},{...receipt,approvalPolicy:approval,activePermissionProfile:null});
  const selected=codexPermissionPlan({provider:'codex',codex_permissions:{mode:'default'}},'default',actual);
  assert.deepEqual(codexPermissionThreadParams(selected),{sandbox:'workspace-write',approvalPolicy:approval});
  assert.deepEqual(codexPermissionTurnParams(selected),{sandboxPolicy:actual.sandboxPolicy,approvalPolicy:approval});
  assert.equal(confirmCodexPermissions(selected,{...receipt,approvalPolicy:approval,activePermissionProfile:null}).sandbox,'workspace-write');
  assert.throws(()=>confirmCodexPermissions(selected,{...receipt,approvalPolicy:approval,activePermissionProfile:null,sandbox:{type:'workspaceWrite'}}),{code:'NATIVE_PERMISSION_REJECTED'});
  assert.throws(()=>confirmCodexPermissions(selected,{...receipt,approvalPolicy:'never',activePermissionProfile:null}),{code:'NATIVE_PERMISSION_REJECTED'});
});
test('unrelated new native metadata is ignored without silently changing the confirmed policy',()=>{
  const value=confirmCodexPermissions(codexPermissionPlan(controls),{...receipt,activePermissionProfile:{...receipt.activePermissionProfile,description:'Future native annotation'}});
  assert.equal(value.activePermissionProfile?.id,'read-looking-name');
  assert.equal(matchesCodexPermissions(codexPermissionPlan({...controls,approval_policy:'never'}),value),false);
});
test('default probe uses only a fresh ephemeral thread and always unsubscribes before returning',async()=>{
  const calls:Array<{method:string;params:unknown}>=[];
  const result=await readCodexPermissionDefault(async(method,params)=>{calls.push({method,params});return method==='thread/start'?receipt:{status:'unsubscribed'};},{cwd:'/owned/project',model:'fixture'});
  assert.deepEqual(result,baseline());
  assert.deepEqual(calls,[{method:'thread/start',params:{cwd:'/owned/project',ephemeral:true,model:'fixture'}},{method:'thread/unsubscribe',params:{threadId:'probe'}}]);
});
test('invalid default receipts are unsubscribed; native denial is not replaced by broader legacy permissions',async()=>{
  const calls:string[]=[];
  await assert.rejects(readCodexPermissionDefault(async(method)=>{calls.push(method);return method==='thread/start'?{thread:{id:'broken'}}:{};},{cwd:'/owned'}),{code:'NATIVE_PERMISSION_REJECTED'});
  assert.deepEqual(calls,['thread/start','thread/unsubscribe']);
  calls.length=0;
  await assert.rejects(readCodexPermissionDefault(async method=>{calls.push(method);throw Object.assign(Error('Managed requirements rejected the selected policy'),{rpcCode:-32600});},{cwd:'/owned'}),/Managed requirements/);
  assert.deepEqual(calls,['thread/start']);
});
test('abandoning the default read returns promptly but still cleans up a late-created ephemeral thread',async()=>{
  const abort=new AbortController(),calls:string[]=[];let release!:(value:unknown)=>void;
  const waiting=readCodexPermissionDefault(async(method)=>{calls.push(method);return method==='thread/start'?new Promise(resolve=>{release=resolve;}):{};},{cwd:'/owned',signal:abort.signal});
  abort.abort(new Error('Owner stopped reading'));await assert.rejects(waiting,/Owner stopped reading/);
  release(receipt);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['thread/start','thread/unsubscribe']);
});
