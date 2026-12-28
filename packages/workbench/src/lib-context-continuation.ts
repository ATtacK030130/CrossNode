import { t as tr } from './lib-i18n.ts';
import { errorPresentation } from './lib-failure-presentation.ts';
import type { Tone } from './lib-labels.ts';
import type { AssistantOutput } from '../../contracts/src/assistant-output.ts';

const NEW_CONTEXT_ERRORS = new Set([
  'CONVERSATION_CONTEXT_UNAVAILABLE',
  'CONVERSATION_RESULT_UNKNOWN',
  'EXTENSIONS_CHANGED',
  'NODE_CONFIG_CHANGED',
]);

const RECOVERY_FALLBACK_ERRORS = new Set([
  'SESSION_RECOVERY_PENDING',
  'SESSION_RECOVERY_REQUIRES_REVIEW',
]);

/** The CLI looked and found no such session. Restoring its files can still bring it back, so retrying stays possible. */
const MISSING_SESSION_ERRORS = new Set(['NATIVE_SESSION_NOT_FOUND', 'SESSION_UNAVAILABLE']);

/** The session exists, but the current account or provider cannot read its encrypted content. Another sign-in may. */
export const isUnreadableContextError = (code?: string) => code === 'NATIVE_CONTEXT_UNREADABLE';

/** A rejected compatibility check says nothing about whether the old native context still exists. */
export const requiresNewContextForError = (code?: string) => !!code && NEW_CONTEXT_ERRORS.has(code);

/** Recovery rejections still allow retrying the same context, while offering a manual new-context opt-in. */
export const isRecoveryFallbackError = (code?: string) => !!code && RECOVERY_FALLBACK_ERRORS.has(code);

/** Display-only ancestry must not dictate whether this conversation can continue. */
export function conversationContextError(conversationId: string, turn?: {
  conversation_id: string;
  error?: { code?: string } | null;
  session?: { result?: unknown } | null;
}) {
  if (!turn || turn.conversation_id !== conversationId) return undefined;
  if (turn.error?.code) return turn.error.code;
  const result = turn.session?.result;
  if (!result || typeof result !== 'object' || !('error' in result)) return undefined;
  const error = result.error;
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : undefined;
}

export function contextContinuationState({ status, unavailable, unavailableErrorCode, errorCode, latestErrorCode, nativeForkPending, contextRecovery, recoveryBlockedCode }: {
  status: string;
  unavailable: boolean;
  unavailableErrorCode?: string;
  errorCode?: string;
  latestErrorCode?: string;
  nativeForkPending?: boolean;
  contextRecovery?: { available: boolean; reason?: string };
  recoveryBlockedCode?: string;
}): {
  needsNewContext: boolean;
  retryableConfiguration: boolean;
  recoveryFallback?: boolean;
} {
  const retryableForkError = (code?: string) => nativeForkPending && code === 'CONVERSATION_CONTEXT_UNAVAILABLE';
  const preserved = contextRecovery?.available || contextRecovery?.reason === 'uncertain_input' ||
    contextRecovery?.reason === 'later_turn_succeeded';
  const recoverable = (code?: string) => preserved && code === 'CONVERSATION_RESULT_UNKNOWN';
  const needsNewContext = (status === 'unknown' && !preserved) ||
    (unavailable && !retryableForkError(unavailableErrorCode) && !recoverable(unavailableErrorCode)) ||
    (requiresNewContextForError(errorCode) && !retryableForkError(errorCode) && !recoverable(errorCode)) ||
    (requiresNewContextForError(latestErrorCode) && !retryableForkError(latestErrorCode) && !recoverable(latestErrorCode));
  const recoveryFallback = !needsNewContext &&
    (isRecoveryFallbackError(errorCode) || isRecoveryFallbackError(recoveryBlockedCode) ||
      isUnreadableContextError(latestErrorCode) ||
      (!!latestErrorCode && MISSING_SESSION_ERRORS.has(latestErrorCode)));
  return {
    needsNewContext,
    retryableConfiguration: !needsNewContext &&
      (errorCode === 'AGENT_PROFILE_CHANGED' || latestErrorCode === 'AGENT_PROFILE_CHANGED'),
    ...(recoveryFallback ? { recoveryFallback: true } : {}),
  };
}

export type ContinuationKind = 'interrupted' | 'interrupted_unconfirmed' | 'uncertain_input' |
  'recovery_failed' | 'unreadable' | 'configuration' | 'unavailable';

/** Why an interrupted chat that can still resume was cut, from the reason the Host attached. */
export const interruptionKind = (reason?: string): ContinuationKind =>
  reason === 'uncertain_input' ? 'uncertain_input' : reason ? 'interrupted_unconfirmed' : 'interrupted';

/** The line says what to do next; what stays unconfirmed or untouched goes into the hint. */
export function continuationNotice(kind: ContinuationKind, selected: boolean): { text: string; hint?: string; tone: Tone } {
  if (selected) return { tone: 'muted',
    text: tr('下一条消息从新上下文开始，聊天记录会保留', 'Your next message starts a new context. Chat history is kept.') };
  switch (kind) {
    case 'interrupted': return { tone: 'unknown',
      text: tr('上一轮中断了，直接发消息就能接着聊', 'The last turn was interrupted. Send a message to carry on.'),
      hint: tr('不会自动重发上一条消息，也不会重做已执行的操作。', 'The last message is not resent and completed actions are not repeated.') };
    case 'interrupted_unconfirmed': return { tone: 'unknown',
      text: tr('上一轮中断了，上一条消息可能没送达，可以直接继续', 'The last turn was interrupted and your message may not have arrived. You can carry on.'),
      hint: tr('部分操作也可能没有完成。不会自动重发或重做。', 'Some actions may also be unfinished. Nothing is resent or repeated automatically.') };
    case 'uncertain_input': return { tone: 'unknown',
      text: tr('有条补充消息可能没送达，需要的话再发一次', 'A follow-up message may not have arrived. Send it again if needed.'),
      hint: tr('可以直接继续。没确认的消息不会自动重发。', 'You can carry on. The unconfirmed message is not resent automatically.') };
    case 'recovery_failed': return { tone: 'wait',
      text: tr('暂时接不上之前的上下文，可以再发一次试试', 'The previous context could not be resumed yet. Try sending again.') };
    case 'unreadable': return { tone: 'wait',
      text: tr('切回原来的账号或服务商，就能接着聊', 'Switch back to the original account or provider to carry on.'),
      hint: tr('原会话还在，只是当前账号或服务商读不了它的内容。', 'The session is still there, but the current account or provider cannot read it.') };
    case 'configuration': return { tone: 'wait',
      text: tr('Agent 配置已更新，先发一条试试能否接上', 'Agent settings changed. Send a message to see if the context resumes.') };
    case 'unavailable': return { tone: 'wait',
      text: tr('之前的上下文接不上了，聊天记录还在', 'The previous context cannot be resumed. Chat history is kept.') };
  }
}

/** Suppress only an empty synthetic interruption, never any text, image, or unknown execution. */
export function isEmptyPrelaunchConfigurationRejection(turn: {
  status: string;
  error?: { code: string } | null;
  session?: { result?: unknown } | null;
  assistant_text: string;
  assistant_output?: AssistantOutput;
}) {
  if (turn.status !== 'failed' ||
      (turn.error?.code !== 'AGENT_PROFILE_CHANGED' && turn.error?.code !== 'NATIVE_CONFIG_CHANGED')) return false;
  if (turn.session && (turn.session.result as { model_started?: boolean } | null)?.model_started !== false) return false;
  return !turn.assistant_text.trim() && !turn.assistant_output?.rebuilding &&
    !turn.assistant_output?.images?.length && !turn.assistant_output?.messages.some(message => message.text.trim());
}

export function configurationRejectionTitle(error: { code: string; message: string }) {
  if (error.code === 'NATIVE_CONFIG_CHANGED')
    return tr("原生配置已变化。请核对连接和工具设置，重新加载并保存成员档案后再发送。",
      "Native configuration changed. Review the connection and tools, reload and save the Agent profile, then send again.");
  if (error.code === 'AGENT_PROFILE_CHANGED' && error.message.startsWith('Resume requires the same effective Agent runtime configuration.'))
    return tr("Agent 配置已更新，本轮未能续接原上下文。", "Agent settings changed. This turn could not resume the previous context.");
  const failure = errorPresentation(error);
  return failure ? failure.label + '：' + failure.reason : error.message;
}
