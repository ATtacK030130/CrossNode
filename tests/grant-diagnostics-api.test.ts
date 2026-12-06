import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { procedures } from '../packages/coordinator/src/contracts.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import type { RpcData } from '../packages/client/src/types.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-grant-diagnostics-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].permission_mode = 'auto';
  fixture.config.grants[0].expires_at = new Date(Date.now() + 60_000).toISOString();
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
    allowQuotaReads: false,
  });
  const launch = await server.listen();
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  assert.equal(login.status, 303);
  const headers = {
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    origin: launch.endpoint,
    'Content-Type': 'application/json',
    'X-Crossnode-Control': '1',
  };
  const request = async (
    method: Procedure,
    params: Record<string, unknown>,
    selectedHeaders: Record<string, string> = headers,
  ) => fetch(launch.endpoint + '/api/v1/rpc', {
    method: 'POST', headers: selectedHeaders,
    body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
  });
  const call = async <M extends Procedure>(method: M, params: Record<string, unknown>) => {
    const response = await request(method, params);
    const value = await response.json() as any;
    if (!value.ok) throw Object.assign(new Error(value.error.message), { code: value.error.code });
    return value.data as RpcData<M>;
  };
  const read = (grantId = fixture.config.grants[0].id, projectId = fixture.config.workspace.id) =>
    call('grants.get', { project_id: projectId, grant_id: grantId });
  t.after(async () => {
    await server.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-grant-diagnostics-'));
    await fs.rm(resolved, { recursive: true });
  });
  return { directory, fixture, host, server, launch, headers, request, call, read };
}

test('single-grant diagnostics expose lifecycle authority without expiry or maintenance side effects', async t => {
  const f = await setup(t), grant = f.host.config.grants[0];
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  f.host.startSessionAuthority(grant.id, grant.session_id);
  const firstLifetime = f.host.grantLifetime(grant.id);
  now += 160_000;
  f.host.assertSessionAuthority(grant.id, grant.session_id);
  const currentLifetime = f.host.grantLifetime(grant.id);
  assert.equal(currentLifetime.expires_at, null);assert.deepEqual(currentLifetime,firstLifetime);
  const configBefore = JSON.stringify(f.host.config);
  const eventsBefore = f.host.store.db.prepare('SELECT count(*) n FROM events').get()!.n;
  const operationsBefore = f.host.store.db.prepare('SELECT count(*) n FROM operations').get()!.n;
  const managementBefore = f.server.backend.db.prepare('SELECT count(*) n FROM management_requests').get()!.n;
  const renew = t.mock.method(f.host, 'startSessionAuthority', () => assert.fail('Diagnostics must not start authority'));
  t.mock.method(LocalControl.prototype, 'snapshot', () => assert.fail('Diagnostics must not load the full project snapshot'));
  const result = await f.read();
  assert.deepEqual(result, {
    id: grant.id,
    session_id: grant.session_id,
    modes: ['read', 'edit', 'execute'],
    command_profiles: ['test', 'probe'],
    permission_mode: 'auto',
    ...currentLifetime,
    revoked: false,
    revocation_reason: null,
  });
  assert.equal(result!.original_expires_at, grant.expires_at);
  assert.equal(result!.session_managed, true);
  assert.equal(result!.expires_at, null);assert.equal(result!.lifetime_kind,'session');
  assert.equal(JSON.stringify(result).includes(grant.token_hash), false);
  assert.equal(JSON.stringify(result).includes(f.fixture.token), false);
  assert.deepEqual(Object.keys(result!).sort(), [
    'id', 'session_id', 'modes', 'command_profiles', 'permission_mode', 'expires_at',
    'original_expires_at', 'session_managed', 'lifetime_kind', 'revoked', 'revocation_reason',
  ].sort());
  now += 160_000;
  assert.equal((await f.read())!.expires_at, currentLifetime.expires_at, 'Reading must not roll the approaching expiry forward');
  assert.equal(renew.mock.calls.length, 0);
  assert.equal(JSON.stringify(f.host.config), configBefore);
  assert.equal(f.host.store.db.prepare('SELECT count(*) n FROM events').get()!.n, eventsBefore);
  assert.equal(f.host.store.db.prepare('SELECT count(*) n FROM operations').get()!.n, operationsBefore);
  assert.equal(f.server.backend.db.prepare('SELECT count(*) n FROM management_requests').get()!.n, managementBefore);
  const projected = new LocalControl(f.host).grantDiagnostic(grant.id)!;
  projected.modes.length = 0; projected.command_profiles.length = 0;
  assert.deepEqual(grant.modes, ['read', 'edit', 'execute']);
  assert.deepEqual(grant.command_profiles, ['test', 'probe']);
});

test('diagnostics distinguish ordinary session completion from explicit revocation without reviving credentials', async t => {
  const f = await setup(t), first = f.host.config.grants[0];
  f.host.startSessionLease(first.id, first.session_id);
  f.host.endSessionLease(first.id, first.session_id, 'session_finished');
  const finished = await f.read();
  assert.equal(finished!.revoked, true);
  assert.equal(finished!.revocation_reason, 'session_finished');
  assert.equal(finished!.session_managed, false);
  assert.throws(() => f.host.authenticate(f.fixture.token), { code: 'GRANT_REVOKED' });
  const issued = await f.call('grants.issue', {
    project_id: f.fixture.config.workspace.id, session_id: 'explicit-stop', modes: ['read'],
  });
  await f.call('grants.revoke', { project_id: f.fixture.config.workspace.id, grant_id: issued.id });
  const revoked = await f.read(issued.id);
  assert.equal(revoked!.revoked, true);
  assert.equal(revoked!.revocation_reason, 'owner_revoked');
  assert.deepEqual(revoked!.modes, ['read']);
  assert.equal(revoked!.permission_mode, null);
  assert.equal(f.server.backend.db.prepare('SELECT count(*) n FROM agent_sessions').get()!.n, 0);
});

test('grant diagnostics stay in the selected project and never reopen a closed project', async t => {
  const f = await setup(t), grant = f.host.config.grants[0];
  const otherRoot = path.join(f.directory, 'other-project');
  await fs.mkdir(otherRoot);
  await f.call('projects.register', { id: 'other-project', name: 'Other', root: otherRoot });
  const issued = await f.call('grants.issue', {
    project_id: 'other-project', session_id: 'other-session', modes: ['read', 'execute'],
  });
  assert.equal(await f.read('missing-grant'), null);
  assert.equal(await f.read(issued.id), null, 'A grant in another Host is not a lookup fallback');
  assert.equal(await f.read(grant.id, 'other-project'), null);
  assert.equal((await f.read(issued.id, 'other-project'))!.session_id, 'other-session');
  await assert.rejects(f.read(grant.id, 'missing-project'), { code: 'NOT_FOUND' });
  const other = f.server.backend.hosts.get('other-project')!;
  await other.close();
  f.server.backend.hosts.delete('other-project');
  await assert.rejects(f.read(issued.id, 'other-project'), { code: 'PROJECT_CLOSED' });
  assert.equal(f.server.backend.hosts.has('other-project'), false);
});

test('grant diagnostics require the existing owner HTTP session and strict project/grant parameters', async t => {
  const f = await setup(t), grant = f.host.config.grants[0];
  const params = { project_id: f.fixture.config.workspace.id, grant_id: grant.id };
  const { cookie: _cookie, ...unauthenticated } = f.headers;
  const anonymous = await f.request('grants.get', params, unauthenticated);
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json() as any).error.code, 'AUTH_REQUIRED');
  const capability = await f.request('grants.get', params, { ...unauthenticated, authorization: 'Bearer ' + f.fixture.token });
  assert.equal(capability.status, 401, 'An Agent capability does not authenticate the owner API');
  assert.equal((await capability.json() as any).error.code, 'AUTH_REQUIRED');
  const wrongOrigin = await f.request('grants.get', params, { ...f.headers, origin: 'http://127.0.0.1:1' });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(procedures['grants.get'].safeParse({ ...params, refresh: true }).success, false);
  assert.equal(procedures['grants.get'].safeParse({ grant_id: grant.id }).success, false);
  assert.equal((await f.read())!.id, grant.id);
});
