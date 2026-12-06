import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { FrontendPreview, previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { normalizeToolResult } from '../packages/mcp-bridge/src/content.ts';
import { hostBinding } from '../packages/connection-service/src/catalogue.ts';
import { requireFrontendService } from '../scripts/frontend-service.ts';

test('Browser preview authorization is frozen, old supervisors reject it, and restricted RPC cannot reach production control', () => {
  assert.throws(
    () =>
      requireFrontendService(
        { capabilities: { visual_origins: true, frontend_migration: 1 } },
        [],
        true,
      ),
    { code: 'SERVICE_UPGRADE_REQUIRED' },
  );
  assert.doesNotThrow(() =>
    requireFrontendService({ capabilities: { frontend_browser_preview: 1 } }, [], true),
  );
  const base = { grants: [{ expires_at: 'one' }] };
  assert.notEqual(
    hostBinding(base),
    hostBinding({ ...base, frontend_preview: { desktop_id: 'desktop', narrow_id: 'narrow' } }),
  );
  for (const method of [
    'projects.register',
    'projects.open',
    'commands.register',
    'grants.issue',
    'sessions.create',
    'teams.start',
    'teams.resume',
    'nodes.connect',
    'backups.restore',
    'extensions.create',
    'connection_service.start',
  ])
    assert.throws(() => previewRpcGuard('fixture', method, {}), { code: 'SCOPE_DENIED' });
  assert.throws(
    () => previewRpcGuard('fixture', 'tools.invoke', { request: { tool: 'changes_apply' } }),
    { code: 'SCOPE_DENIED' },
  );
  assert.throws(() => previewRpcGuard('fixture', 'tasks.create', { project_id: 'other' }), {
    code: 'SCOPE_DENIED',
  });
  assert.doesNotThrow(() => previewRpcGuard('fixture', 'tasks.create', { project_id: 'fixture' }));
});

test(
  'Remote-ready browser bridge opens two real local viewports, returns PNGs, enforces fixture scope and repairs browser loss',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-frontend-browser-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    fixture.config.frontend_preview = {
      desktop_id: 'desktop-' + randomUUID(),
      narrow_id: 'narrow-' + randomUUID(),
      channel: 'msedge',
    };
    fixture.config.grants[0].browser_ids = [
      fixture.config.frontend_preview.desktop_id,
      fixture.config.frontend_preview.narrow_id,
    ];
    const assets = path.join(fixture.root, 'dist/workbench');
    await fs.mkdir(assets, { recursive: true });
    await fs.writeFile(
      path.join(assets, 'index.html'),
      '<!doctype html><title>Crossnode browser fixture</title><div id="root"><h1>Browser fixture</h1><button id="create">Create fixture task</button><button id="blocked">Try forbidden registration</button><p id="result"></p></div><script src="/app.js"></script>',
    );
    await fs.writeFile(
      path.join(assets, 'app.js'),
      `const rpc=async(method,params)=>{const response=await fetch('/api/v1/rpc',{method:'POST',headers:{'Content-Type':'application/json','X-Crossnode-Control':'1'},body:JSON.stringify({api_version:'1',request_id:crypto.randomUUID(),method,params})});document.querySelector('#result').textContent=JSON.stringify(await response.json());};document.querySelector('#create').onclick=()=>rpc('tasks.create',{id:'from-browser',project_id:'frontend-browser-fixture',title:'Created through actual UI'});document.querySelector('#blocked').onclick=()=>rpc('projects.register',{id:'forbidden',name:'Forbidden',root:'C:/'});`,
    );
    const host = await Host.open(fixture.config);
    await host.listen();
    const preview = new FrontendPreview(host);
    t.after(async () => {
      await host.close();
      await preview.close();
      const real = await fs.realpath(directory);
      assert.equal(real, path.resolve(directory));
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-frontend-browser-'));
      await fs.rm(real, { recursive: true });
    });
    await preview.open();
    const bridge: any = new BridgeClient(fixture.bridge);
    // createFixture's endpoint_file normally belongs to its CLI; use this actual Host endpoint.
    await fs.writeFile(
      path.join(fixture.state, 'ready.json'),
      JSON.stringify({
        endpoint: 'http://127.0.0.1:' + String((host.server!.address() as { port: number }).port),
      }),
    );
    const info = (await bridge.call('workspace_info', {})).data as any;
    assert.equal(info.browser_resources.length, 2);
    assert.deepEqual(info.visual_origins, []);
    assert.equal(info.browser_resources[0].production_owner_access, false);
    const desktop = fixture.config.frontend_preview.desktop_id,
      narrow = fixture.config.frontend_preview.narrow_id;
    for (const id of [desktop, narrow]) {
      const snapshot = (await bridge.call('browser_snapshot', { browser_id: id })).data as any;
      assert.match(snapshot.text, /Browser fixture/);
      assert.doesNotMatch(snapshot.text, /AUTH_REQUIRED/);
      const screenshot = await bridge.call('browser_screenshot', { browser_id: id });
      const normalized = normalizeToolResult('browser_screenshot', screenshot);
      assert.equal(normalized.images.length, 1);
      assert.equal(normalized.images[0].mimeType, 'image/png');
      if (id === narrow) assert.equal(normalized.images[0].width, 390);
    }
    const endpoint = info.browser_resources[0].url;
    const deniedNavigation = await bridge.call('browser_navigate', {
      browser_id: desktop,
      url: 'https://example.com',
      idempotency_key: 'deny-external',
    });
    assert.equal(deniedNavigation.data.status, 'failed');
    assert.equal(deniedNavigation.data.result.error.code, 'SCOPE_DENIED');
    await assert.rejects(bridge.call('browser_snapshot', { browser_id: 'other-browser' }));
    await bridge.call('browser_action', {
      browser_id: desktop,
      action: 'click',
      selector: '#create',
      idempotency_key: 'click-create',
    });
    const until = Date.now() + 5000;
    let rendered = '';
    do {
      rendered = String(
        ((await bridge.call('browser_snapshot', { browser_id: desktop })).data as any).text,
      );
      if (rendered.includes('Created through actual UI')) break;
      await new Promise((r) => setTimeout(r, 50));
    } while (Date.now() < until);
    assert.match(rendered, /Created through actual UI/);
    await bridge.call('browser_action', {
      browser_id: desktop,
      action: 'click',
      selector: '#blocked',
      idempotency_key: 'click-blocked',
    });
    const end = Date.now() + 5000;
    do {
      rendered = String(
        ((await bridge.call('browser_snapshot', { browser_id: desktop })).data as any).text,
      );
      if (rendered.includes('SCOPE_DENIED')) break;
      await new Promise((r) => setTimeout(r, 50));
    } while (Date.now() < end);
    assert.match(rendered, /SCOPE_DENIED/);
    assert.equal(
      preview.server!.backend.db.prepare('SELECT COUNT(*) AS count FROM projects').get()!.count,
      1,
    );
    const legacy = await preview
      .browsers!.live.get(desktop)!
      .context.request.get(endpoint + '/api/snapshot', { headers: { 'X-Crossnode-Control': '1' } });
    assert.equal(legacy.status(), 403);
    await preview.browsers!.close(preview.previewHost!, narrow);
    assert.equal(preview.healthy(), false);
    await preview.ensureReady();
    assert.equal(preview.healthy(), true);
    assert.equal(preview.server!.backend.sessions.live.size, 0);
    await preview.close();
    assert.equal(preview.healthy(), false);
  },
);
