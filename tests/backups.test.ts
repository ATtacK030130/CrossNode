import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
test('State backup restores to a new directory, preserves records/artifacts, revokes all grants and checks integrity', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-backup-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-backup-'));
    await fs.rm(directory, { recursive: true });
  });
  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  const artifact = await call('artifacts.register', {
    project_id: 'p0-workspace',
    path: 'arithmetic.mjs',
  });
  const backup = await call('backups.create');
  assert.equal(backup.contains_capability_secrets, false);
  assert.equal(backup.contains_project_files, false);
  await assert.rejects(call('backups.restore', { backup_id: backup.id, destination: f.state }), {
    code: 'VERSION_CONFLICT',
  });
  const restored = await call('backups.restore', {
    backup_id: backup.id,
    destination: path.join(directory, 'restored'),
  });
  assert.equal(restored.started, false);
  await host.close();
  const config = JSON.parse(await fs.readFile(restored.host_config, 'utf8'));
  const recovered = await Host.open(config);
  await recovered.listen();
  const coordinator = new Backend(recovered);
  try {
    assert.equal(recovered.store.revoked(f.config.grants[0].id), true);
    assert.equal(coordinator.artifacts.get(artifact.id, 'p0-workspace').hash, artifact.hash);
    const read = await coordinator.artifacts.read(recovered, artifact.id, 0, 1000);
    assert.match(Buffer.from(read.content, 'base64').toString(), /a - b/);
    assert.equal(
      await fs.access(path.join(config.state_dir, 'capabilities')).then(
        () => true,
        () => false,
      ),
      false,
    );
  } finally {
    await coordinator.close();
    await recovered.close();
  }
  const saved = backend.db.prepare('SELECT directory FROM backups WHERE id=?').get(backup.id)!;
  await fs.appendFile(
    path.join(String(saved.directory), 'projects', 'p0-workspace', 'operations.sqlite'),
    'tampered',
  );
  await assert.rejects(
    call('backups.restore', {
      backup_id: backup.id,
      destination: path.join(directory, 'tampered-restore'),
    }),
    { code: 'VERSION_CONFLICT' },
  );
});
