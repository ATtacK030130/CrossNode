import { nativeTitleEvent } from './native-title.ts';

/** Pi RPC adapter receipts and translated session updates. */
export function normalizePiEvent(native: Record<string, any>) {
  const params = native.params;
  if (native.crossnode?.replay === true) {
    return { kind: 'native.event' as const, native_type: 'pi.history_replay' };
  }
  if (native.method === 'crossnode/pi') {
    if (params?.event === 'session_started' && typeof params.sessionId === 'string') {
      return { kind: 'session.started' as const, native_session_id: params.sessionId };
    }
    if (params?.event === 'turn_finished') {
      return {
        kind: 'turn.finished' as const,
        native_session_id: params.sessionId ?? null,
        status:
          params.stopReason === 'end_turn' && params.status === 'completed'
            ? ('completed' as const)
            : params.stopReason === 'cancelled' && params.status === 'cancelled'
              ? ('cancelled' as const)
              : params.status === 'failed'
                ? ('failed' as const)
                : ('unverified' as const),
        ...(params.error && typeof params.error === 'object' ? { error: params.error } : {}),
      };
    }
    if (params?.event === 'interjection_accepted') {
      return { kind: 'native.event' as const, native_type: 'pi.interjection_accepted' };
    }
    if (params?.event === 'turn_started') {
      return { kind: 'native.event' as const, native_type: 'pi.turn_started' };
    }
    if (params?.event === 'turn_accepted') {
      return { kind: 'native.event' as const, native_type: 'pi.turn_accepted' };
    }
  }
  if (native.method === 'session/update' && typeof params?.sessionId === 'string') {
    const update = params.update;
    if (
      update?.sessionUpdate === 'agent_message_chunk' &&
      update.content?.type === 'text' &&
      typeof update.content.text === 'string'
    ) {
      return { kind: 'message.delta' as const, text: update.content.text };
    }
    if (
      update?.sessionUpdate === 'agent_thought_chunk' &&
      update.content?.type === 'text' &&
      typeof update.content.text === 'string'
    ) {
      return { kind: 'reasoning.delta' as const, text: update.content.text };
    }
    if (update?.sessionUpdate === 'session_info_update') {
      const title = nativeTitleEvent(update.title, params.sessionId, 'provider');
      if (title) return title;
    }
    if (update?.sessionUpdate === 'tool_call') {
      return {
        kind: 'tool.requested' as const,
        tool: (update.name ?? update.title ?? null) as string | null,
        tool_call_id: (update.toolCallId ?? null) as string | null,
      };
    }
    if (update?.sessionUpdate === 'tool_call_update') {
      return { kind: 'native.event' as const, native_type: 'pi.tool_call_update' };
    }
  }
  return { kind: 'native.event' as const, native_type: String(native.method ?? 'pi.event') };
}
