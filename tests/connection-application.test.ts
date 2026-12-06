import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { ConnectionManager } from '../packages/connection-service/src/manager.ts';
import { ConnectionCatalogue } from '../packages/connection-service/src/catalogue.ts';
import { ServiceControl, serviceCall } from '../packages/connection-service/src/control.ts';
import { ApplicationConnectionLease } from '../packages/connection-service/src/application.ts';
const profile = (file: string) => ({
  version: 1 as const,
  id: 'app-link',
  host_config_file: file,
  grant_id: 'p0-developer',
  node: {
    id: 'app-node',
    name: 'Fixture',
    host: '127.0.0.1',
    username: 'fixture',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_root: '/test',
    remote_claude: '/bin/claude',
  },
  remote_directory: '/test/bridge',
});
async function fixture(t: any) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-application-'));
  const f = await createFixture(path.join(base, 'fixture'));
  const dir = path.join(base, 'service');
  await fs.mkdir(dir);
  const cleanup = async () => {
    assert.equal(path.dirname(base), path.resolve(os.tmpdir()));
    assert.ok(path.basename(base).startsWith('crossnode-application-'));
    await fs.rm(base, { recursive: true, force: true });
  };
  return { base, f, dir, cleanup };
}
test('Application lifetime is default for new connections; legacy records stay timed and policy requests replay exactly', async (t) => {
  const { base, f, cleanup } = await fixture(t);
  const cat = new ConnectionCatalogue(path.join(base, 'connections.sqlite'));
  t.after(async () => {
    cat.close();
    await cleanup();
  });
  const r = cat.register(
    profile(f.hostFile),
    'binding',
    new Date(Date.now() + 60000).toISOString(),
  );
  assert.equal(r.profile.lifetime, 'application');
  const raw = { ...r.profile };
  delete raw.lifetime;
  cat.db.prepare('UPDATE connections SET profile_json=? WHERE id=?').run(JSON.stringify(raw), r.id);
  assert.equal(cat.get(r.id).profile.lifetime, 'timed');
  const req = randomUUID();
  const a = cat.setLifetime(r.id, 1, 'application', undefined, req);
  assert.deepEqual(cat.setLifetime(r.id, 1, 'application', undefined, req), a);
  assert.throws(
    () => cat.setLifetime(r.id, 1, 'timed', new Date(Date.now() + 90000).toISOString(), req),
    { code: 'IDEMPOTENCY_CONFLICT' },
  );
  assert.throws(() => cat.setLifetime(r.id, 1, 'application', undefined, randomUUID()), {
    code: 'VERSION_CONFLICT',
  });
  const b = cat.setLifetime(
    r.id,
    a.revision,
    'timed',
    new Date(Date.now() + 90000).toISOString(),
    randomUUID(),
  );
  assert.ok(Date.parse(b.expires_at) < Date.parse(a.expires_at));
});
test('Application-bound connections wait for desktop, preserve manual stop, and never renew revoked or rebound scopes', async (t) => {
  const { f, dir, cleanup } = await fixture(t);
  const m = new ConnectionManager(dir);
  t.after(async () => {
    await m.close();
    await cleanup();
  });
  await m.register(profile(f.hostFile));
  const waiting = await m.start('app-link');
  assert.equal(waiting.status?.reason, 'APPLICATION_REQUIRED');
  assert.equal(waiting.worker_alive, false);
  const app = randomUUID();
  await m.attachApplication(app);
  assert.equal(m.status('app-link').status?.state, 'auth_required');
  await m.stop('app-link');
  await m.releaseApplication(app);
  await m.attachApplication(app);
  assert.equal(m.status('app-link').desired, 'stopped');
  assert.equal(m.status('app-link').worker_alive, false);
  await m.revoke('app-link');
  await assert.rejects(m.setLifetime('app-link', 1, 'application', undefined, randomUUID()), {
    code: 'GRANT_REVOKED',
  });
});
test('Desktop liveness uses multiple holders, releases on close, and reattaches after supervisor replacement', async (t) => {
  const { dir, cleanup } = await fixture(t);
  let s = await ServiceControl.open(dir);
  const a = await new ApplicationConnectionLease(dir).open();
  const b = await new ApplicationConnectionLease(dir).open();
  t.after(async () => {
    await a.close();
    await b.close();
    await s.close();
    await cleanup();
  });
  assert.equal(s.manager.applicationAlive(), true);
  await a.close();
  assert.equal(s.manager.applicationAlive(), true);
  await b.close();
  assert.equal(s.manager.applicationAlive(), false);
  await assert.rejects(serviceCall(dir, 'application.heartbeat', { id: randomUUID() }), {
    code: 'NOT_FOUND',
  });
  await s.close();
  s = await ServiceControl.open(dir);
  assert.equal(s.manager.applicationAlive(), false);
  const c = await new ApplicationConnectionLease(dir).open();
  assert.equal(s.manager.applicationAlive(), true);
  await c.close();
});
