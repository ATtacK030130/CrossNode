import { z } from 'zod';
import type { AgentProfile } from './profile.ts';
import { nativeAgentEnvironment } from './native-config.ts';
import { runtimeSettings } from './runtime-settings.ts';
import { resolveAgentExecutableUpdate } from './agent-executable-update.ts';
import { queryCodexNativeAccount } from './native-diagnostics.ts';

const label = z.string().min(1).max(320).refine(value => !/[\x00-\x1f\x7f]/.test(value));
export const codexAccountSchema = z.object({
  status:z.enum(['available','unauthenticated','unavailable','unsupported']),
  email:label.nullable(),subscription:label.nullable(),auth_method:label.nullable(),
  workspace_name:label.nullable(),requires_openai_auth:z.boolean().nullable(),
  observed_at:z.string().datetime().nullable(),checked_at:z.string().datetime(),
  stale:z.boolean(),reason:z.string().max(100).optional(),source:z.literal('codex_account_read'),
  scope_key:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
export type CodexAccount = z.infer<typeof codexAccountSchema>;

export function unavailableCodexAccount(reason:string):CodexAccount {
  return {status:'unavailable',email:null,subscription:null,auth_method:null,workspace_name:null,
    requires_openai_auth:null,observed_at:null,checked_at:new Date().toISOString(),stale:false,reason,source:'codex_account_read'};
}
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const display=(value:unknown)=>label.safeParse(value).success?value as string:null;

/** account/read describes the active provider; it is not proof of successful inference. */
export function projectCodexAccount(value:unknown):CodexAccount {
  if(!record(value)||typeof value.requiresOpenaiAuth!=='boolean')return unavailableCodexAccount('CODEX_ACCOUNT_STATUS_UNRECOGNIZED');
  const result=unavailableCodexAccount('');delete result.reason;
  result.requires_openai_auth=value.requiresOpenaiAuth;
  result.observed_at=result.checked_at;
  const account=record(value.account)?value.account:undefined;
  if(!value.requiresOpenaiAuth) {
    result.status='available';
    result.auth_method=account?.type==='amazonBedrock'||account?.type==='gcp'?account.type:'external_provider';
    return result;
  }
  if(value.account==null){result.status='unauthenticated';return result;}
  if(!account||!['chatgpt','chatgptAuthTokens','apiKey','amazonBedrock','gcp'].includes(String(account.type)))
    return unavailableCodexAccount('CODEX_ACCOUNT_STATUS_UNRECOGNIZED');
  const isChatGpt = account.type === 'chatgpt' || account.type === 'chatgptAuthTokens';
  result.status='available';result.auth_method=isChatGpt?'chatgpt':String(account.type);
  if(isChatGpt) {
    result.email=display(account.email);result.subscription=display(account.planType);result.workspace_name=display(account.workspaceName);
  }
  return result;
}

/** One resident RPC shared by concurrent metadata callers. The Host owns the
 * five-hour display cache; this reader never refreshes tokens or starts a CLI. */
export class CodexAccountReader {
  private generation=0;
  private value?:CodexAccount;
  private pending?:{generation:number;promise:Promise<CodexAccount>};
  private lifetime=new AbortController();
  private options:{rpc:(method:string,params:unknown)=>Promise<unknown>};
  constructor(options:CodexAccountReader['options']){this.options=options;}
  snapshot():CodexAccount|undefined{return this.value?structuredClone(this.value):undefined;}
  observe(message:unknown):boolean {
    if(!record(message)||message.method!=='account/updated'||this.lifetime.signal.aborted)return false;
    this.generation++;
    if(this.value)this.value={...this.value,status:'unavailable',stale:!!this.value.observed_at,reason:'ACCOUNT_LOGIN_CHANGED'};
    return true;
  }
  close(){this.lifetime.abort();this.generation++;this.pending=undefined;}
  async read(signal?:AbortSignal):Promise<CodexAccount> {
    if(this.lifetime.signal.aborted)return unavailableCodexAccount('ACCOUNT_RUNTIME_CLOSED');
    if(signal?.aborted)return unavailableCodexAccount('ACCOUNT_READ_CANCELLED');
    const generation=this.generation;
    if(!this.pending||this.pending.generation!==generation){
      const promise=Promise.resolve().then(()=>this.options.rpc('account/read',{refreshToken:false})).then(raw=>{
        if(this.lifetime.signal.aborted||generation!==this.generation)return unavailableCodexAccount('ACCOUNT_LOGIN_CHANGED');
        const result=projectCodexAccount(raw);
        if(result.status!=='unavailable')this.value=result;
        return result;
      }).catch(()=>unavailableCodexAccount('ACCOUNT_READ_FAILED'));
      const owned={generation,promise};this.pending=owned;
      void promise.finally(()=>{if(this.pending===owned)this.pending=undefined;});
    }
    const pending=this.pending.promise;
    const wait=signal?AbortSignal.any([signal,this.lifetime.signal]):this.lifetime.signal;
    return new Promise(resolve=>{
      const cancelled=()=>{wait.removeEventListener('abort',cancelled);resolve(unavailableCodexAccount(this.lifetime.signal.aborted?'ACCOUNT_RUNTIME_CLOSED':'ACCOUNT_READ_CANCELLED'));};
      wait.addEventListener('abort',cancelled,{once:true});
      if(wait.aborted){cancelled();return;}
      void pending.then(result=>{wait.removeEventListener('abort',cancelled);resolve(structuredClone(result));});
    });
  }
}

/** Fallback for a profile with no resident process. This read-only invocation
 * cannot start/resume a thread, send a prompt, or force token renewal. */
export async function readCodexAccount(profile:AgentProfile,signal?:AbortSignal):Promise<CodexAccount>{
  if(profile.provider!=='codex')return {...unavailableCodexAccount('PROVIDER_UNSUPPORTED'),status:'unsupported'};
  try {
    const environment=await nativeAgentEnvironment('codex',runtimeSettings(profile));
    const executable=await resolveAgentExecutableUpdate({provider:'codex',executable:profile.executable!,executable_args:profile.executable_args});
    return await queryCodexNativeAccount({executable:executable.executable,executableArgs:profile.executable_args,
      environment,nativeConfig:profile.native_config,signal},projectCodexAccount,unavailableCodexAccount);
  }catch{return unavailableCodexAccount('ACCOUNT_ENVIRONMENT_UNAVAILABLE');}
}
