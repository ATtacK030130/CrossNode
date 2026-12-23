import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  MAX_LIST_CACHE_ENTRIES,
  cachedListsByPrefix,
  forgetCachedLists,
  prefetchList,
} from '../packages/workbench/src/lib-list-cache.ts';
import {
  MAX_CLAUDE_STREAM_CONTEXTS,
  MAX_LIVE_OVERLAYS,
  appendLiveStreamDelta,
  clearLiveStreamOverlay,
  extractLiveTextDelta,
  reconcileLiveStreamSnapshot,
  registerSharedSessionStream,
} from '../packages/workbench/src/lib-live-stream.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';
import {
  ConversationRuntimes,
  DEFAULT_LOCAL_IDLE_TIMEOUT_MS,
  SIDECAR_LOCAL_IDLE_TIMEOUT_MS,
  defaultResidentCapacity,
} from '../packages/coordinator/src/conversation-runtimes.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

const GIB = 1024 * 1024 * 1024;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

test('debug-avatar-trace diagnostic script is removed from source and app entrypoint', async () => {
  const tracePath = path.resolve('packages/workbench/src/debug-avatar-trace.ts');
  await assert.rejects(fs.stat(tracePath), { code: 'ENOENT' });
  const appSource = await fs.readFile(path.resolve('packages/workbench/src/app.tsx'), 'utf8');
  assert.equal(appSource.includes('debug-avatar-trace'), false);
});

test('lib-list-cache enforces bounded LRU eviction and promotes entries on cache hit', async (t) => {
  const prefix = 'longevity-lru-test:';
  t.after(() => forgetCachedLists(prefix));

  for (let i = 0; i < MAX_LIST_CACHE_ENTRIES; i++) {
    prefetchList(`${prefix}${i}`, async () => ({ id: i }));
  }
  await flushMicrotasks();
  assert.equal(cachedListsByPrefix(prefix).length, MAX_LIST_CACHE_ENTRIES);

  // Touch key 0 via prefetchList cache hit to promote it to most-recently-used.
  let loaderCalls = 0;
  prefetchList(`${prefix}0`, async () => {
    loaderCalls++;
    return { id: -1 };
  });
  assert.equal(loaderCalls, 0, 'cached key must not invoke loader on prefetch hit');

  // Insert 5 new keys; keys 1..5 (oldest untouched) must be evicted while key 0 survives.
  for (let i = MAX_LIST_CACHE_ENTRIES; i < MAX_LIST_CACHE_ENTRIES + 5; i++) {
    prefetchList(`${prefix}${i}`, async () => ({ id: i }));
  }
  await flushMicrotasks();

  const snapshot = cachedListsByPrefix<{ id: number }>(prefix);
  assert.equal(snapshot.length, MAX_LIST_CACHE_ENTRIES);
  const ids = new Set(snapshot.map((entry) => entry.id));
  assert.equal(ids.has(0), true, 'LRU-promoted oldest entry must survive eviction');
  for (let evicted = 1; evicted <= 5; evicted++) {
    assert.equal(ids.has(evicted), false, `untouched oldest entry ${evicted} must be evicted`);
  }
  for (let added = MAX_LIST_CACHE_ENTRIES; added < MAX_LIST_CACHE_ENTRIES + 5; added++) {
    assert.equal(ids.has(added), true, `newly inserted entry ${added} must be retained`);
  }
});

test('lib-live-stream bounds inactive overlays with LRU while protecting active shared streams', (t) => {
  const prefix = 'longevity-overlay-';
  const created: string[] = [];
  t.after(() => {
    for (const sid of created) clearLiveStreamOverlay(sid);
  });

  const activeSid = `${prefix}active`;
  created.push(activeSid);
  const releaseActive = registerSharedSessionStream(activeSid);
  t.after(() => releaseActive());
  reconcileLiveStreamSnapshot(activeSid, 'm-active', 'hello');

  const promotedSid = `${prefix}promoted`;
  created.push(promotedSid);
  reconcileLiveStreamSnapshot(promotedSid, 'm-promoted', 'keep');

  const evictedSid = `${prefix}oldest-inactive`;
  created.push(evictedSid);
  reconcileLiveStreamSnapshot(evictedSid, 'm-evicted', 'drop');

  // Fill to MAX_LIVE_OVERLAYS + 10 inactive entries, touching promotedSid near the end.
  for (let i = 0; i < MAX_LIVE_OVERLAYS + 10; i++) {
    if (i === MAX_LIVE_OVERLAYS - 5) {
      assert.equal(appendLiveStreamDelta(promotedSid, '!'), true);
    }
    const sid = `${prefix}filler-${i}`;
    created.push(sid);
    reconcileLiveStreamSnapshot(sid, `m-${i}`, `text-${i}`);
  }

  assert.equal(
    appendLiveStreamDelta(activeSid, ' world'),
    true,
    'active session with registered stream owner must never be evicted',
  );
  assert.equal(
    appendLiveStreamDelta(promotedSid, '!'),
    true,
    'recently updated inactive overlay must survive LRU eviction',
  );
  assert.equal(
    appendLiveStreamDelta(evictedSid, 'x'),
    false,
    'oldest untouched inactive overlay must be evicted past MAX_LIVE_OVERLAYS',
  );

  // Releasing the active stream makes it eligible for LRU eviction once newer entries arrive.
  releaseActive();
  for (let i = 0; i < MAX_LIVE_OVERLAYS; i++) {
    const sid = `${prefix}after-release-${i}`;
    created.push(sid);
    reconcileLiveStreamSnapshot(sid, `m-after-${i}`, `after-${i}`);
  }
  assert.equal(
    appendLiveStreamDelta(activeSid, ' after'),
    false,
    'previously active session becomes eligible for eviction after release',
  );

  // If > MAX_LIVE_OVERLAYS sessions are active simultaneously, none are evicted while active,
  // and releasing one immediately prunes the excess inactive entry.
  const bulkReleases: Array<() => void> = [];
  const bulkSids: string[] = [];
  t.after(() => {
    for (const rel of bulkReleases) rel();
  });
  for (let i = 0; i < MAX_LIVE_OVERLAYS + 2; i++) {
    const sid = `${prefix}bulk-active-${i}`;
    created.push(sid);
    bulkSids.push(sid);
    bulkReleases.push(registerSharedSessionStream(sid));
    reconcileLiveStreamSnapshot(sid, `m-bulk-${i}`, `bulk-${i}`);
  }
  assert.equal(
    appendLiveStreamDelta(bulkSids[0]!, ' still-live'),
    true,
    'oldest active overlay survives even when active count exceeds MAX_LIVE_OVERLAYS',
  );
  // Release bulkSids[1] (now the oldest active entry) -> immediate pruning drops it because size > MAX_LIVE_OVERLAYS.
  bulkReleases[1]!();
  assert.equal(
    appendLiveStreamDelta(bulkSids[1]!, ' gone'),
    false,
    'releasing an active stream while over cap immediately prunes the now-inactive entry',
  );
});

test('lib-live-stream bounds inactive claudeStreamContexts with LRU while protecting active sessions', (t) => {
  const prefix = 'longevity-claude-ctx-';
  const created: string[] = [];
  t.after(() => {
    for (const sid of created) clearLiveStreamOverlay(sid);
  });

  const userStart = (sid: string) => ({
    sequence: 1,
    session_id: sid,
    kind: 'stream.event',
    payload: {
      native: {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'm1', role: 'user' } },
      },
    },
    created_at: '2026-12-02T00:00:00Z',
  });
  const textDelta = (sid: string, text = 'ping') => ({
    sequence: 2,
    session_id: sid,
    kind: 'stream.event',
    payload: {
      native: {
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      },
    },
    created_at: '2026-12-02T00:00:01Z',
  });

  const activeSid = `${prefix}active`;
  created.push(activeSid);
  const releaseActive = registerSharedSessionStream(activeSid);
  t.after(() => releaseActive());
  extractLiveTextDelta(activeSid, userStart(activeSid));
  assert.deepEqual(extractLiveTextDelta(activeSid, textDelta(activeSid)), { kind: 'ignore' });

  const oldInactiveSid = `${prefix}old-inactive`;
  created.push(oldInactiveSid);
  extractLiveTextDelta(oldInactiveSid, userStart(oldInactiveSid));
  assert.deepEqual(extractLiveTextDelta(oldInactiveSid, textDelta(oldInactiveSid)), { kind: 'ignore' });

  for (let i = 0; i < MAX_CLAUDE_STREAM_CONTEXTS + 5; i++) {
    const sid = `${prefix}filler-${i}`;
    created.push(sid);
    extractLiveTextDelta(sid, userStart(sid));
  }

  // Active session still remembers suppressed=true.
  assert.deepEqual(
    extractLiveTextDelta(activeSid, textDelta(activeSid)),
    { kind: 'ignore' },
    'active Claude stream context must never be evicted',
  );
  // Old inactive session was evicted, so a new text_delta sees a fresh unsuppressed context.
  assert.deepEqual(
    extractLiveTextDelta(oldInactiveSid, textDelta(oldInactiveSid, 'fresh')),
    { kind: 'delta', text: 'fresh' },
    'oldest inactive Claude stream context must be evicted past MAX_CLAUDE_STREAM_CONTEXTS',
  );
});

test('providerCapabilities enables idle_retirement across all four providers', () => {
  for (const provider of ['claude', 'codex', 'dsh', 'antigravity'] as const) {
    assert.equal(
      providerCapabilities(provider).idle_retirement,
      true,
      `${provider} must advertise idle_retirement: true`,
    );
  }
});

test('defaultResidentCapacity scales cleanly with host RAM and preserves explicit constructor capacity', (t) => {
  assert.equal(defaultResidentCapacity(2 * GIB), 2);
  assert.equal(defaultResidentCapacity(4 * GIB), 2);
  assert.equal(defaultResidentCapacity(8 * GIB), 3);
  assert.equal(defaultResidentCapacity(Math.round(15.42 * GIB)), 4);
  assert.equal(defaultResidentCapacity(16 * GIB), 4);
  assert.equal(defaultResidentCapacity(24 * GIB), 8);
  assert.equal(defaultResidentCapacity(32 * GIB), 8);
  assert.equal(defaultResidentCapacity(0), 8);
  assert.equal(defaultResidentCapacity(Number.NaN), 8);

  const nodes = { validateRuntimeReadiness: undefined } as unknown as Nodes;
  const defaultPool = new ConversationRuntimes(nodes);
  const explicitPool = new ConversationRuntimes(nodes, 8);
  t.after(async () => {
    await defaultPool.close();
    await explicitPool.close();
  });

  assert.equal(defaultPool.nodeResidentCapacity('local'), defaultResidentCapacity(os.totalmem()));
  assert.equal(explicitPool.nodeResidentCapacity('local'), 8);
  assert.equal(defaultPool.localIdleTimeoutMs('chat-1'), DEFAULT_LOCAL_IDLE_TIMEOUT_MS);
  defaultPool.isSidecarConversation = (id) => id.startsWith('chat-call-');
  assert.equal(defaultPool.localIdleTimeoutMs('chat-call-1'), SIDECAR_LOCAL_IDLE_TIMEOUT_MS);
});

/** Most cases cover what happens once a chat is reclaimable, so they keep no core residents. */
function makeLocalFixture(t: TestContext, localIdleTimeoutMs = 60, coreResidents = 0) {
  const nodes = { live: new Map(), validateRuntimeReadiness: undefined } as unknown as Nodes;
  const pool = new ConversationRuntimes(nodes, 4, { localIdleTimeoutMs, coreResidents });
  const internal = pool as any;
  const dropped: Array<{ key: string; confirmedStop: boolean }> = [];
  pool.canHibernateRuntime = () => ({ allowed: true, reason: 'settled' });
  internal.drop = async (entry: any, confirmedStop = false) => {
    dropped.push({ key: entry.key, confirmedStop });
    internal.clearLocalIdleTimer(entry);
    entry.alive = false;
    if (internal.entries.get(entry.key) === entry) internal.entries.delete(entry.key);
  };
  const addLocal = (
    key: string,
    provider: 'antigravity' | 'codex' | 'dsh' | 'claude',
    patch: Record<string, unknown> = {},
  ) => {
    const entry: any = {
      key,
      node: 'local',
      provider,
      durable: false,
      alive: true,
      preparing: false,
      closing: undefined,
      transportLost: false,
      active: undefined,
      lastSessionId: `turn-${key}`,
      completedNativeId: provider === 'dsh' ? undefined : `native-${key}`,
      idleAt: Date.now() - localIdleTimeoutMs - 10,
      host: { config: { workspace: { id: 'project' } }, shutdownHooks: new Set() },
      shutdown: async () => {},
      readyReject: () => {},
      ...patch,
    };
    internal.entries.set(key, entry);
    return entry;
  };
  t.after(async () => {
    await pool.close();
  });
  return { pool, internal, dropped, addLocal };
}

for (const provider of ['antigravity', 'codex', 'dsh', 'claude'] as const) {
  test(`local ${provider} runtime retires cleanly after localIdleTimeoutMs when settled`, async (t) => {
    const f = makeLocalFixture(t, 40);
    const entry = f.addLocal(`chat-${provider}`, provider, { idleAt: Date.now() });
    f.internal.scheduleLocalIdleRetirement(entry);

    assert.equal(f.internal.entries.has(entry.key), true, 'must stay warm before timeout elapses');
    await delay(90);
    assert.equal(f.internal.entries.has(entry.key), false, 'must retire after idle timeout');
    assert.deepEqual(f.dropped, [{ key: entry.key, confirmedStop: true }]);
  });
}

test('local idle retirement protects active turns, pending controls, unconfirmed native IDs, and business blockers', async (t) => {
  const f = makeLocalFixture(t, 40);

  const busyCases: Array<[string, Record<string, unknown>]> = [
    ['active-turn', { active: { id: 'running' } }],
    ['preparing', { preparing: true }],
    ['mcp-maintenance', { mcpMaintenance: Promise.resolve() }],
    ['mcp-request', { mcpRequests: new Map([['r1', {}]]) }],
    ['mcp-oauth', { mcpOAuthPending: new Map([['o1', Promise.resolve()]]) }],
    ['catalog-request', { catalogRequests: new Map([['c1', {}]]) }],
    ['account-request', { accountRequests: new Map([['a1', {}]]) }],
    ['pending-control', { controls: new Map([['k1', { pending: true }]]) }],
    ['pending-interrupt', { interrupt: { pending: true } }],
    ['missing-native-id', { completedNativeId: undefined }],
  ];

  for (const [label, patch] of busyCases) {
    const entry = f.addLocal(label, 'antigravity', patch);
    assert.equal(
      await f.internal.retireLocalIdle(entry),
      false,
      `${label} must not be retired while in-use or unconfirmed`,
    );
    assert.equal(f.internal.entries.has(label), true);
  }
  assert.deepEqual(f.dropped, []);

  // Settled (non-pending) control record does NOT block retirement.
  const settledControl = f.addLocal('settled-control', 'antigravity', {
    controls: new Map([['old', { pending: false }]]),
  });
  assert.equal(await f.internal.retireLocalIdle(settledControl), true);
  assert.equal(f.internal.entries.has('settled-control'), false);

  // Business blocker (e.g., pending approval) defers retirement until cleared, then retires cleanly.
  let blocked = true;
  f.pool.canHibernateRuntime = () =>
    blocked ? { allowed: false, reason: 'approval_pending' } : { allowed: true, reason: 'settled' };
  const approvalEntry = f.addLocal('approval-wait', 'codex', { idleAt: Date.now() });
  f.internal.scheduleLocalIdleRetirement(approvalEntry);
  await delay(90);
  assert.equal(f.internal.entries.has('approval-wait'), true, 'approval_pending must defer idle retirement');

  blocked = false;
  await delay(100);
  assert.equal(
    f.internal.entries.has('approval-wait'),
    false,
    'deferred local idle check must retire once approval clears',
  );
});

test('local idle retirement fences racing input so new turn waits and dispatches once cleanly', async (t) => {
  const f = makeLocalFixture(t, 60);
  const entry = f.addLocal('race-agy', 'antigravity');
  const finishDrop = deferred<void>();
  let dropStarted = false;
  f.internal.drop = async (target: any) => {
    dropStarted = true;
    await finishDrop.promise;
    target.alive = false;
    f.internal.entries.delete(target.key);
  };

  const retiring = f.internal.retireLocalIdle(entry);
  await flushMicrotasks();
  assert.equal(dropStarted, true);

  const dispatched: string[] = [];
  f.internal.runOwned = async (options: any) => {
    dispatched.push(options.prompt);
  };
  const running = f.pool.run({
    conversationId: 'race-agy',
    args: { provider: 'antigravity', node_id: 'local' },
    prompt: 'follow-up turn',
    signal: new AbortController().signal,
  } as any);
  await flushMicrotasks();
  assert.deepEqual(dispatched, [], 'new turn must wait for in-flight local retirement');

  finishDrop.resolve();
  assert.equal(await retiring, true);
  await running;
  assert.deepEqual(dispatched, ['follow-up turn']);
});

test('the open chat and the three most recent ones outlive the idle timeout; older, side and standby ones do not', async (t) => {
  const f = makeLocalFixture(t, 40, 4);
  const now = Date.now();
  f.pool.isSidecarConversation = (id) => id === 'side';
  f.pool.warmPoolEvictionScore = (id) => (id === 'standby' ? -5 : 0);
  const keys = ['open', 'older', 'c', 'b', 'a', 'side', 'standby'];
  keys.forEach((key, i) => f.addLocal(key, 'claude', { idleAt: now - 10_000 + i }));
  f.internal.lastSelected = 'open';
  for (const entry of [...f.internal.entries.values()]) f.internal.scheduleLocalIdleRetirement(entry);
  await delay(400);
  assert.deepEqual([...f.internal.entries.keys()].sort(), ['a', 'b', 'c', 'open']);
  // Displaced by newer chats, a former core chat becomes reclaimable again.
  f.addLocal('newer', 'claude', { idleAt: Date.now() });
  await delay(400);
  assert.equal(f.internal.entries.has('c'), false);
  assert.equal(f.internal.entries.has('open'), true);
});

test('running processes take no idle allowance, and idle ones beyond eight go oldest first', async (t) => {
  const f = makeLocalFixture(t, 60_000, 4);
  for (let i = 0; i < 6; i++) f.addLocal('running-' + i, 'codex', { active: { id: 'turn' }, idleAt: 1 });
  for (let i = 0; i < 8; i++) f.addLocal('idle-' + i, 'codex', { idleAt: 1000 + i });
  await f.internal.trimIdleResidents('local');
  assert.equal(f.internal.entries.size, 14);
  f.addLocal('idle-8', 'codex', { idleAt: 2000 });
  f.addLocal('remote', 'codex', { node: 'vps', idleAt: 1 });
  await f.internal.trimIdleResidents('local');
  assert.deepEqual(f.dropped.map((item) => item.key), ['idle-0']);
  assert.equal(f.internal.entries.has('remote'), true, 'each node has its own allowance');
});

test('a retired process reports why, without content', async (t) => {
  const nodes = { live: new Map(), validateRuntimeReadiness: undefined } as unknown as Nodes;
  const pool = new ConversationRuntimes(nodes, 4, { localIdleTimeoutMs: null });
  t.after(() => pool.close());
  const internal = pool as any;
  const reports: any[] = [];
  pool.onResidentRetired = (retirement) => reports.push(retirement);
  pool.canHibernateRuntime = () => ({ allowed: true, reason: 'settled' });
  internal.entries.set('chat', { key: 'chat', node: 'local', provider: 'claude', alive: true, directory: os.tmpdir() + '/absent-runtime',
    lease: 'lease', idleAt: Date.now() - 5000, lastSessionId: 'turn', completedNativeId: 'native',
    host: { shutdownHooks: new Set() }, readyReject: () => {}, transport: { close: async () => {} } });
  assert.equal(await internal.retireLocalIdle(internal.entries.get('chat'), 'capacity'), true);
  assert.equal(reports.length, 1);
  assert.ok(reports[0].idle_ms >= 5000);
  assert.deepEqual({ ...reports[0], idle_ms: 0 },
    { conversation_id: 'chat', node_id: 'local', provider: 'claude', reason: 'capacity', idle_ms: 0, unused: false });
});

test('capacity favors active selection, repeated visits and a confirmed reusable CLI over an unused spare',async t=>{
  const {pool,internal,addLocal,dropped}=makeLocalFixture(t);
  const now=Date.now();
  const spare=addLocal('unused','codex',{prewarm:{},lastSessionId:undefined,completedNativeId:undefined,directory:'warm',idleAt:now});
  const claimed=addLocal('claimed','codex',{prewarm:{},lastSessionId:undefined,completedNativeId:undefined,directory:'other'});
  internal.freshPreparations.set(spare.key,{directory:'warm',mode:'resume',claimed:false});
  internal.freshPreparations.set(claimed.key,{directory:'other',mode:'resume',claimed:true});
  const observations:any[]=[];
  pool.canHibernateRuntime=input=>{observations.push(input);return {allowed:true,reason:'settled'}};
  addLocal('unproven','dsh',{idleAt:now});
  addLocal('older','codex',{idleAt:now-10000});
  const frequent=addLocal('frequent','claude');
  const focus=addLocal('focused','codex');
  for(let i=0;i<5;i++){pool.noteResidentSelection('frequent');pool.noteResidentSelection('focused')}
  frequent.idleAt=now-30000;focus.idleAt=now-40000;
  try {
    for(const count of [5,4,3,2])await internal.trimResidentCapacity(count);
    assert.deepEqual(dropped.map(d=>d.key),['unused','unproven','older','frequent']);
    assert.equal(observations[0].unclaimedResumePrewarm,true);
    assert.ok(internal.entries.has('claimed')&&internal.entries.has('focused'));
  } finally { internal.freshPreparations.clear(); }
});

test('stale selections return to LRU and cannot defeat existing warm-pool tiers',async t=>{
  const {pool,internal,addLocal,dropped}=makeLocalFixture(t);
  const old=addLocal('stale','codex');addLocal('ordinary','codex');
  addLocal('lower','codex');
  pool.noteResidentSelection('stale');old.selectedAt=Date.now()-310000;old.idleAt=1;
  pool.noteResidentSelection('lower');
  pool.warmPoolEvictionScore=id=>id==='lower'?-1:0;
  await internal.trimResidentCapacity(2);await internal.trimResidentCapacity(1);
  assert.deepEqual(dropped.map(d=>d.key),['lower','stale']);
});

test('trimResidentCapacity respects canHibernateRuntime for local runtimes of all providers', async (t) => {
  const f = makeLocalFixture(t, 60_000);
  f.addLocal('local-protected', 'antigravity', { idleAt: 100 });
  f.addLocal('local-reclaimable-agy', 'antigravity', { idleAt: 200 });
  f.addLocal('local-reclaimable-claude', 'claude', { idleAt: 300 });
  f.pool.canHibernateRuntime = ({ conversationId }) => ({
    allowed: conversationId !== 'local-protected',
    reason: conversationId === 'local-protected' ? 'subagent_unsettled' : 'settled',
  });

  await f.internal.trimResidentCapacity(0);
  assert.equal(f.internal.entries.has('local-protected'), true, 'protected local runtime must remain');
  assert.equal(f.internal.entries.has('local-reclaimable-agy'), false, 'eligible local antigravity must be evicted');
  assert.equal(f.internal.entries.has('local-reclaimable-claude'), false, 'eligible local claude must be evicted');
});

test('trimResidentCapacity does not leak settled trimmingEntries or spin when canHibernateRuntime synchronously denies a durable/remote runtime', async (t) => {
  const f = makeLocalFixture(t, 60_000);
  f.addLocal('remote-protected', 'antigravity', {
    node: 'node-remote-1',
    durable: true,
    idleAt: 100,
  });
  f.addLocal('local-reclaimable', 'codex', {
    node: 'local',
    durable: false,
    idleAt: 200,
  });
  f.pool.canHibernateRuntime = ({ conversationId }) => ({
    allowed: conversationId !== 'remote-protected',
    reason: conversationId === 'remote-protected' ? 'subagent_unsettled' : 'settled',
  });

  // Excess of 1 with target=1 (2 entries -> picks oldest 'remote-protected' first).
  // Previously, the async IIFE finished synchronously without hitting await, so finally ran
  // before trimmingEntries.set(entry, task), leaking an already-resolved Promise into
  // trimmingEntries and deadlocking the while loop in an infinite microtask spin.
  await f.internal.trimResidentCapacity(1);
  assert.equal(f.internal.trimmingEntries.size, 0, 'trimmingEntries must have no leaked settled promises');
  assert.equal(f.internal.entries.has('remote-protected'), true, 'protected remote durable runtime must remain');
  assert.equal(f.internal.entries.has('local-reclaimable'), false, 'next eligible runtime must be evicted');

  // Calling trimResidentCapacity again when only the protected remote runtime remains must terminate cleanly.
  await f.internal.trimResidentCapacity(0);
  assert.equal(f.internal.trimmingEntries.size, 0);
  assert.equal(f.internal.entries.has('remote-protected'), true);
});
