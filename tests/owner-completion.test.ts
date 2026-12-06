import {seedLegacyApproval} from './helpers/legacy-approval.ts';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { ConnectionCatalogue } from '../packages/connection-service/src/catalogue.ts';
import { serviceCall } from '../packages/connection-service/src/control.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-owner-complete-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].approval_tools = ['changes_apply'];
  const host = await Host.open(fixture.config);
  await host.listen();
  const state = path.join(directory, 'service');
  const server = new WorkbenchServer(host, { connectionServiceDirectory: state });
  const launch = await server.listen();
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const headers = {
    cookie: login.headers.get('set-cookie')!.split(';')[0],
    origin: launch.endpoint,
    'Content-Type': 'application/json',
    'X-Crossnode-Control': '1',
  };
  const call = async (
    method: Procedure,
    params: Record<string, unknown> = {},
    request_id = randomUUID(),
  ) => {
    const response = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers,
      body: JSON.stringify({ api_version: '1', method, params, request_id }),
    });
    const value = await response.json();
    if (!value.ok) throw Object.assign(new Error(value.error.message), { code: value.error.code });
    return value.data as any;
  };
  t.after(async () => {
    await serviceCall(state, 'service.stop').catch(() => {});
    for (let i = 0; i < 80; i++) {
      if (
        await fs.readFile(path.join(state, 'service-state.json'), 'utf8').then(
          (s) => JSON.parse(s).status === 'stopped',
          () => true,
        )
      )
        break;
      await delay(100);
    }
    await server.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.ok(path.basename(directory).startsWith('crossnode-owner-complete-'));
    await fs.rm(directory, { recursive: true });
  });
  return { directory, fixture, host, server, state, headers, call };
}

test('Owner lookup reads explicit grant/key; Agent lookup remains isolated; global counts include closed projects beyond snapshot limits', async (t) => {
  const f = await setup(t),
    project_id = f.fixture.config.workspace.id;
  const a = f.host.store.create('p0-developer', 'changes_apply', 'same-key', {}).operation;
  const b = f.host.store.create('another-agent', 'changes_apply', 'same-key', {}).operation;
  f.host.store.finish(a.id, 'succeeded', {});
  f.host.store.finish(b.id, 'partial', {});
  assert.equal(
    (
      await f.call('operations.lookup', {
        project_id,
        grant_id: 'another-agent',
        idempotency_key: 'same-key',
      })
    ).operation.id,
    b.id,
  );
  await assert.rejects(
    f.call('operations.lookup', {
      project_id,
      grant_id: 'another-agent',
      idempotency_key: 'same-key',
      request_hash: 'sha256:' + '0'.repeat(64),
    }),
    { code: 'IDEMPOTENCY_CONFLICT' },
  );
  assert.equal(
    (
      (await f.host.invoke(f.fixture.token, {
        protocol_version: '0.1',
        tool: 'operations_lookup',
        arguments: { idempotency_key: 'same-key' },
      })) as any
    ).data.operation.id,
    a.id,
  );
  for (let i = 0; i < 125; i++) {
    const op = f.host.store.create('p0-developer', 'commands_start', 'unknown-' + i, {}).operation;
    f.host.store.finish(op.id, 'unknown', {});
  }
  const pending = await seedLegacyApproval(f.host,f.host.config.grants[0],'changes_apply',{idempotency_key:'approve',files:[{path:'later.txt',expected_hash:null,content:'redacted'}]});
  assert.equal(pending.status, 'awaiting_approval');
  const root = path.join(f.directory, 'second');
  await fs.mkdir(root);
  await f.call('projects.register', { id: 'closed-project', name: 'Closed', root });
  const other = await f.server.backend.open('closed-project');
  const uncertain = other.store.create('closed-agent', 'changes_apply', 'closed-key', {}).operation;
  other.store.finish(uncertain.id, 'unknown', {});
  await other.close();
  f.server.backend.hosts.delete('closed-project');
  const summary = await f.call('pending.summary');
  assert.equal(summary.complete, true);
  assert.equal(summary.approvals, 1);
  assert.equal(summary.reconciliation, 127);
  assert.equal(
    summary.projects.find((p: any) => p.project_id === 'closed-project').reconciliation,
    1,
  );
  assert.equal(f.server.backend.hosts.has('closed-project'), false);
  await assert.rejects(
    f.call('operations.lookup', {
      project_id: 'closed-project',
      grant_id: 'closed-agent',
      idempotency_key: 'closed-key',
    }),
    { code: 'PROJECT_CLOSED' },
  );
  const database = path.join(other.config.state_dir, 'operations.sqlite');
  await fs.rename(database, database + '.saved-for-test');
  const incomplete = await f.call('pending.summary');
  const missing = incomplete.projects.find((p: any) => p.project_id === 'closed-project');
  assert.equal(incomplete.complete, false);
  assert.equal(missing.approvals, null);
  assert.equal(missing.reconciliation, null);
  assert.equal(missing.error, 'STATE_UNAVAILABLE');
  assert.equal(f.server.backend.hosts.has('closed-project'), false);
  await assert.rejects(fs.access(database));
  await fs.rename(database + '.saved-for-test', database);
});

async function frame(response: Response, pattern: RegExp) {
  const reader = response.body!.getReader();
  let text = '';
  try {
    while (!pattern.test(text)) {
      const part = await reader.read();
      if (part.done) throw new Error('Stream ended before event');
      text += new TextDecoder().decode(part.value);
    }
    return text;
  } finally {
    await reader.cancel();
  }
}

test(
  'Owner HTTP enforces node/authentication and edit guards, archives isolated service records, and resumes authenticated event streams',
  { timeout: 60000 },
  async (t) => {
    const f = await setup(t);
    assert.equal(f.state, path.join(f.directory, 'service'));
    assert.equal(path.dirname(await fs.realpath(f.directory)), await fs.realpath(os.tmpdir()));
    assert.equal((await f.call('connection_service.status')).status, 'unavailable');
    const started = await Promise.all([
      f.call('connection_service.start'),
      f.call('connection_service.start'),
    ]);
    assert.equal(started[0].status, 'running');
    assert.equal(started[0].pid, started[1].pid);
    const profile = {
      version: 1,
      id: 'test-link',
      lifetime: 'timed',
      host_config_file: f.fixture.hostFile,
      grant_id: 'p0-developer',
      node: {
        id: 'fixture-node',
        name: 'Test',
        host: '127.0.0.1',
        username: 'fixture',
        host_key_sha256: 'SHA256:' + 'a'.repeat(43),
        remote_root: '/test',
        remote_claude: '/bin/claude',
      },
      remote_directory: '/test/bridge',
    };
    // Owner-managed bridges must reference an already registered server identity.
    // Register both identities so the later edit exercises its confirmation guard,
    // rather than failing earlier because its destination is unregistered.
    await assert.rejects(f.call('connections.register', profile), { code: 'NODE_REQUIRED' });
    await f.call('nodes.register', profile.node);
    await f.call('nodes.register', { ...profile.node, id: 'fixture-node-alternate', host: 'localhost' });
    const registered = await f.call('connections.register', profile);
    const catalogue = new ConnectionCatalogue(path.join(f.state, 'connections.sqlite'));
    try {
      catalogue.bindPort(profile.id, 32100);
      const updated = { ...registered.profile, health_interval_ms: 2000 };
      const requestId = randomUUID();
      const edited = await f.call(
        'connections.update',
        { id: profile.id, expected_revision: 1, profile: updated },
        requestId,
      );
      assert.equal(edited.revision, 2);
      assert.throws(() => catalogue.bindPort(profile.id, 32101), {
        code: 'REMOTE_BINDING_CHANGED',
      });
      assert.deepEqual(
        await f.call(
          'connections.update',
          { id: profile.id, expected_revision: 1, profile: updated },
          requestId,
        ),
        edited,
      );
      await assert.rejects(
        f.call('connections.update', { id: profile.id, expected_revision: 1, profile: updated }),
        { code: 'VERSION_CONFLICT' },
      );
      await assert.rejects(
        f.call('connections.update', {
          id: profile.id,
          expected_revision: 2,
          profile: { ...updated, grant_id: 'other' },
        }),
        { code: 'SCOPE_DENIED' },
      );
      const changedIdentity = { ...updated, node: { ...updated.node, host: 'localhost' } };
      await assert.rejects(
        f.call('connections.update', {
          id: profile.id,
          expected_revision: 2,
          profile: changedIdentity,
        }),
        { code: 'SCOPE_DENIED' },
      );
      // Owner start now first authenticates the registered parent node.
      // This fixture deliberately has no SSH credential and must not connect.
      await assert.rejects(f.call('connections.start', { id: profile.id }), { code: 'AUTH_REQUIRED' });
      // Exercise the service's pending-login lifecycle in this test's private
      // directory, retaining the Owner archive/revision/event-stream checks.
      assert.equal(
        (await serviceCall(f.state, 'connections.start', { id: profile.id })).status.state,
        'auth_required',
      );
      await assert.rejects(
        f.call('connections.archive', { id: profile.id, expected_revision: 2 }),
        {
          code: 'BUSY',
        },
      );
      await f.call('connections.stop', { id: profile.id });
      assert.equal(
        (
          await f.call('connections.update', {
            id: profile.id,
            expected_revision: 2,
            profile: changedIdentity,
            confirm_identity_change: true,
          })
        ).revision,
        3,
      );
      catalogue.bindPort(profile.id, 32101);
      assert.ok(catalogue.events().events.some((e) => e.kind === 'binding.reset_by_owner'));
      const latest = await f.call('connections.events', {
        latest: true,
        limit: 2,
        connection_id: profile.id,
      });
      assert.equal(latest.events.length, 2);
      assert.ok(latest.events.every((e: any) => e.connection_id === profile.id));
      assert.ok(latest.events[0].sequence < latest.events[1].sequence);
      const cursor = latest.events.at(-1).sequence;
      const stream = await fetch(
        f.server.endpoint +
          '/api/v1/connection-events?after=' +
          cursor +
          '&connection_id=' +
          profile.id,
        { headers: f.headers, signal: AbortSignal.timeout(5000) },
      );
      assert.equal(stream.status, 200);
      const waiting = frame(stream, /profile.archived/);
      await f.call('connections.archive', { id: profile.id, expected_revision: 3 });
      assert.match(await waiting, /profile.archived/);
      assert.deepEqual(await f.call('connections.list'), []);
      assert.ok((await f.call('connections.get', { id: profile.id })).archived_at);
      // The unauthenticated Owner request stops at parent-node authentication;
      // independently verify the real isolated service rejects archived starts.
      await assert.rejects(f.call('connections.start', { id: profile.id }), {
        code: 'AUTH_REQUIRED',
      });
      await assert.rejects(serviceCall(f.state, 'connections.start', { id: profile.id }), {
        code: 'INVALID_REQUEST',
      });
      assert.equal((await f.call('connections.get', { id: profile.id })).desired, 'stopped');
      await assert.rejects(
        f.call('connections.renew', {
          id: profile.id,
          expected_revision: 4,
          expires_at: new Date(Date.now() + 8 * 3600000).toISOString(),
          request_id: 'archived-renew',
        }),
        { code: 'INVALID_REQUEST' },
      );
      const resumed = await fetch(
        f.server.endpoint +
          '/api/v1/connection-events?after=' +
          cursor +
          '&connection_id=' +
          profile.id,
        { headers: f.headers, signal: AbortSignal.timeout(5000) },
      );
      assert.match(await frame(resumed, /profile.archived/), /profile.archived/);
      const denied = await fetch(f.server.endpoint + '/api/v1/connection-events?after=0');
      assert.equal(denied.status, 401);
      const initial = await f.call('system.events', { latest: true, limit: 1 });
      const last = initial.at(-1)?.sequence ?? 0;
      const management = await fetch(f.server.endpoint + '/api/v1/system-events?after=' + last, {
        headers: f.headers,
        signal: AbortSignal.timeout(5000),
      });
      const mgmtWaiting = frame(management, /tasks.create/);
      await f.call('tasks.create', {
        project_id: 'p0-workspace',
        id: 'stream-test',
        title: 'Stream test',
      });
      assert.match(await mgmtWaiting, /tasks.create/);
      const tail = await f.call('system.events', { latest: true, limit: 1 });
      assert.equal(tail.length, 1);
      assert.equal(tail[0].kind, 'tasks.create');
      catalogue.event('other-link', 'retained', {});
      const first = catalogue.events(0, 1, true).events[0].sequence;
      catalogue.db.prepare('DELETE FROM connection_events WHERE seq < ?').run(first);
      const gap = await fetch(
        f.server.endpoint + '/api/v1/connection-events?after=1&connection_id=empty-link',
        { headers: f.headers, signal: AbortSignal.timeout(5000) },
      );
      const gapFrames = frame(gap, /gap.finished/);
      await delay(1000);
      catalogue.event('empty-link', 'gap.finished', {});
      const gapText = await gapFrames;
      assert.equal((gapText.match(/event: reset/g) ?? []).length, 1);
      assert.ok(gapText.includes('id: ' + (first - 1) + '\nevent: reset'));
    } finally {
      catalogue.close();
    }
  },
);

test('Connection audit tail is bounded, filtered and reports retention gaps', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-audit-tail-'));
  const catalogue = new ConnectionCatalogue(path.join(directory, 'events.sqlite'));
  try {
    for (let i = 0; i < 230; i++) catalogue.event(i % 2 ? 'a' : 'b', 'test', { i });
    const tail = catalogue.events(0, 3, true, 'a');
    assert.deepEqual(
      tail.events.map((e) => e.details.i),
      [225, 227, 229],
    );
    const seq = tail.events.at(-1)!.sequence;
    catalogue.event('a', 'next', {});
    assert.equal(catalogue.events(seq, 3, false, 'a').events.length, 1);
    catalogue.db.prepare('DELETE FROM connection_events WHERE seq<100').run();
    assert.equal(catalogue.events(1).history_truncated, true);
  } finally {
    catalogue.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    await fs.rm(directory, { recursive: true });
  }
});
