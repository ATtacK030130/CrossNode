import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { RuntimeBundleVersion } from '../packages/coordinator/src/runtime-bundle-version.ts';
import { RUNTIME_BUNDLE_FILES } from '../packages/coordinator/src/remote-runtime-bundles.ts';
import { LEGACY_RUNTIME_BUNDLE_FILES } from '../packages/coordinator/src/runtime-bundle-files.ts';
import { toolCatalogVersion } from '../packages/agent-host/src/tool-catalog-version.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function mockRead(t: TestContext, implementation: (filename: string) => Promise<Buffer>) {
  const mocked = t.mock.method(fs, 'readFile', implementation as typeof fs.readFile);
  syncBuiltinESMExports();
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });
  return mocked;
}

async function temporaryBundles(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-bundle-performance-'));
  t.after(async () => {
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-bundle-performance-'));
    await fs.rm(actual, { recursive: true });
  });
  const contents = Object.fromEntries(
    RUNTIME_BUNDLE_FILES.map((name) => [name, Buffer.from(name)]),
  );
  await Promise.all(
    Object.entries(contents).map(([name, bytes]) =>
      fs.writeFile(path.join(directory, name), bytes),
    ),
  );
  return { directory, contents };
}

function identity(contents: Record<string, Buffer>) {
  const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
  const assets = LEGACY_RUNTIME_BUNDLE_FILES.map((name) => [name, digest(contents[name])]);
  return 'sha256:' + digest(JSON.stringify({ tools: toolCatalogVersion, assets }));
}

test('a launch that observes a rebuilt identity cannot join older pending bundle bytes', async (t) => {
  const { directory, contents } = await temporaryBundles(t);
  const pool = new ConversationRuntimes({} as Nodes);
  t.after(() => pool.close());
  const gate = deferred();
  t.after(() => gate.resolve());
  const entered = deferred();
  const original = fs.readFile.bind(fs);
  let hold = true;
  let opened = 0;
  mockRead(t, async (name) => {
    const blocked = hold;
    const bytes = await original(path.join(directory, path.basename(name)));
    if (blocked) {
      if (++opened === RUNTIME_BUNDLE_FILES.length) entered.resolve();
      await gate.promise;
    }
    return bytes;
  });
  const load = () => (pool as any).bundleFiles() as Promise<Record<string, Buffer>>;
  const oldIdentity = identity(contents);
  const oldRead = load();
  await entered.promise;
  for (const name of RUNTIME_BUNDLE_FILES) {
    contents[name] = Buffer.from('rebuilt:' + name);
    const filename = path.join(directory, name);
    await fs.writeFile(filename + '.replacement', contents[name]);
    await fs.rename(filename + '.replacement', filename);
  }
  hold = false;
  const newIdentity = await new RuntimeBundleVersion(directory).identity();
  assert.notEqual(newIdentity, oldIdentity);
  assert.equal(newIdentity, identity(contents));
  const newRead = load();
  gate.resolve();
  const [oldBytes, newBytes] = await Promise.all([oldRead, newRead]);
  assert.equal(identity(oldBytes), oldIdentity);
  assert.equal(identity(newBytes), newIdentity);
});

test('concurrent cold identities read and hash each file once, preserve the digest and invalidate rebuilt files', async (t) => {
  const { directory, contents } = await temporaryBundles(t);
  const original = fs.readFile.bind(fs);
  const read = mockRead(t, (filename) => original(filename));
  const version = new RuntimeBundleVersion(directory);
  const values = await Promise.all(Array.from({ length: 8 }, () => version.identity()));
  assert.deepEqual(values, Array(8).fill(identity(contents)));
  assert.equal(read.mock.callCount(), LEGACY_RUNTIME_BUNDLE_FILES.length);
  assert.equal((version as any).reading.size, 0);
  assert.equal(await version.identity(), values[0]);
  assert.equal(read.mock.callCount(), LEGACY_RUNTIME_BUNDLE_FILES.length);
  const changed = RUNTIME_BUNDLE_FILES[1];
  contents[changed] = Buffer.from('rebuilt bundle with changed length');
  await fs.writeFile(path.join(directory, changed), contents[changed]);
  assert.equal(await version.identity(), identity(contents));
  assert.equal(read.mock.callCount(), LEGACY_RUNTIME_BUNDLE_FILES.length + 1);
});

test('control-service upgrades change only the daemon identity and preserve the resident conversation identity', async (t) => {
  const { directory, contents } = await temporaryBundles(t);
  const original = fs.readFile.bind(fs);
  const read = mockRead(t, filename => original(filename));
  const version = new RuntimeBundleVersion(directory);
  const control = 'crossnode-control-service.mjs';
  const [initial, daemon] = await Promise.all([version.identity(), version.controlIdentity()]);
  assert.equal(daemon, createHash('sha256').update(contents[control]).digest('hex'));
  assert.equal(read.mock.callCount(), LEGACY_RUNTIME_BUNDLE_FILES.length + 1);
  contents[control] = Buffer.from('updated resident controller');
  await fs.writeFile(path.join(directory, control), contents[control]);
  assert.notEqual(await version.controlIdentity(), daemon);
  assert.equal(await version.identity(), initial, 'a controller-only update must not evict a healthy conversation runtime');
  assert.equal(read.mock.callCount(), LEGACY_RUNTIME_BUNDLE_FILES.length + 2);
});

test('a changed metadata snapshot uses a new flight while the original read keeps its existing rebuild error', async (t) => {
  const { directory, contents } = await temporaryBundles(t);
  const changed = RUNTIME_BUNDLE_FILES[0];
  const filename = path.join(directory, changed);
  const gate = deferred();
  const entered = deferred();
  const original = fs.readFile.bind(fs);
  let hold = true;
  mockRead(t, async (name) => {
    const bytes = await original(name);
    if (name === filename && hold) {
      hold = false;
      entered.resolve();
      await gate.promise;
    }
    return bytes;
  });
  const version = new RuntimeBundleVersion(directory);
  const first = version.identity();
  const rejection = assert.rejects(first, { code: 'RUNTIME_BUNDLE_CHANGED' });
  await entered.promise;
  contents[changed] = Buffer.from('new version while an old read is still in progress');
  await fs.writeFile(filename, contents[changed]);
  assert.equal(await version.identity(), identity(contents));
  gate.resolve();
  await rejection;
  assert.equal(await version.identity(), identity(contents));
  assert.equal((version as any).reading.size, 0);
});

test('identity read failures do not remain cached and preserve the original unavailable error', async (t) => {
  const { directory, contents } = await temporaryBundles(t);
  const original = fs.readFile.bind(fs);
  let fail = true;
  mockRead(t, async (name) => {
    if (fail) throw Object.assign(new Error('fixture missing bundle'), { code: 'ENOENT' });
    return original(name);
  });
  const version = new RuntimeBundleVersion(directory);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => version.identity()));
  for (const result of results) {
    assert.equal(result.status, 'rejected');
    if (result.status === 'rejected')
      assert.equal(result.reason.code, 'RUNTIME_BUNDLE_UNAVAILABLE');
  }
  fail = false;
  assert.equal(await version.identity(), identity(contents));
  assert.equal((version as any).reading.size, 0);
});
