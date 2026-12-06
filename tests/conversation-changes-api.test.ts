import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-changes-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  const backend = new Backend(host, {connectionServiceDirectory: path.join(directory, 'connections')});
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  t.after(async () => {
    await backend.close(); await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-changes-api-'));
    await fs.rm(resolved, {recursive: true});
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    (await backend.invoke({api_version: '1', request_id: randomUUID(), method, params}) as any).data;
  await call('agent_profiles.create', {id: 'profile', name: 'Synthetic Codex', provider: 'codex',
    node_id: 'local', executable: process.execPath, executable_args: [path.join(directory, 'never-launch.mjs')], web_search: 'disabled'});
  const create = (id: string) => call('conversations.create', {id, project_id: fixture.config.workspace.id,
    agent_profile_id: 'profile', expected_profile_revision: 1});
  const session = (id: string, file: string) => {
    const now = new Date().toISOString();
    backend.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, fixture.config.workspace.id, 'local', 'grant-' + id, 'codex', id, 'fixture', '{}', 'succeeded', now, now);
    backend.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
      .run(id, 'native', JSON.stringify({native: {method: 'item/completed', params: {item: {
        id: 'edit-' + id, type: 'fileChange', status: 'completed', changes: [{path: file, kind: 'update',
          diff: `--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new\n`}],
      }}}}), now);
  };
  const turn = (conversation: string, id: string, file: string) => {
    session(id, file);
    const now = new Date().toISOString();
    backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, conversation, id, 'fixture', 'Request', 'Done', 'succeeded', now, now);
  };
  return {backend, host, call, create, turn, session, project: fixture.config.workspace.id};
}

test('conversation change RPCs expose precise per-turn files and reject foreign execution or detail identities', async t => {
  const f = await setup(t);
  await f.create('chat'); await f.create('other');
  f.turn('chat', 'first', 'src/first.ts'); f.turn('chat', 'second', 'src/second.ts');
  f.turn('other', 'foreign', 'src/foreign.ts');
  // A durable send can be rejected before an Agent execution record exists.
  f.backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,created_at,updated_at)
    VALUES('not-launched','chat','not-launched','fixture','Rejected before launch','failed',?,?)`)
    .run(new Date().toISOString(), new Date().toISOString());
  assert.deepEqual((await f.call('conversations.changes_summary', {conversation_id: 'chat', session_id: 'not-launched'})).files, []);
  // conversations.messages pre-hydrates per-turn changes_summary in one batch pass.
  const turns = await f.call('conversations.messages', {conversation_id: 'chat', limit: 20});
  const byId = new Map<string, any>(turns.map((item: any) => [item.id, item]));
  assert.deepEqual(byId.get('first').changes_summary.files.map((file: any) => file.path), ['src/first.ts']);
  assert.deepEqual(byId.get('second').changes_summary.files.map((file: any) => file.path), ['src/second.ts']);
  assert.equal(byId.get('first').changes_summary.additions, 1);
  assert.equal(byId.get('first').changes_summary.deletions, 1);
  assert.equal(byId.get('not-launched').changes_summary, undefined);
  const summary = await f.call('conversations.changes_summary', {conversation_id: 'chat'});
  assert.deepEqual(summary.files.map((file: any) => file.path).sort(), ['src/first.ts', 'src/second.ts']);
  assert.equal(summary.additions, 2); assert.equal(summary.deletions, 2);
  assert.deepEqual(await f.call('conversations.changes_summary', {conversation_id: 'chat'}), summary, 'polling does not recount edits');
  let release!: () => void;
  (f.backend as any).queue = new Promise<void>(resolve => {release = resolve;});
  try {
    const read = f.call('conversations.changes_detail', {conversation_id: 'chat', file_id: summary.files[0].id});
    const result = await Promise.race([read, new Promise(resolve => setTimeout(() => resolve('blocked'), 500))]);
    assert.notEqual(result, 'blocked', 'change reads remain responsive while a mutation is awaiting completion');
  } finally {release();}
  const turn = await f.call('conversations.changes_summary', {conversation_id: 'chat', session_id: 'second'});
  assert.deepEqual(turn.files.map((file: any) => file.path), ['src/second.ts']);
  const detail = await f.call('conversations.changes_detail', {conversation_id: 'chat', session_id: 'second', file_id: turn.files[0].id});
  assert.ok(detail.changes[0].diff.includes('+new'));
  assert.equal(detail.changes[0].restorable, false, 'native events without a saved preimage cannot claim Undo');
  await assert.rejects(f.call('conversations.changes_summary', {conversation_id: 'chat', session_id: 'foreign'}), {code: 'SCOPE_DENIED'});
  const foreign = await f.call('conversations.changes_summary', {conversation_id: 'other'});
  await assert.rejects(f.call('conversations.changes_detail', {conversation_id: 'chat', file_id: foreign.files[0].id}), {code: 'NOT_FOUND'});
  await assert.rejects(f.call('conversations.changes_detail', {conversation_id: 'chat', session_id: 'second', file_id: summary.files.find((file: any) => file.path === 'src/first.ts').id}), {code: 'NOT_FOUND'});
});

test('fork history is inspectable per visible reply but excluded from the child conversation change total', async t => {
  const f = await setup(t);
  await f.create('parent'); await f.create('fork');
  f.turn('parent', 'parent-turn', 'src/parent.ts');
  f.turn('fork', 'child-turn', 'src/child.ts');
  f.turn('fork', 'hidden-turn', 'src/hidden.ts');
  f.backend.conversations.branchStore.fork('fork', 'parent-turn', ['parent-turn', 'child-turn'], 'fixture-branch', 'Fork');
  const summary = await f.call('conversations.changes_summary', {conversation_id: 'fork'});
  assert.deepEqual(summary.files.map((file: any) => file.path), ['src/child.ts']);
  const inherited = await f.call('conversations.changes_summary', {conversation_id: 'fork', session_id: 'parent-turn'});
  assert.deepEqual(inherited.files.map((file: any) => file.path), ['src/parent.ts']);
  const detail = await f.call('conversations.changes_detail', {conversation_id: 'fork', session_id: 'parent-turn', file_id: inherited.files[0].id});
  assert.equal(detail.changes[0].session_id, 'parent-turn');
  await assert.rejects(f.call('conversations.changes_summary', {conversation_id: 'fork', session_id: 'hidden-turn'}), {code: 'SCOPE_DENIED'});
});

test('swarm conversations aggregate worker file edits, attribute per epoch, honor rewind/fork, and reject foreign worker scopes', async t => {
  const f = await setup(t);
  await f.create('swarm-chat');
  await f.create('other-swarm-chat');

  const insertSwarm = (swarmId: string, hostConversationId: string, createdAt: string) => {
    f.backend.db
      .prepare(
        `INSERT INTO swarms(
           id, project_id, host_conversation_id, title, goal, status, permission_ceiling,
           write_ceiling_confirmed, base_mode, epoch, epoch_wake_count, epoch_wake_limit,
           max_active_workers, overview_json, board_head_seq, created_at, updated_at
         ) VALUES(?, ?, ?, ?, ?, 'active', 'workspace_full', 1, 'head', 2, 0, 30, 6, '{}', 10, ?, ?)`,
      )
      .run(swarmId, f.project, hostConversationId, 'Swarm Title', 'Swarm Goal', createdAt, createdAt);
  };

  const insertCoordinatorTurn = (
    conversationId: string,
    id: string,
    swarmId: string,
    phase: 'dispatch' | 'report',
    createdAt: string,
    directFile?: string,
  ) => {
    const grantId = 'grant-' + id;
    f.backend.db
      .prepare(
        `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, f.project, 'local', grantId, 'antigravity', id, 'fixture', '{}', 'succeeded', createdAt, createdAt);
    if (directFile) {
      f.backend.db
        .prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
        .run(
          id,
          'native',
          JSON.stringify({
            native: {
              method: 'item/completed',
              params: {
                item: {
                  id: 'edit-' + id,
                  type: 'fileChange',
                  status: 'completed',
                  changes: [
                    {
                      path: directFile,
                      kind: 'update',
                      diff: `--- a/${directFile}\n+++ b/${directFile}\n@@ -1 +1 @@\n-old\n+new\n`,
                    },
                  ],
                },
              },
            },
          }),
          createdAt,
        );
    }
    f.backend.db
      .prepare(
        `INSERT INTO conversation_turns(id,conversation_id,key,request_hash,grant_id,text,assistant_text,status,context_json,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        conversationId,
        id,
        'fixture',
        grantId,
        phase === 'dispatch' ? 'Dispatch' : 'Wakeup',
        'Coordinator reply',
        'succeeded',
        JSON.stringify({ swarm: { swarm_id: swarmId, role: 'coordinator', phase } }),
        createdAt,
        createdAt,
      );
    f.backend.db
      .prepare(
        `INSERT INTO swarm_member_sessions(
           session_id, swarm_id, member_id, member_name, conversation_id, grant_id,
           status, board_seq_at_settle, created_at, updated_at
         ) VALUES(?, ?, ?, 'coordinator', ?, ?, 'succeeded', NULL, ?, ?)`,
      )
      .run(id, swarmId, 'sm-coord-' + swarmId, conversationId, grantId, createdAt, createdAt);
  };

  const insertWorkerHostEdit = (
    swarmId: string,
    memberName: string,
    sessionId: string,
    filePath: string,
    createdAt: string,
  ) => {
    const grantId = 'grant-' + sessionId;
    const opId = 'op-' + sessionId;
    f.backend.db
      .prepare(
        `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(sessionId, f.project, 'local', grantId, 'antigravity', sessionId, 'fixture', '{}', 'succeeded', createdAt, createdAt);
    f.backend.db
      .prepare(
        `INSERT INTO swarm_member_sessions(
           session_id, swarm_id, member_id, member_name, conversation_id, grant_id,
           status, board_seq_at_settle, created_at, updated_at
         ) VALUES(?, ?, ?, ?, ?, ?, 'succeeded', NULL, ?, ?)`,
      )
      .run(sessionId, swarmId, 'sm-' + memberName + '-' + swarmId, memberName, 'sconv-' + memberName, grantId, createdAt, createdAt);
    f.host.store.db
      .prepare(
        `INSERT INTO operations(id,grant_id,tool,key,request_hash,status,result_json,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        opId,
        grantId,
        'changes_apply',
        'key-' + sessionId,
        'sha256:' + 'a'.repeat(64),
        'succeeded',
        JSON.stringify({
          checkout_id: 'primary',
          files: [
            {
              path: filePath,
              before_hash: 'sha256:' + '1'.repeat(64),
              after_hash: 'sha256:' + '2'.repeat(64),
              additions: 3,
              deletions: 1,
              diff: `--- a/${filePath}\n+++ b/${filePath}\n@@ -1 +1,3 @@\n-old\n+new1\n+new2\n+new3\n`,
            },
          ],
        }),
        createdAt,
        createdAt,
      );
    return opId;
  };

  insertSwarm('swarm-main', 'swarm-chat', '2026-12-02T09:00:00.000Z');
  insertCoordinatorTurn('swarm-chat', 'coord-e1-dispatch', 'swarm-main', 'dispatch', '2026-12-02T09:00:01.000Z');
  const opWorkerA = insertWorkerHostEdit('swarm-main', 'transport-fixer', 'sws-worker-a', 'src/transport.ts', '2026-12-02T09:01:00.000Z');
  insertCoordinatorTurn('swarm-chat', 'coord-e1-mid', 'swarm-main', 'report', '2026-12-02T09:02:00.000Z');
  const opWorkerB = insertWorkerHostEdit('swarm-main', 'sqlite-optimizer', 'sws-worker-b', 'src/sqlite.ts', '2026-12-02T09:03:00.000Z');
  insertCoordinatorTurn('swarm-chat', 'coord-e1-final', 'swarm-main', 'report', '2026-12-02T09:04:00.000Z');

  // Epoch 2
  insertCoordinatorTurn('swarm-chat', 'coord-e2-dispatch', 'swarm-main', 'dispatch', '2026-12-02T10:00:00.000Z');
  const opWorkerE2 = insertWorkerHostEdit('swarm-main', 'transport-fixer', 'sws-worker-e2', 'src/epoch2.ts', '2026-12-02T10:01:00.000Z');

  // Foreign swarm on another conversation must stay strictly isolated.
  insertSwarm('swarm-other', 'other-swarm-chat', '2026-12-02T09:00:00.000Z');
  insertCoordinatorTurn('other-swarm-chat', 'other-coord', 'swarm-other', 'dispatch', '2026-12-02T09:00:05.000Z');
  insertWorkerHostEdit('swarm-other', 'rogue-worker', 'sws-foreign-worker', 'src/secret.ts', '2026-12-02T09:01:05.000Z');

  // 1. Whole-conversation summary aggregates all visible Swarm worker edits & member attribution.
  const whole = await f.call('conversations.changes_summary', { conversation_id: 'swarm-chat' });
  assert.deepEqual(
    whole.files.map((file: any) => file.path).sort(),
    ['src/epoch2.ts', 'src/sqlite.ts', 'src/transport.ts'],
  );
  assert.equal(whole.additions, 9);
  assert.equal(whole.deletions, 3);
  assert.ok(whole.files.every((file: any) => file.restorable === true));
  assert.deepEqual(
    whole.members.map((m: any) => m.member_id).sort(),
    ['coordinator', 'sqlite-optimizer', 'transport-fixer'],
  );

  // 2. Detail lookup works on a worker-edited file for both whole conversation and terminal turn.
  const transportFile = whole.files.find((file: any) => file.path === 'src/transport.ts');
  const detailWhole = await f.call('conversations.changes_detail', {
    conversation_id: 'swarm-chat',
    file_id: transportFile.id,
  });
  assert.equal(detailWhole.changes.length, 1);
  assert.equal(detailWhole.changes[0].session_id, 'sws-worker-a');
  assert.equal(detailWhole.changes[0].operation_id, opWorkerA);
  assert.equal(detailWhole.changes[0].restorable, true);

  // 3. Per-epoch turn attribution in conversations.messages + changes_summary(session_id):
  // intermediate turns do not duplicate worker edits; each epoch's terminal turn owns its epoch's workers.
  const messages = await f.call('conversations.messages', { conversation_id: 'swarm-chat', limit: 20 });
  const msgById = new Map<string, any>(messages.map((item: any) => [item.id, item]));
  assert.deepEqual(msgById.get('coord-e1-dispatch').changes_summary.files, []);
  assert.deepEqual(msgById.get('coord-e1-mid').changes_summary.files, []);
  assert.deepEqual(
    msgById.get('coord-e1-final').changes_summary.files.map((file: any) => file.path).sort(),
    ['src/sqlite.ts', 'src/transport.ts'],
  );
  assert.deepEqual(
    msgById.get('coord-e2-dispatch').changes_summary.files.map((file: any) => file.path),
    ['src/epoch2.ts'],
  );

  const e1TurnSummary = await f.call('conversations.changes_summary', {
    conversation_id: 'swarm-chat',
    session_id: 'coord-e1-final',
  });
  assert.deepEqual(
    e1TurnSummary.files.map((file: any) => file.path).sort(),
    ['src/sqlite.ts', 'src/transport.ts'],
  );
  const e1TurnDetail = await f.call('conversations.changes_detail', {
    conversation_id: 'swarm-chat',
    session_id: 'coord-e1-final',
    file_id: transportFile.id,
  });
  assert.equal(e1TurnDetail.changes[0].operation_id, opWorkerA);

  // 4. Direct worker session_id lookup works for owned Swarm workers, and rejects foreign Swarm workers.
  const workerOnly = await f.call('conversations.changes_summary', {
    conversation_id: 'swarm-chat',
    session_id: 'sws-worker-b',
  });
  assert.deepEqual(workerOnly.files.map((file: any) => file.path), ['src/sqlite.ts']);
  await assert.rejects(
    f.call('conversations.changes_summary', {
      conversation_id: 'swarm-chat',
      session_id: 'sws-foreign-worker',
    }),
    { code: 'SCOPE_DENIED' },
  );

  // 5. rewind_preview includes Swarm worker operations in the rewound range.
  const previewE2 = await f.call('conversations.rewind_preview', {
    conversation_id: 'swarm-chat',
    turn_id: 'coord-e2-dispatch',
  });
  assert.deepEqual(previewE2.changes.files.map((file: any) => file.path), ['src/epoch2.ts']);
  assert.deepEqual(previewE2.restore_operation_ids, [opWorkerE2]);

  const previewAll = await f.call('conversations.rewind_preview', {
    conversation_id: 'swarm-chat',
    turn_id: 'coord-e1-dispatch',
  });
  assert.deepEqual(
    previewAll.restore_operation_ids.sort(),
    [opWorkerA, opWorkerB, opWorkerE2].sort(),
  );

  // 6. Rewinding to before Epoch 2 excludes Epoch 2 worker edits from the active branch.
  f.backend.conversations.branchStore.fork(
    'swarm-chat',
    'coord-e1-final',
    ['coord-e1-dispatch', 'coord-e1-mid', 'coord-e1-final'],
    'branch-after-e1',
    'Before Epoch 2',
  );
  const afterRewind = await f.call('conversations.changes_summary', { conversation_id: 'swarm-chat' });
  assert.deepEqual(
    afterRewind.files.map((file: any) => file.path).sort(),
    ['src/sqlite.ts', 'src/transport.ts'],
  );
  await assert.rejects(
    f.call('conversations.changes_summary', {
      conversation_id: 'swarm-chat',
      session_id: 'sws-worker-e2',
    }),
    { code: 'SCOPE_DENIED' },
  );

  // 7. Forking from a Swarm conversation does not leak parent Swarm edits into the fork's whole-chat summary.
  await f.create('swarm-fork');
  f.turn('swarm-fork', 'fork-own-turn', 'src/fork-only.ts');
  f.backend.conversations.branchStore.fork(
    'swarm-fork',
    'coord-e1-final',
    ['coord-e1-dispatch', 'coord-e1-final', 'fork-own-turn'],
    'fork-branch',
    'Forked from Swarm',
  );
  const forkSummary = await f.call('conversations.changes_summary', { conversation_id: 'swarm-fork' });
  assert.deepEqual(forkSummary.files.map((file: any) => file.path), ['src/fork-only.ts']);
});
