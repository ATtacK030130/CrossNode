import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { parseWindowsInspection, windowsInspectionCommand } from '../packages/coordinator/src/node-onboarding.ts';
import { inspectionScript, parseRemoteInspection } from '../packages/coordinator/src/onboarding-remote.ts';

test('Windows inspection preserves Unicode and spaces and rejects shell shims', () => {
  const result = parseWindowsInspection(JSON.stringify({ platform: 'Windows', architecture: 'AMD64', user: 'Alice',
    home: 'C:/Users/测试 User', executables: { node: 'C:/Program Files/nodejs/node.exe',
      claude: 'C:/Users/测试 User/AppData/Roaming/npm/claude.cmd', codex: 'C:/Tools/codex.exe',
      mcode: 'D:/MiniMaxCLI/mcode.cmd', zcode: 'D:/zcode/zcode.cmd' } }));
  assert.equal(result.home, 'C:/Users/测试 User');
  assert.equal(result.executables.node, 'C:/Program Files/nodejs/node.exe');
  assert.equal(result.executables.codex, 'C:/Tools/codex.exe');
  assert.equal(result.executables.mcode, 'D:/MiniMaxCLI/mcode.cmd');
  assert.equal(result.executables.zcode, 'D:/zcode/zcode.cmd');
  assert.equal(result.executables.claude, undefined);
});

test('POSIX onboarding inspection probes mcode and zcode including macOS Homebrew, ~/.minimax-code, and ~/.zcode paths', () => {
  assert.match(inspectionScript, /\bmcode\b/);
  assert.match(inspectionScript, /\bzcode\b/);
  assert.match(inspectionScript, /\/opt\/homebrew\/bin/);
  assert.match(inspectionScript, /\.minimax-code\/bin/);
  assert.match(inspectionScript, /\.zcode\/runtime\/bin/);
  const macInfo = parseRemoteInspection(
    'platform\tDarwin\narchitecture\tarm64\nuser\tdev\nhome\t/Users/dev\nexecutable:node\t/opt/homebrew/bin/node\nexecutable:mcode\t/opt/homebrew/bin/mcode\nexecutable:zcode\t/opt/homebrew/bin/zcode\n',
  );
  assert.equal(macInfo.executables.mcode, '/opt/homebrew/bin/mcode');
  assert.equal(macInfo.executables.zcode, '/opt/homebrew/bin/zcode');
  const linuxInfo = parseRemoteInspection(
    'platform\tLinux\narchitecture\tx86_64\nuser\tdev\nhome\t/home/dev\nexecutable:mcode\t/home/dev/.minimax-code/bin/mcode\nexecutable:zcode\t/home/dev/.zcode/runtime/bin/zcode.mjs\n',
  );
  assert.equal(linuxInfo.executables.mcode, '/home/dev/.minimax-code/bin/mcode');
  assert.equal(linuxInfo.executables.zcode, '/home/dev/.zcode/runtime/bin/zcode.mjs');
});

test('Windows inspection rejects unsafe or nonabsolute home paths', () => {
  for (const home of ['C:/Users/../System32', 'C:/Users/name.', 'relative', '/tmp/home', 'C:/Users/evil\nname'])
    assert.throws(() => parseWindowsInspection(JSON.stringify({ platform: 'Windows', user: 'alice', home, executables: {} })));
  assert.throws(() => parseWindowsInspection('{bad'));
});

test('Windows inspection command runs through both standard Windows SSH shells', { skip: process.platform !== 'win32', timeout: 20000 }, () => {
  const command = windowsInspectionCommand();
  for (const [shell, args] of [
    ['cmd.exe', ['/d', '/s', '/c', command]],
    ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command]],
  ] as const) {
    const result = parseWindowsInspection(execFileSync(shell, [...args], { encoding: 'utf8', windowsHide: true }));
    assert.equal(result.platform, 'Windows');
    assert.ok(result.home.startsWith(process.env.SystemDrive ?? 'C:'));
  }
});
