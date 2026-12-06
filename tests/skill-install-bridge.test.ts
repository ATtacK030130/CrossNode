import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { RuntimeBridgeGate } from '../packages/agent-host/src/runtime-bridge-gate.ts';
import type { Grant, ToolName } from '../packages/contracts/src/index.ts';
import type { PermissionMode } from '../packages/contracts/src/permissions.ts';
import { ManagedExtensions } from '../packages/coordinator/src/extensions.ts';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';

async function setup(t: TestContext, mode: PermissionMode) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-skill-bridge-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].permission_mode = mode;
  if (mode === 'read_only') fixture.config.grants[0].modes = ['read'];
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    const absolute = await fs.realpath(directory);
    assert.equal(path.dirname(absolute), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(absolute).startsWith('crossnode-skill-bridge-'));
    await fs.rm(absolute, { recursive: true });
  });
  const call = async (tool: ToolName, args: Record<string, unknown>) =>
    (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args }) as { data: any }).data;
  return { directory, fixture, host, call };
}

test('skill installation uses execute permission, existing approval policy, and idempotent receipts', async t => {
  for (const mode of ['full_access', 'auto', 'ask', 'read_only'] as const) {
    await t.test(mode, async t => {
      const f = await setup(t, mode);
      const calls: string[] = [];
      f.host.scopedResourceTool = async (grant, tool, args, beforeAction) => {
        assert.equal(grant.session_id, 'p0-session');
        beforeAction?.();
        calls.push(tool);
        return { id: 'install-fixture', state: tool === 'skills_install_cancel' ? 'cancelled' : 'downloading' };
      };
      const args = { source: 'skillry:example', idempotency_key: 'install-one' };
      if (mode === 'read_only') {
        await assert.rejects(f.call('skills_install', args), { code: 'SCOPE_DENIED' });
        await assert.rejects(f.call('skills_install_cancel', { install_id: 'install-fixture', idempotency_key: 'cancel-one' }), { code: 'SCOPE_DENIED' });
        assert.equal(calls.length, 0);
      } else {
        const first = await f.call('skills_install', args);
        if (mode === 'ask') {
          assert.equal(first.status, 'awaiting_approval');
          assert.equal(calls.length, 0);
          await f.host.decideApproval(first.id, true, 'Install this requested skill');
        } else assert.equal(first.status, 'succeeded');
        const replay = await f.call('skills_install', args);
        assert.equal(replay.id, first.id);
        assert.equal(replay.result.state, 'downloading');
        assert.equal(replay.result.id, 'install-fixture');
        assert.deepEqual(calls, ['skills_install']);
        await assert.rejects(f.call('skills_install', { ...args, source: 'skillry:different' }));
        const cancelled = await f.call('skills_install_cancel', { install_id: 'install-fixture', idempotency_key: 'cancel-one' });
        if (mode === 'ask') await f.host.decideApproval(cancelled.id, true, 'Cancel this installation');
        assert.deepEqual(calls, ['skills_install', 'skills_install_cancel']);
      }
      const status = await f.call('skills_install_status', { install_id: 'install-fixture' });
      assert.equal(status.id, 'install-fixture');
      assert.equal(calls.at(-1), 'skills_install_status');
    });
  }
});

test('pending downloads must recheck authority before committing, including approved installs', async t => {
  for (const mode of ['full_access', 'ask'] as const) await t.test(mode, async t => {
    const f = await setup(t, mode);
    let assertAuthorized: (() => void) | undefined;
    f.host.scopedResourceTool = async (_grant, _tool, _args, beforeAction) => {
      assertAuthorized = beforeAction;
      return { id: 'pending', state: 'authentication_required' };
    };
    const operation = await f.call('skills_install', { source: 'skillry:example', idempotency_key: 'pending-install' });
    if (mode === 'ask') await f.host.decideApproval(operation.id, true, 'Install requested skill');
    assert.ok(assertAuthorized);
    assertAuthorized();
    f.host.store.revoke(f.fixture.config.grants[0].id, 'session_finished');
    assert.throws(assertAuthorized, { code: 'GRANT_REVOKED' });
  });
});

test('planning can read install status but cannot start or cancel installations', async t => {
  const f = await setup(t, 'full_access');
  const endpoint = await f.host.listen();
  await fs.writeFile(f.fixture.bridgeFile, JSON.stringify({ endpoint, token_file: f.fixture.tokenFile }));
  f.host.scopedResourceTool = async () => ({ id: 'pending', state: 'downloading' });
  const mcpFile = path.join(f.directory, 'mcp.json');
  await fs.writeFile(mcpFile, JSON.stringify({ mcpServers: { crossnode: {
    command: process.execPath, args: [], env: { CROSSNODE_BRIDGE_CONFIG: f.fixture.bridgeFile },
  } } }));
  const gate = await RuntimeBridgeGate.open(f.directory, mcpFile);
  try {
    const bridge = await gate.activate(mcpFile, new AbortController().signal, { mode: 'plan' });
    const status = await bridge.call('skills_install_status', { install_id: 'pending' }) as { data: { state: string } };
    assert.equal(status.data.state, 'downloading');
    await assert.rejects(bridge.call('skills_install', { source: 'skillry:example', idempotency_key: 'plan-install' }), { code: 'SCOPE_DENIED' });
    await assert.rejects(bridge.call('skills_install_cancel', { install_id: 'pending', idempotency_key: 'plan-cancel' }), { code: 'SCOPE_DENIED' });
  } finally { await gate.close(); }
});

test('session install receipts expose pinned skills without changing old snapshots or other sessions', async t => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY, project_id TEXT, grant_id TEXT, status TEXT,
    extension_snapshot_json TEXT, extension_catalog_json TEXT);
    CREATE TABLE management_events(kind TEXT, payload_json TEXT, created_at TEXT);`);
  const registry = new ExtensionRegistry(db);
  const managed = new ManagedExtensions(db, registry);
  t.after(async () => { await managed.close(); db.close(); });
  const context = { project_id: 'project', session_id: 'session', provider: 'claude' as const };
  const original = registry.resolve(context).snapshot!;
  const untouched = JSON.stringify(original);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,NULL)').run('session', 'project', 'grant', 'running', untouched);
  const grant = { id: 'grant', session_id: 'session', workspace_id: 'project' } as Grant;
  const definition = { id: 'installed', kind: 'skill', metadata: { name: 'Installed', description: 'Fixture', version: '1' },
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# Installed instructions' }] };
  const installed = registry.create(definition);
  registry.createBinding({ id: 'project-skill', scope: { type: 'project', target_id: 'project' }, allow: ['installed'] });
  managed.installedSkills = sessionId => sessionId === 'session' ? [installed, installed] : [];
  const catalog = await managed.invoke(grant, 'extensions_list', { offset: 0, limit: 10 }) as { total: number; extensions: { id: string }[] };
  assert.equal(catalog.total, 1);
  assert.equal(catalog.extensions[0].id, 'installed');
  const resource = await managed.invoke(grant, 'skills_read', { extension_id: 'installed', path: 'SKILL.md', offset: 0, limit: 100 }) as { content: string };
  assert.equal(resource.content, '# Installed instructions');
  assert.equal(JSON.stringify(original), untouched);
  assert.equal(db.prepare('SELECT extension_snapshot_json FROM agent_sessions').get()!.extension_snapshot_json, untouched);

  const next = registry.resolve({ ...context, session_id: 'next' }).snapshot!;
  assert.equal(managed.runtimeHash(original, null), managed.runtimeHash(next, null));
  const unrelated = registry.resolve({ ...context, session_id: 'other', extension_ids: [] }).snapshot!;
  assert.notEqual(managed.runtimeHash(unrelated, null), managed.runtimeHash(next, null));
  // Ordinary SKILL.md content edits preserve runtimeHash so ongoing sessions can resume seamlessly,
  // while disabling/revoking or changing required_mcp_ids still changes runtimeHash.
  registry.update('installed', installed.revision, { ...definition, files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# New revision' }] });
  const changed = registry.resolve({ ...context, session_id: 'next' }).snapshot!;
  assert.equal(managed.runtimeHash(original, null), managed.runtimeHash(changed, null));
  managed.installedSkills = () => [registry.get('installed')];
  assert.equal(managed.runtimeHash(next, null), managed.runtimeHash({ ...next, context: { ...next.context, session_id: 'different' } }, null));
  assert.equal(managed.runtimeHash(next, null), managed.runtimeHash(changed, null));
  managed.installedSkills = undefined;
  registry.update('installed', registry.get('installed').revision, { ...definition, enabled: false });
  const afterDisable = registry.resolve({ ...context, session_id: 'next', extension_ids: [] }).snapshot!;
  assert.notEqual(managed.runtimeHash(next, null), managed.runtimeHash(afterDisable, null));
  const prompt = managed.prompt(original);
  assert.match(prompt, /skills_install/);
  assert.match(prompt, /remote Agent host OS, Node version/);
  assert.match(prompt, /local browser/);
});
