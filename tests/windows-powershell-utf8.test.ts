import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);

test('Windows PowerShell process/boot queries explicitly force UTF-8 console output encoding', async () => {
  const files = [
    'packages/coordinator/src/conversation-runtimes.ts',
    'packages/coordinator/src/cns-bundle-lifecycle.ts',
    'packages/coordinator/src/local-preview-owner.ts',
    'packages/agent-host/src/runtime-lease.ts',
    'packages/coordinator/src/local-fonts.ts',
  ];
  for (const rel of files) {
    const source = await fs.readFile(path.resolve(rel), 'utf8');
    assert.match(
      source,
      /\[Console\]::OutputEncoding=\[Text\.UTF8Encoding\]::new\(\$false\)/,
      `${rel} must set UTF-8 console output encoding before emitting process/system paths`,
    );
  }
});

test(
  'PowerShell JSON output with CJK executable paths survives UTF-8 decoding under Windows console codepages',
  { skip: process.platform !== 'win32' },
  async () => {
    const samplePath = 'C:\\Users\\测试用户\\开发目录\\node.exe';
    const { stdout } = await execute(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding; @{executable=$env:CROSSNODE_UTF8_TEST_PATH}|ConvertTo-Json -Compress",
      ],
      {
        windowsHide: true,
        timeout: 10000,
        encoding: 'utf8',
        env: { ...process.env, CROSSNODE_UTF8_TEST_PATH: samplePath },
      },
    );
    const parsed = JSON.parse(stdout.trim()) as { executable: string };
    assert.equal(parsed.executable, samplePath);
  },
);

test(
  'Windows local font discovery returns CJK family names without U+FFFD replacement characters',
  { skip: process.platform !== 'win32' },
  async () => {
    const { createLocalFontDiscovery } = await import('../packages/coordinator/src/local-fonts.ts');
    const result = await createLocalFontDiscovery({ platform: 'win32' }).list();
    assert.equal(result.source, 'windows');
    assert.ok(result.fonts.length > 0);
    const broken = result.fonts.filter((name) => name.includes('�'));
    assert.deepEqual(broken, [], 'font names must decode as UTF-8 under any console codepage');
  },
);
