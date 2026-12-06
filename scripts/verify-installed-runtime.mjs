// Installer-only read-only verification. No imports outside the bundled Node runtime.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

try {
  const root = await fs.realpath(fileURLToPath(new URL('../', import.meta.url)));
  const expected = process.argv[2];
  if (!expected) throw new Error('Expected release version is required.');
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('Unsupported installed platform.');
  const darwin = process.platform === 'darwin';
  const desktopVersion = darwin
    ? execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-',
      path.resolve(root, '../../Info.plist')], { encoding: 'utf8', timeout: 15000, maxBuffer: 4096 }).trim()
    : execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command',
        `[Diagnostics.FileVersionInfo]::GetVersionInfo('${path.join(path.dirname(root), 'crossnode-desktop.exe').replaceAll("'", "''")}').ProductVersion`],
      { windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 4096 }).trim();
  if (desktopVersion !== expected) throw new Error('Installed desktop executable version mismatch.');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'runtime-manifest.json'), 'utf8'));
  const platform = darwin ? process.arch === 'arm64' ? 'darwin-aarch64' : 'darwin-x86_64' : 'windows-x86_64';
  if (manifest.schema_version !== 1 || manifest.version !== expected || manifest.platform !== platform ||
      manifest.node_version !== process.versions.node || !Array.isArray(manifest.files)) throw new Error('Runtime version mismatch.');
  const names = new Set();
  for (const entry of manifest.files) {
    if (typeof entry.path !== 'string' || /[\\\x00-\x1f:*?"<>|]/.test(entry.path) || path.posix.isAbsolute(entry.path) ||
        entry.path.split('/').some(part => !part || part === '.' || part === '..') || names.has(entry.path)) throw new Error('Invalid runtime manifest.');
    names.add(entry.path);
    const filename = path.join(root, entry.path);
    if (!(await fs.realpath(filename)).startsWith(root + path.sep)) throw new Error('Runtime path changed.');
    const bytes = await fs.readFile(filename);
    if (bytes.length !== entry.bytes || createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
      throw new Error('Runtime file verification failed: ' + entry.path);
    if (darwin && (entry.mode !== ((await fs.stat(filename)).mode & 0o777))) throw new Error('Runtime mode verification failed: ' + entry.path);
  }
  const isProtected = manifest.protected === true;
  const requiredFiles = isProtected
    ? [
        darwin ? 'node' : 'node.exe',
        'app.cnpack',
        'dist/native/cn-boot.cjs',
        darwin ? 'dist/native/crossnode-launch' : 'dist/native/crossnode-launch.exe',
        ...(darwin ? [] : ['dist/native/crossnode-executor.exe', 'dist/native/crossnode-syshelper.exe', 'dist/native/crossnode-agent-process.exe', 'dist/native/crossnode-credentials.exe', 'dist/native/crossnode-file-picker.exe']),
        'dist/native/crossnode-terminal.json',
      ]
    : [
        darwin ? 'node' : 'node.exe',
        'dist/native/workbench-host.mjs',
        'dist/native/connection-service.mjs',
        'dist/native/connection-worker.mjs',
        ...(darwin ? [] : ['dist/native/crossnode-executor.exe', 'dist/native/crossnode-syshelper.exe', 'dist/native/crossnode-agent-process.exe', 'dist/native/crossnode-credentials.exe', 'dist/native/crossnode-file-picker.exe']),
        'dist/native/crossnode-terminal.json',
        'dist/workbench/index.html',
        'dist/remote/manifest.json',
        'dist/remote/crossnode-control-service.mjs',
      ];
  for (const required of requiredFiles)
    if (!names.has(required)) throw new Error('Runtime component missing: ' + required);
  if (isProtected) {
    const magic = (await fs.readFile(path.join(root, 'app.cnpack'))).subarray(0, 8);
    if (!magic.equals(Buffer.from([0x43, 0x4e, 0x50, 0x4b, 0x00, 0x01, 0x00, 0x00])))
      throw new Error('Protected runtime archive header is invalid.');
    for (const filePath of names) {
      if (filePath.startsWith('node_modules/')) continue;
      if (
        filePath.startsWith('packages/') ||
        filePath.startsWith('dist/workbench/') ||
        filePath.startsWith('dist/remote/') ||
        /\.(?:ts|tsx|map)$/i.test(filePath)
      ) {
        throw new Error('Protected runtime contains forbidden plaintext artifact: ' + filePath);
      }
    }
  }
  if (darwin) {
    const terminal = JSON.parse(await fs.readFile(path.join(root, 'dist/native/crossnode-terminal.json'), 'utf8'));
    if (!/^crossnode-terminal-[a-f0-9]{16}$/.test(terminal.file) || !names.has('dist/native/' + terminal.file))
      throw new Error('Runtime terminal helper missing.');
    const execFiles = ['node', 'dist/native/' + terminal.file, ...(isProtected ? ['dist/native/crossnode-launch'] : [])];
    for (const file of execFiles)
      if (!((await fs.stat(path.join(root, file))).mode & 0o111)) throw new Error('Runtime executable permissions missing: ' + file);
  }
  console.log('CROSSNODE_INSTALL_VERIFIED');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Installed runtime verification failed.');
  process.exitCode = 1;
}
