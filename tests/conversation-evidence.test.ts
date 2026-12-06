import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { SQLOutputValue } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import type { RevocationReason } from '../packages/p0-host/src/store.ts';
import { ConversationBranches } from '../packages/coordinator/src/conversation-branches.ts';
import { ConversationEvidence } from '../packages/coordinator/src/conversation-evidence.ts';

/** Real branch/store implementations; synthetic trusted catalogue, no model or process. */
function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const store = new Store(':memory:');
  db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY,project_id TEXT,agent_profile_id TEXT,deleted_at TEXT);
    CREATE TABLE conversation_turns(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,
      conversation_id TEXT,grant_id TEXT,context_reset INTEGER DEFAULT 0);
    CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,grant_id TEXT,provider TEXT,
      node_id TEXT,agent_profile_json TEXT,native_session_id TEXT);`);
  const branch = new ConversationBranches(db);
  const evidence = new ConversationEvidence(db);
  const grants: Grant[] = [];
  const host = { config: { workspace: { id: 'project' }, grants }, store } as unknown as Host;
  t.after(() => {
    store.db.close();
    db.close();
  });
  const chat = (id: string, project = 'project') =>
    db.prepare('INSERT INTO conversations VALUES(?,?,?,NULL)').run(id, project, 'profile');
  const turn = (
    id: string,
    conversation = 'chat',
    options: {
      project?: string;
      profile?: string;
      revision?: number;
      reset?: boolean;
      node?: string;
      provider?: string;
    } = {},
  ) => {
    const grant: Grant = {
      id: 'grant-' + id,
      session_id: id,
      workspace_id: options.project ?? 'project',
      token_hash: '0'.repeat(64),
      modes: ['read'],
      command_profiles: [],
      visual_origins: [],
      expires_at: new Date(Date.now() + 3600000).toISOString(),
    };
    grants.push(grant);
    db.prepare(
      'INSERT INTO conversation_turns(id,conversation_id,grant_id,context_reset) VALUES(?,?,?,?)',
    ).run(id, conversation, grant.id, Number(options.reset ?? false));
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?)').run(
      id,
      options.project ?? 'project',
      grant.id,
      options.provider ?? 'claude',
      options.node ?? 'agent-node',
      JSON.stringify({
        profile_id: options.profile ?? 'profile',
        profile_revision: options.revision ?? 1,
      }),
      'shared-native-provider-id',
    );
    branch.append(conversation, id);
    return grant;
  };
  const operation = (grant: Grant, status = 'succeeded') => {
    const result = store.create(
      grant.id,
      'commands_run',
      'command-' + store.db.prepare('SELECT COUNT(*) n FROM operations').get()!.n,
      {},
    ).operation;
    store.finish(result.id, status, { exit_code: status === 'succeeded' ? 0 : null });
    return result.id;
  };
  chat('chat');
  return { db, store, host, evidence, branch, chat, turn, operation };
}

test('A later turn reads prior operation receipts and still-running output with its own read grant', (t) => {
  const f = setup(t);
  const prior = f.turn('prior');
  const complete = f.operation(prior);
  const running = f.operation(prior, 'running');
  f.store.revoke(prior.id, 'session_finished');
  const current = f.turn('current');
  assert.equal(f.evidence.canRead(f.host, current, complete), true);
  assert.equal(f.evidence.canRead(f.host, current, running), true);
  assert.equal(f.evidence.canReadGrant(f.host, current, prior.id), true);
  assert.equal(f.evidence.canRead(f.host, current, 'missing-operation'), false);
  assert.equal(f.evidence.canReadGrant(f.host, current, current.id), false);
  // The policy creates no bridge for writes: Store's own-grant operation lookup remains strict.
  assert.throws(() => f.store.get(complete, current.id), { code: 'NOT_FOUND' });
  assert.equal(f.store.localGet(complete).grant_id, prior.id);
  assert.equal(f.store.localGet(running).status, 'running');
  assert.equal(f.store.revoked(prior.id), true);
});

test('Historical access requires exact trusted turn and session grant bindings', (t) => {
  const f = setup(t),
    source = f.turn('source'),
    current = f.turn('current');
  const operation = f.operation(source);
  for (const [table, id] of [
    ['conversation_turns', current.session_id],
    ['agent_sessions', current.session_id],
    ['conversation_turns', source.session_id],
    ['agent_sessions', source.session_id],
  ]) {
    const original = String(
      f.db.prepare(`SELECT grant_id FROM ${table} WHERE id=?`).get(id)!.grant_id,
    );
    f.db.prepare(`UPDATE ${table} SET grant_id=? WHERE id=?`).run('forged-grant', id);
    assert.equal(f.evidence.canRead(f.host, current, operation), false, table + ':' + id);
    f.db.prepare(`UPDATE ${table} SET grant_id=? WHERE id=?`).run(original, id);
  }
  assert.equal(
    f.evidence.canRead(f.host, { ...current, session_id: 'shared-native-provider-id' }, operation),
    false,
  );
  assert.equal(
    f.evidence.canRead(f.host, { ...current, workspace_id: 'foreign-project' }, operation),
    false,
  );
});

test('Other conversations, projects and standalone/team sessions cannot borrow history', (t) => {
  const f = setup(t),
    source = f.turn('source'),
    operation = f.operation(source);
  f.chat('other-chat');
  const other = f.turn('other', 'other-chat');
  assert.equal(f.evidence.canRead(f.host, other, operation), false);
  f.chat('foreign-chat', 'foreign-project');
  const foreign = f.turn('foreign', 'foreign-chat', { project: 'foreign-project' });
  assert.equal(f.evidence.canRead(f.host, foreign, operation), false);
  const current = f.turn('current');
  f.db
    .prepare('UPDATE agent_sessions SET project_id=? WHERE id=?')
    .run('foreign-project', source.session_id);
  assert.equal(f.evidence.canRead(f.host, current, operation), false);
  f.db
    .prepare('UPDATE agent_sessions SET project_id=? WHERE id=?')
    .run('project', source.session_id);
  f.db
    .prepare('UPDATE agent_sessions SET project_id=? WHERE id=?')
    .run('foreign-project', current.session_id);
  assert.equal(f.evidence.canRead(f.host, current, operation), false);
  f.db
    .prepare('UPDATE agent_sessions SET project_id=? WHERE id=?')
    .run('project', current.session_id);
  f.db.prepare('DELETE FROM conversation_turns WHERE id=?').run(current.session_id);
  assert.equal(f.evidence.canRead(f.host, current, operation), false);
  assert.equal(f.evidence.canRead(f.host, other, f.operation(current)), false);
});

test('Only ancestors on the currently selected branch are readable and switching is applied immediately', (t) => {
  const f = setup(t),
    base = f.turn('base');
  const baseOperation = f.operation(base);
  const oldLeaf = f.turn('old-leaf'),
    oldOperation = f.operation(oldLeaf);
  const original = f.branch.ensure('chat');
  f.branch.fork('chat', 'old-leaf', ['base'], 'fork-attempt', 'Fork');
  const current = f.turn('fork-leaf');
  const future = f.turn('future');
  assert.equal(f.evidence.canRead(f.host, current, baseOperation), true);
  assert.equal(f.evidence.canRead(f.host, current, oldOperation), false);
  assert.equal(f.evidence.canRead(f.host, current, f.operation(future)), false);
  f.branch.select('chat', original);
  assert.equal(f.evidence.canRead(f.host, current, baseOperation), false);
  assert.equal(f.evidence.canRead(f.host, oldLeaf, baseOperation), true);
});

test('A fresh context fences all earlier receipts while later turns may read the boundary turn', (t) => {
  const f = setup(t),
    older = f.turn('older'),
    oldOperation = f.operation(older);
  const reset = f.turn('reset', 'chat', { reset: true }),
    resetOperation = f.operation(reset);
  assert.equal(f.evidence.canRead(f.host, reset, oldOperation), false);
  const current = f.turn('current');
  assert.equal(f.evidence.canRead(f.host, current, oldOperation), false);
  assert.equal(f.evidence.canRead(f.host, current, resetOperation), true);
});

test('Deleted chats, absent branch paths and corrupt cross-chat paths fail closed', (t) => {
  const f = setup(t),
    source = f.turn('source'),
    current = f.turn('current'),
    operation = f.operation(source);
  f.db
    .prepare('UPDATE conversations SET deleted_at=? WHERE id=?')
    .run(new Date().toISOString(), 'chat');
  assert.equal(f.evidence.canRead(f.host, current, operation), false);
  f.db.prepare('UPDATE conversations SET deleted_at=NULL WHERE id=?').run('chat');
  const original = f.branch.ensure('chat');
  const invalidPaths: unknown[] = [
    ['source'],
    ['source', 'current', 'foreign-id'],
    ['source', 'source', 'current'],
    {},
    'invalid',
  ];
  for (const path of invalidPaths) {
    f.db
      .prepare('UPDATE conversation_branches SET path_json=? WHERE id=?')
      .run(JSON.stringify(path), original);
    assert.equal(f.evidence.canRead(f.host, current, operation), false);
  }
  f.db.prepare('DELETE FROM conversation_branches WHERE id=?').run(original);
  assert.equal(f.evidence.canRead(f.host, current, operation), false);
});

test('Only normal source revocations permit reads; user revocation and current revocation deny access', (t) => {
  for (const reason of [
    null,
    'session_finished',
    'session_lost',
    'host_closed',
    'owner_revoked',
    'session_cancelled',
    'task_cancelled',
    'permission_changed',
    'authorization_invalid',
    'legacy_unknown',
  ]) {
    const f = setup(t),
      source = f.turn('source'),
      current = f.turn('current'),
      operation = f.operation(source);
    if (reason === 'legacy_unknown')
      f.store.db.prepare('INSERT INTO revoked VALUES(?)').run(source.id);
    else if (reason) f.store.revoke(source.id, reason as RevocationReason);
    assert.equal(
      f.evidence.canRead(f.host, current, operation),
      reason === null || ['session_finished', 'session_lost', 'host_closed'].includes(reason),
      String(reason),
    );
  }
  const f = setup(t),
    source = f.turn('source'),
    current = f.turn('current'),
    operation = f.operation(source);
  f.store.revoke(current.id, 'session_finished');
  assert.equal(f.evidence.canRead(f.host, current, operation), false);
});

test('Source owner revocation overrides an earlier normal session completion on the next read', (t) => {
  const f = setup(t),
    source = f.turn('source'),
    current = f.turn('current'),
    operation = f.operation(source);
  f.store.revoke(source.id, 'session_finished');
  assert.equal(f.evidence.canRead(f.host, current, operation), true);
  f.store.revoke(source.id, 'owner_revoked');
  assert.equal(f.evidence.canRead(f.host, current, operation), false);
});

test('Profile identity, provider and runtime node changes deny history; same-profile revision changes keep it', (t) => {
  const f = setup(t),
    source = f.turn('source'),
    current = f.turn('current', 'chat', { revision: 2 });
  const operation = f.operation(source);
  assert.equal(f.evidence.canRead(f.host, current, operation), true);
  const changes: Array<[string, SQLOutputValue]> = [
    ['provider', 'codex'],
    ['node_id', 'other-agent-node'],
    ['agent_profile_json', JSON.stringify({ profile_id: 'another-profile', profile_revision: 1 })],
    ['agent_profile_json', null],
    ['agent_profile_json', '{broken-json'],
    ['agent_profile_json', JSON.stringify({ id: 'profile', revision: 1 })],
  ];
  for (const [column, value] of changes) {
    const original = f.db
      .prepare(`SELECT ${column} FROM agent_sessions WHERE id=?`)
      .get(source.session_id)![column];
    f.db.prepare(`UPDATE agent_sessions SET ${column}=? WHERE id=?`).run(value, source.session_id);
    assert.equal(f.evidence.canRead(f.host, current, operation), false, String(value));
    f.db
      .prepare(`UPDATE agent_sessions SET ${column}=? WHERE id=?`)
      .run(original, source.session_id);
  }
  f.db.prepare('UPDATE conversations SET agent_profile_id=? WHERE id=?').run('new-profile', 'chat');
  assert.equal(f.evidence.canRead(f.host, current, operation), false);
});
