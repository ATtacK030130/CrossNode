import { CrossnodeApiError } from '../../client/src/index.ts';
import type { StreamMetadata, StreamOptions, StreamReset } from '../../client/src/index.ts';

export type EventStreamOpen<T> = (
  after: number,
  signal: AbortSignal,
  onOpen: (metadata?: StreamMetadata) => void,
  options: StreamOptions,
) => AsyncGenerator<T>;
export type EventTransportState = 'connecting' | 'retrying';

const PREFIX = 'crossnode-events-v1:';
// HTTP/1 browsers commonly allow six requests per origin. Keep SSE slot usage
// bounded to two slots (and multiplex active streams over one shared connection
// per tab when supported), leaving 4-5 connections free for RPCs, chat storage,
// and attachment media.
export const EVENT_TRANSPORT_SLOT_COUNT = 2;
const SLOT_COUNT = EVENT_TRANSPORT_SLOT_COUNT;
const LEASE_MS = 12_000;
const HEARTBEAT_MS = 3_000;
const STALE_MS = 10_000;
const MAX_PACKETS = 128;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

type Packet<T> =
  | { type: 'open'; metadata?: StreamMetadata; highWater: number | null; shared: boolean }
  | { type: 'reset'; event: StreamReset }
  | { type: 'event'; event: T };
type WirePayload<T> = (
  | { type: 'hello' }
  | { type: 'waiting' }
  | { type: 'pulse'; live: boolean }
  | { type: 'end'; reset: boolean; rotated?: boolean }
  | Packet<T>
) & { target?: string };
type Wire<T> = WirePayload<T> & { version: 1; sender: string };

function resetError(message: string) {
  return new CrossnodeApiError('EVENT_STREAM_RESET', message, 'event-transport');
}

/** A slow/paused consumer must not retain unbounded event history. Overflow is a
 * reset, not an invisible drop: the hook clears its cursor and reloads snapshots. */
class PacketQueue<T> {
  private entries: Array<{ packet: Packet<T>; bytes: number }> = [];
  private bytes = 0;
  private ended = false;
  private failure: unknown;
  private waiting: {
    resolve: (packet: Packet<T> | undefined) => void;
    reject: (error: unknown) => void;
  } | null = null;

  push(packet: Packet<T>) {
    if (this.ended) return;
    const bytes = JSON.stringify(packet).length * 2;
    if (this.entries.length >= MAX_PACKETS || this.bytes + bytes > MAX_BUFFER_BYTES)
      throw resetError('The event consumer fell behind. Reload this view before resuming.');
    if (this.waiting) {
      const waiting = this.waiting;
      this.waiting = null;
      waiting.resolve(packet);
    } else {
      this.entries.push({ packet, bytes });
      this.bytes += bytes;
    }
  }

  fail(error: unknown) {
    this.failure = error;
    this.ended = true;
    this.entries = [];
    this.bytes = 0;
    this.waiting?.reject(error);
    this.waiting = null;
  }

  end(discard = false) {
    this.ended = true;
    if (discard) {
      this.entries = [];
      this.bytes = 0;
    }
    if (!this.entries.length) {
      this.waiting?.resolve(undefined);
      this.waiting = null;
    }
  }

  async take(): Promise<Packet<T> | undefined> {
    if (this.failure) throw this.failure;
    const entry = this.entries.shift();
    if (entry) {
      this.bytes -= entry.bytes;
      return entry.packet;
    }
    if (this.ended) return undefined;
    return new Promise((resolve, reject) => { this.waiting = { resolve, reject }; });
  }
}

/** Queue on every slot. The first grant wins synchronously and cancels the other
 * requests. Web Locks' queues plus finite leases give every waiting flow a turn. */
async function withSlot(locks: LockManager, signal: AbortSignal, work: () => Promise<void>) {
  const requests = Array.from({ length: SLOT_COUNT }, () => new AbortController());
  const abort = () => requests.forEach(request => request.abort());
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let claimed = false;
  let failure: unknown;
  try {
    await Promise.all(requests.map(async (request, index) => {
      try {
        await locks.request(PREFIX + 'slot:' + index, { signal: request.signal }, async () => {
          if (claimed || signal.aborted) return;
          claimed = true;
          requests.forEach((other, otherIndex) => { if (otherIndex !== index) other.abort(); });
          await work();
        });
      } catch (error) {
        if (!request.signal.aborted && !signal.aborted) failure ??= error;
      }
    }));
    if (failure) throw failure;
    if (!claimed && !signal.aborted) throw new Error('Event stream capacity is unavailable.');
  } finally {
    signal.removeEventListener('abort', abort);
    abort();
  }
}

function isMultiplexedEventTransport(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.querySelector('meta[name="crossnode-events-mux"]')?.getAttribute('content') === '1'
  );
}

let wsTransportCheck: (() => boolean) | null = null;

export function setWebSocketTransportCheck(fn: (() => boolean) | null): void {
  wsTransportCheck = fn;
}

export function isWebSocketEventTransport(): boolean {
  if (wsTransportCheck) return wsTransportCheck();
  return (
    typeof WebSocket === 'function' &&
    typeof document !== 'undefined' &&
    document.querySelector('meta[name="crossnode-ws-transport"]')?.getAttribute('content') === '1'
  );
}

type SharedSlotLease = {
  ready: Promise<void>;
  slotController: AbortController;
  acquireAbort: AbortController;
  members: Map<symbol, { rotate: () => void }>;
  pendingCount: number;
  granted: boolean;
  closed: boolean;
  releaseCheck: () => void;
};

let activeSharedSlot: SharedSlotLease | null = null;

/**
 * When the workbench server advertises `/api/v1/events/mux`, all active streams
 * in this tab multiplex over one HTTP SSE connection and therefore share one
 * Web Lock slot instead of consuming separate HTTP/1.1 slots per stream.
 */
async function withSharedMuxSlot(
  locks: LockManager,
  signal: AbortSignal,
  onRotate: () => void,
  work: (slotSignal: AbortSignal) => Promise<void>,
) {
  if (signal.aborted) return;
  let lease = activeSharedSlot;
  if (!lease || lease.closed) {
    let resolveReady!: () => void;
    let rejectReady!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    ready.catch(() => {});
    let releaseSlot!: () => void;
    const slotReleased = new Promise<void>((resolve) => {
      releaseSlot = resolve;
    });
    const created: SharedSlotLease = {
      ready,
      slotController: new AbortController(),
      acquireAbort: new AbortController(),
      members: new Map(),
      pendingCount: 0,
      granted: false,
      closed: false,
      releaseCheck: () => {
        if (created.granted && created.members.size === 0 && created.pendingCount === 0) {
          created.closed = true;
          if (activeSharedSlot === created) activeSharedSlot = null;
          releaseSlot();
        }
      },
    };
    activeSharedSlot = created;
    lease = created;

    void withSlot(locks, created.acquireAbort.signal, async () => {
      if (created.closed) return;
      created.granted = true;
      resolveReady();
      const rotateAll = () => {
        if (created.closed) return;
        created.closed = true;
        if (activeSharedSlot === created) activeSharedSlot = null;
        for (const member of created.members.values()) member.rotate();
        created.slotController.abort();
        if (created.members.size === 0 && created.pendingCount === 0) releaseSlot();
      };
      let timer: ReturnType<typeof setTimeout>;
      const expire = () => {
        if (created.closed || created.slotController.signal.aborted) return;
        if (typeof locks.query !== 'function') return rotateAll();
        locks.query().then(
          (state) => {
            if (created.closed || created.slotController.signal.aborted) return;
            if (state.pending?.some((request) => request.name?.startsWith(PREFIX + 'slot:')))
              rotateAll();
            else timer = setTimeout(expire, LEASE_MS);
          },
          () => {
            if (!created.closed && !created.slotController.signal.aborted) rotateAll();
          },
        );
      };
      timer = setTimeout(expire, LEASE_MS);
      try {
        created.releaseCheck();
        await slotReleased;
      } finally {
        clearTimeout(timer);
        created.closed = true;
        if (activeSharedSlot === created) activeSharedSlot = null;
        created.slotController.abort();
      }
    }).then(
      () => {
        if (!created.granted) {
          created.closed = true;
          if (activeSharedSlot === created) activeSharedSlot = null;
          rejectReady(new Error('Event stream capacity is unavailable.'));
        }
      },
      (error) => {
        if (!created.granted) {
          created.closed = true;
          if (activeSharedSlot === created) activeSharedSlot = null;
          rejectReady(error);
        }
      },
    );
  }

  const currentLease = lease;
  currentLease.pendingCount += 1;
  let abortedWhileWaiting = false;
  try {
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        abortedWhileWaiting = true;
        resolve();
        return;
      }
      const onAbort = () => {
        abortedWhileWaiting = true;
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      currentLease.ready.then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  } catch (error) {
    currentLease.pendingCount -= 1;
    if (
      !currentLease.granted &&
      currentLease.pendingCount === 0 &&
      currentLease.members.size === 0
    ) {
      currentLease.closed = true;
      if (activeSharedSlot === currentLease) activeSharedSlot = null;
      currentLease.acquireAbort.abort();
    }
    throw error;
  }
  currentLease.pendingCount -= 1;
  if (abortedWhileWaiting || signal.aborted || currentLease.closed) {
    if (
      !currentLease.granted &&
      currentLease.pendingCount === 0 &&
      currentLease.members.size === 0
    ) {
      currentLease.closed = true;
      if (activeSharedSlot === currentLease) activeSharedSlot = null;
      currentLease.acquireAbort.abort();
    } else {
      currentLease.releaseCheck();
    }
    return;
  }
  const memberId = Symbol();
  currentLease.members.set(memberId, { rotate: onRotate });
  try {
    await work(currentLease.slotController.signal);
  } finally {
    currentLease.members.delete(memberId);
    currentLease.releaseCheck();
  }
}

/** Wrap the SDK opener without changing the hook's reconnect/backoff policy.
 * Only snapshot-backed system/project streams are shared. Session/step/team
 * consumers keep their own replay cursors and only share the connection budget.
 * No Web Locks means no SSE: the caller reports non-live and uses its read poll. */
export async function* eventStreamTransport<T extends { sequence: number }>(
  name: string,
  open: EventStreamOpen<T>,
  after: number,
  signal: AbortSignal,
  onOpen: (metadata?: StreamMetadata) => void,
  options: StreamOptions,
  onState?: (state: EventTransportState) => void,
): AsyncGenerator<T> {
  let rotating = false;
  const notify = (state: EventTransportState) => {
    if (!signal.aborted && !rotating) onState?.(state);
  };
  if (signal.aborted) return;
  notify('connecting');

  if (isWebSocketEventTransport()) {
    const lifetime = new AbortController();
    const queue = new PacketQueue<T>();
    const stop = () => {
      lifetime.abort();
      queue.end(true);
    };
    signal.addEventListener('abort', stop, { once: true });
    if (typeof window !== 'undefined') window.addEventListener('pagehide', stop);
    let cursor = after;
    let epoch = options.epoch;
    let highWater: number | null = null;
    let live = false;
    const push = (packet: Packet<T>) => {
      try {
        queue.push(packet);
      } catch (error) {
        notify('retrying');
        queue.fail(error);
        lifetime.abort();
      }
    };
    const transport = (async () => {
      try {
        for await (const event of open(
          cursor,
          lifetime.signal,
          (value) => {
            if (lifetime.signal.aborted) return;
            highWater = value?.last_sequence ?? null;
            live = true;
            push({ type: 'open', metadata: value, highWater, shared: false });
          },
          {
            ...options,
            epoch,
            onReset: (event) => {
              if (lifetime.signal.aborted) return;
              highWater = 0;
              push({ type: 'reset', event });
            },
          },
        )) {
          if (lifetime.signal.aborted) break;
          highWater = Math.max(highWater ?? 0, event.sequence);
          push({ type: 'event', event });
        }
      } catch (error) {
        if (!lifetime.signal.aborted) queue.fail(error);
      } finally {
        live = false;
        notify('retrying');
        queue.end();
      }
    })();

    try {
      while (!signal.aborted) {
        const packet = await queue.take();
        if (!packet) break;
        if (packet.type === 'open') {
          const nextEpoch = packet.metadata?.epoch;
          if (nextEpoch) epoch = nextEpoch;
          onOpen(packet.metadata);
          if (lifetime.signal.aborted || !live) notify('retrying');
        } else if (packet.type === 'reset') {
          if (!options.onReset) throw resetError('Event history changed.');
          options.onReset(packet.event);
          cursor = 0;
          epoch = packet.event.epoch;
        } else {
          yield packet.event;
          cursor = Math.max(cursor, packet.event.sequence);
        }
      }
    } finally {
      lifetime.abort();
      queue.end(true);
      signal.removeEventListener('abort', stop);
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', stop);
      await transport;
      notify('retrying');
    }
    return;
  }

  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks?.request) {
    notify('retrying');
    throw new Error('Shared event capacity is unavailable; use snapshot polling.');
  }

  const lifetime = new AbortController();
  const queue = new PacketQueue<T>();
  const stop = () => { lifetime.abort(); queue.end(true); };
  signal.addEventListener('abort', stop, { once: true });
  // Release locks for normal navigation and the back-forward cache as well as
  // unmount. A crashed/closed document also releases its Web Locks in the UA.
  if (typeof window !== 'undefined') window.addEventListener('pagehide', stop);
  let cursor = after;
  let epoch = options.epoch;
  let channel: BroadcastChannel | null = null;
  if ((name === 'system' || name.startsWith('project:')) && typeof BroadcastChannel === 'function') {
    try { channel = new BroadcastChannel(PREFIX + name); } catch { /* bounded direct mode */ }
  }
  const id = crypto.randomUUID();
  let isOwner = false;
  let ownerLive = false;
  let metadata: StreamMetadata | undefined;
  let highWater: number | null = null;
  let remoteOwner: string | null = null;
  let receivedOpen = false;
  let lastSeen = Date.now();
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const fail = (error: unknown) => {
    notify('retrying');
    queue.fail(error);
    lifetime.abort();
  };
  const push = (packet: Packet<T>) => {
    try { queue.push(packet); } catch (error) { fail(error); }
  };
  const post = (packet: WirePayload<T>) => {
    if (!channel) return;
    try { channel.postMessage({ ...packet, version: 1, sender: id }); }
    catch { fail(resetError('The shared event channel failed. Reload this view.')); }
  };
  const publish = (packet: Packet<T>) => {
    push(packet);
    if (channel) post(packet);
  };

  const readOnce = async (sharedSlotSignal?: AbortSignal) => {
    notify('connecting');
    const lease = new AbortController();
    const abort = () => lease.abort();
    lifetime.signal.addEventListener('abort', abort, { once: true });
    sharedSlotSignal?.addEventListener('abort', abort, { once: true });
    if (lifetime.signal.aborted || sharedSlotSignal?.aborted) abort();
    // A lease only rotates when another flow (in any tab) is queued for a slot.
    // Rotating an uncontended stream every 12s only cost a reconnect and a catch-up
    // read; fairness needs the hand-over only while someone is waiting.
    const rotate = () => {
      rotating = true;
      lease.abort();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expire = () => {
      if (lease.signal.aborted) return;
      if (typeof locks.query !== 'function') return rotate();
      locks.query().then((state) => {
        if (lease.signal.aborted) return;
        if (state.pending?.some((request) => request.name?.startsWith(PREFIX + 'slot:'))) rotate();
        else timer = setTimeout(expire, LEASE_MS);
      }, () => {
        if (!lease.signal.aborted) rotate();
      });
    };
    if (!sharedSlotSignal) timer = setTimeout(expire, LEASE_MS);
    try {
      for await (const event of open(cursor, lease.signal, value => {
        if (lease.signal.aborted) return;
        metadata = value;
        highWater = value?.last_sequence ?? null;
        ownerLive = true;
        // The SDK already validates this owner's cursor. Only remote subscribers
        // need the extra late-join check (receive marks their packet shared).
        publish({ type: 'open', metadata: value, highWater, shared: false });
      }, {
        ...options,
        epoch,
        onReset: event => {
          if (lease.signal.aborted) return;
          highWater = 0;
          if (metadata) metadata = { ...metadata, epoch: event.epoch };
          publish({ type: 'reset', event });
        },
      })) {
        if (lease.signal.aborted) break;
        highWater = Math.max(highWater ?? 0, event.sequence);
        publish({ type: 'event', event });
      }
    } catch (error) {
      if (!lease.signal.aborted) throw error;
    } finally {
      ownerLive = false;
      if (timer !== undefined) clearTimeout(timer);
      lifetime.signal.removeEventListener('abort', abort);
      sharedSlotSignal?.removeEventListener('abort', abort);
      lease.abort();
      // The iterator has finished/cancelled before withSlot releases its lock.
      notify('retrying');
    }
  };

  const receive = (message: MessageEvent<Wire<T>>) => {
    const packet = message.data;
    if (!packet || packet.version !== 1 || typeof packet.sender !== 'string' || packet.sender === id)
      return;
    if (packet.target && packet.target !== id) return;
    if (packet.type === 'hello') {
      if (isOwner) post(ownerLive
        ? { type: 'open', metadata, highWater, shared: true, target: packet.sender }
        : { type: 'waiting', target: packet.sender });
      return;
    }
    if (isOwner || lifetime.signal.aborted) return;
    if (packet.type === 'waiting') {
      remoteOwner = packet.sender;
      receivedOpen = false;
      lastSeen = Date.now();
      notify('connecting');
    } else if (packet.type === 'open') {
      remoteOwner = packet.sender;
      receivedOpen = true;
      lastSeen = Date.now();
      push({ type: 'open', metadata: packet.metadata, highWater: packet.highWater, shared: true });
    } else if (packet.type === 'pulse') {
      if (remoteOwner === packet.sender) lastSeen = Date.now();
      if (!receivedOpen) post({ type: 'hello' });
      // A heartbeat alone never establishes a live backend stream.
    } else if (packet.sender === remoteOwner) {
      lastSeen = Date.now();
      if (packet.type === 'end') {
        receivedOpen = false;
        if (packet.rotated) rotating = true;
        else notify('retrying');
        if (packet.reset) queue.fail(resetError('Shared event history changed. Reload this view.'));
        else queue.end();
        lifetime.abort();
      } else if (receivedOpen && (packet.type === 'event' || packet.type === 'reset')) push(packet);
    }
  };

  if (channel) {
    channel.addEventListener('message', receive);
    heartbeat = setInterval(() => {
      if (isOwner) post({ type: 'pulse', live: ownerLive });
      else if (remoteOwner && Date.now() - lastSeen > STALE_MS) {
        notify('retrying');
        queue.end();
        lifetime.abort();
      } else if (!receivedOpen) post({ type: 'hello' });
    }, HEARTBEAT_MS);
    post({ type: 'hello' });
  }

  const runSlotted = () =>
    isMultiplexedEventTransport()
      ? withSharedMuxSlot(
          locks,
          lifetime.signal,
          () => {
            rotating = true;
          },
          (slotSignal) => readOnce(slotSignal),
        )
      : withSlot(locks, lifetime.signal, () => readOnce());

  const transport = (async () => {
    try {
      if (channel) {
        await locks.request(PREFIX + 'owner:' + name, { signal: lifetime.signal }, async () => {
          if (lifetime.signal.aborted) return;
          isOwner = true;
          receivedOpen = false;
          notify('connecting');
          post({ type: 'waiting' });
          let reset = false;
          try { await runSlotted(); }
          catch (error) {
            reset = error instanceof CrossnodeApiError && error.code === 'EVENT_STREAM_RESET';
            throw error;
          } finally {
            post({ type: 'end', reset, rotated: rotating });
            isOwner = false;
          }
        });
      } else await runSlotted();
    } catch (error) {
      if (!lifetime.signal.aborted) queue.fail(error);
    } finally {
      notify('retrying');
      queue.end();
    }
  })();

  try {
    while (!signal.aborted) {
      const packet = await queue.take();
      if (!packet) break;
      if (packet.type === 'open') {
        const nextEpoch = packet.metadata?.epoch;
        // Late snapshot subscribers do not inherit the owner's cursor. A new
        // source epoch or a cursor ahead of its history must reset before open.
        if (packet.shared && (
          (!!epoch && !!nextEpoch && epoch !== nextEpoch) ||
          (packet.highWater !== null && cursor > packet.highWater)
        )) {
          if (!nextEpoch || !options.onReset) throw resetError('Shared event history changed.');
          options.onReset({
            sequence: 0, kind: 'stream.reset', epoch: nextEpoch,
            payload: { reason: 'shared_stream_resync', previous_cursor: cursor },
            created_at: new Date().toISOString(),
          });
          cursor = 0;
        }
        if (nextEpoch) epoch = nextEpoch;
        onOpen(packet.metadata);
        if (lifetime.signal.aborted || (channel && !isOwner ? !receivedOpen : !ownerLive))
          notify('retrying');
      } else if (packet.type === 'reset') {
        if (!options.onReset) throw resetError('Event history changed.');
        options.onReset(packet.event);
        cursor = 0;
        epoch = packet.event.epoch;
      } else {
        yield packet.event;
        // Advance only after the hook had a chance to process the yielded event.
        cursor = Math.max(cursor, packet.event.sequence);
      }
    }
  } finally {
    lifetime.abort();
    queue.end(true);
    if (heartbeat !== undefined) clearInterval(heartbeat);
    signal.removeEventListener('abort', stop);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', stop);
    await transport;
    if (channel) {
      channel.removeEventListener('message', receive);
      channel.close();
    }
    if (rotating && !signal.aborted) options.onRotate?.();
    notify('retrying');
  }
}
