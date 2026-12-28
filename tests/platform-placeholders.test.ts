import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  detectBrowserPlatform,
  examplePaths,
  normalizePlatform,
  resolvePlatform,
} from '../packages/workbench/src/lib-platform-paths.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const WORKBENCH_SRC = path.join(ROOT, 'packages/workbench/src');

function collectTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsxFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

test('platform normalization and browser detection handle darwin, win32, and linux', () => {
  assert.equal(normalizePlatform('darwin'), 'darwin');
  assert.equal(normalizePlatform('macOS'), 'darwin');
  assert.equal(normalizePlatform('win32'), 'win32');
  assert.equal(normalizePlatform('windows'), 'win32');
  assert.equal(normalizePlatform('linux'), 'linux');
  assert.equal(normalizePlatform(''), null);

  assert.equal(detectBrowserPlatform({ platform: 'MacIntel', userAgent: '' }), 'darwin');
  assert.equal(detectBrowserPlatform({ platform: 'Win32', userAgent: '' }), 'win32');
  assert.equal(detectBrowserPlatform({ platform: 'Linux x86_64', userAgent: '' }), 'linux');

  assert.equal(resolvePlatform('win32', { platform: 'MacIntel' }), 'win32');
  assert.equal(resolvePlatform(null, { platform: 'MacIntel' }), 'darwin');
});

test('examplePaths returns OS-appropriate example paths for macOS, Linux, and Windows', () => {
  const mac = examplePaths('darwin');
  assert.match(mac.projectFolder, /^\/Users\//);
  assert.match(mac.sshPrivateKey, /^\/Users\/.*\/\.ssh\/id_ed25519$/);
  assert.match(mac.restoreFolder, /^\/Users\//);
  assert.match(mac.worktreeFolder, /^\/Users\//);
  assert.match(mac.agentInstallDir, /^\/Users\//);
  assert.match(mac.claudeExecutable, /^\//);

  const linux = examplePaths('linux');
  assert.match(linux.projectFolder, /^\/home\//);
  assert.match(linux.sshPrivateKey, /^\/home\/.*\/\.ssh\/id_ed25519$/);
  assert.match(linux.restoreFolder, /^\/home\//);
  assert.match(linux.worktreeFolder, /^\/home\//);
  assert.match(linux.agentInstallDir, /^\/home\//);
  assert.match(linux.claudeExecutable, /^\//);

  const win = examplePaths('win32');
  assert.match(win.projectFolder, /^[A-Z]:\\/);
  assert.match(win.sshPrivateKey, /^C:\\Users\\.*\\\.ssh\\id_ed25519$/);
  assert.match(win.restoreFolder, /^[A-Z]:\\/);
  assert.match(win.worktreeFolder, /^[A-Z]:\\/);
  assert.match(win.agentInstallDir, /^[A-Z]:\\/);
  assert.match(win.claudeExecutable, /^[A-Z]:\\.*\.exe$/);
  assert.match(win.tlsCertFile, /^[A-Z]:\\/);
  assert.match(win.tlsKeyFile, /^[A-Z]:\\/);
});

test('workbench TSX components do not hardcode Windows drive-letter example paths', () => {
  const offenders: string[] = [];
  for (const file of collectTsxFiles(WORKBENCH_SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/(?:^|[^a-zA-Z])[A-Z]:\\|(?:^|[^a-zA-Z])[A-Z]:\/Users\//.test(line)) {
        offenders.push(`${path.relative(ROOT, file)}:${idx + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(
    offenders,
    [],
    `Found hardcoded Windows paths in workbench TSX:\n${offenders.join('\n')}`,
  );
});
