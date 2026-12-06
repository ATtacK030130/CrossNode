import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';

test(
  'Owner live stream authenticates, binds exact task, returns actual same-page pixels and releases control on disconnect',
  { skip: !['win32', 'darwin'].includes(process.platform), timeout: 60000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-stream-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const workbench = new WorkbenchServer(host);
    // The Owner API intentionally redacts unclassified errors. This test owns
    // every browser input, so retain its underlying startup failure in CI.
    const createBrowser = workbench.backend.browsers.create.bind(workbench.backend.browsers);
    workbench.backend.browsers.create = (...args) => createBrowser(...args).catch(error => {
      t.diagnostic('Fixture browser startup: ' + String(error));
      throw error;
    });
    const dev = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(
        '<title>Live stream fixture</title><input id="entry"><button id="count" onclick="this.textContent=Number(this.textContent)+1">0</button>',
      );
    });
    await new Promise<void>((r) => dev.listen(0, '127.0.0.1', r));
    t.after(async () => {
      await workbench.close();
      await host.close();
      dev.closeAllConnections();
      await new Promise<void>((r) => dev.close(() => r()));
      const real = await fs.realpath(directory);
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-stream-'));
      await fs.rm(real, { recursive: true });
    });
    const started = await workbench.listen();
    const login = await fetch(started.launch_url, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const rpc = async (method: string, params: unknown) => {
      const response = await fetch(started.endpoint + '/api/v1/rpc', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: started.endpoint,
          'Content-Type': 'application/json',
          'X-Crossnode-Control': '1',
        },
        body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
      });
      const value = (await response.json()) as any;
      assert.equal(value.ok, true, JSON.stringify(value.error));
      return value.data;
    };
    await rpc('agent_profiles.create', {
      id: 'stream-profile',
      name: 'Stream fixture',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
    });
    for (const id of ['stream-chat', 'other-chat'])
      await rpc('conversations.create', {
        id,
        project_id: fixture.config.workspace.id,
        agent_profile_id: 'stream-profile',
        expected_profile_revision: 1,
      });
    const address = 'http://127.0.0.1:' + String((dev.address() as { port: number }).port);
    await rpc('services.register', {
      project_id: fixture.config.workspace.id,
      id: 'stream-service',
      profile_id: 'probe',
      url: address,
      max_duration_ms: 60000,
    });
    // The test owns this HTTP service directly, so only its running service receipt is synthetic.
    const operation = host.store.create(
      'local-owner',
      'service_start',
      'stream-service-live',
      {},
    ).operation;
    host.store.finish(operation.id, 'running', null);
    workbench.backend.db
      .prepare('UPDATE services SET operation_id=? WHERE id=?')
      .run(operation.id, 'stream-service');
    const scope = {
      project_id: fixture.config.workspace.id,
      target: { kind: 'conversation', id: 'stream-chat' },
    };
    await rpc('task_browsers.open', {
      ...scope,
      id: 'stream-browser',
      service_id: 'stream-service',
      width: 800,
      height: 600,
    });
    const query = new URLSearchParams({
      project_id: scope.project_id,
      target_kind: 'conversation',
      target_id: 'stream-chat',
      browser_id: 'stream-browser',
      viewer_id: 'viewer-stream',
    });
    const streamUrl = started.endpoint + '/api/v1/browser-stream?' + query;
    assert.equal((await fetch(streamUrl)).status, 401);
    assert.equal((await fetch(streamUrl, { headers: { Cookie: cookie } })).status, 403);
    assert.equal(
      (
        await fetch(streamUrl.replace('target_id=stream-chat', 'target_id=other-chat'), {
          headers: { Cookie: cookie, 'X-Crossnode-Control': '1' },
        })
      ).status,
      403,
    );
    const abort = new AbortController();
    const response = await fetch(streamUrl, {
      headers: { Cookie: cookie, 'X-Crossnode-Control': '1' },
      signal: abort.signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type')!, /ndjson/);
    const reader = response.body!.getReader();
    let buffer = '',
      frame: any;
    const decoder = new TextDecoder();
    const deadline = setTimeout(() => abort.abort(), 15000);
    try {
      while (!frame) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        buffer += decoder.decode(chunk.value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const value = JSON.parse(buffer.slice(0, index));
          buffer = buffer.slice(index + 1);
          if (value.type === 'frame') frame = value;
        }
      }
    } finally {
      clearTimeout(deadline);
    }
    assert.equal(frame.browser_id, 'stream-browser');
    assert.equal(frame.viewport_width, 800);
    assert.equal(frame.mime_type, 'image/png');
    const png = Buffer.from(frame.data, 'base64');
    assert.deepEqual([...png.subarray(0, 4)], [137, 80, 78, 71]);
    // Mac task pages use this same stream rather than the Windows child WebView.
    // Resizing must keep the existing authenticated stream and browser alive.
    for (const width of [360, 720, 480]) {
      const fitted = await rpc('task_browsers.viewport', {
        ...scope, browser_id: 'stream-browser', viewer_id: 'viewer-stream',
        width, height: 480, device_scale_factor: 1,
      });
      const deadline = setTimeout(() => abort.abort(), 15000);
      let resized: any;
      try {
        while (!resized) {
          let index;
          while ((index = buffer.indexOf('\n')) >= 0) {
            const event = JSON.parse(buffer.slice(0, index));
            buffer = buffer.slice(index + 1);
            if (event.type === 'error') assert.fail(JSON.stringify(event.error));
            if (event.type === 'frame' && event.viewport_epoch === fitted.viewport_epoch) resized = event;
          }
          if (!resized) {
            const chunk = await reader.read();
            assert.equal(chunk.done, false, 'The original stream disconnected during resize.');
            buffer += decoder.decode(chunk.value, { stream: true });
          }
        }
      } finally { clearTimeout(deadline); }
      assert.equal(resized.viewport_width, width);
      assert.equal(resized.width, width);
      assert.equal(resized.viewport_height, 480);
      assert.equal(resized.state.closed, false);
      assert.equal(resized.state.browser_id, 'stream-browser');
    }
    const control = await rpc('task_browsers.control', {
      ...scope,
      browser_id: 'stream-browser',
      owner_id: 'viewer-stream',
      action: 'take',
    });
    await rpc('task_browsers.input', {
      ...scope,
      browser_id: 'stream-browser',
      owner_id: 'viewer-stream',
      control_epoch: control.control_epoch,
      viewport_epoch: control.viewport_epoch,
      sequence: 1,
      input: { type: 'key_down', key: 'Shift' },
    });
    abort.abort();
    await reader.cancel().catch(() => {});
    const until = Date.now() + 5000;
    let state;
    do {
      state = workbench.backend.browsers.liveState(host, 'stream-browser');
      if (state.owner_id === null && state.watchers === 0) break;
      await new Promise((r) => setTimeout(r, 25));
    } while (Date.now() < until);
    assert.equal(state.mode, 'owner');
    assert.equal(state.owner_id, null);
    assert.equal(state.watchers, 0);
    assert.equal(state.streaming, false);
    await rpc('task_browsers.close', { ...scope, browser_id: 'stream-browser' });
    assert.equal(workbench.backend.browsers.live.size, 0);
  },
);

test(
  'closing an actively streamed browser cleans up without unhandled rejections and keeps the Host usable',
  { skip: !['win32', 'darwin'].includes(process.platform), timeout: 60000 },
  async (t) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    t.after(() => {
      process.off('unhandledRejection', onUnhandled);
    });

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-stream-close-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const workbench = new WorkbenchServer(host);
    const dev = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<title>Stream close fixture</title><p>Ready</p>');
    });
    await new Promise<void>((r) => dev.listen(0, '127.0.0.1', r));
    t.after(async () => {
      await workbench.close();
      await host.close();
      dev.closeAllConnections();
      await new Promise<void>((r) => dev.close(() => r()));
      await fs.rm(await fs.realpath(directory), { recursive: true, force: true });
    });

    const started = await workbench.listen();
    const login = await fetch(started.launch_url, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const rpc = async (method: string, params: unknown) => {
      const response = await fetch(started.endpoint + '/api/v1/rpc', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: started.endpoint,
          'Content-Type': 'application/json',
          'X-Crossnode-Control': '1',
        },
        body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
      });
      const value = (await response.json()) as any;
      assert.equal(value.ok, true, JSON.stringify(value.error));
      return value.data;
    };

    await rpc('agent_profiles.create', {
      id: 'stream-close-profile',
      name: 'Stream close fixture',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
    });
    for (const chatId of ['chat-a', 'chat-b']) {
      await rpc('conversations.create', {
        id: chatId,
        project_id: fixture.config.workspace.id,
        agent_profile_id: 'stream-close-profile',
        expected_profile_revision: 1,
      });
    }
    const address = 'http://127.0.0.1:' + String((dev.address() as { port: number }).port);
    const scopeA = { project_id: fixture.config.workspace.id, target: { kind: 'conversation', id: 'chat-a' } };
    const scopeB = { project_id: fixture.config.workspace.id, target: { kind: 'conversation', id: 'chat-b' } };

    await rpc('task_browsers.open', { ...scopeA, id: 'close-while-streaming', url: address, width: 640, height: 480 });
    const query = new URLSearchParams({
      project_id: scopeA.project_id,
      target_kind: 'conversation',
      target_id: 'chat-a',
      browser_id: 'close-while-streaming',
      viewer_id: 'viewer-close',
    });
    const abort = new AbortController();
    const response = await fetch(started.endpoint + '/api/v1/browser-stream?' + query, {
      headers: { Cookie: cookie, 'X-Crossnode-Control': '1' },
      signal: abort.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let gotFrame = false;
    while (!gotFrame) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      buffer += decoder.decode(chunk.value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (JSON.parse(line).type === 'frame') gotFrame = true;
      }
    }

    // Close the page WHILE the stream viewer is still connected; then disconnect the viewer.
    await rpc('task_browsers.close', { ...scopeA, browser_id: 'close-while-streaming' });
    abort.abort();
    await reader.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 150));

    // Also verify disconnectOwner rejects asynchronously (never throws synchronously) on a closed browser.
    await assert.rejects(
      workbench.backend.browsers.disconnectOwner(host, 'close-while-streaming', 'viewer-close'),
      { code: 'NOT_FOUND' },
    );
    assert.deepEqual(unhandled, [], 'closing an actively streamed browser must not trigger unhandled rejections');

    // Subsequent session remains completely usable on the same Host.
    const nextTab = await rpc('task_browsers.open', { ...scopeB, id: 'after-close-tab', url: address, width: 640, height: 480 });
    assert.equal(nextTab.active, true);
    await rpc('task_browsers.close', { ...scopeB, browser_id: 'after-close-tab' });
    assert.equal(workbench.backend.browsers.live.size, 0);
    assert.deepEqual(unhandled, []);
  },
);
