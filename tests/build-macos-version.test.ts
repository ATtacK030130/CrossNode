import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cleanupMacosStagingDir, macosPackageNames } from '../scripts/build-macos.ts';

test('macOS builds retain upstream names without an override', () => {
  assert.deepEqual(macosPackageNames('0.4.0', 'arm64', false), {
    version: '0.4.0', defaultName: '0.4.0-arm64-experimental', archive: 'Crossnode_0.4.0_arm64.dmg',
  });
  assert.equal(macosPackageNames('0.4.0', 'x64', true).defaultName, '0.4.0-x64-protected');
});

test('macOS labels preserve prerelease and build metadata in the folder and DMG', () => {
  for (const version of ['0.4.1-alpha1', '0.4.0+halloo.1', '0.4.1-rc.2+halloo.3']) {
    assert.deepEqual(macosPackageNames('0.4.0', 'arm64', false, version), {
      version, defaultName: version, archive: `Crossnode_${version}_arm64.dmg`,
    });
  }
});

test('macOS labels cannot inject paths or omit the version', () => {
  for (const value of ['', '0.4', '0.4.0+', '0.4.0-alpha/../../other', '0.4.0+foo\\bar']) {
    assert.throws(() => macosPackageNames('0.4.0', 'arm64', false, value), /--package-version/);
  }
});

test('macOS staging cleanup removes completed staging directories by default and honours keepStaging', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-staging-cleanup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const kept = path.join(root, 'build-kept');
  await fs.mkdir(kept, { recursive: true });
  await fs.writeFile(path.join(kept, 'marker.txt'), 'keep');
  assert.equal(await cleanupMacosStagingDir(kept, true, root), false);
  assert.equal(await fs.lstat(kept).then(() => true, () => false), true);

  const removed = path.join(root, 'build-removed');
  await fs.mkdir(path.join(removed, 'nested'), { recursive: true });
  await fs.writeFile(path.join(removed, 'nested', 'payload.bin'), 'tmp');
  assert.equal(await cleanupMacosStagingDir(removed, false, root), true);
  assert.equal(await fs.lstat(removed).then(() => true, () => false), false);

  await assert.rejects(
    () => cleanupMacosStagingDir(path.join(root, '..', 'outside'), false, root),
    /Refusing to delete macOS staging directory outside/,
  );
});
