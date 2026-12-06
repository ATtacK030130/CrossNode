import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test, type TestContext } from 'node:test';
import { resolveNodeCommand } from '../packages/p0-host/src/node-command.ts';
import { commandEffect } from '../packages/p0-host/src/command-conflicts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import { createFixture } from '../scripts/fixture.ts';
import { toolSchemas } from '../packages/contracts/src/index.ts';
import { executionArguments } from '../packages/contracts/src/tool-presentation.ts';

const windows = process.platform === 'win32';
const execute = promisify(execFile);
async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-path-'));
  const bin = path.join(root, 'program files'); await fs.mkdir(bin);
  const name = 'crossnode-path-probe';
  const executable = path.join(bin, name + (windows ? '.exe' : ''));
  await fs.copyFile(process.execPath, executable);
  if (!windows) await fs.chmod(executable, 0o755);
  const key = Object.keys(process.env).find(key => windows ? key.toLowerCase() === 'path' : key === 'PATH') ?? 'PATH';
  const old = process.env[key], oldExt = process.env.PATHEXT;
  process.env[key] = bin;
  if (windows) process.env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
  t.after(async () => {
    if (old === undefined) delete process.env[key]; else process.env[key] = old;
    if (oldExt === undefined) delete process.env.PATHEXT; else process.env.PATHEXT = oldExt;
    const real = await fs.realpath(root);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-path-'));
    await fs.rm(real, { recursive: true });
  });
  const resolve = (executable: string, args: string[] = []) => resolveNodeCommand({ executable, args, idempotency_key: 'fixture' }, root);
  return {root, bin, name, executable, key, resolve};
}

test('bare program resolves on the execution process PATH and argv remains literal', async t => {
  const f = await fixture(t);
  const args = ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'a & echo unsafe', '$(echo unsafe)', '中文'];
  const result = await f.resolve(f.name, args);
  assert.equal(result.profile.executable, await fs.realpath(f.executable));
  assert.equal(result.cwd, f.root);
  const output = await execute(result.profile.executable, result.profile.args, {cwd: result.cwd});
  assert.deepEqual(JSON.parse(output.stdout), args.slice(2));
  assert.equal((await f.resolve(f.executable)).profile.executable, await fs.realpath(f.executable));
});

test('resolution rejects relative executable paths and does not search cwd or relative PATH entries', async t => {
  const f = await fixture(t);
  for (const name of ['./node', 'sub/node', 'sub\\node', 'C:node'])
    await assert.rejects(f.resolve(name), {code: 'INVALID_REQUEST'});
  await fs.copyFile(f.executable, path.join(f.root, f.name + (windows ? '.exe' : '')));
  process.env[f.key] = ['', '.', 'relative/bin'].join(path.delimiter);
  await assert.rejects(f.resolve(f.name), {code: 'NOT_FOUND', message: /execution node PATH/});
  await assert.rejects(f.resolve(path.join(f.root, 'missing.exe')), {code:'NOT_FOUND', message:/absolute path/});
  await assert.rejects(resolveNodeCommand({executable:process.execPath,args:[],cwd:path.join(f.root,'absent'),idempotency_key:'x'}, f.root), {code:'NOT_FOUND',message:/working directory/});
});

test('Windows uses PATHEXT and rejects batch scripts without implicitly starting a shell', {skip:!windows}, async t => {
  const f = await fixture(t);
  process.env[f.key] = '"' + f.bin + '"';
  process.env.PATHEXT = '.cOm;.eXe;.cMd';
  assert.equal((await f.resolve(f.name.toUpperCase())).profile.executable.toLowerCase(), f.executable.toLowerCase());
  const script = path.join(f.bin, 'batch-only.cmd'); await fs.writeFile(script, '@echo must not run');
  await assert.rejects(f.resolve('batch-only'), {code:'INVALID_REQUEST',message:/batch-only\.cmd.*default_shell/});
  await assert.rejects(f.resolve(script), {code:'INVALID_REQUEST',message:/batch-only\.cmd.*default_shell/});
});

test('Windows safely unwraps standard Node cmd-shim and npm.cmd wrappers with literal argv and rejects augmented batch files', {skip:!windows}, async t => {
  const f = await fixture(t);
  const siblingNode = path.join(f.bin, 'node.exe');
  await fs.copyFile(process.execPath, siblingNode);
  const realSiblingNode = await fs.realpath(siblingNode);

  // 1. Official npm.cmd-style wrapper with sibling node.exe
  const npmBin = path.join(f.bin, 'node_modules', 'npm', 'bin');
  await fs.mkdir(npmBin, { recursive: true });
  const npmCli = path.join(npmBin, 'npm-cli.js');
  await fs.writeFile(npmCli, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  const realNpmCli = await fs.realpath(npmCli);
  const npmCmd = path.join(f.bin, 'npm.cmd');
  await fs.writeFile(
    npmCmd,
    [
      ":: Created by npm, please don't edit manually.",
      '@ECHO OFF',
      'SETLOCAL',
      'SET "NODE_EXE=%~dp0\\node.exe"',
      'IF NOT EXIST "%NODE_EXE%" (',
      '  SET "NODE_EXE=node"',
      ')',
      'SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"',
      'SET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"',
      'FOR /F "delims=" %%F IN (\'CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"\') DO (',
      '  SET "NPM_PREFIX_NPM_CLI_JS=%%F\\node_modules\\npm\\bin\\npm-cli.js"',
      ')',
      'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (',
      '  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"',
      ')',
      '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
      '',
    ].join('\r\n'),
  );

  const literalArgs = ['run', 'a & echo unsafe', '$(echo unsafe)', '中文'];
  const npmResolved = await f.resolve('npm', literalArgs);
  assert.equal(npmResolved.executable, realSiblingNode);
  assert.equal(npmResolved.profile.executable, realSiblingNode);
  assert.deepEqual(npmResolved.prefixArgs, [realNpmCli]);
  assert.deepEqual(npmResolved.profile.args, [realNpmCli, ...literalArgs]);
  assert.equal(npmResolved.shimName, 'npm');
  const npmOut = await execute(npmResolved.profile.executable, npmResolved.profile.args, { cwd: npmResolved.cwd });
  assert.deepEqual(JSON.parse(npmOut.stdout), literalArgs);

  // 2. Standard pnpm/cmd-shim wrapper in a separate PATH dir (no sibling node.exe -> resolves node via PATH)
  const shimDir = path.join(f.root, 'global-shims');
  const pnpmBin = path.join(shimDir, 'node_modules', 'pnpm', 'bin');
  await fs.mkdir(pnpmBin, { recursive: true });
  const pnpmCli = path.join(pnpmBin, 'pnpm.cjs');
  await fs.writeFile(pnpmCli, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  const realPnpmCli = await fs.realpath(pnpmCli);
  const pnpmCmd = path.join(shimDir, 'pnpm.cmd');
  await fs.writeFile(
    pnpmCmd,
    [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      '  SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\pnpm\\bin\\pnpm.cjs" %*',
      '',
    ].join('\r\n'),
  );
  process.env[f.key] = [shimDir, f.bin].join(path.delimiter);

  const pnpmResolved = await f.resolve('pnpm', literalArgs);
  assert.equal(pnpmResolved.executable, realSiblingNode);
  assert.deepEqual(pnpmResolved.prefixArgs, [realPnpmCli]);
  assert.deepEqual(pnpmResolved.profile.args, [realPnpmCli, ...literalArgs]);
  assert.equal(pnpmResolved.shimName, 'pnpm');
  const pnpmOut = await execute(pnpmResolved.profile.executable, pnpmResolved.profile.args, { cwd: pnpmResolved.cwd });
  assert.deepEqual(JSON.parse(pnpmOut.stdout), literalArgs);

  // 3. Augmented cmd-shim with extra batch command MUST still be rejected
  const taintedCmd = path.join(shimDir, 'tainted.cmd');
  await fs.writeFile(
    taintedCmd,
    [
      '@ECHO off',
      'echo side-effect',
      '"%_prog%" "%dp0%\\node_modules\\pnpm\\bin\\pnpm.cjs" %*',
    ].join('\r\n'),
  );
  await assert.rejects(f.resolve('tainted'), { code: 'INVALID_REQUEST', message: /tainted\.cmd.*default_shell/ });

  // 4. Approval freezing preserves prefix_args on replay even after PATH is cleared
  const approvalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-shim-approval-'));
  const hostFixture = await createFixture(path.join(approvalDir, 'fixture'));
  hostFixture.config.grants[0].permission_mode = 'ask';
  const host = await Host.open(hostFixture.config);
  t.after(async () => {
    await host.close();
    const real = await fs.realpath(approvalDir);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-shim-approval-'));
    await fs.rm(real, { recursive: true });
  });
  const execArgs = toolSchemas.commands_exec.parse({
    executable: 'npm',
    args: ['run', 'check'],
    idempotency_key: 'shim-approval-1',
    response_detail: 'full',
  }) as Record<string, unknown>;
  delete execArgs.response_detail;
  const created = host.store.create(
    host.config.grants[0].id,
    'commands_exec',
    String(execArgs.idempotency_key),
    execArgs,
    executionArguments('commands_exec', execArgs),
  );
  host.store.requestApproval(created.operation.id, 'pending-revalidation');
  await host.revalidateApproval(created.operation.id, created.operation.request_hash);
  const op = host.store.localGet(created.operation.id);
  const envelope = host.store.approvalEnvelope(op.id);
  assert.equal(envelope?.resolved_command?.executable, realSiblingNode);
  assert.deepEqual(envelope?.resolved_command?.prefix_args, [realNpmCli]);
  assert.deepEqual(
    (host.store.pendingApprovals()[0].request as { resolved_prefix_args?: string[] }).resolved_prefix_args,
    [realNpmCli],
  );
  process.env[f.key] = '';
  await host.decideApproval(op.id, true, 'approve npm shim');
  await host.commands.running.get(op.id)?.done;
  const done = host.store.localGet(op.id);
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(JSON.parse(String((done.result as { stdout: string }).stdout)), ['run', 'check']);
});

test('commandEffect still classifies npm/pnpm/yarn installs when unwrapped to node.exe + cli script', () => {
  const npmInstall = commandEffect('C:\\Program Files\\nodejs\\node.exe', [
    'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
    'install',
  ]);
  assert.equal(npmInstall.kind, 'dependency_install');
  assert.equal(npmInstall.lifecycle_scripts, true);
  assert.equal(npmInstall.scope_unknown, false);

  const pnpmAdd = commandEffect('C:\\Program Files\\nodejs\\node.exe', [
    'C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs',
    'add',
    '--ignore-scripts',
    'zod',
  ]);
  assert.equal(pnpmAdd.kind, 'dependency_install');
  assert.equal(pnpmAdd.lifecycle_scripts, false);
  assert.equal(pnpmAdd.scope_unknown, false);

  const yarnInstall = commandEffect('/usr/bin/node', ['/opt/yarn/bin/yarn.js', 'install']);
  assert.equal(yarnInstall.kind, 'dependency_install');

  const unrelatedNode = commandEffect('node.exe', ['C:\\repo\\my-npm-cli.js', 'install']);
  assert.equal(unrelatedNode.kind, 'unknown');
});

test('same-conversation same-checkout historical changes_restore succeeds while rejecting foreign checkouts and read-only grants', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-hist-restore-'));
  const f = await createFixture(path.join(dir, 'fixture'));
  f.config.grants[0].permission_mode = 'full_access';

  const turn2Token = randomBytes(32).toString('base64url');
  const foreignToken = randomBytes(32).toString('base64url');
  const readOnlyToken = randomBytes(32).toString('base64url');
  f.config.grants.push(
    {
      ...f.config.grants[0],
      id: 'turn-2-grant',
      token_hash: tokenHash(turn2Token),
      session_id: 'session-turn-2',
      modes: ['read', 'edit', 'execute'],
      permission_mode: 'full_access',
    },
    {
      ...f.config.grants[0],
      id: 'foreign-conv-grant',
      token_hash: tokenHash(foreignToken),
      session_id: 'session-foreign',
      modes: ['read', 'edit', 'execute'],
      permission_mode: 'full_access',
    },
    {
      ...f.config.grants[0],
      id: 'readonly-turn-grant',
      token_hash: tokenHash(readOnlyToken),
      session_id: 'session-readonly',
      modes: ['read'],
      permission_mode: 'read_only',
    },
  );
  const host = await Host.open(f.config);
  t.after(async () => {
    await host.close();
    const real = await fs.realpath(dir);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-hist-restore-'));
    await fs.rm(real, { recursive: true });
  });

  const invoke = async (token: string, tool: string, args: Record<string, unknown>) =>
    (await host.invoke(token, { protocol_version: '0.1', tool, arguments: args }) as { data: any }).data;

  // Turn 1 creates a file via changes_apply
  const apply1 = await invoke(f.token, 'changes_apply', {
    files: [{ path: 'note.txt', expected_hash: null, content: 'turn-1-content\n' }],
    idempotency_key: 'apply-turn-1',
  });
  assert.equal(apply1.status, 'succeeded');
  assert.equal(await fs.readFile(path.join(f.root, 'note.txt'), 'utf8'), 'turn-1-content\n');

  // Turn 1 creates another file whose checkout_id we mark as a foreign checkout
  const applyForeignCheckout = await invoke(f.token, 'changes_apply', {
    files: [{ path: 'other.txt', expected_hash: null, content: 'other-checkout\n' }],
    idempotency_key: 'apply-other-checkout',
  });
  assert.equal(applyForeignCheckout.status, 'succeeded');
  host.store.db
    .prepare('UPDATE operations SET checkout_id=? WHERE id=?')
    .run('foreign-checkout-2', applyForeignCheckout.id);

  // Wire historical authorization only for turn-2-grant and readonly-turn-grant (not foreign-conv-grant)
  host.canReadHistoricalOperation = (grant, operationId) =>
    (grant.id === 'turn-2-grant' || grant.id === 'readonly-turn-grant') &&
    (operationId === apply1.id || operationId === applyForeignCheckout.id);

  // 1. Unrelated conversation grant is rejected
  await assert.rejects(
    invoke(foreignToken, 'changes_restore', {
      operation_id: apply1.id,
      idempotency_key: 'restore-foreign-conv',
    }),
    { code: 'NOT_FOUND' },
  );

  // 2. Read-only grant is rejected even when canReadHistoricalOperation returns true
  await assert.rejects(
    invoke(readOnlyToken, 'changes_restore', {
      operation_id: apply1.id,
      idempotency_key: 'restore-readonly',
    }),
    { code: 'SCOPE_DENIED' },
  );

  // 3. Different checkout is rejected even when canReadHistoricalOperation returns true
  await assert.rejects(
    invoke(turn2Token, 'changes_restore', {
      operation_id: applyForeignCheckout.id,
      idempotency_key: 'restore-foreign-checkout',
    }),
    { code: 'NOT_FOUND' },
  );

  // 4. Same-conversation same-checkout edit grant restores Turn 1's file cleanly
  const restored = await invoke(turn2Token, 'changes_restore', {
    operation_id: apply1.id,
    idempotency_key: 'restore-turn-2',
  });
  assert.equal(restored.status, 'succeeded');
  await assert.rejects(fs.stat(path.join(f.root, 'note.txt')), { code: 'ENOENT' });
});

test('POSIX PATH resolves symlinks but requires executable permission', {skip:windows}, async t => {
  const f = await fixture(t);
  await fs.symlink(f.executable, path.join(f.bin, 'linked-node'));
  assert.equal((await f.resolve('linked-node')).profile.executable, await fs.realpath(f.executable));
  const denied = path.join(f.bin,'not-executable');await fs.writeFile(denied,'not a program');await fs.chmod(denied,0o600);
  await assert.rejects(f.resolve('not-executable'), {code:'SCOPE_DENIED'});
});
