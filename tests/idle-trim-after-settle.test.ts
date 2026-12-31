import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

const GIB = 1024 ** 3;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function tick() {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}
const names = (prefix: string, count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => prefix + '-' + (i + from));

/** Real capacity accounting and retirement; only the processes and the turn records are stand-ins. */
function fixture(t: TestContext) {
  const configuration = { id: 'vps', remote_platform: 'linux', remote_root: '/owned', username: 'root', execution_user: 'dev' };
  const nodes = { live: new Map([['vps', {}]]), config: () => configuration } as unknown as Nodes;
  const pool = new ConversationRuntimes(nodes, 8, { localIdleTimeoutMs: null });
  const internal = pool as any;
  const live = new Set<string>();
  const denied = new Set<string>();
  const stopping: string[] = [];
  const retired: string[] = [];
  const state = { gate: Promise.resolve(), parallel: 0, maxParallel: 0 };
  // A failed assertion must not leave the pool's own close waiting for a held step.
  const ended = deferred();
  const started = Date.now() - 1_000_000;
  let clock = 0;
  pool.isSessionLive = (id) => live.has(id);
  pool.canHibernateRuntime = ({ conversationId, sessionId }) =>
    sessionId && live.has(sessionId)
      ? { allowed: false, reason: 'turn_unsettled' }
      : { allowed: !denied.has(conversationId), reason: 'test' };
  pool.onResidentRetired = (retirement) => retired.push(retirement.conversation_id);
  const add = (key: string, node = 'local', patch: Record<string, unknown> = {}) => {
    const stop = async () => {
      stopping.push(key);
      state.maxParallel = Math.max(state.maxParallel, ++state.parallel);
      await Promise.race([state.gate, ended.promise]);
      state.parallel--;
      return true;
    };
    const remote = node !== 'local';
    const entry: any = {
      key, node, provider: 'claude', directory: '/runtime/' + key, lease: 'lease-' + key,
      durable: remote, alive: true, preparing: false, closing: undefined, transportLost: false, active: undefined,
      ...(remote ? { observerConnected: true, idleRetirementSupported: true } : {}),
      idleAt: started + ++clock, lastSessionId: 'turn-' + key, completedNativeId: 'native-' + key,
      host: { config: { workspace: { id: 'project' } }, shutdownHooks: new Set() },
      shutdown: async () => {}, readyReject: () => {},
      transport: remote ? { closeIfIdle: stop, close: async () => {} } : { close: stop },
      ...patch,
    };
    internal.entries.set(key, entry);
    return entry;
  };
  /** The process is done, but its session record is still being cleaned up. */
  const finish = (key: string) => {
    const entry = internal.entries.get(key);
    entry.active = undefined;
    entry.idleAt = started + ++clock;
    live.add(entry.lastSessionId);
  };
  const settle = (key: string) => {
    const entry = internal.entries.get(key);
    live.delete(entry.lastSessionId);
    pool.requestIdleTrim(entry.node);
  };
  /** Reads the title from this chat's process until the returned function answers. */
  const readTitle = (key: string) => {
    const answer = deferred(), requests = new Map<string, unknown>();
    const finish = () => {
      requests.delete('read');
      answer.resolve();
    };
    requests.set('read', { done: Promise.race([answer.promise, ended.promise]), finish });
    internal.entries.get(key).metadataRequests = requests;
    return finish;
  };
  const trimmed = () => Promise.all([...internal.idleTrims.values()].map((trim: any) => trim.running));
  t.after(async () => {
    ended.resolve();
    internal.entries.clear();
    await pool.close();
  });
  return { pool, internal, denied, stopping, retired, state, add, finish, settle, readTitle, trimmed,
    keys: () => [...internal.entries.keys()] as string[] };
}

test('ten turns ending together settle at eight idle processes without waiting for any shutdown', async (t) => {
  const f = fixture(t), shutdown = deferred();
  f.state.gate = shutdown.promise;
  const chats = names('chat', 10);
  for (const key of chats) f.add(key, 'local', { active: { id: 'turn-' + key } });
  for (const key of chats) f.finish(key);
  f.pool.requestIdleTrim('local');
  await f.trimmed();
  assert.deepEqual(f.stopping, [], 'nothing is reclaimable while the turns are still being settled');
  for (const key of chats) f.settle(key);
  await tick();
  assert.deepEqual(f.stopping, ['chat-0', 'chat-1']);
  assert.deepEqual(f.retired, [], 'every turn has already moved on while these two are still shutting down');
  shutdown.resolve();
  await f.trimmed();
  assert.deepEqual(f.keys(), chats.slice(2));
});

test('turns ending together share one pass, so shutdowns stay limited to three at a time', async (t) => {
  const f = fixture(t), shutdown = deferred();
  f.state.gate = shutdown.promise;
  const chats = names('chat', 30);
  for (const key of chats) f.add(key);
  for (const key of chats) f.settle(key);
  await tick();
  assert.equal(f.stopping.length, 3);
  shutdown.resolve();
  await f.trimmed();
  assert.equal(f.state.maxParallel, 3);
  assert.deepEqual(f.keys(), chats.slice(22));
});

test('a request made during a pass is neither lost nor counted twice', async (t) => {
  const f = fixture(t), shutdown = deferred();
  f.state.gate = shutdown.promise;
  for (const key of names('chat', 9)) f.add(key);
  f.settle('chat-8');
  await tick();
  for (const key of names('chat', 2, 9)) {
    f.add(key);
    f.settle(key);
  }
  await tick();
  assert.deepEqual(f.stopping, ['chat-0'], 'the running pass finishes before the next one looks again');
  shutdown.resolve();
  await f.trimmed();
  assert.deepEqual([...f.retired].sort(), names('chat', 3), 'parallel shutdowns may end in any order');
  assert.deepEqual(f.keys(), names('chat', 8, 3));
});

test('a finished side chat goes itself instead of pushing out the open or another ordinary chat', async (t) => {
  const f = fixture(t);
  f.pool.isSidecarConversation = (id) => id === 'side';
  for (const key of ['open', ...names('chat', 7)]) f.add(key);
  f.internal.lastSelected = 'open';
  f.add('side', 'local', { active: { id: 'turn-side' } });
  f.finish('side');
  f.settle('chat-6');
  await f.trimmed();
  assert.deepEqual(f.retired, [], 'an unsettled turn must not cost another chat its process');
  f.settle('side');
  await f.trimmed();
  assert.deepEqual(f.retired, ['side']);
});

test('processes whose titles are still being read are reclaimed once the reads end, not replaced by older chats', async (t) => {
  const f = fixture(t);
  f.pool.isSidecarConversation = (id) => id.startsWith('side');
  for (const key of [...names('chat', 8), ...names('side', 3)]) f.add(key);
  const first = f.readTitle('side-0'), second = f.readTitle('side-1');
  f.settle('side-0');
  f.settle('side-1');
  await tick();
  assert.deepEqual(f.stopping, []);
  first();
  await tick();
  assert.deepEqual(f.stopping, [], 'the pass waits for every title being read when it started');
  const shutdown = deferred();
  f.state.gate = shutdown.promise;
  second();
  await tick();
  assert.deepEqual(f.stopping, names('side', 3));
  // A fourth side chat ends while those three are shutting down.
  f.add('side-3');
  const late = f.readTitle('side-3');
  f.settle('side-3');
  shutdown.resolve();
  for (const deadline = Date.now() + 5000; f.retired.length < 3 && Date.now() < deadline;) await tick();
  await tick();
  assert.deepEqual([...f.retired].sort(), names('side', 3));
  assert.deepEqual(f.stopping, names('side', 3), 'an unanswered title read must not cost another chat its process');
  late();
  await f.trimmed();
  assert.deepEqual([...f.retired].sort(), names('side', 4));
  assert.deepEqual(f.keys(), names('chat', 8));
});

test('titles read one after another cannot put off reclaiming, and closing does not wait for them', async (t) => {
  const f = fixture(t);
  for (const key of names('chat', 10)) f.add(key);
  const first = f.readTitle('chat-8');
  f.settle('chat-8');
  await tick();
  f.readTitle('chat-9');
  first();
  await tick();
  assert.deepEqual(f.stopping, ['chat-0'], 'the read that started later is not waited for');
  await f.trimmed();
  f.settle('chat-9');
  await tick();
  const outcome = await Promise.race([
    f.pool.close().then(() => 'closed'),
    new Promise((resolve) => setTimeout(resolve, 3000, 'still waiting').unref()),
  ]);
  assert.equal(outcome, 'closed');
});

test('after a turn the open chat stays when nothing else can go, and gives way to nothing older once something can', async (t) => {
  const f = fixture(t);
  for (const key of names('blocked', 8)) {
    f.add(key);
    f.denied.add(key);
  }
  f.add('open', 'local', { active: { id: 'turn-open' } });
  f.internal.lastSelected = 'open';
  f.finish('open');
  f.settle('open');
  await f.trimmed();
  assert.deepEqual(f.retired, []);
  f.denied.clear();
  f.settle('open');
  await f.trimmed();
  assert.deepEqual(f.retired, ['blocked-0']);
});

test('a small remote keeps the open chat after a turn, but a launch may still take its place', async (t) => {
  const f = fixture(t);
  f.pool.nodeMemoryBytes = () => ({ total_bytes: 2 * GIB, available_bytes: GIB });
  for (const key of ['blocked-0', 'blocked-1']) {
    f.add(key, 'vps');
    f.denied.add(key);
  }
  f.add('open', 'vps');
  f.internal.lastSelected = 'open';
  f.settle('open');
  await f.trimmed();
  assert.deepEqual(f.retired, []);
  await f.internal.trimResidentCapacity(1, 'vps');
  assert.deepEqual(f.retired, ['open']);
});

test('a small remote still counts running processes after a turn', async (t) => {
  const f = fixture(t);
  f.pool.nodeMemoryBytes = () => ({ total_bytes: 8 * GIB, available_bytes: GIB });
  f.add('open', 'vps');
  f.internal.lastSelected = 'open';
  for (const key of names('idle', 3)) f.add(key, 'vps');
  for (const key of names('running', 2)) f.add(key, 'vps', { active: { id: 'turn' } });
  f.settle('idle-2');
  await f.trimmed();
  assert.deepEqual(f.retired, ['idle-0'], 'six processes come down to the limit of five');
});

test('Swarm members of the current round outlast older ordinary chats, never the open one', async (t) => {
  const mixed = fixture(t);
  mixed.pool.warmPoolEvictionScore = (id) => (id.startsWith('worker') ? 200 : 0);
  for (const key of [...names('worker', 5), ...names('chat', 4)]) mixed.add(key);
  mixed.settle('worker-4');
  await mixed.trimmed();
  assert.deepEqual(mixed.retired, ['chat-0']);

  const crowded = fixture(t);
  crowded.pool.warmPoolEvictionScore = mixed.pool.warmPoolEvictionScore;
  for (const key of [...names('worker', 8), 'open']) crowded.add(key);
  crowded.internal.lastSelected = 'open';
  crowded.settle('open');
  await crowded.trimmed();
  assert.deepEqual(crowded.retired, ['worker-0']);
});

test('input racing the after-turn pass is dispatched once, whichever comes first', async (t) => {
  const f = fixture(t), shutdown = deferred(), turn = deferred();
  f.state.gate = shutdown.promise;
  const sent: string[] = [];
  f.internal.runOwned = async (options: any) => {
    sent.push(options.prompt);
    if (options.prompt === 'first') await turn.promise;
  };
  const send = (conversationId: string, prompt: string) =>
    f.pool.run({ conversationId, prompt, args: { provider: 'claude', node_id: 'local' },
      signal: new AbortController().signal } as any);
  for (const key of names('chat', 9)) f.add(key);
  const first = send('chat-0', 'first');
  f.settle('chat-8');
  await tick();
  assert.deepEqual(f.stopping, ['chat-1'], 'a chat that already has new input is passed over');
  const second = send('chat-1', 'second');
  await tick();
  assert.deepEqual(sent, ['first'], 'new input waits for the shutdown already under way');
  shutdown.resolve();
  await second;
  turn.resolve();
  await first;
  await f.trimmed();
  assert.deepEqual(sent, ['first', 'second']);
  assert.deepEqual(f.retired, ['chat-1']);
});

test('without a finished turn nothing is reclaimed, including a chat prepared ahead of its first message', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t);
  for (const key of names('chat', 9)) f.add(key);
  f.add('prepared', 'local', { prewarm: { input: {} }, lastSessionId: undefined, completedNativeId: undefined });
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  await tick();
  assert.deepEqual(f.stopping, []);
});

test('shutdown waits for a remote retirement already under way and starts no new one', async (t) => {
  const f = fixture(t), shutdown = deferred();
  f.pool.nodeMemoryBytes = () => ({ total_bytes: 8 * GIB, available_bytes: GIB });
  f.state.gate = shutdown.promise;
  for (const key of names('chat', 7)) f.add(key, 'vps');
  f.settle('chat-6');
  await tick();
  assert.deepEqual(f.stopping, ['chat-0', 'chat-1']);
  let closed = false;
  const closing = f.pool.close().then(() => {
    closed = true;
  });
  await tick();
  assert.equal(closed, false);
  shutdown.resolve();
  await closing;
  assert.equal(f.state.parallel, 0);
  assert.deepEqual(f.keys(), []);
  const retired = [...f.retired];
  f.pool.requestIdleTrim('vps');
  assert.equal(f.internal.idleTrims.size, 0);
  await tick();
  assert.deepEqual(f.retired, retired);
  assert.deepEqual(f.stopping, ['chat-0', 'chat-1']);
});

test('a failed pass never reaches the caller and does not block the next one', async (t) => {
  const f = fixture(t);
  for (const key of names('chat', 9)) f.add(key, 'vps');
  f.pool.nodeMemoryBytes = () => {
    throw new Error('Synthetic telemetry failure');
  };
  f.settle('chat-8');
  await f.trimmed();
  assert.deepEqual(f.retired, []);
  f.pool.nodeMemoryBytes = undefined;
  f.settle('chat-8');
  await f.trimmed();
  assert.deepEqual(f.retired, ['chat-0']);
});
