import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { UpdateCoordinator, assertUpdateSchemaCompatible, type UpdateBlocker } from '../packages/coordinator/src/update-coordinator.ts';
import { requestErrorOutcome } from '../packages/contracts/src/request-outcome.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { acquireHostLock } from '../packages/p0-host/src/lock.ts';
import { adoptInstalledWorkbenchConfig, resolveInstalledWorkbenchConfig } from '../scripts/installed-workbench-storage.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-update-'));
  const db = new DatabaseSync(path.join(directory, 'catalogue.sqlite'));
  db.exec('CREATE TABLE history(value TEXT); INSERT INTO history VALUES(\'retained\')');
  const project = path.join(directory, 'project'); await fs.mkdir(project);
  const operations = new DatabaseSync(path.join(project, 'operations.sqlite'));
  operations.exec('CREATE TABLE operations(id TEXT,status TEXT); INSERT INTO operations VALUES(\'old\',\'unknown\')');
  let blockers: UpdateBlocker[] = [];
  const updates = new UpdateCoordinator({ stateDirectory: directory, catalogue: db,
    projects: () => [{ id: 'project', state_dir: project, database: operations }], blockers: () => blockers });
  t.after(async () => {
    await updates.close(); db.close(); operations.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir())); assert.ok(path.basename(real).startsWith('crossnode-update-'));
    await fs.rm(real, { recursive: true });
  });
  return { directory, db, operations, updates, project, setBlockers: (value: UpdateBlocker[]) => { blockers = value; } };
}

test('busy update attempt releases its gate without cancelling or rewriting existing work', async t => {
  const f = await fixture(t), before = f.operations.prepare('SELECT * FROM operations').all();
  f.setBlockers([{ code: 'SESSION_ACTIVE', count: 1, message: 'active' }]);
  assert.deepEqual(await f.updates.prepare({ version: '1.1.0', schema_version: 1 }),
    { ready: false, blockers: [{ code: 'SESSION_ACTIVE', count: 1, message: 'active' }] });
  assert.equal(f.updates.gated, false); assert.doesNotThrow(() => f.updates.assertAvailable());
  assert.deepEqual(f.operations.prepare('SELECT * FROM operations').all(), before);
  await assert.rejects(fs.stat(path.join(f.directory, 'update-schema.json')), { code: 'ENOENT' });
});

test('idle update claims gate before await and checkpoints both databases without credential copy or restore', async t => {
  const f = await fixture(t);
  const vault = path.join(f.directory, 'ssh-credentials'); await fs.mkdir(vault);
  await fs.writeFile(path.join(vault, 'fixture'), 'synthetic-private-vault');
  const ready = f.updates.prepare({ version: '1.1.0', schema_version: 1 });
  assert.equal(f.updates.gated, true);
  assert.throws(() => f.updates.assertAvailable(), error =>
    (error as any).code === 'UPDATE_IN_PROGRESS' && requestErrorOutcome(error) === 'rejected');
  const result = await ready; assert.equal(result.ready, true); if (!result.ready) return;
  assert.ok(result.expires_at > Date.now() + 115000 && result.expires_at <= Date.now() + 120000);
  assert.equal(f.updates.status().expires_at, result.expires_at);
  const directory = path.join(f.directory, 'update-checkpoints', result.checkpoint_id);
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
  assert.equal(manifest.automatic_restore, false); assert.equal(manifest.credentials, 'kept-in-original-vault');
  assert.deepEqual(manifest.files.map((item: any) => item.file), ['catalogue.sqlite', 'project-project.sqlite']);
  assert.equal(JSON.stringify(manifest).includes('synthetic-private-vault'), false);
  const db = new DatabaseSync(path.join(directory, 'project-project.sqlite'), { readOnly: true });
  assert.equal(db.prepare('SELECT status FROM operations').get()!.status, 'unknown'); db.close();
  assert.equal(f.updates.status().phase, 'prepared');
  assert.deepEqual(await f.updates.prepare({ version: '1.1.0', schema_version: 1 }), result);
  await f.updates.cancel(); assert.equal(f.updates.gated, false);
  assert.equal(f.updates.status().expires_at, null);
  assert.equal(f.operations.prepare('SELECT status FROM operations').get()!.status, 'unknown');
});

test('cancel during private preparation invalidates the generation before allowing new work', async t => {
  const f = await fixture(t); let release!: () => void;
  f.updates.ports.externalBlockers = () => new Promise(resolve => { release = () => resolve([]); });
  const preparing = f.updates.prepare({ version: '1.1.0', schema_version: 1 });
  const rejected = assert.rejects(preparing, { code: 'UPDATE_CANCELLED' });
  const cancelling = f.updates.cancel(); assert.equal(f.updates.gated, true);
  release(); await rejected; await cancelling;
  assert.equal(f.updates.gated, false);
  await assert.rejects(fs.stat(path.join(f.directory, 'update-checkpoints')), { code: 'ENOENT' });
});

test('schema checks are read-only, reject newer data and reject linked checkpoint directories', async t => {
  const f = await fixture(t);
  assert.deepEqual(await assertUpdateSchemaCompatible(f.directory), { schema_version: 1, legacy: true });
  await assert.rejects(fs.stat(path.join(f.directory, 'update-schema.json')), { code: 'ENOENT' });
  await fs.writeFile(path.join(f.directory, 'update-schema.json'), JSON.stringify({ format: 1, schema_version: 2 }));
  await assert.rejects(assertUpdateSchemaCompatible(f.directory), { code: 'UPDATE_SCHEMA_UNSUPPORTED' });
  await assert.rejects(f.updates.prepare({ version: '2.0', schema_version: 1 }), { code: 'UPDATE_SCHEMA_UNSUPPORTED' });
  assert.equal(f.updates.gated, false);
  await fs.writeFile(path.join(f.directory, 'update-schema.json'), JSON.stringify({ format: 1, schema_version: 1 }));
  await fs.symlink(f.project, path.join(f.directory, 'update-checkpoints'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.updates.prepare({ version: '1.1.0', schema_version: 1 }), { code: 'UPDATE_STATE_UNSAFE' });
  assert.equal(f.updates.gated, false);
});

test('an abandoned prepared lease expires and a pending external service blocker releases the gate', async t => {
  const f = await fixture(t);
  f.updates.ports.externalBlockers = async () => [{ code: 'UPDATE_SHARED_SERVICE_RUNNING', count: 1, message: 'service' }];
  assert.equal((await f.updates.prepare({ version: '1.1.0', schema_version: 1 })).ready, false);
  assert.equal(f.updates.gated, false);
  f.updates.ports.externalBlockers = async () => [];
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const prepared = await f.updates.prepare({ version: '1.1.0', schema_version: 1 });
  assert.equal(prepared.ready, true);
  t.mock.timers.tick(120000); await f.updates.cancel();
  assert.equal(f.updates.gated, false);
  assert.equal(f.updates.status().expires_at, null);
  assert.equal(f.updates.status().checkpoint_id, null, 'expired authorization is no longer reusable');
});

test('duplicate cancellation joins release and cannot erase a newer preparation gate', async t => {
  const f = await fixture(t);
  let release!: () => void, calls = 0;
  f.updates.ports.releaseExternal = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const first = f.updates.cancel(), second = f.updates.cancel();
  assert.equal(first, second); assert.equal(f.updates.gated, true);
  assert.throws(() => f.updates.prepare({ version: '1.1.0', schema_version: 1 }), { code: 'UPDATE_IN_PROGRESS' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1); release(); await first;
  f.updates.ports.releaseExternal = async () => {};
  assert.equal((await f.updates.prepare({ version: '1.1.0', schema_version: 1 })).ready, true);
  assert.equal(f.updates.gated, true);
});

test('release failure retains the gate until cancellation cleanup succeeds', async t => {
  const f = await fixture(t);
  assert.equal((await f.updates.prepare({ version: '1.1.0', schema_version: 1 })).ready, true);
  f.updates.ports.releaseExternal = async () => { throw new Error('synthetic release failure'); };
  await assert.rejects(f.updates.cancel(), /synthetic release failure/);
  assert.equal(f.updates.gated, true); assert.equal(f.updates.status().expires_at, null);
  assert.throws(() => f.updates.prepare({ version: '1.1.0', schema_version: 1 }), { code: 'UPDATE_IN_PROGRESS' });
  f.updates.ports.releaseExternal = async () => {};
  await f.updates.cancel(); assert.equal(f.updates.gated, false);
});

test('adopted workbench checkpoints bound external project databases without moving history or vaults', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-update-adopt-'));
  const primary = await createFixture(path.join(directory, 'primary'));
  const external = await createFixture(path.join(directory, 'external'));
  external.config.workspace.id = 'catalogue';
  for (const grant of external.config.grants) grant.workspace_id = 'catalogue';
  const firstHost = await Host.open(primary.config);
  const first = new Backend(firstHost, { allowQuotaReads: false, connectionServiceDirectory: path.join(directory, 'service') });
  const other = await Host.open(external.config); await other.close();
  first.db.prepare('INSERT INTO projects(id,name,config_json,created_at) VALUES(?,?,?,?)')
    .run('catalogue', 'Retained external project', JSON.stringify(external.config), new Date().toISOString());
  first.preferences.set('zh-CN', null);
  first.db.exec('CREATE TABLE update_fixture_history(id TEXT PRIMARY KEY,value TEXT)');
  first.db.prepare('INSERT INTO update_fixture_history VALUES(?,?)').run('history', 'Keep original conversation history');
  const vault = path.join(primary.state, 'ssh-credentials'); await fs.mkdir(vault, { recursive: true });
  const credential = path.join(vault, 'synthetic-kept'); await fs.writeFile(credential, 'synthetic-private-credential');
  await first.close(); await firstHost.close();
  const options = { installRoot: path.join(directory, 'installed-program'), dataRoot: path.join(directory, 'stable-pointer') };
  await fs.mkdir(options.installRoot);
  await adoptInstalledWorkbenchConfig(primary.hostFile, options);
  assert.equal(await resolveInstalledWorkbenchConfig(options), primary.hostFile);
  const originalConfig = await fs.readFile(primary.hostFile), originalVault = await fs.readFile(credential);
  const host = await Host.open(primary.config);
  const backend = new Backend(host, { allowQuotaReads: false, connectionServiceDirectory: path.join(directory, 'service') });
  t.after(async () => {
    await backend.close(); await host.close();
    const real = await fs.realpath(directory); assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-update-adopt-')); await fs.rm(real, { recursive: true });
  });
  const ready = await backend.updates.prepare({ version: '1.1.0', schema_version: 1 });
  assert.equal(ready.ready, true, JSON.stringify(ready)); if (!ready.ready) return;
  const checkpoint = path.join(primary.state, 'update-checkpoints', ready.checkpoint_id);
  const manifest = JSON.parse(await fs.readFile(path.join(checkpoint, 'manifest.json'), 'utf8'));
  assert.ok(manifest.projects.some((entry: any) => entry.id === 'catalogue' && entry.database_file === 'project-catalogue.sqlite'));
  assert.equal(JSON.stringify(manifest).includes('..'), false);
  const catalogue = new DatabaseSync(path.join(checkpoint, 'catalogue.sqlite'), { readOnly: true });
  assert.equal(catalogue.prepare('SELECT value FROM update_fixture_history').get()!.value, 'Keep original conversation history');
  assert.equal(JSON.parse(String(catalogue.prepare('SELECT config_json FROM projects WHERE id=?').get('catalogue')!.config_json)).state_dir, external.state);
  catalogue.close();
  await assert.rejects(acquireHostLock(external.state), { code: 'BUSY' });
  await backend.updates.cancel();
  assert.deepEqual(await fs.readFile(primary.hostFile), originalConfig); assert.deepEqual(await fs.readFile(credential), originalVault);
  const movedWorkspace = path.join(external.base, 'moved-project');
  assert.equal(path.dirname(path.resolve(movedWorkspace)), path.resolve(external.base));
  assert.equal(path.dirname(path.resolve(external.root)), path.resolve(external.base));
  await fs.rename(external.root, movedWorkspace);
  await assert.rejects(fs.stat(external.root), { code: 'ENOENT' });
  const historical = await backend.updates.prepare({ version: '1.1.0', schema_version: 1 });
  assert.equal(historical.ready, true, 'an absent historical workspace cannot prevent backing up its retained database');
  if (historical.ready) {
    const db = new DatabaseSync(path.join(primary.state, 'update-checkpoints', historical.checkpoint_id, 'project-catalogue.sqlite'), { readOnly: true });
    assert.equal(db.prepare('SELECT value FROM metadata WHERE key=?').get('path')!.value, external.root); db.close();
  }
  await backend.updates.cancel();
  const wrong = new DatabaseSync(path.join(external.state, 'operations.sqlite'));
  wrong.prepare('UPDATE metadata SET value=? WHERE key=?').run('different-project', 'workspace'); wrong.close();
  await assert.rejects(backend.updates.prepare({ version: '1.1.0', schema_version: 1 }), { code: 'UPDATE_STATE_UNSAFE' });
  assert.equal(backend.updates.gated, false);
});

test('Backend update gate rejects sends and direct Host mutations before durable acceptance', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-update-backend-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  const backend = new Backend(host, { allowQuotaReads: false, connectionServiceDirectory: path.join(directory, 'missing-service') });
  t.after(async () => {
    await backend.close(); await host.close(); const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir())); assert.ok(path.basename(real).startsWith('crossnode-update-backend-'));
    await fs.rm(real, { recursive: true });
  });
  const invoke = (method: string, params: any) => backend.invoke({ api_version: '1', request_id: randomUUID(), method, params });
  const result = await backend.updates.prepare({ version: '1.1.0', schema_version: 1 });
  assert.equal(result.ready, true, JSON.stringify(result));
  await assert.rejects(acquireHostLock(path.join(directory, 'missing-service')), { code: 'BUSY' },
    'the prepared update owns the same exclusive lock as the shared connection supervisor');
  const before = backend.db.prepare('SELECT COUNT(*) n FROM management_requests').get()!.n;
  await assert.rejects(invoke('conversations.send', {}), error => (error as any).code === 'UPDATE_IN_PROGRESS' && requestErrorOutcome(error) === 'rejected');
  await assert.rejects(host.invoke(fixture.token, { protocol_version: '0.1', tool: 'commands_start',
    arguments: { profile_id: 'missing', idempotency_key: 'new-command' } }), { code: 'UPDATE_IN_PROGRESS' });
  assert.equal(backend.db.prepare('SELECT COUNT(*) n FROM management_requests').get()!.n, before);
  assert.equal(host.store.operationCount(), 0);
  assert.throws(() => backend.sessions.create({}, host), { code: 'UPDATE_IN_PROGRESS' });
  await backend.updates.cancel();
  assert.equal(backend.updates.gated, false);
  const serviceLock = await acquireHostLock(path.join(directory, 'missing-service')); await serviceLock.close();
  backend.sessions.live.set('fixture-running', {} as any);
  try {
    const busy = await backend.updates.prepare({ version: '1.1.0', schema_version: 1 });
    assert.equal(busy.ready, false);
    if (!busy.ready) assert.ok(busy.blockers.some(blocker => blocker.code === 'SESSION_ACTIVE'));
    assert.equal(backend.sessions.live.has('fixture-running'), true, 'busy preparation never cancels live work');
    assert.equal(backend.updates.gated, false);
  } finally { backend.sessions.live.delete('fixture-running'); }
  let finish!: () => void;
  const dispatch = (backend as any).dispatch.bind(backend);
  t.mock.method(backend as any, 'dispatch', async (method: string, params: unknown) => {
    if (method === 'system.diagnostics') await new Promise<void>(resolve => { finish = resolve; });
    return dispatch(method, params);
  });
  const reading = invoke('system.diagnostics', {});
  await new Promise(resolve => setImmediate(resolve));
  const busy = await backend.updates.prepare({ version: '1.1.0', schema_version: 1 });
  assert.equal(busy.ready, false);
  if (!busy.ready) assert.ok(busy.blockers.some(blocker => blocker.code === 'REQUESTS_IN_PROGRESS'));
  finish(); await reading;
});
