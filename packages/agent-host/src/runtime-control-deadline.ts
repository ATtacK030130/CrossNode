import { z } from 'zod';

/** The Host and the worker usually run on different computers, so an absolute
 * Host timestamp cannot be compared with the worker's clock: a few seconds of
 * skew expired every short request on arrival. `ttl_ms` carries the remaining
 * lifetime instead. `expires_at` stays on the wire for older workers. */
export const CONTROL_TTL_MAX_MS = 60_000;
export const controlTtlSchema = z.number().int().positive().max(CONTROL_TTL_MAX_MS);

/** Host side. Call while serializing, so time spent queued is deducted.
 * Older workers parse strictly and would drop a request with an unknown field;
 * send `ttl_ms` only when the ready frame announced `control_ttl`. */
export function controlExpiry(expires: number, ttlSupported: boolean | undefined, now = Date.now()):
  { expires_at: number; ttl_ms?: number } {
  return ttlSupported
    ? { expires_at: expires, ttl_ms: Math.max(1, Math.min(CONTROL_TTL_MAX_MS, expires - now)) }
    : { expires_at: expires };
}

/** Worker side. Rewrite the deadline in this computer's clock. The request file
 * was written here, so its mtime uses the same clock and still ages a request
 * that waited in the inbox; a future mtime cannot extend the lifetime. */
export function localControlDeadline<T extends { expires_at: number; ttl_ms?: number }>(
  request: T, writtenAtMs: number, now = Date.now(),
): Omit<T, 'ttl_ms'> {
  const { ttl_ms: ttl, ...rest } = request;
  return ttl === undefined ? rest
    : { ...rest, expires_at: Math.round(Math.min(writtenAtMs, now)) + ttl };
}
