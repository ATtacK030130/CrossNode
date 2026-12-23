import type { Client } from 'ssh2';
import { z } from 'zod';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';

export const sshPoolPolicySchema = z
  .object({
    min_idle: z.number().int().min(0).max(8).default(1),
    max_connections: z.number().int().min(1).max(8).default(3),
    channels_per_connection: z.number().int().min(1).max(32).default(8),
    idle_timeout_ms: z.number().int().min(1000).max(3600000).default(60000),
    queue_timeout_ms: z.number().int().min(1000).max(300000).default(30000),
    max_queue: z.number().int().min(1).max(1024).default(256),
  })
  .strict()
  .refine((p) => p.min_idle <= p.max_connections, 'Minimum idle exceeds connection ceiling');
export type SshPoolPolicy = z.infer<typeof sshPoolPolicySchema>;
type Lane = 'control' | 'bulk' | 'interactive' | 'controller' | 'data';
type Entry = { client: Client; lane: Lane; active: number; idle: number; retiring: boolean; quarantined: boolean };
export type SshLease = { client: Client; release: () => void };
/** Terminals stay open, so they leave this many slots of a shared connection to commands and files. */
const TERMINAL_HEADROOM = 2;
type Waiter = {
  project: string;
  lane: Lane;
  resolve: (lease: SshLease) => void;
  reject: (e: unknown) => void;
  signal?: AbortSignal;
  /** Why no further connection could be opened, if this request later runs out of time. */
  growthError?: unknown;
  abort: () => void;
  timer: ReturnType<typeof setTimeout>;
};

/** Bounded transports and channels, with a fair project queue and no operation replay. */
export class SshPool {
  private activeByLane:Record<Lane,number>={control:0,bulk:0,interactive:0,controller:0,data:0};
  private entries: Entry[] = [];
  private waiting: Waiter[] = [];
  private openings = new Set<AbortController>();
  private lastProject = '';
  private closed = false;
  private generation = 0;
  private timer: ReturnType<typeof setInterval>;
  private factory: (signal: AbortSignal) => Promise<Client>;
  private lastError: { code: string; message: string; at: string } | null = null;
  policy: SshPoolPolicy;
  onChange?: () => void;
  private recordError(error: unknown) {
    const code =
      error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : 'SSH_POOL_ERROR';
    const message = error instanceof Error && error.message ? error.message : 'SSH pool operation failed.';
    this.lastError = { code, message: message.slice(0, 500), at: new Date().toISOString() };
  }
  /** Transfer an idle admission queue while retaining existing channel leases. */
  rebindFactory(factory:(signal:AbortSignal)=>Promise<Client>){
    if(this.closed||this.openings.size||this.waiting.length)fail('BUSY','SSH pool cannot transfer while connections are opening.');
    this.factory=factory;
  }
  constructor(
    factory: (signal: AbortSignal) => Promise<Client>,
    policy: Partial<SshPoolPolicy> = {},
  ) {
    this.factory = factory;
    this.policy = sshPoolPolicySchema.parse(policy);
    this.timer = setInterval(() => this.reap(), 1000);
    this.timer.unref();
  }
  adopt(client: Client, lane: Lane = 'control') {
    if (this.closed) {
      client.destroy();
      fail('DISCONNECTED', 'SSH pool has closed.');
    }
    if (this.entries.some((e) => e.client === client)) return;
    if (this.entries.length + this.openings.size >= this.policy.max_connections) {
      client.destroy();
      fail('BUSY', 'SSH pool connection ceiling reached.');
    }
    const entry: Entry = { client, lane, active: 0, idle: performance.now(), retiring: false, quarantined: false };
    this.entries.push(entry);
    // ssh2 publishes a connection error before its asynchronous close event.
    // Forward observers may already be rebinding in that interval: fence new
    // admissions now, retaining existing leases until their own cleanup ends.
    client.on('error', (error) => {
      this.recordError(error);
      this.retireUnresponsive(client);
    });
    client.once('close', () => {
      this.entries = this.entries.filter((e) => e !== entry);
      this.pump();
      this.onChange?.();
    });
    this.onChange?.();
    this.pump();
  }
  peek(except?: Client) {
    return this.entries.find((e) => e.client !== except && !e.retiring && !e.quarantined)?.client;
  }
  /** An observer's missed application heartbeat cannot terminate other work
   * sharing its socket. Fence new admissions and destroy only once idle. */
  retireUnresponsive(client:Client):boolean {
    const entry=this.entries.find(item=>item.client===client);
    if(!entry)return false;
    entry.quarantined=true;
    entry.retiring=true;
    if(entry.active===0)this.destroyQuarantined(entry);
    this.pump();
    this.onChange?.();
    return true;
  }
  private destroyQuarantined(entry:Entry){
    if(!entry.quarantined||entry.active!==0||!this.entries.includes(entry))return;
    // A black-holed socket may never acknowledge end()/close. Release its
    // bounded pool slot after its last owned channel, then destroy locally.
    this.entries=this.entries.filter(item=>item!==entry);
    entry.client.destroy();
  }
  configure(input: unknown) {
    const next = sshPoolPolicySchema.parse(input);
    this.policy = next;
    this.reap();
    this.pump();
    return this.snapshot();
  }
  acquire(project = 'default', lane: Lane = 'control', signal?: AbortSignal): Promise<SshLease> {
    if (this.closed)
      return Promise.reject(new CrossnodeError('DISCONNECTED', 'SSH pool has closed.'));
    if (signal?.aborted)
      return Promise.reject(
        new CrossnodeError('CANCELLED', 'SSH request cancelled before dispatch.'),
      );
    const queueWasFull = this.waiting.length >= this.policy.max_queue;
    return new Promise((resolve, reject) => {
      const remove = (error: unknown) => {
        const index = this.waiting.indexOf(waiter);
        if (index < 0) return;
        this.waiting.splice(index, 1);
        this.clean(waiter);
        reject(error);
      };
      const waiter: Waiter = {
        project,
        lane,
        resolve,
        reject,
        signal,
        abort: () =>
          remove(new CrossnodeError('CANCELLED', 'SSH request cancelled before dispatch.')),
        timer: setTimeout(
          () => {
            const timeoutError = waiter.growthError ??
              new CrossnodeError('POOL_TIMEOUT', 'Timed out waiting for SSH transport capacity.');
            this.recordError(timeoutError);
            remove(timeoutError);
          },
          this.policy.queue_timeout_ms,
        ),
      };
      signal?.addEventListener('abort', waiter.abort, { once: true });
      this.waiting.push(waiter);
      // A full waiting queue must not block an immediately usable control slot.
      // Run normal fair selection, without opening another connection for an
      // overflow request, then bound only the requests that still need to wait.
      this.pump(!queueWasFull);
      if (this.waiting.length > this.policy.max_queue) {
        const overflowError = new CrossnodeError('QUEUE_FULL', 'SSH request queue is full.');
        this.recordError(overflowError);
        remove(overflowError);
      }
    });
  }
  private clean(waiter: Waiter) {
    clearTimeout(waiter.timer);
    waiter.signal?.removeEventListener('abort', waiter.abort);
  }
  private pump(allowGrowth = true) {
    if (this.closed) return;
    // With no connection left to wait for, a request that outlived a failed dial may dial again.
    if (!this.entries.some(e => e.lane !== 'controller' && !e.retiring && !e.quarantined))
      for (const waiter of this.waiting) waiter.growthError = undefined;
    while (this.waiting.length) {
      // Long-lived PTYs cannot consume the last control slot when capacity
      // permits a reserve. An interactive waiter never head-blocks control.
      const interactive=this.activeByLane.interactive;
      const reserve=Math.max(1,this.policy.max_connections*this.policy.channels_per_connection-1);
      const eligible=this.waiting.filter(waiter=>waiter.lane!=='interactive'||interactive<reserve);
      if(!eligible.length)break;
      const canGrow = allowGrowth && this.entries.length + this.openings.size < this.policy.max_connections;
      const entryFor = ({ lane, growthError }: Waiter) => {
        // After a failed dial this request takes the next free slot instead of redialling.
        const mayGrow = !growthError && (canGrow || this.openings.size > 0);
        const available=this.entries.filter(e=>!e.retiring&&!e.quarantined&&e.active<this.policy.channels_per_connection)
          .sort((a,b)=>a.active-b.active);
        const same=available.find(e=>e.lane===lane);
        if(same)return same;
        // A controller is a persistent RPC/heartbeat transport. Never borrow it
        // for bulk data, tools, terminals or legacy commands, even at the cap.
        // An idle generic transport can be assigned once without another dial.
        if(lane==='controller')return available.find(e=>e.active===0&&e.lane!=='controller');
        const ordinary=available.filter(e=>e.lane!=='controller');
        // Control and short file transfers share authenticated capacity before
        // paying for another handshake. Keep the last control slot available
        // while bulk can grow elsewhere.
        if(lane!=='interactive') {
          const shared=ordinary.find(e=>e.lane!=='interactive'&&
            !(lane==='bulk'&&e.lane==='control'&&mayGrow&&e.active>=this.policy.channels_per_connection-1));
          if(shared)return shared;
        } else {
          // Opening a terminal should not cost a login while a connection has room to spare.
          const roomy=ordinary.find(e=>this.policy.channels_per_connection-e.active>TERMINAL_HEADROOM);
          if(roomy)return roomy;
        }
        // At the configured ceiling, retain the established cross-lane fallback.
        return !mayGrow
          ? ordinary[0]??available.find(e=>e.lane==='controller'&&e.active===0)
          : undefined;
      };
      const candidates=eligible.map(waiter=>({waiter,entry:entryFor(waiter)}));
      const ready=candidates.filter(candidate=>candidate.entry);
      // A bulk waiter awaiting its new socket must not head-block the reserved
      // control slot. Round-robin fairness applies among immediately runnable
      // projects; blocked work remains queued without being replayed.
      const runnable=ready.length?ready:candidates;
      const projects = [...new Set(runnable.map(({waiter}) => waiter.project))];
      const project = projects[(projects.indexOf(this.lastProject) + 1) % projects.length];
      const {waiter:next,entry}=runnable.find(({waiter})=>waiter.project===project)!;
      if (entry) {
        this.waiting.splice(this.waiting.indexOf(next), 1);
        this.clean(next);
        this.lastProject = next.project;
        if(entry.active===0&&(next.lane==='controller'||next.lane==='data'||entry.lane==='controller'))entry.lane=next.lane;
        entry.active++;
        this.activeByLane[next.lane]++;
        let released = false;
        next.resolve({
          client: entry.client,
          release: () => {
            if (released) return;
            released = true;
            entry.active--;
            this.activeByLane[next.lane]--;
            entry.idle = performance.now();
            if(entry.quarantined&&entry.active===0)this.destroyQuarantined(entry);
            else if (entry.retiring && entry.active === 0) entry.client.end();
            this.onChange?.();
            this.pump();
          },
        });
        continue;
      }
      // A single-connection policy cannot host two concurrent transport roles.
      // Report that constraint instead of silently mixing them or waiting for
      // a permanent controller lease to release. Idle role changes above work.
      if(this.policy.max_connections===1&&!this.openings.size&&this.entries.some(e=>e.active>0&&
        (next.lane==='controller')!==(e.lane==='controller'))){
        this.waiting.splice(this.waiting.indexOf(next),1);this.clean(next);
        const roleError = new CrossnodeError('SSH_POOL_ROLE_CAPACITY','Cloud control and tool data need at least two SSH connections; clear the inherited pool limit to restore automatic management.');
        this.recordError(roleError);
        next.reject(roleError);
        continue;
      }
      const grower = next.growthError ? eligible.find(waiter => !waiter.growthError) : next;
      if (canGrow && !this.openings.size && grower) this.open(grower.lane);
      break;
    }
  }
  private open(lane: Lane) {
    const abort = new AbortController(),
      generation = this.generation;
    this.openings.add(abort);
    void this.factory(abort.signal)
      .then((client) => {
        this.openings.delete(abort);
        if (this.closed || generation !== this.generation) {
          client.destroy();
          return;
        }
        if (this.entries.length >= this.policy.max_connections) {
          client.destroy();
          this.pump();
          return;
        }
        this.adopt(client, lane);
      })
      .catch((error) => {
        this.openings.delete(abort);
        this.recordError(error);
        // Growth can fail while an authenticated connection still has room.
        // Dispatch only never-started waiters on those existing connections;
        // authentication, host-key and unknown failures remain visible.
        const code = (error as { code?: string })?.code;
        const level = (error as { level?: string })?.level;
        const network = level !== 'client-authentication' && [
          'SSH_TIMEOUT', 'SSH_CONNECTION_REFUSED', 'SSH_NETWORK_UNREACHABLE', 'SSH_CONNECTION_RESET',
          'ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET',
        ].includes(code ?? '');
        if (network) this.pump(false);
        // A healthy ordinary connection will free a slot, so its waiters keep their
        // place until their own deadline. Everyone else gets the original failure.
        const canWait = network && this.entries.some(e => e.lane !== 'controller' && !e.retiring && !e.quarantined);
        for (const waiter of [...this.waiting]) {
          if (canWait && waiter.lane !== 'controller') { waiter.growthError = error; continue; }
          this.waiting.splice(this.waiting.indexOf(waiter), 1);
          this.clean(waiter);
          waiter.reject(error);
        }
      });
  }
  private reap() {
    for(const entry of [...this.entries])
      if(entry.quarantined&&entry.active===0)this.destroyQuarantined(entry);
    // The cloud controller holds its connection for as long as Agents run there. It
    // cannot serve anything else, so it does not count as the connection kept ready.
    const idle = this.entries.filter((e) => !e.active)
      .sort((a, b) => Number(b.lane === 'controller') - Number(a.lane === 'controller') || b.idle - a.idle);
    for (const entry of idle) {
      if (this.entries.filter((e) => e.lane !== 'controller' || !e.active).length <= this.policy.min_idle) break;
      if (
        this.entries.length > this.policy.max_connections ||
        performance.now() - entry.idle >= this.policy.idle_timeout_ms
      ) {
        entry.retiring = true;
        this.entries = this.entries.filter((e) => e !== entry);
        entry.client.end();
      }
    }
    // A lower ceiling drains existing active connections; it never kills their commands.
    let excess = this.entries.length - this.policy.max_connections;
    for (const entry of [...this.entries].reverse()) {
      if(entry.quarantined){entry.retiring=true;excess--;continue;}
      entry.retiring = excess > 0;
      if (entry.retiring) excess--;
    }
    this.onChange?.();
  }
  snapshot() {
    return {
      policy: this.policy,
      connections: this.entries.length,
      opening: this.openings.size,
      active_channels: this.entries.reduce((n, e) => n + e.active, 0),
      queued: this.waiting.length,
      lanes: {
        control: this.entries.filter((e) => e.lane === 'control').length,
        bulk: this.entries.filter((e) => e.lane === 'bulk').length,
        interactive: this.entries.filter((e) => e.lane === 'interactive').length,
        controller: this.entries.filter((e) => e.lane === 'controller').length,
        data: this.entries.filter((e) => e.lane === 'data').length,
      },
      queued_projects: [...new Set(this.waiting.map((w) => w.project))],
      last_error: this.lastError,
      closed: this.closed,
    };
  }
  close() {
    this.closed = true;
    this.generation++;
    clearInterval(this.timer);
    for (const waiter of this.waiting.splice(0)) {
      this.clean(waiter);
      waiter.reject(new CrossnodeError('DISCONNECTED', 'SSH pool has closed.'));
    }
    for (const opening of this.openings) opening.abort();
    for (const entry of this.entries.splice(0)) entry.client.destroy();
    this.onChange?.();
  }
}
