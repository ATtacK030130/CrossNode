import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildBackendCapabilities } from '../packages/coordinator/src/backend-capabilities.ts';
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
});

/** `placeholder` attributes whose value spells out a Windows drive-letter path. */
function hardcodedDrivePlaceholders(source: string): string[] {
  const attributes = source.match(/\bplaceholder=(?:"[^"]*"|\{[^}]*\})/g) ?? [];
  return attributes.filter((attribute) => /(?<![a-zA-Z])[A-Z]:[\\/]/.test(attribute));
}

test('capabilities report the Host OS so a remote browser still shows the right examples', () => {
  assert.equal(buildBackendCapabilities({ dashboardQuotas: false }).platform, process.platform);
});

test('the placeholder scan flags drive-letter placeholders and leaves other Windows paths alone', () => {
  assert.equal(hardcodedDrivePlaceholders(String.raw`<input placeholder="D:\Projects\a" />`).length, 1);
  assert.equal(hardcodedDrivePlaceholders(String.raw`<input placeholder={t('如 C:\\a', 'e.g. C:\\a')} />`).length, 1);
  assert.equal(hardcodedDrivePlaceholders('<input placeholder="C:/Users/me" />').length, 1);
  assert.equal(hardcodedDrivePlaceholders('<input placeholder="https://example.com" />').length, 0);
  assert.equal(hardcodedDrivePlaceholders(String.raw`const isDrive = path === 'C:\\';`).length, 0);
});

test('workbench placeholders do not hardcode Windows drive-letter example paths', () => {
  const offenders = collectTsxFiles(WORKBENCH_SRC).flatMap((file) =>
    hardcodedDrivePlaceholders(fs.readFileSync(file, 'utf8')).map(
      (attribute) => `${path.relative(ROOT, file)}: ${attribute}`,
    ),
  );
  assert.deepEqual(
    offenders,
    [],
    `Found hardcoded Windows paths in workbench TSX:\n${offenders.join('\n')}`,
  );
});
