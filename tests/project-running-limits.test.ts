import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-running-limits-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.command_profiles.push({
    id: 'serve',
    executable: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    timeout_ms: 60_000,
    max_output_bytes: 4096,
  });
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
    allowQuotaReads: false,
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-running-limits-'));
    await fs.rm(actual, { recursive: true, maxRetries: 3 });
  });
  return { directory, host, backend };
}

test('projects get 64 command slots, and earlier defaults are raised once on open', async (t) => {
  const { directory, backend } = await setup(t);
  const id = 'saved-project', root = path.join(directory, id);
  await fs.mkdir(root);
  await backend.dispatchProject('projects.register', { id, name: 'Saved project', root });
  assert.equal(backend.hosts.get(id)!.commands.maxConcurrent, 64);
  const saved = () => JSON.parse(String(
    backend.db.prepare('SELECT config_json FROM projects WHERE id=?').get(id)!.config_json)).command_slots;
  // The last value was chosen by hand in the configuration, so it stays.
  for (const [before, after] of [[2, 64], [6, 64], [4, 4]]) {
    await backend.hosts.get(id)!.close();
    backend.hosts.delete(id);
    const config = { ...backend.config(id), command_slots: before };
    backend.db.prepare('UPDATE projects SET config_json=? WHERE id=?').run(JSON.stringify(config), id);
    (backend as any).cacheProjectConfig(id, config);
    const reopened = await backend.open(id);
    assert.equal(reopened.commands.maxConcurrent, after);
    assert.equal(saved(), after);
  }
});

test('a project runs up to 16 development services and then names the ones in the way', async (t) => {
  const { host, backend } = await setup(t);
  for (const id of ['web', 'api'])
    backend.services.register(host, { id, profile_id: 'serve', url: 'http://127.0.0.1:1', max_duration_ms: 60_000 });
  const web = await backend.services.start(host, 'web', 'start-web');
  assert.equal(web.status, 'running');
  const manager = backend.services.managers.get(host.config.workspace.id)!;
  assert.equal(manager.maxConcurrent, 16);
  const real = manager.running.get(web.id)!;
  const others = Array.from({ length: 15 }, (_, index) => 'op_other_' + index);
  for (const id of others) manager.running.set(id, { ...real, startedAt: Date.now() });
  const refused = await backend.services.start(host, 'api', 'start-api-full');
  assert.equal(refused.status, 'failed');
  const error = (refused.result as { error: { code: string; message: string } }).error;
  assert.equal(error.code, 'BUSY');
  assert.match(error.message, /^16 command slots are already occupied: /);
  assert.ok(error.message.includes(web.id) && error.message.includes(path.basename(process.execPath)));
  manager.running.delete(others[0]);
  assert.equal((await backend.services.start(host, 'api', 'start-api-room')).status, 'running');
  for (const id of others) manager.running.delete(id);
});
