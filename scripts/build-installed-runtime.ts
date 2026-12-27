import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { transform as esbuildTransform } from 'esbuild';
import { buildDesktopHost } from './desktop-host-build.ts';
import { copyWorkbenchBuild } from './workbench-output.ts';
import {
  buildProtectedPack,
  deriveDomainKeys,
  type BetaPackPolicy,
  type EntryDomain,
  type PackInputEntry,
} from '../packages/platform/src/protected-pack.ts';
import { DSH_DESKTOP_BUNDLE } from '../packages/agent-host/src/dsh-desktop.ts';
import { compileProtectedEntryBytecode } from './protected-bytecode.ts';
import { generateProtectedBootLoaderSource } from './cn-boot-template.ts';

export const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function installedRuntimeTarget(platform: string = process.platform, arch: string = process.arch) {
  if (platform === 'win32' && arch === 'x64') return {
    platform: 'windows-x86_64', triple: 'x86_64-pc-windows-msvc', nodePlatform: 'win-x64', node: 'node.exe',
    crates: ['windows-executor', 'file-picker', 'terminal-host', 'desktop'], helpers: ['crossnode-executor.exe', 'crossnode-syshelper.exe', 'crossnode-agent-process.exe', 'crossnode-credentials.exe', 'crossnode-file-picker.exe'],
  };
  if (platform === 'darwin' && ['arm64', 'x64'].includes(arch)) return {
    platform: arch === 'arm64' ? 'darwin-aarch64' : 'darwin-x86_64',
    triple: arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin',
    nodePlatform: 'darwin-' + arch, node: 'node', crates: ['terminal-host', 'desktop'], helpers: [],
  };
  throw new Error('Installed runtimes support Windows x64 and macOS arm64/x64. Build on the matching operating system and architecture.');
}
export function playwrightDarwinHostPlatform(arch: string): string {
  if (arch === 'arm64') return 'mac15-arm64';
  if (arch === 'x64') return 'mac15';
  throw new Error('Unsupported macOS target architecture for Playwright browser: ' + arch);
}
export function installedRuntimeNpmArgs(
  platform: string = process.platform,
  targetArch: string = process.arch,
  hostArch: string = process.arch,
): string[] {
  const args = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
  if (platform === 'darwin') {
    args.push('--no-bin-links');
    if (targetArch !== hostArch) {
      installedRuntimeTarget('darwin', targetArch);
      args.push('--cpu=' + targetArch, '--os=darwin');
    }
  } else if (targetArch !== hostArch) {
    throw new Error('Cross-architecture runtime builds are only supported on macOS.');
  }
  return args;
}
export function nodeArchive(version: string, platform: string, arch: string) {
  if (!/^24\.\d+\.\d+$/.test(version)) throw new Error('Installed runtime requires a pinned Node 24 version.');
  const target = installedRuntimeTarget(platform, arch);
  return { name: `node-v${version}-${target.nodePlatform}.${platform === 'win32' ? 'zip' : 'tar.gz'}`,
    directory: `node-v${version}-${target.nodePlatform}`, origin: `https://nodejs.org/dist/v${version}/`, target };
}
export function officialNodeChecksum(sums: string, name: string) {
  const matching = sums.split(/\r?\n/).map(line => /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line.trim()))
    .filter((line): line is RegExpExecArray => !!line && line[2] === name);
  if (matching.length !== 1) throw new Error('Official Node checksum missing or ambiguous: ' + name);
  return matching[0][1];
}
export async function run(executable: string, args: string[], cwd = sourceRoot, env = process.env) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, windowsHide: true, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(path.basename(executable) + ' exited ' + code)));
  });
}
export async function releaseConfig() {
  const release = JSON.parse(await fs.readFile(path.join(sourceRoot, 'release.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(release.version)) throw new Error('Invalid release version.');
  const nodeVersion = release.node_version ?? '24.19.0';
  if (!/^24\.\d+\.\d+$/.test(nodeVersion)) throw new Error('Installed runtime requires a pinned Node 24 version.');
  return { ...release, node_version: nodeVersion } as { version: string; node_version: string; repository?: string };
}
export async function copyTree(source: string, target: string, accept: (relative: string) => boolean = () => true, relative = '') {
  await fs.mkdir(target, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const rel = relative ? relative + '/' + entry.name : entry.name;
    if (!accept(rel)) continue;
    if (entry.isSymbolicLink()) throw new Error('Release inputs cannot contain symbolic links: ' + rel);
    if (entry.isDirectory()) await copyTree(path.join(source, entry.name), path.join(target, entry.name), accept, rel);
    else if (entry.isFile()) {
      await fs.copyFile(path.join(source, entry.name), path.join(target, entry.name));
      if (process.platform !== 'win32') await fs.chmod(path.join(target, entry.name), (await fs.stat(path.join(source, entry.name))).mode & 0o777);
    }
  }
}
async function download(url: string) {
  const cache = path.join(sourceRoot, '.crossnode', 'release-cache');
  await fs.mkdir(cache, { recursive: true });
  const temporary = path.join(cache, 'download-' + randomUUID() + '.tmp');
  try {
    await promisify(execFile)(process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl', ['--fail', '--location', '--silent', '--show-error',
      '--proto', '=https', '--connect-timeout', '15', '--max-time', '180', url, '--output', temporary],
      { windowsHide: true, timeout: 185000 });
    return await fs.readFile(temporary);
  } finally { await fs.rm(temporary, { force: true }); }
}
async function stageNode(runtime: string, version: string, targetArch: string = process.arch) {
  if (process.platform === 'darwin') return stageDarwinNode(runtime, version, targetArch);
  const name = `node-v${version}-win-x64.zip`;
  const origin = `https://nodejs.org/dist/v${version}/`;
  console.log('Verifying official Node ' + version + ' distribution');
  const sums = await download(origin + 'SHASUMS256.txt');
  const executableHash = sums.toString().split(/\r?\n/).find(line => line.trim().endsWith('  win-x64/node.exe'))?.split(/\s+/)[0];
  const localExecutable = process.versions.node === version ? await fs.readFile(process.execPath) : null;
  // Reuse only byte-identical official Node, never trust a machine's PATH/version alone.
  if (localExecutable && executableHash && sha256(localExecutable) === executableHash) {
    const licenseUrl = `https://raw.githubusercontent.com/nodejs/node/v${version}/LICENSE`;
    const cacheDir = path.join(sourceRoot, '.crossnode', 'release-cache', `node-${version}`);
    await fs.mkdir(cacheDir, { recursive: true });
    const cachedLicensePath = path.join(cacheDir, 'LICENSE');
    const localNodeLicensePath = path.join(path.dirname(process.execPath), 'LICENSE');
    let license = await fs.readFile(cachedLicensePath).catch(() => null);
    if (!license || license.length < 1000 || !license.toString().includes('Node.js')) {
      license = await fs.readFile(localNodeLicensePath).catch(() => null);
    }
    if (!license || license.length < 1000 || !license.toString().includes('Node.js')) {
      license = await download(licenseUrl);
    }
    if (license.length < 1000 || !license.toString().includes('Node.js')) throw new Error('Node license unavailable.');
    await fs.writeFile(cachedLicensePath, license);
    await fs.writeFile(path.join(runtime, 'node.exe'), localExecutable);
    await fs.writeFile(path.join(runtime, 'licenses/Node-LICENSE.txt'), license);
    await fs.writeFile(path.join(runtime, 'licenses/Node-download.json'), JSON.stringify({ version,
      url: origin + 'win-x64/node.exe', sha256: executableHash, checksum_url: origin + 'SHASUMS256.txt', license_url: licenseUrl }, null, 2));
    return { version, sha256: executableHash };
  }
  const line = sums.toString().split(/\r?\n/).find(line => line.trim().endsWith('  ' + name));
  const expected = line?.split(/\s+/)[0];
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error('Official Node checksum missing.');
  const cache = path.join(sourceRoot, '.crossnode', 'release-cache', `node-${version}`);
  await fs.mkdir(cache, { recursive: true });
  const archive = path.join(cache, name);
  let bytes = await fs.readFile(archive).catch(() => null);
  if (!bytes || sha256(bytes) !== expected) {
    bytes = await download(origin + name);
    if (sha256(bytes) !== expected) throw new Error('Node archive checksum mismatch.');
    await fs.writeFile(archive, bytes);
  }
  const extract = path.join(cache, 'extract-' + randomUUID());
  try {
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath ${quote(archive)} -DestinationPath ${quote(extract)}`]);
    const files = path.join(extract, `node-v${version}-win-x64`);
    await fs.copyFile(path.join(files, 'node.exe'), path.join(runtime, 'node.exe'));
    await fs.copyFile(path.join(files, 'LICENSE'), path.join(runtime, 'licenses', 'Node-LICENSE.txt'));
    await fs.writeFile(path.join(runtime, 'licenses', 'Node-download.json'), JSON.stringify({
      version, url: origin + name, sha256: expected, checksum_url: origin + 'SHASUMS256.txt',
    }, null, 2));
    return { version, sha256: sha256(await fs.readFile(path.join(runtime, 'node.exe'))) };
  } finally {
    await fs.rm(extract, { recursive: true, force: true }).catch(() => {});
  }
}
async function stageDarwinNode(runtime: string, version: string, targetArch: string = process.arch) {
  const archive = nodeArchive(version, process.platform, targetArch);
  const sums = await download(archive.origin + 'SHASUMS256.txt');
  const expected = officialNodeChecksum(sums.toString('utf8'), archive.name);
  const cache = path.join(sourceRoot, '.crossnode/release-cache', `node-${version}`);
  await fs.mkdir(cache, { recursive: true });
  const filename = path.join(cache, archive.name);
  let bytes = await fs.readFile(filename).catch(() => null);
  if (!bytes || sha256(bytes) !== expected) {
    bytes = await download(archive.origin + archive.name);
    if (sha256(bytes) !== expected) throw new Error('Official Node archive checksum mismatch.');
    await fs.writeFile(filename, bytes);
  }
  const extract = path.join(cache, 'extract-' + randomUUID());
  try {
    await fs.mkdir(extract);
    // Only two verified regular members are extracted; npm symlinks in the official
    // archive are neither extracted nor accepted into our immutable runtime.
    await run('/usr/bin/tar', ['-xzf', filename, '-C', extract,
      archive.directory + '/bin/node', archive.directory + '/LICENSE']);
    const executable = path.join(extract, archive.directory, 'bin/node');
    if (!(await fs.lstat(executable)).isFile()) throw new Error('Official Node executable is not a regular file.');
    await fs.copyFile(executable, path.join(runtime, 'node'));
    await fs.chmod(path.join(runtime, 'node'), 0o755);
    await fs.copyFile(path.join(extract, archive.directory, 'LICENSE'), path.join(runtime, 'licenses/Node-LICENSE.txt'));
    await fs.writeFile(path.join(runtime, 'licenses/Node-download.json'), JSON.stringify({ version,
      url: archive.origin + archive.name, sha256: expected, checksum_url: archive.origin + 'SHASUMS256.txt' }, null, 2));
    return { version, sha256: sha256(await fs.readFile(path.join(runtime, 'node'))) };
  } finally {
    await fs.rm(extract, { recursive: true, force: true }).catch(() => {});
  }
}
async function findHeadlessShellBinary(directory: string, depth = 0): Promise<string | null> {
  if (depth > 5) return null;
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isFile() && entry.name === 'chrome-headless-shell') return full;
    if (entry.isDirectory()) {
      const found = await findHeadlessShellBinary(full, depth + 1);
      if (found) return found;
    }
  }
  return null;
}
async function copyTreeDereference(source: string, target: string, accept: (relative: string) => boolean = () => true, relative = '') {
  await fs.mkdir(target, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const rel = relative ? relative + '/' + entry.name : entry.name;
    if (!accept(rel)) continue;
    const srcPath = path.join(source, entry.name);
    const stat = await fs.stat(srcPath);
    if (stat.isDirectory()) await copyTreeDereference(srcPath, path.join(target, entry.name), accept, rel);
    else if (stat.isFile()) {
      const dstPath = path.join(target, entry.name);
      await fs.copyFile(srcPath, dstPath);
      if (process.platform !== 'win32') await fs.chmod(dstPath, stat.mode & 0o777);
    }
  }
}
async function stageDarwinBrowser(runtime: string, targetArch: string = process.arch): Promise<boolean> {
  if (process.platform !== 'darwin' || process.env.CROSSNODE_MACOS_BUNDLE_BROWSER === '0') return false;
  const cacheDir = process.env.CROSSNODE_MACOS_BROWSER_CACHE
    ? path.resolve(process.env.CROSSNODE_MACOS_BROWSER_CACHE)
    : path.join(sourceRoot, '.crossnode/release-cache', `pw-browsers-${targetArch}`);
  await fs.mkdir(cacheDir, { recursive: true });
  let binary = await findHeadlessShellBinary(cacheDir);
  if (!binary) {
    console.log('Downloading Playwright chromium-headless-shell for macOS ' + targetArch + '...');
    const pwCli = path.join(sourceRoot, 'node_modules/playwright-core/cli.js');
    const pwEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PLAYWRIGHT_BROWSERS_PATH: cacheDir,
    };
    if (targetArch !== process.arch) {
      pwEnv.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = playwrightDarwinHostPlatform(targetArch);
    }
    await run(process.execPath, [pwCli, 'install', 'chromium-headless-shell'], sourceRoot, pwEnv);
    binary = await findHeadlessShellBinary(cacheDir);
  }
  if (!binary) throw new Error('Playwright chromium-headless-shell binary not found in ' + cacheDir);
  const browserSourceDir = path.dirname(binary);
  const browserTargetDir = path.join(runtime, 'dist/native/browser');
  await copyTreeDereference(browserSourceDir, browserTargetDir, (rel) => !/\.(?:ts|tsx|map)$/i.test(rel));
  const stagedBinary = path.join(browserTargetDir, 'chrome-headless-shell');
  await fs.chmod(stagedBinary, 0o755);
  console.log('Staged bundled macOS chromium-headless-shell into dist/native/browser/');
  return true;
}
async function dependencyInventory(runtime: string) {
  const lock = JSON.parse(await fs.readFile(path.join(runtime, 'package-lock.json'), 'utf8'));
  const inventory: Array<{ name: string; version: string; location: string; license: string; notices: string[] }> = [];
  for (const [location, metadata] of Object.entries(lock.packages) as [string, any][]) {
    if (!location || metadata.dev) continue;
    const directory = path.join(runtime, location);
    const pkg = await fs.readFile(path.join(directory, 'package.json'), 'utf8').then(JSON.parse, () => null);
    if (!pkg) continue; // Foreign-platform optional packages are absent by design.
    const notices = (await fs.readdir(directory)).filter(name => /^(?:licen[cs]e|copying|notice|copyright|readme)(?:[.-]|$)/i.test(name));
    inventory.push({ name: pkg.name, version: pkg.version, location, license: typeof pkg.license === 'string' ? pkg.license : 'See package notices', notices });
  }
  await fs.writeFile(path.join(runtime, 'licenses', 'npm-inventory.json'), JSON.stringify(inventory, null, 2));
}
async function nativeNotices(runtime: string, target = installedRuntimeTarget()) {
  const localCargo = path.join(sourceRoot, '.crossnode/toolchains/cargo/bin/cargo.exe');
  const local = await fs.access(localCargo).then(() => true, () => false);
  const env = { ...process.env, ...(local ? { CARGO_HOME: path.join(sourceRoot, '.crossnode/toolchains/cargo'),
    RUSTUP_HOME: path.join(sourceRoot, '.crossnode/toolchains/rustup') } : {}) };
  const inventory = new Map<string, { name: string; version: string; license: string | null; notices: string[] }>();
  for (const crate of target.crates) {
    const manifest = path.join(sourceRoot, 'native', crate, 'Cargo.toml');
    const result = await promisify(execFile)(local ? localCargo : 'cargo', ['metadata', '--locked',
      '--format-version', '1', '--filter-platform', target.triple, '--manifest-path', manifest],
      { cwd: sourceRoot, env, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    for (const pkg of JSON.parse(result.stdout).packages) {
      const id = pkg.name + '-' + pkg.version;
      if (inventory.has(id)) continue;
      const directory = path.dirname(pkg.manifest_path);
      const notices: string[] = [];
      const candidates = new Set<string>([...(await fs.readdir(directory)).filter(name => /^(?:licen[cs]e|copying|notice|copyright)(?:[.-]|$)/i.test(name)),
        ...(pkg.license_file ? [pkg.license_file] : [])]);
      for (const name of candidates) {
        const file = path.resolve(directory, name);
        if (!file.startsWith(directory + path.sep) || !(await fs.stat(file)).isFile()) continue;
        const relative = 'cargo/' + id + '/' + path.basename(name);
        await fs.mkdir(path.join(runtime, 'licenses/cargo', id), { recursive: true });
        await fs.copyFile(file, path.join(runtime, 'licenses', relative));
        notices.push(relative);
      }
      inventory.set(id, { name: pkg.name, version: pkg.version, license: pkg.license ?? null, notices });
    }
    await fs.mkdir(path.join(runtime, 'licenses/cargo-locks'), { recursive: true });
    await fs.copyFile(path.join(sourceRoot, 'native', crate, 'Cargo.lock'), path.join(runtime, 'licenses/cargo-locks', crate + '.lock'));
  }
  await fs.writeFile(path.join(runtime, 'licenses/cargo-inventory.json'), JSON.stringify([...inventory.values()], null, 2));
}
export interface ProtectedBuildOptions {
  protected?: boolean;
  keyOut?: string;
  masterKeyHex?: string;
  buildId?: string;
  betaExpires?: string;
  betaWatermark?: string;
  betaLicensePubkey?: string;
  betaActivationUrl?: string;
  requireBetaLicense?: boolean;
  skipLauncherBuild?: boolean;
}

const PROTECTED_BYTECODE_ENTRIES: ReadonlyArray<{
  entry: string;
  packPath: string;
  domain: EntryDomain;
  virtualName: string;
}> = [
  { entry: 'scripts/workbench.ts', packPath: 'native/workbench-host.jsc', domain: 'host', virtualName: 'workbench-host.cjs' },
  { entry: 'scripts/connection-service.ts', packPath: 'native/connection-service.jsc', domain: 'workers', virtualName: 'connection-service.cjs' },
  { entry: 'packages/connection-service/src/worker.ts', packPath: 'native/connection-worker.jsc', domain: 'workers', virtualName: 'connection-worker.cjs' },
  { entry: 'packages/p0-host/src/documents-worker.ts', packPath: 'native/documents-worker.jsc', domain: 'workers', virtualName: 'documents-worker.cjs' },
  { entry: 'packages/extensions/src/mcp-stdio-relay.mjs', packPath: 'native/mcp-stdio-relay.jsc', domain: 'workers', virtualName: 'mcp-stdio-relay.cjs' },
  { entry: 'packages/mcp-bridge/src/main.ts', packPath: 'native/crossnode-mcp.jsc', domain: 'runners', virtualName: 'crossnode-mcp.cjs' },
  { entry: 'packages/agent-host/src/session-runner.ts', packPath: 'native/crossnode-session.jsc', domain: 'runners', virtualName: 'crossnode-session.cjs' },
  { entry: 'packages/agent-host/src/codex-runner.ts', packPath: 'native/crossnode-codex-session.jsc', domain: 'runners', virtualName: 'crossnode-codex-session.cjs' },
  { entry: 'packages/agent-host/src/dsh-runner.ts', packPath: 'native/crossnode-dsh-session.jsc', domain: 'runners', virtualName: 'crossnode-dsh-session.cjs' },
  { entry: 'packages/agent-host/src/persistent-runner.ts', packPath: 'native/crossnode-persistent-session.jsc', domain: 'runners', virtualName: 'crossnode-persistent-session.cjs' },
  { entry: 'packages/agent-host/src/agent-test-runner.ts', packPath: 'native/crossnode-agent-test.jsc', domain: 'runners', virtualName: 'crossnode-agent-test.cjs' },
  { entry: 'packages/agent-host/src/claude-fork-runner.ts', packPath: 'native/crossnode-claude-fork.jsc', domain: 'runners', virtualName: 'crossnode-claude-fork.cjs' },
  { entry: 'packages/agent-host/src/claude-metadata-runner.ts', packPath: 'native/crossnode-claude-metadata.jsc', domain: 'runners', virtualName: 'crossnode-claude-metadata.cjs' },
];

export function formatPackKeyFile(keys: Record<string, Buffer>): string {
  return (
    Object.entries(keys)
      .map(([name, buf]) => `${name}=${buf.toString('hex')}`)
      .join('\n') + '\n'
  );
}

export function parseBetaExpiryMs(iso?: string): number {
  if (!iso?.trim()) return 0;
  const parsed = Date.parse(iso.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error('Invalid --beta-expires timestamp: ' + iso);
  }
  return parsed;
}

async function buildProtectedLauncherBinary(
  runtime: string,
  keys: { index: Buffer; workers: Buffer; runners: Buffer },
  betaExpiresMs: number,
  stagingDir: string,
) {
  const localCargo = path.join(sourceRoot, '.crossnode/toolchains/cargo/bin/cargo.exe');
  const local = process.platform === 'win32' && (await fs.access(localCargo).then(() => true, () => false));
  const keyFile = path.join(stagingDir, 'launcher-keys.env');
  await fs.writeFile(
    keyFile,
    formatPackKeyFile({ index: keys.index, workers: keys.workers, runners: keys.runners }),
    { mode: 0o600 },
  );
  const cargoTargetDir = path.join(stagingDir, 'launcher-target');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CROSSNODE_PROTECTED: '1',
    CROSSNODE_PACK_KEY_FILE: keyFile,
    CROSSNODE_BETA_EXPIRES_MS: String(betaExpiresMs),
    CARGO_TARGET_DIR: cargoTargetDir,
    ...(local
      ? {
          CARGO_HOME: path.join(sourceRoot, '.crossnode/toolchains/cargo'),
          RUSTUP_HOME: path.join(sourceRoot, '.crossnode/toolchains/rustup'),
        }
      : {}),
  };
  if (process.platform === 'win32' && !env.RUSTFLAGS?.includes('crt-static')) {
    env.RUSTFLAGS = env.RUSTFLAGS?.trim()
      ? `${env.RUSTFLAGS.trim()} -C target-feature=+crt-static`
      : '-C target-feature=+crt-static';
  }
  try {
    await run(
      local ? localCargo : 'cargo',
      [
        'build',
        '--release',
        '--locked',
        '--manifest-path',
        path.join(sourceRoot, 'native/runtime-launcher/Cargo.toml'),
      ],
      sourceRoot,
      env,
    );
  } finally {
    await fs.rm(keyFile, { force: true }).catch(() => {});
  }
  const binaryName = process.platform === 'win32' ? 'crossnode-launch.exe' : 'crossnode-launch';
  const built = path.join(cargoTargetDir, 'release', binaryName);
  const dest = path.join(runtime, 'dist/native', binaryName);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(built, dest);
  if (process.platform !== 'win32') await fs.chmod(dest, 0o755);
}

async function collectDirectoryEntries(
  dir: string,
  packPrefix: string,
  domain: EntryDomain | ((relative: string) => EntryDomain),
  accept: (relative: string) => boolean,
  relative = '',
  out: PackInputEntry[] = [],
): Promise<PackInputEntry[]> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (!accept(rel)) continue;
    if (entry.isSymbolicLink()) throw new Error('Protected pack inputs cannot contain symlinks: ' + rel);
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectDirectoryEntries(full, packPrefix, domain, accept, rel, out);
    } else if (entry.isFile()) {
      const bytes = await fs.readFile(full);
      const digest = sha256(bytes);
      out.push({
        path: `${packPrefix}/${rel}`,
        domain: typeof domain === 'function' ? domain(rel) : domain,
        bytes,
        etag: `"${bytes.length.toString(16)}-${digest.slice(0, 12)}"`,
      });
    }
  }
  return out;
}

export function collectProtectedRemoteEntries(directory: string) {
  return collectDirectoryEntries(
    directory,
    'remote',
    (relative) => (relative === DSH_DESKTOP_BUNDLE ? 'runners' : 'host'),
    (relative) => !relative.endsWith('.map'),
  );
}

export async function writeRuntimeManifest(runtime: string, release: Awaited<ReturnType<typeof releaseConfig>>,
  target = installedRuntimeTarget(),
  extra?: { protected?: boolean; build_id?: string; beta?: BetaPackPolicy }) {
  const existing = extra === undefined
    ? await fs.readFile(path.join(runtime, 'runtime-manifest.json'), 'utf8').then(JSON.parse, () => null)
    : null;
  const meta = extra ?? (existing?.protected === true
    ? { protected: true, ...(existing.build_id ? { build_id: existing.build_id } : {}), ...(existing.beta ? { beta: existing.beta } : {}) }
    : undefined);
  const files: Array<{ path: string; bytes: number; sha256: string; mode?: number }> = [];
  const walk = async (directory: string, relative = '') => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const rel = relative ? relative + '/' + entry.name : entry.name;
      if (rel === 'runtime-manifest.json') continue;
      if (entry.isSymbolicLink()) throw new Error('Runtime must not contain symlinks: ' + rel);
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), rel);
      else { const bytes = await fs.readFile(path.join(directory, entry.name)); files.push({ path: rel, bytes: bytes.length, sha256: sha256(bytes),
        ...(target.platform.startsWith('darwin-') ? { mode: (await fs.stat(path.join(directory, entry.name))).mode & 0o777 } : {}) }); }
    }
  };
  await walk(runtime);
  await fs.writeFile(path.join(runtime, 'runtime-manifest.json'), JSON.stringify({ schema_version: 1,
    version: release.version, node_version: release.node_version, platform: target.platform,
    ...(meta?.protected ? { protected: true } : {}),
    ...(meta?.build_id ? { build_id: meta.build_id } : {}),
    ...(meta?.beta ? { beta: meta.beta } : {}),
    files: files.sort((a,b) => a.path.localeCompare(b.path)) }, null, 2));
}
export async function stageRuntimeSources(runtime: string) {
  // Dynamic subprocess imports retain the same relative layout. No test, UI source,
  // personal script, cache or development toolchain is copied into this runtime.
  await copyTree(path.join(sourceRoot, 'packages'), path.join(runtime, 'packages'), rel =>
    !rel.startsWith('workbench/src') && !rel.split('/').some(p => ['node_modules', 'target', 'generated'].includes(p)) &&
    (!path.extname(rel) || ['.ts', '.mjs', '.json'].includes(path.extname(rel))));
  await fs.mkdir(path.join(runtime, 'scripts'), { recursive: true });
  for (const name of ['workbench.ts', 'workbench-storage.ts', 'installed-workbench-storage.ts', 'installed-update-state.ts', 'adopt-workbench.ts', 'fixture.ts', 'connection-service.ts', 'verify-installed-runtime.mjs'])
    await fs.copyFile(path.join(sourceRoot, 'scripts', name), path.join(runtime, 'scripts', name));
  for (const name of ['package.json', 'package-lock.json', 'release.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md'])
    await fs.copyFile(path.join(sourceRoot, name), path.join(runtime, name));
}
export async function stageRuntimeBundles(runtime: string) {
  await buildDesktopHost(path.join(runtime, 'dist/native/workbench-host.mjs'), { installed: true });
  for (const [entry, name] of [['scripts/connection-service.ts', 'connection-service'], ['packages/connection-service/src/worker.ts', 'connection-worker']] as const) {
    await buildDesktopHost(path.join(runtime, 'dist/native', name + '.mjs'), { installed: true, entry });
    const wrapper = path.relative(path.dirname(path.join(runtime, entry)), path.join(runtime, 'dist/native', name + '.mjs')).split(path.sep).join('/');
    await fs.writeFile(path.join(runtime, entry), `// Packaged entry; Node 24 executes this bridge.\nimport ${JSON.stringify(wrapper.startsWith('.') ? wrapper : './' + wrapper)};\n`);
  }
}
/** Refresh only a task-owned staging runtime after integration, never a user installation. */
export async function refreshInstalledRuntime(runtime: string) {
  runtime = await fs.realpath(path.resolve(runtime));
  const allowed = [path.join(sourceRoot, '.scratch') + path.sep, path.join(sourceRoot, '.crossnode/installer-builds') + path.sep];
  if (!allowed.some(base => runtime.startsWith(base))) throw new Error('Refresh requires a task-owned staging directory.');
  const manifest = JSON.parse(await fs.readFile(path.join(runtime, 'runtime-manifest.json'), 'utf8'));
  if (manifest.schema_version !== 1) throw new Error('Unknown staging runtime.');
  if (manifest.platform !== installedRuntimeTarget().platform) throw new Error('Refresh on the runtime target platform and architecture.');
  if (!(await fs.readFile(path.join(runtime, 'package-lock.json'))).equals(await fs.readFile(path.join(sourceRoot, 'package-lock.json'))))
    throw new Error('Dependency lock changed; build a new installed runtime.');
  await stageRuntimeSources(runtime);
  await stageRuntimeBundles(runtime);
  await nativeNotices(runtime);
  await writeRuntimeManifest(runtime, await releaseConfig());
  return runtime;
}
/** Builds a separate, immutable staged runtime; never overwrites the running development dist. */
export async function buildInstalledRuntime(
  output: string,
  options: ({ useBuild?: string; installDependencies?: boolean; arch?: string } & ProtectedBuildOptions) = {},
) {
  const targetArch = options.arch?.trim() || process.arch;
  if (targetArch !== process.arch && process.platform !== 'darwin') {
    throw new Error('Cross-architecture runtime builds are only supported on macOS.');
  }
  const target = installedRuntimeTarget(process.platform, targetArch);
  const release = await releaseConfig();
  const runtime = path.resolve(output);
  if (await fs.lstat(runtime).then(() => true, () => false)) throw new Error('Choose a new runtime output directory: ' + runtime);
  await fs.mkdir(path.join(runtime, 'licenses'), { recursive: true });
  const isProtected = options.protected === true || process.env.CROSSNODE_PROTECTED === '1';

  if (isProtected) {
    if (targetArch !== process.arch) {
      throw new Error('Protected runtime builds compile V8 bytecode via bundled Node and require matching host architecture.');
    }
    const masterKey = options.masterKeyHex
      ? Buffer.from(options.masterKeyHex.trim(), 'hex')
      : randomBytes(32);
    if (masterKey.length !== 32) throw new Error('Protected master key must be 32 bytes (64 hex chars).');
    const salt = randomBytes(32);
    const derivedKeys = deriveDomainKeys(masterKey, salt);
    const buildId =
      options.buildId?.trim() ||
      `beta-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(4).toString('hex')}`;
    const betaExpiresMs = parseBetaExpiryMs(options.betaExpires);
    const activationUrl = options.betaActivationUrl?.trim();
    if (activationUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(activationUrl);
      } catch {
        throw new Error('Invalid --beta-activation-url: ' + activationUrl);
      }
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        throw new Error('--beta-activation-url must use http:// or https://.');
      }
      if (!options.betaLicensePubkey?.trim()) {
        throw new Error('--beta-activation-url requires --beta-license-pubkey so activation responses are cryptographically verified.');
      }
    }
    const requireLicense = Boolean(options.requireBetaLicense || activationUrl);
    const betaPolicy: BetaPackPolicy = {
      channel: 'beta',
      build_id: buildId,
      ...(options.betaExpires?.trim() ? { expires_at: options.betaExpires.trim() } : {}),
      ...(options.betaWatermark?.trim() ? { watermark: options.betaWatermark.trim() } : {}),
      ...(options.betaLicensePubkey?.trim() ? { license_pubkey: options.betaLicensePubkey.trim() } : {}),
      ...(activationUrl ? { activation_url: activationUrl.replace(/\/+$/, '') } : {}),
      ...(requireLicense ? { require_license: true } : {}),
    };

    const stagingWork = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-protected-build-'));
    try {
      const nativeEnv = { ...process.env, CROSSNODE_BUILD_OUTPUT: path.join(runtime, 'dist') };
      const stagedDist = path.join(stagingWork, 'dist');
      const protectedEnv = {
        ...process.env,
        CROSSNODE_PROTECTED: '1',
        CROSSNODE_WORKBENCH_SOURCEMAP: '0',
        CROSSNODE_BUILD_OUTPUT: stagedDist,
      };
      if (options.useBuild) {
        await copyWorkbenchBuild(path.join(options.useBuild, 'workbench'), path.join(stagedDist, 'workbench'));
        await copyTree(path.join(options.useBuild, 'remote'), path.join(stagedDist, 'remote'), (rel) => !rel.endsWith('.map'));
        await fs.mkdir(path.join(runtime, 'dist/native'), { recursive: true });
        for (const name of [...target.helpers, 'crossnode-terminal.json'])
          await fs.copyFile(path.join(options.useBuild, 'native', name), path.join(runtime, 'dist/native', name));
        const terminal = JSON.parse(await fs.readFile(path.join(runtime, 'dist/native/crossnode-terminal.json'), 'utf8'));
        if (!(process.platform === 'win32' ? /^crossnode-terminal-[a-f0-9]{16}\.exe$/ : /^crossnode-terminal-[a-f0-9]{16}$/).test(terminal.file))
          throw new Error('Invalid terminal build manifest.');
        await fs.copyFile(path.join(options.useBuild, 'native', terminal.file), path.join(runtime, 'dist/native', terminal.file));
      } else {
        await run(process.execPath, [path.join(sourceRoot, 'scripts/build-native.ts')], sourceRoot, nativeEnv);
        await run(process.execPath, [path.join(sourceRoot, 'scripts/build-remote.ts')], sourceRoot, protectedEnv);
        await run(process.execPath, [path.join(sourceRoot, 'scripts/build-workbench.ts')], sourceRoot, protectedEnv);
      }

      // Stage only minimal runtime files + verify script (ZERO .ts source files or MIT LICENSE).
      await fs.mkdir(path.join(runtime, 'scripts'), { recursive: true });
      await fs.copyFile(
        path.join(sourceRoot, 'scripts/verify-installed-runtime.mjs'),
        path.join(runtime, 'scripts/verify-installed-runtime.mjs'),
      );
      await fs.copyFile(path.join(sourceRoot, 'release.json'), path.join(runtime, 'release.json'));
      await fs.copyFile(path.join(sourceRoot, 'THIRD_PARTY_NOTICES.md'), path.join(runtime, 'THIRD_PARTY_NOTICES.md'));
      await fs.writeFile(
        path.join(runtime, 'CLOSED_BETA_NOTICE.txt'),
        `Crossnode Closed Beta (${release.version}, build ${buildId})\n` +
          `This closed-beta package is proprietary and confidential.\n` +
          `Redistribution, reverse engineering, or extraction of bundled code or assets is prohibited.\n` +
          `Third-party open-source component notices are provided in THIRD_PARTY_NOTICES.md and licenses/.\n`,
        'utf8',
      );

      // Install production npm dependencies using temporary package manifests, then sanitize package.json.
      if (options.installDependencies !== false) {
        await fs.copyFile(path.join(sourceRoot, 'package.json'), path.join(runtime, 'package.json'));
        await fs.copyFile(path.join(sourceRoot, 'package-lock.json'), path.join(runtime, 'package-lock.json'));
        const npmArgs = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
        if (process.platform === 'darwin') npmArgs.push('--no-bin-links');
        if (process.platform === 'win32' || process.env.npm_execpath) {
          const npm = process.env.npm_execpath ?? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
          await run(process.execPath, [npm, ...npmArgs], runtime);
        } else await run('npm', npmArgs, runtime);
        await dependencyInventory(runtime);
        await fs.rm(path.join(runtime, 'package-lock.json'), { force: true });
      }
      await fs.writeFile(
        path.join(runtime, 'package.json'),
        JSON.stringify({ name: 'crossnode-workstation', version: release.version, private: true, type: 'module' }, null, 2) + '\n',
        'utf8',
      );

      const node = await stageNode(runtime, release.node_version);
      const stagedNodeBin = path.join(runtime, target.node);
      const bundledBrowser = options.installDependencies !== false ? await stageDarwinBrowser(runtime) : false;

      // Build native crossnode-launch binary containing ONLY index/workers/runners sealed keys.
      if (!options.skipLauncherBuild) {
        await buildProtectedLauncherBinary(runtime, derivedKeys, betaExpiresMs, stagingWork);
      }

      // Compile all local backend/worker/runner entrypoints into V8 bytecode using the exact staged Node binary.
      console.log(`Compiling ${PROTECTED_BYTECODE_ENTRIES.length} protected V8 bytecode modules...`);
      const packEntries: PackInputEntry[] = [];
      const concurrency = 4;
      for (let i = 0; i < PROTECTED_BYTECODE_ENTRIES.length; i += concurrency) {
        const batch = PROTECTED_BYTECODE_ENTRIES.slice(i, i + concurrency);
        const compiled = await Promise.all(
          batch.map(async (item) => {
            const artifact = await compileProtectedEntryBytecode({
              entry: item.entry,
              nodeExecutable: stagedNodeBin,
              virtualName: item.virtualName,
            });
            return {
              path: item.packPath,
              domain: item.domain,
              bytes: artifact.bytecode,
              source_len: artifact.sourceLength,
            } satisfies PackInputEntry;
          }),
        );
        packEntries.push(...compiled);
      }

      // Collect obfuscated workbench assets and remote bundles.
      await collectDirectoryEntries(
        path.join(stagedDist, 'workbench'),
        'workbench',
        'assets',
        (rel) => !rel.endsWith('.map') && rel !== 'build-manifest.json',
        '',
        packEntries,
      );
      packEntries.push(...(await collectProtectedRemoteEntries(path.join(stagedDist, 'remote'))));

      // Build encrypted CNPK v1 binary archive (runtime/app.cnpack).
      console.log(`Encrypting ${packEntries.length} protected entries into app.cnpack...`);
      const packed = await buildProtectedPack(path.join(runtime, 'app.cnpack'), {
        masterKey,
        salt,
        version: release.version,
        nodeVersion: release.node_version,
        platform: target.platform,
        buildId,
        beta: betaPolicy,
        entries: packEntries,
      });

      // Emit compact, minified, zero-secret CJS bootloader.
      const bootMin = await esbuildTransform(generateProtectedBootLoaderSource(), {
        loader: 'js',
        minify: true,
        charset: 'ascii',
        legalComments: 'none',
        target: 'node24',
      });
      await fs.mkdir(path.join(runtime, 'dist/native'), { recursive: true });
      await fs.writeFile(path.join(runtime, 'dist/native/cn-boot.cjs'), bootMin.code, 'utf8');

      // Optional media tools (same explicit distributor opt-in as standard build).
      for (const name of ['FFMPEG', 'FFPROBE']) {
        const input = process.env['CROSSNODE_RELEASE_' + name + '_PATH'];
        if (!input) continue;
        const notice = process.env['CROSSNODE_RELEASE_' + name + '_NOTICE'];
        if (!notice || !path.isAbsolute(input) || !path.isAbsolute(notice))
          throw new Error(name + ' redistribution needs explicit absolute binary and NOTICE paths.');
        await fs.mkdir(path.join(runtime, 'dist/native/media-tools'), { recursive: true });
        await fs.copyFile(input, path.join(runtime, 'dist/native/media-tools', name.toLowerCase() + (process.platform === 'win32' ? '.exe' : '')));
        if (process.platform !== 'win32') await fs.chmod(path.join(runtime, 'dist/native/media-tools', name.toLowerCase()), 0o755);
        await fs.copyFile(notice, path.join(runtime, 'licenses', name + '-NOTICE.txt'));
      }
      await nativeNotices(runtime);
      await fs.writeFile(
        path.join(runtime, 'licenses', 'runtime-components.json'),
        JSON.stringify(
          {
            node,
            protected: true,
            build_id: buildId,
            pack_entries: packed.entryCount,
            pack_bytes: packed.totalBytes,
            external: ['User-installed Agent CLIs', 'Git/OpenSSH where used', process.platform === 'darwin' ? (bundledBrowser ? 'Bundled chromium-headless-shell (with Chrome/Edge/Arc/Brave fallback)' : 'Google Chrome or Microsoft Edge for embedded browser') : 'Microsoft Edge/WebView2'],
            bundled_browser: bundledBrowser,
            ffmpeg: !!process.env.CROSSNODE_RELEASE_FFMPEG_PATH,
            ffprobe: !!process.env.CROSSNODE_RELEASE_FFPROBE_PATH,
          },
          null,
          2,
        ),
      );

      await writeRuntimeManifest(runtime, release, target, {
        protected: true,
        build_id: buildId,
        beta: betaPolicy,
      });

      if (options.keyOut) {
        const keyOutPath = path.resolve(options.keyOut);
        if (keyOutPath.startsWith(runtime + path.sep) || keyOutPath === runtime) {
          throw new Error('Protected build key file must never be written inside the runtime directory.');
        }
        await fs.mkdir(path.dirname(keyOutPath), { recursive: true });
        await fs.writeFile(
          keyOutPath,
          formatPackKeyFile({
            index: derivedKeys.index,
            assets: derivedKeys.assets,
            host: derivedKeys.host,
            workers: derivedKeys.workers,
            runners: derivedKeys.runners,
          }),
          { mode: 0o600 },
        );
      }

      masterKey.fill(0);
      for (const k of Object.values(derivedKeys)) k.fill(0);
      return runtime;
    } finally {
      await fs.rm(stagingWork, { recursive: true, force: true }).catch(() => {});
    }
  }

  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
    CROSSNODE_BUILD_OUTPUT: path.join(runtime, 'dist'),
    CROSSNODE_TARGET_ARCH: targetArch,
    ...(process.platform === 'darwin' ? { MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET ?? '13.5' } : {}),
  };
  if (options.useBuild) {
    await copyWorkbenchBuild(path.join(options.useBuild, 'workbench'), path.join(runtime, 'dist/workbench'));
    await copyTree(path.join(options.useBuild, 'remote'), path.join(runtime, 'dist/remote'), rel => !rel.endsWith('.map'));
    await fs.mkdir(path.join(runtime, 'dist/native'), { recursive: true });
    for (const name of [...target.helpers, 'crossnode-terminal.json'])
      await fs.copyFile(path.join(options.useBuild, 'native', name), path.join(runtime, 'dist/native', name));
    const terminal = JSON.parse(await fs.readFile(path.join(runtime, 'dist/native/crossnode-terminal.json'), 'utf8'));
    if (!(process.platform === 'win32' ? /^crossnode-terminal-[a-f0-9]{16}\.exe$/ : /^crossnode-terminal-[a-f0-9]{16}$/).test(terminal.file)) throw new Error('Invalid terminal build manifest.');
    await fs.copyFile(path.join(options.useBuild, 'native', terminal.file), path.join(runtime, 'dist/native', terminal.file));
  } else {
    for (const script of ['build-native.ts', 'build-remote.ts', 'build-workbench.ts'])
      await run(process.execPath, [path.join(sourceRoot, 'scripts', script)], sourceRoot, buildEnv);
  }
  await stageRuntimeSources(runtime);
  // Install only the lockfile's production dependency closure; do not copy local node_modules.
  if (options.installDependencies !== false) {
    const npmArgs = installedRuntimeNpmArgs(process.platform, targetArch, process.arch);
    const npmEnv: NodeJS.ProcessEnv =
      process.platform === 'darwin' && targetArch !== process.arch
        ? { ...process.env, npm_config_cpu: targetArch, npm_config_os: 'darwin' }
        : process.env;
    if (process.platform === 'win32' || process.env.npm_execpath) {
      const npm = process.env.npm_execpath ?? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
      await run(process.execPath, [npm, ...npmArgs], runtime, npmEnv);
    } else await run('npm', npmArgs, runtime, npmEnv);
    if (process.platform === 'darwin') {
      const otherArch = targetArch === 'arm64' ? 'x64' : 'arm64';
      for (const prefix of ['@napi-rs/canvas-darwin-', '@anthropic-ai/claude-agent-sdk-darwin-']) {
        const expectedDir = path.join(runtime, 'node_modules', prefix + targetArch);
        const foreignDir = path.join(runtime, 'node_modules', prefix + otherArch);
        if (!(await fs.stat(expectedDir).then((s) => s.isDirectory(), () => false))) {
          throw new Error('Expected target-architecture npm dependency missing: ' + prefix + targetArch);
        }
        if (await fs.stat(foreignDir).then(() => true, () => false)) {
          throw new Error('Foreign-architecture npm dependency unexpectedly installed: ' + prefix + otherArch);
        }
      }
    }
    await dependencyInventory(runtime);
  }
  const node = await stageNode(runtime, release.node_version, targetArch);
  const bundledBrowser = options.installDependencies !== false ? await stageDarwinBrowser(runtime, targetArch) : false;
  await stageRuntimeBundles(runtime);
  // Media is optional and only copied when the distributor supplies explicit files and notices.
  for (const name of ['FFMPEG', 'FFPROBE']) {
    const input = process.env['CROSSNODE_RELEASE_' + name + '_PATH'];
    if (!input) continue;
    const notice = process.env['CROSSNODE_RELEASE_' + name + '_NOTICE'];
    if (!notice || !path.isAbsolute(input) || !path.isAbsolute(notice)) throw new Error(name + ' redistribution needs explicit absolute binary and NOTICE paths.');
    await fs.mkdir(path.join(runtime, 'dist/native/media-tools'), { recursive: true });
    await fs.copyFile(input, path.join(runtime, 'dist/native/media-tools', name.toLowerCase() + (process.platform === 'win32' ? '.exe' : '')));
    if (process.platform !== 'win32') await fs.chmod(path.join(runtime, 'dist/native/media-tools', name.toLowerCase()), 0o755);
    await fs.copyFile(notice, path.join(runtime, 'licenses', name + '-NOTICE.txt'));
  }
  await nativeNotices(runtime, target);
  await fs.writeFile(path.join(runtime, 'licenses', 'runtime-components.json'), JSON.stringify({ node,
    external: ['User-installed Agent CLIs', 'Git/OpenSSH where used', process.platform === 'darwin' ? (bundledBrowser ? 'Bundled chromium-headless-shell (with Chrome/Edge/Arc/Brave fallback)' : 'Google Chrome or Microsoft Edge for embedded browser') : 'Microsoft Edge/WebView2'],
    bundled_browser: bundledBrowser,
    ffmpeg: !!process.env.CROSSNODE_RELEASE_FFMPEG_PATH, ffprobe: !!process.env.CROSSNODE_RELEASE_FFPROBE_PATH }, null, 2));
  await writeRuntimeManifest(runtime, release, target);
  return runtime;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  const output = arg('--out') ?? path.join(sourceRoot, 'dist/installed/runtime');
  console.log(process.argv.includes('--refresh')
    ? await refreshInstalledRuntime(output)
    : await buildInstalledRuntime(output, {
        useBuild: arg('--use-build'),
        arch: arg('--arch'),
        protected: process.argv.includes('--protected') || process.env.CROSSNODE_PROTECTED === '1',
        keyOut: arg('--key-out'),
        buildId: arg('--build-id'),
        betaExpires: arg('--beta-expires'),
        betaWatermark: arg('--beta-watermark'),
        betaLicensePubkey: arg('--beta-license-pubkey'),
        betaActivationUrl: arg('--beta-activation-url'),
        requireBetaLicense: process.argv.includes('--require-beta-license'),
      }));
}
