import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { relativePath } from '../packages/p0-host/src/files.ts';
import type { ToolName } from '../packages/contracts/src/index.ts';
import { seedLegacyApproval } from './helpers/legacy-approval.ts';

async function setup(t: TestContext, mode: 'ask' | 'full_access' = 'full_access') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-host-restrictions-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].permission_mode = mode;
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-host-restrictions-'));
    await fs.rm(actual, { recursive: true });
  });
  const call = async (tool: ToolName, args: Record<string, unknown>) =>
    (
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      }
    ).data;
  return { ...fixture, host, call };
}

test('credential source modules remain discoverable, readable and editable through an authorized Host', async (t) => {
  const f = await setup(t);
  await fs.mkdir(path.join(f.root, 'src'));
  for (const name of [
    'credentials.ts',
    'credentials.test.ts',
    'credentials.d.ts',
    'credentials.py',
  ])
    await fs.writeFile(path.join(f.root, 'src', name), 'source-module-marker\n');
  const listed = await f.call('files_list', { path: 'src' });
  assert.equal(listed.entries.length, 4);
  const search = await f.call('files_search', { query: 'source-module-marker' });
  assert.equal(search.matches.length, 4);
  const file = (await f.call('files_read', { paths: ['src/credentials.ts'] })).files[0];
  const changed = await f.call('changes_apply', {
    idempotency_key: 'edit-source',
    files: [
      {
        path: file.path,
        expected_hash: file.hash,
        content: 'export interface Credentials { username: string }\n',
      },
    ],
  });
  assert.equal(changed.status, 'succeeded');
  assert.match(
    (await f.call('files_read', { paths: [file.path] })).files[0].content,
    /interface Credentials/,
  );
});

test('credential storage, backups, sensitive parents and private keys retain their existing exclusions', () => {
  for (const name of [
    'credentials',
    'credentials.json',
    'credentials.yaml',
    'credentials.yml',
    'credentials.ini',
    'credentials.toml',
    'credentials.txt',
    'credentials.bak',
    'credentials.ts.bak',
    'credentials.pem',
    'credentials.key',
    'credentials.pfx',
    'credentials.p12',
    'credentials/module.ts',
    'credentials.ts/private.json',
    '.aws/credentials.ts',
    '.ssh/credentials.py',
    '.env',
    '.env.local',
    'id_ed25519',
    'src/private.key',
  ])
    assert.throws(() => relativePath(name), { code: 'SCOPE_DENIED' }, name);
  for (const name of [
    'credentials.js',
    'credentials.mjs',
    'credentials.tsx',
    'credentials.go',
    'credentials.rs',
    'credentials.java',
    'credentials.cs',
    'credentials.cpp',
    'credentials.sh',
  ])
    assert.equal(relativePath(name), name);
});

test('filesystem failures stay failures while genuinely absent rule files remain optional', async (t) => {
  const f = await setup(t);
  const filename = path.join(f.root, 'AGENTS.md');
  await fs.writeFile(filename, 'Use the project tests.\n');
  const original = fs.lstat.bind(fs);
  let fault: NodeJS.ErrnoException | undefined;
  const mocked = t.mock.method(fs, 'lstat', ((target, options) => {
    if (String(target) === filename && fault) return Promise.reject(fault);
    return original(target, options);
  }) as typeof fs.lstat);
  syncBuiltinESMExports();
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });
  for (const code of ['EACCES', 'EIO']) {
    fault = Object.assign(new Error('Synthetic file system failure'), { code });
    await assert.rejects(
      f.call('files_read', { paths: ['AGENTS.md'] }),
      (error) => error === fault,
    );
    await assert.rejects(
      f.call('rules_read', { path: 'arithmetic.mjs' }),
      (error) => error === fault,
    );
    await assert.rejects(f.host.files.resolve('AGENTS.md', true), (error) => error === fault);
  }
  fault = undefined;
  const rules = await f.call('rules_read', { path: 'arithmetic.mjs' });
  assert.deepEqual(
    rules.rules.map((rule: { path: string }) => rule.path),
    ['AGENTS.md'],
  );
  await assert.rejects(f.host.files.read('missing.txt'), { code: 'NOT_FOUND' });
  assert.equal(await f.host.files.resolve('missing.txt', true), path.join(f.root, 'missing.txt'));
});

async function commandFixture(t: TestContext, mode: 'ask' | 'full_access' = 'full_access') {
  const f = await setup(t, mode);
  const executable = path.join(f.root, 'fixture-executable');
  const cwd = path.join(f.root, 'temporary-cwd');
  await fs.writeFile(executable, 'Synthetic executable: never launched by this test.');
  await fs.mkdir(cwd);
  let starts = 0;
  t.mock.method(f.host.commands, 'start', (id: string) => {
    starts++;
    f.host.store.finish(id, 'succeeded', { exit_code: 0, stdout: 'completed once' });
    return { operation_id: id, status: 'running', execution_node_id: f.host.config.node_id };
  });
  const args = { executable, args: ['--version'], cwd, idempotency_key: 'same-command' };
  return { ...f, executable, cwd, args, starts: () => starts };
}

test('completed command recovery survives removed launch paths but retains request identity and current authority checks', async (t) => {
  const f = await commandFixture(t);
  const first = await f.call('commands_exec', f.args);
  assert.equal(first.status, 'succeeded');
  await fs.unlink(f.executable);
  await fs.rmdir(f.cwd);
  const recovered = await f.call('commands_exec', f.args);
  assert.equal(recovered.id, first.id);
  assert.equal(recovered.status, 'succeeded');
  assert.equal(f.starts(), 1);
  await assert.rejects(f.call('commands_exec', { ...f.args, args: ['different'] }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  f.host.config.grants[0].permission_mode = 'read_only';
  await assert.rejects(f.call('commands_exec', f.args), { code: 'SCOPE_DENIED' });
  f.host.config.grants[0].permission_mode = 'full_access';
  f.host.store.revoke(f.host.config.grants[0].id, 'owner_revoked');
  await assert.rejects(f.call('commands_exec', f.args), { code: 'GRANT_REVOKED' });
  assert.equal(f.starts(), 1);
});

test('new commands still validate launch paths before durable acceptance', async (t) => {
  const f = await commandFixture(t);
  await fs.unlink(f.executable);
  await assert.rejects(f.call('commands_exec', f.args), { code: 'NOT_FOUND' });
  assert.equal(f.host.store.lookup(f.host.config.grants[0].id, f.args.idempotency_key), null);
  assert.equal(f.starts(), 0);
});

test('legacy pending receipt reads do not execute, and continuation retains its original execution preflight', async (t) => {
  const f = await commandFixture(t, 'ask');
  const pending = await seedLegacyApproval(f.host,f.host.config.grants[0],'commands_exec',f.args);
  assert.equal(pending.status, 'awaiting_approval');
  assert.equal(f.starts(), 0);
  await fs.rmdir(f.cwd);
  const recovered = await f.call('operations_get', {operation_id:pending.id});
  assert.equal(recovered.id, pending.id);
  assert.equal(recovered.status, 'awaiting_approval');
  assert.equal(f.starts(), 0);
  await fs.mkdir(f.cwd);
  const approved = (await f.host.decideApproval(
    pending.id,
    true,
    'Execute this exact fixture request',
  )) as { data: { status: string } };
  assert.equal(approved.data.status, 'succeeded');
  assert.equal(f.starts(), 1);
  const second = await seedLegacyApproval(f.host,f.host.config.grants[0],'commands_exec', { ...f.args, idempotency_key: 'second-command' });
  await fs.unlink(f.executable);
  const failed = (await f.host.decideApproval(second.id, true, 'Preflight must still run')) as {
    data: { status: string };
  };
  assert.equal(failed.data.status, 'failed');
  assert.equal(f.starts(), 1);
});
