import { nativeTitleEvent } from './native-title.ts';

/** ZCode app-server adapter receipts and translated ACP-shaped session updates. */
export function normalizeZcodeEvent(native: Record<string, any>) {
  const params = native.params;
  if (native.crossnode?.replay === true) {
    return { kind: 'native.event', native_type: 'zcode.history_replay' };
  }
  if (native.method === 'crossnode/zcode') {
    if (params?.event === 'session_started' && typeof params.sessionId === 'string') {
      return { kind: 'session.started', native_session_id: params.sessionId };
    }
    if (params?.event === 'turn_finished') {
      return {
        kind: 'turn.finished',
        native_session_id: params.sessionId ?? null,
        status:
          params.stopReason === 'end_turn' && params.status === 'completed'
            ? 'completed'
            : params.stopReason === 'cancelled' && params.status === 'cancelled'
              ? 'cancelled'
              : params.status === 'failed'
                ? 'failed'
                : 'unverified',
        ...(params.error && typeof params.error === 'object' ? { error: params.error } : {}),
      };
    }
    if (params?.event === 'interjection_accepted') {
      return { kind: 'native.event', native_type: 'zcode.interjection_accepted' };
    }
    if (params?.event === 'turn_started') {
      return { kind: 'native.event', native_type: 'zcode.turn_started' };
    }
  }
  if (native.method === 'session/update' && typeof params?.sessionId === 'string') {
    const update = params.update;
    if (
      update?.sessionUpdate === 'agent_message_chunk' &&
      update.content?.type === 'text' &&
      typeof update.content.text === 'string'
    ) {
      return { kind: 'message.delta', text: update.content.text };
    }
    if (
      update?.sessionUpdate === 'agent_thought_chunk' &&
      update.content?.type === 'text' &&
      typeof update.content.text === 'string'
    ) {
      return { kind: 'reasoning.delta', text: update.content.text };
    }
    if (update?.sessionUpdate === 'session_info_update') {
      const title = nativeTitleEvent(update.title, params.sessionId, 'provider');
      if (title) return title;
    }
    if (update?.sessionUpdate === 'tool_call') {
      return {
        kind: 'tool.requested',
        tool: update.name ?? update.title ?? null,
        tool_call_id: update.toolCallId ?? null,
      };
    }
    if (update?.sessionUpdate === 'tool_call_update') {
      return { kind: 'native.event', native_type: 'zcode.tool_call_update' };
    }
  }
  return { kind: 'native.event', native_type: native.method ?? 'zcode.response' };
}
