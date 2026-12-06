import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { localFilePickerCommand, localFilePickerPath } from '../packages/coordinator/src/file-picker.ts';

test('macOS file/folder chooser uses fixed native chooser script and validated kind argv', () => {
  for (const kind of ['agent', 'script', 'configuration', 'directory'] as const) {
    const command = localFilePickerCommand(kind, 'darwin');
    assert.equal(command.executable, '/usr/bin/osascript');
    assert.equal(command.args.length, 3);
    assert.equal(command.args[0], '-e');
    assert.equal(command.args[2], kind);
    assert.match(command.args[1], /choose folder/);
    assert.match(command.args[1], /choose file/);
    assert.match(command.args[1], /errorNumber is -128/);
    assert.doesNotMatch(command.args[1], /do shell script|tell application "System Events"/);
  }
  assert.throws(() => localFilePickerCommand('agent; do shell script "unsafe"' as any, 'darwin'));
  assert.throws(() => localFilePickerCommand('directory', 'linux'), { code: 'UNSUPPORTED' });
});

test('native picker decodes cancellation and paths without stripping file-name whitespace', () => {
  assert.equal(localFilePickerPath('\n', 'darwin'), null);
  assert.equal(localFilePickerPath('', 'win32'), null);
  assert.equal(localFilePickerPath('/Users/test/Folder with spaces /\n', 'darwin'), '/Users/test/Folder with spaces /');
  assert.equal(localFilePickerPath('/Users/test/name \n', 'darwin'), '/Users/test/name ');
  assert.equal(localFilePickerPath('C:\\Agent\\claude.exe', 'win32'), 'C:\\Agent\\claude.exe');
  for (const value of ['relative/path\n', '/tmp/invalid\0name\n', '/tmp/' + 'x'.repeat(32768)])
    assert.throws(() => localFilePickerPath(value, 'darwin'), /FILE_PICKER_FAILED/);
});

test('macOS system AppleScript compiler accepts the native chooser without opening a dialog',
  { skip: process.platform !== 'darwin', timeout: 20000 }, async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-picker-compile-'));
    try {
      const command = localFilePickerCommand('directory', 'darwin');
      await promisify(execFile)('/usr/bin/osacompile', ['-o', path.join(directory, 'picker.scpt'), '-e', command.args[1]], { timeout: 15000 });
      assert.ok((await fs.stat(path.join(directory, 'picker.scpt'))).size > 0);
    } finally {
      const real = await fs.realpath(directory);
      assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(real).startsWith('crossnode-picker-compile-'));
      await fs.rm(real, { recursive: true });
    }
  });
