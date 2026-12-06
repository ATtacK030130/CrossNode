import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { installerConfiguration, selectInstaller } from '../scripts/build-installer.ts';
import { validateReleaseVersions, verifyUpdaterSignature } from '../scripts/validate-release.ts';
import { buildDesktopHost } from '../scripts/desktop-host-build.ts';
import { sourceRoot, writeRuntimeManifest } from '../scripts/build-installed-runtime.ts';
import { assertDisposableWindowsRunner } from '../scripts/installer-acceptance-guard.ts';
import { nextAcceptanceVersion, acceptanceInstallArgs } from '../scripts/accept-installed-update.ts';

test('acceptance upgrades use Tauri updater replacement flags without uninstall or automatic relaunch', () => {
  const directory = 'D:\\a\\_temp\\acceptance\\app';
  assert.deepEqual(acceptanceInstallArgs(directory), ['/S', '/D=' + directory]);
  assert.deepEqual(acceptanceInstallArgs(directory, true), ['/S', '/UPDATE', '/D=' + directory]);
  assert.equal(acceptanceInstallArgs(directory, true).includes('/R'), false);
});

test('real installer acceptance rejects developer machines and self-hosted runners before any mutation', () => {
  const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Windows', RUNNER_TEMP: 'D:/a/_temp', GITHUB_WORKSPACE: 'D:/a/Crossnode' };
  assert.doesNotThrow(() => assertDisposableWindowsRunner(hosted, 'win32', 'runneradmin'));
  assert.throws(() => assertDisposableWindowsRunner({}, 'win32', 'runneradmin'), /disposable/);
  assert.throws(() => assertDisposableWindowsRunner({ ...hosted, RUNNER_ENVIRONMENT: 'self-hosted' }, 'win32', 'runneradmin'), /disposable/);
  assert.throws(() => assertDisposableWindowsRunner(hosted, 'win32', '11410'), /disposable/);
  assert.throws(() => assertDisposableWindowsRunner(hosted, 'linux', 'runneradmin'), /disposable/);
  assert.equal(nextAcceptanceVersion('0.1.9'), '0.1.10');
  assert.throws(() => nextAcceptanceVersion('0.1.9-beta'));
});

test('installer configuration carries the whole runtime and enables updater artifacts only for signed builds', () => {
  const runtime = path.resolve('fixture-installed/runtime');
  const signed = installerConfiguration(runtime, '0.1.0', true, undefined, 'fixture-public-key');
  assert.equal(signed.build.frontendDist, path.join(sourceRoot, 'native/desktop/empty-dist'));
  assert.deepEqual(signed.bundle.resources, { [runtime]: 'runtime/' });
  assert.equal(signed.bundle.windows.nsis.installMode, 'currentUser');
  assert.deepEqual(signed.bundle.targets, ['nsis']);
  assert.equal(signed.bundle.createUpdaterArtifacts, true);
  assert.deepEqual(signed.plugins.updater, { pubkey: 'fixture-public-key', requireSignedVersion: true });
  const unsigned = installerConfiguration(runtime, '0.1.0', false, undefined, 'must-not-enable-this-key');
  assert.equal(unsigned.bundle.createUpdaterArtifacts, false);
  assert.deepEqual(unsigned.plugins.updater, { pubkey: '', requireSignedVersion: true });
  assert.throws(() => installerConfiguration(runtime, '0.1.0', true), /requires the updater public key/);
});

test('release metadata uses one version across installer, Cargo, npm and lockfile', async () => {
  assert.equal((await validateReleaseVersions()).node_version.startsWith('24.'), true);
});

test('installer selection cannot pick a stale version or another architecture from the shared build cache', () => {
  const current = 'Crossnode_0.1.0_x64-setup.exe';
  assert.equal(selectInstaller(['Crossnode_0.0.1_x64-setup.exe', 'Crossnode_0.1.0_arm64-setup.exe', current], 'Crossnode', '0.1.0'), current);
  assert.throws(() => selectInstaller(['Crossnode_0.0.1_x64-setup.exe'], 'Crossnode', '0.1.0'), /Current-version/);
});

test('installed bundle module URLs resolve beside the bundle after relocation, without build-machine roots', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-installed-bundle-'));
  t.after(async () => { assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir())); await fs.rm(directory, { recursive: true }); });
  const output = path.join(directory, 'first/runtime/dist/native/executor.mjs');
  await buildDesktopHost(output, { installed: true, entry: 'packages/p0-host/src/windows-executor.ts' });
  const bytes = await fs.readFile(output, 'utf8');
  assert.equal(bytes.toLowerCase().includes(sourceRoot.toLowerCase()), false);
  assert.equal(bytes.includes(pathToFileURL(sourceRoot).href), false);
  const relocated = path.join(directory, 'other location/runtime');
  await fs.mkdir(path.join(relocated, 'dist/native'), { recursive: true });
  await fs.copyFile(output, path.join(relocated, 'dist/native/executor.mjs'));
  // External dependencies are intentional; this small fixture locates the exact
  // locked source dependencies. The full runtime smoke uses npm-ci staged ones.
  await fs.symlink(path.join(sourceRoot, 'node_modules'), path.join(relocated, 'node_modules'), 'junction');
  const module = await import(pathToFileURL(path.join(relocated, 'dist/native/executor.mjs')).href);
  assert.equal(module.windowsExecutorPath, path.join(relocated, 'dist/native/crossnode-executor.exe'));
  const credentialOutput = path.join(relocated, 'dist/native/credentials.mjs');
  await buildDesktopHost(credentialOutput, { installed: true, entry: 'packages/connection-service/src/credential-vault.ts' });
  const credentialModule = await import(pathToFileURL(credentialOutput).href);
  assert.equal(credentialModule.windowsCredentialHelperPath, path.join(relocated, 'dist/native/crossnode-credentials.exe'));
});

test('official Tauri signer signatures validate against the embedded key and reject altered payloads',
  { timeout: 30000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-signing-test-'));
    t.after(async () => { assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir())); await fs.rm(directory, { recursive: true }); });
    const cli = path.join(sourceRoot, 'node_modules/@tauri-apps/cli/tauri.js');
    const key = path.join(directory, 'test.key'), file = path.join(directory, 'fixture.exe');
    const env: NodeJS.ProcessEnv = { ...process.env, CI: 'true' };
    for (const name of ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PATH', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD']) delete env[name];
    // execFile captures signer output (including key material); never forward it to logs.
    await promisify(execFile)(process.execPath, [cli, 'signer', 'generate', '--ci', '--write-keys', key, '--password', ''], { env, windowsHide: true });
    const bytes = Buffer.from('Test fixture only; not a Windows installer');
    await fs.writeFile(file, bytes);
    await promisify(execFile)(process.execPath, [cli, 'signer', 'sign', '--private-key-path', key, '--password', '', '--app-version', '0.1.0', file], { env, windowsHide: true });
    const publicKey = await fs.readFile(key + '.pub', 'utf8');
    const signature = await fs.readFile(file + '.sig', 'utf8');
    verifyUpdaterSignature(bytes, publicKey, signature, '0.1.0');
    assert.throws(() => verifyUpdaterSignature(Buffer.from('Changed'), publicKey, signature, '0.1.0'), /verification failed/);
    assert.throws(() => verifyUpdaterSignature(bytes, 'invalid-public-key', signature, '0.1.0'), /does not match/);
    assert.throws(() => verifyUpdaterSignature(bytes, publicKey, signature, '0.2.0'), /signed version/);
    const tamperedComment = Buffer.from(Buffer.from(signature.trim(), 'base64').toString().replace('version:0.1.0', 'version:0.2.0')).toString('base64');
    assert.throws(() => verifyUpdaterSignature(bytes, publicKey, tamperedComment, '0.2.0'), /trusted comment signature/);
  });

test('post-install verifier rejects corrupt, missing and old-version runtime payloads', { skip: process.platform !== 'win32' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-installer-verifier-'));
  t.after(async () => { assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir())); await fs.rm(root, { recursive: true }); });
  const runtime = path.join(root, 'runtime');
  // A real PE version resource exercises the same Windows API without building
  // or installing an application. This fixture uses Node's own version stamp.
  await fs.copyFile(process.execPath, path.join(root, 'crossnode-desktop.exe'));
  const files = ['node.exe', 'dist/native/workbench-host.mjs', 'dist/native/connection-service.mjs',
    'dist/native/connection-worker.mjs', 'dist/native/crossnode-executor.exe', 'dist/native/crossnode-syshelper.exe', 'dist/native/crossnode-agent-process.exe', 'dist/native/crossnode-credentials.exe', 'dist/native/crossnode-file-picker.exe',
    'dist/native/crossnode-terminal.json', 'dist/workbench/index.html', 'dist/remote/manifest.json', 'dist/remote/crossnode-control-service.mjs'];
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(runtime, file)), { recursive: true });
    await fs.writeFile(path.join(runtime, file), 'fixture');
  }
  await fs.mkdir(path.join(runtime, 'scripts'));
  const verifier = path.join(runtime, 'scripts/verify-installed-runtime.mjs');
  await fs.copyFile(path.join(sourceRoot, 'scripts/verify-installed-runtime.mjs'), verifier);
  await writeRuntimeManifest(runtime, { version: process.versions.node, node_version: process.versions.node });
  const check = (version = process.versions.node) => promisify(execFile)(process.execPath, [verifier, version], { windowsHide: true });
  assert.match((await check()).stdout, /CROSSNODE_INSTALL_VERIFIED/);
  await assert.rejects(check('1.2.4'), (error: any) => /version mismatch/.test(error.stderr));
  const manifestPath = path.join(runtime, 'runtime-manifest.json');
  const originalManifest = await fs.readFile(manifestPath, 'utf8');
  await fs.writeFile(manifestPath, JSON.stringify({...JSON.parse(originalManifest),files:JSON.parse(originalManifest).files.filter((entry:{path:string})=>entry.path!=='dist/native/crossnode-agent-process.exe')}));
  await assert.rejects(check(),(error:any)=>/Runtime component missing: dist\/native\/crossnode-agent-process\.exe/.test(error.stderr));
  await fs.writeFile(manifestPath,originalManifest);
  await fs.writeFile(manifestPath, JSON.stringify({ ...JSON.parse(originalManifest), version: '0.0.1' }));
  await assert.rejects(check(), (error: any) => /Runtime version mismatch/.test(error.stderr));
  await fs.writeFile(manifestPath, originalManifest);
  await fs.writeFile(path.join(runtime, 'dist/native/workbench-host.mjs'), 'corrupted');
  await assert.rejects(check(), (error: any) => /verification failed/.test(error.stderr));
  await fs.writeFile(path.join(runtime, 'dist/native/workbench-host.mjs'), 'fixture');
  await fs.unlink(path.join(runtime, 'dist/native/connection-worker.mjs'));
  await assert.rejects(check(), (error: any) => /ENOENT/.test(error.stderr));
  await fs.writeFile(path.join(root, 'crossnode-desktop.exe'), 'broken PE');
  await assert.rejects(check(), (error: any) => /desktop executable version mismatch/.test(error.stderr));
});
