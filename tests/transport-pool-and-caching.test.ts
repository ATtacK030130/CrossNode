import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CrossnodeClient } from '../packages/client/src/index.ts';
import type { StreamMetadata, StreamReset } from '../packages/client/src/index.ts';
import type { HostConfig } from '../packages/contracts/src/index.ts';
import { HostCheckouts } from '../packages/p0-host/src/checkouts.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { canonical, hash, tokenHash } from '../packages/p0-host/src/hash.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import {
  EVENT_TRANSPORT_SLOT_COUNT,
  eventStreamTransport,
} from '../packages/workbench/src/lib-event-transport.ts';

/**
 * In-process Host + WorkbenchServer fixture that does not spawn external shell
 * processes (icacls/powershell), so it runs cleanly inside restricted sandboxes.
 */
async function setupInProcessServer(t: test.TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-transport-'));
  const root = path.join(dir, 'project');
  const state = path.join(dir, 'state');
  const assetsRoot = path.join(dir, 'assets');
  const connDir = path.join(dir, 'conn');
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(state, { recursive: true });
  await fs.mkdir(assetsRoot, { recursive: true });
  await fs.mkdir(connDir, { recursive: true });
  await fs.writeFile(
    path.join(assetsRoot, 'index.html'),
    '<!doctype html><html><head></head><body><div id="root"></div></body></html>',
  );
  const token = randomBytes(32).toString('base64url');
  const config: HostConfig = {
    protocol_version: '0.1',
    node_id: 'windows-local-p0',
    workspace: { id: 'p0-workspace', root },
    state_dir: state,
    port: 0,
    acknowledge_p0_limits: true,
    command_slots: 2,
    grants: [
      {
        id: 'p0-developer',
        token_hash: tokenHash(token),
        session_id: 'p0-session',
        workspace_id: 'p0-workspace',
        modes: ['read', 'edit', 'execute'],
        expires_at: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
        command_profiles: [],
        visual_origins: [],
      },
    ],
    command_profiles: [],
  };
  const files = await Files.open(root, { allowProjectEnvFiles: () => false });
  const store = new Store(path.join(state, 'operations.sqlite'));
  store.transaction(() => {
    const bind = (key: string, value: string) => {
      store.db.prepare('INSERT OR IGNORE INTO metadata(key,value) VALUES(?,?)').run(key, value);
    };
    bind('schema', '1');
    bind('workspace', config.workspace.id);
    bind('node', config.node_id);
    bind('root', files.rootIdentity);
    bind('path', files.root);
    for (const grant of config.grants) {
      bind(
        'grant:' + grant.id,
        hash(
          canonical({
            token_hash: grant.token_hash,
            workspace_id: grant.workspace_id,
            session_id: grant.session_id,
          }),
        ),
      );
    }
  });
  store.recover();
  const checkouts = new HostCheckouts(store.db, config.workspace.id, state, files);
  await checkouts.ensurePrimary();
  const host = new (Host as unknown as new (...args: unknown[]) => Host)(
    config,
    files,
    checkouts,
    store,
    { close: async () => {} },
  );
  await host.listen();
  const server = new WorkbenchServer(host, {
    assetsRoot,
    connectionServiceDirectory: connDir,
    allowQuotaReads: false,
  });
  const launch = await server.listen();
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  t.after(async () => {
    await server.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const call = async (method: string, params: unknown, id = randomUUID()) => {
    const response = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        cookie,
        origin: launch.endpoint,
        'Content-Type': 'application/json',
        'X-Crossnode-Control': '1',
      },
      body: JSON.stringify({ api_version: '1', request_id: id, method, params }),
    });
    return response.json();
  };
  return {
    dir,
    host,
    server,
    endpoint: launch.endpoint,
    cookie,
    projectId: config.workspace.id,
    call,
  };
}

async function nextEventWithTimeout<T>(
  iterator: AsyncIterator<T>,
  timeoutMs = 5_000,
): Promise<IteratorResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out waiting for stream event')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

test('A retired team subscription does not block an ordinary SSE channel in the same request', async (t) => {
  const f = await setupInProcessServer(t);
  const url = new URL(f.endpoint + '/api/v1/events/mux');
  url.searchParams.set('channels', JSON.stringify([
    { id: 'legacy', source: 'team', target: 'old-team', after: 0 },
    { id: 'system', source: 'system', after: 0 },
  ]));
  const response = await fetch(url, {
    headers: { cookie: f.cookie, origin: f.endpoint, 'x-crossnode-control': '1' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let events = '';
  try {
    while (!events.includes('"ch":"legacy"') || !events.includes('"ch":"system"')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      events += decoder.decode(chunk.value, { stream: true });
    }
    assert.match(events, /"ch":"legacy","type":"error","code":"NOT_FOUND"/);
    assert.match(events, /"ch":"system","type":"open"/);
  } finally {
    await reader.cancel();
  }
});

test('SSE mux shares one HTTP stream across system, project, and dynamically attached session channels with isolated errors and resets', { timeout: 25_000 }, async (t) => {
  const f = await setupInProcessServer(t);

  // Workbench index.html advertises mux capability via meta tag.
  const indexRes = await fetch(f.endpoint + '/', { headers: { cookie: f.cookie } });
  assert.equal(indexRes.status, 200);
  const indexHtml = await indexRes.text();
  assert.match(indexHtml, /<meta name="crossnode-events-mux" content="1">/);

  // Intercept global fetch to attach owner auth cookie + origin and count physical SSE requests.
  const originalFetch = globalThis.fetch;
  let muxGetCount = 0;
  let muxPostCount = 0;
  let legacyStreamCount = 0;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(f.endpoint)) {
      const parsed = new URL(url);
      if (parsed.pathname === '/api/v1/events/mux') {
        if ((init?.method ?? 'GET').toUpperCase() === 'POST') muxPostCount += 1;
        else muxGetCount += 1;
      } else if (
        [
          '/api/v1/events',
          '/api/v1/system-events',
          '/api/v1/session-events',
          '/api/v1/team-events',
          '/api/v1/connection-events',
        ].includes(parsed.pathname)
      ) {
        legacyStreamCount += 1;
      }
      const headers = new Headers(init?.headers);
      headers.set('cookie', f.cookie);
      headers.set('origin', f.endpoint);
      return originalFetch(input, { ...init, headers });
    }
    return originalFetch(input, init);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const client = new CrossnodeClient(f.endpoint + '/api/v1', { multiplex: true });
  assert.equal(client.multiplexed, true);

  const sysAbort = new AbortController();
  const projAbort = new AbortController();
  const sessAbort = new AbortController();
  const resetAbort = new AbortController();
  const directAbort = new AbortController();
  t.after(() => {
    sysAbort.abort();
    projAbort.abort();
    sessAbort.abort();
    resetAbort.abort();
    directAbort.abort();
  });
  let sysMeta: StreamMetadata | undefined;
  let projMeta: StreamMetadata | undefined;
  let sysOpened!: () => void;
  let projOpened!: () => void;
  const sysOpenPromise = new Promise<void>((r) => (sysOpened = r));
  const projOpenPromise = new Promise<void>((r) => (projOpened = r));

  // Open system + project streams in the same tick -> coalesced into ONE initial GET /api/v1/events/mux.
  const sysIter = client
    .managementEvents(0, sysAbort.signal, (meta) => {
      sysMeta = meta;
      sysOpened();
    })
    [Symbol.asyncIterator]();
  const projIter = client
    .events(f.projectId, 0, projAbort.signal, (meta) => {
      projMeta = meta;
      projOpened();
    })
    [Symbol.asyncIterator]();

  // Start consuming both so `onOpen` packets are processed.
  const sysFirst = nextEventWithTimeout(sysIter, 5_000);
  const projNext = projIter.next();

  await Promise.all([sysOpenPromise, projOpenPromise]);
  assert.ok(sysMeta?.epoch, 'system channel received epoch metadata');
  assert.ok(projMeta?.epoch, 'project channel received epoch metadata');
  assert.equal(muxGetCount, 1, 'system + project share a single GET /api/v1/events/mux');
  assert.equal(legacyStreamCount, 0, 'no legacy SSE endpoints opened in mux mode');
  assert.equal(muxPostCount, 0, 'same-tick subscriptions coalesce into initial GET without POST');

  // Emit a system event via RPC and confirm delivery on the system channel.
  const created = await f.call('tasks.create', {
    project_id: f.projectId,
    id: 'mux-task-1',
    title: 'Mux test task',
  });
  assert.equal(created.ok, true);
  let sysEvent = (await sysFirst).value;
  while (sysEvent && sysEvent.kind !== 'tasks.create') {
    sysEvent = (await nextEventWithTimeout(sysIter, 5_000)).value;
  }
  assert.equal(sysEvent?.kind, 'tasks.create');

  // Dynamically attach a session channel on the SAME open mux connection!
  const now = new Date().toISOString();
  const sessionId = 'mux-session-1';
  f.server.backend.db
    .prepare(
      `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      sessionId,
      f.projectId,
      'local',
      'p0-developer',
      'claude',
      'mux-key-' + randomUUID(),
      'sha256:mux',
      '{}',
      'running',
      null,
      '{}',
      now,
      now,
    );

  let sessOpened!: () => void;
  const sessOpenPromise = new Promise<void>((r) => (sessOpened = r));
  const sessIter = client
    .sessionEvents(sessionId, 0, sessAbort.signal, () => sessOpened())
    [Symbol.asyncIterator]();
  const sessFirst = nextEventWithTimeout(sessIter, 5_000);
  await sessOpenPromise;
  assert.equal(muxGetCount, 1, 'attaching session reuses the single existing GET /api/v1/events/mux');
  assert.equal(muxPostCount, 1, 'attaching session used one subscribe POST');

  // Push a session event and verify instant wake delivery.
  (
    f.server.backend.sessions as unknown as {
      event: (sessionId: string, kind: string, payload: Record<string, unknown>) => void;
    }
  ).event(sessionId, 'session.activity', { label: 'thinking' });
  const deliveredSess = (await sessFirst).value;
  assert.equal(deliveredSess.kind, 'session.activity');

  // Channel-level error isolation: subscribing to a missing session fails ONLY that channel.
  await assert.rejects(
    async () => {
      for await (const item of client.sessionEvents('nonexistent-session', 0)) void item;
    },
    { code: 'NOT_FOUND' },
  );
  assert.equal(muxGetCount, 1, 'channel error does not tear down the shared mux connection');

  // Cursor-ahead reset works per channel over mux.
  const resets: StreamReset[] = [];
  let resetSeen!: () => void;
  const resetPromise = new Promise<void>((r) => (resetSeen = r));
  const resetIter = client
    .managementEvents(999_999, resetAbort.signal, undefined, {
      onReset: (ev) => {
        resets.push(ev);
        resetSeen();
      },
    })
    [Symbol.asyncIterator]();
  const resetConsume = resetIter.next();
  await resetPromise;
  assert.equal(resets.length, 1);
  assert.equal(resets[0].kind, 'stream.reset');
  assert.equal(resets[0].payload.reason, 'cursor_ahead');

  // Tear down all subscriptions cleanly.
  resetAbort.abort();
  sessAbort.abort();
  projAbort.abort();
  sysAbort.abort();
  await Promise.allSettled([
    resetConsume,
    projNext,
    sysIter.return?.(undefined),
    sessIter.return?.(undefined),
  ]);

  // Legacy direct endpoint still works when multiplex is disabled.
  const directClient = new CrossnodeClient(f.endpoint + '/api/v1', { multiplex: false });
  assert.equal(directClient.multiplexed, false);
  let directOpened!: () => void;
  const directOpenPromise = new Promise<void>((r) => (directOpened = r));
  const directIter = directClient
    .managementEvents(0, directAbort.signal, () => directOpened())
    [Symbol.asyncIterator]();
  const directPending = directIter.next();
  await directOpenPromise;
  assert.equal(legacyStreamCount, 1, 'non-mux client uses legacy /api/v1/system-events endpoint');
  directAbort.abort();
  await Promise.allSettled([directPending]);
});

test('eventStreamTransport caps slots at 2 and shares one tab slot across multiple streams when mux is enabled', { timeout: 15_000 }, async (t) => {
  assert.equal(EVENT_TRANSPORT_SLOT_COUNT, 2);

  // 1. Non-mux mode: only 2 streams can claim slots concurrently; a 3rd waits until one releases.
  const c1 = new AbortController();
  const c2 = new AbortController();
  const c3 = new AbortController();
  const opened: string[] = [];
  const makeStream = (name: string, signal: AbortSignal) => {
    const gen = eventStreamTransport<{ sequence: number }>(
      name,
      async function* (_after, lease, onOpen) {
        onOpen({ epoch: 'e1', last_sequence: 0 });
        yield { sequence: 1 };
        await new Promise<void>((resolve) => {
          if (lease.aborted) return resolve();
          lease.addEventListener('abort', () => resolve(), { once: true });
        });
      },
      0,
      signal,
      () => {
        opened.push(name);
      },
      {},
    );
    return gen[Symbol.asyncIterator]();
  };

  const it1 = makeStream('nonmux-a', c1.signal);
  const it2 = makeStream('nonmux-b', c2.signal);
  assert.deepEqual((await it1.next()).value, { sequence: 1 });
  assert.deepEqual((await it2.next()).value, { sequence: 1 });
  assert.equal(opened.length, 2);

  const it3 = makeStream('nonmux-c', c3.signal);
  const pending3 = it3.next();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(opened.includes('nonmux-c'), false, '3rd non-mux stream waits behind 2-slot cap');

  c1.abort();
  await it1.return?.(undefined);
  assert.deepEqual((await pending3).value, { sequence: 1 });
  assert.equal(opened.includes('nonmux-c'), true, '3rd stream proceeds once a slot frees');

  c2.abort();
  c3.abort();
  await Promise.allSettled([it2.return?.(undefined), it3.return?.(undefined)]);

  // 2. Mux mode: 4 simultaneous streams in the same tab all open immediately using ONLY 1 Web Lock slot.
  const prevDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    querySelector: (selector: string) =>
      selector === 'meta[name="crossnode-events-mux"]'
        ? { getAttribute: (name: string) => (name === 'content' ? '1' : null) }
        : null,
  };
  t.after(() => {
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
  });

  const controllers = [
    new AbortController(),
    new AbortController(),
    new AbortController(),
    new AbortController(),
  ];
  const muxIters = [
    makeStream('mux-system', controllers[0].signal),
    makeStream('mux-project', controllers[1].signal),
    makeStream('mux-session-1', controllers[2].signal),
    makeStream('mux-session-2', controllers[3].signal),
  ];

  const firstItems = await Promise.all(muxIters.map((iter) => nextEventWithTimeout(iter, 3_000)));
  assert.deepEqual(
    firstItems.map((item) => item.value),
    [{ sequence: 1 }, { sequence: 1 }, { sequence: 1 }, { sequence: 1 }],
  );

  const lockState = await navigator.locks.query();
  const heldSlots = (lockState.held ?? []).filter((lock) =>
    lock.name?.startsWith('crossnode-events-v1:slot:'),
  );
  assert.equal(
    heldSlots.length,
    1,
    `4 multiplexed streams in one tab must hold only 1 slot lock, got ${heldSlots.length}`,
  );

  controllers.forEach((c) => c.abort());
  await Promise.allSettled(muxIters.map((iter) => iter.return?.(undefined)));
  await new Promise((r) => setTimeout(r, 30));
  const afterState = await navigator.locks.query();
  const remainingSlots = (afterState.held ?? []).filter((lock) =>
    lock.name?.startsWith('crossnode-events-v1:slot:'),
  );
  assert.equal(remainingSlots.length, 0, 'all slot locks released when streams close');
});

test('/api/v1/attachments sets immutable Cache-Control + ETag + 304, and Artifacts skips redundant SHA-256 while catching tampering', { timeout: 20_000 }, async (t) => {
  const f = await setupInProcessServer(t);
  const pngBytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.from('fake-png-payload-for-cache-test-0123456789'),
  ]);
  const imported = await f.call('artifacts.import_file', {
    project_id: f.projectId,
    name: 'screenshot.png',
    mime_type: 'image/png',
    data_base64: pngBytes.toString('base64'),
  });
  assert.equal(imported.ok, true);
  const artifact = imported.data as { id: string; hash: string; bytes: number };
  const url = `${f.endpoint}/api/v1/attachments/${artifact.id}?project_id=${encodeURIComponent(f.projectId)}`;
  const expectedEtag = `"${artifact.hash}"`;

  // 1st GET: computes SHA-256 once, caches verified fingerprint, returns Cache-Control + ETag.
  const firstRes = await fetch(url, { headers: { cookie: f.cookie } });
  assert.equal(firstRes.status, 200);
  assert.equal(firstRes.headers.get('content-type'), 'image/png');
  assert.equal(firstRes.headers.get('cache-control'), 'private, max-age=3600, immutable');
  assert.equal(firstRes.headers.get('etag'), expectedEtag);
  assert.deepEqual(Buffer.from(await firstRes.arrayBuffer()), pngBytes);
  assert.equal(f.server.backend.artifacts.verifiedFileStats.misses, 1);
  assert.equal(f.server.backend.artifacts.verifiedFileStats.hits, 0);

  // 2nd GET (without If-None-Match): hits verified-file stat cache and skips full SHA-256 re-hash!
  const secondRes = await fetch(url, { headers: { cookie: f.cookie } });
  assert.equal(secondRes.status, 200);
  assert.deepEqual(Buffer.from(await secondRes.arrayBuffer()), pngBytes);
  assert.equal(f.server.backend.artifacts.verifiedFileStats.misses, 1);
  assert.equal(f.server.backend.artifacts.verifiedFileStats.hits, 1);

  // 3rd GET (with matching ETag): returns 304 Not Modified without re-streaming body or re-hashing.
  const cachedRes = await fetch(url, {
    headers: { cookie: f.cookie, 'if-none-match': expectedEtag },
  });
  assert.equal(cachedRes.status, 304);
  assert.equal(cachedRes.headers.get('etag'), expectedEtag);
  assert.equal(cachedRes.headers.get('cache-control'), 'private, max-age=3600, immutable');
  assert.equal((await cachedRes.arrayBuffer()).byteLength, 0);
  assert.equal(f.server.backend.artifacts.verifiedFileStats.misses, 1);
  assert.equal(f.server.backend.artifacts.verifiedFileStats.hits, 2);

  // Weak ETag match also yields 304.
  const weakRes = await fetch(url, {
    headers: { cookie: f.cookie, 'if-none-match': `W/${expectedEtag}` },
  });
  assert.equal(weakRes.status, 304);

  // Range request bypasses 304 and serves 206 Partial Content.
  const rangeRes = await fetch(url, {
    headers: { cookie: f.cookie, 'if-none-match': expectedEtag, range: 'bytes=0-7' },
  });
  assert.equal(rangeRes.status, 206);
  assert.deepEqual(
    Buffer.from(await rangeRes.arrayBuffer()),
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  );

  // Paginated artifacts.read also benefits from verified-file stat cache.
  const missesBeforeRead = f.server.backend.artifacts.verifiedFileStats.misses;
  const hitsBeforeRead = f.server.backend.artifacts.verifiedFileStats.hits;
  await f.server.backend.artifacts.read(f.host, artifact.id, 0, 8, 'base64');
  await f.server.backend.artifacts.read(f.host, artifact.id, 8, 8, 'base64');
  assert.equal(f.server.backend.artifacts.verifiedFileStats.misses, missesBeforeRead);
  assert.equal(f.server.backend.artifacts.verifiedFileStats.hits, hitsBeforeRead + 2);

  // Tamper detection: mutating bytes on disk (same byte length, bumped mtime) invalidates cache & fails VERSION_CONFLICT.
  const storedPath = path.join(f.host.config.state_dir, 'artifacts', artifact.id);
  const tampered = Buffer.from(pngBytes);
  tampered[tampered.length - 1] ^= 0xff;
  await fs.writeFile(storedPath, tampered);
  const future = new Date(Date.now() + 5_000);
  await fs.utimes(storedPath, future, future);
  await assert.rejects(
    () => f.server.backend.artifacts.openVerifiedFile(f.host, artifact.id),
    { code: 'VERSION_CONFLICT' },
  );
  assert.equal(
    f.server.backend.artifacts.verifiedFileStats.misses,
    missesBeforeRead + 1,
    'tampered file forces full SHA-256 re-verification',
  );
});

test('lib-chat-storage uses 15s timeout, skips no-op null deletes, and yields draft writes behind active writeChatSend', async (t) => {
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevFetch = globalThis.fetch;
  const prevTimeout = AbortSignal.timeout;

  const seedData = JSON.stringify([['crossnode.chat-text.v1.proj.chat1', 'hello world']]);
  (globalThis as { document?: unknown }).document = {
    documentElement: { dataset: {} },
    getElementById: (id: string) =>
      id === 'crossnode-chat-storage'
        ? { textContent: seedData, remove: () => {} }
        : null,
  };

  const timeoutValues: number[] = [];
  const createdAbortControllers: AbortController[] = [];
  AbortSignal.timeout = ((ms: number) => {
    timeoutValues.push(ms);
    // Record the requested timeout value without keeping a 15s ref'd timer alive past test completion.
    const ac = new AbortController();
    createdAbortControllers.push(ac);
    return ac.signal;
  }) as typeof AbortSignal.timeout;

  const writeOrder: string[] = [];
  let releaseSendPost!: () => void;
  const sendPostGate = new Promise<void>((r) => (releaseSendPost = r));
  let sendPostStarted!: () => void;
  const sendPostStartedPromise = new Promise<void>((r) => (sendPostStarted = r));

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (rawUrl !== '/api/v1/chat-storage') return prevFetch(url, init);
    const body = JSON.parse(String(init?.body ?? '{}')) as { key: string; value: string | null };
    writeOrder.push(`${body.key}=${body.value}`);
    if (body.key.startsWith('send:')) {
      sendPostStarted();
      await sendPostGate;
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  t.after(() => {
    createdAbortControllers.forEach((ac) => ac.abort());
    globalThis.fetch = prevFetch;
    AbortSignal.timeout = prevTimeout;
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
  });

  // Dynamic import with query suffix so `state` initializes from our stubbed DOM element.
  const storage = await import(
    '../packages/workbench/src/lib-chat-storage.ts?test=' + randomUUID()
  );
  assert.equal(storage.CHAT_STORAGE_TIMEOUT_MS, 15_000);
  assert.equal(storage.hasChatStorage, true);

  // Clearing a draft key that was never in storage is a 0-network-call no-op.
  storage.writeChatDraft('crossnode.chat-doc.v1.proj.chat1', null);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(writeOrder.length, 0, 'no-op null write for absent key must not POST');

  // Start a durable writeChatSend and hold its HTTP response.
  const sendId = randomUUID();
  const sendPromise = storage.writeChatSend(
    sendId,
    JSON.stringify({ requestId: sendId, method: 'conversations.send', persisted: true }),
  );
  await sendPostStartedPromise;
  assert.deepEqual(timeoutValues, [15_000], 'writeChatSend uses 15000ms AbortSignal.timeout');

  // While writeChatSend is in-flight, schedule a background draft clear: it MUST wait behind writeChatSend!
  storage.writeChatDraft('crossnode.chat-text.v1.proj.chat1', null);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(
    writeOrder.length,
    1,
    'background draft write must wait until in-flight writeChatSend completes',
  );

  // Release writeChatSend -> draft clear proceeds cleanly afterwards.
  releaseSendPost();
  await sendPromise;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(writeOrder.length, 2);
  assert.ok(writeOrder[0].startsWith(`send:${sendId}=`));
  assert.equal(writeOrder[1], 'crossnode.chat-text.v1.proj.chat1=null');
});

test('OverviewLruCache and OverviewTtlLruCache enforce bounded LRU eviction and 30s SWR TTL', async () => {
  const overviewSrc = await fs.readFile(
    path.resolve('packages/workbench/src/ui-overview-pane.tsx'),
    'utf8',
  );
  // Extract and execute the exact exported cache classes from ui-overview-pane.tsx in-process via Node 24 stripTypeScriptTypes.
  const startIdx = overviewSrc.indexOf('export const OVERVIEW_CACHE_MAX_ENTRIES');
  const endIdx = overviewSrc.indexOf('// Bounded in-memory LRU caches');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'Overview cache definitions found in ui-overview-pane.tsx');
  const jsSource = stripTypeScriptTypes(overviewSrc.slice(startIdx, endIdx), { mode: 'strip' });
  const mod = (await import(
    'data:text/javascript;base64,' + Buffer.from(jsSource, 'utf8').toString('base64')
  )) as {
    OVERVIEW_CACHE_MAX_ENTRIES: number;
    CONNECTORS_CACHE_TTL_MS: number;
    OverviewLruCache: new <K, V>(maxEntries?: number) => {
      readonly size: number;
      has(k: K): boolean;
      get(k: K): V | undefined;
      set(k: K, v: V): void;
      delete(k: K): boolean;
      clear(): void;
    };
    OverviewTtlLruCache: new <K, V>(maxEntries?: number, ttlMs?: number) => {
      readonly size: number;
      peek(k: K, now?: number): { data: V; fresh: boolean } | undefined;
      set(k: K, v: V, now?: number): void;
      delete(k: K): boolean;
      clear(): void;
    };
  };
  const {
    CONNECTORS_CACHE_TTL_MS,
    OVERVIEW_CACHE_MAX_ENTRIES,
    OverviewLruCache,
    OverviewTtlLruCache,
  } = mod;
  assert.equal(OVERVIEW_CACHE_MAX_ENTRIES, 64);
  assert.equal(CONNECTORS_CACHE_TTL_MS, 30_000);

  const lru = new OverviewLruCache<string, number>(3);
  lru.set('a', 1);
  lru.set('b', 2);
  lru.set('c', 3);
  // Access 'a' to make it most-recently-used; 'b' becomes oldest.
  assert.equal(lru.get('a'), 1);
  lru.set('d', 4);
  assert.equal(lru.size, 3);
  assert.equal(lru.has('b'), false, 'least recently used entry evicted');
  assert.equal(lru.get('a'), 1);
  assert.equal(lru.get('c'), 3);
  assert.equal(lru.get('d'), 4);

  // Overwriting existing key keeps size bounded and refreshes recency.
  lru.set('a', 10);
  lru.set('e', 5);
  assert.equal(lru.size, 3);
  assert.equal(lru.has('c'), false);
  assert.equal(lru.get('a'), 10);

  // TTL + LRU cache reports fresh within TTL and stale (retained for SWR) after TTL.
  const ttl = new OverviewTtlLruCache<string, { count: number }>(2, 30_000);
  ttl.set('conv-1', { count: 2 }, 1_000);
  assert.deepEqual(ttl.peek('conv-1', 15_000), { data: { count: 2 }, fresh: true });
  assert.deepEqual(ttl.peek('conv-1', 31_000), { data: { count: 2 }, fresh: false });
  ttl.set('conv-2', { count: 3 }, 2_000);
  ttl.set('conv-3', { count: 4 }, 3_000);
  assert.equal(ttl.size, 2);
  assert.equal(ttl.peek('conv-1', 3_000), undefined, 'evicted oldest entry past capacity');
  assert.deepEqual(ttl.peek('conv-2', 3_000), { data: { count: 3 }, fresh: true });
  assert.deepEqual(ttl.peek('conv-3', 3_000), { data: { count: 4 }, fresh: true });

  // Verify decoupled Connectors source invariant: extensions.preview and conversations.mcp.status
  // are loaded in separate effects without Promise.all blocking preview on slow MCP status.
  assert.doesNotMatch(
    overviewSrc,
    /Promise\.all\(tasks\)/,
    'extensions.preview must not be blocked behind Promise.all with conversations.mcp.status',
  );
  assert.match(overviewSrc, /extPreviewCache\.peek/);
  assert.match(overviewSrc, /mcpStatusCache\.peek/);
  assert.match(overviewSrc, /extPreviewLoading/);
  assert.match(overviewSrc, /mcpStatusLoading/);
});

test('ui-conversation defers draft/attachment chat-storage writes until after onSend succeeds and batches attachment removals', async () => {
  const convSrc = await fs.readFile(
    path.resolve('packages/workbench/src/ui-conversation.tsx'),
    'utf8',
  );
  const attachSrc = await fs.readFile(
    path.resolve('packages/workbench/src/ui-chat-attachments.tsx'),
    'utf8',
  );
  // submit() must clear optimistically with persist:false and removeMany(..., { persist: false })
  assert.match(convSrc, /attachments\.removeMany\(submittedAttachments,\s*\{\s*persist:\s*false\s*\}\)/);
  assert.match(convSrc, /attachments\.flushPersist\(\)/);
  assert.doesNotMatch(
    convSrc,
    /for\s*\(\s*const key of submittedAttachments\s*\)\s*attachments\.remove\(key\)/,
    'submit/runSlash must batch attachment removal instead of looping remove(key)',
  );
  // AttachmentDraft must provide batched removeMany + flushPersist and batched clear()
  assert.match(attachSrc, /removeMany\(keys:\s*readonly string\[\]/);
  assert.match(attachSrc, /flushPersist\(\)/);
  assert.doesNotMatch(
    attachSrc,
    /for\s*\(\s*const item of \[\.\.\.this\.items\]\s*\)\s*this\.remove\(item\.key\)/,
    'AttachmentDraft.clear() must not loop remove() one item at a time',
  );
});
