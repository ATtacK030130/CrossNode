import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { frontendRemoteOptions, interactiveClaudeScript } from '../scripts/frontend-connection.ts';

const explicit = ['--host', 'example.invalid', '--user', 'builder', '--remote-root', '/srv/crossnode', '--remote-claude', '/opt/bin/claude'];
test('frontend connections require explicit host, account and remote paths; local checks remain independent', () => {
  assert.throws(() => frontendRemoteOptions([]), /Pass explicit/);
  assert.throws(() => frontendRemoteOptions(['--plan']), /Pass explicit/);
  assert.equal(frontendRemoteOptions(['--check']).localOnly, true);
  assert.equal(frontendRemoteOptions(['--prepare']).localOnly, true);
  const options = frontendRemoteOptions([...explicit, '--port', '2222', '--remote-node', '/opt/bin/node']);
  assert.equal(options.host, 'example.invalid');
  assert.equal(options.username, 'builder');
  assert.equal(options.execution_user, 'builder');
  assert.equal(options.port, 2222);
  assert.equal(options.remote_node, '/opt/bin/node');
  assert.equal(options.settings, undefined);
  assert.throws(() => frontendRemoteOptions(['--host']), /requires a value/);
  assert.throws(() => frontendRemoteOptions([...explicit, '--port', '70000']));
  assert.throws(() => frontendRemoteOptions([...explicit, '--claude-settings', '/srv/../secret']));
});

test('launcher uses only explicitly selected Claude settings and Node paths', () => {
  const ordinary = interactiveClaudeScript('/srv/project', '/opt/bin/claude');
  assert.doesNotMatch(ordinary, /--settings|\/home\/dev|remote-console/);
  const configured = interactiveClaudeScript('/srv/project', '/opt/bin/claude', false, false,
    { node: '/opt/bin/node', settings: '/srv/settings.json' });
  assert.match(configured, /'--settings' '\/srv\/settings.json'/);
  assert.match(configured, /'\/opt\/bin\/node' '\/srv\/project\/probe-frontend-mcp.mjs'/);
});

test('launcher rejects omitted destination before connecting, and --check needs no user SSH directory',
  { timeout: 30000, skip: process.platform !== 'win32' }, async () => {
    await assert.rejects(promisify(execFile)(process.execPath, ['scripts/connect-frontend.ts', '--plan']),
      (error: any) => error.stderr.includes('Pass explicit --host'));
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-frontend-local-check-'));
    try {
      const result = await promisify(execFile)(process.execPath, ['scripts/connect-frontend.ts', '--check'], {
        env: { ...process.env, LOCALAPPDATA: directory, USERPROFILE: directory, HOME: directory },
        windowsHide: true, timeout: 25000,
      });
      assert.match(result.stdout, /No SSH key lookup, connection or model call/);
      await assert.rejects(fs.access(path.join(directory, '.ssh')));
    } finally {
      assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-frontend-local-check-'));
      await fs.rm(directory, { recursive: true });
    }
  });
