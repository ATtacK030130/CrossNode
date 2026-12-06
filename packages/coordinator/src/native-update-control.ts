import { z } from 'zod';
import { CrossnodeError, publicError } from '../../contracts/src/index.ts';
import type { UpdateCoordinator } from './update-coordinator.ts';

const request = z.object({
  native_update: z.literal(1), type: z.literal('request'),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
  method: z.enum(['prepare', 'cancel', 'status']),
  params: z.record(z.string(), z.unknown()).default({}),
}).strict();
const target = z.object({ version: z.string().min(1).max(80), schema_version: z.number().int().positive() }).strict();

/** Only attach to the inherited desktop parent pipe, never HTTP or Agent MCP. */
export class NativeUpdateControl {
  private entries = new Map<string, { fingerprint: string; done: Promise<Record<string, unknown>>; settled: boolean }>();
  private ports: {
    updates: Pick<UpdateCoordinator, 'status' | 'prepare' | 'cancel'>;
    installed: boolean;
    closing(): boolean;
    send(value: Record<string, unknown>): void;
  };
  constructor(ports: NativeUpdateControl['ports']) { this.ports = ports; }

  handle(value: unknown): boolean {
    if (!value || typeof value !== 'object' || (value as any).native_update !== 1) return false;
    const parsed = request.safeParse(value);
    if (!parsed.success) return false;
    const input = parsed.data;
    const reply = (ok: boolean, data: unknown) => ({ native_update: 1, type: 'response', id: input.id,
      ok, ...(ok ? { result: data } : { error: data }) });
    const reject = (code: string, message: string) => this.ports.send(reply(false, { code, message }));
    const deliver = (response: Record<string, unknown>) => {
      const result = response.result as { ready?: boolean; checkpoint_id?: string; expires_at?: number } | undefined;
      if (input.method === 'prepare' && response.ok && result?.ready) {
        const current = this.ports.updates.status();
        if (this.ports.closing() || current.phase !== 'prepared' || current.checkpoint_id !== result.checkpoint_id ||
            current.expires_at !== result.expires_at || !result.expires_at || result.expires_at <= Date.now()) {
          reject('UPDATE_PREPARATION_EXPIRED', 'Update preparation is no longer active. Prepare a new update before installing.');
          return;
        }
      }
      this.ports.send(response);
    };
    const fingerprint = JSON.stringify([input.method, input.params]);
    const existing = this.entries.get(input.id);
    if (existing) {
      if (existing.fingerprint !== fingerprint) reject('VERSION_CONFLICT', 'Desktop update request identity was reused with different parameters.');
      else void existing.done.then(deliver);
      return true;
    }
    for (const [id, entry] of this.entries) {
      if (this.entries.size < 64) break;
      if (entry.settled) this.entries.delete(id);
    }
    if (this.entries.size >= 64) { reject('BUSY', 'Desktop update requests are still pending.'); return true; }
    const run = async () => {
      if (input.method === 'status') { z.object({}).strict().parse(input.params); return this.ports.updates.status(); }
      if (input.method === 'cancel') { z.object({}).strict().parse(input.params); return this.ports.updates.cancel(); }
      if (!this.ports.installed) throw new CrossnodeError('DEVELOPMENT_BUILD', 'Source builds cannot install application updates.');
      if (this.ports.closing()) throw new CrossnodeError('UPDATE_HOST_CLOSING', 'Desktop Host is closing.');
      return this.ports.updates.prepare(target.parse(input.params));
    };
    const done = run().then(result => reply(true, result), error => reply(false, publicError(error)));
    const entry = { fingerprint, done, settled: false };
    this.entries.set(input.id, entry);
    void done.then(response => { entry.settled = true; deliver(response); });
    return true;
  }
}
