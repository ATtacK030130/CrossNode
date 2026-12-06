import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Commands } from '../packages/p0-host/src/commands.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { HostConfig } from '../packages/contracts/src/index.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-project-removal-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const options = {
    connectionServiceDirectory: path.join(directory, 'connections'),
    allowQuotaReads: false,
  };
  let host = await Host.open(fixture.config);
  await host.listen();
  let backend = new Backend(host, options);
  await backend.initialize();
  t.after(async () => {
    await backend.close();
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-project-removal-'));
    await fs.rm(actual, { recursive: true });
  });
  const call = async (
    method: Procedure,
    params: Record<string, unknown> = {},
    requestId = randomUUID(),
  ) =>
    (
      (await backend.invoke({ api_version: '1', request_id: requestId, method, params })) as {
        data: any;
      }
    ).data;
  const secondRoot = path.join(directory, 'second-folder');
  await fs.mkdir(secondRoot);
  await fs.writeFile(path.join(secondRoot, 'source.txt'), 'Preserved source.');
  await call('projects.register', {
    id: 'second',
    name: 'Original project name',
    root: secondRoot,
  });
  backend.agentProfiles.create({
    id: 'fixture-agent',
    name: 'Fixture agent',
    node_id: 'local',
    provider: 'claude',
    executable: process.execPath,
  });
  await call('conversations.create', {
    id: 'retained-chat',
    project_id: 'second',
    agent_profile_id: 'fixture-agent',
    expected_profile_revision: 1,
  });
  const now = new Date().toISOString();
  backend.db
    .prepare(
      'INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    )
    .run(
      'retained-turn',
      'retained-chat',
      'historical-intent',
      'fixture',
      'Historical user message',
      'succeeded',
      now,
      now,
    );
  const second = backend.requireOpen('second');
  const receipt = second.store.create(
    'local-owner',
    'commands_exec',
    'historical-operation',
    {},
  ).operation;
  second.store.finish(receipt.id, 'succeeded', { exit_code: 0, stdout: 'Historical output' });
  const artifact = path.join(second.config.state_dir, 'artifacts', 'artifact_fixture');
  await fs.mkdir(path.dirname(artifact));
  await fs.writeFile(artifact, 'Preserved artifact.');
  return {
    ...fixture,
    directory,
    secondRoot,
    options,
    receiptId: receipt.id,
    artifact,
    call,
    get host() {
      return host;
    },
    get backend() {
      return backend;
    },
    restart: async () => {
      await backend.close();
      await host.close();
      host = await Host.open(fixture.config);
      await host.listen();
      backend = new Backend(host, options);
      await backend.initialize();
    },
  };
}

test('removal hides a project without deleting files or history and reopening its folder restores the same identity', async (t) => {
  const f = await setup(t);
  f.backend.preferences.set('en', {
    project_id: 'second',
    view: 'sessions',
    item: 'retained-chat',
  });
  const originalHost = f.backend.requireOpen('second');
  await f.call('commands.register', {
    project_id: 'second',
    profile: {
      id: 'fixture-service-command',
      executable: process.execPath,
      args: ['--version'],
      timeout_ms: 1000,
      max_output_bytes: 1024,
    },
  });
  await f.call('services.register', {
    project_id: 'second',
    id: 'retained-service',
    profile_id: 'fixture-service-command',
    url: 'http://127.0.0.1:43123',
    max_duration_ms: 1000,
  });
  const manager = new Commands(originalHost.store, originalHost.config.node_id);
  f.backend.services.managers.set('second', manager);
  originalHost.shutdownHooks.add(() => manager.close());
  const requestId = randomUUID();
  const removed = await f.call('projects.remove', { project_id: 'second' }, requestId);
  assert.deepEqual(removed, { removed: true, project_id: 'second' });
  assert.equal(originalHost.closed, true);
  assert.equal(
    f.backend.services.managers.has('second'),
    false,
    'a restored project cannot reuse a manager bound to its closed Store',
  );
  assert.equal(f.backend.preferences.get().last_route, null);
  assert.deepEqual(
    (await f.call('projects.list')).map((project: any) => project.id),
    [f.config.workspace.id],
  );
  assert.equal((await f.call('system.diagnostics')).project_count, 1);
  assert.deepEqual(
    (await f.call('pending.summary')).projects.map((project: any) => project.project_id),
    [f.config.workspace.id],
  );
  for (const method of ['projects.get', 'projects.open', 'projects.inspect'] as const)
    await assert.rejects(f.call(method, { project_id: 'second' }), { code: 'NOT_FOUND' });
  assert.equal(
    await fs.readFile(path.join(f.secondRoot, 'source.txt'), 'utf8'),
    'Preserved source.',
  );
  assert.equal(await fs.readFile(f.artifact, 'utf8'), 'Preserved artifact.');
  assert.equal(
    f.backend.db.prepare('SELECT text FROM conversation_turns WHERE id=?').get('retained-turn')
      ?.text,
    'Historical user message',
  );
  const reopened = await f.call('projects.register', {
    id: 'new-ui-candidate',
    name: 'New candidate name',
    root: f.secondRoot,
  });
  assert.equal(reopened.id, 'second');
  assert.equal(
    (await f.call('projects.get', { project_id: 'second' })).name,
    'Original project name',
  );
  assert.equal(
    (await f.call('conversations.get', { conversation_id: 'retained-chat' })).id,
    'retained-chat',
  );
  assert.equal(f.backend.requireOpen('second').store.localGet(f.receiptId).status, 'succeeded');
  const restoredHost = f.backend.requireOpen('second');
  const start = t.mock.method(Commands.prototype, 'start', function (this: Commands, id: string) {
    assert.equal(this.store, restoredHost.store);
    this.store.finish(id, 'succeeded', { fixture: true });
    return { operation_id: id, status: 'running', execution_node_id: this.nodeId };
  });
  const restarted = await f.call('services.start', {
    project_id: 'second',
    service_id: 'retained-service',
    idempotency_key: 'restart-after-restore',
  });
  assert.equal(restarted.status, 'succeeded');
  assert.equal(start.mock.callCount(), 1);
  assert.notEqual(f.backend.services.managers.get('second'), manager);
  assert.equal(f.backend.services.managers.get('second')?.store, restoredHost.store);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM projects').get()!.n, 2);
  assert.deepEqual(await f.call('projects.remove', { project_id: 'second' }, requestId), removed);
  assert.equal(
    (await f.call('projects.get', { project_id: 'second' })).open,
    true,
    'late replay of the old remove request cannot remove a restored project',
  );
});

test('removed bootstrap projects stay absent after restart and their initial Host is actually stopped', async (t) => {
  const f = await setup(t);
  const projectId = f.config.workspace.id;
  f.backend.preferences.set('en', {
    project_id: projectId,
    view: 'sessions',
    item: null,
  });
  await f.call('projects.remove', { project_id: projectId });
  await f.restart();
  assert.equal(f.host.closed, true);
  assert.equal(f.host.server?.address(), null);
  assert.equal(f.backend.hosts.has(projectId), false);
  assert.equal(f.backend.preferences.get().last_route, null);
  assert.deepEqual(
    (await f.call('projects.list')).map((project: any) => project.id),
    ['second'],
  );
  await assert.rejects(f.call('projects.open', { project_id: projectId }), { code: 'NOT_FOUND' });
  const restored = await f.call('projects.register', {
    id: 'bootstrap-candidate',
    name: 'Restored folder',
    root: f.root,
  });
  assert.equal(restored.id, projectId);
  assert.notEqual(f.backend.requireOpen(projectId), f.host);
  assert.equal(f.backend.requireOpen(projectId).closed, false);
});

test('remove preserves active-work checks for every project and never reassigns retained identities', async (t) => {
  const f = await setup(t);
  for (const projectId of [f.config.workspace.id, 'second']) {
    const host = f.backend.requireOpen(projectId);
    host.busy = true;
    try {
      await assert.rejects(f.call('projects.remove', { project_id: projectId }), { code: 'BUSY' });
      assert.equal((await f.call('projects.get', { project_id: projectId })).open, true);
      assert.equal(
        f.backend.db.prepare('SELECT 1 FROM project_removals WHERE project_id=?').get(projectId),
        undefined,
      );
    } finally {
      host.busy = false;
    }
  }
  await f.backend.requireOpen('second').close();
  f.backend.hosts.delete('second');
  await f.call('projects.remove', { project_id: 'second' });
  const different = path.join(f.directory, 'different-folder');
  await fs.mkdir(different);
  await assert.rejects(
    f.call('projects.register', { id: 'second', name: 'Different', root: different }),
    { code: 'VERSION_CONFLICT' },
  );
  assert.equal(
    (await f.call('projects.register', { id: 'second', name: 'Same', root: f.secondRoot })).id,
    'second',
  );
});

test('the additive removal table preserves existing four-column project catalogues', async (t) => {
  const f = await setup(t);
  f.backend.db.exec('DROP TABLE project_removals');
  await f.restart();
  assert.equal(f.backend.db.prepare('PRAGMA table_info(projects)').all().length, 4);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM project_removals').get()!.n, 0);
  assert.equal((await f.call('projects.list')).length, 2);
});

test('backup includes removed project state without reopening it and restores the removal markers', async (t) => {
  const f = await setup(t);
  for (const projectId of [f.config.workspace.id, 'second'])
    await f.call('projects.remove', { project_id: projectId });
  const open = t.mock.method(f.backend, 'open', async () => {
    throw new Error('Backup must not reopen a removed Host');
  });
  const saved = await f.call('backups.create');
  assert.equal(open.mock.callCount(), 0);
  assert.equal(f.backend.hosts.size, 0);
  assert.deepEqual(await f.call('projects.list'), []);
  open.mock.restore();
  const restored = await f.call('backups.restore', {
    backup_id: saved.id,
    destination: path.join(f.directory, 'restored'),
  });
  const config = JSON.parse(await fs.readFile(restored.host_config, 'utf8')) as HostConfig;
  const host = await Host.open(config);
  await host.listen();
  const backend = new Backend(host, f.options);
  try {
    await backend.initialize();
    assert.equal(host.closed, true);
    assert.equal(backend.db.prepare('SELECT COUNT(*) n FROM project_removals').get()!.n, 2);
    const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
      (
        (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
          data: any;
        }
      ).data;
    assert.deepEqual(await call('projects.list'), []);
    const reopened = await call('projects.register', {
      id: 'restore-candidate',
      name: 'Restore',
      root: f.secondRoot,
    });
    assert.equal(reopened.id, 'second');
    const second = backend.requireOpen('second');
    assert.equal(second.store.localGet(f.receiptId).status, 'succeeded');
    assert.equal(
      await fs.readFile(
        path.join(second.config.state_dir, 'artifacts', 'artifact_fixture'),
        'utf8',
      ),
      'Preserved artifact.',
    );
    assert.equal(
      backend.db.prepare('SELECT text FROM conversation_turns WHERE id=?').get('retained-turn')
        ?.text,
      'Historical user message',
    );
  } finally {
    await backend.close();
    await host.close();
  }
});
