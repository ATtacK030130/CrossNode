import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
const run = promisify(execFile);
test('Managed worktree comparison preserves original dirty edits and integrates only the reviewed versions', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-workspaces-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-workspaces-'));
    await fs.rm(directory, { recursive: true });
  });
  const git = (args: string[]) => run('git', args, { cwd: f.root, windowsHide: true });
  await git(['init']);
  await git(['config', 'user.name', 'Crossnode']);
  await git(['config', 'user.email', 'fixture@example.invalid']);
  await git(['add', '.']);
  await git(['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'fixture']);
  await fs.writeFile(path.join(f.root, 'user-draft.txt'), 'preserve this untracked draft');
  const call = async (method: Procedure, params: Record<string, unknown>) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  const worktree = await call('workspaces.create', {
    project_id: 'p0-workspace',
    id: 'isolated',
    root: path.join(directory, 'isolated'),
  });
  assert.equal(worktree.includes_uncommitted_changes, false);
  assert.equal(
    await fs.readFile(path.join(f.root, 'user-draft.txt'), 'utf8'),
    'preserve this untracked draft',
  );
  const name = 'arithmetic.mjs';
  await fs.writeFile(path.join(worktree.root, name), 'export function sum(a,b){return a+b;}\n');
  const plan = await call('workspaces.compare', {
    project_id: 'p0-workspace',
    workspace_id: 'isolated',
    paths: [name],
  });
  assert.equal(plan.files[0].conflict, false);
  const args = {
    project_id: 'p0-workspace',
    workspace_id: 'isolated',
    paths: [name],
    inspection_hash: plan.inspection_hash,
    idempotency_key: 'integrate-reviewed',
  };
  const integrated = await call('workspaces.integrate', args);
  assert.equal(integrated.data.status, 'succeeded');
  assert.equal((await call('workspaces.integrate', args)).data.id, integrated.data.id);
  await fs.writeFile(path.join(worktree.root, name), 'another source edit');
  const conflict = await call('workspaces.compare', {
    project_id: 'p0-workspace',
    workspace_id: 'isolated',
    paths: [name],
  });
  assert.equal(conflict.files[0].conflict, true);
  await assert.rejects(
    call('workspaces.integrate', {
      ...args,
      inspection_hash: conflict.inspection_hash,
      idempotency_key: 'conflicting-integrate',
    }),
    { code: 'VERSION_CONFLICT' },
  );
  assert.match(await fs.readFile(path.join(f.root, name), 'utf8'), /a\+b/);
});
test('Registered development service starts once, serves loopback health, and stops its owned job', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-services-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-services-'));
    await fs.rm(directory, { recursive: true });
  });
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((r) => probe.close(() => r()));
  const call = async (method: Procedure, params: Record<string, unknown>) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  const html =
    '<html><head><title>Isolated fixture</title></head><body><label>Name <input id="name"></label><button id="apply" onclick="document.getElementById(\'result\').textContent=document.getElementById(\'name\').value">Apply</button><p id="result">Waiting</p><img src="http://127.0.0.1:1/blocked"></body></html>';
  await call('commands.register', {
    project_id: 'p0-workspace',
    profile: {
      id: 'serve',
      executable: process.execPath,
      args: [
        '-e',
        `require('node:http').createServer((q,s)=>{s.setHeader('Content-Type','text/html');s.end(${JSON.stringify(html)})}).listen(${port},'127.0.0.1')`,
      ],
      timeout_ms: 1000,
      max_output_bytes: 4096,
    },
  });
  await call('services.register', {
    project_id: 'p0-workspace',
    id: 'dev-server',
    profile_id: 'serve',
    url: 'http://127.0.0.1:' + port,
    max_duration_ms: 60000,
  });
  const args = {
    project_id: 'p0-workspace',
    service_id: 'dev-server',
    idempotency_key: 'serve-once',
  };
  const first = await call('services.start', args);
  assert.equal((await call('services.start', args)).id, first.id);
  let health;
  for (let i = 0; i < 30; i++) {
    health = await call('services.health', {
      project_id: 'p0-workspace',
      service_id: 'dev-server',
    });
    if (health.healthy) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(health.healthy, true);
  assert.equal(
    host.commands.running.size,
    0,
    'A managed development service must not consume the file-mutation command lane.',
  );
  const browser = await call('browsers.create', {
    project_id: 'p0-workspace',
    id: 'isolated-browser',
    service_id: 'dev-server',
  });
  assert.equal(browser.title, 'Isolated fixture');
  await call('browsers.action', {
    project_id: 'p0-workspace',
    browser_id: 'isolated-browser',
    action: 'fill',
    selector: '#name',
    value: 'Crossnode verified',
    idempotency_key: 'fill-once',
  });
  const clickArgs = {
    project_id: 'p0-workspace',
    browser_id: 'isolated-browser',
    action: 'click',
    selector: '#apply',
    idempotency_key: 'click-once',
  };
  const clicked = await call('browsers.action', clickArgs);
  assert.match(clicked.data.result.text, /Crossnode verified/);
  assert.equal((await call('browsers.action', clickArgs)).data.id, clicked.data.id);
  const navigation = await call('browsers.navigate', {
    project_id: 'p0-workspace',
    browser_id: 'isolated-browser',
    url: 'http://127.0.0.1:1/blocked',
    idempotency_key: 'blocked-nav',
  });
  assert.equal(navigation.data.result.error.code, 'SCOPE_DENIED');
  await assert.rejects(
    host.invoke(f.token, {
      protocol_version: '0.1',
      tool: 'browser_snapshot',
      arguments: { browser_id: 'isolated-browser' },
    }),
    { code: 'SCOPE_DENIED' },
  );
  const grant = await call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'browser-test',
    modes: ['read'],
    browser_ids: ['isolated-browser'],
  });
  const config = JSON.parse(await fs.readFile(grant.bridge_config_file, 'utf8'));
  const token = (await fs.readFile(config.token_file, 'utf8')).trim();
  assert.match(
    (
      (await host.invoke(token, {
        protocol_version: '0.1',
        tool: 'browser_snapshot',
        arguments: { browser_id: 'isolated-browser' },
      })) as any
    ).data.text,
    /Crossnode verified/,
  );
  await assert.rejects(
    host.invoke(token, {
      protocol_version: '0.1',
      tool: 'browser_action',
      arguments: {
        browser_id: 'isolated-browser',
        action: 'click',
        selector: '#apply',
        idempotency_key: 'denied-action',
      },
    }),
    { code: 'SCOPE_DENIED' },
  );
  const events = await call('browsers.events', {
    project_id: 'p0-workspace',
    browser_id: 'isolated-browser',
  });
  assert.ok(events.events.some((e: any) => e.kind === 'request.blocked'));
  const screenshot = await call('browsers.screenshot', {
    project_id: 'p0-workspace',
    browser_id: 'isolated-browser',
  });
  const content = await call('artifacts.read', {
    project_id: 'p0-workspace',
    artifact_id: screenshot.id,
  });
  assert.equal(
    Buffer.from(content.content, 'base64').subarray(0, 8).toString('hex'),
    '89504e470d0a1a0a',
  );
  await call('browsers.close', { project_id: 'p0-workspace', browser_id: 'isolated-browser' });
  await assert.rejects(
    call('browsers.create', {
      project_id: 'p0-workspace',
      id: 'isolated-browser',
      service_id: 'dev-server',
    }),
    { code: 'VERSION_CONFLICT' },
  );
  assert.equal((await call('browsers.list', { project_id: 'p0-workspace' })).length, 0);
  const stopped = await call('services.stop', {
    project_id: 'p0-workspace',
    service_id: 'dev-server',
  });
  assert.equal(stopped.operation.status, 'cancelled');
  assert.equal(
    (await call('services.health', { project_id: 'p0-workspace', service_id: 'dev-server' }))
      .reachable,
    false,
  );
});
