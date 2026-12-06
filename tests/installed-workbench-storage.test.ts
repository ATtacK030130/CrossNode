import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { acquireHostLock } from '../packages/p0-host/src/lock.ts';
import { defaultWorkbenchBase } from '../scripts/workbench-storage.ts';
import { resolveInstalledWorkbenchConfig, adoptInstalledWorkbenchConfig, installedWorkbenchBase } from '../scripts/installed-workbench-storage.ts';

async function setup(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-installed-storage-'));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-installed-storage-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const options = { dataRoot: path.join(root, 'installed', 'stable'), installRoot: path.join(root, 'app', '1.0') };
  return { root, options };
}

test('installed storage remains the same across installation versions while development keeps source hashes', async t => {
  const f = await setup(t);
  const first = await resolveInstalledWorkbenchConfig(f.options);
  const bytes = await fs.readFile(first);
  const second = await resolveInstalledWorkbenchConfig({ ...f.options, installRoot: path.join(f.root, 'app', '2.0') });
  assert.equal(first, second); assert.deepEqual(await fs.readFile(second), bytes);
  assert.equal(JSON.parse(bytes.toString()).grants.length, 0);
  assert.notEqual(defaultWorkbenchBase('source-a', f.root), defaultWorkbenchBase('source-b', f.root));
  assert.equal(installedWorkbenchBase(f.options), f.options.dataRoot);
});

test('explicit adoption preserves config, operation metadata, credentials and native history byte-for-byte', async t => {
  const f = await setup(t); const old = await createFixture(path.join(f.root, 'old-workbench'));
  const catalogue = path.join(old.state, 'catalogue.sqlite');
  const db = new DatabaseSync(catalogue);
  db.exec("CREATE TABLE metadata(key TEXT,value TEXT); INSERT INTO metadata VALUES('native_session_id','keep-session');"); db.close();
  const preserved = [old.hostFile, old.tokenFile, catalogue];
  const before = await Promise.all(preserved.map(file => fs.readFile(file)));
  assert.equal(await adoptInstalledWorkbenchConfig(old.hostFile, f.options), old.hostFile);
  assert.equal(await resolveInstalledWorkbenchConfig(f.options), old.hostFile);
  for (let i = 0; i < preserved.length; i++) assert.deepEqual(await fs.readFile(preserved[i]), before[i]);
  assert.deepEqual(await fs.readdir(f.options.dataRoot), ['installed-config.json']);
  await assert.rejects(adoptInstalledWorkbenchConfig(old.hostFile, f.options), { code: 'VERSION_CONFLICT' });
});

test('active application, initial Host and registered project locks reject adoption without selecting data', async t => {
  for (const mode of ['application', 'host', 'project']) {
    const f = await setup(t); const old = await createFixture(path.join(f.root, 'old'));
    let locked = mode === 'application' ? path.join(old.state, 'workbench-runtime') : old.state;
    if (mode === 'project') {
      const project = await createFixture(path.join(f.root, 'other'));
      const db = new DatabaseSync(path.join(old.state, 'catalogue.sqlite'));
      db.exec('CREATE TABLE projects(config_json TEXT)');
      db.prepare('INSERT INTO projects VALUES(?)').run(JSON.stringify(project.config)); db.close();
      locked = project.state;
    }
    await fs.mkdir(locked, { recursive: true });
    const lock = await acquireHostLock(locked);
    try {
      await assert.rejects(adoptInstalledWorkbenchConfig(old.hostFile, f.options), { code: 'BUSY' });
      assert.equal(await fs.stat(f.options.dataRoot).then(() => true, () => false), false);
    } finally { await lock.close(); }
    assert.equal(await adoptInstalledWorkbenchConfig(old.hostFile, f.options), old.hostFile);
  }
});

test('broken or identity-changed adoption pointer fails without a blank replacement', async t => {
  const f = await setup(t); const old = await createFixture(path.join(f.root, 'old'));
  await adoptInstalledWorkbenchConfig(old.hostFile, f.options);
  const pointer = await fs.readFile(path.join(f.options.dataRoot, 'installed-config.json'));
  const config = JSON.parse(await fs.readFile(old.hostFile, 'utf8'));
  config.workspace.id = 'unexpected';
  await fs.writeFile(old.hostFile, JSON.stringify(config));
  await assert.rejects(resolveInstalledWorkbenchConfig(f.options), { code: 'INVALID_CONFIG' });
  await fs.unlink(old.hostFile);
  await assert.rejects(resolveInstalledWorkbenchConfig(f.options));
  assert.deepEqual(await fs.readFile(path.join(f.options.dataRoot, 'installed-config.json')), pointer);
  assert.deepEqual(await fs.readdir(f.options.dataRoot), ['installed-config.json']);
});

test('existing stable data and incomplete initialization are never overwritten', async t => {
  const f = await setup(t); await fs.mkdir(f.options.dataRoot, { recursive: true });
  await fs.writeFile(path.join(f.options.dataRoot, 'history.txt'), 'keep');
  const old = await createFixture(path.join(f.root, 'old'));
  await assert.rejects(adoptInstalledWorkbenchConfig(old.hostFile, f.options), { code: 'VERSION_CONFLICT' });
  await assert.rejects(resolveInstalledWorkbenchConfig(f.options));
  assert.equal(await fs.readFile(path.join(f.options.dataRoot, 'history.txt'), 'utf8'), 'keep');
});

test('orphaned pre-fix webview-only stable directory recovers cleanly while mixed contents fail closed', async t => {
  const f = await setup(t);
  await fs.mkdir(path.join(f.options.dataRoot, 'webview', 'EBWebView'), { recursive: true });
  await fs.writeFile(path.join(f.options.dataRoot, 'webview', 'EBWebView', 'Lockfile'), '');
  const configFile = await resolveInstalledWorkbenchConfig(f.options);
  assert.equal(configFile, path.join(f.options.dataRoot, 'host.json'));
  assert.equal(await fs.stat(path.join(f.options.dataRoot, 'webview')).then(() => true, () => false), false);

  const mixed = await setup(t);
  await fs.mkdir(path.join(mixed.options.dataRoot, 'webview'), { recursive: true });
  await fs.writeFile(path.join(mixed.options.dataRoot, 'history.txt'), 'keep');
  await assert.rejects(resolveInstalledWorkbenchConfig(mixed.options));
  assert.equal(await fs.readFile(path.join(mixed.options.dataRoot, 'history.txt'), 'utf8'), 'keep');
});

test('rejects malformed schemas, linked config and overlapping private state', async t => {
  const f = await setup(t); const old = await createFixture(path.join(f.root, 'old'));
  const original = await fs.readFile(old.hostFile);
  await fs.writeFile(old.hostFile, JSON.stringify({ storage_migration: 'in_progress' }));
  await assert.rejects(adoptInstalledWorkbenchConfig(old.hostFile, f.options));
  await fs.writeFile(old.hostFile, original);
  const link = path.join(old.base, 'linked.json'); await fs.link(old.hostFile, link);
  await assert.rejects(adoptInstalledWorkbenchConfig(link, f.options), { code: 'PATH_UNSUPPORTED' });
  await fs.unlink(link);
  const config = JSON.parse(original.toString()); config.state_dir = old.root;
  await fs.writeFile(old.hostFile, JSON.stringify(config));
  await assert.rejects(adoptInstalledWorkbenchConfig(old.hostFile, f.options), { code: 'INVALID_CONFIG' });
  await fs.writeFile(old.hostFile, original);
  await assert.rejects(adoptInstalledWorkbenchConfig(old.hostFile, { ...f.options, installRoot: old.base }), { code: 'INVALID_CONFIG' });
  await assert.rejects(adoptInstalledWorkbenchConfig(old.hostFile, { ...f.options, dataRoot: path.join(old.root, 'stable') }), { code: 'INVALID_CONFIG' });
});

test('linked storage ancestors are rejected before creating private files', async t => {
  const f = await setup(t); const real = path.join(f.root, 'real'); await fs.mkdir(real);
  const alias = path.join(f.root, 'alias'); await fs.symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(resolveInstalledWorkbenchConfig({ ...f.options, dataRoot: path.join(alias, 'stable') }), { code: 'PATH_UNSUPPORTED' });
  assert.deepEqual(await fs.readdir(real), []);
});
