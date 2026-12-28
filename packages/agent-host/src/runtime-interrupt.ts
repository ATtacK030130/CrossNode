import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { runtimeControlId } from './runtime-control.ts';
import { controlTtlSchema, localControlDeadline } from './runtime-control-deadline.ts';
import { RuntimeDirectorySignal } from './runtime-directory-signal.ts';

export const runtimeInterruptRequestSchema = z.object({
  version: z.literal(1), action: z.literal('interrupt'),
  lease: z.string().regex(/^[a-f0-9]{48}$/), session_id: runtimeControlId,
  id: runtimeControlId, expires_at: z.number().int().positive(),
  ttl_ms: controlTtlSchema.optional(),
}).strict();
export type RuntimeInterruptRequest = z.infer<typeof runtimeInterruptRequestSchema>;
export const runtimeInterruptResultSchema = z.object({
  status: z.enum(['stopped', 'rejected', 'unknown']), reusable: z.boolean(),
  native_session_id: z.string().min(1).max(200).optional(),
  reason: z.string().regex(/^[A-Z0-9_]{1,100}$/).optional(),
}).strict();
export type RuntimeInterruptResult = z.infer<typeof runtimeInterruptResultSchema>;
export const runtimeInterruptDoneSchema = z.object({
  request_id: runtimeControlId, native_session_id: z.string().min(1).max(200),
  native_input_id: z.string().min(1).max(200),
  cancelled_message_ids: z.array(z.string().min(1).max(200)).max(1000),
}).strict();
/** Codex confirms interruption of a turn, not removal of individual input UUIDs. */
export const codexInterruptDoneSchema = z.object({
  request_id: runtimeControlId, native_session_id: z.string().min(1).max(200),
  native_turn_id: z.string().min(1).max(200), interrupted: z.literal(true),
}).strict();
export function runtimeInterruptFilename(lease: string): string {
  if (!/^[a-f0-9]{48}$/.test(lease)) throw new Error('Invalid runtime interrupt lease.');
  return 'runtime-interrupt-' + createHash('sha256').update(lease).digest('hex').slice(0, 32) + '.json';
}
export const interruptFilename = runtimeInterruptFilename;

/** Separate from the serialized steering inbox so stop cannot wait behind an
 * unanswered interjection. The journal owns receipts; input is never replayed. */
export class RuntimeInterruptInbox {
  private stopped = new AbortController();
  private task?: Promise<void>;
  private changed: RuntimeDirectorySignal;
  private file: string;
  private signature?: string;
  private last?: { session: string; id: string; result: RuntimeInterruptResult };
  private options: { directory: string; lease: string;
    interrupt: (request: RuntimeInterruptRequest) => Promise<RuntimeInterruptResult>;
    emit: (frame: Record<string, unknown>) => void };
  constructor(options: RuntimeInterruptInbox['options']) {
    this.options = options;
    const name = runtimeInterruptFilename(options.lease);
    this.file = path.join(options.directory, name);
    this.changed = new RuntimeDirectorySignal(options.directory, [name]);
  }
  start() { this.task ??= this.loop(); }
  close() { this.stopped.abort(); this.changed.close(); }
  private receipt(request: RuntimeInterruptRequest, result: RuntimeInterruptResult) {
    this.options.emit({ type: 'crossnode.runtime.interrupt_receipt', lease: this.options.lease,
      session_id: request.session_id, id: request.id, result });
  }
  private async loop() {
    while (!this.stopped.signal.aborted) {
      const revision = this.changed.revision;
      let request: RuntimeInterruptRequest | undefined;
      try {
        const stat = await fs.lstat(this.file);
        const signature = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
        if (signature !== this.signature && stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 &&
            stat.size <= 4096 && (!process.getuid || stat.uid === process.getuid())) {
          this.signature = signature;
          const parsed = runtimeInterruptRequestSchema.safeParse(JSON.parse(await fs.readFile(this.file, 'utf8')));
          if (parsed.success && parsed.data.lease === this.options.lease)
            request = localControlDeadline(parsed.data, stat.mtimeMs);
        }
      } catch { /* Invalid or missing private requests select no execution. */ }
      if (request && !this.stopped.signal.aborted) {
        let result: RuntimeInterruptResult;
        if (this.last?.session === request.session_id) result = this.last.id === request.id
          ? this.last.result : { status: 'rejected', reusable: false, reason: 'INTERRUPT_ALREADY_REQUESTED' };
        else if (request.expires_at <= Date.now()) result = { status: 'rejected', reusable: false, reason: 'CONTROL_EXPIRED' };
        else {
          try {
            const value = runtimeInterruptResultSchema.safeParse(await this.options.interrupt(request));
            result = value.success ? value.data : { status: 'unknown', reusable: false, reason: 'INVALID_INTERRUPT_RECEIPT' };
          } catch { result = { status: 'unknown', reusable: false, reason: 'INTERRUPT_FAILED' }; }
          if (result.status !== 'rejected') this.last = { session: request.session_id, id: request.id, result };
        }
        if (!this.stopped.signal.aborted) this.receipt(request, result);
      }
      if (!this.stopped.signal.aborted) await this.changed.wait(revision, this.stopped.signal);
    }
  }
}
