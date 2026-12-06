import {z} from 'zod';
import {CrossnodeError} from '../../contracts/src/error.ts';
import type {CodexPermissionSelection} from '../../contracts/src/codex-permission-profiles.ts';
import {nativeControlsSchema,type NativeControls} from './native-controls.ts';

const approvalSchema=z.union([
  z.enum(['untrusted','on-request','never']),
  z.object({granular:z.object({
    sandbox_approval:z.boolean(),rules:z.boolean(),mcp_elicitations:z.boolean(),
    request_permissions:z.boolean().default(false),skill_approval:z.boolean().default(false),
  }).passthrough()}).passthrough(),
]);
export type CodexApprovalPolicy=z.infer<typeof approvalSchema>;
const sandboxSchema=z.discriminatedUnion('type',[
  z.object({type:z.literal('readOnly'),networkAccess:z.boolean().default(false)}).passthrough(),
  z.object({type:z.literal('workspaceWrite'),writableRoots:z.array(z.string()).default([]),
    networkAccess:z.boolean().default(false),excludeTmpdirEnvVar:z.boolean().default(false),excludeSlashTmp:z.boolean().default(false)}).passthrough(),
  z.object({type:z.literal('dangerFullAccess')}).passthrough(),
  z.object({type:z.literal('externalSandbox'),networkAccess:z.enum(['enabled','restricted']).default('restricted')}).passthrough(),
]);
export type CodexSandboxPolicy=z.infer<typeof sandboxSchema>;
const activeProfileSchema=z.object({id:z.string().min(1),extends:z.string().nullable().optional()});
type SandboxMode='read-only'|'workspace-write'|'danger-full-access'|'external-sandbox';
export interface CodexPermissionConfirmation {
  sandbox:SandboxMode;
  sandboxPolicy:CodexSandboxPolicy;
  approvalPolicy:CodexApprovalPolicy;
  activePermissionProfile:{id:string;extends?:string|null}|null;
}
export interface CodexPermissionPlan {
  kind:'legacy'|'profile'|'default';
  selection?:CodexPermissionSelection;
  profileId?:string;
  sandbox?:SandboxMode;
  sandboxPolicy?:CodexSandboxPolicy|{type:'workspaceWrite'}|{type:'readOnly'};
  approvalPolicy?:CodexApprovalPolicy;
  /** A native default receipt carries the full effective legacy policy. */
  exactSandbox?:boolean;
}
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const stable=(value:unknown):unknown=>Array.isArray(value)?value.map(stable):record(value)
  ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
const same=(a:unknown,b:unknown)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
function failure(message:string):never{throw new CrossnodeError('NATIVE_PERMISSION_REJECTED',message);}
const modeFor=(policy:CodexSandboxPolicy):SandboxMode=>({readOnly:'read-only',workspaceWrite:'workspace-write',dangerFullAccess:'danger-full-access',externalSandbox:'external-sandbox'} as const)[policy.type];
function policyFromReceipt(receipt:Record<string,unknown>):CodexSandboxPolicy {
  const raw=receipt.sandboxPolicy??receipt.sandbox;
  const normalized=typeof raw==='string'?{
    'read-only':{type:'readOnly'},'workspace-write':{type:'workspaceWrite'},'danger-full-access':{type:'dangerFullAccess'},
  }[raw]:raw;
  const parsed=sandboxSchema.safeParse(normalized);
  if(!parsed.success)failure('Codex did not return a recognized native permission policy.');
  return parsed.data;
}

/** Retains the original legacy shape for callers and older stored controls. */
export function codexNativePermissions(controls?:NativeControls,mode:'default'|'plan'='default') {
  if(controls?.provider&&controls.provider!=='codex')throw new Error('Native permission provider mismatch.');
  if(controls?.codex_permissions)throw new Error('Codex permission profiles require native profile selection.');
  const requested=controls?.sandbox_mode??controls?.permission_mode??'read-only';
  if(!['read-only','workspace-write','danger-full-access'].includes(requested))throw new Error('Unsupported Codex sandbox mode.');
  if(controls?.permission_mode&&controls.sandbox_mode&&controls.permission_mode!==controls.sandbox_mode)
    throw new Error('Conflicting Codex sandbox modes.');
  const approvalPolicy=controls?.approval_policy??(requested==='danger-full-access'?'never':'untrusted');
  if(!['untrusted','on-request','never'].includes(approvalPolicy))throw new Error('Unsupported Codex approval policy.');
  const sandbox=mode==='plan'?'read-only':requested;
  return{sandbox,approvalPolicy:mode==='plan'?'never':approvalPolicy,sandboxPolicy:
    sandbox==='danger-full-access'?{type:'dangerFullAccess' as const}:sandbox==='workspace-write'?{type:'workspaceWrite' as const}:{type:'readOnly' as const}};
}

/** The public native profile controls Codex's node. Crossnode grant selection is
 * separate and is never inferred from a profile name or its inheritance. */
export function codexPermissionPlan(controls?:NativeControls,mode:'default'|'plan'='default',baseline?:CodexPermissionConfirmation):CodexPermissionPlan {
  const checked=nativeControlsSchema.parse(controls??{});
  if(checked.provider&&checked.provider!=='codex')failure('Native permission provider mismatch.');
  const selection=checked.codex_permissions;
  if(!selection) {
    const legacy=codexNativePermissions(checked,mode);
    return{kind:'legacy',sandbox:legacy.sandbox as SandboxMode,sandboxPolicy:legacy.sandboxPolicy,
      approvalPolicy:approvalSchema.parse(legacy.approvalPolicy)};
  }
  const approvalPolicy=checked.approval_policy===undefined?baseline?.approvalPolicy:approvalSchema.parse(checked.approval_policy);
  const approval=approvalPolicy===undefined?{}:{approvalPolicy};
  // Native plan mode retains the selected profile and its deny rules. Its
  // collaboration mode and Crossnode's read-only grant are handled separately.
  if(selection.mode==='profile')return{kind:'profile',selection,profileId:selection.id,...approval};
  if(!baseline)return{kind:'default',selection,...approval};
  return baseline.activePermissionProfile
    ?{kind:'profile',selection,profileId:baseline.activePermissionProfile.id,...approval}
    :{kind:'legacy',selection,sandbox:baseline.sandbox,sandboxPolicy:baseline.sandboxPolicy,exactSandbox:true,...approval};
}

export function codexPermissionThreadParams(plan:CodexPermissionPlan):Record<string,unknown> {
  const approval=plan.approvalPolicy===undefined?{}:{approvalPolicy:plan.approvalPolicy};
  if(plan.kind==='profile')return{permissions:plan.profileId,...approval};
  if(plan.kind==='default')return approval;
  if(plan.sandbox==='external-sandbox')failure('The native thread API cannot restore an external sandbox using legacy sandbox parameters.');
  return{sandbox:plan.sandbox,...approval};
}
export function codexPermissionTurnParams(plan:CodexPermissionPlan):Record<string,unknown> {
  const approval=plan.approvalPolicy===undefined?{}:{approvalPolicy:plan.approvalPolicy};
  if(plan.kind==='profile')return{permissions:plan.profileId,...approval};
  if(plan.kind==='default')failure('Read the current native default permissions before updating an existing thread.');
  return{sandboxPolicy:plan.sandboxPolicy,...approval};
}

export function confirmCodexPermissions(plan:CodexPermissionPlan,value:unknown):CodexPermissionConfirmation {
  if(!record(value))failure('Codex did not confirm native permissions.');
  const policy=policyFromReceipt(value),sandbox=modeFor(policy),approval=approvalSchema.safeParse(value.approvalPolicy);
  if(!approval.success)failure('Codex did not confirm its native approval policy.');
  const active=value.activePermissionProfile==null?null:activeProfileSchema.safeParse(value.activePermissionProfile);
  if(active!==null&&!active.success)failure('Codex returned an invalid active permission profile.');
  const profile=active===null?null:active.data;
  if(plan.kind==='profile'&&profile?.id!==plan.profileId)failure('Codex did not confirm the selected permission profile.');
  if(plan.kind==='legacy'&&(profile!==null||sandbox!==plan.sandbox))failure(`Codex did not confirm the selected legacy sandbox. Requested ${plan.sandbox}; received ${sandbox}${profile?' with profile '+profile.id:''}.`);
  if(plan.approvalPolicy!==undefined&&!same(approval.data,approvalSchema.parse(plan.approvalPolicy)))failure('Codex did not confirm the selected approval policy.');
  if(plan.exactSandbox&&!same(policy,sandboxSchema.parse(plan.sandboxPolicy)))failure('Codex did not confirm the native default permission policy.');
  return{sandbox,sandboxPolicy:policy,approvalPolicy:approval.data,activePermissionProfile:profile};
}
export function matchesCodexPermissions(plan:CodexPermissionPlan,confirmed:CodexPermissionConfirmation|undefined):boolean {
  if(!confirmed)return false;
  try{confirmCodexPermissions(plan,confirmed);return true;}catch{return false;}
}
export function confirmCodexNativePermissions(requested:ReturnType<typeof codexNativePermissions>,receipt:Record<string,unknown>) {
  const confirmed=confirmCodexPermissions({kind:'legacy',sandbox:requested.sandbox as SandboxMode,sandboxPolicy:requested.sandboxPolicy,
    approvalPolicy:approvalSchema.parse(requested.approvalPolicy)},receipt);
  return{sandbox:confirmed.sandbox,approvalPolicy:confirmed.approvalPolicy as string};
}

type Rpc=(method:string,params:Record<string,unknown>)=>Promise<unknown>;
/** Used only when selecting/resetting native defaults. A fresh ephemeral thread
 * lets Codex resolve trust, platform and managed defaults without a model turn.
 * Never use a resumed conversation as a default-settings probe. */
export async function readCodexPermissionDefault(rpc:Rpc,options:{cwd:string;model?:string;signal?:AbortSignal}):Promise<CodexPermissionConfirmation> {
  options.signal?.throwIfAborted();
  const work=(async()=>{
    let threadId:string|undefined;
    try{
      const value=await rpc('thread/start',{cwd:options.cwd,ephemeral:true,...(options.model?{model:options.model}:{})});
      if(record(value)&&record(value.thread)&&typeof value.thread.id==='string')threadId=value.thread.id;
      if(!threadId)failure('Codex returned no default-probe thread identity.');
      options.signal?.throwIfAborted();
      return confirmCodexPermissions({kind:'default'},value);
    }finally{
      if(threadId)await rpc('thread/unsubscribe',{threadId});
    }
  })();
  if(!options.signal)return work;
  const signal=options.signal;
  return new Promise((resolve,reject)=>{
    const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
    // Abandoning observation does not cancel cleanup of a late-created probe.
    void work.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},
      error=>{signal.removeEventListener('abort',abort);reject(error);});
  });
}
