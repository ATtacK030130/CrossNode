import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';

const execFileAsync = promisify(execFile);

function runGit(cwd: string, args: string[]) {
  return execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    windowsHide: true,
  });
}

test('bindCheckoutLeaseEpoch preserves session authority scope_hash when acquiring a worktree write lease after queueing', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-lease-auth-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'README.md'), '# hello\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'init']);

  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'wt-worker',
    root: path.join(directory, 'wt-worker'),
    branch: 'feat/worker',
  });

  const issued = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'sess-worker',
    checkout_id: 'wt-worker',
    modes: ['read', 'edit', 'execute'],
    command_profiles: [],
    approval_tools: [],
  });

  const bridge = JSON.parse(await fs.readFile(issued.bridge_config_file, 'utf8')) as {
    token_file: string;
  };
  const token = (await fs.readFile(bridge.token_file, 'utf8')).trim();

  // 1. Session authority begins at queue time (before checkout write lease_epoch is assigned).
  host.startSessionAuthority(issued.id, 'sess-worker');
  const grant = host.config.grants.find((g) => g.id === issued.id)!;
  assert.equal(grant.checkout?.lease_epoch, undefined);

  // 2. Admission acquires exclusive write lease epoch 1 and binds it via Host.
  host.bindCheckoutLeaseEpoch(issued.id, 'sess-worker', 1);
  assert.equal(grant.checkout?.lease_epoch, 1);

  // 3. Authority check and authenticated tool invocation succeed (previously threw SCOPE_DENIED).
  host.assertSessionAuthority(issued.id, 'sess-worker');
  const result = (await host.invoke(token, {
    protocol_version: '0.1',
    tool: 'files_list',
    arguments: {},
  })) as { data?: { entries?: unknown[] } };
  assert.ok(Array.isArray(result.data?.entries));

  // 4. Idempotent re-bind with the same epoch succeeds; changing epoch is rejected.
  host.bindCheckoutLeaseEpoch(issued.id, 'sess-worker', 1);
  assert.throws(() => host.bindCheckoutLeaseEpoch(issued.id, 'sess-worker', 2), {
    code: 'SCOPE_DENIED',
  });

  // 5. Wrong session or invalid epoch is rejected.
  assert.throws(() => host.bindCheckoutLeaseEpoch(issued.id, 'other-session', 1), {
    code: 'SCOPE_DENIED',
  });
  assert.throws(() => host.bindCheckoutLeaseEpoch(issued.id, 'sess-worker', 0), {
    code: 'INVALID_REQUEST',
  });

  // 6. Newer observed lease epoch fences the bound session as LEASE_FENCED.
  const wtRecord = host.checkouts.get('wt-worker');
  host.checkouts.recordLeaseEpoch(wtRecord.physical_key, 2);
  await assert.rejects(
    () =>
      host.invoke(token, {
        protocol_version: '0.1',
        tool: 'files_list',
        arguments: {},
      }),
    { code: 'LEASE_FENCED' },
  );
});
