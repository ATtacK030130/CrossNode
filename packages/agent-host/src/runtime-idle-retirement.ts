import { constants, watch, type FSWatcher } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

const identity = z.string().min(1).max(200).nullable();
const requestSchema = z.object({
  version: z.literal(1), action: z.literal('close_if_idle'),
  lease: z.string().regex(/^[a-f0-9]{48}$/), id: z.string().regex(/^[a-f0-9]{32}$/),
  session_id: identity, native_session_id: identity,
  expires_at: z.number().int().positive(),
}).strict();
export type IdleRetirementExpected = { session_id: string | null; native_session_id: string | null };
export type IdleRetirementResult = { status: 'stopped' | 'busy' | 'unknown' };
export function runtimeIdleRetirementFilename(lease: string) {
  if (!/^[a-f0-9]{48}$/.test(lease)) throw new Error('Invalid idle retirement lease.');
  return 'runtime-idle-' + createHash('sha256').update(lease).digest('hex').slice(0, 32) + '.json';
}
async function readPrivate(file: string): Promise<unknown> {
  const before = await fs.lstat(file);
  if (before.isSymbolicLink()) throw new Error('Invalid idle retirement record.');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || stat.ino !== before.ino || stat.dev !== before.dev ||
        process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))
      throw new Error('Invalid idle retirement record.');
    return JSON.parse(await handle.readFile('utf8'));
  } finally { await handle.close(); }
}
async function publish(file: string, value: unknown) {
  const temporary = file + '.' + randomBytes(8).toString('hex');
  try { await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); await fs.rename(temporary, file); }
  finally { await fs.unlink(temporary).catch(() => {}); }
}

/** Only the owning worker can atomically decide to retire. The controller must
 * still prove process absence; an acknowledgement alone is not an exit receipt. */
export async function requestRuntimeIdleStop(directory: string, lease: string,
  expected: IdleRetirementExpected, signal?: AbortSignal): Promise<IdleRetirementResult> {
  const request = requestSchema.parse({ version: 1, action: 'close_if_idle', lease,
    id: randomBytes(16).toString('hex'), ...expected, expires_at: Date.now() + 5000 });
  const file = path.join(directory, runtimeIdleRetirementFilename(lease));
  signal?.throwIfAborted();
  await publish(file, request);
  while (!signal?.aborted && Date.now() < request.expires_at) {
    const result = await readPrivate(file + '.receipt').catch(() => null) as Record<string, unknown> | null;
    if (result?.version === 1 && result.id === request.id && result.lease === lease &&
        result.session_id === expected.session_id && result.native_session_id === expected.native_session_id &&
        (result.status === 'stopped' || result.status === 'busy')) return { status: result.status };
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return { status: 'unknown' };
}

export class RuntimeIdleRetirementInbox {
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;
  private checking = false;
  private changed = false;
  private lastId?: string;
  private file: string;
  private lease: string;
  private canStop: (expected: IdleRetirementExpected) => boolean;
  private stop: () => void;
  private constructor(file: string, lease: string,
    canStop: (expected: IdleRetirementExpected) => boolean, stop: () => void) {
    this.file = file; this.lease = lease; this.canStop = canStop; this.stop = stop;
  }
  static async open(directory: string, lease: string,
    canStop: (expected: IdleRetirementExpected) => boolean, stop: () => void) {
    const name = runtimeIdleRetirementFilename(lease);
    const inbox = new RuntimeIdleRetirementInbox(path.join(directory, name), lease, canStop, stop);
    try {
      inbox.watcher = watch(directory, (_event, filename) => {
        if (filename === null || filename.toString() === name) void inbox.check();
      });
      inbox.watcher.on('error', () => inbox.watcher?.close());
    } catch { /* Poll preserves delivery when OS file watchers are unavailable. */ }
    inbox.timer = setInterval(() => void inbox.check(), 1000); inbox.timer.unref?.();
    await inbox.check(); return inbox;
  }
  close() { this.closed = true; this.watcher?.close(); clearInterval(this.timer); }
  private async check() {
    if (this.closed) return;
    if (this.checking) { this.changed = true; return; }
    this.checking = true;
    try {
      do {
        this.changed = false;
        try {
          const parsed = requestSchema.safeParse(await readPrivate(this.file));
          if (!parsed.success || parsed.data.lease !== this.lease || this.closed ||
              parsed.data.id === this.lastId || parsed.data.expires_at <= Date.now()) continue;
          const request = parsed.data;
          this.lastId = request.id;
          // No asynchronous gap between the final state check and fencing input.
          const status = this.canStop(request) ? 'stopped' : 'busy';
          if (status === 'stopped') { this.close(); this.stop(); }
          await publish(this.file + '.receipt', { version: 1, id: request.id, lease: this.lease,
            session_id: request.session_id, native_session_id: request.native_session_id, status });
        } catch { /* Missing or invalid ownership evidence never authorizes shutdown. */ }
      } while (this.changed && !this.closed);
    } finally { this.checking = false; }
  }
}
