import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { WebSocket as NodeWebSocket } from 'ws';
import { CrossnodeClient } from '../packages/client/src/index.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { chatSendPrefix } from '../packages/workbench/chat-storage-contract.ts';
import { createFixture } from '../scripts/fixture.ts';

async function startFixtureServer(t: test.TestContext, assetsRoot?: string) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ws-unified-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const connectionServiceDirectory = path.join(directory, 'service');
  await fs.mkdir(connectionServiceDirectory, { recursive: true });
  const host = await Host.open(fixture.config);
  const server = new WorkbenchServer(host, {
    ...(assetsRoot ? { assetsRoot } : {}),
    connectionServiceDirectory,
    allowQuotaReads: false,
  });
  await host.listen();
  const launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { directory, fixture, host, server, launch };
}

async function buildBrowserHarness(directory: string) {
  const assetsRoot = path.join(directory, 'assets');
  await fs.mkdir(assetsRoot, { recursive: true });
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { client } from ${JSON.stringify(src + '/lib-api.ts')};
        import { eventStreamTransport, isWebSocketEventTransport } from ${JSON.stringify(src + '/lib-event-transport.ts')};
        import { writeChatDraft, writeChatSend } from ${JSON.stringify(src + '/lib-chat-storage.ts')};
        window.__wsHarness = {
          client,
          eventStreamTransport,
          isWebSocketEventTransport,
          writeChatDraft,
          writeChatSend,
        };
        document.getElementById('root').textContent = 'READY';
      `,
    },
    bundle: true,
    outdir: assetsRoot,
    entryNames: 'app',
    format: 'esm',
    platform: 'browser',
  });
  await fs.writeFile(
    path.join(assetsRoot, 'index.html'),
    '<html><head></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
  );
  return assetsRoot;
}

test('CrossnodeClient over /api/v1/ws multiplexes RPCs, chat-storage, and multi-channel events on one socket with strict auth & channel isolation', { timeout: 25_000 }, async (t) => {
  const { fixture, server, launch } = await startFixtureServer(t);
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const wsUrl = launch.endpoint.replace(/^http/, 'ws') + '/api/v1/ws';

  // 1. Security: missing cookie or mismatched Origin must be rejected with HTTP 403.
  for (const headers of [
    { Origin: launch.endpoint },
    { Cookie: cookie, Origin: 'http://evil.example' },
  ]) {
    const rejectedStatus = await new Promise<number>((resolve, reject) => {
      const ws = new NodeWebSocket(wsUrl, { headers });
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => {
        ws.close();
        reject(new Error('Expected 403 rejection'));
      });
      ws.once('error', () => {
        /* unexpected-response already resolves */
      });
    });
    assert.equal(rejectedStatus, 403);
  }

  // 2. Unified single-WS CrossnodeClient: RPCs + chat-storage + system/project/session streams.
  const client = new CrossnodeClient(launch.endpoint + '/api/v1', {
    transport: 'ws',
    wsOptions: {
      createWebSocket: (url) =>
        new NodeWebSocket(url, {
          headers: { Cookie: cookie, Origin: launch.endpoint },
        }) as unknown as WebSocket,
    },
  });
  t.after(() => client.close());

  const [projects, profile] = await Promise.all([
    client.call('projects.list', {}),
    client.call('agent_profiles.create', {
      id: 'ws-profile',
      name: 'WS Agent',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
    }),
  ]);
  assert.ok(projects.length >= 1);
  assert.equal(profile.id, 'ws-profile');

  // Pre-dispatch schema error returns outcome: 'rejected' and domain NOT_FOUND returns exact error code without killing socket.
  await assert.rejects(
    client.call('conversations.get', {} as any),
    (err: any) => err.code === 'INVALID_REQUEST' && err.outcome === 'rejected',
  );
  await assert.rejects(
    client.call('conversations.get', { conversation_id: 'does-not-exist' }),
    (err: any) => err.code === 'NOT_FOUND',
  );

  // chat-storage writes over WS persist directly to SQLite.
  const draftKey = 'crossnode.chat-text.v1.' + fixture.config.workspace.id + '.ws-test';
  await client.writeChatStorage(draftKey, 'hello-via-ws');
  const savedDraft = server.backend.db
    .prepare('SELECT value FROM workbench_chat_storage WHERE key=?')
    .get(draftKey) as { value: string } | undefined;
  assert.equal(savedDraft?.value, 'hello-via-ws');

  const sendReqId = randomUUID();
  const sendKey = chatSendPrefix + sendReqId;
  await client.writeChatStorage(
    sendKey,
    JSON.stringify({ requestId: sendReqId, method: 'conversations.send', persisted: true }),
  );
  assert.ok(
    server.backend.db.prepare('SELECT 1 FROM workbench_chat_storage WHERE key=?').get(sendKey),
  );
  await client.writeChatStorage(sendKey, null);
  assert.equal(
    server.backend.db.prepare('SELECT 1 FROM workbench_chat_storage WHERE key=?').get(sendKey),
    undefined,
  );

  // Subscribe to system stream + failing missing-session stream concurrently:
  // the bad channel errors in isolation without killing the system stream or RPCs.
  const sysAbort = new AbortController();
  let sysOpened = false;
  const sysEvents: Array<{ kind: string; sequence: number }> = [];
  const sysTask = (async () => {
    for await (const ev of client.managementEvents(0, sysAbort.signal, () => {
      sysOpened = true;
    })) {
      sysEvents.push({ kind: ev.kind, sequence: ev.sequence });
      if (ev.kind === 'conversation.archived') {
        sysAbort.abort();
        break;
      }
    }
  })();

  await assert.rejects(
    async () => {
      for await (const ev of client.sessionEvents('missing-session-id', 0)) {
        void ev;
      }
    },
    (err: any) => err.code === 'NOT_FOUND',
  );

  for (let i = 0; i < 40 && !sysOpened; i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(sysOpened, true);

  await client.call('conversations.create', {
    id: 'ws-chat-1',
    project_id: fixture.config.workspace.id,
    agent_profile_id: 'ws-profile',
    expected_profile_revision: 1,
  });
  await client.call('conversations.archive', {
    conversation_id: 'ws-chat-1',
    archived: true,
    expected_revision: 1,
  });
  await sysTask;
  assert.ok(sysEvents.some((e) => e.kind === 'conversation.archived'));

  const stats = client.wsStats;
  assert.equal(stats.connectionsOpened, 1, 'All RPCs, chat-storage writes, and event channels must share 1 WS');
  assert.equal(stats.fallbackCount, 0);
  assert.ok(stats.rpcCount >= 4);
  assert.equal(stats.chatStorageCount, 3);
  assert.ok(stats.eventSubscribes >= 2);
});

test('Real browser: single /api/v1/ws isolates RPC & chat-storage when HTTP/1.1 pool is 100% saturated by media', { skip: process.platform !== 'win32', timeout: 45_000 }, async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ws-browser-'));
  const assetsRoot = await buildBrowserHarness(tempRoot);
  t.after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });
  const { fixture, server, launch } = await startFixtureServer(t, assetsRoot);
  await server.backend.invoke({
    api_version: '1',
    request_id: 'seed-profile',
    method: 'agent_profiles.create',
    params: {
      id: 'browser-profile',
      name: 'Browser Agent',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
    },
  });

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  t.after(async () => {
    await browser.close();
  });

  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const httpPaths: string[] = [];
  const wsUrls: string[] = [];
  page.on('request', (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith('/api/v1/')) httpPaths.push(pathname);
  });
  page.on('websocket', (ws) => {
    wsUrls.push(new URL(ws.url()).pathname);
  });

  // Hold 8 simultaneous slow media downloads to completely clog Chromium's 6-connection HTTP/1.1 pool.
  const releaseMedia: Array<() => void> = [];
  await page.route('**/api/v1/slow-media-*', async (route) => {
    await new Promise<void>((resolve) => {
      releaseMedia.push(resolve);
    });
    await route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from([137, 80, 78, 71]) });
  });

  await page.goto(launch.launch_url);
  await page.getByText('READY').waitFor();

  const result = await page.evaluate(async (projectId) => {
    const h = (window as any).__wsHarness;
    const metaWs = document.querySelector('meta[name="crossnode-ws-transport"]')?.getAttribute('content');

    // Open system stream over WS.
    const streamAbort = new AbortController();
    let streamOpened = false;
    let sawCreated = false;
    const streamDone = (async () => {
      for await (const ev of h.eventStreamTransport(
        'system',
        (after: number, sig: AbortSignal, onOpen: any, opts: any) =>
          h.client.managementEvents(after, sig, onOpen, opts),
        0,
        streamAbort.signal,
        () => {
          streamOpened = true;
        },
        {},
      )) {
        if (ev.kind === 'conversation.archived') {
          sawCreated = true;
          streamAbort.abort();
          break;
        }
      }
    })();

    for (let i = 0; i < 60 && !streamOpened; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }

    // Saturate all 6 HTTP/1.1 connections with 8 hung media fetches.
    const mediaControllers = Array.from({ length: 8 }, () => new AbortController());
    const mediaPromises = mediaControllers.map((ctrl, idx) =>
      fetch(`/api/v1/slow-media-${idx}`, { signal: ctrl.signal }).catch(() => null),
    );
    await new Promise((r) => setTimeout(r, 80));

    // While HTTP/1.1 is 100% clogged, run RPC + chat-storage + conversation creation over WS!
    const t0 = performance.now();
    const [projects, created] = await Promise.all([
      h.client.call('projects.list', {}),
      h.client.call('conversations.create', {
        id: 'ws-isolated-chat',
        project_id: projectId,
        agent_profile_id: 'browser-profile',
        expected_profile_revision: 1,
      }),
      h.client.writeChatStorage(`crossnode.chat-text.v1.${projectId}.iso`, 'fast-under-saturation'),
    ]);
    await h.client.call('conversations.archive', {
      conversation_id: 'ws-isolated-chat',
      archived: true,
      expected_revision: 1,
    });
    const elapsedMs = performance.now() - t0;

    await streamDone;
    for (const ctrl of mediaControllers) ctrl.abort();
    await Promise.all(mediaPromises);

    const lockSnapshot = await navigator.locks.query();
    const heldEventLocks = (lockSnapshot.held ?? []).filter((l) =>
      l.name?.startsWith('crossnode-events-v1:'),
    );

    return {
      metaWs,
      wsActive: h.client.wsActive,
      wsTransportFlag: h.isWebSocketEventTransport(),
      streamOpened,
      sawCreated,
      projectsCount: projects.length,
      createdId: created.id,
      elapsedMs,
      stats: h.client.wsStats,
      heldEventLocksCount: heldEventLocks.length,
    };
  }, fixture.config.workspace.id);

  for (const done of releaseMedia) done();

  assert.equal(result.metaWs, '1');
  assert.equal(result.wsActive, true);
  assert.equal(result.wsTransportFlag, true);
  assert.equal(result.streamOpened, true);
  assert.equal(result.sawCreated, true);
  assert.equal(result.createdId, 'ws-isolated-chat');
  assert.ok(result.projectsCount >= 1);
  assert.ok(result.elapsedMs < 2000, `Expected WS RPC+storage under HTTP saturation <2000ms, got ${result.elapsedMs}ms`);
  assert.equal(result.stats.connectionsOpened, 1);
  assert.equal(result.stats.fallbackCount, 0);
  assert.equal(result.heldEventLocksCount, 0, 'WS mode must hold 0 Web Locks event slots');
  assert.deepEqual(wsUrls, ['/api/v1/ws']);
  assert.equal(httpPaths.filter((p) => p === '/api/v1/rpc').length, 0, 'Normal RPCs must use WS, not HTTP');
  assert.equal(httpPaths.filter((p) => p === '/api/v1/chat-storage').length, 0, 'chat-storage must use WS, not HTTP');
  assert.equal(
    httpPaths.filter((p) => p.includes('events')).length,
    0,
    'Event streams must use WS, not HTTP SSE/mux',
  );
});

test('Real browser multi-tab (3 simultaneous tabs): zero Web Locks slot contention and zero rotation disconnects', { skip: process.platform !== 'win32', timeout: 45_000 }, async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ws-multitab-'));
  const assetsRoot = await buildBrowserHarness(tempRoot);
  t.after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });
  const { fixture, server, launch } = await startFixtureServer(t, assetsRoot);
  await server.backend.invoke({
    api_version: '1',
    request_id: 'seed-mt-profile',
    method: 'agent_profiles.create',
    params: {
      id: 'mt-profile',
      name: 'MultiTab Agent',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
    },
  });

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  t.after(async () => {
    await browser.close();
  });

  const context = await browser.newContext();
  const page1 = await context.newPage();
  await page1.goto(launch.launch_url);
  await page1.getByText('READY').waitFor();

  // Open 2 more tabs sharing the exact same origin + cookies + navigator.locks!
  const page2 = await context.newPage();
  await page2.goto(launch.endpoint + '/');
  await page2.getByText('READY').waitFor();

  const page3 = await context.newPage();
  await page3.goto(launch.endpoint + '/');
  await page3.getByText('READY').waitFor();

  const pages = [page1, page2, page3];
  await Promise.all(
    pages.map((p, idx) =>
      p.evaluate((tabIdx) => {
        const h = (window as any).__wsHarness;
        const state = { opened: false, rotated: false, events: [] as string[], abort: new AbortController() };
        (window as any).__mt = state;
        void (async () => {
          for await (const ev of h.eventStreamTransport(
            `session:tab-${tabIdx}`,
            (after: number, sig: AbortSignal, onOpen: any, opts: any) =>
              h.client.managementEvents(after, sig, onOpen, opts),
            0,
            state.abort.signal,
            () => {
              state.opened = true;
            },
            {
              onRotate: () => {
                state.rotated = true;
              },
            },
          )) {
            state.events.push(ev.kind);
          }
        })();
      }, idx),
    ),
  );

  // Wait for all 3 tabs to be simultaneously live.
  for (const p of pages) {
    await p.waitForFunction(() => (window as any).__mt?.opened === true, undefined, { timeout: 8000 });
  }

  // Trigger a live management event and verify ALL 3 tabs receive it simultaneously with 0 held Web Locks.
  await server.backend.invoke({
    api_version: '1',
    request_id: 'mt-create-chat',
    method: 'conversations.create',
    params: {
      id: 'mt-chat-live',
      project_id: fixture.config.workspace.id,
      agent_profile_id: 'mt-profile',
      expected_profile_revision: 1,
    },
  });
  await server.backend.invoke({
    api_version: '1',
    request_id: 'mt-archive-chat',
    method: 'conversations.archive',
    params: {
      conversation_id: 'mt-chat-live',
      archived: true,
      expected_revision: 1,
    },
  });

  for (const p of pages) {
    await p.waitForFunction(
      () => (window as any).__mt?.events?.includes('conversation.archived'),
      undefined,
      { timeout: 8000 },
    );
  }

  const reports = await Promise.all(
    pages.map((p) =>
      p.evaluate(async () => {
        const locks = await navigator.locks.query();
        const eventLocks = [...(locks.held ?? []), ...(locks.pending ?? [])].filter((l) =>
          l.name?.startsWith('crossnode-events-v1:'),
        );
        (window as any).__mt.abort.abort();
        return {
          opened: (window as any).__mt.opened,
          rotated: (window as any).__mt.rotated,
          eventLocksCount: eventLocks.length,
          wsConnections: (window as any).__wsHarness.client.wsStats.connectionsOpened,
        };
      }),
    ),
  );

  for (const rep of reports) {
    assert.equal(rep.opened, true);
    assert.equal(rep.rotated, false);
    assert.equal(rep.eventLocksCount, 0, '3 simultaneous tabs over WS must use 0 Web Locks slots');
    assert.equal(rep.wsConnections, 1);
  }
});

test('Real browser: proxy-blocked /api/v1/ws transparently degrades to HTTP RPC, HTTP chat-storage, and SSE Mux', { skip: process.platform !== 'win32', timeout: 45_000 }, async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ws-fallback-'));
  const assetsRoot = await buildBrowserHarness(tempRoot);
  t.after(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });
  const { fixture, server, launch } = await startFixtureServer(t, assetsRoot);

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  t.after(async () => {
    await browser.close();
  });

  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const httpPaths: string[] = [];
  page.on('request', (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith('/api/v1/')) httpPaths.push(pathname);
  });

  // Simulate a strict corporate proxy rejecting /api/v1/ws WebSocket upgrades before ready.
  await page.routeWebSocket('**/api/v1/ws', (ws) => {
    ws.close({ code: 1006, reason: 'proxy_blocked' });
  });

  await page.goto(launch.launch_url);
  await page.getByText('READY').waitFor();

  const out = await page.evaluate(async (projectId) => {
    const h = (window as any).__wsHarness;
    const projects = await h.client.call('projects.list', {});
    await h.client.writeChatStorage(`crossnode.chat-text.v1.${projectId}.fb`, 'saved-over-http-fallback');

    const streamAbort = new AbortController();
    let streamOpened = false;
    const streamTask = (async () => {
      for await (const ev of h.eventStreamTransport(
        'system',
        (after: number, sig: AbortSignal, onOpen: any, opts: any) =>
          h.client.managementEvents(after, sig, onOpen, opts),
        0,
        streamAbort.signal,
        () => {
          streamOpened = true;
          streamAbort.abort();
        },
        {},
      )) {
        void ev;
      }
    })();
    await streamTask;

    return {
      projectsCount: projects.length,
      streamOpened,
      wsActive: h.client.wsActive,
      wsStats: h.client.wsStats,
    };
  }, fixture.config.workspace.id);

  assert.ok(out.projectsCount >= 1);
  assert.equal(out.streamOpened, true);
  assert.equal(out.wsActive, false, 'After pre-ready WS rejection, client must enter HTTP fallback cooldown');
  assert.ok(out.wsStats.fallbackCount >= 1);
  assert.ok(httpPaths.includes('/api/v1/rpc'), 'RPC must transparently degrade to HTTP /api/v1/rpc');
  assert.ok(httpPaths.includes('/api/v1/chat-storage'), 'chat-storage must transparently degrade to HTTP');
  assert.ok(httpPaths.includes('/api/v1/events/mux'), 'Events must transparently degrade to SSE Mux');

  const savedFallback = server.backend.db
    .prepare('SELECT value FROM workbench_chat_storage WHERE key=?')
    .get(`crossnode.chat-text.v1.${fixture.config.workspace.id}.fb`) as { value: string } | undefined;
  assert.equal(savedFallback?.value, 'saved-over-http-fallback');
});
