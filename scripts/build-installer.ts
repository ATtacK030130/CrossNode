import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { buildInstalledRuntime, parseBetaExpiryMs, sourceRoot, run, type ProtectedBuildOptions } from './build-installed-runtime.ts';
import { validateReleaseVersions, validateRuntime, verifyUpdaterSignature } from './validate-release.ts';
import { assertDisposableWindowsRunner } from './installer-acceptance-guard.ts';

export function installerConfiguration(runtime: string, version: string, signed: boolean, hooks = path.join(sourceRoot, 'scripts/installer-hooks.nsh'), publicKey?: string) {
  if (signed && !publicKey?.trim()) throw new Error('Signed installer configuration requires the updater public key.');
  // The desktop shell navigates to the local Node WorkbenchServer origin and never serves
  // Tauri-embedded frontend assets; point frontendDist at the minimal placeholder directory
  // instead of embedding 120+ MB of dist/workbench into crossnode-desktop.exe a second time.
  return { version, build: { frontendDist: path.join(sourceRoot, 'native/desktop/empty-dist') },
    // The Tauri CLI reads this configuration independently of our Rust compile env.
    plugins: { updater: { pubkey: signed ? publicKey!.trim() : '', requireSignedVersion: true } },
    bundle: { active: true, targets: ['nsis'], createUpdaterArtifacts: signed,
      resources: { [runtime]: 'runtime/' }, icon: ['icons/icon.ico'],
      windows: { nsis: { installMode: 'currentUser', displayLanguageSelector: false,
        installerHooks: hooks },
        webviewInstallMode: { type: 'downloadBootstrapper', silent: true } } },
  };
}
export function selectInstaller(names: string[], product: string, version: string) {
  const expected = `${product}_${version}_x64-setup.exe`;
  if (!names.includes(expected)) throw new Error('Current-version NSIS installer missing: ' + expected);
  return expected;
}
export async function buildInstaller(
  options: ({
    runtime?: string;
    unsigned?: boolean;
    output?: string;
    acceptancePause?: boolean;
    acceptance?: boolean;
    keyFile?: string;
  } & ProtectedBuildOptions) = {},
) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 installer only.');
  const release = await validateReleaseVersions();
  const acceptance = !!options.acceptance || !!options.acceptancePause;
  if (acceptance) assertDisposableWindowsRunner();
  const isProtected = options.protected === true || process.env.CROSSNODE_PROTECTED === '1';
  const publicKey = process.env.CROSSNODE_UPDATE_PUBKEY?.trim();
  const privateKey = process.env.TAURI_SIGNING_PRIVATE_KEY?.trim();
  const signed = !!publicKey && !!privateKey && !options.unsigned;
  if (!signed && !options.unsigned) throw new Error('Signed builds require CROSSNODE_UPDATE_PUBKEY and TAURI_SIGNING_PRIVATE_KEY. Use --unsigned only for a local development installer with updates disabled.');
  const staging = path.join(sourceRoot, '.crossnode', 'installer-builds', randomUUID());
  await fs.mkdir(staging, { recursive: true });
  const generatedKeyFile = isProtected && !options.keyFile ? path.join(staging, 'desktop-keys.env') : undefined;
  const effectiveKeyFile = options.keyFile ? path.resolve(options.keyFile) : generatedKeyFile;
  if (isProtected && options.runtime && !options.keyFile) {
    throw new Error('Protected installer with a prebuilt --runtime also requires --key-file.');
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
  const checked = await validateRuntime(runtime);
  if (checked.version !== release.version) throw new Error('Staged runtime version does not match release.');
  if (isProtected && !checked.protected) throw new Error('Expected a protected runtime for --protected installer build.');
  const config = path.join(staging, 'tauri.installed.json');
  const hooks = path.join(staging, 'installer-hooks.nsh');
  await fs.writeFile(hooks, (options.acceptancePause ? '!define CROSSNODE_ACCEPTANCE_PAUSE_PREINSTALL\n' : '') + await fs.readFile(path.join(sourceRoot, 'scripts/installer-hooks.nsh'), 'utf8'));
  await fs.writeFile(config, JSON.stringify(installerConfiguration(runtime, release.version, signed, hooks, publicKey), null, 2));
  await run(process.execPath, ['scripts/build-icon.ts']);
  const target = path.join(sourceRoot, '.crossnode', isProtected ? 'installed-target-protected' : 'installed-target');
  const localCargo = path.join(sourceRoot, '.crossnode/toolchains/cargo/bin/cargo.exe');
  const local = await fs.access(localCargo).then(() => true, () => false);
  const env: NodeJS.ProcessEnv = { ...process.env, CROSSNODE_PACKAGED: '1', CROSSNODE_NODE: process.execPath,
    CROSSNODE_UPDATE_PUBKEY: signed ? publicKey : '', CROSSNODE_UPDATE_REPOSITORY: release.repository,
    CARGO_TARGET_DIR: target, CARGO_BUILD_JOBS: '2' };
  if (isProtected) {
    env.CROSSNODE_PROTECTED = '1';
    env.CROSSNODE_PACK_KEY_FILE = effectiveKeyFile!;
    const expiresMs = parseBetaExpiryMs(options.betaExpires);
    if (expiresMs > 0) env.CROSSNODE_BETA_EXPIRES_MS = String(expiresMs);
  } else {
    delete env.CROSSNODE_PROTECTED;
    delete env.CROSSNODE_PACK_KEY_FILE;
    delete env.CROSSNODE_BETA_EXPIRES_MS;
  }
  if (!signed) { delete env.TAURI_SIGNING_PRIVATE_KEY; delete env.TAURI_SIGNING_PRIVATE_KEY_PATH; delete env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD; }
  if (local) Object.assign(env, { CARGO_HOME: path.join(sourceRoot, '.crossnode/toolchains/cargo'),
    RUSTUP_HOME: path.join(sourceRoot, '.crossnode/toolchains/rustup'),
    PATH: path.dirname(localCargo) + path.delimiter + (process.env.PATH ?? '') });
  try {
    await run(process.execPath, [path.join(sourceRoot, 'node_modules/@tauri-apps/cli/tauri.js'), 'build',
      '--ci', '--config', config, '--bundles', 'nsis', '--target', 'x86_64-pc-windows-msvc', '--', '--locked'],
      path.join(sourceRoot, 'native/desktop'), env);
  } finally {
    if (generatedKeyFile) await fs.rm(generatedKeyFile, { force: true }).catch(() => {});
  }
  const bundleDirectory = path.join(target, 'x86_64-pc-windows-msvc/release/bundle/nsis');
  const names = await fs.readdir(bundleDirectory);
  const tauri = JSON.parse(await fs.readFile(path.join(sourceRoot, 'native/desktop/tauri.conf.json'), 'utf8'));
  const installer = selectInstaller(names, tauri.productName, release.version);
  const defaultSuffix = isProtected ? (signed ? '-protected' : '-protected-unsigned') : (signed ? '' : '-unsigned');
  const output = path.resolve(options.output ?? path.join(sourceRoot, 'dist/installers', release.version + defaultSuffix));
  if (await fs.lstat(output).then(() => true, () => false)) throw new Error('Choose an unused installer output directory.');
  await fs.mkdir(output, { recursive: true });
  const bytes = await fs.readFile(path.join(bundleDirectory, installer));
  await fs.writeFile(path.join(output, installer), bytes);
  if (signed) {
    const signature = (await fs.readFile(path.join(bundleDirectory, installer + '.sig'), 'utf8')).trim();
    if (!signature) throw new Error('Updater signature missing.');
    verifyUpdaterSignature(bytes, publicKey!, signature, release.version);
    await fs.writeFile(path.join(output, installer + '.sig'), signature + '\n');
    const repository = release.repository ?? 'ATtacK030130/CrossNode';
    if (repository !== 'ATtacK030130/CrossNode') throw new Error('Unexpected release repository.');
    if (!acceptance) await fs.writeFile(path.join(output, 'latest.json'), JSON.stringify({ schema_version: 1, min_reader_schema: 1, version: release.version,
      notes: `Crossnode ${release.version}`, pub_date: new Date().toISOString(), platforms: {
        'windows-x86_64': { signature, url: `https://github.com/${repository}/releases/download/v${release.version}/${encodeURIComponent(installer)}` },
      } }, null, 2));
  }
  await fs.writeFile(path.join(output, 'build-report.json'), JSON.stringify({ version: release.version,
    protected: isProtected,
    signed_for_updater: signed, updates_enabled: signed, acceptance_fixture: acceptance, acceptance_pause: !!options.acceptancePause, installer, bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), runtime: checked }, null, 2));
  console.log(JSON.stringify({ output, protected: isProtected, signed_for_updater: signed }));
  return output;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  await buildInstaller({
    runtime: arg('--runtime'),
    output: arg('--out'),
    unsigned: process.argv.includes('--unsigned'),
    acceptance: process.argv.includes('--acceptance-fixture'),
    acceptancePause: process.argv.includes('--acceptance-pause'),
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
