import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { releaseConfig, sourceRoot, run } from './build-installed-runtime.ts';

/** Verify the installer payload against the embedded Minisign public key before publishing.
 * Tauri still performs its complete signature verification when applying the update. */
export function verifyUpdaterSignature(bytes: Buffer, publicKey: string, signature: string, version: string) {
  const publicLines = Buffer.from(publicKey.trim(), 'base64').toString('utf8').trim().split(/\r?\n/);
  const signatureLines = Buffer.from(signature.trim(), 'base64').toString('utf8').trim().split(/\r?\n/);
  const key = Buffer.from(publicLines[1] ?? '', 'base64');
  const signed = Buffer.from(signatureLines[1] ?? '', 'base64');
  if (key.length !== 42 || signed.length !== 74 || key.subarray(0, 2).toString() !== 'Ed' ||
    !key.subarray(2, 10).equals(signed.subarray(2, 10))) throw new Error('Updater signing key does not match the embedded public key.');
  const algorithm = signed.subarray(0, 2).toString();
  if (!['Ed', 'ED'].includes(algorithm)) throw new Error('Unsupported updater signature algorithm.');
  const payload = algorithm === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes;
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]);
  const signingKey = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  if (!verify(null, payload, signingKey, signed.subarray(10)))
    throw new Error('Updater installer signature verification failed.');
  if (!signatureLines[2]?.startsWith('trusted comment: ')) throw new Error('Updater trusted comment missing.');
  const comment = signatureLines[2].slice('trusted comment: '.length);
  const globalSignature = Buffer.from(signatureLines[3] ?? '', 'base64');
  if (globalSignature.length !== 64 || !verify(null, Buffer.concat([signed.subarray(10), Buffer.from(comment)]), signingKey, globalSignature))
    throw new Error('Updater trusted comment signature verification failed.');
  const versions = comment.split('\t').filter(field => field.startsWith('version:')).map(field => field.slice('version:'.length));
  if (versions.length !== 1 || versions[0].replace(/^v/, '') !== version.replace(/^v/, ''))
    throw new Error('Updater signed version does not match the release version.');
}

export async function validateReleaseVersions() {
  const release = await releaseConfig();
  const pkg = JSON.parse(await fs.readFile(path.join(sourceRoot, 'package.json'), 'utf8'));
  const lock = JSON.parse(await fs.readFile(path.join(sourceRoot, 'package-lock.json'), 'utf8'));
  const tauri = JSON.parse(await fs.readFile(path.join(sourceRoot, 'native/desktop/tauri.conf.json'), 'utf8'));
  const cargo = await fs.readFile(path.join(sourceRoot, 'native/desktop/Cargo.toml'), 'utf8');
  for (const [name, version] of [['package', pkg.version], ['lock', lock.version], ['lock root', lock.packages[''].version],
    ['tauri', tauri.version], ['Cargo', cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1]]])
    if (version !== release.version) throw new Error(name + ' version must equal release.json (' + release.version + ').');
  return release;
}
export async function validateRuntime(runtime: string) {
  const manifest = JSON.parse(await fs.readFile(path.join(runtime, 'runtime-manifest.json'), 'utf8'));
  const darwin = ['darwin-aarch64', 'darwin-x86_64'].includes(manifest.platform);
  if (manifest.schema_version !== 1 || !(darwin || manifest.platform === 'windows-x86_64') || !Array.isArray(manifest.files)) throw new Error('Unsupported runtime manifest.');
  const declared = new Set<string>();
  for (const entry of manifest.files) {
    if (!entry.path || /[\\\x00-\x1f:*?"<>|]/.test(entry.path) || path.posix.isAbsolute(entry.path) || path.win32.isAbsolute(entry.path) || entry.path.split('/').some((p: string) => !p || p === '..' || p === '.'))
      throw new Error('Invalid manifest path.');
    if (declared.has(entry.path)) throw new Error('Duplicate manifest entry.');
    declared.add(entry.path);
    const bytes = await fs.readFile(path.join(runtime, entry.path));
    if (bytes.length !== entry.bytes || createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
      throw new Error('Runtime integrity mismatch: ' + entry.path);
    if (darwin && (!Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777 ||
      process.platform !== 'win32' && ((await fs.stat(path.join(runtime, entry.path))).mode & 0o777) !== entry.mode))
      throw new Error('Runtime file mode mismatch: ' + entry.path);
  }
  const walk = async (directory: string, relative = '') => {
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      const rel = relative ? relative + '/' + item.name : item.name;
      if (item.isSymbolicLink()) throw new Error('Linked runtime input: ' + rel);
      if (item.isDirectory()) await walk(path.join(directory, item.name), rel);
      else if (rel !== 'runtime-manifest.json' && !declared.has(rel)) throw new Error('Unmanifested runtime input: ' + rel);
    }
  };
  await walk(runtime);
  const isProtected = manifest.protected === true;
  const requiredEntries = isProtected
    ? [
        darwin ? 'node' : 'node.exe',
        'app.cnpack',
        'dist/native/cn-boot.cjs',
        darwin ? 'dist/native/crossnode-launch' : 'dist/native/crossnode-launch.exe',
        ...(darwin ? [] : ['dist/native/crossnode-executor.exe', 'dist/native/crossnode-syshelper.exe', 'dist/native/crossnode-agent-process.exe', 'dist/native/crossnode-credentials.exe', 'dist/native/crossnode-file-picker.exe']),
        'dist/native/crossnode-terminal.json',
        'scripts/verify-installed-runtime.mjs',
        'CLOSED_BETA_NOTICE.txt',
        'THIRD_PARTY_NOTICES.md',
        'licenses/Node-LICENSE.txt',
        'licenses/npm-inventory.json',
        'licenses/cargo-inventory.json',
      ]
    : [
        darwin ? 'node' : 'node.exe',
        'dist/native/workbench-host.mjs',
        'dist/native/connection-service.mjs',
        'dist/native/connection-worker.mjs',
        ...(darwin ? [] : ['dist/native/crossnode-executor.exe', 'dist/native/crossnode-syshelper.exe', 'dist/native/crossnode-agent-process.exe', 'dist/native/crossnode-credentials.exe', 'dist/native/crossnode-file-picker.exe']),
        'dist/native/crossnode-terminal.json',
        'dist/remote/manifest.json',
        'dist/remote/crossnode-control-service.mjs',
        'dist/workbench/index.html',
        'scripts/connection-service.ts',
        'scripts/installed-workbench-storage.ts',
        'scripts/installed-update-state.ts',
        'scripts/adopt-workbench.ts',
        'scripts/verify-installed-runtime.mjs',
        'packages/connection-service/src/worker.ts',
        'licenses/Node-LICENSE.txt',
        'licenses/npm-inventory.json',
        'licenses/cargo-inventory.json',
      ];
  for (const name of requiredEntries)
    if (!declared.has(name)) throw new Error('Missing installed runtime component: ' + name);
  if (isProtected) {
    const packHandle = await fs.open(path.join(runtime, 'app.cnpack'), 'r');
    try {
      const magic = Buffer.alloc(8);
      await packHandle.read(magic, 0, 8, 0);
      if (!magic.equals(Buffer.from([0x43, 0x4e, 0x50, 0x4b, 0x00, 0x01, 0x00, 0x00])))
        throw new Error('Protected archive header magic mismatch.');
    } finally {
      await packHandle.close();
    }
    for (const filePath of declared) {
      if (filePath.startsWith('node_modules/')) continue;
      if (
        filePath.startsWith('packages/') ||
        filePath.startsWith('dist/workbench/') ||
        filePath.startsWith('dist/remote/') ||
        filePath === 'LICENSE' ||
        filePath === 'dist/native/workbench-host.mjs' ||
        filePath === 'dist/native/connection-service.mjs' ||
        filePath === 'dist/native/connection-worker.mjs' ||
        /\.(?:ts|tsx|map)$/i.test(filePath)
      ) {
        throw new Error('Protected runtime must not expose plaintext artifact: ' + filePath);
      }
    }
    const bootContent = await fs.readFile(path.join(runtime, 'dist/native/cn-boot.cjs'), 'utf8');
    for (const spelling of [sourceRoot, sourceRoot.replaceAll('\\', '/'), pathToFileURL(sourceRoot).href])
      if (bootContent.toLowerCase().includes(spelling.toLowerCase())) throw new Error('Build-machine path in cn-boot.cjs');
  }
  const terminal = JSON.parse(await fs.readFile(path.join(runtime, 'dist/native/crossnode-terminal.json'), 'utf8'));
  if (!(darwin ? /^crossnode-terminal-[a-f0-9]{16}$/ : /^crossnode-terminal-[a-f0-9]{16}\.exe$/).test(terminal.file) || !declared.has('dist/native/' + terminal.file))
    throw new Error('Missing terminal executable.');
  const terminalHash = createHash('sha256').update(await fs.readFile(path.join(runtime, 'dist/native', terminal.file))).digest('hex');
  if (terminalHash !== terminal.sha256 || !terminal.file.includes(terminalHash.slice(0, 16))) throw new Error('Terminal manifest does not match the helper.');
  if (darwin) for (const executable of ['node', 'dist/native/' + terminal.file, ...(isProtected ? ['dist/native/crossnode-launch'] : [])]) {
    const entry = manifest.files.find((file: { path: string }) => file.path === executable);
    if (!(entry?.mode & 0o111)) throw new Error('Runtime executable permissions missing: ' + executable);
  }
  if (!isProtected) {
    for (const name of ['workbench-host', 'connection-service', 'connection-worker']) {
      const content = await fs.readFile(path.join(runtime, 'dist/native', name + '.mjs'), 'utf8');
      for (const spelling of [sourceRoot, sourceRoot.replaceAll('\\', '/'), pathToFileURL(sourceRoot).href])
        if (content.toLowerCase().includes(spelling.toLowerCase())) throw new Error('Build-machine path in installed bundle: ' + name);
    }
  }
  return { version: manifest.version, files: declared.size, node_version: manifest.node_version, protected: isProtected };
}
/** No project/app data is opened: prove paths resolve from the relocated runtime and its bundled Node. */
export async function smokeRuntime(runtime: string) {
  const manifest = JSON.parse(await fs.readFile(path.join(runtime, 'runtime-manifest.json'), 'utf8'));
  const darwin = manifest.platform.startsWith('darwin-');
  const node = path.join(runtime, darwin ? 'node' : 'node.exe');
  if (manifest.protected === true) {
    const check = `import fs from 'node:fs';
      const manifest=JSON.parse(fs.readFileSync('runtime-manifest.json','utf8'));
      if(process.versions.node!==manifest.node_version)throw Error('Bundled Node version mismatch');
      for(const name of ['zod','ssh2','playwright-core','@modelcontextprotocol/sdk/types.js'])await import(name);
      console.log('CROSSNODE_PROTECTED_RUNTIME_SMOKE_OK');`;
    await run(node, ['--input-type=module', '-e', check], runtime,
      { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' });
    const launcher = path.join(runtime, 'dist/native', darwin ? 'crossnode-launch' : 'crossnode-launch.exe');
    await run(launcher, ['connection-service', 'help'], runtime,
      { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' });
    return;
  }
  const check = `import fs from 'node:fs'; import path from 'node:path'; import {pathToFileURL} from 'node:url';
    const root=process.cwd(); const manifest=JSON.parse(fs.readFileSync('runtime-manifest.json','utf8'));
    if(process.versions.node!==manifest.node_version)throw Error('Bundled Node version mismatch');
    if(manifest.platform==='windows-x86_64') {
      const {windowsExecutorPath}=await import(pathToFileURL(path.join(root,'packages/p0-host/src/windows-executor.ts')).href);
      if(windowsExecutorPath!==path.join(root,'dist/native/crossnode-executor.exe'))throw Error('Executor path not relocated');
      const {windowsCredentialHelperPath}=await import(pathToFileURL(path.join(root,'packages/connection-service/src/credential-vault.ts')).href);
      if(windowsCredentialHelperPath!==path.join(root,'dist/native/crossnode-credentials.exe'))throw Error('Credential helper path not relocated');
    }
    for(const name of ['zod','ssh2','playwright-core','@modelcontextprotocol/sdk/types.js'])await import(name);
    console.log('CROSSNODE_INSTALLED_RUNTIME_SMOKE_OK');`;
  await run(node, ['--input-type=module', '-e', check], runtime,
    { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' });
  await run(node, ['scripts/connection-service.ts', 'help'], runtime,
    { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' });
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const release = await validateReleaseVersions();
  const i = process.argv.indexOf('--runtime');
  if (i >= 0) {
    const runtime = path.resolve(process.argv[i + 1]);
    console.log(JSON.stringify(await validateRuntime(runtime)));
    if (process.argv.includes('--smoke')) await smokeRuntime(runtime);
  } else console.log(JSON.stringify({ version: release.version, consistent: true }));
}
