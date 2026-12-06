import path from 'node:path';
import { z } from 'zod';
import { id } from '../../contracts/src/index.ts';
import { nodeSchema } from '../../coordinator/src/nodes.ts';

export const connectionSchema = z
  .object({
    version: z.literal(1),
    id,
    host_config_file: z.string().refine(path.isAbsolute, 'Absolute Host config path required'),
    grant_id: id,
    lifetime: z.enum(['application', 'timed']).optional(),
    coordination_lock_file: z.string().refine(path.isAbsolute).optional(),
    node: nodeSchema,
    remote_directory: z
      .string()
      .regex(/^\/[a-zA-Z0-9_./-]+$/)
      .refine((s) => !s.split('/').includes('..') && !s.endsWith('/')),
    health_interval_ms: z.number().int().min(1000).max(60000).default(10000),
    timeout_ms: z.number().int().min(500).max(60000).default(20000),
    retry_base_ms: z.number().int().min(100).max(60000).default(1000),
    retry_max_ms: z.number().int().min(100).max(300000).default(30000),
    max_attempts: z.number().int().min(1).max(100).default(10),
  })
  .strict();
export type ConnectionProfile = z.infer<typeof connectionSchema>;
export type Credentials = { password?: string; passphrase?: string };
export type Health = { host: boolean; ssh: boolean; tunnel: boolean; mcp: boolean; grant: boolean };
export const emptyHealth = (): Health => ({
  host: false,
  ssh: false,
  tunnel: false,
  mcp: false,
  grant: false,
});
export type ConnectionState =
  | 'stopped'
  | 'starting'
  | 'connecting'
  | 'ready'
  | 'degraded'
  | 'backoff'
  | 'auth_required'
  | 'blocked'
  | 'expired'
  | 'revoked'
  | 'stopping';
export type RuntimeStatus = {
  state: ConnectionState;
  health: Health;
  reason: string | null;
  attempt: number;
  retry_at: string | null;
  last_healthy_at: string | null;
  heartbeat_at: string;
  expires_at: string;
  expiry_warning: boolean;
  unresolved_operations: number;
};
export function retryDelay(attempt: number, base: number, max: number, random = Math.random) {
  return Math.min(max, base * 2 ** Math.min(20, Math.max(0, attempt - 1))) * (0.8 + random() * 0.2);
}
export const terminalCodes = new Set([
  'NODE_STOPPED',
  'SSH_HOST_KEY_MISMATCH',
  'CAPABILITY_MISMATCH',
  'REMOTE_BINDING_CHANGED',
  'INVALID_CONFIG',
  'GRANT_REVOKED',
  'GRANT_EXPIRED',
  'BUSY',
]);
export const authCodes = new Set(['AUTH_REQUIRED', 'SSH_AUTH_FAILED']);
export function safeCode(error: unknown) {
  const code = (error as { code?: unknown })?.code;
  // Never persist arbitrary SSH errors, request payloads, stack traces or secrets.
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(code)
    ? code
    : 'CONNECTION_FAILED';
}
