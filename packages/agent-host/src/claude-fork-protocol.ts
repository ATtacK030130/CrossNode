/** Fixed IPC metadata only. Native transcript text and SDK exceptions must not
 * cross into runtime diagnostics. */
export const claudeForkStages = ['reading_history', 'locating_anchor', 'copying_history'] as const;
export type ClaudeForkStage = typeof claudeForkStages[number];
export const claudeForkReasons = [
  'history_read_failed', 'history_unavailable', 'anchor_not_found', 'anchor_ambiguous',
  'fork_copy_failed', 'invalid_result', 'helper_start_failed', 'helper_timeout',
] as const;
export type ClaudeForkReason = typeof claudeForkReasons[number];

/** Only forward stage transitions and increasing actual I/O counters renew the
 * deadline. Repeated stage messages or a timer-only heartbeat never do. */
export class ClaudeForkProgressClock {
  private stage=-1;
  private readBytes=0;
  private writtenBytes=0;
  advance(value:unknown){
    if(!value||typeof value!=='object')return false;
    const record=value as Record<string,unknown>,stage=claudeForkStages.indexOf(record.stage as ClaudeForkStage);
    if(stage<0||stage<this.stage)return false;
    let moved=stage>this.stage;this.stage=stage;
    if(stage===0&&Number.isSafeInteger(record.read_bytes)&&Number(record.read_bytes)>this.readBytes){this.readBytes=Number(record.read_bytes);moved=true;}
    if(stage===2&&Number.isSafeInteger(record.written_bytes)&&Number(record.written_bytes)>this.writtenBytes){this.writtenBytes=Number(record.written_bytes);moved=true;}
    return moved;
  }
}

export function claudeForkError(reason: ClaudeForkReason, stage?: ClaudeForkStage) {
  return Object.assign(new Error(reason === 'helper_timeout'
    ? 'Claude session fork did not finish before its deadline.' : 'Claude session fork could not be confirmed.'), {
    code: reason === 'helper_timeout' ? 'NATIVE_FORK_TIMEOUT' : 'NATIVE_FORK_UNAVAILABLE', reason,
    ...(stage ? {stage} : {}),
  });
}

export function parseClaudeForkOutput(output: string) {
  let stage: ClaudeForkStage | undefined;
  let result: {session_id?: unknown; empty?: unknown} | undefined;
  let reason: ClaudeForkReason | undefined;
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let record: any;
    try { record = JSON.parse(line); } catch { continue; }
    if (claudeForkStages.includes(record?.stage)) stage = record.stage;
    if (claudeForkReasons.includes(record?.error?.reason)) reason = record.error.reason;
    if (record && (Object.hasOwn(record, 'session_id') || Object.hasOwn(record, 'empty'))) result = record;
  }
  return {stage, result, reason};
}

export function claudeForkProcessFailure(error: {code?: unknown; killed?: boolean; signal?: unknown},
  output: string, elapsedMs: number, timeoutMs: number, aborted: boolean) {
  if (aborted || error.code === 'ABORT_ERR')
    return Object.assign(new Error('Claude session fork was cancelled before message submission.'), {code:'CANCELLED'});
  const {stage, reason} = parseClaudeForkOutput(output);
  if (error.killed && error.signal === 'SIGTERM' && elapsedMs >= timeoutMs && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
    return claudeForkError('helper_timeout', stage);
  return claudeForkError(reason ?? (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'invalid_result' : 'helper_start_failed'), stage);
}
