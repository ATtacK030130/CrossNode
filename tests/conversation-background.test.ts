import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { ConversationGoals } from '../packages/coordinator/src/conversation-goals.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import { fail } from '../packages/contracts/src/index.ts';

/** Fake native transport and real SQLite operation store: never contacts a provider. */
async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:'),
    store = new Store(':memory:');
  t.after(() => {
    db.close();
    store.db.close();
  });
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,project_id TEXT DEFAULT 'project',node_id TEXT DEFAULT 'local',key TEXT,grant_id TEXT,status TEXT,native_session_id TEXT,
    runtime_directory TEXT,provider TEXT,request_json TEXT,result_json TEXT,updated_at TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);`);
  const live = new Map<string, unknown>(),
    launches: any[] = [],
    grants: any[] = [],
    states: any[] = [];
  const profile = {
    id: 'agent',
    revision: 1,
    archived_at: null as string | null,
    provider: 'claude',
    name: 'Synthetic',
  };
  const sessions = {
    live,
    // Synthetic unknown sessions carry no verified interruption evidence.
    recoveryEligibility: () => ({ available: false, reason: 'interruption_unclassified' }),
    get: (id: string) => {
      const row = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!;
      const request = JSON.parse(String(row.request_json));
      return {
        ...row,
        id,
        status: String(row.status),
        project_id: 'project',
        grant_id: request.grant_id,
        node_id: 'local',
        result: JSON.parse(String(row.result_json)),
      };
    },
    cancel: async (id: string) => {
      db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run('cancelled', id);
      live.delete(id);
    },
  };
  const host = {
    closed: false,
    maintenance: false,
    config: { grants, command_profiles: [], node_id: 'local', workspace: { root: '/fixture' } },
    checkouts: { list: () => [{ checkout_id: 'primary', code_root: '/fixture' }] },
    store,
    revokeGrant: async (id: string, reason: any) => {
      store.revoke(id, reason);
    },
  };
  const ports = {
    assertProject: () => {},
    host: () => host,
    validate: async () => {},
    issueGrant: async (input: any) => {
      const grant = { id: 'grant-' + input.session_id, session_id: input.session_id };
      grants.push(grant);
      return grant;
    },
    abandonGrant: async () => {},
    launch: (input: any) => {
      launches.push(input);
      db.prepare(
        'INSERT INTO agent_sessions(id,key,status,native_session_id,runtime_directory,provider,request_json,result_json,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
      ).run(
        input.id,
        input.idempotency_key,
        'running',
        'native-existing-context',
        'fake-runtime',
        'claude',
        JSON.stringify(input),
        '{}',
        new Date().toISOString(),
      );
      live.set(input.id, {});
      return sessions.get(input.id);
    },
  };
  let chat: Conversations;
  const construct = () => {
    chat = new Conversations(db, sessions as any, {
      get: () => profile,
      matchesExecutionRevision: (current: typeof profile, revision: number) => !current.archived_at && current.revision === revision,
      executionCompatibleRevisions: (current: typeof profile) => current.archived_at ? [] : [current.revision],
    } as any, ports as any);
    chat.onBackgroundContinuation = (id, state) => states.push({ id, ...state });
  };
  construct();
  chat!.create({
    id: 'chat',
    project_id: 'project',
    agent_profile_id: 'agent',
    expected_profile_revision: 1,
  });
  const send = async (id: string, text = 'Original owner task', new_context = false) =>
    chat.send({
      conversation_id: 'chat',
      id,
      expected_revision: chat.get('chat').revision,
      idempotency_key: id,
      text,
      new_context,
    });
  await send('original');
  const command = (session = 'original', tool = 'commands_start') => {
    const operation = store.create(
      'grant-' + session,
      tool,
      'command-' + store.db.prepare('SELECT COUNT(*) n FROM operations').get()!.n,
      {},
    ).operation;
    store.finish(operation.id, 'running', { profile_id: 'synthetic' });
    return operation.id;
  };
  const finish = (session = 'original', status = 'succeeded', observe = true) => {
    const grant = 'grant-' + session;
    const result = {
      project_operations: store.db
        .prepare('SELECT id,status,tool FROM operations WHERE grant_id=? ORDER BY created_at,id')
        .all(grant),
    };
    db.prepare('UPDATE agent_sessions SET status=?,result_json=?,updated_at=? WHERE id=?').run(
      status,
      JSON.stringify(result),
      new Date().toISOString(),
      session,
    );
    db.prepare('UPDATE conversation_turns SET status=? WHERE id=?').run(status, session);
    if (observe) chat.observe(session, 'session.' + status, result);
    live.delete(session);
    store.revoke(grant, 'session_finished');
    if (observe) chat.observe(session, 'session.cleaned_up', {});
  };
  return {
    db,
    store,
    host,
    ports,
    sessions,
    profile,
    live,
    launches,
    grants,
    states,
    send,
    command,
    finish,
    reopen: () => construct(),
    get chat() {
      return chat!;
    },
    settle: (id: string, status = 'succeeded', result: Record<string, unknown> = {}) =>
      store.finish(id, status, { exit_code: status === 'succeeded' ? 0 : 1, ...result }),
    pending: () =>
      db.prepare('SELECT * FROM conversation_background_continuations ORDER BY created_at').all(),
  };
}

test('active reads overlay the live reply without rewriting the turn, and settlement persists the tail', async t => {
  const f = await fixture(t);
  f.db.prepare("UPDATE agent_sessions SET provider='codex' WHERE id='original'").run();
  const stored = () => f.db.prepare("SELECT assistant_text FROM conversation_turns WHERE id='original'").get()!.assistant_text;
  const delta = (text: string) => f.chat.observe('original','message.delta',{ text, native:{
    method:'item/agentMessage/delta', params:{delta:text},
  } });
  delta('开');
  assert.equal(stored(), '开', 'first visible output is checkpointed');
  delta('始');
  for (let i=0; i<5; i++) {
    assert.equal(f.chat.getTurn('original').assistant_text, '开始');
    assert.equal(f.chat.messages({conversation_id:'chat',limit:1})[0].assistant_text, '开始');
  }
  assert.equal(stored(), '开', 'reading visible output is not a forced checkpoint');
  f.finish();
  assert.equal(stored(), '开始');
});

test('two background commands wait for all terminals, then resume once in the same native context without replaying commands', async (t) => {
  const f = await fixture(t),
    a = f.command(),
    b = f.command('original', 'commands_exec');
  f.finish();
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'waiting');
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  f.settle(a);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  f.settle(b, 'failed', { stdout: 'large secret command output', stderr: 'retained stderr' });
  await Promise.all([f.chat.reconcileBackgroundCommands(), f.chat.reconcileBackgroundCommands()]);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
  assert.equal(f.launches[1].resume_from, 'original');
  assert.equal(f.grants.length, 2);
  assert.notEqual(f.grants[0].id, f.grants[1].id);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM operations').get()!.n, 2);
  assert.match(f.launches[1].prompt, /Server-managed/);
  assert.match(f.launches[1].prompt, /Do not submit the same command again/);
  assert.match(f.launches[1].prompt, /commands_output/);
  assert.match(f.launches[1].prompt, /stdout_offset/);
  assert.match(f.launches[1].prompt, /"status":"failed"/);
  assert.match(f.launches[1].prompt, /"exit_code":1/);
  assert.doesNotMatch(f.launches[1].prompt, /large secret command output|retained stderr/);
  const turns = f.chat.messages({ conversation_id: 'chat', limit: 20 });
  assert.equal(turns[0].background_resume, false);
  assert.equal(turns[1].background_resume, true);
  assert.equal(turns[1].background_source_session_id, 'original');
  assert.equal(turns[1].background_task_turn_id, 'original');
  assert.equal(turns[1].approval_resume, false);
  assert.equal(turns[1].kind, 'message');
  assert.equal(f.chat.get('chat').title, '新会话', 'no native title was reported; background continuation cannot invent one');
  assert.equal(
    f.chat.editPreview({ conversation_id: 'chat', turn_id: turns[1].id }).allowed,
    false,
  );
  assert.equal(f.chat.get('chat').background_resume_state?.continuation_count, 1);
});

test('a command already terminal in the session snapshot does not create a background continuation', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.settle(op);
  f.finish();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  assert.equal(f.pending().length, 0);
});

test('assistant prose promising to continue cannot trigger a model call without structured running-command evidence', async (t) => {
  const f = await fixture(t);
  f.finish();
  f.db
    .prepare('UPDATE conversation_turns SET assistant_text=? WHERE id=?')
    .run('I will continue when the command finishes', 'original');
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  assert.equal(f.pending().length, 0);
});

test('a same-branch follow-up message defers and preserves pending background continuation until idle and settled', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish();
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'waiting');
  await f.send('new-owner-message', 'Check progress');
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'waiting');
  // While the follow-up turn is active, settling the command must defer continuation.
  f.settle(op);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
  assert.equal(f.pending()[0].state, 'waiting');
  // Once the follow-up turn completes cleanly on the same branch, the continuation resumes from it.
  f.finish('new-owner-message');
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'waiting');
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 3);
  assert.equal(f.launches[2].resume_from, 'new-owner-message');
  assert.equal(f.pending()[0].state, 'recorded');
  f.finish(f.launches[2].id);
  f.reopen();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 3);
});

test('multi-turn concurrent background commands stay independent and aggregate active waiting state', async (t) => {
  const f = await fixture(t),
    op1 = f.command('original');
  f.finish('original');
  assert.deepEqual(f.chat.get('chat').background_resume_state?.operation_ids, [op1]);

  await f.send('turn-2', 'Start second job');
  const op2 = f.command('turn-2');
  f.finish('turn-2');
  const waitingBoth = f.chat.get('chat').background_resume_state;
  assert.equal(waitingBoth?.state, 'waiting');
  assert.deepEqual(new Set(waitingBoth?.operation_ids), new Set([op1, op2]));

  // Finishing turn-2's command wakes the conversation without cancelling turn-1's still-running command.
  f.settle(op2);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 3);
  assert.match(f.launches[2].prompt, new RegExp(op2));
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'waiting');
  assert.deepEqual(f.chat.get('chat').background_resume_state?.operation_ids, [op1]);

  const turn3 = f.launches[2].id;
  f.finish(turn3);
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'waiting');
  assert.deepEqual(f.chat.get('chat').background_resume_state?.operation_ids, [op1]);

  // Once turn-1's command finishes, it resumes cleanly from turn-3's native context.
  f.settle(op1);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 4);
  assert.equal(f.launches[3].resume_from, turn3);
  assert.match(f.launches[3].prompt, new RegExp(op1));
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'recorded');
});

test('compact is blocked while a waiting background continuation has not yet settled or been cancelled', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish();
  f.settle(op);
  await assert.rejects(
    f.chat.compact({
      conversation_id: 'chat',
      id: 'compact-blocked',
      idempotency_key: 'compact-blocked',
      expected_revision: f.chat.get('chat').revision,
    }),
    { code: 'CONVERSATION_BUSY' },
  );
  f.chat.background.cancelSource('original', 'owner_stopped');
  const compacted = await f.chat.compact({
    conversation_id: 'chat',
    id: 'compact-allowed',
    idempotency_key: 'compact-allowed',
    expected_revision: f.chat.get('chat').revision,
  });
  assert.equal(compacted.turn.kind, 'compact');
});

test('manual send before the first recovery scan prevents discovery of an old end-of-turn snapshot', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish('original', 'succeeded', false);
  await f.send('new-owner-message', 'A new task');
  f.settle(op);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
  assert.equal(f.pending().length, 0);
});

for (const action of ['cancel', 'delete', 'new_context', 'branch'])
  test(action + ' cancels pending continuation durably', async (t) => {
    const f = await fixture(t),
      op = f.command();
    f.finish();
    if (action === 'cancel') f.chat.cancel('chat');
    else if (action === 'delete') {
      const deleted = f.chat.delete({
        conversation_id: 'chat',
        expected_revision: f.chat.get('chat').revision,
      });
      f.chat.restore({ conversation_id: 'chat', expected_revision: deleted.revision });
    } else if (action === 'new_context') {
      await f.send('new-context', 'Start a fresh task', true);
      f.finish('new-context');
    } else {
      f.settle(op);
      const original = f.chat.branchStore.ensure('chat');
      const other = f.chat.branchStore.fork('chat', 'original', [], 'other-branch', 'Other branch');
      f.chat.branchStore.select('chat', original);
      await f.chat.selectBranch({
        conversation_id: 'chat',
        branch_id: other,
        expected_revision: f.chat.get('chat').revision,
      });
      await f.chat.selectBranch({
        conversation_id: 'chat',
        branch_id: original,
        expected_revision: f.chat.get('chat').revision,
      });
    }
    f.settle(op);
    f.reopen();
    await f.chat.reconcileBackgroundCommands();
    assert.equal(f.launches.length, action === 'new_context' ? 2 : 1);
    assert.equal(f.pending()[0].state, 'cancelled');
  });

for (const status of ['succeeded', 'failed', 'cancelled'])
  test('confirmed command ' + status + ' can resume the existing task', async (t) => {
    const f = await fixture(t),
      op = f.command();
    f.finish('original', 'failed');
    f.settle(op, status);
    await f.chat.reconcileBackgroundCommands();
    assert.equal(f.launches.length, 2);
    assert.match(f.launches[1].prompt, new RegExp('"status":"' + status + '"'));
  });

for (const status of ['unknown', 'partial', 'denied'])
  test(
    'command ' + status + ' never schedules a continuation or replays effects after restart',
    async (t) => {
      const f = await fixture(t),
        op = f.command();
      f.finish();
      f.settle(op, status);
      f.reopen();
      await f.chat.reconcileBackgroundCommands();
      await f.chat.reconcileBackgroundCommands();
      assert.equal(f.launches.length, 1);
      assert.equal(f.pending()[0].state, 'cancelled');
      assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM operations').get()!.n, 1);
    },
  );

test('known terminal command after restart creates exactly one continuation, including when the terminal observer was missed', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish('original', 'succeeded', false);
  f.settle(op);
  f.reopen();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
  f.finish(f.launches[1].id);
  f.reopen();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
});

test('first installation ignores historical ended requests, while new end-of-turn snapshots remain eligible', async (t) => {
  const f = await fixture(t),
    old = f.command();
  f.finish('original', 'succeeded', false);
  f.settle(old);
  f.db.exec(
    'DROP TABLE conversation_background_continuations; DROP TABLE conversation_background_observed_sessions',
  );
  f.reopen();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  assert.equal(f.pending().length, 0);
  await f.send('new-owner-task');
  const op = f.command('new-owner-task');
  f.finish('new-owner-task');
  f.settle(op);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 3);
});

for (const change of [
  'profile',
  'settings',
  'unknown',
  'user_stop',
  'owner_revoked',
  'missing_context',
])
  test(change + ' blocks continuation', async (t) => {
    const f = await fixture(t),
      op = f.command();
    f.finish();
    f.settle(op);
    if (change === 'profile') f.profile.revision++;
    else if (change === 'settings')
      f.chat.update({
        conversation_id: 'chat',
        expected_revision: f.chat.get('chat').revision,
        runtime_options: { model: 'different-model' },
      });
    else if (change === 'unknown')
      f.db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run('unknown', 'original');
    else if (change === 'user_stop') f.settle(op, 'cancelled', { reason: 'session_cancelled' });
    else if (change === 'owner_revoked') f.store.revoke('grant-original', 'owner_revoked');
    else
      f.db.prepare('UPDATE agent_sessions SET native_session_id=NULL WHERE id=?').run('original');
    await f.chat.reconcileBackgroundCommands();
    f.reopen();
    await f.chat.reconcileBackgroundCommands();
    assert.equal(f.launches.length, 1);
    assert.ok(['cancelled', 'not_started'].includes(String(f.pending()[0].state)));
  });

test('source owner cancellation is never converted to automatic continuation', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish('original', 'cancelled');
  f.settle(op);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  assert.equal(f.pending().length, 0);
});

test('cleanup, mutation barrier and host maintenance defer a known pending command without losing its receipt', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish();
  f.settle(op);
  f.live.set('original', {});
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  f.live.clear();
  f.chat.canAutoResume = () => false;
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  f.chat.canAutoResume = () => true;
  f.host.maintenance = true;
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  f.host.maintenance = false;
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
});

test('the saved internal intent retries only known no-submission BUSY, and never duplicates a recorded send after restart', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish();
  f.settle(op);
  const send = f.chat.send.bind(f.chat);
  let busy = true;
  f.chat.send = async (input) => {
    if (busy) fail('BUSY', 'Synthetic scheduler busy');
    return send(input);
  };
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 1);
  assert.equal(f.pending()[0].state, 'waiting');
  busy = false;
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
  f.db.prepare("UPDATE conversation_background_continuations SET state='preparing'").run();
  f.reopen();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
  assert.equal(f.pending()[0].state, 'recorded');
});

test('background command continuations keep running past four rounds and remain user stoppable', async (t) => {
  const f = await fixture(t);
  let session = 'original';
  for (let round = 0; round < 5; round++) {
    const op = f.command(session);
    f.finish(session);
    f.settle(op);
    await f.chat.reconcileBackgroundCommands();
    if (round < 4) session = f.launches.at(-1).id;
  }
  assert.equal(f.launches.length, 6);
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'recorded');
  assert.equal(f.chat.get('chat').background_resume_state?.continuation_count, 5);
  assert.equal(f.chat.get('chat').background_resume_state?.max_continuations, null);
  f.reopen();
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 6);
  // Finish the fifth successor, then an owner message can deliberately take
  // over the same task and create a new continuation chain.
  session = f.launches.at(-1).id;
  f.finish(session);
  await f.send('explicit-continue', 'Continue the original task');
  const op = f.command('explicit-continue');
  f.finish('explicit-continue');
  f.settle(op);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 8);
  assert.equal(f.chat.get('chat').background_resume_state?.continuation_count, 1);
  assert.equal(f.chat.getTurn(f.launches.at(-1).id).background_task_turn_id, 'explicit-continue');
  // There is no automatic round budget: after five rounds, an owner stop is
  // still the durable way to cancel a newly discovered pending command.
  const latest = f.launches.at(-1).id;
  const pendingOp = f.command(latest);
  f.finish(latest);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'waiting');
  f.chat.cancel('chat');
  f.settle(pendingOp);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 8);
  assert.equal(f.chat.get('chat').background_resume_state?.state, 'cancelled');
});

test('delete while internal grant preparation is pending prevents a late model launch', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish();
  f.settle(op);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      entered = resolve;
    });
  f.ports.validate = async () => {
    entered();
    await gate;
  };
  const work = f.chat.reconcileBackgroundCommands();
  await started;
  f.chat.delete({ conversation_id: 'chat', expected_revision: f.chat.get('chat').revision });
  release();
  await work;
  assert.equal(f.launches.length, 1);
  const internal = f.db.prepare("SELECT status FROM conversation_turns WHERE id<>'original'").get();
  assert.equal(internal?.status, 'cancelled');
  assert.equal(f.pending()[0].state, 'cancelled');
});

test('background continuations are server managed and cannot be sent as an owner message with the reserved ID', async (t) => {
  const f = await fixture(t),
    op = f.command();
  f.finish();
  const id = String(f.pending()[0].target_turn_id);
  await assert.rejects(f.send(id, 'Owner attempting to reuse reserved internal turn'), {
    code: 'SYSTEM_CONTINUATION_MANAGED',
  });
  f.settle(op);
  await f.chat.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 2);
});

test('goal and background schedulers share ownership, wait for command receipts and stop the same successor', async (t) => {
  const f = await fixture(t);
  f.finish();
  const goals = new ConversationGoals(f.db, f.chat, {
    host: () => f.host as any,
    canRun: () => true,
  });
  f.chat.canAutoResume = (id) => goals.canAutoResume(id);
  try {
    goals.set({
      conversation_id: 'chat',
      id: 'goal',
      expected_revision: f.chat.get('chat').revision,
      objective: 'Complete the same task',
    });
    await goals.tick();
    const source = f.launches.at(-1).id,
      op = f.command(source);
    f.finish(source);
    await Promise.all([goals.tick(), f.chat.reconcileBackgroundCommands()]);
    assert.equal(f.launches.length, 2);
    assert.equal(goals.get('chat')?.status, 'active');
    f.settle(op);
    await Promise.all([goals.tick(), f.chat.reconcileBackgroundCommands()]);
    assert.equal(f.launches.length, 3);
    const successor = f.launches.at(-1).id;
    assert.equal(f.chat.getTurn(successor).goal?.id, 'goal');
    await goals.tick();
    assert.equal(goals.get('chat')?.status, 'active');
    assert.equal(goals.get('chat')?.current_turn_id, source);
    goals.update({
      conversation_id: 'chat',
      goal_id: 'goal',
      expected_revision: goals.get('chat')!.revision,
      action: 'stop',
    });
    assert.equal(f.sessions.get(successor).status, 'cancelled');
    await f.chat.reconcileBackgroundCommands();
    assert.equal(f.launches.length, 3);
  } finally {
    await goals.close();
  }
});

test('pausing a goal without interrupting preserves pending commands; resume waits for their terminal receipts', async (t) => {
  const f = await fixture(t);
  f.finish();
  const goals = new ConversationGoals(f.db, f.chat, {
    host: () => f.host as any,
    canRun: () => true,
  });
  f.chat.canAutoResume = (id) => goals.canAutoResume(id);
  try {
    goals.set({
      conversation_id: 'chat',
      id: 'goal',
      expected_revision: f.chat.get('chat').revision,
      objective: 'Continue task',
    });
    await goals.tick();
    const source = f.launches.at(-1).id,
      op = f.command(source);
    f.finish(source);
    goals.update({
      conversation_id: 'chat',
      goal_id: 'goal',
      expected_revision: goals.get('chat')!.revision,
      action: 'pause',
      interrupt: false,
    });
    f.settle(op);
    await f.chat.reconcileBackgroundCommands();
    assert.equal(f.launches.length, 2);
    goals.update({
      conversation_id: 'chat',
      goal_id: 'goal',
      expected_revision: goals.get('chat')!.revision,
      action: 'resume',
    });
    await Promise.all([goals.tick(), f.chat.reconcileBackgroundCommands()]);
    assert.equal(f.launches.length, 3);
    assert.equal(f.chat.getTurn(f.launches.at(-1).id).background_resume, true);
  } finally {
    await goals.close();
  }
});

test('stopping a goal while its native turn ended also cancels the pending command continuation', async (t) => {
  const f = await fixture(t);
  f.finish();
  const goals = new ConversationGoals(f.db, f.chat, {
    host: () => f.host as any,
    canRun: () => true,
  });
  f.chat.canAutoResume = (id) => goals.canAutoResume(id);
  try {
    goals.set({
      conversation_id: 'chat',
      id: 'goal',
      expected_revision: f.chat.get('chat').revision,
      objective: 'Continue task',
    });
    await goals.tick();
    const source = f.launches.at(-1).id,
      op = f.command(source);
    f.finish(source);
    goals.update({
      conversation_id: 'chat',
      goal_id: 'goal',
      expected_revision: goals.get('chat')!.revision,
      action: 'stop',
    });
    assert.equal(f.store.revocationReason('grant-' + source), 'session_cancelled');
    assert.equal(f.chat.get('chat').background_resume_state?.state, 'cancelled');
    f.settle(op);
    await Promise.all([goals.tick(), f.chat.reconcileBackgroundCommands()]);
    assert.equal(f.launches.length, 2);
  } finally {
    await goals.close();
  }
});
