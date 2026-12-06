import type { JobRecord, TeamChatItem } from '../../teams/src/contracts.ts';

type Notice = NonNullable<TeamChatItem['notice']>;
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

/** Fixed, evidence-based summaries only. Never copy provider output or credentials into a notice. */
export function teamChatNotice(job: Pick<JobRecord, 'status' | 'result'>): Notice | undefined {
  if (job.status === 'cancelled')
    return {kind:'stopped',code:'REPLY_STOPPED',message:'已停止回复。你可以继续发送消息。'};
  if (job.status === 'unknown')
    return {kind:'unknown',code:'RESULT_UNCONFIRMED',message:'本轮执行结果尚未确认，请先查看工作记录。'};
  if (job.status !== 'failed') return;
  const outer = object(job.result);
  const result = outer.session_result ? object(outer.session_result) : outer;
  const error = object(result.error);
  const final = object(result.final_event);
  const finalError = object(final.error);
  const code = typeof error.code === 'string' ? error.code :
    typeof finalError.code === 'string' ? finalError.code : '';
  const reason = typeof result.stop_reason === 'string' ? result.stop_reason : '';
  if (reason === 'timeout' || ['SESSION_TIMEOUT','TIMEOUT'].includes(code))
    return {kind:'timeout',code:'REPLY_TIMEOUT',message:'本次回复等待超时，可以继续发送消息。'};
  if (['SCOPE_DENIED','GRANT_REVOKED','GRANT_EXPIRED','AUTH_REQUIRED','AUTHENTICATION_FAILED'].includes(code))
    return {kind:'authorization',code,message:'本轮未能取得所需访问权限，请检查权限设置或登录状态。'};
  // stderr is diagnostic input, never display content. Only recognize definite transport failures.
  const diagnostic = typeof result.stderr === 'string' ? result.stderr.slice(0, 65536) : '';
  if (reason === 'disconnected' || code === 'NODE_DISCONNECTED' ||
      /failed to connect to websocket|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|os error 10054/i.test(diagnostic))
    return {kind:'connection',code:'AGENT_CONNECTION_INTERRUPTED',message:'与 Agent 的连接中断，本轮回复未完成。你可以继续发送消息。'};
  return {kind:'error',code:'REPLY_INCOMPLETE',message:'本轮回复未完成。你可以继续发送消息，或查看工作记录。'};
}
