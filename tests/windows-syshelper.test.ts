import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  hasWindowsSysHelper,
  sysHelperAclCheckSync,
  sysHelperBootInfo,
  sysHelperEnsurePrivateDirSync,
  sysHelperFixedDrives,
  sysHelperPreviewListeners,
  sysHelperProcessIdentitySync,
} from '../packages/platform/src/windows-syshelper.ts';
import { collectNodeTelemetry } from '../packages/agent-host/src/node-telemetry.ts';
import {
  windowsCurrentProcessIdentity,
  windowsEnsurePrivateDirectory,
  windowsPrivateAclCheck,
  windowsPrivateAclCheckMany,
  windowsProcessAlive,
} from '../packages/agent-host/src/windows-control-platform.ts';

const win = { skip: process.platform !== 'win32', timeout: 20000 };

test('Windows native syshelper provides deterministic boot-info and fixed-drives without PowerShell', win, async () => {
  assert.equal(hasWindowsSysHelper(), true);
  const b1 = await sysHelperBootInfo();
  const b2 = await sysHelperBootInfo();
  assert.equal(b1.boot, b2.boot, 'Kernel BootTime must be identical across calls');
  assert.equal(b1.machine, b2.machine);
  assert.match(b1.boot, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/);
  assert.match(b1.machine, /^[a-f0-9-]{16,80}$/i);
  assert.ok(Array.isArray(b1.drives) && b1.drives.length > 0);

  const drives = await sysHelperFixedDrives();
  assert.ok(drives.length > 0);
  assert.ok(drives.every((d) => /^[A-Z]:$/.test(d.DeviceID) && d.Size > 0));

  const telemetry = await collectNodeTelemetry(120);
  assert.ok(telemetry.disks.length > 0);
  assert.ok(telemetry.disks.some((d) => d.status === 'available' && (d.total_bytes ?? 0) > 0));
});

test('Windows native syshelper detects live loopback TCP listener PID and process tree', win, async (t) => {
  const server = http.createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  const obs = await sysHelperPreviewListeners(addr.port);
  assert.ok(
    obs.listeners.some((l) => l.pid === process.pid && l.address === '127.0.0.1'),
    'Expected current process to appear as 127.0.0.1 listener on ephemeral port',
  );
  assert.ok(
    obs.processes.some((p) => p.pid === process.pid && Number.isFinite(Date.parse(p.created_at))),
    'Expected current process in ToolHelp process snapshot with valid creation timestamp',
  );
});

test('Windows native syshelper verifies process identity, liveness, private dir ACLs and rejects reparse points', win, async (t) => {
  const selfId = sysHelperProcessIdentitySync(process.pid);
  assert.equal(selfId.alive, true);
  assert.equal(selfId.pid, process.pid);
  assert.match(selfId.user_sid ?? '', /^S-1-5-/);
  assert.match(selfId.start_ticks ?? '', /^\d+$/);

  const current = windowsCurrentProcessIdentity();
  assert.equal(current.user_sid, selfId.user_sid);
  assert.equal(current.start_ticks, selfId.start_ticks);
  assert.equal(windowsProcessAlive({ pid: process.pid, ...current }), true);
  assert.equal(windowsProcessAlive({ pid: process.pid, user_sid: current.user_sid, start_ticks: '1' }), false);

  const dead = sysHelperProcessIdentitySync(999_999_999);
  assert.equal(dead.alive, false);

  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-syshelper-acl-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const privDir = path.join(base, 'private-zone');
  assert.equal(sysHelperEnsurePrivateDirSync(privDir), true);
  assert.equal(windowsEnsurePrivateDirectory(privDir), true);
  assert.equal(sysHelperAclCheckSync([privDir]), true);
  assert.equal(windowsPrivateAclCheck(privDir), true);

  const childFile = path.join(privDir, 'secret.json');
  await fs.writeFile(childFile, '{"ok":true}');
  assert.equal(windowsPrivateAclCheckMany([privDir, childFile]), true);

  // Junction (reparse point) MUST be rejected by native ACL check
  const junction = path.join(base, 'private-junction');
  await fs.symlink(privDir, junction, 'junction');
  assert.equal(windowsPrivateAclCheck(junction), false);
});
