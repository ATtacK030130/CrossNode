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
import { NO_FOLDER_PROJECT_ID, defaultNoFolderRoot } from '../packages/coordinator/src/no-folder-project.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-no-folder-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  // Stand-in for the owner's home directory: ~/Crossnode/No folder.
  const noFolderRoot = defaultNoFolderRoot(path.join(directory, 'home'));
  const options = { connectionServiceDirectory: path.join(directory, 'connections'), allowQuotaReads: false, noFolderRoot };
  let host = await Host.open(fixture.config);
  await host.listen();
  let backend = new Backend(host, options);
  await backend.initialize();
  t.after(async () => {
    await backend.close();
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-no-folder-'));
    await fs.rm(actual, { recursive: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;
  return {
    fixture,
    noFolderRoot,
    call,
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

test('the default No folder location is ~/Crossnode/No folder on every platform', () => {
  assert.equal(defaultNoFolderRoot('/Users/ada'), path.join('/Users/ada', 'Crossnode', 'No folder'));
  assert.equal(defaultNoFolderRoot(), path.join(os.homedir(), 'Crossnode', 'No folder'));
});

test('No folder is created on first use, reused, flagged, and restored after removal', async (t) => {
  const f = await setup(t);
  const bootstrap = f.fixture.config.workspace.id;
  const before = await f.call('projects.list');
  assert.deepEqual(before.map((project: any) => [project.id, project.name, project.no_folder]), [[bootstrap, bootstrap, false]],
    'the built-in project stays an ordinary project');
  await assert.rejects(fs.stat(f.noFolderRoot), { code: 'ENOENT' }, 'nothing is created before it is needed');

  const first = await f.call('projects.ensure_scratch');
  assert.equal(first.id, NO_FOLDER_PROJECT_ID);
  assert.equal(first.open, true);
  assert.equal(await fs.realpath(first.root), await fs.realpath(f.noFolderRoot));
  const listed = (await f.call('projects.list')).find((project: any) => project.id === NO_FOLDER_PROJECT_ID);
  assert.equal(listed.name, 'No folder');
  assert.equal(listed.no_folder, true);
  assert.equal((await f.call('projects.get', { project_id: NO_FOLDER_PROJECT_ID })).no_folder, true);

  assert.equal((await f.call('projects.ensure_scratch')).id, NO_FOLDER_PROJECT_ID);
  assert.equal((await f.call('projects.list')).length, 2, 'reusing it registers nothing new');

  await fs.writeFile(path.join(f.noFolderRoot, 'kept.txt'), 'kept');
  await f.call('projects.remove', { project_id: NO_FOLDER_PROJECT_ID });
  await f.restart();
  assert.equal((await f.call('projects.list')).some((project: any) => project.id === NO_FOLDER_PROJECT_ID), false);

  const restored = await f.call('projects.ensure_scratch');
  assert.equal(restored.id, NO_FOLDER_PROJECT_ID);
  assert.equal(restored.open, true);
  assert.equal(await fs.readFile(path.join(f.noFolderRoot, 'kept.txt'), 'utf8'), 'kept');
  assert.equal((await f.call('projects.list')).filter((project: any) => project.no_folder).length, 1);
});

test('an existing No folder directory is adopted with its files', async (t) => {
  const f = await setup(t);
  await fs.mkdir(f.noFolderRoot, { recursive: true });
  await fs.writeFile(path.join(f.noFolderRoot, 'earlier.txt'), 'earlier');
  const created = await f.call('projects.ensure_scratch');
  assert.equal(await fs.readFile(path.join(created.root, 'earlier.txt'), 'utf8'), 'earlier');
});
