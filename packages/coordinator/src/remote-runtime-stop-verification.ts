import {setTimeout as delay} from 'node:timers/promises';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {readRuntimeStopDiagnostic, type RuntimeStopResult} from '../../contracts/src/runtime-stop-diagnostic.ts';

export const RETIREMENT_POLL_BACKOFF_MS = [100, 250, 500, 1000, 2000] as const;
export function retirementBackoffMs(attempt: number): number {
  const index = Math.min(Math.max(0, Math.trunc(attempt)), RETIREMENT_POLL_BACKOFF_MS.length - 1);
  return RETIREMENT_POLL_BACKOFF_MS[index]!;
}
export type VerifyRemoteRuntimeStop = (signal: AbortSignal) => Promise<RuntimeStopResult>;

export class RuntimeStopVerificationError extends CrossnodeError {
  readonly reason: string;
  readonly diagnostic;
  constructor(result?: RuntimeStopResult) {
    const reason = result?.reason;
    const diagnostic = readRuntimeStopDiagnostic(result?.diagnostic);
    const stillRunning = reason === 'RUNTIME_STILL_RUNNING' || reason === 'RUNTIME_HOME_IN_USE';
    const known = stillRunning || reason === 'REMOTE_PLATFORM_UNSUPPORTED' || reason === 'REMOTE_RUNTIME_UNCONFIRMED';
    const code = known ? reason : 'RUNTIME_TERMINATION_UNCONFIRMED';
    const message = stillRunning ? '旧云端运行仍在运行或占用运行目录。'
      : reason === 'REMOTE_PLATFORM_UNSUPPORTED' ? '云端平台不支持运行停止校验。'
      : '旧云端运行的关闭结果尚未确认，原归属记录保留。';
    const detail = diagnostic ? ' [' + diagnostic.stage + (diagnostic.errno ? ' ' + diagnostic.errno : '') + ']' : '';
    super('RUNTIME_TERMINATION_UNCONFIRMED', message + detail);
    this.reason = code;
    this.diagnostic = diagnostic;
  }
}

/** A deterministic denial gets one short recheck. A live process or an
 * inconclusive transport result is polled until the caller's deadline. */
export async function waitForRemoteRuntimeStop(verify: VerifyRemoteRuntimeStop, signal: AbortSignal, maxAttempts = Infinity): Promise<void> {
  let latest: RuntimeStopResult | undefined;
  let denial: RuntimeStopResult | undefined;
  for (let attempt = 0; attempt < maxAttempts && !signal.aborted; attempt++) {
    const result = await verify(signal);
    if (signal.aborted) break;
    if (result.stopped) return;
    latest = result;
    const diagnostic = readRuntimeStopDiagnostic(result.diagnostic);
    const permanent = result.reason === 'REMOTE_PLATFORM_UNSUPPORTED' ||
      result.reason === 'REMOTE_RUNTIME_UNCONFIRMED' &&
      (diagnostic?.errno === 'EACCES' || diagnostic?.errno === 'EPERM');
    if (permanent && denial) throw new RuntimeStopVerificationError(result);
    if (permanent) denial = result;
    if (attempt + 1 < maxAttempts)
      await delay(permanent ? RETIREMENT_POLL_BACKOFF_MS[0] : retirementBackoffMs(attempt), undefined, {signal})
        .catch(error => {if (!signal.aborted) throw error;});
  }
  throw new RuntimeStopVerificationError(latest ?? denial);
}
