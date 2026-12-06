import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';
test('Node onboarding requires Owner authentication, strict schemas, and is denied in the browser acceptance fixture', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-onboarding-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture')),
    host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host),
    launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-onboarding-api-'));
    await fs.rm(directory, { recursive: true });
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const headers = {
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    origin: launch.endpoint,
    'Content-Type': 'application/json',
    'X-Crossnode-Control': '1',
  };
  const rpc = (method: string, params: unknown, auth = true) =>
    fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: { ...headers, cookie: auth ? headers.cookie : '' },
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
    });
  assert.equal(
    (await rpc('nodes.onboarding.host_key', { host: '127.0.0.1', port: 22 }, false)).status,
    401,
  );
  const bad = await (await rpc('nodes.onboarding.host_key', { host: 'bad host', port: 22 })).json();
  assert.equal(bad.error.code, 'INVALID_REQUEST');
  const expired = await (
    await rpc('nodes.onboarding.start', {
      id: 'missing',
      host_probe_id: 'missing',
      confirmed_fingerprint: 'SHA256:' + 'A'.repeat(43),
      username: 'dev',
      credentials: { password: 'SYNTHETIC' },
    })
  ).json();
  assert.equal(expired.error.code, 'HOST_PROBE_EXPIRED');
  assert.equal(server.backend.capabilities().features.node_auto_environment_setup, true);
  for (const method of ['host_key', 'start', 'get', 'select_user', 'prepare', 'finish', 'cancel'])
    assert.throws(
      () => previewRpcGuard(fixture.config.workspace.id, 'nodes.onboarding.' + method, {}),
      { code: 'SCOPE_DENIED' },
    );
  assert.equal(server.backend.nodes.list().length, 0);
  server.backend.nodes.register({
    id: 'no-agent-yet',
    name: 'Fresh server',
    host: '127.0.0.1',
    username: 'dev',
    host_key_sha256: 'SHA256:' + 'A'.repeat(43),
    remote_root: '/home/dev/.local/share/crossnode',
  });
  assert.throws(
    () =>
      server.backend.sessions.create(
        {
          id: 'missing-cli',
          project_id: fixture.config.workspace.id,
          node_id: 'no-agent-yet',
          grant_id: 'not-issued',
          provider: 'claude',
          prompt: 'No model should start',
          idempotency_key: 'missing-cli',
          timeout_ms: 1000,
        },
        host,
      ),
    { code: 'INVALID_CONFIG' },
  );
  assert.equal(server.backend.sessions.list().length, 0);
  assert.equal(host.store.operationCount(), 0);
});
