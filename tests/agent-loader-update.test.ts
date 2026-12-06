import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadLocalAgent } from '../packages/agent-host/src/agent-loader.ts';

function nativeBinaryBytes(windows: boolean, fill = 0) {
  const bytes = Buffer.alloc(2048, fill);
  bytes.set(windows ? [0x4d, 0x5a] : [0x7f, 0x45, 0x4c, 0x46]);
  return bytes;
}

async function claudeFixture(t: TestContext) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-loader-update-')),
  );
  t.after(async () => {
    const actual = await fs.realpath(root);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-agent-loader-update-'));
    await fs.rm(actual, { recursive: true, force: true });
  });
  const windows = process.platform === 'win32';
  const ext = windows ? '.exe' : '';
  const versions = path.join(root, '.local', 'share', 'claude', 'versions');
  const bin = path.join(root, '.local', 'bin');
  const configDir = path.join(root, '.claude');
  await fs.mkdir(versions, { recursive: true });
  await fs.mkdir(bin, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });
  return {
    root,
    windows,
    versions,
    bin,
    configDir,
    oldVersion: path.join(versions, '2.1.308' + ext),
    currentVersion: path.join(versions, '2.1.311' + ext),
    stableLauncher: path.join(bin, 'claude' + ext),
  };
}

test('loadLocalAgent recovers a removed managed Claude version onto its verified stable launcher', async (t) => {
  const f = await claudeFixture(t);
  const bytes = nativeBinaryBytes(f.windows);
  await fs.writeFile(f.currentVersion, bytes, f.windows ? undefined : { mode: 0o755 });
  if (f.windows) await fs.writeFile(f.stableLauncher, bytes);
  else await fs.symlink(f.currentVersion, f.stableLauncher);
  await assert.rejects(fs.stat(f.oldVersion), { code: 'ENOENT' });

  const loaded = await loadLocalAgent({
    include_catalog: false,
    location: f.oldVersion,
    profile: {
      provider: 'claude',
      node_id: 'remote-node',
      executable: f.oldVersion,
      native_config: { kind: 'claude', config_dir: f.configDir },
    },
  });
  assert.equal(loaded.loaded, true);
  assert.equal(loaded.model_called, false);
  assert.equal(loaded.profile.executable, f.stableLauncher);
  assert.deepEqual(loaded.profile.executable_args, []);
});

test('loadLocalAgent promotes an existing managed Claude version to its verified stable launcher', async (t) => {
  const f = await claudeFixture(t);
  const oldBytes = nativeBinaryBytes(f.windows, 1);
  const currentBytes = nativeBinaryBytes(f.windows, 2);
  await fs.writeFile(f.oldVersion, oldBytes, f.windows ? undefined : { mode: 0o755 });
  await fs.writeFile(f.currentVersion, currentBytes, f.windows ? undefined : { mode: 0o755 });
  if (f.windows) await fs.writeFile(f.stableLauncher, currentBytes);
  else await fs.symlink(f.currentVersion, f.stableLauncher);

  const loaded = await loadLocalAgent({
    include_catalog: false,
    location: f.oldVersion,
    profile: {
      provider: 'claude',
      node_id: 'local',
      executable: f.oldVersion,
      native_config: { kind: 'claude', config_dir: f.configDir },
    },
  });
  assert.equal(loaded.loaded, true);
  assert.equal(loaded.profile.executable, f.stableLauncher);
  assert.deepEqual(loaded.profile.executable_args, []);
});

test('loadLocalAgent rejects a removed Claude version when the stable launcher is missing, unverified, or non-native', async (t) => {
  const f = await claudeFixture(t);
  const currentBytes = nativeBinaryBytes(f.windows, 3);
  await fs.writeFile(f.currentVersion, currentBytes, f.windows ? undefined : { mode: 0o755 });

  const loadRemoved = () =>
    loadLocalAgent({
      include_catalog: false,
      location: f.oldVersion,
      profile: {
        provider: 'claude',
        node_id: 'remote-node',
        executable: f.oldVersion,
        native_config: { kind: 'claude', config_dir: f.configDir },
      },
    });

  // 1. Missing stable launcher.
  await assert.rejects(loadRemoved(), { code: 'AGENT_LOCATION_UNSUPPORTED' });

  // 2. Unverified / redirected launcher (different bytes on Windows or outside installation on POSIX).
  if (f.windows) {
    await fs.writeFile(f.stableLauncher, nativeBinaryBytes(true, 9));
  } else {
    const outside = path.join(f.root, 'outside', '.local', 'share', 'claude', 'versions', '2.1.311');
    await fs.mkdir(path.dirname(outside), { recursive: true });
    await fs.writeFile(outside, currentBytes, { mode: 0o755 });
    await fs.symlink(outside, f.stableLauncher);
  }
  await assert.rejects(loadRemoved(), { code: 'AGENT_LOCATION_UNSUPPORTED' });

  // 3. Matching bytes/symlink but not a valid native binary (no MZ / ELF magic header).
  await fs.unlink(f.stableLauncher);
  const plainText = Buffer.alloc(2048, 0x41);
  await fs.writeFile(f.currentVersion, plainText, f.windows ? undefined : { mode: 0o755 });
  if (f.windows) await fs.writeFile(f.stableLauncher, plainText);
  else await fs.symlink(f.currentVersion, f.stableLauncher);
  await assert.rejects(loadRemoved(), { code: 'AGENT_LOCATION_UNSUPPORTED' });
});

test(
  'loadLocalAgent recovers a removed managed local Windows Codex version onto its unique replacement',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-loader-update-')),
    );
    const previousData = process.env.LOCALAPPDATA;
    const previousPath = process.env.PATH;
    process.env.LOCALAPPDATA = root;
    process.env.PATH = '';
    t.after(async () => {
      if (previousData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previousData;
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      const actual = await fs.realpath(root);
      assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(actual).startsWith('crossnode-codex-loader-update-'));
      await fs.rm(actual, { recursive: true, force: true });
    });

    const bin = path.join(root, 'OpenAI', 'Codex', 'bin');
    const oldVersion = path.join(bin, 'aaaaaaaa', 'codex.exe');
    const currentVersion = path.join(bin, 'bbbbbbbb', 'codex.exe');
    const codexHome = path.join(root, '.codex');
    await fs.mkdir(path.dirname(currentVersion), { recursive: true });
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(currentVersion, nativeBinaryBytes(true));

    const loaded = await loadLocalAgent({
      include_catalog: false,
      location: oldVersion,
      profile: {
        provider: 'codex',
        node_id: 'local',
        executable: oldVersion,
        native_config: { kind: 'codex', home: codexHome },
      },
    });
    assert.equal(loaded.loaded, true);
    assert.equal(loaded.profile.executable, currentVersion);
    assert.deepEqual(loaded.profile.executable_args, []);
  },
);
