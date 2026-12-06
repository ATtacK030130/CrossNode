import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import {
  draftAgentProfileSchema,
  normalizeDraftAgentProfile,
  prepareDraftAgentProfile,
} from '../packages/coordinator/src/agent-draft.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-draft-'));
  const db = new DatabaseSync(path.join(directory, 'catalogue.sqlite'));
  const nodes = new Nodes(db);
  const profiles = new AgentProfiles(db);
  const node = {
    id: 'us-test',
    name: 'Synthetic node only',
    host: 'example.test',
    port: 22,
    username: 'root',
    execution_user: 'dev',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_root: '/home/dev/crossnode',
    remote_claude: '/home/dev/.local/bin/claude',
    remote_codex: '/usr/local/bin/codex',
    remote_dsh: '/usr/local/bin/dsh',
  };
  nodes.register(node);
  t.after(async () => {
    nodes.close();
    db.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-agent-draft-'));
    await fs.rm(directory, { recursive: true });
  });
  return { directory, db, nodes, profiles, node };
}

test('Draft preview resolves inherited Agent executables without registering a profile or starting a process', async (t) => {
  const f = await setup(t);
  const cases = [
    { provider: 'claude', executable: f.node.remote_claude },
    { provider: 'codex', executable: f.node.remote_codex },
    {
      provider: 'dsh',
      executable: f.node.remote_dsh,
      model: 'deepseek-chat',
      dsh: {
        home: '/home/dev/crossnode-dsh-test',
        profile: 'crossnode',
        provider: 'deepseek-official',
      },
    },
  ] as const;
  const beforeTables = f.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all();
  for (const item of cases) {
    const { executable, ...draft } = item;
    const result = prepareDraftAgentProfile({ ...draft, node_id: f.node.id }, f.nodes);
    assert.equal(result.resolved_executable, executable);
    assert.equal(result.executable_source, 'node');
    assert.equal(result.execution_user, 'dev');
    assert.equal(result.node_connected, false);
    assert.equal(result.preview.profile_revision, 0);
    assert.equal(result.registered, false);
    assert.equal(result.execution_performed, false);
    assert.equal(result.model_called, false);
    assert.equal(result.authentication_checked, false);
    assert.equal(
      result.profile.executable,
      undefined,
      'The draft preserves its inherited-path intent',
    );
  }
  assert.deepEqual(f.profiles.list(), []);
  assert.equal(f.nodes.live.size, 0);
  assert.deepEqual(
    f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all(),
    beforeTables,
  );
});

test('Draft profile schema keeps native-product, environment and DSH validation, and is exportable', async (t) => {
  const f = await setup(t);
  const parsed = normalizeDraftAgentProfile({ node_id: f.node.id, provider: 'claude' });
  assert.equal(parsed.id, 'draft-agent-test');
  assert.equal(parsed.name, 'Unsaved Agent test');
  assert.equal(parsed.web_search, 'disabled');
  const schema = z.toJSONSchema(draftAgentProfileSchema);
  assert.ok(schema);
  assert.throws(() =>
    normalizeDraftAgentProfile({ node_id: f.node.id, provider: 'claude', web_search: 'cached' }),
  );
  assert.throws(() =>
    normalizeDraftAgentProfile({
      node_id: f.node.id,
      provider: 'claude',
      environment_keys: ['NODE_OPTIONS'],
    }),
  );
  assert.throws(() =>
    normalizeDraftAgentProfile({
      node_id: f.node.id,
      provider: 'claude',
      native_config: { kind: 'codex', profile: 'example' },
    }),
  );
  assert.throws(() => normalizeDraftAgentProfile({ node_id: f.node.id, provider: 'dsh' }));
  assert.throws(() =>
    normalizeDraftAgentProfile({
      node_id: f.node.id,
      provider: 'dsh',
      model: 'deepseek-chat',
      dsh: { home: '/tmp/dsh', profile: 'crossnode', provider: 'unexpected-provider' },
    }),
  );
  assert.throws(() =>
    normalizeDraftAgentProfile({ node_id: f.node.id, provider: 'codex', max_turns: 1 }),
  );
  assert.throws(() =>
    normalizeDraftAgentProfile({ node_id: f.node.id, provider: 'claude', arbitrary: true }),
  );
});

test('An explicit executable wins, but missing local or inherited paths remain invalid configuration', async (t) => {
  const f = await setup(t);
  const remote = prepareDraftAgentProfile(
    { node_id: f.node.id, provider: 'claude', executable: '/opt/claude/bin/claude' },
    f.nodes,
  );
  assert.equal(remote.executable_source, 'profile');
  assert.equal(remote.resolved_executable, '/opt/claude/bin/claude');
  const local = prepareDraftAgentProfile(
    { node_id: 'local', provider: 'claude', executable: process.execPath },
    f.nodes,
  );
  assert.equal(local.resolved_executable, process.execPath);
  assert.equal(local.executable_source, 'profile');
  assert.equal(local.node_revision, null);
  assert.equal(local.node_runtime_hash, null);
  assert.throws(() => prepareDraftAgentProfile({ node_id: 'local', provider: 'claude' }, f.nodes), {
    code: 'INVALID_CONFIG',
  });
  assert.throws(
    () =>
      prepareDraftAgentProfile(
        { node_id: 'local', provider: 'claude', executable: 'claude' },
        f.nodes,
      ),
    { code: 'INVALID_CONFIG' },
  );
  f.nodes.register({ ...f.node, id: 'without-codex', remote_codex: undefined });
  assert.throws(
    () => prepareDraftAgentProfile({ node_id: 'without-codex', provider: 'codex' }, f.nodes),
    { code: 'INVALID_CONFIG' },
  );
  assert.throws(
    () => prepareDraftAgentProfile({ node_id: 'not-registered', provider: 'claude' }, f.nodes),
    { code: 'NOT_FOUND' },
  );
});

test('Draft hashes are stable and invalidate when draft, inherited path, identity or node revision changes', async (t) => {
  const f = await setup(t);
  const draft = { node_id: f.node.id, provider: 'claude' };
  const initial = prepareDraftAgentProfile(draft, f.nodes);
  assert.equal(prepareDraftAgentProfile(draft, f.nodes).draft_hash, initial.draft_hash);
  assert.notEqual(
    prepareDraftAgentProfile({ ...draft, model: 'example-model' }, f.nodes).draft_hash,
    initial.draft_hash,
  );
  assert.notEqual(
    prepareDraftAgentProfile({ ...draft, environment_keys: ['EXPLICIT_TEST_REFERENCE'] }, f.nodes)
      .draft_hash,
    initial.draft_hash,
  );
  assert.notEqual(
    prepareDraftAgentProfile({ ...draft, name: 'Owner draft label' }, f.nodes).draft_hash,
    initial.draft_hash,
  );
  const { id, ...nodeFields } = f.node;
  f.nodes.update({
    ...nodeFields,
    node_id: id,
    expected_revision: 1,
    remote_claude: '/opt/new/claude',
  });
  const changedPath = prepareDraftAgentProfile(draft, f.nodes);
  assert.equal(changedPath.resolved_executable, '/opt/new/claude');
  assert.notEqual(changedPath.draft_hash, initial.draft_hash);
  f.nodes.update({
    ...nodeFields,
    node_id: id,
    expected_revision: 2,
    host: 'another.example.test',
    confirm_identity_change: true,
  });
  assert.notEqual(prepareDraftAgentProfile(draft, f.nodes).draft_hash, changedPath.draft_hash);
  assert.deepEqual(f.profiles.list(), []);
});
