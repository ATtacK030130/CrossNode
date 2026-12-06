import { createHash } from 'node:crypto';
import { elicitationSchema, elicitationResponseSchema, type Elicitation, type ElicitationResponse } from '../../contracts/src/elicitation.ts';
import type { NativeAgentSource } from '../../contracts/src/native-subagents.ts';
import type { BridgeClient } from '../../mcp-bridge/src/client.ts';
import type { RegisterElicitationCompletion } from '../../contracts/src/elicitation-completion.ts';

export interface NativeElicitationRequest {
  request_id: string;
  elicitation: Elicitation;
  source?: NativeAgentSource;
  native_session_id?:string;
  onCompletion?:RegisterElicitationCompletion;
}
export interface NativeElicitationCompletion {
  operation_id:string;request_id:string;server_name:string;elicitation_id:string;native_session_id?:string;
}
export type NativeElicitationHandler = (request: NativeElicitationRequest, signal?: AbortSignal) => Promise<ElicitationResponse>;

/** Translate the native wire without coercing typed form values into chat answers. */
export function normalizeClaudeElicitation(request: Record<string, unknown>): Elicitation {
  const common = {
    mode: request.mode ?? 'form', server_name: request.mcp_server_name, message: request.message,
    ...(request.title === undefined ? {} : { title: request.title }),
    ...(request.display_name === undefined ? {} : { display_name: request.display_name }),
    ...(request.description === undefined ? {} : { description: request.description }),
  };
  return elicitationSchema.parse(common.mode === 'url'
    ? { ...common, url: request.url, elicitation_id: request.elicitation_id }
    : { ...common, requested_schema: request.requested_schema,
      ...(request.property_order === undefined ? {} : { property_order: request.property_order }) });
}

/** The existing grant-bound question operation owns persistence, waiting and cancellation. */
export function nativeElicitationBroker(bridge: BridgeClient, executionNode: string, signal: AbortSignal,
  completed?:(receipt:NativeElicitationCompletion)=>void, provider:'claude'|'codex' = 'claude'): NativeElicitationHandler {
  return async (request, requestSignal) => {
    const result = await bridge.call('agent_user_input', {
      idempotency_key: 'elicitation-' + createHash('sha256').update(request.request_id).digest('hex'),
      provider, native_tool: 'mcp_elicitation', execution_node: executionNode,
      questions: [], elicitation: request.elicitation,
      ...(request.source ? { source: request.source } : {}),
    }, { signal: requestSignal ? AbortSignal.any([signal, requestSignal]) : signal }) as {
      data?: { id?:string; status?: string; result?: { elicitation_response?: unknown } };
    };
    if (result.data?.status !== 'succeeded') return { action: 'cancel' };
    const response=elicitationResponseSchema.parse(result.data.result?.elicitation_response);
    const url=request.elicitation;
    if(response.action==='accept'&&url.mode==='url'&&result.data.id&&completed){
      const operationId=result.data.id;
      request.onCompletion?.(()=>completed({operation_id:operationId,request_id:request.request_id,
        server_name:url.server_name,elicitation_id:url.elicitation_id,
        ...(request.native_session_id?{native_session_id:request.native_session_id}:{})}));
    }
    return response;
  };
}
