import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamChat } from '../packages/coordinator/src/team-chat.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import type { Host } from '../packages/p0-host/src/host.ts';

const owner = { type: 'owner' } as const;
const timestamp = '2026-11-01T00:00:00.000Z';

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db, { recover: false });
  store.create({
    id: 'team',
    project_id: 'project',
    task_id: 'task',
    name: 'Team',
    goal: 'Original goal',
    supervisor_member_id: 'lead',
    members: ['lead', 'worker'].map((id) => ({
      id,
      agent_profile_id: id,
      expected_profile_revision: 1,
      role: 'builder',
      scope: { modes: ['read'] },
    })),
    limits: { max_jobs: 40, max_supervisor_rounds: 32, max_concurrent: 2 },
  });
  store.start('team', store.get('team').revision);
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE fixture_approvals(sequence INTEGER PRIMARY KEY AUTOINCREMENT,operation_id TEXT,grant_id TEXT,tool TEXT);`);
  let approvalReads = 0;
  let unavailable: Error | undefined;
  let phase = 'thinking';
  const host = {
    closed: false,
    store: {
      pendingApprovals: () => {
        approvalReads++;
        return db
          .prepare('SELECT operation_id,grant_id,tool FROM fixture_approvals ORDER BY sequence')
          .all();
      },
    },
  };
  const chat = new TeamChat(
    db,
    store,
    () => {
      if (unavailable) throw unavailable;
      return host as unknown as Host;
    },
    () => ({ phase, source: 'native', updated_at: timestamp, tool: null, command_profile: null }),
  );
  const job = (id: string, kind: 'supervisor' | 'work' = 'supervisor', grant = 'grant-' + id) => {
    store.enqueue(
      'team',
      store.get('team').revision,
      {
        id,
        member_id: kind === 'supervisor' ? 'lead' : 'worker',
        kind,
        access: 'read',
        prompt: 'Task',
        title: id,
      },
      owner,
      'enqueue-' + id,
    );
    store.claim('team', id, 'session-' + id);
    store.bindSession(id, 'session-' + id, grant);
    db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session-' + id, 'codex');
  };
  const event = (id: string, kind: string, payload: unknown) =>
    db
      .prepare(
        'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
      )
      .run('session-' + id, kind, JSON.stringify(payload), timestamp);
  const native = (id: string, value: Record<string, unknown>) => {
    const normalized = normalizeCodexEvent(value);
    event(id, normalized.kind, { ...normalized, native: value });
  };
  const approval = (operation: string, grant: string) =>
    db
      .prepare('INSERT INTO fixture_approvals(operation_id,grant_id,tool) VALUES(?,?,?)')
      .run(operation, grant, 'changes_apply');
  const page = (before?: number, limit = 20) => chat.page('team', before, limit);
  return {
    db,
    store,
    host,
    chat,
    job,
    event,
    native,
    approval,
    page,
    approvalReads: () => approvalReads,
    setUnavailable: (error?: Error) => {
      unavailable = error;
    },
    setPhase: (value: string) => {
      phase = value;
    },
  };
}

test('one fresh approval read per page preserves job order, approval order and grant scope', (t) => {
  const f = setup(t);
  for (const [id, kind, grant] of [
    ['first', 'supervisor', 'first'],
    ['second', 'supervisor', 'second'],
    ['worker', 'work', 'worker'],
  ] as const) {
    f.job(id, kind, grant);
    f.store.finishJob(id, 'succeeded');
  }
  f.approval('second-first', 'second');
  f.approval('unrelated', 'outside');
  f.approval('first-one', 'first');
  f.approval('first-two', 'first');
  f.approval('worker-one', 'worker');
  const first = f.page();
  assert.equal(f.approvalReads(), 1);
  assert.deepEqual(
    first.pending_approvals.map((row) => [row.job_id, row.operation_id]),
    [
      ['first', 'first-one'],
      ['first', 'first-two'],
      ['second', 'second-first'],
      ['worker', 'worker-one'],
    ],
  );
  assert.ok(
    first.items
      .filter((item) => item.role === 'assistant')
      .every((item) => item.state === 'blocked'),
  );
  f.db.prepare('DELETE FROM fixture_approvals WHERE grant_id IN (?,?)').run('first', 'worker');
  const next = f.page();
  assert.equal(f.approvalReads(), 2);
  assert.deepEqual(
    next.pending_approvals.map((row) => row.operation_id),
    ['second-first'],
  );
  assert.equal(next.items.find((item) => item.job_id === 'first')?.state, 'completed');
});

test('stable visible and off-page replies do not write either projection or advance chat sequences', (t) => {
  const f = setup(t);
  for (let i = 0; i < 6; i++) {
    const id = 'round-' + i;
    f.job(id);
    f.native(id, { method: 'item/agentMessage/delta', params: { delta: 'Reply ' + i } });
    f.store.finishJob(id, 'succeeded');
  }
  const initial = f.page();
  // AssistantOutputStore normalizes its serialized field order once on reread;
  // measure steady refreshes after all display caches have been materialized.
  assert.deepEqual(f.page(), initial);
  const changes = () => Number(f.db.prepare('SELECT total_changes() AS n').get()!.n);
  const sequence = () =>
    f.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='team_chat_items'").get()!.seq;
  let before = changes(),
    priorSequence = sequence();
  for (let i = 0; i < 5; i++) assert.deepEqual(f.page(), initial);
  assert.equal(changes() - before, 0, 'unchanged page performs zero row writes');
  assert.equal(sequence(), priorSequence, 'unchanged input seeds do not consume sequence numbers');
  f.store.send('team', f.store.get('team').revision, 'next-round', 'Next question', 'send-next');
  const newest = f.page(undefined, 2);
  assert.equal(
    newest.items.some((item) => item.id === initial.latest_result_id),
    false,
  );
  assert.equal(newest.latest_result_id, initial.latest_result_id);
  before = changes();
  priorSequence = sequence();
  for (let i = 0; i < 5; i++) assert.deepEqual(f.page(undefined, 2), newest);
  assert.equal(
    changes() - before,
    0,
    'off-page latest-result maintenance also avoids unchanged writes',
  );
  assert.equal(sequence(), priorSequence);
  assert.equal(
    f.page(newest.latest_result_sequence! + 1, 1).items[0]?.id,
    initial.latest_result_id,
  );
});

test('new events, activity, approvals, terminal status and image assets remain visible on the next refresh', (t) => {
  const f = setup(t);
  f.job('image');
  const first = f.page().items.at(-1)!;
  assert.equal(first.activity?.phase, 'thinking');
  f.setPhase('responding');
  f.event('image', 'image.updated', {
    image: { id: 'image-1', status: 'generating', started_at: timestamp, updated_at: timestamp },
  });
  const generating = f.page().items.at(-1)!;
  assert.equal(generating.sequence, first.sequence);
  assert.equal(generating.activity?.phase, 'responding');
  assert.equal(generating.assistant_output?.images?.[0].status, 'generating');
  f.approval('approval-image', 'grant-image');
  assert.equal(f.page().items.at(-1)?.state, 'blocked');
  f.db.exec('DELETE FROM fixture_approvals');
  assert.equal(f.page().items.at(-1)?.state, 'running');
  f.event('image', 'image.updated', {
    image: {
      id: 'image-1',
      status: 'completed',
      started_at: timestamp,
      updated_at: timestamp,
      asset: {
        artifact_id: 'artifact_generated',
        asset_url: '/api/v1/attachments/artifact_generated?project_id=project',
        mime_type: 'image/png',
        bytes: 68,
        width: 1,
        height: 1,
      },
    },
  });
  assert.equal(f.page().latest_result_id, null);
  f.store.finishJob('image', 'succeeded');
  const completed = f.page();
  assert.equal(completed.items.at(-1)?.state, 'completed');
  assert.equal(completed.items.at(-1)?.activity, null);
  assert.equal(
    completed.items.at(-1)?.assistant_output?.images?.[0].asset?.artifact_id,
    'artifact_generated',
  );
  assert.equal(completed.latest_result_id, first.id);
  assert.equal(completed.latest_result_sequence, first.sequence);
});

test('closed projects retain history while unexpected Host and SQLite errors are not presented as zero approvals', (t) => {
  const f = setup(t);
  f.job('round');
  f.store.finishJob('round', 'succeeded');
  f.native('round', { method: 'item/agentMessage/delta', params: { delta: 'Historical reply' } });
  f.page();
  f.setUnavailable(new CrossnodeError('PROJECT_CLOSED', 'Project is closed'));
  assert.equal(f.page().items.at(-1)?.text, 'Historical reply');
  f.setUnavailable();
  f.host.closed = true;
  assert.deepEqual(f.page().pending_approvals, []);
  f.host.closed = false;
  const unexpected = new Error('Host lookup failed');
  f.setUnavailable(unexpected);
  assert.throws(
    () => f.page(),
    (error) => error === unexpected,
  );
  f.setUnavailable();
  f.db.exec('DROP TABLE fixture_approvals');
  assert.throws(() => f.page(), /no such table: fixture_approvals/);
});
