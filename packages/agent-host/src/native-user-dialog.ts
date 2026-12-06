import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {BridgeClient} from '../../mcp-bridge/src/client.ts';
import type {NativeAgentSource} from '../../contracts/src/native-subagents.ts';

// The transport is public SDK API. This kind's shape is separately verified
// against the actual CLI, not inferred from the SDK's opaque `unknown` result.
export const CLAUDE_USER_DIALOG_KINDS = ['refusal_fallback_prompt'] as const;
const payloadSchema=z.object({
  originalModel:z.string().min(1),fallbackModel:z.string().min(1),
  apiRefusalCategory:z.string().nullable().optional(),guidanceText:z.string().optional(),
  retractedMessageUuids:z.array(z.string()).optional(),
});
const dialogSchema=z.object({dialog_kind:z.literal('refusal_fallback_prompt'),payload:payloadSchema});
const responseSchema=z.union([
  z.object({behavior:z.literal('completed'),result:z.enum(['retry_fallback','edit_prompt','cancelled'])}).strict(),
  z.object({behavior:z.literal('cancelled')}).strict(),
]);
export type NativeUserDialogResult=z.infer<typeof responseSchema>;
export interface NativeUserDialogRequest {
  request_id:string;dialog_kind:string;payload:unknown;
  source?:NativeAgentSource;native_session_id?:string;
}
export type NativeUserDialogHandler=(request:NativeUserDialogRequest,signal?:AbortSignal)=>Promise<NativeUserDialogResult>;
export const parseClaudeUserDialog=(request:{dialog_kind?:unknown;payload?:unknown})=>dialogSchema.parse(request);
export const validateNativeUserDialogResult=(value:unknown)=>responseSchema.parse(value);

/** Reuse the original grant's persisted question. A dialog choice is neither
 * a tool approval nor a new chat message. Only an explicit owner cancellation
 * can produce a cancelled answer; transport loss/revocation must not do so. */
export function nativeUserDialogBroker(bridge:BridgeClient,executionNode:string,signal:AbortSignal):NativeUserDialogHandler {
  return async(request,requestSignal)=>{
    const current=parseClaudeUserDialog(request),payload=current.payload;
    const labels={retry_fallback:`切换为 ${payload.fallbackModel} 并继续`,edit_prompt:'结束本次回复，修改提示后再试'};
    const combined=requestSignal?AbortSignal.any([signal,requestSignal]):signal;
    combined.throwIfAborted();
    const result=await bridge.call('agent_user_input',{
      idempotency_key:'dialog-'+createHash('sha256').update(request.request_id).digest('hex'),
      provider:'claude',native_tool:'claude_dialog:refusal_fallback_prompt',execution_node:executionNode,
      questions:[{id:'decision',header:'模型选择',
        question:`${payload.originalModel} 未能继续这次请求。你希望如何处理？`,
        detail:[payload.guidanceText,`切换后由 Claude 使用 ${payload.fallbackModel} 继续原会话，后续回复也会使用该模型；你可以在模型选择器中切回。`].filter(Boolean).join('\n'),
        options:[{label:labels.retry_fallback,description:'切换模型并继续当前请求，保留原会话。'},
          {label:labels.edit_prompt,description:'结束当前请求，之后由你明确编辑并重新发送。'}],
        multi_select:false,allow_custom:false,secret:false}],
      ...(request.source?{source:request.source}:{}),
    },{signal:combined}) as {data?:{status?:string;result?:{reason?:string;answers?:unknown}}};
    combined.throwIfAborted();
    if(result.data?.status==='cancelled'&&result.data.result?.reason==='user_cancelled')return{behavior:'cancelled'};
    if(result.data?.status!=='succeeded')throw Object.assign(new Error('The original dialog has no confirmed owner answer.'),{code:'DIALOG_ANSWER_UNCONFIRMED'});
    const answers=z.array(z.object({id:z.literal('decision'),selected:z.array(z.string()).length(1),custom:z.string().optional()})).length(1).parse(result.data.result?.answers);
    if(answers[0].custom)throw Object.assign(new Error('The dialog requires one of its original choices.'),{code:'INVALID_INPUT'});
    const selected=answers[0].selected[0];
    if(selected===labels.retry_fallback)return{behavior:'completed',result:'retry_fallback'};
    if(selected===labels.edit_prompt)return{behavior:'completed',result:'edit_prompt'};
    throw Object.assign(new Error('The answer does not match the original dialog.'),{code:'INVALID_INPUT'});
  };
}
