import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Nodes, nodeRuntimeHash, publicNodeConfig } from '../packages/coordinator/src/nodes.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';

const node = {
  id: 'editable',
  name: 'US Claude',
  host: 'server.example',
  port: 22,
  username: 'root',
  execution_user: 'dev',
  host_key_sha256: 'SHA256:' + 'A'.repeat(43),
  remote_root: '/home/dev/crossnode',
  remote_node: '/usr/bin/node',
  remote_claude: '/home/dev/.local/bin/claude',
  private_key_file: 'C:\\synthetic\\id_ed25519',
};
function update(config = node, revision = 1) {
  const { id, ...fields } = config;
  return { ...fields, node_id: id, expected_revision: revision };
}
async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-node-edit-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host,{connectionServiceDirectory:path.join(directory,'service')});
  t.after(async () => {
    await backend.close();
    await host.close();
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-node-edit-'));
    await fs.rm(directory, { recursive: true });
  });
  const call = async (
    method: Procedure,
    params: Record<string, unknown> = {},
    request_id = randomUUID(),
  ) =>
    ((await backend.invoke({ api_version: '1', method, params, request_id })) as { data: any })
      .data;
  return { ...f, backend, host, call };
}

test('owner updates key/password authentication in place, versions conflicts, history and durable replays', async (t) => {
  const f = await setup(t);
  assert.equal((await f.call('nodes.register', node)).revision, 1);
  const { private_key_file, ...passwordNode } = node;
  const request = update(passwordNode as typeof node);
  const requestId = randomUUID();
  const edited = await f.call('nodes.update', request, requestId);
  assert.equal(edited.id, node.id);
  assert.equal(edited.revision, 2);
  assert.equal(edited.authentication, 'ephemeral_password');
  assert.equal(edited.private_key_file, null);
  assert.deepEqual(await f.call('nodes.update', request, requestId), edited);
  assert.equal((await f.call('nodes.list')).length, 1);
  await assert.rejects(f.call('nodes.update', request), { code: 'VERSION_CONFLICT' });
  assert.equal((await f.call('nodes.update', update(node, 2))).revision, 3);
  assert.equal((await f.call('nodes.list'))[0].private_key_file, private_key_file);
  const history = await f.call('nodes.history', { node_id: node.id });
  assert.deepEqual(
    history.map((entry: any) => entry.revision),
    [3, 2, 1],
  );
  assert.deepEqual(history[0].changed_fields, ['private_key_file']);
  assert.ok(!JSON.stringify(history).includes(private_key_file));
  await assert.rejects(f.call('nodes.update', { ...update(node, 3), id: 'other' }));
  await assert.rejects(f.call('nodes.update', { ...update(node, 3), password: 'must-not-store' }));
  assert.equal((await f.call('nodes.update', update(node, 3))).revision, 3);
});

test('renaming is allowed online; live connections and sessions guard connection edits; identity changes require confirmation', async (t) => {
  const f = await setup(t);
  await f.call('nodes.register', node);
  f.backend.nodes.live.set(node.id, {} as never);
  const renamed = { ...node, name: 'Renamed' };
  try {
    assert.equal((await f.call('nodes.update', update(renamed))).revision, 2);
    await assert.rejects(
      f.call('nodes.update', update({ ...renamed, remote_claude: '/other/claude' }, 2)),
      { code: 'BUSY' },
    );
  } finally {
    f.backend.nodes.live.delete(node.id);
  }
  // A session from any project, even outside the current UI project, protects this node.
  const now = new Date().toISOString();
  f.backend.db
    .prepare(
      'INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      'active',
      'another-project',
      node.id,
      'active-grant',
      'claude',
      'active',
      'synthetic',
      '{}',
      'running',
      now,
      now,
    );
  await assert.rejects(
    f.call('nodes.update', update({ ...renamed, remote_node: '/other/node' }, 2)),
    { code: 'BUSY' },
  );
  f.backend.db.prepare("UPDATE agent_sessions SET status='unknown' WHERE id='active'").run();
  f.backend.sessions.live.set('active', { node_id: node.id } as never);
  try {
    await assert.rejects(
      f.call('nodes.update', update({ ...renamed, remote_root: '/another/root' }, 2)),
      { code: 'BUSY' },
    );
  } finally {
    f.backend.sessions.live.delete('active');
  }
  const changed = {
    ...renamed,
    host: 'new-server.example',
    host_key_sha256: 'SHA256:' + 'B'.repeat(43),
  };
  await assert.rejects(f.call('nodes.update', update(changed, 2)), {
    code: 'NODE_IDENTITY_CONFIRMATION_REQUIRED',
  });
  assert.equal(f.backend.nodes.config(node.id).host, node.host);
  const saved = await f.call('nodes.update', {
    ...update(changed, 2),
    confirm_identity_change: true,
  });
  assert.equal(saved.connected, false);
  assert.equal(saved.host, changed.host);
  assert.equal((await f.call('nodes.history', { node_id: node.id }))[0].identity_changed, true);
});

test('changed runtime preserves session evidence, revokes old grants and prevents resuming against new server', async (t) => {
  const f = await setup(t);
  await f.call('nodes.register', node);
  const oldGrant = await f.call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'old-session',
    modes: ['read'],
  });
  const now = new Date().toISOString();
  f.backend.db
    .prepare(
      'INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,runtime_directory,node_runtime_hash,node_snapshot_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      'old-session',
      'p0-workspace',
      node.id,
      oldGrant.id,
      'claude',
      'old',
      'synthetic',
      '{}',
      'succeeded',
      'native-id',
      now,
      now,
      '/home/dev/old-session',
      nodeRuntimeHash(f.backend.nodes.config(node.id)),
      JSON.stringify(publicNodeConfig(f.backend.nodes.config(node.id))),
    );
  const snapshot = (await f.call('sessions.get', { session_id: 'old-session' })).node_snapshot;
  const closedRoot = path.join(f.base, 'closed-project-source');
  await fs.mkdir(closedRoot);
  await f.call('projects.register', {
    id: 'closed-project',
    name: 'Closed fixture',
    root: closedRoot,
  });
  await f.call('projects.open', { project_id: 'closed-project' });
  const closedGrant = await f.call('grants.issue', {
    project_id: 'closed-project',
    session_id: 'closed-session',
    modes: ['read'],
  });
  f.backend.db
    .prepare(
      'INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      'closed-session',
      'closed-project',
      node.id,
      closedGrant.id,
      'claude',
      'closed',
      'synthetic',
      '{}',
      'succeeded',
      now,
      now,
    );
  await f.backend.requireOpen('closed-project').close();
  f.backend.hosts.delete('closed-project');
  await f.call('nodes.update', update({ ...node, remote_root: '/home/dev/new-root' }));
  assert.ok(f.host.store.revoked(oldGrant.id));
  assert.equal(
    f.backend.hosts.has('closed-project'),
    false,
    'editing a node must not silently reopen closed projects',
  );
  await f.call('projects.open', { project_id: 'closed-project' });
  assert.ok(f.backend.hosts.get('closed-project')!.store.revoked(closedGrant.id));
  assert.deepEqual(
    (await f.call('sessions.get', { session_id: 'old-session' })).node_snapshot,
    snapshot,
  );
  const grant = await f.call('grants.issue', {
    project_id: 'p0-workspace',
    session_id: 'resumed',
    modes: ['read'],
  });
  f.backend.nodes.live.set(node.id, {} as never);
  try {
    await assert.rejects(
      f.call('sessions.create', {
        id: 'resumed',
        project_id: 'p0-workspace',
        node_id: node.id,
        grant_id: grant.id,
        provider: 'claude',
        prompt: 'Synthetic, must not launch.',
        resume_from: 'old-session',
        idempotency_key: 'resume-new-server',
      }),
      { code: 'NODE_CONFIG_CHANGED' },
    );
  } finally {
    f.backend.nodes.live.delete(node.id);
  }
  assert.equal(f.backend.sessions.list('p0-workspace').length, 1);
});

test('legacy node and session migrations preserve initial snapshots and edit revisions across reopen', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      'CREATE TABLE nodes(id TEXT PRIMARY KEY,config_json TEXT NOT NULL,created_at TEXT NOT NULL)',
    );
    db.prepare('INSERT INTO nodes VALUES(?,?,?)').run(
      node.id,
      JSON.stringify(node),
      new Date().toISOString(),
    );
    const nodes = new Nodes(db);
    const sessions = new Sessions(db, nodes);
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      'legacy',
      'project',
      node.id,
      'grant',
      'claude',
      'legacy',
      'hash',
      '{}',
      'succeeded',
      now,
      now,
    );
    new Sessions(db, nodes);
    assert.equal(sessions.get('legacy').node_snapshot?.host, node.host);
    nodes.update({
      ...update({ ...node, host: 'changed.example' }),
      confirm_identity_change: true,
    });
    const reopened = new Nodes(db);
    new Sessions(db, reopened);
    assert.equal(reopened.get(node.id).revision, 2);
    assert.equal(reopened.history(node.id)[1].config.host, node.host);
    assert.equal(sessions.get('legacy').node_snapshot?.host, node.host);
    assert.throws(() => reopened.update(update(node)), { code: 'VERSION_CONFLICT' });
  } finally {
    db.close();
  }
});
