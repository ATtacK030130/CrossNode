import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './build-icon.ts';
import { buildDesktopHost } from './desktop-host-build.ts';
const root = fileURLToPath(new URL('..', import.meta.url));
if (process.platform !== 'win32' && process.platform !== 'darwin' && process.platform !== 'linux')
  throw new Error('Desktop development shell targets Windows, macOS, and Linux.');
await buildDesktopHost();
const toolRoot = path.join(root, '.crossnode', 'toolchains');
const localCargo = path.join(toolRoot, 'cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
const local = await fs.access(localCargo).then(
  () => true,
  () => false,
);
const env = { ...process.env, CROSSNODE_NODE: process.execPath };
if (local)
  Object.assign(env, {
    RUSTUP_HOME: path.join(toolRoot, 'rustup'),
    CARGO_HOME: path.join(toolRoot, 'cargo'),
  });
await new Promise<void>((resolve, reject) => {
  const child = spawn(
    local ? localCargo : 'cargo',
    ['build', '--release', '--locked', '--manifest-path', 'native/desktop/Cargo.toml'],
    { cwd: root, env, windowsHide: true, stdio: 'inherit' },
  );
  child.once('error', reject);
  child.once('close', (code) =>
    code === 0 ? resolve() : reject(new Error('Desktop build failed.')),
  );
});
await fs.mkdir(path.join(root, 'dist', 'native'), { recursive: true });
const binary = process.platform === 'win32' ? 'crossnode-desktop.exe' : 'crossnode-desktop';
const destination = path.join(root, 'dist', 'native', binary);
const pending = path.join(root, 'dist', 'native', process.platform === 'win32' ? 'crossnode-desktop.pending.exe' : 'crossnode-desktop.pending');
const staging = pending + '.' + process.pid + '.tmp';
const targetDir = path.resolve(root, process.env.CARGO_TARGET_DIR || 'native/desktop/target');
await fs.copyFile(path.join(targetDir, 'release', binary), staging);
if (process.platform !== 'win32') await fs.chmod(staging, 0o755);
let staged = false;
try {
  // A complete binary replaces the old one atomically when no window holds it open.
  await fs.rename(staging, destination);
} catch (error) {
  if (!['EACCES', 'EPERM', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  // Do not stop an open app or overwrite its executable. The normal launcher applies this on next start.
  await fs.rename(staging, pending);
  staged = true;
}
if (staged) {
  console.log('Built desktop update; close Crossnode and reopen its shortcut to apply it.');
} else {
  await fs.unlink(pending).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  console.log('Built dist/native/' + binary + ' (development shell; local Node and source required)');
}
