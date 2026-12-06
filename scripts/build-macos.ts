import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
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
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(magic);
}
async function adHocSignRuntime(runtime: string) {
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
  await writeRuntimeManifest(runtime, await releaseConfig());
}

export async function buildMacosApp(
  options: ({ runtime?: string; output?: string; keyFile?: string } & ProtectedBuildOptions) = {},
) {
  if (process.platform !== 'darwin') throw new Error('Build the macOS app on a Mac; Windows cannot produce a verified Mac application.');
  const target = installedRuntimeTarget();
  const release = await validateReleaseVersions();
  const isProtected = options.protected === true || process.env.CROSSNODE_PROTECTED === '1';
  const defaultName = `${release.version}-${process.arch}-${isProtected ? 'protected' : 'experimental'}`;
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
  await fs.writeFile(config, JSON.stringify(macosBundleConfiguration(runtime, release.version, process.arch), null, 2));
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
  await adHocSignRuntime(bundledRuntime);
  const checked = await validateRuntime(bundledRuntime);
  await smokeRuntime(bundledRuntime);
  await run(path.join(bundledRuntime, 'node'), [path.join(bundledRuntime, 'scripts/verify-installed-runtime.mjs'), release.version], app,
    { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' });
  await run('/usr/bin/codesign', ['--force', '--sign', '-', app]);
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  await fs.mkdir(output, { recursive: true });
  const archive = `Crossnode_${release.version}_${process.arch}.app.zip`;
  await run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, path.join(output, archive)]);
  const bytes = await fs.readFile(path.join(output, archive));
  await fs.writeFile(path.join(output, 'build-report.json'), JSON.stringify({ version: release.version,
    platform: target.platform, protected: isProtected, archive, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    code_signing: 'ad-hoc', notarized: false, experimental: true, updates_enabled: false, signed_for_updater: false,
    runtime: checked, app }, null, 2));
  console.log(JSON.stringify({ output, archive, protected: isProtected, experimental: true, notarized: false }));
  return output;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  await buildMacosApp({
    runtime: arg('--runtime'),
    output: arg('--out'),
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
