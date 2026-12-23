import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import {
  buildLinuxBwrapArgs,
  buildMacosSeatbeltProfile,
  buildSandboxErrorHint,
  sandboxModeForGrant,
} from '../packages/p0-host/src/sandbox.ts';

const win = { skip: process.platform !== 'win32', timeout: 30000 };

async function startLoopbackServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('LOOPBACK_OK');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    url: `http://127.0.0.1:${addr.port}/ping`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('Cross-platform sandbox policy mapping, macOS Seatbelt profile, Linux bwrap args and hints', () => {
  // Windows ask/auto default to host_contained; Linux/macOS ask/auto default to workspace_sandbox.
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant('auto', undefined, false, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'linux'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('auto', undefined, false, 'darwin'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('ask', undefined, true, 'win32'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('full_access'), 'host_contained');
  assert.equal(sandboxModeForGrant(undefined), 'host_contained');
  assert.equal(sandboxModeForGrant('full_access', 'strict_offline'), 'strict_offline');
  assert.equal(sandboxModeForGrant('ask', 'workspace_sandbox', false, 'win32'), 'workspace_sandbox');

  const macWorkspace = buildMacosSeatbeltProfile(
    'workspace_sandbox',
    ['/Users/dev/project', '/tmp/crossnode-sbx'],
    '/Users/dev/Library/Application Support/Crossnode',
    '/Users/dev',
  );
  assert.match(macWorkspace, /\(allow signal \(target same-sandbox\)\)/);
  assert.doesNotMatch(macWorkspace, /\(allow signal \(target self\)\)/);
  assert.match(macWorkspace, /\(deny file-read\* \(subpath "\/Users\/dev\/\.ssh"\)\)/);
  assert.match(macWorkspace, /\(deny file-read\* \(subpath "\/Users\/dev\/\.aws"\)\)/);
  assert.match(macWorkspace, /\(deny file-read\* \(subpath "\/Users\/dev\/Library\/Keychains"\)\)/);
  assert.match(
    macWorkspace,
    /\(deny file-read\* \(subpath "\/Users\/dev\/Library\/Application Support\/Crossnode"\)\)/,
  );
  assert.match(macWorkspace, /\(allow file-write\* \(subpath "\/Users\/dev\/project"\)\)/);
  assert.match(macWorkspace, /\(allow network\*\)/);

  const macOffline = buildMacosSeatbeltProfile(
    'strict_offline',
    ['/Users/dev/project', '/tmp/crossnode-sbx'],
    '/Users/dev/state',
    '/Users/dev',
  );
  assert.doesNotMatch(macOffline, /\(allow network\*\)/);

  const bwrapWorkspace = buildLinuxBwrapArgs(
    'workspace_sandbox',
    ['/srv/project', '/tmp/sbx-tmp'],
    '/tmp/sbx-tmp',
    '/var/lib/crossnode',
    '/srv/project',
    '/usr/bin/node',
    ['-v'],
    '/home/dev',
  );
  assert.ok(bwrapWorkspace.includes('--die-with-parent'));
  assert.ok(bwrapWorkspace.includes('--ro-bind'));
  assert.ok(!bwrapWorkspace.includes('--unshare-net'));

  const bwrapOffline = buildLinuxBwrapArgs(
    'strict_offline',
    ['/srv/project', '/tmp/sbx-tmp'],
    '/tmp/sbx-tmp',
    '/var/lib/crossnode',
    '/srv/project',
    '/usr/bin/node',
    ['-v'],
    '/home/dev',
  );
  assert.ok(bwrapOffline.includes('--unshare-net'));

  const hint = buildSandboxErrorHint(
    {
      sandbox_mode: 'workspace_sandbox',
      sandbox_backend: 'windows-restricted-token',
      native_sandbox: true,
      sandbox_writable_roots: ['D:\\proj'],
      sandbox_degraded_reason: null,
    },
    1,
    'Error: EACCES: permission denied, open C:\\outside.txt',
  );
  assert.ok(
    hint &&
      hint.includes('workspace_sandbox') &&
      hint.includes('Command ran') &&
      hint.includes('项目设置 → 命令执行沙箱 → host_contained'),
  );
  assert.equal(hint.includes('explicit writable path'), false);
  assert.equal(
    buildSandboxErrorHint(
      {
        sandbox_mode: 'workspace_sandbox',
        sandbox_backend: 'windows-restricted-token',
        native_sandbox: true,
        sandbox_writable_roots: ['D:\\proj'],
        sandbox_degraded_reason: null,
      },
      0,
      'EACCES',
    ),
    null,
  );
});

test(
  'Windows workspace_sandbox enforces kernel write boundary while preserving workspace writes, TEMP, NUL, and localhost loopback',
  win,
  async (t) => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-win-sbx-'));
    const fixture = await createFixture(path.join(base, 'fixture'));
    const outsideDir = path.join(base, 'outside');
    const otherWorkspace = path.join(base, 'other-workspace');
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.mkdir(otherWorkspace, { recursive: true });
    const loopback = await startLoopbackServer();

    fixture.config.grants[0].permission_mode = 'auto';
    fixture.config.sandbox_mode = 'workspace_sandbox';
    const host = await Host.open(fixture.config);
    t.after(async () => {
      await host.close();
      await loopback.close();
      await fs.rm(base, { recursive: true, force: true });
    });

    const invoke = async (tool: string, args: Record<string, unknown>) =>
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: unknown;
      };

    // 1. workspace_info reports real native sandbox capability & active mode
    const info = (await invoke('workspace_info', {})).data as {
      native_sandbox: boolean;
      sandbox: { mode: string; backend: string; workspace_sandbox_available: boolean };
    };
    assert.equal(info.native_sandbox, true);
    assert.equal(info.sandbox.mode, 'workspace_sandbox');
    assert.equal(info.sandbox.backend, 'windows-restricted-token');
    assert.equal(info.sandbox.workspace_sandbox_available, true);

    // 2. Allowed inside workspace_sandbox: workspace write, TEMP write, NUL write, localhost HTTP
    const okScript = `
      const fs = require('node:fs');
      const path = require('node:path');
      fs.writeFileSync(path.join(process.cwd(), 'inside-ok.txt'), 'hello-workspace');
      fs.writeFileSync(path.join(process.env.TEMP, 'tmp-ok.txt'), 'hello-temp');
      fs.writeFileSync('NUL', 'discard');
      fetch(${JSON.stringify(loopback.url)})
        .then((r) => r.text())
        .then((txt) => {
          if (txt !== 'LOOPBACK_OK') throw new Error('unexpected:' + txt);
          console.log('SANDBOX_ALLOWED_ALL_OK');
        })
        .catch((err) => { console.error(err); process.exit(2); });
    `;
    const okExec = (
      await invoke('commands_exec', {
        executable: process.execPath,
        args: ['-e', okScript],
        idempotency_key: 'sbx-ws-ok-1',
        wait_ms: 15000,
      })
    ).data as {
      status: string;
      result: {
        exit_code: number;
        native_sandbox: boolean;
        sandbox_mode: string;
        sandbox_backend: string;
      };
    };
    assert.equal(okExec.status, 'succeeded');
    assert.equal(okExec.result.exit_code, 0);
    assert.equal(okExec.result.native_sandbox, true);
    assert.equal(okExec.result.sandbox_mode, 'workspace_sandbox');
    assert.equal(okExec.result.sandbox_backend, 'windows-restricted-token');
    assert.equal(await fs.readFile(path.join(fixture.root, 'inside-ok.txt'), 'utf8'), 'hello-workspace');

    // 3. Denied by Windows kernel: writing outside workspace (sibling dir, other workspace, state_dir)
    for (const [label, targetFile] of [
      ['outside-dir', path.join(outsideDir, 'escape.txt')],
      ['other-workspace', path.join(otherWorkspace, 'cross-project.txt')],
      ['state-dir', path.join(fixture.state, 'tamper.txt')],
    ] as const) {
      const denyExec = (
        await invoke('commands_exec', {
          executable: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(targetFile)}, 'pwned');`],
          idempotency_key: `sbx-ws-deny-${label}`,
          wait_ms: 15000,
        })
      ).data as {
        id: string;
        status: string;
        result: {
          exit_code: number;
          native_sandbox: boolean;
          sandbox_hint?: string;
        };
      };
      assert.equal(denyExec.status, 'failed', `${label} write must fail under workspace_sandbox`);
      assert.notEqual(denyExec.result.exit_code, 0);
      assert.equal(denyExec.result.native_sandbox, true);
      assert.ok(
        denyExec.result.sandbox_hint && denyExec.result.sandbox_hint.includes('workspace_sandbox'),
        `${label} should include self-explaining sandbox_hint`,
      );
      await assert.rejects(fs.stat(targetFile), { code: 'ENOENT' });
    }
  },
);

test(
  'Windows full_access runs in host_contained mode and permits authorized external writes',
  win,
  async (t) => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-win-full-'));
    const fixture = await createFixture(path.join(base, 'fixture'));
    const outsideDir = path.join(base, 'outside');
    await fs.mkdir(outsideDir, { recursive: true });

    fixture.config.grants[0].permission_mode = 'full_access';
    const host = await Host.open(fixture.config);
    t.after(async () => {
      await host.close();
      await fs.rm(base, { recursive: true, force: true });
    });

    const invoke = async (tool: string, args: Record<string, unknown>) =>
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: unknown;
      };

    const info = (await invoke('workspace_info', {})).data as {
      native_sandbox: boolean;
      sandbox: { mode: string; backend: string };
    };
    assert.equal(info.native_sandbox, false);
    assert.equal(info.sandbox.mode, 'host_contained');

    const targetFile = path.join(outsideDir, 'allowed-full.txt');
    const exec = (
      await invoke('commands_exec', {
        executable: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(targetFile)}, 'full-ok');`],
        idempotency_key: 'sbx-full-ok-1',
        wait_ms: 15000,
      })
    ).data as { status: string; result: { native_sandbox: boolean; sandbox_mode: string } };
    assert.equal(exec.status, 'succeeded');
    assert.equal(exec.result.native_sandbox, false);
    assert.equal(exec.result.sandbox_mode, 'host_contained');
    assert.equal(await fs.readFile(targetFile, 'utf8'), 'full-ok');
  },
);

test(
  'Windows strict_offline runs in AppContainer: allows workspace writes, blocks outside reads/writes AND blocks network',
  win,
  async (t) => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-win-offline-'));
    const fixture = await createFixture(path.join(base, 'fixture'));
    const outsideSecret = path.join(base, 'secret.txt');
    await fs.writeFile(outsideSecret, 'TOP_SECRET_VALUE');
    const loopback = await startLoopbackServer();

    fixture.config.grants[0].permission_mode = 'auto';
    fixture.config.sandbox_mode = 'strict_offline';
    const host = await Host.open(fixture.config);
    t.after(async () => {
      await host.close();
      await loopback.close();
      await fs.rm(base, { recursive: true, force: true });
    });

    const invoke = async (tool: string, args: Record<string, unknown>) =>
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: unknown;
      };

    const info = (await invoke('workspace_info', {})).data as {
      native_sandbox: boolean;
      sandbox: { mode: string; backend: string };
    };
    assert.equal(info.native_sandbox, true);
    assert.equal(info.sandbox.mode, 'strict_offline');
    assert.equal(info.sandbox.backend, 'windows-appcontainer');

    // 1. Writing inside workspace succeeds inside AppContainer
    const wsOk = (
      await invoke('commands_exec', {
        executable: process.execPath,
        args: [
          '-e',
          `require('node:fs').writeFileSync(require('node:path').join(process.cwd(), 'ac-ok.txt'), 'ac-data');`,
        ],
        idempotency_key: 'sbx-ac-ws-ok',
        wait_ms: 15000,
      })
    ).data as { status: string; result: { sandbox_backend: string; native_sandbox: boolean } };
    assert.equal(wsOk.status, 'succeeded');
    assert.equal(wsOk.result.native_sandbox, true);
    assert.equal(wsOk.result.sandbox_backend, 'windows-appcontainer');
    assert.equal(await fs.readFile(path.join(fixture.root, 'ac-ok.txt'), 'utf8'), 'ac-data');

    // 2. Reading outside secret file is kernel-blocked inside AppContainer
    const readBlocked = (
      await invoke('commands_exec', {
        executable: process.execPath,
        args: ['-e', `console.log(require('node:fs').readFileSync(${JSON.stringify(outsideSecret)}, 'utf8'));`],
        idempotency_key: 'sbx-ac-read-deny',
        wait_ms: 15000,
      })
    ).data as { status: string };
    assert.equal(readBlocked.status, 'failed');

    // 3. Network connection (even loopback) is kernel-blocked inside AppContainer with 0 capabilities
    const netBlocked = (
      await invoke('commands_exec', {
        executable: process.execPath,
        args: [
          '-e',
          `fetch(${JSON.stringify(loopback.url)}).then(() => process.exit(0)).catch((e) => { console.error(e.code || e.message); process.exit(3); });`,
        ],
        idempotency_key: 'sbx-ac-net-deny',
        wait_ms: 15000,
      })
    ).data as { status: string };
    assert.equal(netBlocked.status, 'failed');
  },
);
