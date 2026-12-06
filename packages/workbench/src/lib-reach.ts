import type { ApiError } from './lib-api.ts';

/**
 * Why a read did not produce data. The three outcomes mean different things to the user:
 *   unreachable — no usable reply at all (network, proxy, service process gone)
 *   denied      — the service answered and refused (scope, auth); it is up
 *   failed      — the service answered with an error that is not a refusal
 * None of them may be rendered as "nothing exists".
 */
export type ReadFailure = 'unreachable' | 'denied' | 'failed';

export function classifyReadFailure(error: ApiError): ReadFailure {
  if (error.code === 'TRANSPORT_UNKNOWN') return 'unreachable';
  if (error.code === 'HTTP_ERROR' && (!error.httpStatus || [502, 503, 504].includes(error.httpStatus))) return 'unreachable';
  if (error.code === 'SCOPE_DENIED' || error.code === 'AUTH_REQUIRED' || error.httpStatus === 401 || error.httpStatus === 403) return 'denied';
  return 'failed';
}
