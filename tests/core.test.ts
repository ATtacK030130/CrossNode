import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { createFixture } from '../scripts/fixture.ts';
import { hash, tokenHash } from '../packages/p0-host/src/hash.ts';
import type { HostConfig, ToolName } from '../packages/contracts/src/index.ts';
import { tunnelArguments } from '../packages/agent-host/src/ssh.ts';
import { claudeLaunchSpec, normalizeClaudeEvent } from '../packages/agent-host/src/claude.ts';

async function setup(t: TestContext, edit?: (config: HostConfig) => void) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-test-'));
  const fixture = await createFixture(path.join(parent, 'fixture'));
  edit?.(fixture.config);
  let host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    const actual = await fs.realpath(parent);
    assert.equal(actual, path.resolve(parent));
    assert.equal(path.dirname(parent), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(parent).startsWith('crossnode-test-'));
    await fs.rm(parent, { recursive: true });
  });
  const call = async (tool: ToolName, args: Record<string, unknown> = {}, token = fixture.token) =>
    (await host.invoke(token, { protocol_version: '0.1', tool, arguments: args })) as {
      execution_node_id: string;
      workspace_id: string;
      data: any;
    };
  const wait = async (id: string) => {
    for (let i = 0; i < 150; i++) {
      const result = await call('operations_get', { operation_id: id });
      if (!['accepted', 'running'].includes(result.data.status)) return result.data;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error('Test command did not finish');
  };
  const restart = async () => {
    await host.close();
    host = await Host.open(fixture.config);
    return host;
  };
  return {
    ...fixture,
    get host() {
      return host;
    },
    call,
    wait,
    restart,
  };
}

test('AT-012: UTF-8, BOM, CRLF, Chinese paths and scoped searches', async (t) => {
  const f = await setup(t);
  const bytes = Buffer.from('\uFEFF中文\r\nneedle\r\n');
  await fs.writeFile(path.join(f.root, '中文 file.txt'), bytes);
  const file = (await f.call('files_read', { paths: ['中文 file.txt'] })).data.files[0];
  assert.equal(file.hash, hash(bytes));
  assert.equal(file.bom, true);
  assert.equal(file.line_endings, 'crlf');
  assert.equal(Buffer.from(file.content).compare(bytes), 0);
  const search = await f.call('files_search', { query: 'needle', limit: 10 });
  assert.equal(search.data.matches[0].line, 2);
  const listed = await f.call('files_list', { limit: 2 });
  assert.equal(listed.data.entries.length, 2);
  assert.equal(listed.data.next_offset, 2);
});

test('Discovery honors nested ignore rules, negation and protected paths without treating ignores as read permissions', async (t) => {
  const f = await setup(t);
  await fs.mkdir(path.join(f.root, 'src'));
  await fs.mkdir(path.join(f.root, 'hidden'));
  await fs.writeFile(path.join(f.root, '.gitignore'), '*.log\nhidden/\n');
  await fs.writeFile(path.join(f.root, '.crossnodeignore'), 'omit.txt\n!.env\n');
  await fs.writeFile(path.join(f.root, 'src', '.gitignore'), '!keep.log\n');
  for (const name of [
    'skip.log',
    'omit.txt',
    '.env',
    'src/keep.log',
    'src/drop.log',
    'hidden/file.txt',
  ])
    await fs.writeFile(path.join(f.root, name), 'IGNORE_FIXTURE_NEEDLE');
  const root = (await f.call('files_list')).data.entries.map((e: any) => e.path);
  assert.ok(
    !root.includes('skip.log') &&
      !root.includes('omit.txt') &&
      !root.includes('.env') &&
      !root.includes('hidden'),
  );
  const nested = (await f.call('files_list', { path: 'src' })).data.entries.map((e: any) => e.path);
  assert.ok(nested.includes('src/keep.log'));
  assert.ok(!nested.includes('src/drop.log'));
  assert.equal((await f.call('files_list', { path: 'hidden' })).data.entries.length, 0);
  const search = (await f.call('files_search', { query: 'IGNORE_FIXTURE_NEEDLE' })).data;
  assert.deepEqual(
    search.matches.map((m: any) => m.path),
    ['src/keep.log'],
  );
  assert.equal(
    (await f.call('files_read', { paths: ['skip.log'] })).data.files[0].content,
    'IGNORE_FIXTURE_NEEDLE',
  );
  await assert.rejects(f.call('files_read', { paths: ['.env'] }), { code: 'SCOPE_DENIED' });
});

test('AT-013/031: preview, apply, replay, durable restart and argument conflict', async (t) => {
  const f = await setup(t);
  const file = (await f.call('files_read', { paths: ['arithmetic.mjs'] })).data.files[0];
  const content = 'export function sum(a, b) { return a + b; }\n';
  const args = { files: [{ path: 'arithmetic.mjs', expected_hash: file.hash, content }] };
  const preview = await f.call('changes_preview', args);
  assert.match(preview.data.files[0].diff, /return a \+ b/);
  assert.equal(await fs.readFile(path.join(f.root, 'arithmetic.mjs'), 'utf8'), file.content);
  const applied = (await f.call('changes_apply', { ...args, idempotency_key: 'same-intent' })).data;
  assert.equal(applied.status, 'succeeded');
  await f.restart();
  const replay = (await f.call('changes_apply', { ...args, idempotency_key: 'same-intent' })).data;
  assert.equal(replay.id, applied.id);
  await assert.rejects(
    f.call('changes_apply', {
      files: [{ ...args.files[0], content: 'changed' }],
      idempotency_key: 'same-intent',
    }),
    { code: 'IDEMPOTENCY_CONFLICT' },
  );
});

test('AT-014/017: reject stale edits and restore without overwriting later user changes', async (t) => {
  const f = await setup(t);
  const filename = path.join(f.root, 'arithmetic.mjs');
  const file = (await f.call('files_read', { paths: ['arithmetic.mjs'] })).data.files[0];
  await fs.writeFile(filename, 'user edit\n');
  const stale = (
    await f.call('changes_apply', {
      files: [{ path: 'arithmetic.mjs', expected_hash: file.hash, content: 'agent edit\n' }],
      idempotency_key: 'stale',
    })
  ).data;
  assert.equal(stale.status, 'failed');
  assert.equal(stale.result.error.code, 'VERSION_CONFLICT');
  assert.equal(await fs.readFile(filename, 'utf8'), 'user edit\n');
  const applied = (
    await f.call('changes_apply', {
      files: [
        { path: 'arithmetic.mjs', expected_hash: hash('user edit\n'), content: 'agent edit\n' },
      ],
      idempotency_key: 'valid',
    })
  ).data;
  await fs.writeFile(filename, 'later user edit\n');
  const restore = (
    await f.call('changes_restore', {
      operation_id: applied.id,
      idempotency_key: 'restore-conflict',
    })
  ).data;
  assert.equal(restore.status, 'failed');
  assert.equal(restore.result.error.code, 'VERSION_CONFLICT');
  assert.equal(await fs.readFile(filename, 'utf8'), 'later user edit\n');
});

test('AT-013/017: create-if-absent and conditional restore of a created file', async (t) => {
  const f = await setup(t);
  const args = { files: [{ path: 'new.txt', expected_hash: null, content: 'new\n' }] };
  const applied = (await f.call('changes_apply', { ...args, idempotency_key: 'create' })).data;
  assert.equal(applied.status, 'succeeded');
  const duplicate = (await f.call('changes_apply', { ...args, idempotency_key: 'second-create' }))
    .data;
  assert.equal(duplicate.status, 'failed');
  const restored = (
    await f.call('changes_restore', { operation_id: applied.id, idempotency_key: 'undo-create' })
  ).data;
  assert.equal(restored.status, 'succeeded');
  await assert.rejects(fs.stat(path.join(f.root, 'new.txt')), { code: 'ENOENT' });
});

test('AT-015: multi-file failure remains partial with recoverable preimages', async (t) => {
  const f = await setup(t);
  await fs.writeFile(path.join(f.root, 'a.txt'), 'a');
  await fs.writeFile(path.join(f.root, 'b.txt'), 'b');
  const replace = f.host.files.replace.bind(f.host.files);
  let count = 0;
  f.host.files.replace = async (...args) => {
    if (++count === 2) throw new Error('injected disk failure');
    return replace(...args);
  };
  const op = (
    await f.call('changes_apply', {
      files: [
        { path: 'a.txt', expected_hash: hash('a'), content: 'A' },
        { path: 'b.txt', expected_hash: hash('b'), content: 'B' },
      ],
      idempotency_key: 'two-files',
    })
  ).data;
  assert.equal(op.status, 'partial');
  assert.equal(await fs.readFile(path.join(f.root, 'a.txt'), 'utf8'), 'A');
  assert.equal(await fs.readFile(path.join(f.root, 'b.txt'), 'utf8'), 'b');
  assert.equal(f.host.store.changes(op.id).length, 2);
  assert.equal(
    Buffer.from(f.host.store.changes(op.id)[0].before_bytes as Uint8Array).toString(),
    'a',
  );
});

test('AT-019: traversal, device names, ADS and sensitive files rejected', async (t) => {
  const f = await setup(t);
  await fs.writeFile(path.join(f.root, '.env'), 'PRIVATE');
  for (const filename of [
    '../outside',
    'C:\\Windows\\win.ini',
    '/etc/passwd',
    'a:stream',
    'CON.txt',
    'file.',
    'dir/../file',
    '.env',
    '.ssh/id_rsa',
    'secret.pem',
    'a\u0000b',
  ])
    await assert.rejects(f.call('files_read', { paths: [filename] }), { code: 'SCOPE_DENIED' });
});

test('AT-020: junction and hardlink cannot disclose an outside fixture file', async (t) => {
  const f = await setup(t);
  const outside = path.join(f.base, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'secret.txt'), 'outside');
  await fs.symlink(
    outside,
    path.join(f.root, 'linked-dir'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await fs.link(path.join(outside, 'secret.txt'), path.join(f.root, 'hard.txt'));
  await assert.rejects(f.call('files_read', { paths: ['linked-dir/secret.txt'] }), {
    code: 'PATH_UNSUPPORTED',
  });
  await assert.rejects(f.call('files_read', { paths: ['hard.txt'] }), { code: 'PATH_UNSUPPORTED' });
  assert.equal(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside');
});

test('AT-021: root replacement revokes the old filesystem binding', async (t) => {
  const f = await setup(t);
  await fs.rename(f.root, f.root + '-old');
  await fs.mkdir(f.root);
  await assert.rejects(f.call('workspace_info'), { code: 'SCOPE_DENIED' });
});

test('AT-009/010/028: scoped tokens, revocation, expiration and strict request schema', async (t) => {
  const readToken = randomBytes(32).toString('base64url');
  const expiredToken = randomBytes(32).toString('base64url');
  const f = await setup(t, (config) => {
    config.grants.push({
      ...config.grants[0],
      id: 'read-only',
      session_id: 'other',
      token_hash: tokenHash(readToken),
      modes: ['read'],
      command_profiles: [],
    });
    config.grants.push({
      ...config.grants[0],
      id: 'expired',
      token_hash: tokenHash(expiredToken),
      expires_at: '2020-01-01T00:00:00Z',
    });
  });
  await assert.rejects(f.call('workspace_info', {}, 'invalid'), { code: 'AUTH_REQUIRED' });
  await assert.rejects(f.call('workspace_info', {}, expiredToken), { code: 'GRANT_EXPIRED' });
  await assert.rejects(
    f.call(
      'changes_apply',
      { files: [{ path: 'x.txt', expected_hash: null, content: 'x' }], idempotency_key: 'no' },
      readToken,
    ),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(f.call('workspace_info', { workspace_id: 'other' }));
  f.host.store.revoke('read-only');
  await assert.rejects(f.call('workspace_info', {}, readToken), { code: 'GRANT_REVOKED' });
});

test('AT-009: operations and events remain bound to their session grant', async (t) => {
  const token = randomBytes(32).toString('base64url');
  const f = await setup(t, (config) =>
    config.grants.push({
      ...config.grants[0],
      id: 'other',
      session_id: 'other',
      token_hash: tokenHash(token),
    }),
  );
  const op = (
    await f.call('changes_apply', {
      files: [{ path: 'a.txt', expected_hash: null, content: 'a' }],
      idempotency_key: 'own',
    })
  ).data;
  await assert.rejects(f.call('operations_get', { operation_id: op.id }, token), {
    code: 'NOT_FOUND',
  });
  assert.deepEqual((await f.call('events_list', {}, token)).data.events, []);
});

test('AT-023/026/059: fixed argv, local OS evidence and no inherited secret', async (t) => {
  const previous = process.env.CROSSNODE_TEST_SECRET;
  process.env.CROSSNODE_TEST_SECRET = 'do-not-inherit';
  t.after(() => {
    if (previous === undefined) delete process.env.CROSSNODE_TEST_SECRET;
    else process.env.CROSSNODE_TEST_SECRET = previous;
  });
  const malicious = 'x; echo injected $(whoami) `uname`';
  const f = await setup(t, (config) => {
    config.command_profiles.find((p) => p.id === 'probe')!.args.push(malicious);
  });
  const op = await f.wait(
    (await f.call('commands_start', { profile_id: 'probe', idempotency_key: 'probe' })).data.id,
  );
  assert.equal(op.status, 'succeeded');
  const result = JSON.parse(op.result.stdout);
  assert.equal(result.cwd, f.root);
  assert.equal(result.platform, process.platform);
  assert.equal(result.secretVisible, false);
  assert.deepEqual(result.args, [malicious]);
  await assert.rejects(
    f.call('commands_start', { profile_id: 'arbitrary', idempotency_key: 'denied' }),
    { code: 'SCOPE_DENIED' },
  );
});

test('AT-023/047: failing tests remain failed, never claimed as successful verification', async (t) => {
  const f = await setup(t);
  const op = await f.wait(
    (await f.call('commands_start', { profile_id: 'test', idempotency_key: 'failing-tests' })).data
      .id,
  );
  assert.equal(op.status, 'failed');
  assert.notEqual(op.result.exit_code, 0);
  assert.ok(op.result.stdout.length > 0);
});

test('AT-024/031: cancellation uses live owned process; duplicate start shares operation', async (t) => {
  const f = await setup(t, (config) => {
    config.command_profiles.push({
      id: 'long',
      executable: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      timeout_ms: 5000,
      max_output_bytes: 1024,
    });
    config.grants[0].command_profiles.push('long');
  });
  const first = (await f.call('commands_start', { profile_id: 'long', idempotency_key: 'once' }))
    .data;
  const duplicate = (
    await f.call('commands_start', { profile_id: 'long', idempotency_key: 'once' })
  ).data;
  assert.equal(first.id, duplicate.id);
  assert.equal(f.host.commands.running.size, 1);
  const cancelled = (await f.call('commands_cancel', { operation_id: first.id })).data;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(f.host.commands.running.size, 0);
});

test('AT-023/061: command timeout and output cap are explicit', async (t) => {
  const f = await setup(t, (config) => {
    config.command_profiles.push({
      id: 'timeout',
      executable: process.execPath,
      args: ['-e', "process.stdout.write('x'.repeat(5000));setInterval(()=>{},1000)"],
      timeout_ms: 500,
      max_output_bytes: 1024,
    });
    config.grants[0].command_profiles.push('timeout');
  });
  const op = await f.wait(
    (await f.call('commands_start', { profile_id: 'timeout', idempotency_key: 'timeout' })).data.id,
  );
  assert.equal(op.status, 'failed');
  assert.equal(op.result.timed_out, true);
  assert.equal(op.result.truncated, true);
  assert.ok(Buffer.byteLength(op.result.stdout) <= 1024);
});

test('AT-039/041: unfinished records become unknown without replay', async (t) => {
  const f = await setup(t);
  const before = await fs.readFile(path.join(f.root, 'arithmetic.mjs'), 'utf8');
  const record = f.host.store.create('p0-developer', 'changes_apply', 'crash-window', {
    files: [],
  });
  await f.restart();
  const recovered = (await f.call('operations_get', { operation_id: record.operation.id })).data;
  assert.equal(recovered.status, 'unknown');
  assert.equal(await fs.readFile(path.join(f.root, 'arithmetic.mjs'), 'utf8'), before);
  const events = (await f.call('events_list', {})).data.events;
  assert.ok(events.some((event: any) => event.kind === 'operation.unknown'));
});

test('AT-040: dropped response intent is not reapplied after host restart', async (t) => {
  const f = await setup(t);
  const request = {
    files: [{ path: 'new.txt', expected_hash: null, content: 'once' }],
    idempotency_key: 'lost-response',
  };
  await f.call('changes_apply', request);
  await f.restart();
  const replay = (await f.call('changes_apply', request)).data;
  assert.equal(replay.status, 'succeeded');
  assert.equal(await fs.readFile(path.join(f.root, 'new.txt'), 'utf8'), 'once');
  const rows = f.host.store.db
    .prepare('SELECT count(*) AS count FROM operations WHERE key=?')
    .get('lost-response');
  assert.equal(rows?.count, 1);
});

test('AT-011: HTTP identity and origin restrictions; bridge refuses non-loopback destinations', async (t) => {
  const f = await setup(t);
  const endpoint = await f.host.listen();
  const base = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + f.token },
    body: JSON.stringify({ protocol_version: '0.1', tool: 'workspace_info', arguments: {} }),
  };
  assert.equal(
    (
      await fetch(endpoint + '/v1/invoke', {
        ...base,
        headers: { ...base.headers, Origin: 'https://example.com' },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(endpoint + '/v1/invoke', {
        ...base,
        headers: { 'Content-Type': 'application/json' },
      })
    ).status,
    401,
  );
  const bridge = new BridgeClient({ endpoint, token_file: f.tokenFile });
  assert.equal(
    ((await bridge.call('workspace_info', {})) as any).execution_node_id,
    'windows-local-p0',
  );
  await assert.rejects(
    new BridgeClient({ endpoint: 'http://example.com:1234', token_file: f.tokenFile }).call(
      'workspace_info',
      {},
    ),
    { code: 'INVALID_CONFIG' },
  );
  assert.equal(
    (
      await fetch(endpoint + '/v1/invoke', {
        ...base,
        body: JSON.stringify({ protocol_version: '999', tool: 'workspace_info', arguments: {} }),
      })
    ).status,
    400,
  );
});

test('single host lock prevents recovery against a still-running host', async (t) => {
  const f = await setup(t);
  await assert.rejects(Host.open(f.config), { code: 'BUSY' });
});

test('unknown/partial operations preserve evidence without fencing fresh mutations', async (t) => {
  const f = await setup(t);
  const unknown = f.host.store.create('p0-developer', 'commands_start', 'unconfirmed-start', {
    profile_id: 'probe',
  });
  await f.restart();
  assert.equal(f.host.store.localGet(unknown.operation.id)?.status, 'unknown');
  const edit = (
    await f.call('changes_apply', {
      files: [{ path: 'fresh-mutation.txt', expected_hash: null, content: 'allowed' }],
      idempotency_key: 'new-key-allowed-past-unknown',
    })
  ).data;
  assert.equal(edit.status, 'succeeded');
  const command = (
    await f.call('commands_start', { profile_id: 'probe', idempotency_key: 'new-command' })
  ).data;
  assert.notEqual(command.result?.error?.code, 'STATE_UNKNOWN');
  assert.equal(await fs.readFile(path.join(f.root, 'fresh-mutation.txt'), 'utf8'), 'allowed');
});

test('persisted grant IDs cannot be reassigned to a different session', async (t) => {
  const f = await setup(t);
  await f.host.close();
  const changed = structuredClone(f.config);
  changed.grants[0].session_id = 'different-user-session';
  await assert.rejects(Host.open(changed), { code: 'SCOPE_DENIED' });
});

test('state store cannot be placed inside the agent workspace', async (t) => {
  const f = await setup(t);
  await assert.rejects(Host.open({ ...f.config, state_dir: path.join(f.root, 'state') }), {
    code: 'INVALID_CONFIG',
  });
});

test('SSH builder keeps loopback binding and host checks; no command concatenation', () => {
  const args = tunnelArguments('my-approved-host', 40001, 40002);
  assert.ok(args.includes('StrictHostKeyChecking=yes'));
  assert.ok(args.includes('127.0.0.1:40002:127.0.0.1:40001'));
  assert.equal(args.at(-1), 'my-approved-host');
  for (const host of ['-oProxyCommand=evil', 'host;whoami', 'host with spaces'])
    assert.throws(() => tunnelArguments(host, 40001, 40002));
  assert.throws(() => tunnelArguments('host', 22, 40002));
});

test('Claude launch spec allows user questions and web research while keeping project tools scoped', () => {
  const spec = claudeLaunchSpec({ mcpConfig: path.resolve('mcp.json') });
  assert.equal(spec.args[spec.args.indexOf('--tools') + 1], 'AskUserQuestion,WebSearch,WebFetch,TodoWrite,TaskCreate,TaskUpdate,TaskList,TaskGet,ToolSearch');
  assert.deepEqual(
    spec.args.slice(
      spec.args.indexOf('--allowedTools') + 1,
      spec.args.indexOf('--setting-sources'),
    ),
    ['mcp__crossnode__*', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'ToolSearch', 'WebSearch', 'WebFetch'],
  );
  assert.ok(spec.args.includes('--strict-mcp-config'));
  assert.ok(
    !spec.args.some(
      (arg) =>
        (arg.startsWith('--') && /bypass|dangerously/.test(arg)) || arg === 'bypassPermissions',
    ),
  );
  assert.equal(
    normalizeClaudeEvent({ type: 'result', is_error: true, subtype: 'success' }).status,
    'failed',
  );
  assert.equal(
    normalizeClaudeEvent({ type: 'result', subtype: 'unrecognized' }).status,
    'unverified',
  );
});

test('files_search supports case-insensitive matching and scoped relative directories or files', async (t) => {
  const f = await setup(t);
  await fs.mkdir(path.join(f.root, 'sub', 'deep'), { recursive: true });
  await fs.writeFile(path.join(f.root, 'root.ts'), 'TargetMarker\n');
  await fs.writeFile(path.join(f.root, 'sub', 'one.ts'), 'targetmarker\n');
  await fs.writeFile(path.join(f.root, 'sub', 'deep', 'two.ts'), 'TARGETMARKER\n');
  await fs.writeFile(path.join(f.root, '.env'), 'TARGETMARKER\n');

  const sensitive = (await f.call('files_search', { query: 'TargetMarker' })).data;
  assert.deepEqual(sensitive.matches.map((m: any) => m.path), ['root.ts']);

  const insensitive = (await f.call('files_search', { query: 'TargetMarker', case_sensitive: false })).data;
  assert.deepEqual(
    insensitive.matches.map((m: any) => m.path).sort(),
    ['root.ts', 'sub/deep/two.ts', 'sub/one.ts'],
  );

  const scopedDir = (await f.call('files_search', { query: 'targetmarker', path: 'sub', case_sensitive: false })).data;
  assert.deepEqual(
    scopedDir.matches.map((m: any) => m.path).sort(),
    ['sub/deep/two.ts', 'sub/one.ts'],
  );

  const scopedFile = (await f.call('files_search', { query: 'targetmarker', path: 'sub/deep/two.ts', case_sensitive: false })).data;
  assert.deepEqual(scopedFile.matches.map((m: any) => m.path), ['sub/deep/two.ts']);
  assert.equal(scopedFile.files_scanned, 1);

  await assert.rejects(f.call('files_search', { query: 'TARGETMARKER', path: '.env' }), { code: 'SCOPE_DENIED' });
});
