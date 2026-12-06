import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nodeSchema, nodeRuntimeHash, remoteCommand, windowsPowerShell } from '../packages/coordinator/src/nodes.ts';

const exec = promisify(execFile);
const basic = { id: 'node-a', name: 'node', host: '192.0.2.10', port: 22, username: 'user',
  host_key_sha256: 'SHA256:' + 'A'.repeat(43), remote_root: '/tmp/crossnode', remote_node: '/usr/bin/node' };

test('remote node schema preserves Linux hashes and validates Windows identity and paths', () => {
  const legacy = nodeSchema.parse(basic);
  assert.equal(nodeRuntimeHash(legacy), nodeRuntimeHash(nodeSchema.parse({ ...basic })));
  const windows = nodeSchema.parse({ ...basic, username: 'DOMAIN\\User Name', remote_platform: 'windows',
    remote_root: 'C:/Users/名字 Here/Crossnode', remote_node: 'C:/Program Files/nodejs/node.exe' });
  assert.equal(windows.remote_platform, 'windows');
  assert.equal(nodeSchema.safeParse({ ...basic, remote_root: 'C:/Windows' }).success, false);
  assert.equal(nodeSchema.safeParse({ ...windows, remote_root: 'C:/Users/../Windows' }).success, false);
  assert.equal(nodeSchema.safeParse({ ...windows, execution_user: 'other' }).success, false);
});

test('Windows SSH commands preserve native argument values with cmd and PowerShell default shells', { skip: process.platform !== 'win32' }, async () => {
  const config = nodeSchema.parse({ ...basic, remote_platform: 'windows', remote_root: 'C:/Users/Public/Crossnode',
    remote_node: process.execPath.replaceAll('\\', '/') });
  const values = ['plain', 'with space', '"quoted"', 'slashes\\"quoted', '中文', '', 'end\\', 'space and end\\'];
  const command = remoteCommand(config, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...values]);
  for (const shell of ['cmd', 'powershell']) {
    const result = shell === 'cmd' ? await exec('cmd.exe', ['/d', '/s', '/c', command]) :
      await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]);
    assert.deepEqual(JSON.parse(result.stdout), values, shell);
  }
  const result = await exec('cmd.exe', ['/d', '/s', '/c', windowsPowerShell("[Console]::Out.Write('中文')")]);
  assert.equal(result.stdout, '中文');
});
