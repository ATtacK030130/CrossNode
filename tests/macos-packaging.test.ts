import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import {
  installedRuntimeNpmArgs,
  installedRuntimeTarget,
  nodeArchive,
  officialNodeChecksum,
  playwrightDarwinHostPlatform,
  sourceRoot,
  writeRuntimeManifest,
} from '../scripts/build-installed-runtime.ts';
import { terminalCargoPlan } from '../scripts/build-terminal.ts';
import { validateRuntime } from '../scripts/validate-release.ts';
import {
  isMachO,
  machOArchitectures,
  macosBuildEnvironment,
  macosBundleConfiguration,
  verifyAppMachOArchitecture,
} from '../scripts/build-macos.ts';

test('Mac runtime plans select the native official Node archive and preserve Windows targeting', () => {
  const arm = nodeArchive('24.19.0', 'darwin', 'arm64');
  assert.equal(arm.name, 'node-v24.19.0-darwin-arm64.tar.gz');
  assert.equal(arm.target.triple, 'aarch64-apple-darwin');
  assert.equal(arm.target.platform, 'darwin-aarch64');
  assert.equal(arm.target.node, 'node');
  const intel = nodeArchive('24.19.0', 'darwin', 'x64');
  assert.equal(intel.name, 'node-v24.19.0-darwin-x64.tar.gz');
  assert.equal(intel.target.triple, 'x86_64-apple-darwin');
  assert.equal(nodeArchive('24.19.0', 'win32', 'x64').target.node, 'node.exe');
  assert.deepEqual(installedRuntimeTarget('darwin', 'arm64').helpers, []);
  assert.throws(() => nodeArchive('24.19.0', 'darwin', 'ia32'), /matching operating system/);
  assert.throws(() => nodeArchive('24.19.0/../../../payload', 'darwin', 'arm64'), /pinned Node/);
});

test('Node checksum selection requires exactly one official complete filename', () => {
  const name = 'node-v24.19.0-darwin-arm64.tar.gz';
  const hash = 'a'.repeat(64);
  assert.equal(officialNodeChecksum(hash + '  ' + name + '\n' + 'b'.repeat(64) + '  ' + name + '.bad', name), hash);
  assert.throws(() => officialNodeChecksum(hash + '  ' + name + '.bad', name), /missing/);
  assert.throws(() => officialNodeChecksum(hash + '  ' + name + '\n' + hash + '  ' + name, name), /ambiguous/);
  assert.throws(() => officialNodeChecksum('untrusted  ' + name, name), /missing/);
});

test('experimental Mac bundle configuration validates against the locked Tauri schema without Windows updater artifacts', async () => {
  const schema = JSON.parse(await fs.readFile(path.join(sourceRoot, 'node_modules/@tauri-apps/cli/config.schema.json'), 'utf8'));
  // Tauri's schema uses Rust-compatible escaped characters, without JS /u rules.
  const validate = new Ajv({ strict: false, unicodeRegExp: false, logger: false }).compile(schema);
  const base = JSON.parse(await fs.readFile(path.join(sourceRoot, 'native/desktop/tauri.conf.json'), 'utf8'));
  const runtime = path.resolve('fixture path with spaces/runtime');
  for (const arch of ['arm64', 'x64']) {
    const config = macosBundleConfiguration(runtime, '0.1.0', arch);
    assert.equal(validate({ ...base, ...config }), true, JSON.stringify(validate.errors));
    assert.equal(config.build.frontendDist, path.join(sourceRoot, 'native/desktop/empty-dist'));
    assert.deepEqual(config.bundle.resources, { [runtime]: 'runtime/' });
    assert.deepEqual(config.bundle.targets, ['app']);
    assert.equal(config.bundle.macOS.minimumSystemVersion, '13.5');
    assert.equal(config.bundle.macOS.signingIdentity, '-');
    assert.equal(config.bundle.macOS.hardenedRuntime, false);
    assert.equal(config.bundle.createUpdaterArtifacts, false);
    assert.equal(config.plugins.updater.pubkey, '');
  }
});

test('experimental Mac packaging isolates all release credentials without mutating the caller environment', () => {
  const original = { PATH: '/usr/bin', TAURI_SIGNING_PRIVATE_KEY: 'test-only', TAURI_SIGNING_PRIVATE_KEY_PATH: '/private/test-only',
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'test-only', APPLE_SIGNING_IDENTITY: 'test-only', APPLE_API_KEY: 'test-only',
    CROSSNODE_UPDATE_PUBKEY: 'windows-test-only' };
  const prepared = macosBuildEnvironment(original, '/tmp/test-only/staging');
  assert.equal(prepared.CROSSNODE_PACKAGED, '1');
  assert.equal(prepared.CROSSNODE_UPDATE_PUBKEY, '');
  assert.equal(prepared.MACOSX_DEPLOYMENT_TARGET, '13.5');
  assert.equal(Object.keys(prepared).some(name => name.startsWith('APPLE_') || name.startsWith('TAURI_SIGNING_')), false);
  assert.equal(original.APPLE_SIGNING_IDENTITY, 'test-only');
  assert.equal(isMachO(Buffer.from('cffaedfe00000000', 'hex')), true);
  assert.equal(isMachO(Buffer.from('feedfacf00000000', 'hex')), true);
  assert.equal(isMachO(Buffer.from('MZ plain Windows fixture')), false);
});

test('Mac runtime integrity covers executable permissions and rejects changed bytes or unmanifested inputs', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-macos-runtime-'));
  t.after(async () => { assert.equal(path.dirname(await fs.realpath(parent)), await fs.realpath(os.tmpdir())); await fs.rm(parent, { recursive: true }); });
  const runtime = path.join(parent, 'relocated app with spaces/Contents/Resources/runtime');
  const bytes = Buffer.from('fixture terminal executable');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const helper = 'dist/native/crossnode-terminal-' + hash.slice(0, 16);
  const files = ['node', 'dist/native/workbench-host.mjs', 'dist/native/connection-service.mjs',
    'dist/native/connection-worker.mjs', 'dist/native/crossnode-terminal.json', helper,
    'dist/remote/manifest.json', 'dist/remote/crossnode-control-service.mjs', 'dist/workbench/index.html', 'scripts/connection-service.ts',
    'scripts/installed-workbench-storage.ts', 'scripts/installed-update-state.ts', 'scripts/adopt-workbench.ts',
    'scripts/verify-installed-runtime.mjs', 'packages/connection-service/src/worker.ts',
    'licenses/Node-LICENSE.txt', 'licenses/npm-inventory.json', 'licenses/cargo-inventory.json'];
  for (const file of files) {
    const name = path.join(runtime, file);
    await fs.mkdir(path.dirname(name), { recursive: true });
    await fs.writeFile(name, file === helper ? bytes : file.endsWith('crossnode-terminal.json')
      ? JSON.stringify({ file: path.basename(helper), sha256: hash }) : 'fixture');
  }
  for (const file of ['node', helper]) await fs.chmod(path.join(runtime, file), 0o755);
  await writeRuntimeManifest(runtime, { version: '0.1.0', node_version: '24.19.0' }, installedRuntimeTarget('darwin', 'arm64'));
  const manifestFile = path.join(runtime, 'runtime-manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
  // NTFS cannot represent POSIX execute bits. The actual Mac suite checks chmod;
  // the Windows fixture supplies the declared Mac modes while exercising hashes.
  if (process.platform === 'win32') {
    for (const file of manifest.files) if (['node', helper].includes(file.path)) file.mode = 0o755;
    await fs.writeFile(manifestFile, JSON.stringify(manifest));
  }
  const original = await fs.readFile(manifestFile, 'utf8');
  assert.equal((await validateRuntime(runtime)).version, '0.1.0');
  manifest.files.find((file: any) => file.path === 'node').mode = 0o644;
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  await assert.rejects(validateRuntime(runtime), /permissions missing|mode mismatch/);
  await fs.writeFile(manifestFile, original);
  await fs.writeFile(path.join(runtime, 'dist/native/connection-worker.mjs'), 'tampered');
  await assert.rejects(validateRuntime(runtime), /integrity mismatch/);
  await fs.writeFile(path.join(runtime, 'dist/native/connection-worker.mjs'), 'fixture');
  await fs.writeFile(path.join(runtime, 'unmanifested.txt'), 'unexpected');
  await assert.rejects(validateRuntime(runtime), /Unmanifested/);
});

test('macOS cross-arch build planning targets arm64 from Intel hosts cleanly', () => {
  assert.deepEqual(installedRuntimeNpmArgs('darwin', 'arm64', 'x64'), [
    'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-bin-links', '--cpu=arm64', '--os=darwin',
  ]);
  assert.deepEqual(installedRuntimeNpmArgs('darwin', 'x64', 'x64'), [
    'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-bin-links',
  ]);
  assert.throws(() => installedRuntimeNpmArgs('win32', 'arm64', 'x64'), /only supported on macOS/);
  assert.equal(playwrightDarwinHostPlatform('arm64'), 'mac15-arm64');
  assert.equal(playwrightDarwinHostPlatform('x64'), 'mac15');
  assert.throws(() => playwrightDarwinHostPlatform('ia32'), /Unsupported macOS target architecture/);

  const crossTerminal = terminalCargoPlan('darwin', 'x64', 'arm64');
  assert.equal(crossTerminal.args.includes('--target'), true);
  assert.equal(crossTerminal.args.includes('aarch64-apple-darwin'), true);
  assert.equal(crossTerminal.binaryRelativePath.replaceAll('\\', '/'), 'native/terminal-host/target/aarch64-apple-darwin/release/crossnode-terminal');

  const nativeTerminal = terminalCargoPlan('darwin', 'x64', 'x64');
  assert.equal(nativeTerminal.args.includes('--target'), false);
  assert.equal(nativeTerminal.binaryRelativePath.replaceAll('\\', '/'), 'native/terminal-host/target/release/crossnode-terminal');
});

test('Mach-O architecture verification enforces target slice across bundled app binaries', async t => {
  const arm64MachO = Buffer.from('cffaedfe0c00000100000000', 'hex');
  const x64MachO = Buffer.from('cffaedfe0700000100000000', 'hex');
  // FAT universal header with 2 slices: x64 (0x01000007) and arm64 (0x0100000c)
  const fatUniversal = Buffer.alloc(8 + 2 * 20);
  fatUniversal.writeUInt32BE(0xcafebabe, 0);
  fatUniversal.writeUInt32BE(2, 4);
  fatUniversal.writeUInt32BE(0x01000007, 8);
  fatUniversal.writeUInt32BE(0x0100000c, 28);
  // Java .class file shares 0xCAFEBABE magic but has major version 61 (0x0000003d) in bytes 4..7.
  const javaClass = Buffer.from('cafebabe0000003d00000000', 'hex');

  assert.deepEqual(machOArchitectures(arm64MachO), ['arm64']);
  assert.deepEqual(machOArchitectures(x64MachO), ['x64']);
  assert.deepEqual(machOArchitectures(fatUniversal), ['x64', 'arm64']);
  assert.equal(isMachO(javaClass), false);
  assert.deepEqual(machOArchitectures(javaClass), []);

  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-macos-arch-'));
  t.after(async () => { await fs.rm(parent, { recursive: true, force: true }); });
  const app = path.join(parent, 'Crossnode.app');
  await fs.mkdir(path.join(app, 'Contents/MacOS'), { recursive: true });
  await fs.mkdir(path.join(app, 'Contents/Resources/runtime/dist/native/browser'), { recursive: true });
  await fs.writeFile(path.join(app, 'Contents/MacOS/crossnode-desktop'), arm64MachO);
  await fs.writeFile(path.join(app, 'Contents/Resources/runtime/node'), arm64MachO);
  await fs.writeFile(path.join(app, 'Contents/Resources/runtime/dist/native/browser/chrome-headless-shell'), fatUniversal);
  await fs.writeFile(path.join(app, 'Contents/Resources/runtime/readme.txt'), 'plain text');

  assert.equal(await verifyAppMachOArchitecture(app, 'arm64'), 3);

  await fs.writeFile(path.join(app, 'Contents/Resources/runtime/dist/native/wrong.node'), x64MachO);
  await assert.rejects(verifyAppMachOArchitecture(app, 'arm64'), /Mach-O architecture mismatch.*wrong\.node.*expected arm64/);
});
