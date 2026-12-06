import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nodeSchema, windowsPowerShell } from '../packages/coordinator/src/nodes.ts';
import { windowsSessionDirectoryCommands } from '../packages/coordinator/src/windows-session-directory.ts';

const execute = async (command: string) => {
  const [file, ...args] = command.split(' ');
  assert.equal(file, 'powershell.exe');
  await promisify(execFile)(file, args, { windowsHide: true, timeout: 30000 });
};

test('Windows session directory is created privately and resume requires the original directory',
  { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
    const root = path.join(os.tmpdir(), 'crossnode-session-acl-' + randomUUID()).replaceAll('\\', '/');
    assert.ok(path.basename(root).startsWith('crossnode-session-acl-'));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
    await fs.mkdir(root);
    const encoded = Buffer.from(root).toString('base64');
    await execute(windowsPowerShell(`$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));` +
      `$a=New-Object Security.AccessControl.DirectorySecurity;$a.SetAccessRuleProtection($true,$false);` +
      `$u=[Security.Principal.WindowsIdentity]::GetCurrent().User;` +
      `$i=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit;` +
      `foreach($s in @($u.Value,'S-1-5-18','S-1-5-32-544')){$id=New-Object Security.Principal.SecurityIdentifier($s);` +
      `$e=New-Object Security.AccessControl.FileSystemAccessRule($id,'FullControl',$i,'None','Allow');$a.AddAccessRule($e)};[IO.Directory]::SetAccessControl($p,$a)`));
    const config = nodeSchema.parse({ id: 'fixture', name: 'fixture', host: 'localhost', username: 'fixture',
      host_key_sha256: 'SHA256:' + 'A'.repeat(43), remote_platform: 'windows', remote_root: root,
      remote_node: process.execPath.replaceAll('\\', '/') });
    const directory = root + '/session-test';
    const run = async (mode: 'create' | 'ensure' | 'existing', target = directory) => {
      for (const command of windowsSessionDirectoryCommands(config, target, mode)) await execute(command);
    };
    await assert.rejects(run('existing'));
    await run('create');
    await run('existing');
    await run('ensure');
    await assert.rejects(run('create'));
    assert.throws(() => windowsSessionDirectoryCommands(config, root + '/../escape', 'ensure'));
  });
