import { createHash } from 'node:crypto';
import type { BridgeClient } from '../../mcp-bridge/src/client.ts';
import type { NativeProvider } from './native-controls.ts';
import type { NativeAgentSource } from '../../contracts/src/native-subagents.ts';
import { isNativeChecklistTool } from '../../contracts/src/plan.ts';

export interface NativeApprovalRequest {
  request_id: string;
  tool_name: string;
  input: unknown;
  requires_user_interaction?: boolean;
  source?: NativeAgentSource;
}
export type NativeApprovalDecision = {behavior:'allow';updatedInput?:unknown} | {behavior:'deny';message:string};
/** Native execution requests use the Host's current-grant decision. Questions
 * and explicit planning transitions remain on their own native channels. */
export function nativeApprovalBroker(bridge: BridgeClient, provider: NativeProvider, executionNode: string, signal: AbortSignal) {
  return async (request: NativeApprovalRequest, requestSignal?: AbortSignal): Promise<NativeApprovalDecision> => {
    if (request.tool_name === 'ExitPlanMode')
      return {behavior:'deny',message:'Present the finished plan in chat. The user can exit Plan in Crossnode; the next turn will restore their selected execution permissions.'};
    // The agent's own checklist: no file, command or network effect to authorize.
    if (isNativeChecklistTool(provider, request.tool_name)) return {behavior:'allow',updatedInput:request.input};
    if (request.requires_user_interaction || request.tool_name === 'AskUserQuestion')
      return {behavior:'deny',message:'This tool requires the structured user-question channel, not execution approval.'};
    const key = 'native-' + createHash('sha256').update(request.request_id).digest('hex');
    const result = await bridge.call('agent_native_approval',{
      idempotency_key:key,provider,native_tool:request.tool_name,input:request.input,execution_node:executionNode,
      ...(request.source ? {source:request.source} : {}),
    },{signal:requestSignal ? AbortSignal.any([signal,requestSignal]) : signal}) as {data?:{status?:string;result?:{decision?:string}}};
    return result?.data?.status==='succeeded' && result.data.result?.decision==='allow'
      ? {behavior:'allow',updatedInput:request.input}
      : {behavior:'deny',message:'Crossnode could not authorize this native operation under the current execution grant.'};
  };
}
