import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';

test('Owner API keeps viewport task-bound, supplies sharp device pixels and returns automatic input to Agent',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-direct-api-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const server = new WorkbenchServer(host);
    const dev = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>Direct browser</title><style>body{font:16px sans-serif;background:#fff;color:#151515}input{margin:20px}</style><h1>清晰的文字 / Sharp text</h1><input id="entry"><button id="counter" onclick="this.textContent=Number(this.textContent)+1">0</button>');
    });
    await new Promise<void>(resolve => dev.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      await server.close();
      await host.close();
      dev.closeAllConnections();
      await new Promise<void>(resolve => dev.close(() => resolve()));
      const real = await fs.realpath(directory);
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-direct-api-'));
      await fs.rm(real, { recursive: true });
    });
    const started = await server.listen();
    const login = await fetch(started.launch_url, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const rpc = async (method: string, params: unknown) => {
      const response = await fetch(started.endpoint + '/api/v1/rpc', {
        method: 'POST', headers: { Cookie: cookie, Origin: started.endpoint, 'Content-Type': 'application/json', 'X-Crossnode-Control': '1' },
        body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
      });
      const result = await response.json() as any;
      if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
      return result.data;
    };
    await rpc('agent_profiles.create', { id: 'direct-profile', name: 'Direct fixture', provider: 'claude', node_id: 'local', executable: process.execPath });
    for (const id of ['direct-chat', 'other-chat']) await rpc('conversations.create', {
      id, project_id: fixture.config.workspace.id, agent_profile_id: 'direct-profile', expected_profile_revision: 1,
    });
    await rpc('services.register', { project_id: fixture.config.workspace.id, id: 'direct-service', profile_id: 'probe',
      url: 'http://127.0.0.1:' + (dev.address() as { port: number }).port, max_duration_ms: 60000 });
    const operation = host.store.create('local-owner', 'service_start', 'direct-service-running', {}).operation;
    host.store.finish(operation.id, 'running', null);
    server.backend.db.prepare('UPDATE services SET operation_id=? WHERE id=?').run(operation.id, 'direct-service');
    const scope = { project_id: fixture.config.workspace.id, target: { kind: 'conversation', id: 'direct-chat' } };
    await rpc('task_browsers.open', { ...scope, id: 'direct-browser', service_id: 'direct-service', width: 800, height: 600 });
    const params = { ...scope, browser_id: 'direct-browser' };
    const live = server.backend.browsers.live.get('direct-browser')!;
    const original = await rpc('task_browsers.state', params);
    await assert.rejects(rpc('task_browsers.viewport', { ...params, target: { kind: 'conversation', id: 'other-chat' },
      viewer_id: 'direct-viewer', width: 640, height: 480, device_scale_factor: 2 }), { code: 'SCOPE_DENIED' });
    assert.equal(live.page.viewportSize()!.width, 800);
    let state = await rpc('task_browsers.viewport', { ...params, viewer_id: 'direct-viewer', width: 640, height: 480, device_scale_factor: 2 });
    assert.equal(state.mode, 'agent', 'viewing/resizing must not seize user control');
    assert.equal(state.owner_id, null);
    assert.ok(state.viewport_epoch > original.viewport_epoch);
    assert.deepEqual(live.page.viewportSize(), { width: 640, height: 480 });

    const sharp = await new Promise<any>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('No sharp 2x frame')), 12000);
      let unsubscribe: (() => Promise<void>) | undefined;
      server.backend.browsers.subscribeFrames(host, 'direct-browser', frame => {
        if (frame.mime_type !== 'image/png' || frame.width !== 1280 || frame.height !== 960) return;
        clearTimeout(timeout);
        resolve(frame);
        queueMicrotask(() => { void unsubscribe?.(); });
      }).then(stop => { unsubscribe = stop; t.after(stop); }, reject);
    });
    assert.equal(sharp.viewport_width, 640);
    assert.equal(sharp.viewport_height, 480);
    assert.equal(sharp.data.readUInt32BE(16), 1280);
    assert.equal(sharp.data.readUInt32BE(20), 960);
    const agentScreenshot = await server.backend.browsers.screenshot(host, 'direct-browser');
    const cssShot = (await server.backend.artifacts.readBytes(host, agentScreenshot.id)).bytes;
    assert.equal(cssShot.readUInt32BE(16), 640, 'Agent screenshots need not inherit viewer pixel density');
    assert.equal(await live.page.evaluate(() => devicePixelRatio), 2, 'Agent screenshot must not change the live viewer density');

    state = await rpc('task_browsers.control', { ...params, owner_id: 'direct-viewer', action: 'take', automatic: true });
    assert.equal(state.owner_control_mode, 'automatic');
    await live.page.locator('#entry').focus();
    const input = { ...params, owner_id: 'direct-viewer', control_epoch: state.control_epoch,
      viewport_epoch: state.viewport_epoch, sequence: 1, input: { type: 'text', text: '随时直接输入' } };
    await rpc('task_browsers.input', input);
    await rpc('task_browsers.input', input);
    assert.equal(await live.page.locator('#entry').inputValue(), '随时直接输入', 'retrying the same input cannot duplicate it');
    await assert.rejects(live.interaction.runAction({ session_id: 'fixture-agent' }, async () => {}), { code: 'BROWSER_OWNER_CONTROLLED' });
    const deadline = Date.now() + 6500;
    while ((await rpc('task_browsers.state', params)).mode !== 'agent') {
      assert.ok(Date.now() < deadline, 'automatic input must not wait for a manual return');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    state = await rpc('task_browsers.state', params);
    assert.equal(state.owner_control_mode, null);
    await assert.rejects(rpc('task_browsers.input', { ...input, sequence: 2 }), { code: 'BROWSER_CONTROL_CHANGED' });
    await live.interaction.runAction({ session_id: 'fixture-agent', expected_revision: state.page_revision }, () => live.page.locator('#counter').click());
    assert.equal(await live.page.locator('#counter').innerText(), '1');
    assert.equal(server.backend.db.prepare('SELECT COUNT(*) AS n FROM agent_sessions').get()!.n, 0);
  });
