import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import { resolveLocalRunnerSpawn } from '../../platform/src/protected-runtime.ts';
import {z} from 'zod';
import {hasCrossnodePromptContext,normalizeNativeTitle} from './native-title.ts';

const label=z.string().min(1).max(320).refine(value=>!/[\x00-\x1f\x7f]/.test(value));
export const claudeAccountMetadataSchema=z.object({
  email:label.optional(),organization:label.optional(),subscriptionType:label.optional(),
  tokenSource:label.optional(),apiKeySource:label.optional(),
  apiProvider:z.enum(['firstParty','bedrock','vertex','foundry','anthropicAws','anthropicGoogleCloud','mantle','gateway']).optional(),
}).strict();
export type ClaudeAccountMetadata=z.infer<typeof claudeAccountMetadataSchema>;
export const claudeNativeMetadataSchema=z.object({native_session_id:z.string().min(1).max(200).nullable(),source:z.literal('resident_initialize'),account:claudeAccountMetadataSchema.optional(),title:z.object({value:z.string().min(1).max(200),source:z.enum(['user','provider'])}).strict().optional()}).strict();
export interface ClaudeNativeMetadata {
  native_session_id:string|null;
  source:'resident_initialize';
  account?:ClaudeAccountMetadata;
  title?:{value:string;source:'user'|'provider'};
}

/** Explicit public AccountInfo fields only. Never copy arbitrary initializer data. */
export function claudeAccountMetadata(value:unknown):ClaudeAccountMetadata|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  const source=value as Record<string,unknown>,result:Record<string,unknown>={};
  for(const [key,schema] of Object.entries(claudeAccountMetadataSchema.shape)){
    const parsed=schema.safeParse(source[key]);
    if(parsed.success&&parsed.data!==undefined)result[key]=parsed.data;
  }
  return Object.keys(result).length?result as ClaudeAccountMetadata:undefined;
}

/**
 * Locked @anthropic-ai/claude-agent-sdk 0.3.312 populates `info.customTitle`
 * from both `/rename` (`customTitle`) and Claude's generated `aiTitle`.
 * `info.summary` falls back to `lastPrompt` (raw latest turn prompt, including
 * Crossnode's injected turn context), `firstPrompt`, or `"Image"`/`"Document"`
 * ahead of any legacy summary, so only `customTitle` is a reliable title.
 */
export function claudeSessionTitle(info:unknown,sessionId:string):ClaudeNativeMetadata['title'] {
  if(!info||typeof info!=='object'||Array.isArray(info))return;
  const value=info as Record<string,unknown>;
  if(value.sessionId!==sessionId)return;
  if(hasCrossnodePromptContext(value.customTitle))return;
  const custom=normalizeNativeTitle(value.customTitle);
  if(custom)return {value:custom,source:'user'};
}

/** Run only the SDK's transcript-metadata reader, under this CLI's exact config
 * environment. No CLI, prompt or global process environment mutation occurs. */
export function readClaudeSessionTitle(sessionId:string,cwd:string,env:NodeJS.ProcessEnv,
  signal?:AbortSignal):Promise<ClaudeNativeMetadata['title']> {
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(sessionId)||signal?.aborted)
    return Promise.resolve(undefined);
  const helper=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'./claude-metadata-runner.ts':'./crossnode-claude-metadata.mjs',import.meta.url));
  const target=resolveLocalRunnerSpawn('crossnode-claude-metadata',[],helper);
  return new Promise(resolve=>{
    const child=spawn(target.executable,target.args,{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let output='',done=false;
    const finish=(title?:ClaudeNativeMetadata['title'])=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);resolve(title);};
    const cancel=()=>{child.kill();finish();};
    const timer=setTimeout(cancel,3000);timer.unref();
    signal?.addEventListener('abort',cancel,{once:true});
    child.stdout.setEncoding('utf8');child.stdout.on('data',bytes=>{output+=bytes;if(Buffer.byteLength(output)>8192)cancel();});
    child.stderr.resume();child.stdin.on('error',()=>{});
    child.once('error',()=>finish());child.once('close',code=>{
      if(code!==0)return finish();
      try{
        const value=JSON.parse(output);
        if(hasCrossnodePromptContext(value.title?.value))return finish();
        const title=normalizeNativeTitle(value.title?.value);
        finish(value.native_session_id===sessionId&&title&&['user','provider'].includes(value.title?.source)
          ? {value:title,source:value.title.source}:undefined);
      }catch{finish();}
    });
    if(signal?.aborted){cancel();return;}
    child.stdin.end(JSON.stringify({session_id:sessionId,cwd}));
  });
}
