import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';

test('Native file picker and model catalog require Owner context; isolated preview cannot open a desktop dialog or CLI', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-options-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture')),
    host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host);
  const launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-model-options-api-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, params: unknown, auth = true) => {
    const response = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        cookie: auth ? cookie : '',
        origin: launch.endpoint,
        'X-Crossnode-Control': '1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
    });
    return { status: response.status, value: await response.json() };
  };
  for (const method of ['system.select_file', 'agent_profiles.models', 'agent_profiles.antigravity_login',
    'agent_profiles.discovery.start', 'agent_profiles.discovery.get', 'agent_profiles.discovery.cancel'])
    assert.equal((await call(method, {}, false)).status, 401);
  assert.equal(
    (await call('system.select_file', { kind: 'arbitrary_command' })).value.error.code,
    'INVALID_REQUEST',
  );
  const model = await call('agent_profiles.models', {
    profile: { node_id: 'local', provider: 'codex' },
  });
  assert.equal(model.value.data.reason, 'EXECUTABLE_REQUIRED');
  assert.equal(model.value.data.model_called, false);
  // The sign-in launcher refuses anything but a local Antigravity CLI.
  const signIn = await call('agent_profiles.antigravity_login', {
    profile: { node_id: 'local', provider: 'codex', executable: process.execPath },
  });
  assert.equal(signIn.value.error.code, 'INVALID_REQUEST');
  for (const method of [
    'system.select_file',
    'agent_profiles.models',
    'agent_profiles.antigravity_login',
    'agent_profiles.discovery.start',
    'agent_profiles.discovery.get',
    'agent_profiles.discovery.cancel',
    'sessions.options.set',
    'teams.member_options.set',
  ])
    assert.throws(() => previewRpcGuard(fixture.config.workspace.id, method, {}), {
      code: 'SCOPE_DENIED',
    });
  assert.throws(
    () =>
      previewRpcGuard(fixture.config.workspace.id, 'teams.member_options.get', {
        team_id: 'outside',
        member_id: 'outside',
      }),
    { code: 'SCOPE_DENIED' },
  );
});
