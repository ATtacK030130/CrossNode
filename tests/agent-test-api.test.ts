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

test('Owner HTTP tests the current unsaved profile without issuing project access, and requires inference confirmation', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-draft-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host);
  const launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-draft-api-'));
    await fs.rm(directory, { recursive: true });
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const headers = {
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    origin: launch.endpoint,
    'Content-Type': 'application/json',
    'X-Crossnode-Control': '1',
  };
  const rpc = async (method: string, params: unknown) => {
    const response = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers,
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
    });
    return response.json();
  };
  const profile = {
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [path.resolve('tests/fixtures/agent-connection-cli.mjs')],
  };
  server.backend.nodes.register({
    id: 'disconnected-test-node', name: 'Disconnected test node', host: '127.0.0.1',
    username: 'fixture', host_key_sha256: 'SHA256:' + 'A'.repeat(43),
    remote_root: '/fixture', remote_claude: '/fixture/claude',
  });
  const notStarted = await rpc('agent_profiles.test.start', {
    id: 'disconnected-test', profile: { provider: 'claude', node_id: 'disconnected-test-node' },
    mode: 'inference', confirm_model_call: true,
  });
  assert.equal(notStarted.ok, false);
  assert.equal(notStarted.error.code, 'DISCONNECTED');
  assert.equal(notStarted.error.outcome, 'rejected', 'a known pre-dispatch failure must not be described as an uncertain model call');
  const missing = await rpc('agent_profiles.test.get', { id: 'disconnected-test' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'NOT_FOUND', 'no test intent or model call was accepted');
  const before = JSON.stringify(host.config.grants);
  const declined = await rpc('agent_profiles.test.start', {
    id: 'no-confirm',
    profile,
    mode: 'inference',
  });
  assert.equal(declined.ok, false);
  assert.equal(declined.error.code, 'INVALID_REQUEST');
  const result = await rpc('agent_profiles.test.start', { id: 'unsaved-check', profile });
  assert.equal(result.ok, true);
  assert.equal(result.data.configuration_saved, false);
  assert.equal(result.data.resolved_executable, process.execPath);
  let finished = result.data;
  for (
    let i = 0;
    i < 200 && !['succeeded', 'failed', 'unknown', 'cancelled'].includes(finished.state);
    i++
  ) {
    await new Promise((r) => setTimeout(r, 20));
    finished = (await rpc('agent_profiles.test.get', { id: 'unsaved-check' })).data;
  }
  assert.equal(finished.state, 'succeeded');
  assert.equal(finished.mode, 'configuration');
  assert.equal(finished.model_response_verified, false);
  assert.equal(finished.model_call_attempted, false);
  const repeat = await rpc('agent_profiles.test.start', { id: 'unsaved-check', profile });
  assert.equal(repeat.data.id, 'unsaved-check');
  assert.equal(server.backend.agentProfiles.list().length, 0);
  assert.equal(server.backend.sessions.list().length, 0);
  assert.equal(JSON.stringify(host.config.grants), before);
  assert.equal(host.store.operationCount(), 0);
  const unauthenticated = await fetch(launch.endpoint + '/api/v1/rpc', {
    method: 'POST',
    headers: { ...headers, cookie: '' },
    body: JSON.stringify({
      api_version: '1',
      request_id: randomUUID(),
      method: 'agent_profiles.test.get',
      params: { id: 'unsaved-check' },
    }),
  });
  assert.equal(unauthenticated.status, 401);
  // The isolated preview cannot be used to launch or observe model tests.
  for (const [method, params] of [
    [
      'agent_profiles.test.start',
      { id: 'preview-denied', profile, mode: 'inference', confirm_model_call: true },
    ],
    ['agent_profiles.test.get', { id: 'unsaved-check' }],
    ['agent_profiles.test.cancel', { id: 'unsaved-check' }],
  ] as const)
    assert.throws(() => previewRpcGuard(fixture.config.workspace.id, method, params), {
      code: 'SCOPE_DENIED',
    });
});
