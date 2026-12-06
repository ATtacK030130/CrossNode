import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
test('Versioned HTTP API exports contracts, deduplicates management requests, and streams committed events', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-api-'));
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
    assert.ok(path.basename(directory).startsWith('crossnode-api-'));
    await fs.rm(directory, { recursive: true });
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' }),
    cookie = login.headers.get('set-cookie')!.split(';')[0];
  const headers = {
    cookie,
    'X-Crossnode-Control': '1',
    origin: launch.endpoint,
    'Content-Type': 'application/json',
  };
  const body = {
    api_version: '1',
    request_id: randomUUID(),
    method: 'grants.issue',
    params: { project_id: 'p0-workspace', session_id: 'http-session', modes: ['read'] },
  };
  const rpc = async (value: unknown) => {
    const res = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers,
      body: JSON.stringify(value),
    });
    return { status: res.status, value: await res.json() };
  };
  const first = await rpc(body),
    repeat = await rpc(body);
  assert.equal(first.status, 200);
  assert.equal(first.value.data.id, repeat.value.data.id);
  assert.equal(host.config.grants.length, 2);
  const conflict = await rpc({ ...body, params: { ...body.params, session_id: 'different' } });
  assert.equal(conflict.value.ok, false);
  assert.equal(conflict.value.request_id, body.request_id);
  assert.equal(conflict.value.error.code, 'IDEMPOTENCY_CONFLICT');
  const schema = await fetch(launch.endpoint + '/api/v1/schema', { headers });
  assert.equal((await schema.json()).api_version, '1');
  const abort = new AbortController();
  const stream = await fetch(launch.endpoint + '/api/v1/events?project_id=p0-workspace&after=0', {
    headers,
    signal: abort.signal,
  });
  assert.equal(stream.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = stream.body!.getReader();
  const result = await reader.read();
  assert.match(new TextDecoder().decode(result.value), /grant.issued/);
  await reader.cancel();
  abort.abort();
  const denied = await rpc({
    ...body,
    request_id: randomUUID(),
    method: 'tools.invoke',
    params: {
      project_id: 'p0-workspace',
      request: {
        protocol_version: '0.1',
        tool: 'files_read',
        arguments: { paths: ['../outside'] },
      },
    },
  });
  assert.equal(denied.value.error.code, 'SCOPE_DENIED');
  const connectionStatus = await rpc({
    api_version: '1',
    request_id: randomUUID(),
    method: 'connection_service.status',
    params: {},
  });
  assert.equal(connectionStatus.value.ok, true);
  assert.ok(['running', 'unavailable'].includes(connectionStatus.value.data.status));
  const missingConnection = await rpc({
    api_version: '1',
    request_id: randomUUID(),
    method: 'connections.get',
    params: { id: 'missing-' + randomUUID() },
  });
  assert.equal(
    missingConnection.value.error.code,
    connectionStatus.value.data.status === 'running' ? 'NOT_FOUND' : 'SERVICE_UNAVAILABLE',
  );
});
