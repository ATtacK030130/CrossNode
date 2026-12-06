import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { rpcSchema } from '../packages/coordinator/src/contracts.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-project-equality-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  let host = await Host.open(fixture.config);
  await host.listen();
  const options = {
    connectionServiceDirectory: path.join(directory, 'connections'),
    allowQuotaReads: false,
  };
  let backend = new Backend(host, options);
  t.after(async () => {
    await backend.close();
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-project-equality-'));
    await fs.rm(actual, { recursive: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  const root = path.join(directory, 'second-project');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'preserved.txt'), 'Keep this project.');
  await call('projects.register', { id: 'second', name: 'Second', root });
  return {
    ...fixture,
    directory,
    secondRoot: root,
    call,
    get backend() {
      return backend;
    },
    get host() {
      return host;
    },
    restart: async () => {
      await backend.close();
      await host.close();
      host = await Host.open(fixture.config);
      await host.listen();
      backend = new Backend(host, options);
    },
  };
}

test('projects expose removal without a separate close action and restore without losing data', async (t) => {
  const f = await setup(t);
  const projectId = f.config.workspace.id;
  const initialHost = f.host;
  const projects = await f.call('projects.list');
  assert.equal(projects.length, 2);
  assert.ok(
    projects.every((project: any) => !Object.hasOwn(project, 'can_close') && !Object.hasOwn(project, 'is_primary')),
  );
  assert.equal(rpcSchema.safeParse({ api_version: '1', request_id: randomUUID(), method: 'projects.close', params: { project_id: projectId } }).success, false);
  await f.call('tasks.create', { id: 'saved-task', project_id: projectId, title: 'Keep history' });
  const original = await initialHost.files.read('arithmetic.mjs');
  const receipt = (await initialHost.invokeLocalOwner({
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      idempotency_key: 'saved-operation',
      files: [
        {
          path: original.path,
          expected_hash: original.hash,
          content: 'export const retained = true;\n',
        },
      ],
    },
  })) as { data: { id: string; status: string } };
  assert.equal(receipt.data.status, 'succeeded');
  f.backend.preferences.set('en', {
    project_id: projectId,
    view: 'sessions',
    item: 'saved-chat',
  });
  await f.call('projects.remove', { project_id: 'second' });
  assert.equal(
    f.backend.preferences.get().last_route?.project_id,
    projectId,
    'removing another project does not erase the selected route',
  );
  await f.call('projects.remove', { project_id: projectId });
  assert.equal(initialHost.closed, true);
  assert.equal(f.backend.hosts.size, 0);
  await assert.rejects(f.call('projects.get', { project_id: projectId }), { code: 'NOT_FOUND' });
  assert.equal((await f.call('projects.list')).length, 0);
  assert.equal((await f.call('tasks.get', { task_id: 'saved-task' })).title, 'Keep history');
  assert.deepEqual(f.backend.preferences.get(), {
    locale: 'en',
    notify_mode: 'background',
    notify_approvals: true,
    last_route: null,
  });
  await assert.rejects(f.call('projects.inspect', { project_id: projectId }), {
    code: 'NOT_FOUND',
  });
  assert.equal(f.backend.hosts.size, 0, 'reading a removed project does not reopen it');
  const restored = await f.call('projects.register', { id: 'restore-initial', name: 'Restore initial', root: f.config.workspace.root });
  assert.equal(restored.id, projectId);
  const reopened = f.backend.requireOpen(projectId);
  assert.notEqual(reopened, initialHost);
  assert.equal(reopened.store.localGet(receipt.data.id).status, 'succeeded');
  assert.equal(
    (await reopened.files.read(original.path)).content,
    'export const retained = true;\n',
  );
  await f.call('projects.register', { id: 'restore-second', name: 'Restore second', root: f.secondRoot });
  assert.equal(
    await fs.readFile(path.join(f.secondRoot, 'preserved.txt'), 'utf8'),
    'Keep this project.',
  );
  const second = f.backend.requireOpen('second');
  await f.backend.close();
  assert.equal(
    reopened.closed,
    true,
    'the replacement runtime for the bootstrap project belongs to the backend',
  );
  assert.equal(second.closed, true);
});

test('all projects retain the same running-operation removal check and failed removal preserves the last route', async (t) => {
  const f = await setup(t);
  for (const projectId of [f.config.workspace.id, 'second']) {
    const host = f.backend.requireOpen(projectId);
    f.backend.preferences.set('en', {
      project_id: projectId,
      view: 'sessions',
      item: null,
    });
    host.busy = true;
    try {
      await assert.rejects(f.call('projects.remove', { project_id: projectId }), { code: 'BUSY' });
      assert.equal(host.closed, false);
      assert.equal(f.backend.preferences.get().last_route?.project_id, projectId);
    } finally {
      host.busy = false;
    }
  }
});

test('application shutdown retains the selected project while removal clears its restore route', async (t) => {
  const f = await setup(t);
  const route = { project_id: 'second', view: 'sessions' as const, item: 'last-conversation' };
  f.backend.preferences.set('en', route);
  await f.restart();
  assert.deepEqual(f.backend.preferences.get().last_route, route);
  assert.equal((await f.call('projects.get', { project_id: 'second' })).open, false);
  await f.call('projects.open', { project_id: route.project_id });
  assert.equal((await f.call('projects.get', { project_id: 'second' })).open, true);
  assert.deepEqual(f.backend.preferences.get().last_route, route);
  await f.call('projects.remove', { project_id: 'second' });
  assert.equal(f.backend.preferences.get().last_route, null);
  await f.restart();
  assert.equal(f.backend.preferences.get().last_route, null);
  await assert.rejects(f.call('projects.get', { project_id: 'second' }), { code: 'NOT_FOUND' });
});
