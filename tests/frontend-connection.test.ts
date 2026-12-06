import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  frontendHostConfig,
  interactiveClaudeScript,
  enableClaudeWebTools,
  trustedFingerprint,
  frontendConnectionBase,
} from '../scripts/frontend-connection.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { secureDirectory } from '../scripts/fixture.ts';
import { inside } from '../packages/p0-host/src/files.ts';
import { prepareFreshFrontend, validateFreshFrontend } from '../scripts/frontend-fresh.ts';
import {
  frontendProjectIdentity,
  readFrontendProject,
  rememberFrontendProject,
  lockFrontendProject,
} from '../scripts/frontend-project.ts';
import { createServer } from 'node:http';
import os from 'node:os';

test('frontend bridge reads the real local handoff documents and revokes HTTP access', async () => {
  let parent = frontendConnectionBase('crossnode-frontend-test-' + randomUUID());
  await fs.mkdir(parent, { recursive: true });
  await secureDirectory(parent);
  parent = await fs.realpath(parent);
  const runtimeParent = path.dirname(parent);
  const root = fileURLToPath(new URL('..', import.meta.url));
  assert.equal(inside(root, parent), false, 'production connection state must be outside project');
  assert.equal(inside(parent, root), false);
  const token = randomBytes(32).toString('base64url');
  const tokenFile = path.join(parent, 'token');
  await fs.writeFile(tokenFile, token, { mode: 0o600 });
  const config = frontendHostConfig(
    root,
    parent,
    token,
    new Date(Date.now() + 60000).toISOString(),
  );
  await assert.rejects(
    Host.open({ ...config, state_dir: path.join(root, '.crossnode', 'invalid-nested-state') }),
    /State and workspace must be separate/,
  );
  const host = await Host.open(config);
  try {
    const endpoint = await host.listen();
    const bridgeFile = path.join(parent, 'bridge.json');
    await fs.writeFile(bridgeFile, JSON.stringify({ endpoint, token_file: tokenFile }));
    const bridge = new BridgeClient({ endpoint, token_file: tokenFile });
    const workspace = (await bridge.call('workspace_info', {})) as any;
    assert.equal(workspace.workspace_id, 'crossnode-frontend');
    const response = (await bridge.call('files_read', {
      paths: ['FRONTEND_HANDOFF.md', 'docs/BACKEND_API.md'],
    })) as any;
    assert.equal(response.data.files.length, 2);
    assert.match(response.data.files[0].content, /CrossnodeClient/);
    assert.match(response.data.files[1].content, /sessions.create/);
    await assert.rejects(bridge.call('files_read', { paths: ['../package.json'] }));
    await assert.rejects(
      bridge.call('commands_start', { profile_id: 'shell', idempotency_key: 'deny-shell' }),
    );
    assert.deepEqual(config.grants[0].command_profiles, ['build_frontend', 'check']);
    const runProbe = () =>
      promisify(execFile)(
        process.execPath,
        [
          path.join(root, 'scripts/probe-frontend-mcp.mjs'),
          path.join(root, 'dist/remote/crossnode-mcp.mjs'),
          bridgeFile,
        ],
        { windowsHide: true, timeout: 20000 },
      );
    const probe = JSON.parse((await runProbe()).stdout);
    assert.equal(probe.status, 'CROSSNODE_MCP_CHECK_PASSED');
    assert.equal(probe.handoff_documents_read, true);
    assert.equal(probe.platform, process.platform);
    assert.equal(probe.model_called, false);
    host.store.revoke('frontend');
    await assert.rejects(bridge.call('workspace_info', {}));
    await assert.rejects(runProbe(), (error: any) =>
      /Local project access was denied or expired/.test(error.stderr),
    );
  } finally {
    await host.close();
    assert.equal(await fs.realpath(parent), path.resolve(parent));
    assert.equal(path.dirname(await fs.realpath(parent)), runtimeParent);
    assert.ok(path.basename(parent).startsWith('crossnode-frontend-test-'));
    await fs.rm(parent, { recursive: true });
  }
});

test('frontend connection only pins an existing host key and prepares a fresh scoped Claude', () => {
  const key = Buffer.from('test-key');
  const known =
    'other ssh-ed25519 ' +
    key.toString('base64') +
    '\n192.0.2.10 ssh-ed25519 ' +
    key.toString('base64');
  assert.equal(
    trustedFingerprint(known, '192.0.2.10'),
    'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, ''),
  );
  assert.throws(() => trustedFingerprint(known, 'untrusted'));
  assert.throws(() =>
    trustedFingerprint(
      '@revoked 192.0.2.10 ssh-ed25519 ' + key.toString('base64'),
      '192.0.2.10',
    ),
  );
  const launcher = interactiveClaudeScript(
    '/home/dev/frontend-test',
    '/home/dev/.local/bin/claude',
  );
  assert.match(launcher, /--strict-mcp-config/);
  assert.match(launcher, /--tools' 'WebSearch,WebFetch'/);
  assert.match(launcher, /--allowedTools' 'mcp__crossnode__\*' 'WebSearch' 'WebFetch'/);
  assert.doesNotMatch(launcher, /--tools' '(?:default|Bash|Read|Edit|Write)/);
  assert.match(launcher, /mcp__crossnode__workspace_info/);
  assert.match(launcher, /mcp__crossnode__files_read/);
  assert.match(launcher, /"\$@"/);
  assert.match(launcher, /probe-frontend-mcp\.mjs/);
  assert.ok(launcher.indexOf('probe-frontend-mcp.mjs') < launcher.indexOf('\nexec '));
  assert.doesNotMatch(launcher, /dangerously-skip|'-p'|session-remote-api-smoke/);
  const fresh = interactiveClaudeScript('/home/dev/fresh', '/home/dev/.local/bin/claude', true);
  assert.doesNotMatch(fresh, /resume\/continue is disabled|exit 2/);
  assert.match(fresh, /resume this workspace/);
  assert.match(fresh, /independent frontend redesign/);
  const old = fresh
    .replace("'--tools' 'WebSearch,WebFetch'", "'--tools' ''")
    .replace(
      "'--allowedTools' 'mcp__crossnode__*' 'WebSearch' 'WebFetch' '--setting-sources'",
      "'--allowedTools' 'mcp__crossnode__*' '--setting-sources'",
    );
  const upgraded = enableClaudeWebTools(old);
  assert.equal(upgraded.changed, true);
  assert.equal(upgraded.script, fresh);
  assert.equal(enableClaudeWebTools(upgraded.script).changed, false);
  assert.throws(() => enableClaudeWebTools('unrelated startup script'));
});

test('persistent frontend identity keeps the adopted project directory and rejects parallel bridges', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-binding-'));
  try {
    const a = frontendProjectIdentity(
      path.join(parent, 'project'),
      'server',
      '/home/dev/projects',
      path.join(parent, 'bindings'),
    );
    const b = frontendProjectIdentity(
      path.join(parent, 'project'),
      'server',
      '/home/dev/projects',
      path.join(parent, 'bindings'),
    );
    assert.equal(a.defaultDirectory, b.defaultDirectory);
    assert.notEqual(
      a.key,
      frontendProjectIdentity(path.join(parent, 'other'), 'server', '/home/dev/projects').key,
    );
    const adopted = '/home/dev/projects/frontend-6d75beec-f073-4839-9a1c-1dbe6ba3fad2';
    await rememberFrontendProject(a, adopted);
    assert.equal(await readFrontendProject(b), adopted);
    await assert.rejects(
      rememberFrontendProject(a, '/home/dev/projects/frontend-1111111111111111'),
    );
    const release = await lockFrontendProject(a);
    await assert.rejects(lockFrontendProject(b), /already has an active bridge/);
    await release();
    await (
      await lockFrontendProject(b)
    )();
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('existing MCP client follows the replaced endpoint file and capability without a new conversation', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-endpoint-'));
  const servers = [] as ReturnType<typeof createServer>[];
  try {
    const endpoint = path.join(parent, 'endpoint.json'),
      token = path.join(parent, 'token');
    const client = new BridgeClient({ endpoint_file: endpoint, token_file: token });
    for (let i = 0; i < 2; i++) {
      const capability = 'safe-test-token-' + String(i).repeat(40);
      const server = createServer((req, res) => {
        assert.equal(req.headers.authorization, 'Bearer ' + capability);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, result: { connection: i } }));
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address() as { port: number };
      await fs.writeFile(
        endpoint,
        JSON.stringify({ endpoint: 'http://127.0.0.1:' + address.port }),
      );
      await fs.writeFile(token, capability);
      assert.deepEqual(await client.call('workspace_info', {}), { connection: i });
    }
  } finally {
    await Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('Independent redesign exposes blank frontend and contracts, excluding original UI and design history', async () => {
  const source = fileURLToPath(new URL('..', import.meta.url));
  const prepared = await prepareFreshFrontend(source);
  let host: Host | undefined;
  try {
    await validateFreshFrontend(prepared.project);
    assert.equal(inside(source, prepared.project), false);
    assert.deepEqual(
      (await fs.readdir(path.join(prepared.project, 'packages/workbench/src'))).sort(),
      ['app.tsx', 'index.html'],
    );
    for (const excluded of [
      'PROJECT_DESIGN.md',
      'DELIVERY_PLAN.md',
      'IMPLEMENTATION_STATUS.md',
      '.git',
      'dist',
      'docs/CLAUDE_FEEDBACK_FIXES.md',
      'packages/workbench/src/app.css',
      'packages/workbench/src/mark.svg',
    ])
      await assert.rejects(fs.access(path.join(prepared.project, excluded)));
    const token = randomBytes(32).toString('base64url');
    const config = frontendHostConfig(
      prepared.project,
      path.join(prepared.base, 'host-state'),
      token,
      new Date(Date.now() + 60000).toISOString(),
    );
    await fs.mkdir(config.state_dir);
    host = await Host.open(config);
    const read = (paths: string[]) =>
      host!.invoke(token, { protocol_version: '0.1', tool: 'files_read', arguments: { paths } });
    await read(['FRONTEND_HANDOFF.md', 'docs/BACKEND_API.md', 'packages/client/src/types.ts']);
    await read(['docs/NATIVE_AGENT_CONFIGURATION.md', 'docs/EXTENSION_BACKEND.md']);
    await read(['packages/connection-service/src/control.ts', 'scripts/installed-update-state.ts']);
    await fs.access(path.join(prepared.project, 'packages/extensions/src/contracts.ts'));
    await assert.rejects(read(['../integration.json']), { code: 'SCOPE_DENIED' });
    await assert.rejects(read([path.join(source, 'packages/workbench/src/app.tsx')]), {
      code: 'SCOPE_DENIED',
    });
    await assert.rejects(read(['node_modules/../package.json']), { code: 'SCOPE_DENIED' });
    const brief = await fs.readFile(path.join(prepared.project, 'FRONTEND_HANDOFF.md'), 'utf8');
    assert.match(brief, /Choose your own information architecture/);
    assert.doesNotMatch(brief, /#b|sidebar|amber|charcoal|8px|page-overview|shell\.tsx/i);
    await promisify(execFile)(
      process.execPath,
      [path.join(source, 'node_modules/typescript/bin/tsc'), '--noEmit'],
      { cwd: prepared.project, windowsHide: true, timeout: 30000 },
    );
    await promisify(execFile)(
      process.execPath,
      [path.join(prepared.project, 'scripts/build-workbench.ts')],
      { cwd: prepared.project, windowsHide: true, timeout: 30000 },
    );
  } finally {
    await host?.close();
    assert.equal(await fs.realpath(prepared.base), path.resolve(prepared.base));
    assert.equal(path.basename(path.dirname(prepared.base)), 'connections');
    assert.equal(inside(source, prepared.base), false);
    assert.ok(path.basename(prepared.base).startsWith('redesign-'));
    await fs.rm(prepared.base, { recursive: true });
  }
});
