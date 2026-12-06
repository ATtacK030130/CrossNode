import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { procedures, rpcSchema } from '../packages/coordinator/src/contracts.ts';
import { publicError } from '../packages/contracts/src/index.ts';
import { seedLegacyApproval } from './helpers/legacy-approval.ts';

async function setup(t: TestContext, withAssetFixture = false) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-contract-fix-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].approval_tools = ['changes_apply', 'browser_action'];
  fixture.config.grants.push({
    ...fixture.config.grants[0],
    id: 'other-agent',
    session_id: 'other-session',
    token_hash: tokenHash('other-test-token-with-at-least-32-characters'),
  });
  const host = await Host.open(fixture.config);
  await host.listen();
  let assetsRoot: string | undefined;
  if (withAssetFixture) {
    // Static serving must be tested without relying on obsolete files left in a developer's dist.
    assetsRoot = path.join(directory, 'static');
    await fs.mkdir(path.join(assetsRoot, 'assets'), { recursive: true });
    await fs.mkdir(path.join(assetsRoot, 'chunks'), { recursive: true });
    await fs.writeFile(path.join(assetsRoot, 'index.html'), '<!doctype html><html><head></head><body>ok</body></html>');
    await fs.writeFile(path.join(assetsRoot, 'assets', 'fixture.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>');
    await fs.writeFile(path.join(assetsRoot, 'chunks', 'feature-ABCD1234.js'), 'export default 1;\n');
    await fs.writeFile(path.join(assetsRoot, 'app.js.map'), '{"version":3}');
    await fs.writeFile(path.join(directory, 'package.json'), '{"name":"must-not-be-served"}');
  }
  const server = new WorkbenchServer(host, {
    assetsRoot,
    connectionServiceDirectory: path.join(directory, 'unused-connection-service'),
  });
  t.after(async () => {
    await server.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-contract-fix-'));
    await fs.rm(directory, { recursive: true });
  });
  const backend = server.backend;
  const call = async (
    method: Procedure,
    params: Record<string, unknown> = {},
    request_id = randomUUID(),
  ) =>
    ((await backend.invoke({ api_version: '1', method, params, request_id })) as { data: any })
      .data;
  const agent = async (tool: string, args: Record<string, unknown>) =>
    (
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      }
    ).data;
  const owner = async (tool: string, args: Record<string, unknown>) =>
    (
      await call('tools.invoke', {
        project_id: 'p0-workspace',
        request: { protocol_version: '0.1', tool, arguments: args },
      })
    ).data;
  return { ...fixture, directory, host, server, backend, call, agent, owner };
}

test('project close is absent from the public contract and RPC cannot stop an open project', async (t) => {
  const f = await setup(t);
  const request = {
    api_version: '1',
    request_id: randomUUID(),
    method: 'projects.close',
    params: { project_id: f.config.workspace.id },
  };
  assert.equal(Object.hasOwn(procedures, 'projects.close'), false);
  assert.equal(rpcSchema.safeParse(request).success, false);
  await assert.rejects(
    f.backend.invoke(request),
    (error) => publicError(error).code === 'INVALID_REQUEST',
  );
  assert.equal(f.host.closed, false);
  const project = await f.call('projects.get', { project_id: f.config.workspace.id });
  assert.equal(project.open, true);
  assert.equal(Object.hasOwn(project, 'can_close'), false);
});

test('Historical approval lists mask content; legacy decisions preserve the exact executable request', async (t) => {
  const f = await setup(t),
    project_id = 'p0-workspace';
  const secret = 'test-private-file-content';
  const pending = await seedLegacyApproval(f.host,f.host.config.grants[0],'changes_apply', {
    idempotency_key: 'review-file',
    files: [{ path: 'review.txt', expected_hash: null, content: secret }],
  });
  assert.equal(pending.status, 'awaiting_approval');
  const list = await f.call('approvals.list', { project_id });
  assert.equal(JSON.stringify(list).includes(secret), false);
  assert.equal(list[0].content_redacted, true);
  assert.equal(list[0].session_id, 'p0-session');
  assert.equal(list[0].execution_node_id, f.config.node_id);
  const summary = await f.call('approvals.get', { project_id, operation_id: pending.id });
  assert.equal(summary.request.files[0].content, undefined);
  const full = await f.call('approvals.get', {
    project_id,
    operation_id: pending.id,
    reveal_content: true,
  });
  assert.equal(full.request.files[0].content, secret);
  assert.equal(full.content_redacted, false);
  assert.equal(JSON.stringify(f.host.store.localEvents()).includes(secret), false);
  const applied = await f.call('approvals.decide', {
    project_id,
    operation_id: pending.id,
    approved: true,
    note: 'Reviewed the exact content',
  });
  assert.equal(applied.data.status, 'succeeded');
  assert.equal(await fs.readFile(path.join(f.root, 'review.txt'), 'utf8'), secret);

  // The browser executor is deterministic here: verify the real approval/operation
  // pipeline keeps its input while masking an echoed value in durable results.
  let executed = '';
  f.host.scopedResourceTool = async (_grant, _tool, args) => {
    executed = String(args.value);
    return { text: 'Echo: ' + executed, nested: [{ text: executed }] };
  };
  const password = 'test-browser-secret-7381';
  const browser = await seedLegacyApproval(f.host,f.host.config.grants[0],'browser_action', {
    browser_id: 'test-browser',
    action: 'fill',
    selector: '#password',
    value: password,
    idempotency_key: 'review-browser',
  });
  const masked = await f.call('approvals.list', { project_id });
  assert.equal(masked[0].request.value_redacted, true);
  assert.equal(JSON.stringify(masked).includes(password), false);
  const done = await f.call('approvals.decide', {
    project_id,
    operation_id: browser.id,
    approved: true,
    note: 'Approve masked input',
  });
  assert.equal(executed, password);
  assert.equal(done.data.status, 'succeeded');
  assert.equal(JSON.stringify(done).includes(password), false);
  assert.equal(
    String(
      f.host.store.db.prepare('SELECT result_json FROM operations WHERE id=?').get(browser.id)
        ?.result_json,
    ).includes(password),
    false,
  );
  const grants = await f.call('grants.list', { project_id });
  assert.deepEqual(grants[0].command_profiles, ['test', 'probe']);
  assert.deepEqual(grants[0].approval_tools, ['changes_apply', 'browser_action']);
});

test('Owner can page Agent output while another Agent cannot; snapshots omit bulk output', async (t) => {
  const f = await setup(t),
    project_id = 'p0-workspace';
  const command = await f.agent('commands_start', {
    profile_id: 'probe',
    idempotency_key: 'agent-probe',
  });
  await f.host.commands.running.get(command.id)?.done;
  for (const tool of ['commands_status', 'changes_get', 'operations_get']) {
    assert.equal((await f.owner(tool, { operation_id: command.id })).id, command.id);
    await assert.rejects(
      f.host.invoke('other-test-token-with-at-least-32-characters', {
        protocol_version: '0.1',
        tool,
        arguments: { operation_id: command.id },
      }),
      { code: 'NOT_FOUND' },
    );
  }
  let stdout = '',
    offset = 0;
  for (;;) {
    const chunk = await f.owner('commands_output', {
      operation_id: command.id,
      stdout_offset: offset,
      stderr_offset: 0,
      limit: 32,
    });
    stdout += chunk.stdout;
    offset = chunk.next_stdout_offset;
    if (chunk.stdout.length < 32) break;
  }
  assert.match(stdout, /CROSSNODE_LOCAL_EXECUTION/);
  await assert.rejects(
    f.host.invoke('other-test-token-with-at-least-32-characters', {
      protocol_version: '0.1',
      tool: 'commands_output',
      arguments: { operation_id: command.id },
    }),
    { code: 'NOT_FOUND' },
  );
  const big = f.host.store.create('p0-developer', 'commands_start', 'large-output', {}).operation;
  f.host.store.finish(big.id, 'succeeded', {
    stdout: 'x'.repeat(200000),
    stderr: '',
    exit_code: 0,
  });
  const snapshot = await f.call('projects.inspect', { project_id });
  assert.ok(JSON.stringify(snapshot).length < 20000);
  assert.equal(snapshot.operations[0].output_omitted, true);
  const output = await f.owner('commands_output', {
    operation_id: big.id,
    stdout_offset: 199990,
    limit: 32,
  });
  assert.equal(output.stdout, 'x'.repeat(10));
  const first = await f.call('operations.page', { project_id, limit: 1 });
  const second = await f.call('operations.page', {
    project_id,
    before: first.next_cursor,
    limit: 1,
  });
  assert.equal(first.operations[0].id, big.id);
  assert.equal(second.operations[0].id, command.id);
  assert.equal(second.next_cursor, null);
});

test('Slow mutations do not block polling; lifecycle operations remain serialized and reads do not reopen projects', async (t) => {
  const f = await setup(t);
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const original = f.backend.backups.create.bind(f.backend.backups);
  f.backend.backups.create = async (...args) => {
    started();
    await gate;
    return original(...args);
  };
  const requestId = randomUUID();
  const slow = f.call('backups.create', {}, requestId);
  await entered;
  try {
    const result = await Promise.race([
      f.call('projects.inspect', { project_id: 'p0-workspace' }),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error('Polling blocked behind backup')), 1000);
        timer.unref();
      }),
    ]);
    assert.equal(result.workspace.id, 'p0-workspace');
    await assert.rejects(f.call('projects.get', { project_id: 'missing' }, requestId), {
      code: 'NOT_FOUND',
    });
    assert.equal(
      f.backend.db
        .prepare('SELECT status FROM management_requests WHERE request_id=?')
        .get(requestId)?.status,
      'accepted',
    );
  } finally {
    release();
  }
  await slow;
  const root = path.join(f.directory, 'second');
  await fs.mkdir(root);
  await f.call('projects.register', { id: 'second', name: 'Second', root });
  await f.backend.requireOpen('second').close();
  f.backend.hosts.delete('second');
  assert.equal((await f.call('projects.get', { project_id: 'second' })).open, false);
  await assert.rejects(f.call('projects.inspect', { project_id: 'second' }), {
    code: 'PROJECT_CLOSED',
  });
  assert.equal(f.backend.hosts.has('second'), false);
  const primary = await f.call('projects.get', { project_id: 'p0-workspace' });
  assert.equal(Object.hasOwn(primary, 'is_primary'), false);
  assert.equal(Object.hasOwn(primary, 'can_close'), false);
  await f.call('projects.open', { project_id: 'second' });
  assert.equal(f.backend.hosts.has('second'), true);
});

test('Node deregistration preserves history, rejects connected removal and retires the old identity', async (t) => {
  const f = await setup(t);
  const node = {
    id: 'test-node',
    name: 'Test',
    host: '127.0.0.1',
    username: 'dev',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_root: '/home/dev/test',
    remote_claude: '/usr/bin/claude',
  };
  await f.call('nodes.register', node);
  // No network connection is made: this sentinel exercises the lifecycle guard.
  f.backend.nodes.live.set(node.id, {} as never);
  try {
    await assert.rejects(f.call('nodes.remove', { node_id: node.id }), { code: 'BUSY' });
  } finally {
    f.backend.nodes.live.delete(node.id);
  }
  assert.equal((await f.call('nodes.remove', { node_id: node.id })).remote_files_deleted, false);
  assert.equal((await f.call('nodes.list')).length, 0);
  await assert.rejects(f.call('nodes.register', node), { code: 'VERSION_CONFLICT' });
});

test('Session SSE authenticates the owner, replays by cursor, follows new events and serves safe assets', async (t) => {
  const f = await setup(t, true);
  const now = new Date().toISOString();
  f.backend.db
    .prepare(
      'INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      'synthetic-session',
      'p0-workspace',
      'local',
      'p0-developer',
      'claude',
      'synthetic-key',
      'hash',
      '{}',
      'succeeded',
      now,
      now,
    );
  const event = (kind: string) =>
    Number(
      f.backend.db
        .prepare(
          'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
        )
        .run('synthetic-session', kind, '{}', now).lastInsertRowid,
    );
  const first = event('session.running'),
    second = event('session.succeeded');
  const launch = await f.server.listen();
  const endpoint =
    launch.endpoint + '/api/v1/session-events?session_id=synthetic-session&after=' + first;
  assert.equal((await fetch(endpoint, { headers: { 'X-Crossnode-Control': '1' } })).status, 401);
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const headers = { cookie, 'X-Crossnode-Control': '1' };
  const controller = new AbortController();
  const response = await fetch(endpoint, { headers, signal: controller.signal });
  assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = response.body!.getReader();
  const nextFrame = async (needle: string) => {
    let text = '';
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      while (!text.includes(needle)) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('Stream ended before expected event');
        text += new TextDecoder().decode(chunk.value);
      }
      return text;
    } finally {
      clearTimeout(timeout);
    }
  };
  try {
    const replay = await nextFrame('session.succeeded');
    assert.match(replay, new RegExp('id: ' + second));
    assert.equal(replay.includes('session.running'), false);
    event('session.evidence_added');
    assert.match(await nextFrame('session.evidence_added'), /event: session/);
  } finally {
    await reader.cancel();
    controller.abort();
  }
  const missing = await fetch(launch.endpoint + '/api/v1/session-events?session_id=missing', {
    headers,
  });
  assert.equal(missing.status, 404);
  assert.equal((await fetch(launch.endpoint + '/assets/fixture.svg')).status, 401);
  const mark = await fetch(launch.endpoint + '/assets/fixture.svg', { headers });
  assert.equal(mark.status, 200);
  assert.equal(mark.headers.get('content-type'), 'image/svg+xml');
  assert.equal(mark.headers.get('cache-control'), 'no-store');
  const indexPage = await fetch(launch.endpoint + '/', { headers });
  assert.equal(indexPage.status, 200);
  assert.equal(indexPage.headers.get('cache-control'), 'no-store');
  const hashedChunk = await fetch(launch.endpoint + '/chunks/feature-ABCD1234.js', { headers });
  assert.equal(hashedChunk.status, 200);
  assert.equal(hashedChunk.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.match(mark.headers.get('content-security-policy')!, /font-src 'self'/);
  assert.match(mark.headers.get('content-security-policy')!, /img-src 'self' data: blob:/);
  assert.equal((await fetch(launch.endpoint + '/app.js.map', { headers })).status, 404);
  assert.equal(
    (await fetch(launch.endpoint + '/assets/%2e%2e%2f%2e%2e%2fpackage.json', { headers })).status,
    404,
  );
});
