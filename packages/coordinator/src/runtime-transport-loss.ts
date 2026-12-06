import type { RuntimeFailurePhase } from '../../agent-host/src/runtime-failure.ts';
import { z } from 'zod';

// These fields are safe to persist even when the underlying SSH error contains
// private authentication data, remote command text, or provider output.
const codes = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT',
  'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
]);
const levels = new Set(['client-timeout', 'client-socket', 'client-ssh', 'client-authentication', 'protocol']);
const signals = new Set(['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGKILL', 'SIGTERM', 'SIGPIPE', 'SIGSEGV', 'SIGABRT', 'SIGBUS']);

export type SshTransportClose = { source: 'ssh_connection'; underlying_code?: string; level?: string; had_error?: boolean };

const diagnosticSchema = z.object({
  type:z.literal('crossnode.transport_lost'),diagnostic_version:z.literal(1),
  source:z.enum(['ssh_connection','worker_channel','worker_process']),
  reason:z.enum(['ssh_timeout','transport_io_error','worker_signalled','worker_exited','ssh_connection_closed','worker_channel_closed']),
  underlying_code:z.string().refine(value=>codes.has(value)).optional(),
  level:z.string().refine(value=>levels.has(value)).optional(),had_error:z.boolean().optional(),
  exit_code:z.number().int().min(0).max(2147483647).optional(),
  signal:z.string().refine(value=>signals.has(value)).optional(),
  phase:z.enum(['preparing_bridge','forking_session','checking_configuration','preparing_agent','starting_cli','initializing_agent',
    'restoring_session','validating_message','configuring_permissions','submitting_message','waiting_model','running']),
  command_accepted:z.boolean(),silence_ms:z.number().int().nonnegative().safe().optional(),
});
/** Parse only the fixed diagnostic fields; arbitrary native payloads are discarded. */
export function readRuntimeTransportDiagnostic(value:unknown) {
  const parsed=diagnosticSchema.safeParse(value);
  if(!parsed.success)return undefined;
  const {type:_type,...diagnostic}=parsed.data;
  return diagnostic;
}
export function sshTransportClose(error?: unknown, hadError?: unknown): SshTransportClose {
  const value = error && typeof error === 'object' ? error as { code?: unknown; level?: unknown } : {};
  return { source: 'ssh_connection',
    ...(typeof value.code === 'string' && codes.has(value.code) ? { underlying_code: value.code } : {}),
    ...(typeof value.level === 'string' && levels.has(value.level) ? { level: value.level } : {}),
    ...(typeof hadError === 'boolean' ? { had_error: hadError } : {}),
  };
}

export type RuntimeTransportClose = SshTransportClose | {
  source: 'worker_channel' | 'worker_process'; error?: unknown; exit_code?: unknown; signal?: unknown;
};
export function runtimeTransportLoss(input: RuntimeTransportClose, state: {
  phase: RuntimeFailurePhase; accepted: boolean; lastFrameAt?: number;
}) {
  const ssh = input.source === 'ssh_connection' ? input : sshTransportClose(input.error);
  const exit = input.source !== 'ssh_connection' && typeof input.exit_code === 'number' &&
    Number.isInteger(input.exit_code) && input.exit_code >= 0 && input.exit_code <= 2147483647 ? input.exit_code : undefined;
  const signal = input.source !== 'ssh_connection' && typeof input.signal === 'string' && signals.has(input.signal)
    ? input.signal : undefined;
  return {
    type: 'crossnode.transport_lost', diagnostic_version: 1,
    source: input.source,
    reason: ssh.level === 'client-timeout' || ssh.underlying_code === 'ETIMEDOUT' ? 'ssh_timeout'
      : ssh.underlying_code ? 'transport_io_error'
      : signal ? 'worker_signalled'
      : exit !== undefined ? 'worker_exited'
      : input.source === 'ssh_connection' ? 'ssh_connection_closed' : 'worker_channel_closed',
    ...(ssh.underlying_code ? { underlying_code: ssh.underlying_code } : {}),
    ...(ssh.level ? { level: ssh.level } : {}),
    ...('had_error' in ssh && typeof ssh.had_error === 'boolean' ? { had_error: ssh.had_error } : {}),
    ...(exit !== undefined ? { exit_code: exit } : {}),
    ...(signal ? { signal } : {}),
    phase: state.phase, command_accepted: state.accepted,
    ...(state.lastFrameAt !== undefined ? { silence_ms: Math.max(0, Date.now() - state.lastFrameAt) } : {}),
  };
}
