import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { testPng } from './fixtures/png.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-animation-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    allowQuotaReads: false,
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  const launch = await server.listen();
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  t.after(async () => {
    await server.close();
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-animation-api-'));
    await fs.rm(real, { recursive: true, force: true });
  });
  const call = async (method: string, params: unknown = {}, requestId = randomUUID()) => {
    const response = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        cookie,
        origin: launch.endpoint,
        'Content-Type': 'application/json',
        'X-Crossnode-Control': '1',
      },
      body: JSON.stringify({ api_version: '1', request_id: requestId, method, params }),
    });
    return response.json();
  };
  return { server, host, call, directory, endpoint: launch.endpoint, cookie };
}

test('animation owner API imports, resolves, protects referenced media and restores its BLOBs from backup', async (t) => {
  const f = await setup(t);
  const profile = await f.call('agent_profiles.create', {
    id: 'animation-agent',
    name: 'Animation fixture',
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
  });
  assert.equal(profile.ok, true);
  const appearance = await f.call('appearances.set', {
    agent_profile_id: profile.data.id,
    expected_revision: 0,
    appearance: { label: 'Keep this label' },
  });
  assert.equal(appearance.ok, true);
  // A valid padded PNG exercises the upload path beyond the ordinary 4 MiB JSON ceiling.
  const input = {
    id: 'animation-import',
    label: 'Fixture',
    filename: 'fixture.png',
    mime_type: 'image/png',
    content_base64: testPng(4 * 1024 * 1024).toString('base64'),
  };
  const key = randomUUID();
  const accepted = await f.call('character_media.import', input, key);
  assert.equal(accepted.ok, true, JSON.stringify(accepted.error));
  assert.deepEqual((await f.call('character_media.import', input, key)).data, accepted.data);
  let job = accepted.data;
  for (let i = 0; i < 300 && ['queued', 'processing'].includes(job.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    job = (await f.call('character_media.import_status', { id: input.id })).data;
  }
  assert.equal(job.status, 'succeeded', JSON.stringify(job.error));
  const media = job.media;
  const response = await fetch(f.endpoint + media.url, { headers: { cookie: f.cookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), media.mime_type);
  const original = Buffer.from(await response.arrayBuffer());
  const fullReads = t.mock.method(f.server.backend.characterAnimations, 'readMedia');
  const head = await fetch(f.endpoint + media.url, { method:'HEAD', headers:{ cookie:f.cookie } });
  assert.equal(head.status,200);
  assert.equal(head.headers.get('content-length'), String(original.length));
  assert.equal(fullReads.mock.callCount(), 0);
  const range = await fetch(f.endpoint + media.url, {
    headers: { cookie: f.cookie, range: 'bytes=0-7' },
  });
  assert.equal(range.status, 206);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), original.subarray(0, 8));
  assert.equal((await fetch(f.endpoint + media.url)).status, 401);
  assert.equal(
    (await fetch(f.endpoint + media.url, { headers: { cookie: f.cookie, range: 'bytes=-0' } }))
      .status,
    416,
  );
  const second = await fetch(f.endpoint + media.url, { headers:{cookie:f.cookie,range:'bytes=8-15'} });
  assert.equal(second.status,206);
  assert.deepEqual(Buffer.from(await second.arrayBuffer()),original.subarray(8,16));
  assert.equal(fullReads.mock.callCount(), 1, 'reuse verified bytes for a second range');
  const etag = response.headers.get('etag')!;
  assert.equal(
    (await fetch(f.endpoint + media.url, { headers: { cookie: f.cookie, 'if-none-match': etag } }))
      .status,
    304,
  );
  assert.equal(fullReads.mock.callCount(), 1, '304 carries no BLOB');
  const pack = await f.call('character_packs.save', {
    id: 'animation-pack',
    expected_revision: 0,
    definition: {
      name: 'Fixture pack',
      poster_media_id: media.id,
      slots: { standby: { media_ids: [media.id] } },
    },
  });
  assert.equal(pack.ok, true, JSON.stringify(pack.error));
  const binding = await f.call('character_bindings.set', {
    scope: 'global',
    target: '*',
    expected_revision: 0,
    pack_id: pack.data.id,
    pack_revision: pack.data.revision,
  });
  assert.equal(binding.ok, true);
  const resolved = await f.call('character_bindings.resolve', {
    agent_profile_id: profile.data.id,
    provider: 'codex',
  });
  assert.equal(resolved.data.pack.id, pack.data.id);
  const denied = await f.call('character_packs.archive', {
    id: pack.data.id,
    expected_revision: pack.data.revision,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.outcome, 'rejected');
  const conflict = await f.call('character_bindings.set', {
    scope: 'global',
    target: '*',
    expected_revision: 0,
    pack_id: null,
    pack_revision: null,
  });
  assert.equal(conflict.error.code, 'VERSION_CONFLICT');
  const backup = await f.call('backups.create');
  assert.equal(backup.ok, true);
  const restored = await f.call('backups.restore', {
    backup_id: backup.data.id,
    destination: path.join(f.directory, 'restored'),
  });
  assert.equal(restored.ok, true, JSON.stringify(restored.error));
  const config = JSON.parse(await fs.readFile(restored.data.host_config, 'utf8'));
  const recoveredHost = await Host.open(config);
  const recovered = new Backend(recoveredHost, {
    allowQuotaReads: false,
    connectionServiceDirectory: path.join(f.directory, 'recovered-service'),
  });
  try {
    assert.deepEqual(recovered.characterAnimations.readMedia(media.id, 'content').bytes, original);
    assert.equal(
      recovered.characterAnimations.resolve(profile.data.id, 'codex').pack?.id,
      pack.data.id,
    );
  } finally {
    await recovered.close();
    await recoveredHost.close();
  }
  const cleared = await f.call('character_bindings.set', {
    scope: 'global',
    target: '*',
    expected_revision: binding.data.revision,
    pack_id: null,
    pack_revision: null,
  });
  assert.equal(cleared.ok, true);
  assert.equal((await f.call('character_bindings.resolve', { provider: 'codex' })).data.pack, null);
  assert.equal(
    (await f.call('appearances.get', { agent_profile_id: profile.data.id })).data.appearance.label,
    'Keep this label',
  );
  const receipts = JSON.stringify(
    f.server.backend.db.prepare('SELECT * FROM management_requests').all(),
  );
  assert.equal(receipts.includes(input.content_base64), false);
});
