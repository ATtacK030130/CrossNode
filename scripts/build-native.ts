import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildTerminalHost } from './build-terminal.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
if (process.platform === 'darwin' || process.platform === 'linux') {
  // POSIX platforms use process groups and a native Rust PTY helper.
  if (!process.argv.includes('--file-picker-only') && !process.argv.includes('--credentials-only')) await buildTerminalHost();
} else if (process.platform !== 'win32') {
  console.log('Windows native helper build skipped on this platform.');
} else {
  const toolRoot = path.join(root, '.crossnode', 'toolchains');
  const localCargo = path.join(toolRoot, 'cargo', 'bin', 'cargo.exe');
  const hasLocal = await fs.access(localCargo).then(
    () => true,
    () => false,
  );
  const env = { ...process.env };
  const crtStatic = '-C target-feature=+crt-static';
  if (!env.RUSTFLAGS?.includes('crt-static')) {
    env.RUSTFLAGS = env.RUSTFLAGS?.trim() ? `${env.RUSTFLAGS.trim()} ${crtStatic}` : crtStatic;
  }
  if (hasLocal) {
    env.CARGO_HOME = path.join(toolRoot, 'cargo');
    env.RUSTUP_HOME = path.join(toolRoot, 'rustup');
  }
  for (const [crate, binary] of [
    ['windows-executor', 'crossnode-executor.exe'],
    ['windows-executor', 'crossnode-syshelper.exe'],
    ['windows-executor', 'crossnode-agent-process.exe'],
    ['windows-executor', 'crossnode-credentials.exe'],
    ['file-picker', 'crossnode-file-picker.exe'],
  ]) {
    if (process.argv.includes('--file-picker-only') && crate !== 'file-picker') continue;
    if (process.argv.includes('--credentials-only') && binary !== 'crossnode-credentials.exe') continue;
    if (process.argv.includes('--agent-process-only') && binary !== 'crossnode-agent-process.exe') continue;
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        hasLocal ? localCargo : 'cargo',
        ['build', '--release', '--locked', '--bin', path.basename(binary, '.exe'), '--manifest-path', `native/${crate}/Cargo.toml`],
        { cwd: root, env, stdio: 'inherit', windowsHide: true },
      );
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (code !== 0)
      throw new Error('Windows native helper build failed. Install Rust MSVC and C++ Build Tools.');
    await fs.mkdir(path.join(process.env.CROSSNODE_BUILD_OUTPUT ?? path.join(root, 'dist'), 'native'), { recursive: true });
    const source = path.join(root, 'native', crate, 'target', 'release', binary);
    const target = path.join(process.env.CROSSNODE_BUILD_OUTPUT ?? path.join(root, 'dist'), 'native', binary);
    const same = await fs.readFile(target).then(
      async (bytes) => bytes.equals(await fs.readFile(source)),
      () => false,
    );
    // Identical builds do not replace an executable held open by a running Host.
    const nativeDir = path.dirname(target);
    for (const stale of await fs.readdir(nativeDir).catch(() => [] as string[])) {
      if (stale === binary + '.previous' || stale.startsWith(binary + '.old-')) {
        await fs.unlink(path.join(nativeDir, stale)).catch(() => {});
      }
    }
    if (!same) {
      try {
        await fs.copyFile(source, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw error;
        await fs.rename(target, `${target}.old-${randomUUID().slice(0, 8)}`);
        await fs.copyFile(source, target);
      }
    }
    console.log('Built dist/native/' + binary);
  }
  if (!process.argv.includes('--file-picker-only') && !process.argv.includes('--credentials-only') && !process.argv.includes('--agent-process-only')) await buildTerminalHost();
}
