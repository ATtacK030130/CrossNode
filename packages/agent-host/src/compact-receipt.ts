import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { dashboardContextSchema, type DashboardUpdate } from '../../contracts/src/dashboard.ts';

export const compactReceiptMaxBytes = 64 * 1024;
const identity = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
const commandIdentity = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/);
const leaseSchema = z.string().regex(/^[a-f0-9]{48}$/);
const contextUsageSchema = dashboardContextSchema.extend({
  observed_at: z.string().datetime({ offset: true }),
  model: z.string().min(1).max(200).optional(),
}).strict().refine(value => value.used_tokens !== null && value.quality !== 'unavailable',
  'Only an available post-compaction numeric reading can be retained.');
const compactMetadata = z
  .object({
    trigger: z.literal('manual'),
    pre_tokens: z.number().int().nonnegative().safe(),
    post_tokens: z.number().int().nonnegative().safe().optional(),
  })
  .strict();
const boundarySchema = z
  .object({
    type: z.literal('system'),
    subtype: z.literal('compact_boundary'),
    session_id: identity,
    uuid: identity.optional(),
    compact_metadata: compactMetadata,
  })
  .strict();
const resultSchema = z
  .object({
    type: z.literal('result'),
    subtype: z.literal('success'),
    session_id: identity,
    uuid: identity,
    is_error: z.literal(false).optional(),
    local_command: z.literal('compact').optional(),
    queued_turn_count: z.literal(0).optional(),
  })
  .strict();

export const compactReceiptSchema = z
  .object({
    version: z.literal(1),
    provider: z.literal('claude'),
    control: z.literal('compact'),
    session_id: commandIdentity,
    native_session_id: identity,
    lease_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    status: z.literal('completed'),
    model_started: z.literal(true),
    completed_at: z.string().datetime(),
    context_usage: contextUsageSchema.optional(),
    events: z
      .array(z.union([boundarySchema, resultSchema]))
      .min(1)
      .max(2),
  })
  .strict()
  .superRefine((receipt, context) => {
    const result = receipt.events.at(-1);
    const boundaries = receipt.events.filter((event) => event.type === 'system');
    if (
      result?.type !== 'result' ||
      receipt.events.filter((event) => event.type === 'result').length !== 1 ||
      boundaries.length > 1 ||
      (!boundaries.length && result.local_command !== 'compact') ||
      receipt.events.some((event) => event.session_id !== receipt.native_session_id)
    )
      context.addIssue({ code: 'custom', message: 'Unconfirmed compact receipt.' });
  });
export type CompactReceipt = z.infer<typeof compactReceiptSchema>;
/** Completion invalidates pre-compact usage even on older receipts without numbers. */
export function compactReceiptDashboardUpdate(receipt: CompactReceipt): DashboardUpdate {
  const reading = receipt.context_usage;
  const { observed_at, model, ...context } = reading ?? {
    observed_at: receipt.completed_at, model: undefined,
    used_tokens: null, window_tokens: null, used_percent: null,
    quality: 'unavailable' as const, reason: 'compacted' as const,
  };
  return { version: 1, provider: 'claude', native_session_id: receipt.native_session_id,
    observed_at, ...(model ? { model } : {}), context };
}
export interface CompactReceiptBinding {
  lease: string;
  sessionId: string;
  nativeSessionId?: string;
}

function leaseDigest(lease: string): string {
  return createHash('sha256').update(leaseSchema.parse(lease)).digest('hex');
}

export function compactReceiptFilename(lease: string, sessionId: string): string {
  // The raw capability is not exposed in paths, logs, or process arguments.
  // Hash the command identifier too: a maximum-length ID must leave room for
  // the atomic temporary suffix on Windows and POSIX filesystems.
  const sessionDigest = createHash('sha256')
    .update(commandIdentity.parse(sessionId))
    .digest('hex')
    .slice(0, 32);
  return 'runtime-compact-' + leaseDigest(lease).slice(0, 32) + '-' + sessionDigest + '.json';
}

export function parseCompactReceipt(
  source: string | Buffer,
  expected: CompactReceiptBinding,
): CompactReceipt {
  if (Buffer.byteLength(source) > compactReceiptMaxBytes)
    throw new Error('Compact receipt exceeds its bound.');
  const receipt = compactReceiptSchema.parse(JSON.parse(source.toString()));
  if (
    receipt.lease_sha256 !== leaseDigest(expected.lease) ||
    receipt.session_id !== expected.sessionId ||
    (expected.nativeSessionId !== undefined &&
      receipt.native_session_id !== expected.nativeSessionId)
  )
    throw new Error('Compact receipt does not belong to this turn.');
  return receipt;
}

/** Select only completion metadata from this live control call. No prompt,
 * assistant answer, summary, tool input, credential, or raw result text is saved. */
export class CompactReceiptCollector {
  private boundary?: z.infer<typeof boundarySchema>;
  private result?: z.infer<typeof resultSchema>;
  private contextUsage?: z.infer<typeof contextUsageSchema>;
  setContextUsage(value: unknown): void {
    const parsed = contextUsageSchema.safeParse(value);
    // A CLI may exit immediately after its boundary/result. A failed optional
    // summary read must not discard the boundary's confirmed post_tokens.
    if (parsed.success) this.contextUsage = parsed.data;
  }
  observe(value: Record<string, any>): void {
    if (value.type === 'system' && value.subtype === 'compact_boundary') {
      const parsed = boundarySchema.safeParse({
        type: value.type,
        subtype: value.subtype,
        session_id: value.session_id,
        ...(value.uuid === undefined ? {} : { uuid: value.uuid }),
        compact_metadata: {
          trigger: value.compact_metadata?.trigger,
          pre_tokens: value.compact_metadata?.pre_tokens,
          ...(value.compact_metadata?.post_tokens === undefined
            ? {}
            : { post_tokens: value.compact_metadata.post_tokens }),
        },
      });
      if (parsed.success) {
        this.boundary = parsed.data;
        const post = parsed.data.compact_metadata.post_tokens;
        this.contextUsage = post !== undefined ? {
          used_tokens: post, window_tokens: null, used_percent: null,
          quality: 'reported', observed_at: new Date().toISOString(),
        } : undefined;
      }
    } else if (value.type === 'result') {
      const parsed = resultSchema.safeParse({
        type: value.type,
        subtype: value.subtype,
        session_id: value.session_id,
        uuid: value.uuid,
        ...(value.is_error === undefined ? {} : { is_error: value.is_error }),
        ...(value.local_command === undefined ? {} : { local_command: value.local_command }),
        ...(value.queued_turn_count === undefined
          ? {}
          : { queued_turn_count: value.queued_turn_count }),
      });
      this.result = parsed.success ? parsed.data : undefined;
    }
  }

  build(
    options: Omit<CompactReceiptBinding, 'nativeSessionId'> & {
      nativeSessionId: string | null;
      status: string;
      submitted: boolean;
    },
  ): CompactReceipt | undefined {
    if (
      options.status !== 'completed' ||
      options.submitted !== true ||
      !options.nativeSessionId ||
      !this.result
    )
      return undefined;
    const parsed = compactReceiptSchema.safeParse({
      version: 1,
      provider: 'claude',
      control: 'compact',
      session_id: options.sessionId,
      native_session_id: options.nativeSessionId,
      lease_sha256: leaseDigest(options.lease),
      status: 'completed',
      model_started: true,
      completed_at: new Date().toISOString(),
      ...(this.contextUsage ? { context_usage: this.contextUsage } : {}),
      events: [...(this.boundary ? [this.boundary] : []), this.result],
    });
    return parsed.success ? parsed.data : undefined;
  }
}

/** Publish once the provider has confirmed termination, before sending done.
 * A partial/crashed write stays at a unique temporary path and is never read. */
export async function persistCompactReceipt(
  directory: string,
  lease: string,
  receipt: CompactReceipt,
): Promise<void> {
  const validated = parseCompactReceipt(JSON.stringify(receipt), {
    lease,
    sessionId: receipt.session_id,
  });
  const filename = path.join(directory, compactReceiptFilename(lease, validated.session_id));
  const temporary = filename + '.' + randomBytes(12).toString('hex') + '.tmp';
  const file = await fs.open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(validated) + '\n');
    await file.sync();
    await file.close();
    await fs.rename(temporary, filename);
  } finally {
    await file.close().catch(() => {});
    await fs.unlink(temporary).catch(() => {});
  }
}
