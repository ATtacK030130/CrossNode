import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { conversationProcedures } from '../packages/coordinator/src/conversation-contracts.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { DatabaseSync } from 'node:sqlite';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-chat-attachments-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(resolved, path.resolve(directory));
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-chat-attachments-'));
    await fs.rm(resolved, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  await call('agent_profiles.create', {
    id: 'attachment-fixture',
    name: 'Fixture',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
  });
  const conversation = await call('conversations.create', {
    id: 'attachment-chat',
    project_id: fixture.config.workspace.id,
    agent_profile_id: 'attachment-fixture',
    expected_profile_revision: 1,
  });
  const launches: Record<string, any>[] = [];
  backend.conversations.ports.launch = (request) => {
    launches.push(request);
    return { id: request.id, status: 'accepted' } as any;
  };
  const artifacts = new Artifacts(backend.db);
  const file = await artifacts.capture(
    host,
    'attachment/note.txt',
    Buffer.from('Synthetic attachment data.'),
  );
  const send = (id: string, extra: Record<string, unknown> = {}) =>
    call('conversations.send', {
      conversation_id: conversation.id,
      id,
      expected_revision: 1,
      text: '',
      attachments: [{ artifact_id: file.id }],
      idempotency_key: id,
      ...extra,
    });
  return { directory, fixture, host, backend, call, conversation, file, send, launches };
}

test('Attachment-only messages retain immutable metadata, authorize only their artifacts and replay without another launch', async (t) => {
  const f = await setup(t);
  const sent = await f.send('attachment-turn');
  assert.equal(sent.turn.text, '');
  assert.equal(sent.turn.attachments.length, 1);
  assert.equal(sent.turn.attachments[0].artifact_id, f.file.id);
  assert.equal(sent.turn.attachments[0].path, f.file.path);
  assert.equal(sent.turn.attachments[0].hash, f.file.hash);
  assert.equal(sent.turn.attachments[0].bytes, f.file.bytes);
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].prompt, 'Please inspect the attached files.');
  assert.deepEqual(f.launches[0].attachments, [{ artifact_id: f.file.id }]);
  const grant = f.host.config.grants.find((item) => item.id === f.launches[0].grant_id);
  assert.deepEqual(grant?.artifact_ids, [f.file.id]);
  const replayed = await f.send('attachment-turn');
  assert.deepEqual(replayed.turn.attachments, sent.turn.attachments);
  assert.equal(f.launches.length, 1);
  const messages = await f.call('conversations.messages', { conversation_id: f.conversation.id });
  assert.deepEqual(messages[0].attachments, sent.turn.attachments);
  assert.equal(JSON.stringify(messages).includes('Synthetic attachment data.'), false);
  assert.equal(f.host.store.operationCount(), 0);
});

test('A foreign or missing artifact is rejected before recording the message, issuing a grant or launching an Agent', async (t) => {
  const f = await setup(t);
  f.backend.db
    .prepare('UPDATE artifacts SET project_id=? WHERE id=?')
    .run('another-project', f.file.id);
  const grants = f.host.config.grants.length;
  await assert.rejects(f.send('foreign-turn'), { code: 'NOT_FOUND' });
  await assert.rejects(f.send('missing-turn', { attachments: [{ artifact_id: 'missing-file' }] }), {
    code: 'NOT_FOUND',
  });
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) AS n FROM conversation_turns').get()?.n, 0);
  assert.equal(f.host.config.grants.length, grants);
  assert.equal(f.launches.length, 0);
});

test('Send validation accepts text or up to 1500 unique attachments and rejects empty, excess or duplicated requests', () => {
  const base = {
    conversation_id: 'chat',
    id: 'turn',
    expected_revision: 1,
    idempotency_key: 'once',
  };
  const schema = conversationProcedures['conversations.send'];
  assert.equal(schema.parse({ ...base, text: 'hello' }).attachments.length, 0);
  assert.equal(schema.parse({ ...base, attachments: [{ artifact_id: 'file-one' }] }).text, '');
  const attachments = Array.from({ length: 1500 }, (_, index) => ({ artifact_id: 'file-' + index }));
  assert.equal(schema.parse({ ...base, attachments }).attachments.length, 1500);
  assert.throws(() => schema.parse(base));
  assert.throws(() => schema.parse({ ...base, text: '  ', attachments: [] }));
  assert.throws(() =>
    schema.parse({ ...base, attachments: [...attachments, { artifact_id: 'file-extra' }] }),
  );
  assert.throws(() =>
    schema.parse({ ...base, attachments: [{ artifact_id: 'same' }, { artifact_id: 'same' }] }),
  );
});

test('Later turns retain this context attachment scope while a new context clears it without re-sending old images', async (t) => {
  const f = await setup(t);
  await f.send('first-with-file');
  f.backend.db
    .prepare('UPDATE conversation_turns SET status=? WHERE id=?')
    .run('succeeded', 'first-with-file');
  const follow = await f.send('follow-up', {
    expected_revision: 2,
    text: 'Continue examining the previous file.',
    attachments: [],
  });
  const grant = f.host.config.grants.find((item) => item.id === f.launches[1].grant_id);
  assert.deepEqual(grant?.artifact_ids, [f.file.id]);
  assert.deepEqual(f.launches[1].attachments, []);
  assert.deepEqual(follow.turn.attachments, []);
  f.backend.db
    .prepare('UPDATE conversation_turns SET status=? WHERE id=?')
    .run('succeeded', 'follow-up');
  await f.send('fresh-context', {
    expected_revision: 3,
    text: 'Start a different topic.',
    attachments: [],
    new_context: true,
  });
  const resetGrant = f.host.config.grants.find((item) => item.id === f.launches[2].grant_id);
  assert.deepEqual(resetGrant?.artifact_ids, []);
  f.backend.db
    .prepare('UPDATE conversation_turns SET status=? WHERE id=?')
    .run('succeeded', 'fresh-context');
  await f.send('after-reset', {
    expected_revision: 4,
    text: 'Continue fresh topic.',
    attachments: [],
  });
  const afterReset = f.host.config.grants.find((item) => item.id === f.launches[3].grant_id);
  assert.deepEqual(afterReset?.artifact_ids, []);
});

test('Attachment context overflow fails explicitly instead of silently dropping older permissions', async (t) => {
  const f = await setup(t);
  await f.send('context-limit-source');
  f.backend.db
    .prepare('UPDATE conversation_turns SET status=?,attachments_json=? WHERE id=?')
    .run(
      'succeeded',
      JSON.stringify(
        Array.from({ length: 10000 }, (_, index) => ({ artifact_id: 'historical-' + index })),
      ),
      'context-limit-source',
    );
  const grants = f.host.config.grants.length;
  const before = f.backend.db.prepare('SELECT attachments_json FROM conversation_turns WHERE id=?').get('context-limit-source');
  await assert.rejects(f.send('context-limit', { expected_revision: 2 }), {
    code: 'ATTACHMENT_CONTEXT_LIMIT',
  });
  assert.equal(f.host.config.grants.length, grants);
  assert.equal(f.launches.length, 1);
  assert.deepEqual(f.backend.db.prepare('SELECT attachments_json FROM conversation_turns WHERE id=?').get('context-limit-source'), before);
  assert.equal(
    f.backend.db.prepare('SELECT 1 FROM conversation_turns WHERE id=?').get('context-limit'),
    undefined,
  );
  // The same complete historical scope remains usable without adding a new
  // attachment; it must not be silently truncated to an older product limit.
  // This boundary fixture needs catalog entries too: grants correctly reject
  // nonexistent artifact IDs even when they were placed in historical metadata.
  const historical = f.backend.db.prepare(`INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at)
    SELECT ?,project_id,path,hash,bytes,created_at FROM artifacts WHERE id=?`);
  f.backend.db.exec('BEGIN');
  try {
    for (let index = 0; index < 10000; index++) historical.run('historical-' + index, f.file.id);
    f.backend.db.exec('COMMIT');
  } catch (error) { f.backend.db.exec('ROLLBACK'); throw error; }
  const atLimit = await f.send('context-at-limit', { expected_revision: 2, text: 'Continue with existing files.', attachments: [] });
  assert.equal(atLimit.turn.status, 'accepted', JSON.stringify(atLimit.turn.error));
  assert.equal(f.launches.length, 2);
  const existing = f.host.config.grants.find(item => item.id === f.launches[1].grant_id)!;
  assert.equal(existing.artifact_ids?.length, 10000);
  assert.equal(existing.artifact_ids?.[0], 'historical-0');
  assert.equal(existing.artifact_ids?.at(-1), 'historical-9999');
});

test('Approval continuation preserves the source attachment and its explicit artifact grant', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,native_session_id TEXT,runtime_directory TEXT,provider TEXT,request_json TEXT,result_json TEXT,updated_at TEXT,project_id TEXT,grant_id TEXT,node_id TEXT);
      CREATE TABLE operations(id TEXT,status TEXT,updated_at TEXT,created_at TEXT,grant_id TEXT,tool TEXT,result_json TEXT);
      CREATE TABLE file_changes(operation_id TEXT,status TEXT);
      CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);`);
    new Artifacts(db);
    db.prepare(
      'INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at) VALUES(?,?,?,?,?,?)',
    ).run(
      'source-file',
      'project',
      'attachment/note.txt',
      'sha256:' + 'a'.repeat(64),
      12,
      new Date().toISOString(),
    );
    const old = new Date(Date.now() - 60000).toISOString();
    const launches: Record<string, any>[] = [],
      grants: Record<string, any>[] = [];
    const sessions = {
      live: new Map(),
      get: (id: string) => {
        const row = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!;
        return { ...row, project_id: 'project', node_id: 'local', result: {} };
      },
    };
    const host = {
      closed: false,
      maintenance: false,
      config: { grants, command_profiles: [], node_id:'local', workspace:{root:process.cwd()} },
      checkouts: {list:()=>[{checkout_id:'primary',code_root:process.cwd()}]},
      store: {
        db,
        hasUnresolvedMutations: () => false,
        revocationReason: () => null,
        approvalOutcomes: (id: string) =>
          id === 'grant-original'
            ? [
                {
                  operation_id: 'op-original',
                  approval_state: 'approved',
                  operation_status: 'succeeded',
                  decided_at: new Date(Date.now() - 30000).toISOString(),
                  result: { ok: true },
                },
              ]
            : [],
        approvalEnvelope: () => ({ origin: 'owner_revalidated' }),
      },
    };
    const chat = new Conversations(
      db,
      sessions as any,
      {
        get: () => ({
          id: 'agent',
          revision: 1,
          archived_at: null,
          provider: 'claude',
          name: 'Fake',
        }),
      } as any,
      {
        assertProject: () => {},
        host: () => host as any,
        validate: async () => {},
        abandonGrant: async () => {},
        issueGrant: async (input) => {
          const grant = { ...input, id: 'grant-' + input.session_id };
          grants.push(grant);
          return grant;
        },
        launch: (input) => {
          launches.push(input);
          db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
            String(input.id),
            String(input.idempotency_key),
            'succeeded',
            'native-' + input.id,
            'fake-runtime',
            'claude',
            JSON.stringify(input),
            '{}',
            old,
            'project',
            String(input.grant_id),
            'local',
          );
          return sessions.get(String(input.id)) as any;
        },
      },
    );
    chat.create({
      id: 'chat',
      project_id: 'project',
      agent_profile_id: 'agent',
      expected_profile_revision: 1,
    });
    await chat.send({
      conversation_id: 'chat',
      id: 'original',
      expected_revision: 1,
      text: 'Inspect this file.',
      attachments: [{ artifact_id: 'source-file' }],
      idempotency_key: 'original',
    });
    await chat.reconcileApprovals();
    assert.equal(launches.length, 2);
    assert.equal(launches[1].resume_from, 'original');
    assert.deepEqual(launches[1].attachments, [{ artifact_id: 'source-file' }]);
    assert.deepEqual(grants[1].artifact_ids, ['source-file']);
    const messages = chat.messages({ conversation_id: 'chat', limit: 10 });
    assert.equal(messages[1].approval_resume, true);
    assert.equal(messages[1].attachments[0].artifact_id, 'source-file');
    await chat.reconcileApprovals();
    assert.equal(launches.length, 2);
  } finally {
    db.close();
  }
});
