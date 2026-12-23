import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import type { HostConfig, ToolName } from '../packages/contracts/src/index.ts';
import {
  commandEffect,
  commandWriteConflict,
  isDependencyPath,
} from '../packages/p0-host/src/command-conflicts.ts';

async function setup(
  t: TestContext,
  mode: 'auto' | 'ask' | 'full_access' = 'full_access',
  edit?: (config: HostConfig) => void,
) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-command-concurrency-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].permission_mode = mode;
  fixture.config.command_profiles.push({
    id: 'long',
    executable: process.execPath,
    args: ['-e', 'setInterval(()=>{},1000)'],
    timeout_ms: 10000,
    max_output_bytes: 1024,
  });
  fixture.config.grants[0].command_profiles.push('long');
  edit?.(fixture.config);
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-command-concurrency-'));
    await fs.rm(directory, { recursive: true });
  });
  const call = async (tool: ToolName, args: Record<string, unknown> = {}) =>
    (
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      }
    ).data;
  const apply = (
    key: string,
    filename = 'arithmetic.mjs',
    expected = hash('export function sum(a, b) { return a - b; }\n'),
  ) =>
    call('changes_apply', {
      idempotency_key: key,
      files: [{ path: filename, expected_hash: expected, content: 'controlled\n' }],
    });
  return { ...fixture, host, call, apply };
}

/** Exercise Host decisions without performing real package installs or depending on an installed rg. */
function syntheticCommands(host: Host) {
  host.commands.start = (operationId, _profile, _cwd) => {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    host.commands.running.set(operationId, {
      program: 'synthetic',
      startedAt: Date.now(),
      child: {} as never,
      cancelled: false,
      timedOut: false,
      done,
      output: () => ({ stdout: '', stderr: '', truncated: false }),
      stop: async () => {
        host.store.finish(operationId, 'cancelled', null);
        host.commands.running.delete(operationId);
        finish();
      },
    });
    host.store.finish(operationId, 'running', null);
    return { operation_id: operationId, status: 'running', execution_node_id: host.config.node_id };
  };
}

test('Command scope comes from literal argv; shell flow, startup and executable scripts remain unknown', () => {
  const rg = commandEffect('/usr/bin/rg', ['-n', '--glob', '*.ts', 'needle', 'src']);
  assert.equal(rg.kind, 'read_only');
  assert.equal(
    commandEffect('/usr/bin/rg', ['--pre', 'arbitrary-command', 'needle']).kind,
    'unknown',
  );
  assert.equal(commandEffect('/bin/sh', ['-c', 'rg -n needle src']).kind, 'read_only');
  const loginInstall = commandEffect('/bin/sh', ['-lc', 'npm install --ignore-scripts']);
  assert.equal(loginInstall.kind, 'dependency_install');
  assert.equal(loginInstall.scope_unknown, true);
  assert.equal(commandWriteConflict(loginInstall, ['package.json'], true).blocked, true);
  for (const args of [
    ['-lc', 'rg needle'],
    ['-c', 'rg needle; touch output'],
    ['-c', 'rg $(touch output)'],
    ['-c', 'rg needle > output'],
    ['-c', 'rg *'],
  ])
    assert.equal(commandEffect('/bin/sh', args).kind, 'unknown');
  assert.equal(
    commandEffect('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'npm install --ignore-scripts',
    ]).kind,
    'dependency_install',
  );
  assert.equal(commandEffect('/usr/bin/node', ['rg.mjs', '--read-only']).kind, 'unknown');
  const overriddenInstall = commandEffect('/usr/bin/npm', ['install', '--prefix', '../elsewhere']);
  assert.equal(overriddenInstall.scope_unknown, true);
  assert.equal(commandWriteConflict(overriddenInstall, ['package.json'], true).blocked, true);
  assert.equal(commandWriteConflict(overriddenInstall, ['src/main.ts'], false).blocked, false);
  assert.equal(commandWriteConflict(overriddenInstall, ['src/main.ts'], false).optimistic, true);
  const safeInstall = commandEffect('/usr/bin/pnpm', ['install', '--ignore-scripts']);
  assert.equal(commandWriteConflict(safeInstall, ['src/main.ts'], false).blocked, false);
  for (const file of [
    'package.json',
    'packages/a/package.json',
    'pnpm-lock.yaml',
    'packages/a/node_modules/x.js',
    '.yarn/install-state.gz',
  ]) {
    assert.equal(isDependencyPath(file), true);
    assert.equal(commandWriteConflict(safeInstall, [file], true).blocked, true);
  }
  const lifecycle = commandEffect('/usr/bin/npm', ['ci']);
  assert.equal(commandWriteConflict(lifecycle, ['src/main.ts'], false).blocked, false);
  assert.equal(commandWriteConflict(lifecycle, ['src/main.ts'], false).optimistic, true);
  assert.equal(commandWriteConflict(lifecycle, ['src/main.ts'], true).optimistic, true);
});

test('Full access can hash-write and restore ordinary source beside a live background command; stale hashes still fail', async (t) => {
  const f = await setup(t);
  const command = await f.call('commands_start', {
    profile_id: 'long',
    idempotency_key: 'background',
  });
  assert.equal(command.status, 'running');
  const applied = await f.apply('parallel-source');
  assert.equal(applied.status, 'succeeded');
  assert.equal(f.host.store.localGet(command.id).status, 'running');
  const events = f.host.store.events(f.config.grants[0].id, 0, 100);
  const decision = events.find(
    (event: any) => event.kind === 'operation.command_concurrency',
  ) as any;
  assert.equal(decision.payload.commands[0].operation_id, command.id);
  assert.equal(decision.payload.commands[0].optimistic, true);
  assert.match(decision.payload.risk, /do not isolate/);
  const stale = await f.apply('parallel-stale');
  assert.equal(stale.status, 'failed');
  assert.equal(stale.result.error.code, 'VERSION_CONFLICT');
  const restored = await f.call('changes_restore', {
    operation_id: applied.id,
    idempotency_key: 'parallel-restore',
  });
  assert.equal(restored.status, 'succeeded');
});

test('Host admits both existing command slots across start/exec and reports the actual two-slot limit', async (t) => {
  const f = await setup(t);
  const first = await f.call('commands_start', { profile_id: 'long', idempotency_key: 'slot-one' });
  const second = await f.call('commands_exec', {
    executable: process.execPath,
    args: ['-e', 'setInterval(()=>{},1000)'],
    idempotency_key: 'slot-two',
  });
  assert.equal(first.status, 'running');
  assert.equal(second.status, 'running');
  assert.equal(f.host.commands.running.size, 2);
  const overflow = await f.call('commands_start', {
    profile_id: 'long',
    idempotency_key: 'slot-three',
  });
  assert.equal(overflow.status, 'failed');
  assert.equal(overflow.result.executed, false);
  assert.equal(overflow.result.phase, 'workspace_preflight');
  assert.equal(overflow.result.error.code, 'BUSY');
  assert.match(overflow.result.error.message, /2 command slots/);
  for (const operation of [first, second]) assert.ok(overflow.result.error.message.includes(operation.id));
  assert.ok(overflow.result.error.message.includes(path.basename(process.execPath)));
  assert.ok(!overflow.result.error.message.includes('setInterval'), 'arguments may carry secrets');
  const execOverflow = await f.call('commands_exec', {
    executable: process.execPath,
    args: ['-e', 'process.exit(0)'],
    idempotency_key: 'slot-four',
  });
  assert.equal(execOverflow.status, 'failed');
  assert.equal(execOverflow.result.executed, false);
  assert.equal(execOverflow.result.phase, 'workspace_preflight');
  assert.equal(execOverflow.result.error.code, 'BUSY');
  assert.equal((await f.apply('two-slots-source')).status, 'succeeded');
});

test('a write or command that meets another file change waits for it and then runs once', async (t) => {
  const f = await setup(t);
  const internal = f.host as any;
  const key = f.host.checkouts.getOptional('primary')!.physical_key;
  internal.checkoutBusy.set(key, 'other-write');
  let settled = 0;
  const write = f.apply('queued-write').then((result) => (settled++, result));
  const command = f
    .call('commands_exec', { executable: process.execPath, args: ['-e', ''], idempotency_key: 'queued-exec' })
    .then((result) => (settled++, result));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(settled, 0);
  internal.checkoutBusy.delete(key);
  internal.checkoutReleased.release(key);
  assert.equal((await write).status, 'succeeded');
  assert.notEqual((await command).status, 'failed');
  assert.equal(internal.checkoutBusy.size, 0);
});

test('simultaneous writes to different files all succeed, one at a time', async (t) => {
  const f = await setup(t);
  const results = await Promise.all(
    [1, 2, 3, 4, 5].map((i) =>
      f.call('changes_apply', {
        idempotency_key: 'together-' + i,
        files: [{ path: `together-${i}.txt`, expected_hash: null, content: String(i) }],
      }),
    ),
  );
  assert.deepEqual(results.map((result) => result.status), Array(5).fill('succeeded'));
});

test('a write that outwaits a stuck change still reports BUSY without running', async (t) => {
  const f = await setup(t);
  const internal = f.host as any;
  internal.checkoutBusy.set(f.host.checkouts.getOptional('primary')!.physical_key, 'stuck');
  const result = await f.apply('outwaited');
  assert.equal(result.status, 'failed');
  assert.equal(result.result.executed, false);
  assert.equal(result.result.error.code, 'BUSY');
  internal.checkoutBusy.clear();
});

test('Recognized dependency installs protect package paths while read-only and bounded installs allow auto source writes', async (t) => {
  const f = await setup(t, 'auto', (config) => {
    config.command_profiles.push(
      {
        id: 'install',
        executable: path.resolve('synthetic/npm'),
        args: ['install', '--ignore-scripts'],
        timeout_ms: 10000,
        max_output_bytes: 1024,
      },
      {
        id: 'search',
        executable: path.resolve('synthetic/rg'),
        args: ['-n', 'needle', 'src'],
        timeout_ms: 10000,
        max_output_bytes: 1024,
      },
    );
    config.grants[0].command_profiles.push('install', 'search');
  });
  syntheticCommands(f.host);
  await fs.writeFile(path.join(f.root, 'package.json'), '{}');
  const command = await f.call('commands_start', {
    profile_id: 'install',
    idempotency_key: 'synthetic-install',
  });
  assert.equal((await f.apply('ordinary-source')).status, 'succeeded');
  const blocked = await f.apply('package-conflict', 'package.json', hash('{}'));
  assert.equal(blocked.result.error.code, 'BUSY');
  assert.equal(blocked.result.blocking_operations[0].operation_id, command.id);
  assert.match(blocked.result.error.message, new RegExp(command.id));
  await f.call('commands_cancel', { operation_id: command.id });
  await f.call('commands_start', { profile_id: 'search', idempotency_key: 'synthetic-search' });
  assert.equal(
    (await f.apply('package-beside-search', 'package.json', hash('{}'))).status,
    'succeeded',
  );
});

test('Auto and full access hash-write ordinary source optimistically beside unknown or lifecycle commands while dependency installs still protect manifests', async (t) => {
  const f = await setup(t, 'auto', (config) => {
    config.command_profiles.push({
      id: 'install',
      executable: path.resolve('synthetic/npm'),
      args: ['install'],
      timeout_ms: 10000,
      max_output_bytes: 1024,
    });
    config.grants[0].command_profiles.push('install');
  });
  syntheticCommands(f.host);
  const unknown = await f.call('commands_start', {
    profile_id: 'long',
    idempotency_key: 'unknown-auto',
  });
  const sourceWrite = await f.apply('unknown-source');
  assert.equal(sourceWrite.status, 'succeeded');
  await f.call('commands_cancel', { operation_id: unknown.id });
  const install = await f.call('commands_start', {
    profile_id: 'install',
    idempotency_key: 'lifecycle-auto',
  });
  const manifestBlocked = await f.apply('lifecycle-manifest', 'package.json', hash('{}'));
  assert.equal(manifestBlocked.result.error.code, 'BUSY');
  assert.equal((await f.apply('lifecycle-source', 'arithmetic.mjs', hash('controlled\n'))).status, 'succeeded');
  const decision = f.host.store
    .events(f.config.grants[0].id, 0, 100)
    .findLast((event: any) => event.kind === 'operation.command_concurrency') as any;
  assert.equal(decision.payload.commands[0].operation_id, install.id);
  assert.equal(decision.payload.commands[0].effect.lifecycle_scripts, true);
  assert.equal(decision.payload.commands[0].optimistic, true);
});

test('Ask executes bounded commands and source writes concurrently without manual approvals', async (t) => {
  const f = await setup(t, 'ask', (config) => {
    config.command_profiles.push({
      id: 'install',
      executable: path.resolve('synthetic/npm'),
      args: ['ci', '--ignore-scripts'],
      timeout_ms: 10000,
      max_output_bytes: 1024,
    });
    config.grants[0].command_profiles.push('install');
  });
  syntheticCommands(f.host);
  const command = await f.call('commands_start', {
    profile_id: 'install',
    idempotency_key: 'ask-install',
  });
  assert.equal(command.status, 'running');
  const pending = await f.apply('ask-source');
  assert.equal(pending.status, 'succeeded');
  assert.equal(f.host.store.pendingApprovals().length,0);
});

test('Controlled writes remain serialized and maintenance continues to fence new work', async (t) => {
  const f = await setup(t);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const active = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const apply = f.host.files.apply.bind(f.host.files);
  f.host.files.apply = async (...args) => {
    entered();
    await gate;
    return apply(...args);
  };
  const first = f.apply('serial-first');
  await active;
  assert.equal((await f.apply('serial-second')).result.error.code, 'BUSY');
  release();
  assert.equal((await first).status, 'succeeded');
  const uncertain = f.host.store.create(
    f.config.grants[0].id,
    'changes_apply',
    'uncertain',
    {},
  ).operation;
  f.host.store.finish(uncertain.id, 'partial', {});
  assert.equal(f.host.store.localGet(uncertain.id).status, 'partial');
  assert.equal((await f.apply('after-partial-write', 'arithmetic.mjs', hash('controlled\n'))).status, 'succeeded');
  f.host.maintenance = true;
  await assert.rejects(f.apply('maintenance'), { code: 'BUSY' });
});

test('Historical operation access is callback-gated for four read tools and never authorizes cancel/restore', async (t) => {
  const f = await setup(t);
  const old = f.host.store.create(
    'previous-grant',
    'commands_exec',
    'previous-command',
    {},
  ).operation;
  f.host.store.finish(old.id, 'succeeded', { stdout: 'historical command output', stderr: '' });
  for (const tool of [
    'operations_get',
    'commands_status',
    'changes_get',
    'commands_output',
  ] as const)
    await assert.rejects(f.call(tool, { operation_id: old.id }), { code: 'NOT_FOUND' });
  let count = 0;
  f.host.canReadHistoricalOperation = (grant, id) => {
    count++;
    return grant.id === f.config.grants[0].id && id === old.id;
  };
  for (const tool of ['operations_get', 'commands_status', 'changes_get'] as const)
    assert.equal((await f.call(tool, { operation_id: old.id })).id, old.id);
  assert.equal(
    (await f.call('commands_output', { operation_id: old.id })).stdout,
    'historical command output',
  );
  assert.equal(count, 4);
  await assert.rejects(f.call('commands_cancel', { operation_id: old.id }), { code: 'NOT_FOUND' });
  assert.equal(
    (
      await f.call('changes_restore', {
        operation_id: old.id,
        idempotency_key: 'deny-history-restore',
      })
    ).result.error.code,
    'NOT_FOUND',
  );
  const owner = (await new LocalControl(f.host).invoke({
    protocol_version: '0.1',
    tool: 'commands_output',
    arguments: { operation_id: old.id },
  })) as { data: any };
  assert.equal(owner.data.stdout, 'historical command output');
  const get = f.host.store.get.bind(f.host.store);
  f.host.store.get = () => {
    throw new CrossnodeError('STATE_UNKNOWN', 'Injected store problem.');
  };
  await assert.rejects(f.call('operations_get', { operation_id: old.id }), {
    code: 'STATE_UNKNOWN',
  });
  assert.equal(count, 4);
  f.host.store.get = get;
});

test('commands_status waits for command completion and checks current grant authority after waiting', async (t) => {
  const f = await setup(t);
  const short = await f.call('commands_exec', {
    executable: process.execPath,
    args: ['-e', 'setTimeout(()=>console.log("done"),250)'],
    idempotency_key: 'short-command',
  });
  const completed = await f.call('commands_status', { operation_id: short.id, wait_ms: 5000 });
  assert.equal(completed.status, 'succeeded');
  const long = await f.call('commands_start', {
    profile_id: 'long',
    idempotency_key: 'revoked-wait',
  });
  const waiting = f.call('commands_status', { operation_id: long.id, wait_ms: 200 });
  setTimeout(() => f.host.store.revoke(f.config.grants[0].id, 'owner_revoked'), 30);
  await assert.rejects(waiting, { code: 'GRANT_REVOKED' });
});

test('Optional tool receipts observe successes and public failures without changing model results', async (t) => {
  const f = await setup(t);
  const receipts: Array<{ tool: string; result: any }> = [];
  f.host.onToolReceipt = (_grant, tool, _args, result) => {
    receipts.push({ tool, result });
    throw new Error('Observer failed.');
  };
  assert.equal((await f.call('files_read', { paths: ['arithmetic.mjs'] })).files.length, 1);
  assert.equal(receipts[0].tool, 'files_read');
  assert.equal(receipts[0].result.data.files.length, 1);
  await assert.rejects(f.call('files_read', { paths: ['.env'] }), { code: 'SCOPE_DENIED' });
  assert.equal(receipts[1].result.error.code, 'SCOPE_DENIED');
});
