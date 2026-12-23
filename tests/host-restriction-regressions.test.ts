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
    'credentials/prod.json',
    'credentials/token',
    'credentials/cert.pem',
    'credentials/secret.key',
    'credentials/module.ts.bak',
    'src/credentials/.env',
    'src/credentials/.env.ts',
    'src/credentials/.env.example',
    'src/credentials/sub/secret.json',
    'src/credentials/credentials',
    'src/credentials/.ssh/module.ts',
    'credentials.ts/private.json',
    'credentials.bak/Form.tsx',
    '.aws/credentials',
    '.aws/credentials.ts',
    '.aws/credentials/Form.tsx',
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
    'credentials/module.ts',
    'src/credentials/Form.tsx',
    'src/credentials/sub/Helper.py',
    'src/credentials/credentials.ts',
  ])
    assert.equal(relativePath(name), name);
});

test('workspace credentials/ directory allows source files consistently across read, write, list, search and stat while keeping secrets and symlinks blocked', async (t) => {
  const f = await setup(t, 'full_access');
  const credsDir = path.join(f.root, 'src', 'credentials');
  const subDir = path.join(credsDir, 'sub');
  await fs.mkdir(subDir, { recursive: true });
  await fs.writeFile(path.join(credsDir, 'Form.tsx'), 'export const CRED_MARKER = "form";\n');
  await fs.writeFile(path.join(subDir, 'Helper.py'), 'CRED_MARKER = "helper"\n');
  await fs.writeFile(path.join(credsDir, 'prod.json'), '{"secret":"CRED_MARKER_SECRET"}\n');
  await fs.writeFile(path.join(credsDir, 'token'), 'CRED_MARKER_TOKEN\n');
  await fs.writeFile(path.join(credsDir, 'server.pem'), 'CRED_MARKER_PEM\n');
  await fs.writeFile(path.join(credsDir, 'id_rsa'), 'CRED_MARKER_RSA\n');
  await fs.writeFile(path.join(credsDir, '.env'), 'SECRET=CRED_MARKER_ENV\n');
  await fs.writeFile(path.join(subDir, 'secret.json'), '{"k":"CRED_MARKER_NESTED"}\n');
  await fs.writeFile(path.join(f.root, '.env'), 'ROOT_SECRET=1\n');
  // A file literally named `credentials` (not a directory) must stay blocked on every path
  await fs.mkdir(path.join(f.root, 'other'), { recursive: true });
  await fs.writeFile(path.join(f.root, 'other', 'credentials'), 'CRED_MARKER_PLAIN_FILE\n');

  // 1. files_list (flat + recursive glob + parent listing)
  const srcList = await f.call('files_list', { path: 'src' });
  assert.deepEqual(srcList.entries, [{ path: 'src/credentials', kind: 'directory' }]);

  const otherList = await f.call('files_list', { path: 'other' });
  assert.deepEqual(otherList.entries, []);

  const credsList = await f.call('files_list', { path: 'src/credentials' });
  assert.deepEqual(credsList.entries, [
    { path: 'src/credentials/Form.tsx', kind: 'file' },
    { path: 'src/credentials/sub', kind: 'directory' },
  ]);

  const globList = await f.call('files_list', { path: 'src', pattern: '**/*' });
  assert.deepEqual(
    globList.entries.map((e: any) => e.path),
    ['src/credentials', 'src/credentials/Form.tsx', 'src/credentials/sub', 'src/credentials/sub/Helper.py'],
  );
  await assert.rejects(f.call('files_list', { path: 'other/credentials' }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.call('files_list', { path: 'src/credentials/prod.json' }), { code: 'SCOPE_DENIED' });

  // 2. files_search (root, scoped dir, scoped source file, and denied targets)
  const rootSearch = await f.call('files_search', { query: 'CRED_MARKER' });
  assert.deepEqual(
    rootSearch.matches.map((m: any) => m.path).sort(),
    ['src/credentials/Form.tsx', 'src/credentials/sub/Helper.py'],
  );
  const dirSearch = await f.call('files_search', { path: 'src/credentials', query: 'CRED_MARKER' });
  assert.deepEqual(
    dirSearch.matches.map((m: any) => m.path).sort(),
    ['src/credentials/Form.tsx', 'src/credentials/sub/Helper.py'],
  );
  const fileSearch = await f.call('files_search', { path: 'src/credentials/Form.tsx', query: 'CRED_MARKER' });
  assert.equal(fileSearch.matches.length, 1);
  for (const denied of [
    'src/credentials/prod.json',
    'src/credentials/token',
    'src/credentials/server.pem',
    'other/credentials',
  ]) {
    await assert.rejects(f.call('files_search', { path: denied, query: 'CRED_MARKER' }), {
      code: 'SCOPE_DENIED',
    });
  }

  // 3. files_stat (consistent across dirs, source files, missing files, and secrets)
  const statRes = await f.call('files_stat', {
    paths: [
      'src/credentials',
      'src/credentials/sub',
      'src/credentials/Form.tsx',
      'src/credentials/NewForm.tsx',
      'src/credentials/prod.json',
      'src/credentials/missing.json',
      'src/credentials/token',
      'other/credentials',
    ],
  });
  assert.equal(statRes.entries[0].kind, 'directory');
  assert.equal(statRes.entries[1].kind, 'directory');
  assert.equal(statRes.entries[2].kind, 'file');
  assert.ok(statRes.entries[2].hash);
  assert.equal(statRes.entries[3].kind, 'missing');
  assert.equal(statRes.entries[4].error.code, 'SCOPE_DENIED');
  assert.equal(statRes.entries[5].error.code, 'SCOPE_DENIED');
  assert.equal(statRes.entries[6].error.code, 'SCOPE_DENIED');
  assert.equal(statRes.entries[7].error.code, 'SCOPE_DENIED');

  // 4. files_read & changes_apply (including creating a brand new credentials/ parent dir)
  const formRead = (await f.call('files_read', { paths: ['src/credentials/Form.tsx'] })).files[0];
  assert.match(formRead.content, /CRED_MARKER/);
  const formEdit = await f.call('changes_apply', {
    idempotency_key: 'edit-cred-form',
    files: [
      {
        path: 'src/credentials/Form.tsx',
        expected_hash: formRead.hash,
        replacements: [{ old_text: '"form"', new_text: '"updated"' }],
      },
    ],
  });
  assert.equal(formEdit.status, 'succeeded');

  const createInNewCredDir = await f.call('changes_apply', {
    idempotency_key: 'create-new-cred-dir',
    files: [
      {
        path: 'features/credentials/Panel.tsx',
        expected_hash: null,
        content: 'export const Panel = () => null;\n',
      },
    ],
  });
  assert.equal(createInNewCredDir.status, 'succeeded');

  for (const denied of [
    'src/credentials/prod.json',
    'src/credentials/token',
    'src/credentials/server.pem',
    'src/credentials/sub/secret.json',
    'other/credentials',
  ]) {
    await assert.rejects(f.call('files_read', { paths: [denied] }), { code: 'SCOPE_DENIED' });
    const deniedWrite = await f.call('changes_apply', {
      idempotency_key: 'deny-write-' + denied.replace(/[^a-z0-9]/gi, '_'),
      files: [{ path: denied, overwrite: true, content: 'clobber\n' }],
    });
    assert.equal(deniedWrite.status, 'failed');
    assert.equal(deniedWrite.result.error.code, 'SCOPE_DENIED');
  }

  // 5. External credentials/ and .aws/credentials remain strictly denied even under full_access
  const extBase = path.join(path.dirname(f.root), 'ext-cred-check');
  await fs.mkdir(path.join(extBase, 'credentials'), { recursive: true });
  await fs.mkdir(path.join(extBase, '.aws'), { recursive: true });
  const extCredForm = path.join(extBase, 'credentials', 'Form.tsx');
  const extAwsCred = path.join(extBase, '.aws', 'credentials');
  await fs.writeFile(extCredForm, 'export const ext = 1;\n');
  await fs.writeFile(extAwsCred, '[default]\naws_secret_access_key=nope\n');
  await assert.rejects(f.call('files_read', { paths: [extCredForm] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.call('files_read', { paths: [extAwsCred] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.call('files_list', { path: path.join(extBase, 'credentials') }), {
    code: 'SCOPE_DENIED',
  });
  await assert.rejects(
    f.call('files_search', { path: path.join(extBase, 'credentials'), query: 'ext' }),
    { code: 'SCOPE_DENIED' },
  );
  const extStat = await f.call('files_stat', { paths: [extCredForm, extAwsCred] });
  assert.equal(extStat.entries[0].error.code, 'SCOPE_DENIED');
  assert.equal(extStat.entries[1].error.code, 'SCOPE_DENIED');
  const extWrite = await f.call('changes_apply', {
    idempotency_key: 'deny-ext-cred-write',
    files: [{ path: extCredForm, expected_hash: null, content: 'nope\n' }],
  });
  assert.equal(extWrite.status, 'failed');
  assert.equal(extWrite.result.error.code, 'SCOPE_DENIED');

  // 6. Symlink / junction realpath checks: directory link to credentials/ cannot read prod.json
  const dirLink = path.join(f.root, 'src', 'dirlink');
  await fs.symlink(credsDir, dirLink, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => fs.unlink(dirLink).catch(() => fs.rmdir(dirLink)).catch(() => {}));
  const viaDirLinkForm = (await f.call('files_read', { paths: ['src/dirlink/Form.tsx'] })).files[0];
  assert.match(viaDirLinkForm.content, /updated/);
  await assert.rejects(f.call('files_read', { paths: ['src/dirlink/prod.json'] }), {
    code: 'SCOPE_DENIED',
  });
  const dirLinkStat = await f.call('files_stat', {
    paths: ['src/dirlink/Form.tsx', 'src/dirlink/prod.json', 'src/dirlink/missing.json'],
  });
  assert.equal(dirLinkStat.entries[0].kind, 'file');
  assert.equal(dirLinkStat.entries[1].error.code, 'SCOPE_DENIED');
  assert.equal(dirLinkStat.entries[2].error.code, 'SCOPE_DENIED');

  // File symlinks (where permitted by OS privileges) also enforce realpath sensitivity
  try {
    const sneakyLink = path.join(f.root, 'src', 'sneaky.ts');
    await fs.symlink(path.join(credsDir, 'prod.json'), sneakyLink, 'file');
    t.after(() => fs.unlink(sneakyLink).catch(() => {}));
    await assert.rejects(f.call('files_read', { paths: ['src/sneaky.ts'] }), { code: 'SCOPE_DENIED' });
    const sneakyStat = await f.call('files_stat', { paths: ['src/sneaky.ts'] });
    assert.equal(sneakyStat.entries[0].error.code, 'SCOPE_DENIED');

    const envEscape = path.join(credsDir, 'escape.ts');
    await fs.symlink(path.join(f.root, '.env'), envEscape, 'file');
    t.after(() => fs.unlink(envEscape).catch(() => {}));
    await assert.rejects(f.call('files_read', { paths: ['src/credentials/escape.ts'] }), {
      code: 'SCOPE_DENIED',
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
  }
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
