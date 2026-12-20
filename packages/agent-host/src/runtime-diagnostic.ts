import { z } from 'zod';

export const runtimeSubmissionStateSchema = z.enum(['not_submitted', 'confirmed', 'unknown']);
export type RuntimeSubmissionState = z.infer<typeof runtimeSubmissionStateSchema>;

export const runtimeCompatibilityStatusSchema = z.enum(['compatible', 'unverified', 'incompatible']);
export type RuntimeCompatibilityStatus = z.infer<typeof runtimeCompatibilityStatusSchema>;

// Optional wire facts are identifiers, not free-form provider messages. Discard
// a malformed fact without losing the receipt state or the diagnostic ID.
const identifier = z.string().max(80).regex(/^[A-Za-z0-9_-]+$/).optional().catch(undefined);
const version = z.string().max(64).regex(/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/).optional().catch(undefined);
const range = z.string().max(80).regex(/^[0-9A-Za-z.^~<>=|+* -]+$/).optional().catch(undefined);

export const runtimeDiagnosticSchema = z.object({
  version: z.literal(1),
  provider: z.string().max(40).regex(/^[a-z0-9_-]+$/),
  phase: identifier,
  code: identifier,
  underlying_code: identifier,
  reason: identifier,
  dsh_version: version,
  node_version: version,
  required_node_range: range,
  supported_range: range,
  compatibility: runtimeCompatibilityStatusSchema.optional(),
  adapter_recipe: z.string().max(40).regex(/^[A-Za-z0-9._-]+$/).optional().catch(undefined),
  launch_mode: z.enum(['embedded_sdk', 'controlled_cli']).optional(),
  module_id: z.string().max(120).regex(/^(?:@deepseek-ai\/[a-z0-9-]+|crossnode-tool-guard)$/).optional().catch(undefined),
  sdk_method: z.string().max(80).regex(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/).optional().catch(undefined),
  rpc_code: z.union([z.number().int(), z.string().max(64).regex(/^[A-Za-z0-9_-]+$/)]).optional().catch(undefined),
  exit_code: z.number().int().nullable().optional(),
  exit_signal: z.string().max(32).regex(/^SIG[A-Z0-9]+$/).nullable().optional().catch(undefined),
  submission_state: runtimeSubmissionStateSchema,
  diagnostic_id: identifier,
}).strict();

export type RuntimeDiagnostic = z.infer<typeof runtimeDiagnosticSchema>;

/** Strict allowlist parser shared across live events, durable recovery, and preflight. */
export function parseRuntimeDiagnostic(value: unknown): RuntimeDiagnostic | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const parsed = runtimeDiagnosticSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
