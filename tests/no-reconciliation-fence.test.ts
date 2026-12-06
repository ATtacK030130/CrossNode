import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Store } from '../packages/p0-host/src/store.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import { createFixture } from '../scripts/fixture.ts';
import { evaluateSessionRecovery } from '../packages/coordinator/src/session-recovery.ts';

test('historical unknown and partial operations never fence writes, browsers, compact, or localList ordering', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-no-fence-'));
  const store = new Store(path.join(dir, 'operations.sqlite'));
  t.after(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const opUnknown = store.create('grant-1', 'browser_navigate', 'key-1', {
    browser_id: 'browser-1',
    url: 'https://example.com',
  }).operation;
  store.finish(opUnknown.id, 'unknown', {
    error: { code: 'BROWSER_EFFECT_UNKNOWN', message: 'Navigation may have started.' },
    files: [],
  });

  const opPartial = store.create('grant-1', 'changes_apply', 'key-2', {
    files: [{ path: 'a.txt' }],
  }).operation;
  store.finish(opPartial.id, 'partial', {
    error: { code: 'STATE_UNKNOWN', message: 'Interrupted mid-write.' },
  });

  const opOk = store.create('grant-1', 'commands_exec', 'key-3', {
    executable: 'node',
  }).operation;
  store.finish(opOk.id, 'succeeded', { exit_code: 0 });

  assert.equal(store.localGet(opUnknown.id).status, 'unknown');
  assert.equal(store.localGet(opPartial.id).status, 'partial');
  assert.equal(store.reconciliation(opUnknown.id), null);
  assert.equal(store.reconciliation(opPartial.id), null);
  assert.equal(store.hasBlockingOperationsForCompact('grant-1'), false);

  const listed = store.localList(10);
  assert.equal(listed[0]?.id, opOk.id, 'newest operation appears first without pinning stale unknown rows');

  // Actively running operations still block compacting.
  const opRunning = store.create('grant-1', 'commands_exec', 'key-4', { executable: 'node' }).operation;
  store.db.prepare("UPDATE operations SET status='running' WHERE id=?").run(opRunning.id);
  assert.equal(store.hasBlockingOperationsForCompact('grant-1'), true);
});

test('Host and LocalControl never fence edits, browser calls, or workspace recovery past historical unknown and partial operations', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-no-fence-host-'));
  const fixture = await createFixture(path.join(dir, 'fixture'));
  fixture.config.grants[0].permission_mode = 'full_access';
  const host = await Host.open(fixture.config);
  const control = new LocalControl(host);
  t.after(async () => {
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const grantId = fixture.config.grants[0].id;
  const opUnknown = host.store.create(grantId, 'browser_navigate', 'key-1', {
    browser_id: 'browser-1',
    url: 'https://example.com',
  }).operation;
  host.store.finish(opUnknown.id, 'unknown', {
    error: { code: 'BROWSER_EFFECT_UNKNOWN', message: 'Navigation may have started.' },
    files: [],
  });
  const opPartial = host.store.create(grantId, 'changes_apply', 'key-2', {
    files: [{ path: 'arithmetic.mjs' }],
  }).operation;
  host.store.finish(opPartial.id, 'partial', {
    error: { code: 'STATE_UNKNOWN', message: 'Interrupted mid-write.' },
  });

  assert.equal(control.snapshot().fenced, false);
  const info = (await host.invoke(fixture.token, {
    protocol_version: '0.1',
    tool: 'workspace_info',
    arguments: {},
  }) as { data: { recovery: { blocked: boolean; blocking_operations: unknown[] } } }).data;
  assert.equal(info.recovery.blocked, false);
  assert.deepEqual(info.recovery.blocking_operations, []);

  const edited = (await host.invoke(fixture.token, {
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      idempotency_key: 'write-after-unknown',
      files: [{
        path: 'arithmetic.mjs',
        expected_hash: hash('export function sum(a, b) { return a - b; }\n'),
        content: 'updated\n',
      }],
    },
  }) as { data: { status: string } }).data;
  assert.equal(edited.status, 'succeeded');
  assert.equal(await fs.readFile(path.join(fixture.root, 'arithmetic.mjs'), 'utf8'), 'updated\n');

  host.scopedResourceTool = async (_grant, _tool, _args, before) => {
    await before?.();
    return { ok: true };
  };
  for (const [tool, args] of [
    ['browser_open', { url: 'https://example.com', idempotency_key: 'open-after-unknown' }],
    ['browser_navigate', { browser_id: 'browser-1', url: 'https://example.com/next', idempotency_key: 'nav-after-unknown' }],
    ['browser_action', { browser_id: 'browser-1', action: 'click', selector: 'button', idempotency_key: 'act-after-unknown' }],
  ] as const) {
    const res = (await host.invoke(fixture.token, {
      protocol_version: '0.1',
      tool,
      arguments: args,
    }) as { data: { status: string } }).data;
    assert.equal(res.status, 'succeeded', tool);
  }

  assert.equal(host.store.localGet(opUnknown.id).status, 'unknown');
  assert.equal(host.store.localGet(opPartial.id).status, 'partial');
  assert.equal(host.store.hasBlockingOperationsForCompact(grantId), false);
});

test('evaluateSessionRecovery allows resuming past historical unknown/partial ops while still guarding running ops', () => {
  const base = {
    status: 'unknown',
    provider: 'claude',
    native_session_id: 'native-1',
    runtime_directory: '/tmp/work',
    interruption: 'host_restart' as const,
    worker: 'stopped' as const,
    native_effects: 'settled' as const,
    pending_approval: false,
    uncertain_input: false,
  };

  const resumable = evaluateSessionRecovery({
    ...base,
    host_operations: [
      { id: 'op_1', tool: 'browser_navigate', status: 'unknown', reconciled: false },
      { id: 'op_2', tool: 'changes_apply', status: 'partial', reconciled: false },
    ],
  });
  assert.equal(resumable.state, 'resumable_interrupted');

  const activeBlocked = evaluateSessionRecovery({
    ...base,
    host_operations: [{ id: 'op_3', tool: 'commands_exec', status: 'running', reconciled: false }],
  });
  assert.equal(activeBlocked.state, 'blocked');
  assert.equal(activeBlocked.reason, 'operation_active');
});
