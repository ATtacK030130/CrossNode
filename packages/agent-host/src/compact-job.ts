import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeControlsSchema } from './native-controls.ts';
import { runtimeSettingsSchema } from './runtime-settings.ts';

export const compactJobInputFilename = 'compact-job-input.json';
export const compactJobStatusFilename = 'compact-job-status.json';
export const compactJobOwnerFilename = 'compact-job-owner.json';
export const compactJobAcceptedFilename = 'compact-job-accepted.json';
export const compactJobStatusMaxBytes = 8192;
export const compactJobInputMaxBytes = 256 * 1024;
const commandId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/);
const nativeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
const leaseSchema = z.string().regex(/^[a-f0-9]{48}$/);
const absolute = z
  .string()
  .min(1)
  .max(32768)
  .refine((value) => path.isAbsolute(value));
export const compactJobInputSchema = z
  .object({
    version: z.literal(1),
    lease: leaseSchema,
    session_id: commandId,
    native_session_id: nativeId,
    runtime_directory: absolute,
    native_cwd: absolute,
    executable: z.string().min(1).max(32768),
    executable_args: z.array(z.string().max(32768)).max(10).default([]),
    mcp_config: absolute,
    model: z.string().min(1).max(200).optional(),
    native_controls: nativeControlsSchema.optional(),
    runtime: runtimeSettingsSchema.optional(),
    compact_instructions: z.string().trim().min(1).max(4000).optional(),
  })
  .strict();
export type CompactJobInput = z.infer<typeof compactJobInputSchema>;
export const compactJobPhaseSchema = z.enum([
  'accepted',
  'preparing_bridge',
  'forking_session',
  'starting_cli',
  'initializing_agent',
  'restoring_session',
  'submitting_message',
  'waiting_model',
  'shutting_down',
  'settled',
]);
export type CompactJobPhase = z.infer<typeof compactJobPhaseSchema>;
const binding = {
  version: z.literal(1),
  lease_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  session_id: commandId,
  native_session_id: nativeId,
};
export const compactJobStatusSchema = z
  .object({
    ...binding,
    state: z.enum(['accepted', 'running', 'completed', 'failed', 'cancelled', 'unknown']),
    phase: compactJobPhaseSchema,
    model_started: z.boolean(),
    updated_at: z.string().datetime(),
    receipt_filename: z
      .string()
      .regex(/^runtime-compact-[a-f0-9]{32}-[a-f0-9]{32}\.json$/)
      .optional(),
    error_code: z
      .enum([
        'COMPACT_JOB_FAILED_BEFORE_SUBMISSION',
        'COMPACT_JOB_FAILED_AFTER_SUBMISSION',
        'COMPACT_RESULT_UNCONFIRMED',
        'COMPACT_JOB_CLEANUP_UNCONFIRMED',
        'COMPACT_RECEIPT_UNAVAILABLE',
      ])
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const terminal = ['completed', 'failed', 'cancelled', 'unknown'].includes(value.state);
    if (
      (value.state === 'completed' &&
        (!value.model_started || !value.receipt_filename || value.error_code)) ||
      (value.receipt_filename && value.state !== 'completed') ||
      (terminal && value.phase !== 'settled')
    )
      context.addIssue({ code: 'custom', message: 'Invalid compact job terminal state.' });
  });
export type CompactJobStatus = z.infer<typeof compactJobStatusSchema>;
export const compactJobOwnerSchema = z
  .object({
    ...binding,
    pid: z.number().int().positive().safe(),
    start_ticks: z.string().regex(/^\d+$/).optional(),
    boot_id: z.string().uuid().optional(),
    created_at: z.string().datetime(),
  })
  .strict();
export type CompactJobOwner = z.infer<typeof compactJobOwnerSchema>;
export interface CompactJobBinding {
  lease: string;
  sessionId: string;
  nativeSessionId: string;
}
export function compactJobLeaseDigest(lease: string): string {
  return createHash('sha256').update(leaseSchema.parse(lease)).digest('hex');
}
export function parseCompactJobInput(source: string | Buffer): CompactJobInput {
  if (Buffer.byteLength(source) > compactJobInputMaxBytes)
    throw new Error('Compact job input exceeds its bound.');
  return compactJobInputSchema.parse(JSON.parse(source.toString()));
}
function checkBinding(
  value: { lease_sha256: string; session_id: string; native_session_id: string },
  expected: CompactJobBinding,
) {
  if (
    value.lease_sha256 !== compactJobLeaseDigest(expected.lease) ||
    value.session_id !== expected.sessionId ||
    value.native_session_id !== expected.nativeSessionId
  )
    throw new Error('Compact job binding changed.');
}
export function parseCompactJobStatus(
  source: string | Buffer,
  expected: CompactJobBinding,
): CompactJobStatus {
  if (Buffer.byteLength(source) > compactJobStatusMaxBytes)
    throw new Error('Compact job status exceeds its bound.');
  const value = compactJobStatusSchema.parse(JSON.parse(source.toString()));
  checkBinding(value, expected);
  return value;
}
export function parseCompactJobOwner(
  source: string | Buffer,
  expected: CompactJobBinding,
): CompactJobOwner {
  if (Buffer.byteLength(source) > compactJobStatusMaxBytes)
    throw new Error('Compact job owner exceeds its bound.');
  const value = compactJobOwnerSchema.parse(JSON.parse(source.toString()));
  checkBinding(value, expected);
  return value;
}
export async function writeCompactJobRecord(
  directory: string,
  name: string,
  value: unknown,
): Promise<void> {
  if (![compactJobStatusFilename, compactJobOwnerFilename].includes(name))
    throw new Error('Invalid compact job record.');
  const text = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(text) > compactJobStatusMaxBytes)
    throw new Error('Compact job record exceeds its bound.');
  const target = path.join(directory, name),
    temporary = target + '.' + randomBytes(12).toString('hex') + '.tmp';
  const file = await fs.open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(text);
    await file.sync();
    await file.close();
    // Windows readers or scanners can briefly hold the destination without
    // delete sharing. Keep the previous complete record until atomic replace
    // succeeds; a permanent permission failure still propagates to the owner.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(temporary, target);
        break;
      } catch (error) {
        if (process.platform !== 'win32' || attempt >= 5 ||
          !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        await delay(25 * 2 ** attempt);
      }
    }
  } finally {
    await file.close().catch(() => {});
    await fs.unlink(temporary).catch(() => {});
  }
}
/** A durable accepted claim is never removed. A second launch cannot replay
 * this command, even if the first process died before submitting its input. */
export async function claimCompactJob(input: CompactJobInput): Promise<boolean> {
  let file: fs.FileHandle;
  try {
    file = await fs.open(
      path.join(input.runtime_directory, compactJobAcceptedFilename),
      'wx',
      0o600,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    await file.writeFile(
      JSON.stringify({
        version: 1,
        lease_sha256: compactJobLeaseDigest(input.lease),
        session_id: input.session_id,
        native_session_id: input.native_session_id,
        accepted_at: new Date().toISOString(),
      }) + '\n',
    );
    await file.sync();
  } finally {
    await file.close();
  }
  return true;
}
export async function currentCompactJobOwner(input: CompactJobInput): Promise<CompactJobOwner> {
  let start_ticks: string | undefined, boot_id: string | undefined;
  if (process.platform === 'linux') {
    const stat = await fs.readFile('/proc/self/stat', 'utf8');
    const fields = stat
      .slice(stat.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/);
    if (!/^\d+$/.test(fields[19] ?? ''))
      throw new Error('Compact job process identity unavailable.');
    start_ticks = fields[19];
    boot_id = (await fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  }
  return compactJobOwnerSchema.parse({
    version: 1,
    lease_sha256: compactJobLeaseDigest(input.lease),
    session_id: input.session_id,
    native_session_id: input.native_session_id,
    pid: process.pid,
    start_ticks,
    boot_id,
    created_at: new Date().toISOString(),
  });
}
