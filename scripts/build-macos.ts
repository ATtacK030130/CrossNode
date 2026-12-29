import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildInstalledRuntime, installedRuntimeTarget, parseBetaExpiryMs, releaseConfig, run, sourceRoot, writeRuntimeManifest, type ProtectedBuildOptions } from './build-installed-runtime.ts';
import { validateReleaseVersions, validateRuntime, smokeRuntime } from './validate-release.ts';
import './build-icon.ts';

/** The initial Mac artifacts are explicitly ad-hoc test builds, not notarized releases. */
export function macosBundleConfiguration(runtime: string, version: string, arch: string) {
  installedRuntimeTarget('darwin', arch);
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('Invalid macOS application version.');
  return { version, build: { frontendDist: path.join(sourceRoot, 'native/desktop/empty-dist') },
    plugins: { updater: { pubkey: '', requireSignedVersion: true } },
    bundle: { active: true, targets: ['app'], createUpdaterArtifacts: false, resources: { [runtime]: 'runtime/' },
      category: 'DeveloperTool', icon: [path.join(sourceRoot, 'native/desktop/icons/icon.png')],
      macOS: { minimumSystemVersion: '13.5', signingIdentity: '-', hardenedRuntime: false } },
  };
}
export function macosBuildEnvironment(
  environment: NodeJS.ProcessEnv,
  staging: string,
  protectedOptions?: { keyFile?: string; betaExpiresMs?: number },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...environment, CROSSNODE_PACKAGED: '1', CROSSNODE_NODE: process.execPath,
    CROSSNODE_UPDATE_PUBKEY: '', CARGO_TARGET_DIR: path.join(staging, 'cargo-target'), MACOSX_DEPLOYMENT_TARGET: '13.5' };
  if (protectedOptions?.keyFile) {
    env.CROSSNODE_PROTECTED = '1';
    env.CROSSNODE_PACK_KEY_FILE = protectedOptions.keyFile;
    if (protectedOptions.betaExpiresMs && protectedOptions.betaExpiresMs > 0) {
      env.CROSSNODE_BETA_EXPIRES_MS = String(protectedOptions.betaExpiresMs);
    }
  } else {
    delete env.CROSSNODE_PROTECTED;
    delete env.CROSSNODE_PACK_KEY_FILE;
    delete env.CROSSNODE_BETA_EXPIRES_MS;
  }
  // Never implicitly consume the Windows update key or Apple publishing credentials
  // in a command intended to produce an explicitly experimental build.
  for (const name of Object.keys(env)) if (name.startsWith('TAURI_SIGNING_') || name.startsWith('APPLE_')) delete env[name];
  return env;
}
export function isMachO(bytes: Uint8Array) {
  if (bytes.length < 4) return false;
  const magic = Buffer.from(bytes.subarray(0, 4)).readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return true;
  if ([0xcafebabe, 0xcafebabf, 0xbebafeca, 0xbfbafeca].includes(magic)) {
    if (bytes.length < 8) return true;
    const be = magic === 0xcafebabe || magic === 0xcafebabf;
    const count = be ? Buffer.from(bytes.subarray(4, 8)).readUInt32BE(0) : Buffer.from(bytes.subarray(4, 8)).readUInt32LE(0);
    // Java .class files share 0xCAFEBABE but have version numbers (major >= 45) in bytes 4..7.
    return count >= 1 && count <= 16;
  }
  return false;
}
function cpuTypeToArch(cpuType: number): string {
  if (cpuType === 0x0100000c) return 'arm64';
  if (cpuType === 0x01000007) return 'x64';
  if (cpuType === 0x0000000c) return 'arm';
  if (cpuType === 0x00000007) return 'x86';
  return '0x' + cpuType.toString(16);
}
export function machOArchitectures(bytes: Uint8Array): string[] {
  if (bytes.length < 8) return [];
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = buf.readUInt32BE(0);
  if (magic === 0xfeedface || magic === 0xfeedfacf) return [cpuTypeToArch(buf.readUInt32BE(4))];
  if (magic === 0xcefaedfe || magic === 0xcffaedfe) return [cpuTypeToArch(buf.readUInt32LE(4))];
  if (magic === 0xcafebabe || magic === 0xcafebabf || magic === 0xbebafeca || magic === 0xbfbafeca) {
    const be = magic === 0xcafebabe || magic === 0xcafebabf;
    const stride = magic === 0xcafebabf || magic === 0xbfbafeca ? 32 : 20;
    const count = be ? buf.readUInt32BE(4) : buf.readUInt32LE(4);
    if (count < 1 || count > 16 || buf.length < 8 + count * stride) return [];
    const archs: string[] = [];
    for (let i = 0; i < count; i++) {
      const cpuType = be ? buf.readUInt32BE(8 + i * stride) : buf.readUInt32LE(8 + i * stride);
      const arch = cpuTypeToArch(cpuType);
      if (!archs.includes(arch)) archs.push(arch);
    }
    return archs;
  }
  return [];
}
export async function verifyAppMachOArchitecture(appDir: string, targetArch: string): Promise<number> {
  installedRuntimeTarget('darwin', targetArch);
  let checkedCount = 0;
  let hasDesktopBinary = false;
  const walk = async (directory: string, relative = '') => {
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      const rel = relative ? relative + '/' + item.name : item.name;
      const file = path.join(directory, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        await walk(file, rel);
        continue;
      }
      if (!item.isFile()) continue;
      const bytes = await fs.readFile(file);
      if (!isMachO(bytes)) continue;
      const archs = machOArchitectures(bytes);
      if (!archs.includes(targetArch)) {
        throw new Error(`Mach-O architecture mismatch for ${rel}: expected ${targetArch}, found [${archs.join(', ')}]`);
      }
      checkedCount++;
      if (rel.startsWith('Contents/MacOS/')) hasDesktopBinary = true;
    }
  };
  await walk(appDir);
  if (!hasDesktopBinary) throw new Error('No Mach-O desktop executable found in Contents/MacOS.');
  return checkedCount;
}
async function adHocSignRuntime(runtime: string, target: ReturnType<typeof installedRuntimeTarget>) {
  const walk = async (directory: string) => {
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, item.name);
      if (item.isSymbolicLink()) throw new Error('Linked Mac runtime input.');
      if (item.isDirectory()) await walk(file);
      else if (isMachO(await fs.readFile(file))) {
        await run('/usr/bin/codesign', ['--force', '--sign', '-', file]);
        await run('/usr/bin/codesign', ['--verify', '--strict', file]);
      }
    }
  };
  await walk(runtime);
  // Signing changes Mach-O bytes. Refresh the helper's content-addressed name and
  // manifest before hashing the complete runtime and signing its enclosing app.
  const pointer = path.join(runtime, 'dist/native/crossnode-terminal.json');
  const terminal = JSON.parse(await fs.readFile(pointer, 'utf8'));
  if (!/^crossnode-terminal-[a-f0-9]{16}$/.test(terminal.file)) throw new Error('Invalid Mac terminal manifest.');
  const digest = createHash('sha256').update(await fs.readFile(path.join(runtime, 'dist/native', terminal.file))).digest('hex');
  const file = 'crossnode-terminal-' + digest.slice(0, 16);
  if (file !== terminal.file) await fs.rename(path.join(runtime, 'dist/native', terminal.file), path.join(runtime, 'dist/native', file));
  await fs.writeFile(pointer, JSON.stringify({ file, sha256: digest }) + '\n');
  await writeRuntimeManifest(runtime, await releaseConfig(), target);
}

/** Image the finalized app, then verify the actual copy users will install. */
export async function createMacosDiskImage(app: string, image: string, staging: string) {
  const contents = await fs.mkdtemp(path.join(staging, 'dmg-contents-'));
  const mount = await fs.mkdtemp(path.join(staging, 'dmg-mount-'));
  const appName = path.basename(app);
  try {
    await run('/usr/bin/ditto', [app, path.join(contents, appName)]);
    await fs.symlink('/Applications', path.join(contents, 'Applications'));
    await run('/usr/bin/hdiutil', ['create', '-volname', 'Crossnode', '-srcfolder', contents,
      '-fs', 'HFS+', '-format', 'UDZO', image]);
    await run('/usr/bin/hdiutil', ['verify', image]);
    await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image]);
    try {
      if (await fs.readlink(path.join(mount, 'Applications')) !== '/Applications') {
        throw new Error('Mac disk image is missing its Applications shortcut.');
      }
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', path.join(mount, appName)]);
    } finally {
      await run('/usr/bin/hdiutil', ['detach', mount]);
      await fs.rmdir(mount).catch(() => {});
    }
  } finally {
    // Never recursively remove a mount point, including when detach fails.
    await fs.rm(contents, { recursive: true, force: true });
  }
}

// Package labels identify distributions independently of the signed runtime's release version.
export function macosPackageNames(release: string, arch: string, isProtected: boolean, packageVersion?: string) {
  const version = packageVersion ?? release;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('Expected --package-version <semver>, e.g. 0.4.1-alpha1 or 0.4.0+halloo.1.');
  }
  const defaultName = packageVersion ?? `${release}-${arch}-${isProtected ? 'protected' : 'experimental'}`;
  return { version, defaultName, archive: `Crossnode_${version}_${arch}.dmg` };
}

export async function cleanupMacosStagingDir(
  staging: string,
  keepStaging = false,
  allowedParent = path.join(sourceRoot, '.crossnode/installer-builds'),
): Promise<boolean> {
  if (keepStaging) return false;
  const resolvedStaging = path.resolve(staging);
  const resolvedParent = path.resolve(allowedParent);
  if (path.dirname(resolvedStaging) !== resolvedParent) {
    throw new Error(`Refusing to delete macOS staging directory outside ${resolvedParent}: ${resolvedStaging}`);
  }
  await fs.rm(resolvedStaging, { recursive: true, force: true });
  return true;
}

export async function buildMacosApp(
  options: ({ runtime?: string; output?: string; keyFile?: string; arch?: string; packageVersion?: string; keepStaging?: boolean } & ProtectedBuildOptions) = {},
) {
  if (process.platform !== 'darwin') throw new Error('Build the macOS app on a Mac; Windows cannot produce a verified Mac application.');
  const targetArch = options.arch?.trim() || process.env.CROSSNODE_TARGET_ARCH?.trim() || process.arch;
  const crossArch = targetArch !== process.arch;
  const target = installedRuntimeTarget(process.platform, targetArch);
  const release = await validateReleaseVersions();
  const isProtected = options.protected === true || process.env.CROSSNODE_PROTECTED === '1';
  if (isProtected && crossArch) {
    throw new Error('Protected macOS builds compile V8 bytecode via bundled Node and require matching host architecture.');
  }
  const { version, defaultName, archive } = macosPackageNames(release.version, targetArch, isProtected, options.packageVersion);
  const output = path.resolve(options.output ?? path.join(sourceRoot, 'dist/macos', defaultName));
  if (await fs.lstat(output).then(() => true, () => false)) throw new Error('Choose a new macOS output directory.');
  const staging = path.join(sourceRoot, '.crossnode/installer-builds', randomUUID());
  await fs.mkdir(staging, { recursive: true });
  const generatedKeyFile = isProtected && !options.keyFile ? path.join(staging, 'desktop-keys.env') : undefined;
  const effectiveKeyFile = options.keyFile ? path.resolve(options.keyFile) : generatedKeyFile;
  if (isProtected && options.runtime && !options.keyFile) {
    throw new Error('Protected macOS build with a prebuilt --runtime also requires --key-file.');
  }
  const runtime = options.runtime
    ? path.resolve(options.runtime)
    : await buildInstalledRuntime(path.join(staging, 'runtime'), {
        arch: targetArch,
        protected: isProtected,
        keyOut: generatedKeyFile,
        buildId: options.buildId,
        betaExpires: options.betaExpires,
        betaWatermark: options.betaWatermark,
        betaLicensePubkey: options.betaLicensePubkey,
        betaActivationUrl: options.betaActivationUrl,
        requireBetaLicense: options.requireBetaLicense,
      });
  const manifest = JSON.parse(await fs.readFile(path.join(runtime, 'runtime-manifest.json'), 'utf8'));
  if (manifest.platform !== target.platform || manifest.version !== release.version) throw new Error('Mac runtime target/version mismatch.');
  await validateRuntime(runtime);
  const config = path.join(staging, 'tauri.macos.json');
  await fs.writeFile(config, JSON.stringify(macosBundleConfiguration(runtime, release.version, targetArch), null, 2));
  const env = macosBuildEnvironment(
    process.env,
    staging,
    isProtected
      ? { keyFile: effectiveKeyFile, betaExpiresMs: parseBetaExpiryMs(options.betaExpires) }
      : undefined,
  );
  try {
    await run(process.execPath, [path.join(sourceRoot, 'node_modules/@tauri-apps/cli/tauri.js'), 'build',
      '--ci', '--config', config, '--bundles', 'app', '--no-sign', '--target', target.triple, '--', '--locked'],
      path.join(sourceRoot, 'native/desktop'), env);
  } finally {
    if (generatedKeyFile) await fs.rm(generatedKeyFile, { force: true }).catch(() => {});
  }
  const app = path.join(env.CARGO_TARGET_DIR!, target.triple, 'release/bundle/macos/Crossnode.app');
  const bundledRuntime = path.join(app, 'Contents/Resources/runtime');
  if (!(await fs.stat(bundledRuntime)).isDirectory()) throw new Error('Tauri app did not include the runtime.');
  await run('/usr/bin/xattr', ['-cr', app]);
  await adHocSignRuntime(bundledRuntime, target);
  const checked = await validateRuntime(bundledRuntime);
  const bundledManifest = JSON.parse(await fs.readFile(path.join(bundledRuntime, 'runtime-manifest.json'), 'utf8'));
  if (bundledManifest.platform !== target.platform) throw new Error('Bundled Mac runtime platform mismatch: ' + bundledManifest.platform);
  const verifiedMachOCount = await verifyAppMachOArchitecture(app, targetArch);
  if (crossArch) {
    const plistVersion = (await promisify(execFile)('/usr/bin/plutil', [
      '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(app, 'Contents/Info.plist'),
    ], { encoding: 'utf8', timeout: 15000 })).stdout.trim();
    if (plistVersion !== release.version) {
      throw new Error(`Info.plist version mismatch: expected ${release.version}, found ${plistVersion}`);
    }
    console.log(`Cross-arch macOS build (${process.arch} -> ${targetArch}): verified ${verifiedMachOCount} Mach-O binaries, manifest integrity, and Info.plist; skipping native execution smoke test.`);
  } else {
    await smokeRuntime(bundledRuntime);
    await run(path.join(bundledRuntime, 'node'), [path.join(bundledRuntime, 'scripts/verify-installed-runtime.mjs'), release.version], app,
      { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' });
  }
  if (options.packageVersion) {
    // Keep Apple's numeric version fields aligned with Tauri and the runtime manifest.
    await run('/usr/bin/plutil', ['-insert', 'CrossnodePackageVersion', '-string', version, path.join(app, 'Contents/Info.plist')]);
  }
  await run('/usr/bin/codesign', ['--force', '--sign', '-', app]);
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  await fs.mkdir(output, { recursive: true });
  await createMacosDiskImage(app, path.join(output, archive), staging);
  const keepStaging = options.keepStaging === true;
  const bytes = await fs.readFile(path.join(output, archive));
  const stagingCleaned = await cleanupMacosStagingDir(staging, keepStaging);
  await fs.writeFile(path.join(output, 'build-report.json'), JSON.stringify({ version,
    ...(options.packageVersion && { release_version: release.version }),
    platform: target.platform, host_arch: process.arch, target_arch: targetArch, cross_compiled: crossArch,
    smoke_verified: !crossArch, macho_verified_count: verifiedMachOCount,
    protected: isProtected, archive, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    code_signing: 'ad-hoc', notarized: false, experimental: true, updates_enabled: false, signed_for_updater: false,
    staging_cleaned: stagingCleaned,
    runtime: checked, ...(keepStaging ? { app } : {}) }, null, 2));
  console.log(JSON.stringify({ output, archive, target_arch: targetArch, cross_compiled: crossArch, macho_verified_count: verifiedMachOCount, protected: isProtected, experimental: true, notarized: false, staging_cleaned: stagingCleaned }));
  return output;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  await buildMacosApp({
    runtime: arg('--runtime'),
    output: arg('--out'),
    packageVersion: process.argv.includes('--package-version') ? arg('--package-version') ?? '' : undefined,
    arch: arg('--arch'),
    keepStaging: process.argv.includes('--keep-staging'),
    protected: process.argv.includes('--protected') || process.env.CROSSNODE_PROTECTED === '1',
    keyFile: arg('--key-file'),
    buildId: arg('--build-id'),
    betaExpires: arg('--beta-expires'),
    betaWatermark: arg('--beta-watermark'),
    betaLicensePubkey: arg('--beta-license-pubkey'),
    betaActivationUrl: arg('--beta-activation-url'),
    requireBetaLicense: process.argv.includes('--require-beta-license'),
  });
}
