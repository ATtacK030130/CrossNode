import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamChat } from '../packages/coordinator/src/team-chat.ts';
import { TeamService } from '../packages/coordinator/src/team-service.ts';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';

const owner = { type: 'owner' } as const;
function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db, { recover: false });
  store.create({
    id: 'team',
    project_id: 'project',
    task_id: 'task',
    name: 'Test team',
    goal: 'Original task',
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
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT,tool TEXT);`);
  const chat = new TeamChat(
    db,
    store,
    () =>
      ({
        store: {
          db,
          pendingApprovals: () =>
            db
              .prepare(
                "SELECT id AS operation_id,grant_id,tool FROM operations WHERE status='awaiting_approval'",
              )
              .all(),
        },
      }) as any,
  );
  const job = (id: string, kind: 'supervisor' | 'work' = 'supervisor') => {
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
    store.bindSession(id, 'session-' + id, 'grant-' + id);
    db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session-' + id, 'codex');
  };
  const report = (id: string, jobId: string, status = 'completed', summary = 'Result') =>
    store.report(
      'team',
      store.get('team').revision,
      { id, job_id: jobId, reported_status: status, summary },
      owner,
      'report-' + id,
    );
  const native = (jobId: string, event: Record<string, unknown>) => {
    const normalized = normalizeCodexEvent(event);
    db.prepare(
      'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
    ).run(
      'session-' + jobId,
      normalized.kind,
      JSON.stringify({ ...normalized, native: event }),
      new Date().toISOString(),
    );
  };
  return { db, store, chat, job, report, native };
}

test('queued and running supervisor insertions stay visible until confirmed or cancelled without duplicate history', t => {
  const f = setup(t);
  f.job('original');
  const entry = f.store.interject('team', f.store.get('team').revision, {
    id: 'input', member_id: 'lead', job_id: 'original', mode: 'append', text: 'Please use the added information',
  }, owner, 'input');
  const first = f.chat.page('team', undefined, 100).items.filter(item => item.interjection?.id === entry.id);
  assert.equal(first.length, 1);
  assert.equal(first[0].state, 'queued', 'a running job does not prove it consumed the input');
  assert.equal(first[0].interjection?.status, 'pending');
  f.store.confirmInterjection('team', f.store.get('team').revision, { interjection_id: 'input', status: 'confirmed' },
    { type: 'agent', member_id: 'lead', job_id: 'original', supervisor_term: 1 }, 'confirm');
  const confirmed = f.chat.page('team', undefined, 100).items.find(item => item.interjection?.id === 'input')!;
  assert.equal(confirmed.id, first[0].id);
  assert.equal(confirmed.sequence, first[0].sequence);
  assert.equal(confirmed.interjection?.status, 'confirmed');
  f.store.stopReply('team', f.store.get('team').revision);
  const stopped = f.chat.page('team', undefined, 100).items.filter(item => item.interjection?.id === 'input');
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].state, 'cancelled');
  assert.equal(stopped[0].text, first[0].text);
});

test('live delivery receipts update the same visible user message without claiming task completion', t => {
  const f = setup(t);
  f.job('original');
  const entry = f.store.interject('team', f.store.get('team').revision, {
    id: 'live-input', member_id: 'lead', job_id: 'original', mode: 'append', text: 'Keep this message visible',
  }, owner, 'live-input');
  const before = f.chat.page('team', undefined, 100).items.find(item => item.interjection?.id === entry.id)!;
  for (const status of ['accepted', 'unknown'] as const) {
    const row = f.db.prepare('SELECT payload_json FROM team_interjections WHERE id=?').get(entry.id)!;
    const saved = JSON.parse(String(row.payload_json));
    saved.delivery = {status, delivery: 'current_turn', native_message_id: 'native-input'};
    f.db.prepare('UPDATE team_interjections SET payload_json=? WHERE id=?').run(JSON.stringify(saved), entry.id);
    const items = f.chat.page('team', undefined, 100).items.filter(item => item.interjection?.id === entry.id);
    assert.equal(items.length, 1);
    assert.equal(items[0].id, before.id);
    assert.equal(items[0].sequence, before.sequence);
    assert.equal(items[0].text, before.text);
    assert.equal(items[0].state, status === 'accepted' ? 'completed' : 'unknown');
    assert.deepEqual(items[0].interjection?.delivery, saved.delivery);
    assert.equal(f.store.getJob('original').status, 'running', 'delivery is not job completion');
  }
});

test('supervisor insertion fallback replies appear in chat without becoming coordination jobs', t => {
  const f = setup(t);
  const entry = f.store.interject('team', f.store.get('team').revision, {
    id: 'input', member_id: 'lead', text: 'Additional instructions',
  }, owner, 'input');
  const delivery = f.store.getJob(entry.delivery_job_id!);
  assert.equal(delivery.kind, 'work');
  assert.equal(delivery.access, 'read');
  assert.equal(f.chat.page('team', undefined, 100).items.filter(item => item.interjection?.id === 'input').length, 1);
  f.store.claim('team', delivery.id, 'session-' + delivery.id);
  f.store.bindSession(delivery.id, 'session-' + delivery.id, 'grant-' + delivery.id);
  f.db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session-' + delivery.id, 'codex');
  f.native(delivery.id, { method: 'item/agentMessage/delta', params: { delta: 'I received the additional instructions.' } });
  f.store.finishJob(delivery.id, 'succeeded');
  const items = f.chat.page('team', undefined, 100).items;
  assert.ok(items.some(item => item.role === 'assistant' && item.job_id === delivery.id && item.text.includes('received')));
});

test('a blocked insertion is projected before its delivery placeholder without changing job time or chat identities', t => {
  const f = setup(t);
  f.store.needsAttention('team', 'VALIDATION_REJECTED:TEAM_PROFILE_CHANGED');
  const entry = f.store.interject('team', f.store.get('team').revision, {
    id: 'delayed-input', member_id: 'lead', text: 'Add this to the queued task',
  }, owner, 'delayed-input');
  const job = f.store.getJob(entry.delivery_job_id!);
  // Make the natural enqueue-before-message timestamp difference deterministic.
  const row = f.db.prepare("SELECT id,payload_json FROM team_messages WHERE team_id='team' AND json_extract(payload_json,'$.source')='owner'").get()!;
  const message = JSON.parse(String(row.payload_json));
  message.created_at = new Date(Date.parse(job.created_at) + 1000).toISOString();
  f.db.prepare('UPDATE team_messages SET payload_json=? WHERE id=?').run(JSON.stringify(message), row.id);
  const first = f.chat.page('team', undefined, 100).items;
  const input = first.find(item => item.interjection?.id === entry.id)!;
  const reply = first.find(item => item.role === 'assistant' && item.job_id === job.id)!;
  assert.equal(input.state, 'queued');
  assert.equal(reply.state, 'queued');
  assert.ok(input.sequence < reply.sequence);
  assert.equal(reply.created_at, input.created_at);
  const again = f.chat.page('team', undefined, 100).items;
  assert.deepEqual(again.map(item => [item.id, item.sequence]), first.map(item => [item.id, item.sequence]));
  assert.equal(again.find(item => item.id === reply.id)?.created_at, input.created_at);
  assert.equal(f.store.getJob(job.id).created_at, job.created_at);
});

test('team chat projects only supervisor assistant output with stable streaming identity and report fallback', (t) => {
  const f = setup(t);
  f.job('lead-round');
  f.job('worker-round', 'work');
  f.report('lead-report', 'lead-round', 'progress', 'Supervisor fallback');
  f.report('worker-report', 'worker-round', 'completed', 'Private worker report');
  assert.equal(f.chat.page('team', undefined, 20).items.at(-1)?.text, 'Supervisor fallback');
  f.native('lead-round', { method: 'item/agentMessage/delta', params: { delta: 'Actual ' } });
  f.native('lead-round', {
    method: 'item/reasoning/textDelta',
    params: { delta: 'PRIVATE THINKING' },
  });
  f.native('worker-round', { method: 'item/agentMessage/delta', params: { delta: 'Worker body' } });
  const first = f.chat.page('team', undefined, 20),
    reply = first.items.at(-1)!;
  assert.equal(reply.text, 'Actual ');
  assert.equal(reply.source, 'assistant_output');
  assert.equal(first.items.length, 2);
  f.native('lead-round', { method: 'item/agentMessage/delta', params: { delta: 'result.' } });
  const second = f.chat.page('team', undefined, 20).items.at(-1)!;
  assert.equal(second.id, reply.id);
  assert.equal(second.sequence, reply.sequence);
  assert.equal(second.text, 'Actual result.');
  assert.equal(
    new TeamChat(f.db, f.store, () => ({ store: { db: f.db, pendingApprovals: () => [] } }) as any)
      .page('team', undefined, 20)
      .items.at(-1)?.text,
    'Actual result.',
  );
  assert.deepEqual(second.report_ids, ['lead-report']);
});

test('team chat keeps historical supervisor replies when supervision changes and pages in stable order', (t) => {
  const f = setup(t);
  f.job('round-1');
  f.report('r1', 'round-1');
  f.store.finishJob('round-1', 'succeeded');
  f.chat.page('team', undefined, 20);
  f.store.send('team', f.store.get('team').revision, 'round-2', 'Next question', 'send-2');
  const latest = f.chat.page('team', undefined, 2);
  assert.deepEqual(
    latest.items.map((item) => item.role),
    ['user', 'assistant'],
  );
  assert.equal(latest.has_more, true);
  assert.equal(latest.latest_result_id, 'reply:round-1');
  assert.equal(
    f.chat.page('team', latest.latest_result_sequence! + 1, 1).items[0]?.id,
    'reply:round-1',
  );
  const prior = f.chat.page('team', latest.next_before!, 2);
  assert.deepEqual(
    prior.items.map((item) => item.id),
    ['goal:team', 'reply:round-1'],
  );
  assert.equal(prior.has_more, false);
  f.store.setSupervisor('team', f.store.get('team').revision, 'worker');
  assert.equal(
    f.chat.page('team', undefined, 20).items.find((item) => item.id === 'reply:round-1')?.member_id,
    'lead',
  );
});

test('team chat keeps native progress separate from the final answer across cached reads', (t) => {
  const f = setup(t);
  f.job('structured-round');
  for (const [id, phase, text] of [
    ['progress', 'commentary', 'I will inspect the files.'],
    ['answer', 'final_answer', 'Here is the final explanation.'],
  ]) {
    f.native('structured-round', { method: 'item/started', params: {
      threadId: 'native-thread', turnId: 'native-turn', item: { type: 'agentMessage', id, phase, text: '' },
    } });
    f.native('structured-round', { method: 'item/agentMessage/delta', params: {
      threadId: 'native-thread', turnId: 'native-turn', itemId: id, delta: text,
    } });
    f.native('structured-round', { method: 'item/completed', params: {
      threadId: 'native-thread', turnId: 'native-turn', item: { type: 'agentMessage', id, phase, text },
    } });
  }
  f.native('structured-round', { method: 'turn/completed', params: {
    threadId: 'native-thread', turn: { id: 'native-turn', status: 'completed' },
  } });
  f.store.finishJob('structured-round', 'succeeded');
  const reply = f.chat.page('team', undefined, 20).items.at(-1)!;
  assert.equal(reply.assistant_output?.messages.find((m) => m.channel === 'progress')?.text, 'I will inspect the files.');
  assert.equal(reply.assistant_output?.messages.find((m) => m.id === reply.assistant_output?.final_message_id)?.text, 'Here is the final explanation.');
  assert.deepEqual(f.chat.page('team', undefined, 20).items.at(-1)?.assistant_output, reply.assistant_output);
  assert.equal(reply.text, 'I will inspect the files.Here is the final explanation.');
});

const generatedAsset = {
  artifact_id: 'artifact_generated',
  asset_url: '/api/v1/attachments/artifact_generated?project_id=project',
  mime_type: 'image/png', bytes: 68, width: 1, height: 1,
};
function imageEvent(db: DatabaseSync, jobId: string, status: string, metadata: Record<string, unknown> = {}) {
  const timestamp = '2026-10-30T00:00:00.000Z';
  db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)').run(
    'session-' + jobId, 'image.updated', JSON.stringify({ image: {
      id: 'image-' + jobId, status, started_at: timestamp, updated_at: timestamp, ...metadata,
    } }), timestamp,
  );
}

test('image-only supervisor replies keep assistant source and become navigable results only after asset completion', t => {
  const f = setup(t);
  f.job('image-round');
  imageEvent(f.db, 'image-round', 'generating');
  const pending = f.chat.page('team', undefined, 20);
  const first = pending.items.at(-1)!;
  assert.equal(first.text, '');
  assert.equal(first.source, 'assistant_output');
  assert.equal(first.assistant_output?.images?.[0].status, 'generating');
  assert.equal(pending.latest_result_id, null);
  imageEvent(f.db, 'image-round', 'completed', { asset: generatedAsset });
  assert.equal(f.chat.page('team', undefined, 20).latest_result_id, null, 'a running job is not a terminal result');
  f.native('image-round', { method: 'turn/completed', params: {
    threadId: 'native-thread', turn: { id: 'native-turn', status: 'completed' },
  } });
  f.store.finishJob('image-round', 'succeeded');
  const completed = f.chat.page('team', undefined, 20), reply = completed.items.at(-1)!;
  assert.equal(reply.source, 'assistant_output');
  assert.equal(reply.text, '');
  assert.deepEqual(reply.assistant_output?.messages, []);
  assert.equal(reply.assistant_output?.final_message_id, null);
  assert.equal(reply.assistant_output?.images?.[0].asset?.artifact_id, generatedAsset.artifact_id);
  assert.equal(completed.latest_result_id, reply.id);
  assert.equal(completed.latest_result_sequence, first.sequence);
  f.store.send('team', f.store.get('team').revision, 'next-image-round', 'Another image', 'send-image');
  const later = f.chat.page('team', undefined, 2);
  assert.equal(later.items.some(item => item.id === reply.id), false);
  assert.equal(later.latest_result_id, reply.id, 'an off-page image result retains its navigation pointer');
});

test('failed, cancelled, unavailable and preview-only images never become the latest team result', t => {
  for (const status of ['generating', 'failed', 'cancelled', 'unavailable']) {
    const f = setup(t);
    f.job('image-' + status);
    imageEvent(f.db, 'image-' + status, status, { preview: generatedAsset });
    f.store.finishJob('image-' + status, 'failed');
    const page = f.chat.page('team', undefined, 20), reply = page.items.at(-1)!;
    assert.equal(reply.source, 'assistant_output');
    assert.equal(reply.text, '');
    assert.ok(reply.assistant_output?.images?.[0].preview);
    assert.equal(page.latest_result_id, null, status + ' cannot become a completed image result');
  }
  const malformed = setup(t);
  malformed.job('missing-asset');
  imageEvent(malformed.db, 'missing-asset', 'completed');
  malformed.store.finishJob('missing-asset', 'succeeded');
  assert.equal(malformed.chat.page('team', undefined, 20).latest_result_id, null);
});

test('team chat exposes current startup activity without replacing assistant text or retaining stale startup on terminal jobs', (t) => {
  const f = setup(t);
  f.job('startup-round');
  let phase = 'initializing_agent';
  const chat = new TeamChat(
    f.db,
    f.store,
    () => ({ store: { db: f.db, pendingApprovals: () => [] } }) as any,
    (sessionId) => {
      assert.equal(sessionId, 'session-startup-round');
      return {
        phase,
        source: 'lifecycle',
        updated_at: '2026-10-28T00:00:00.000Z',
        tool: null,
        command_profile: null,
      };
    },
  );
  const first = chat.page('team', undefined, 20).items.at(-1)!;
  assert.equal(first.state, 'running');
  assert.equal(first.activity?.phase, 'initializing_agent');
  assert.equal(first.text, '');
  phase = 'restoring_session';
  assert.equal(chat.page('team', undefined, 20).items.at(-1)?.activity?.phase, phase);
  f.native('startup-round', { method: 'item/agentMessage/delta', params: { delta: 'Reply only' } });
  phase = 'responding';
  const replying = chat.page('team', undefined, 20).items.at(-1)!;
  assert.equal(replying.text, 'Reply only');
  assert.equal(replying.activity?.phase, 'responding');
  f.store.finishJob('startup-round', 'failed');
  const ended = chat.page('team', undefined, 20).items.at(-1)!;
  assert.equal(ended.state, 'failed');
  assert.equal(ended.activity, null);
  assert.equal(ended.text, 'Reply only');
});

test('team chat exposes a safe per-reply connection notice without replacing partial assistant text', (t) => {
  const f = setup(t);
  f.job('network-round');
  f.native('network-round', {
    method: 'item/agentMessage/delta',
    params: { delta: 'I wrote the changes.' },
  });
  f.store.finishJob('network-round', 'failed', {
    session_result: {
      stderr: 'failed to connect to websocket, os error 10054, PRIVATE_KEY_VALUE',
      project_operations: [{ tool: 'changes_apply', status: 'succeeded' }],
    },
  });
  const reply = f.chat.page('team', undefined, 20).items.at(-1)!;
  assert.equal(reply.text, 'I wrote the changes.');
  assert.equal(reply.state, 'failed');
  assert.equal(reply.notice?.kind, 'connection');
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE_KEY_VALUE/);
});

test('pending approvals and blocked reports remain visible despite successful process exit', (t) => {
  const f = setup(t);
  f.job('round');
  f.report('r', 'round', 'blocked', 'Waiting for local approval');
  f.store.finishJob('round', 'succeeded');
  f.db
    .prepare('INSERT INTO operations VALUES(?,?,?,?)')
    .run('op', 'grant-round', 'awaiting_approval', 'apply');
  const page = f.chat.page('team', undefined, 20);
  assert.equal(page.items.at(-1)?.state, 'blocked');
  assert.equal(page.items.at(-1)?.text, 'Waiting for local approval');
  assert.deepEqual(page.pending_approvals, [
    { operation_id: 'op', job_id: 'round', tool: 'apply' },
  ]);
  assert.throws(
    () => f.store.requestReview('team', f.store.get('team').revision, owner, 'review'),
    { code: 'TEAM_UNRESOLVED' },
  );
});

for (const initial of ['review_required', 'accepted'] as const)
  test(`sending after ${initial} reopens once without mandatory review`, (t) => {
    const f = setup(t);
    f.job('round');
    f.store.finishJob('round', 'succeeded');
    f.store.requestReview('team', f.store.get('team').revision, owner, 'review');
    if (initial === 'accepted')
      f.store.review('team', f.store.get('team').revision, true, 'Owner accepted previous work.');
    const revision = f.store.get('team').revision;
    const sent = f.store.send('team', revision, 'followup', 'Please continue', 'send');
    assert.equal(f.store.get('team').status, 'running');
    assert.deepEqual(f.store.send('team', revision, 'followup', 'Please continue', 'send'), sent);
    assert.equal(f.store.messages('team', 0, 200).length, 1);
    assert.throws(() => f.store.send('team', revision, 'other', 'Changed', 'send'), {
      code: 'IDEMPOTENCY_CONFLICT',
    });
  });

test('an explicit owner message resumes paused dialogue but retains unresolved unknown barriers', (t) => {
  const f = setup(t);
  f.store.pause('team', f.store.get('team').revision);
  f.store.send('team', f.store.get('team').revision, 'queued', 'Explain status', 'queued');
  assert.equal(f.store.get('team').status, 'running');
  f.store.claim('team', 'queued', 'session-queued');
  f.store.finishJob('queued', 'unknown');
  f.store.send('team', f.store.get('team').revision, 'explain', 'Explain uncertainty', 'explain');
  assert.equal(f.store.get('team').status, 'needs_attention');
  assert.equal(f.store.claim('team', 'explain'), null);
  assert.equal(f.store.getJob('queued').status, 'unknown');
});

for (const reason of [
  'VALIDATION_REJECTED:TEAM_PROFILE_CHANGED',
  'LAUNCH_REJECTED:TEAM_PROFILE_CHANGED',
]) {
  test(`a new owner message retries ${reason} without replacing queued work or replaying receipts`, (t) => {
    const f = setup(t);
    const queued = f.store.send('team', f.store.get('team').revision, 'original', 'Original request', 'original');
    f.store.needsAttention('team', reason);
    assert.equal(f.store.claim('team', 'original', 'session-original'), null);

    const revision = f.store.get('team').revision;
    const sent = f.store.send('team', revision, 'retry', 'Please continue', 'retry');
    assert.equal(f.store.get('team').status, 'running');
    assert.equal(f.store.get('team').attention_reason, null);
    assert.deepEqual(f.store.getJob('original'), queued);
    assert.deepEqual(f.store.jobs('team').map(job => job.id).sort(), ['original', 'retry']);
    assert.equal(sent.status, 'queued');
    assert.ok(f.store.claim('team', 'original', 'session-original'));
    assert.equal(f.store.claim('team', 'original', 'session-original'), null);
    f.store.finishJob('original', 'succeeded');

    // A second validation failure must not be retried by replaying the old send receipt.
    f.store.needsAttention('team', reason);
    const blocked = f.store.get('team');
    const events = f.store.events('team');
    assert.deepEqual(f.store.send('team', revision, 'retry', 'Please continue', 'retry'), sent);
    assert.deepEqual(f.store.get('team'), blocked);
    assert.deepEqual(f.store.events('team'), events);
    assert.equal(f.store.messages('team', 0, 200).length, 2);
    assert.equal(f.store.claim('team', 'retry', 'session-retry'), null);
  });

  test(`retrying ${reason} still waits for unknown work to be reconciled`, (t) => {
    const f = setup(t);
    f.job('uncertain', 'work');
    f.store.finishJob('uncertain', 'unknown');
    f.store.needsAttention('team', reason);
    f.store.send('team', f.store.get('team').revision, 'retry', 'Please continue', 'retry');
    assert.equal(f.store.get('team').status, 'needs_attention');
    assert.equal(f.store.get('team').attention_reason, 'UNKNOWN_WORK_REQUIRES_RECONCILIATION');
    assert.equal(f.store.getJob('uncertain').status, 'unknown');
    assert.equal(f.store.getJob('uncertain').owner_reviewed, false);
    assert.equal(f.store.getJob('retry').status, 'queued');
    assert.equal(f.store.claim('team', 'retry', 'session-retry'), null);
  });
}

test('an owner message does not reopen unrelated configuration or reconciliation failures', (t) => {
  for (const reason of [
    'VALIDATION_REJECTED:TEAM_EXTENSIONS_CHANGED',
    'VALIDATION_REJECTED:SCOPE_DENIED',
    'LAUNCH_REJECTED:INVALID_CONFIG',
    'PROJECT_RECONCILIATION_REQUIRED',
  ]) {
    const f = setup(t);
    f.store.needsAttention('team', reason);
    f.store.send('team', f.store.get('team').revision, 'next', 'Please continue', 'next');
    assert.equal(f.store.get('team').status, 'needs_attention', reason);
    assert.equal(f.store.get('team').attention_reason, reason);
    assert.equal(f.store.getJob('next').status, 'queued');
    assert.equal(f.store.claim('team', 'next', 'session-next'), null);
  }
});

test('failed accepted-task continuation preserves accepted state and no user-message receipt', (t) => {
  const f = setup(t);
  f.job('round');
  f.store.finishJob('round', 'succeeded');
  f.store.requestReview('team', f.store.get('team').revision, owner, 'review');
  f.store.review('team', f.store.get('team').revision, true, 'Accepted');
  f.store.validateAssignment = () => {
    throw new Error('configuration unavailable');
  };
  assert.throws(
    () => f.store.send('team', f.store.get('team').revision, 'new', 'Please continue', 'new'),
    /configuration unavailable/,
  );
  assert.equal(f.store.get('team').status, 'accepted');
  assert.equal(f.store.messages('team', 0, 200).length, 0);
});

test('fresh owner messages renew bounded work epochs while preserving cumulative history and replay identity', (t) => {
  const f = setup(t);
  for (let index = 0; index < 40; index++) {
    const revision = f.store.get('team').revision,
      id = 'round-' + index;
    f.store.send('team', revision, id, 'Continue ' + index, 'send-' + index);
    const epoch = f.store.get('team').budget_usage.epoch;
    assert.equal(epoch, index + 1);
    assert.equal(f.store.get('team').budget_usage.supervisor_rounds, 1);
    f.store.send('team', revision, id, 'Continue ' + index, 'send-' + index);
    assert.equal(f.store.get('team').budget_usage.epoch, epoch, 'replay cannot renew a budget');
    assert.ok(f.store.claim('team', id, 'session-' + id));
    f.store.finishJob(id, 'succeeded');
  }
  assert.equal(f.store.get('team').usage.supervisor_rounds, 40);
  assert.equal(f.store.get('team').budget_usage.supervisor_rounds, 1);
  assert.equal(f.chat.page('team', undefined, 20).has_more, true);
});

test('budget renewal continues counting queued, active and uncertain old work; agents cannot renew it', (t) => {
  const f = setup(t);
  f.job('lead');
  f.job('worker', 'work');
  f.store.send('team', f.store.get('team').revision, 'queued', 'Please check', 'queued');
  assert.equal(f.store.get('team').budget_usage.jobs, 3);
  f.store.finishJob('worker', 'unknown');
  f.store.send('team', f.store.get('team').revision, 'explain', 'Explain uncertainty', 'explain');
  assert.equal(f.store.get('team').budget_usage.jobs, 4);
  assert.equal(f.store.get('team').status, 'needs_attention');
  const epoch = f.store.get('team').budget_usage.epoch;
  f.report('lead-report', 'lead', 'progress', 'Still investigating');
  assert.equal(f.store.get('team').budget_usage.epoch, epoch);
  assert.deepEqual(
    new Set(f.store.currentBudgetJobIds('team')),
    new Set(['lead', 'worker', 'queued', 'explain']),
  );
});

test('budget-only stops reopen with an owner message while the automatic scheduler remains bounded', (t) => {
  const f = setup(t);
  f.job('lead');
  f.store.finishJob('lead', 'succeeded');
  f.store.needsAttention('team', 'TEAM_COORDINATION_BUDGET_EXHAUSTED');
  f.store.send('team', f.store.get('team').revision, 'next', 'Continue please', 'next');
  assert.equal(f.store.get('team').status, 'running');
  assert.equal(f.store.get('team').attention_reason, null);
  assert.equal(f.store.get('team').budget_usage.jobs, 1);
});

test('a blocked worker cannot be presented as ready by a successful supervisor; a new owner epoch preserves the old blocker in history', (t) => {
  const f = setup(t);
  f.job('lead');
  f.job('worker', 'work');
  f.report('blocked', 'worker', 'blocked', 'Could not apply changes');
  f.store.finishJob('worker', 'succeeded');
  f.report('summary', 'lead', 'completed', 'Supervisor claims ready');
  f.store.finishJob('lead', 'succeeded');
  assert.throws(() => f.store.requestReview('team', f.store.get('team').revision, owner, 'ready'), {
    code: 'TEAM_UNRESOLVED',
  });
  f.store.send(
    'team',
    f.store.get('team').revision,
    'next',
    'Continue with my new request',
    'next',
  );
  f.store.claim('team', 'next', 'session-next');
  f.store.finishJob('next', 'succeeded');
  f.store.requestReview('team', f.store.get('team').revision, owner, 'next-ready');
  assert.equal(f.store.get('team').status, 'review_required');
  assert.equal(f.store.reports('team', 'worker')[0].reported_status, 'blocked');
});

test('supervisor continuation prompt includes visible chat excerpts and excludes native thinking and tool frames', (t) => {
  const f = setup(t);
  f.job('lead');
  f.native('lead', {
    method: 'item/agentMessage/delta',
    params: { delta: 'Here is the earlier answer.' },
  });
  f.native('lead', { method: 'item/reasoning/textDelta', params: { delta: 'PRIVATE_THINKING' } });
  f.native('lead', { method: 'item/tool/call', params: { tool: 'PRIVATE_TOOL' } });
  f.store.finishJob('lead', 'succeeded');
  f.store.send('team', f.store.get('team').revision, 'next', 'Please explain that answer', 'next');
  const team = f.store.get('team'),
    job = f.store.getJob('next');
  const prompt = (TeamService.prototype as any).jobPrompt.call(
    {
      store: f.store,
      ports: {},
      chat: (id: string, before?: number, limit = 20) => f.chat.page(id, before, limit),
    },
    team,
    team.definition.members[0],
    job,
  );
  assert.match(prompt, /Here is the earlier answer/);
  assert.match(prompt, /Please explain that answer/);
  assert.doesNotMatch(prompt, /PRIVATE_THINKING|PRIVATE_TOOL/);
});
