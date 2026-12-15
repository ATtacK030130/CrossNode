import assert from 'node:assert/strict';
import { test } from 'node:test';
import { macosPackageNames } from '../scripts/build-macos.ts';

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
