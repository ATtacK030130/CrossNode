import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ConversationGoals } from '../packages/coordinator/src/conversation-goals.ts';
import type {
  Conversation,
  Conversations,
  ConversationTurn,
} from '../packages/coordinator/src/conversations.ts';
import type { Host } from '../packages/p0-host/src/host.ts';

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversation_approval_continuations(source_session_id TEXT PRIMARY KEY,
    conversation_id TEXT,target_turn_id TEXT UNIQUE,state TEXT);`);
  const chat = {
    id: 'chat-goal',
    project_id: 'project-test',
    agent_profile_id: 'profile-test',
    expected_profile_revision: 1,
    agent_profile: { revision: 1, archived_at: null },
    revision: 1,
    runtime_options: { model: 'test-model' },
    settings: { work_mode: 'default', authorization: { modes: ['read'] } },
    active_session_id: null,
    last_session_id: null,
    status: 'empty',
    deleted: false,
    branch_id: null,
  } as unknown as Conversation;
  const turns: ConversationTurn[] = [],
    sends: Record<string, any>[] = [],
    cancelled: string[] = [];
  const receipts = new Map<string, any[]>();
  let runnable = true,
    nativeGoalSupported = false,
    unresolved = false,
    invisiblePreparation = false,
    hold: Promise<void> | undefined,
    sendError: Error | undefined;
  const host = {
    closed: false,
    maintenance: false,
    store: {
      hasUnresolvedMutations: () => unresolved,
      pendingApprovals: () =>
        [...receipts.entries()].flatMap(([grant_id, rows]) =>
          rows
            .filter((row) => row.approval_state === 'pending')
            .map((row) => ({ ...row, grant_id })),
        ),
      approvalOutcomes: (grant: string) => receipts.get(grant) ?? [],
    },
  } as unknown as Host;
  const append = (id: string, text: string) => {
    const turn = {
      id,
      session_id: id,
      conversation_id: chat.id,
      text,
      assistant_text: '',
      status: 'running',
      session: { grant_id: 'grant-' + id },
      updated_at: new Date().toISOString(),
      output_truncated: false,
    } as ConversationTurn;
    turns.push(turn);
    chat.revision++;
    chat.active_session_id = id;
    chat.last_session_id = id;
    chat.status = 'running';
    return turn;
  };
  const conversations = {
    matchesContinuationBinding: (current: Conversation, saved: string, binding: (chat: Conversation) => string) => binding(current) === saved,
    get: (id: string) => {
      assert.equal(id, chat.id);
      return { ...chat };
    },
    getTurn: (id: string) => {
      const turn = turns.find((turn) => turn.id === id);
      if (!turn) throw new Error('Missing turn');
      return turn;
    },
    messages: () => turns.slice(-1),
    send: async (input: unknown) => {
      const args = input as Record<string, any>;
      assert.equal(args.expected_revision, chat.revision);
      // The scheduler carries no replacement permissions, model, or synthetic grant.
      assert.equal(args.settings, undefined);
      assert.equal(args.runtime_options, undefined);
      sends.push(args);
      if (sendError) throw sendError;
      const turn = append(args.id, args.text);
      if (invisiblePreparation) chat.active_session_id = null;
      if (hold) await hold;
      if (invisiblePreparation && turn.status === 'running') chat.active_session_id = turn.id;
      return { conversation: { ...chat }, turn };
    },
    cancel: () => {
      if (chat.active_session_id) {
        cancelled.push(chat.active_session_id);
        turns.find((turn) => turn.id === chat.active_session_id)!.status = 'cancelled';
        chat.active_session_id = null;
        chat.status = 'cancelled';
      }
      return { ...chat };
    },
  } as unknown as Pick<Conversations, 'get' | 'getTurn' | 'messages' | 'send' | 'cancel' | 'matchesContinuationBinding'>;
  const ports = { host: () => host, canRun: () => runnable, nativeGoalSupported: () => nativeGoalSupported };
  const goals = new ConversationGoals(db, conversations, ports);
  t.after(async () => {
    await goals.close();
    db.close();
  });
  const set = (max_rounds: number | null = null, id = 'goal-test') =>
    goals.set({
      conversation_id: chat.id,
      id,
      expected_revision: chat.revision,
      objective: 'Complete the synthetic task',
      max_rounds,
    });
  const finish = (
    report: {
      status: 'continue' | 'complete' | 'blocked';
      summary: string;
      progress: boolean;
    } | null,
    status = 'succeeded',
  ) => {
    const turn = turns.at(-1)!;
    const tag = report ? /<(crossnode-goal-[a-f0-9]+)>/.exec(sends[0].text)![1] : '';
    turn.assistant_text = report
      ? `Visible result.\n<${tag}>${JSON.stringify(report)}</${tag}>`
      : 'No structured report.';
    turn.status = status;
    turn.updated_at = new Date().toISOString();
    chat.active_session_id = null;
    chat.status = status === 'succeeded' ? 'idle' : status;
  };
  const update = (action: 'pause' | 'resume' | 'stop', interrupt = true) =>
    goals.update({
      conversation_id: chat.id,
      goal_id: goals.get(chat.id)!.id,
      expected_revision: goals.get(chat.id)!.revision,
      action,
      interrupt,
    });
  return {
    db,
    goals,
    chat,
    host,
    ports,
    conversations,
    turns,
    sends,
    cancelled,
    nativeGoalSupported: (value: boolean) => { nativeGoalSupported = value; },
    receipts,
    set,
    finish,
    update,
    append,
    hold: (promise: Promise<void>) => {
      hold = promise;
    },
    failSend: (error: Error) => {
      sendError = error;
    },
    runnable: (value: boolean) => {
      runnable = value;
    },
    unresolved: (value: boolean) => {
      unresolved = value;
      // The live backend reports unconfirmed effects through this conversation's
      // recovery evidence. Another project's operations must not block it.
      chat.status = value ? 'unknown' : 'empty';
      chat.context_recovery = value ? {available:false, reason:'operation_outcome_unconfirmed'} : undefined;
    },
    invisiblePreparation: () => {
      invisiblePreparation = true;
    },
  };
}
const report = (summary = 'Finished a distinct step', progress = true) => ({
  status: 'continue' as const,
  summary,
  progress,
});

test('Goal turns serialize and continue under existing settings until agent-reported completion', async (t) => {
  const f = fixture(t);
  f.set();
  await Promise.all([f.goals.tick(), f.goals.tick(), f.goals.tick()]);
  assert.equal(f.sends.length, 1);
  assert.equal(f.goals.get(f.chat.id)!.round_count, 1);
  await f.goals.tick();
  assert.equal(f.sends.length, 1, 'running turn is never duplicated');
  f.finish(report());
  await f.goals.tick();
  assert.equal(f.sends.length, 2);
  f.finish({
    status: 'complete',
    summary: 'Task done; owner review remains separate.',
    progress: true,
  });
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status, 'completed');
  assert.equal(f.goals.get(f.chat.id)!.completion_source, 'agent_report');
  await f.goals.tick();
  assert.equal(f.sends.length, 2);
});

test('Goal create is idempotent and rejects changed request, stale revision, and overlapping goals', async (t) => {
  const f = fixture(t);
  const input = {
    conversation_id: f.chat.id,
    id: 'goal-one',
    expected_revision: 1,
    objective: 'Task',
    max_rounds: null,
  };
  assert.deepEqual(f.goals.set(input), f.goals.set(input));
  assert.throws(() => f.goals.set({ ...input, objective: 'Other task' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.throws(() => f.goals.set({ ...input, id: 'goal-two', expected_revision: 99 }), {
    code: 'VERSION_CONFLICT',
  });
  assert.throws(() => f.goals.set({ ...input, id: 'goal-two' }), { code: 'BUSY' });
  assert.equal(f.sends.length, 0);
});

test('Restart pauses active goals and never replays a persisted round', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  const restarted = new ConversationGoals(f.db, f.conversations, f.ports);
  assert.equal(restarted.get(f.chat.id)!.status, 'paused');
  assert.equal(restarted.get(f.chat.id)!.reason, 'app_restarted');
  assert.equal(restarted.canAutoResume(f.chat.id), false);
  await restarted.tick();
  assert.equal(f.sends.length, 1);
  await restarted.close();
});

test('Missing report pauses and explicit resume can start another round', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  f.finish(null);
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'report_missing');
  assert.equal(f.sends.length, 1);
  f.update('resume');
  await f.goals.tick();
  assert.equal(f.sends.length, 2);
});

test('Goal report requires matching marker and complete final JSON', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  f.finish({ status: 'complete', summary: 'Done', progress: true });
  f.turns.at(-1)!.assistant_text += '\nActually more work remains.';
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status, 'paused');
  assert.equal(f.goals.get(f.chat.id)!.completion_source, null);
});

test('Goal pauses after repeated no-progress reports', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  f.finish(report('Need to inspect more', false));
  await f.goals.tick();
  f.finish(report('Still no completed step', false));
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'no_progress');
  assert.equal(f.sends.length, 2);
});

test('Repeated identical claimed progress also pauses instead of looping indefinitely', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  for (let i = 0; i < 3; i++) {
    f.finish(report('Same reported step'));
    await f.goals.tick();
  }
  assert.equal(f.goals.get(f.chat.id)!.reason, 'no_progress');
  assert.equal(f.sends.length, 3);
});

test('Optional round limit pauses without implying task completion', async (t) => {
  const f = fixture(t);
  f.set(1);
  await f.goals.tick();
  f.finish(report());
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'round_limit');
  assert.equal(f.goals.get(f.chat.id)!.completion_source, null);
  assert.throws(() => f.update('resume'), { code: 'GOAL_ROUND_LIMIT' });
});

for (const status of ['failed', 'cancelled', 'unknown'])
  test(`Goal stops automatic continuation after ${status}`, async (t) => {
    const f = fixture(t);
    f.set();
    await f.goals.tick();
    f.finish(report(), status);
    await f.goals.tick();
    assert.equal(f.goals.get(f.chat.id)!.status, 'blocked');
    assert.equal(f.sends.length, 1);
  });

test('Agent-declared blocker is not treated as successful completion', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  f.finish({ status: 'blocked', summary: 'Owner choice needed.', progress: false });
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'agent_reported_blocked');
  assert.equal(f.goals.get(f.chat.id)!.completion_source, null);
});

test('Pause and stop interrupt only the current goal-owned execution', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  const owned = f.turns[0].id;
  f.update('pause');
  assert.deepEqual(f.cancelled, [owned]);
  assert.equal(f.goals.canAutoResume(f.chat.id), false);
  f.append('user-turn', 'An unrelated user message');
  f.update('stop');
  assert.deepEqual(f.cancelled, [owned]);
  assert.equal(f.goals.canAutoResume(f.chat.id), true);
});

test('Pause without interruption lets the current turn finish but sends no successor', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  f.update('pause', false);
  assert.equal(f.cancelled.length, 0);
  f.finish(report());
  await f.goals.tick();
  assert.equal(f.sends.length, 1);
});

test('A changed model, mode, profile, or branch pauses automatic execution', async (t) => {
  for (const field of ['model', 'mode', 'profile', 'branch']) {
    await t.test(field, async (st) => {
      const f = fixture(st);
      f.set();
      await f.goals.tick();
      f.finish(report());
      if (field === 'model') f.chat.runtime_options.model = 'different-model';
      if (field === 'mode') f.chat.settings.work_mode = 'plan';
      if (field === 'profile') f.chat.expected_profile_revision++;
      if (field === 'branch') f.chat.branch_id = 'different-branch';
      await f.goals.tick();
      assert.equal(f.goals.get(f.chat.id)!.reason, 'configuration_changed');
      assert.equal(f.sends.length, 1);
    });
  }
});

test('Native title revision alone does not pause a goal', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  f.finish(report());
  f.chat.revision++;
  f.chat.title = 'New native title';
  await f.goals.tick();
  assert.equal(f.sends.length, 2);
});

test('External user action pauses and an unowned path change cannot be absorbed silently', async (t) => {
  const f = fixture(t);
  f.set();
  f.goals.pauseForUser(f.chat.id);
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'user_action');
  assert.equal(f.sends.length, 0);
  f.update('resume');
  f.append('external-turn', 'User changed task');
  f.finish(null);
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'conversation_changed');
});

test('Goal waits for approvals and follows recorded continuation ownership without issuing a duplicate round', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  const first = f.turns[0];
  f.finish(null, 'failed');
  f.receipts.set(first.session!.grant_id, [
    { approval_state: 'pending', operation_status: 'accepted', decided_at: null },
  ]);
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status, 'active');
  assert.equal(f.sends.length, 1);
  assert.equal(f.goals.canAutoResume(f.chat.id), true);
  f.receipts.set(first.session!.grant_id, [
    {
      approval_state: 'approved',
      operation_status: 'succeeded',
      decided_at: new Date().toISOString(),
    },
  ]);
  await f.goals.tick();
  assert.equal(f.sends.length, 1);
  f.db
    .prepare('INSERT INTO conversation_approval_continuations VALUES(?,?,?,?)')
    .run(first.id, f.chat.id, 'approval-next', 'recorded');
  f.append('approval-next', first.text);
  f.update('pause', false);
  assert.equal(f.goals.canAutoResume(f.chat.id), false);
  f.update('resume');
  f.finish(report('Approved operation was completed'));
  await f.goals.tick();
  assert.equal(f.sends.length, 2);
  assert.equal(f.goals.get(f.chat.id)!.round_count, 2);
});

test('Goal-owned approval continuation can be cancelled, while ordinary approval remains enabled', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  const first = f.turns[0];
  f.finish(null, 'failed');
  f.db
    .prepare('INSERT INTO conversation_approval_continuations VALUES(?,?,?,?)')
    .run(first.id, f.chat.id, 'approval-next', 'recorded');
  f.append('approval-next', first.text);
  f.update('stop');
  assert.deepEqual(f.cancelled, ['approval-next']);
  assert.equal(f.goals.canAutoResume(f.chat.id), false);
  f.append('ordinary-turn', 'Owner work');
  assert.equal(f.goals.canAutoResume(f.chat.id), true);
});

test('Explicit resume past a cancelled round carries decided receipts and does not revive its old approval continuation', async (t) => {
  const f = fixture(t);
  f.set();
  await f.goals.tick();
  const old = f.turns[0];
  f.update('pause');
  f.receipts.set(old.session!.grant_id, [
    {
      operation_id: 'approved-operation',
      approval_state: 'approved',
      operation_status: 'succeeded',
      decided_at: new Date().toISOString(),
      result: { saved: true },
    },
  ]);
  f.update('resume');
  assert.equal(
    f.goals.canAutoResume(f.chat.id),
    false,
    'the skipped old round must not resume independently',
  );
  await f.goals.tick();
  assert.equal(f.sends.length, 2);
  assert.ok(f.sends[1].text.includes('approved-operation'));
  assert.equal(f.goals.canAutoResume(f.chat.id), true);
});

for (const action of ['pause', 'stop'] as const)
  test(`Goal ${action} remembers interruption while send preparation hides the active session`, async (t) => {
    const f = fixture(t);
    let release!: () => void;
    f.invisiblePreparation();
    f.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    f.set();
    const ticking = f.goals.tick();
    f.update(action);
    assert.equal(f.cancelled.length, 0);
    release();
    await ticking;
    assert.deepEqual(f.cancelled, [f.turns[0].id]);
  });

test('Pause without interruption never acquires an interrupt after preparation completes', async (t) => {
  const f = fixture(t);
  let release!: () => void;
  f.invisiblePreparation();
  f.hold(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  f.set();
  const ticking = f.goals.tick();
  f.update('pause', false);
  release();
  await ticking;
  assert.equal(f.cancelled.length, 0);
});

test('Shutdown pauses goals, cancels an owned in-flight send, and joins before returning', async (t) => {
  const f = fixture(t);
  let release!: () => void;
  f.hold(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  f.set();
  const ticking = f.goals.tick();
  const closing = f.goals.close();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'app_closed');
  assert.equal(f.cancelled.length, 1);
  release();
  await Promise.all([ticking, closing]);
  await f.goals.tick();
  assert.equal(f.sends.length, 1);
});

test('Failed send is durably blocked and never automatically retried with a new key', async (t) => {
  const f = fixture(t);
  f.failSend(Object.assign(new Error('Unavailable'), { code: 'CONNECTION_LOST' }));
  f.set();
  await f.goals.tick();
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status, 'blocked');
  assert.equal(f.sends.length, 1);
});

test('unrelated pending work does not block a goal and ambiguous states stay unconfirmed', async t => {
  const f = fixture(t);
  f.set();
  Object.assign(f.host.store, { hasUnresolvedMutations: () => true });
  await f.goals.tick();
  assert.equal(f.sends.length, 1);
  const g = fixture(t);
  g.set();
  g.chat.status = 'unknown';
  await g.goals.tick();
  assert.equal(g.goals.get(g.chat.id)!.reason, 'result_unknown');
  assert.equal(g.sends.length, 0);
});

test('Host unavailability and unresolved operations prevent automatic sends', async (t) => {
  const f = fixture(t);
  f.set();
  f.runnable(false);
  await f.goals.tick();
  assert.equal(f.sends.length, 0);
  f.runnable(true);
  f.unresolved(true);
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'unresolved_operations');
  assert.equal(f.sends.length, 0);
});

test('Claude goal delegates one native loop and never wraps it with a Crossnode continuation', async t=>{
  const f=fixture(t);
  Object.assign(f.chat.agent_profile!,{provider:'claude'});
  assert.equal(f.set().engine,'native');
  await f.goals.tick();
  assert.equal(f.sends.length,1);
  assert.equal(f.sends[0].native_goal,'Complete the synthetic task');
  assert.equal(f.sends[0].text,'Complete the synthetic task');
  assert.doesNotMatch(f.sends[0].text,/Do one useful round|crossnode-goal/);
  f.finish(null);
  await f.goals.tick();
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'paused');
  assert.equal(f.goals.get(f.chat.id)!.reason,'native_goal_status_unavailable');
  assert.equal(f.goals.get(f.chat.id)!.completion_source,null);
  assert.equal(f.sends.length,1);
  // Only explicit owner resume starts a further invocation.
  f.update('resume');
  await f.goals.tick();
  assert.equal(f.sends.length,2);
  assert.equal(f.sends[1].native_goal,'Complete the synthetic task');
});

test('native active_goal progress is recorded; cleared is not fabricated as completion', async t=>{
  const f=fixture(t);
  Object.assign(f.chat.agent_profile!,{provider:'claude'});
  f.db.exec('CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT)');
  const event=(value:unknown)=>f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)')
    .run(f.turns.at(-1)!.id,'native.event',JSON.stringify({native:{type:'active_goal',value}}));
  f.set();await f.goals.tick();
  event({condition:'Complete the synthetic task',iterations:3,last_reason:'One remaining check'});
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.native_iterations,3);
  assert.equal(f.goals.get(f.chat.id)!.summary,'One remaining check');
  assert.equal(f.goals.get(f.chat.id)!.status,'active');
  const revision=f.goals.get(f.chat.id)!.revision;
  await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.revision,revision);
  event(null);f.finish(null);await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'paused');
  assert.equal(f.goals.get(f.chat.id)!.reason,'native_goal_ended_unverified');
  assert.equal(f.goals.get(f.chat.id)!.completion_source,null);
  assert.equal(f.sends.length,1);
});

test('Claude native constraints reject before creating a goal; Crossnode user limit is never silently ignored', t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'claude'});
  assert.throws(()=>f.set(4),/native goal owns/);
  assert.throws(()=>f.goals.set({conversation_id:f.chat.id,id:'long-goal',expected_revision:f.chat.revision,objective:'a'.repeat(4001),max_rounds:null}),/4,000/);
  assert.equal(f.goals.get(f.chat.id),null);
});

test('stored compatibility goals keep their engine through a restart even for Claude', async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'claude'});
  f.set();
  // A row from the previous schema is a Crossnode goal, regardless of its provider.
  f.db.prepare("UPDATE conversation_goals SET engine='crossnode'").run();
  const recovered=new ConversationGoals(f.db,f.conversations,f.ports);
  assert.equal(recovered.get(f.chat.id)!.engine,'crossnode');
  recovered.update({conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:recovered.get(f.chat.id)!.revision,action:'resume',interrupt:true});
  await recovered.tick();
  assert.equal(f.sends[0].native_goal,undefined);
  assert.match(f.sends[0].text,/crossnode-goal/);
  await recovered.close();
});

function dshGoalEvent(f:ReturnType<typeof fixture>, goal:unknown, overrides:Record<string,unknown>={}) {
  const turn=f.turns.at(-1)!;
  Object.assign(turn.session!,{provider:'dsh',native_session_id:'native-dsh'});
  f.db.exec('CREATE TABLE IF NOT EXISTS session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT)');
  f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)').run(turn.id,'native.event',
    JSON.stringify({native:{method:'crossnode/nativeControlState',params:{provider:'dsh',native_session_id:'native-dsh',goal,...overrides}}}));
}
const dshGoalView=(phase='active')=>({id:'native-goal-1',objective:'Complete the synthetic task',phase,activation:'armed',roundsStarted:3});

test('DSH goal selects confirmed native capability, completes from its own state, and never adds a scheduler round',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);
  assert.equal(f.set().engine,'native');await f.goals.tick();
  assert.equal(f.sends[0].native_goal,'Complete the synthetic task');assert.equal(f.sends[0].native_goal_action,undefined);
  dshGoalEvent(f,dshGoalView());await f.goals.tick();assert.equal(f.goals.get(f.chat.id)!.native_iterations,3);
  dshGoalEvent(f,dshGoalView('complete'));f.finish(null);await f.goals.tick();await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'completed');assert.equal(f.goals.get(f.chat.id)!.completion_source,'agent_report');
  assert.equal(f.sends.length,1);
});

test('DSH explicit goal resume keeps native activation distinct from recreating the objective',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);
  f.set();await f.goals.tick();dshGoalEvent(f,dshGoalView('paused'));f.finish(null,'cancelled');await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'paused');f.update('resume');await f.goals.tick();
  assert.equal(f.sends.length,2);assert.equal(f.sends[1].native_goal_action,'resume');
  assert.equal(f.sends[1].native_goal,'Complete the synthetic task');
});

test('DSH old runtime keeps compatibility goals and does not gain a new length restriction',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});
  assert.equal(f.set(4).engine,'crossnode');await f.goals.tick();assert.equal(f.sends[0].native_goal,undefined);
  const native=fixture(t);Object.assign(native.chat.agent_profile!,{provider:'dsh'});native.nativeGoalSupported(true);
  assert.equal(native.goals.set({conversation_id:native.chat.id,id:'long',expected_revision:native.chat.revision,objective:'a'.repeat(5000),max_rounds:null}).engine,'native');
  const bounded=fixture(t);Object.assign(bounded.chat.agent_profile!,{provider:'dsh'});bounded.nativeGoalSupported(true);
  assert.equal(bounded.set(4).engine,'crossnode');
  assert.equal(bounded.goals.get(bounded.chat.id)!.max_rounds,4);
});

test('DSH foreign or cleared telemetry cannot complete a goal and native failure cannot trigger compatibility replay',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  dshGoalEvent(f,dshGoalView('complete'),{native_session_id:'foreign'});dshGoalEvent(f,null);f.finish(null);await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'paused');assert.equal(f.goals.get(f.chat.id)!.completion_source,null);
  f.update('resume');f.nativeGoalSupported(false);await f.goals.tick();assert.equal(f.sends.length,1);
  assert.equal(f.goals.get(f.chat.id)!.reason,'native_goal_unavailable');
});

test('DSH restart restores a disarmed goal without submitting until explicit resume',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  dshGoalEvent(f,{...dshGoalView(),activation:'disarmed'});f.finish(null);
  const recovered=new ConversationGoals(f.db,f.conversations,f.ports);
  await recovered.tick();assert.equal(f.sends.length,1);assert.equal(recovered.get(f.chat.id)!.reason,'app_restarted');
  recovered.update({conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:recovered.get(f.chat.id)!.revision,action:'resume',interrupt:true});
  await recovered.tick();assert.equal(f.sends.length,2);assert.equal(f.sends[1].native_goal_action,'resume');await recovered.close();
});

test('native DSH goal buttons wait for control receipt and do not kill or resend the goal',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  let finish!:(value:{status:'accepted'})=>void,calls=0;
  Object.assign(f.ports,{controlGoal:async(sessionId:string,action:string)=>{calls++;assert.equal(sessionId,f.turns[0].id);assert.equal(action,'pause');return await new Promise<{status:'accepted'}>(resolve=>{finish=resolve;});}});
  const args={conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:f.goals.get(f.chat.id)!.revision,action:'pause',interrupt:true};
  const pending=f.goals.updateWithNativeControl(args),duplicate=f.goals.updateWithNativeControl(args);
  assert.equal(f.goals.get(f.chat.id)!.status,'active');assert.equal(calls,1);assert.equal(f.cancelled.length,0);
  finish({status:'accepted'});assert.equal((await pending).status,'paused');await duplicate;
  assert.equal((await f.goals.updateWithNativeControl(args)).status,'paused');assert.equal(calls,1);
  assert.equal(f.cancelled.length,0);assert.equal(f.sends.length,1);
});

test('an uncertain native goal button does not pretend success, kill the runtime or retry',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  let calls=0;Object.assign(f.ports,{controlGoal:async()=>{calls++;return{status:'unknown'};}});
  await assert.rejects(f.goals.updateWithNativeControl({conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:f.goals.get(f.chat.id)!.revision,action:'stop',interrupt:true}),{code:'GOAL_CONTROL_UNCONFIRMED'});
  assert.equal(calls,1);assert.equal(f.goals.get(f.chat.id)!.status,'active');assert.equal(f.cancelled.length,0);assert.equal(f.sends.length,1);
});

test('a persisted native pause can confirm a lost control receipt without replay',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  Object.assign(f.ports,{controlGoal:async()=>{dshGoalEvent(f,dshGoalView('paused'));return{status:'unknown'};}});
  const result=await f.goals.updateWithNativeControl({conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:f.goals.get(f.chat.id)!.revision,action:'pause',interrupt:true});
  assert.equal(result.status,'paused');assert.equal(f.cancelled.length,0);assert.equal(f.sends.length,1);
});

test('restored paused metadata does not mask completion of the explicitly resumed native goal',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  dshGoalEvent(f,dshGoalView('paused'),{source:'restore'});dshGoalEvent(f,dshGoalView('active'),{source:'native'});
  dshGoalEvent(f,dshGoalView('complete'),{source:'native'});f.finish(null);await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'completed');assert.equal(f.sends.length,1);
});

test('queued native goal pause cancels owned preparation and a proven unsubmitted goal can be explicitly started',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  Object.assign(f.turns[0].session!,{provider:'dsh',status:'accepted',native_session_id:null});
  let called=0;Object.assign(f.ports,{controlGoal:async()=>{called++;return{status:'rejected'};}});
  const value=await f.goals.updateWithNativeControl({conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:f.goals.get(f.chat.id)!.revision,action:'pause',interrupt:true});
  assert.equal(value.status,'paused');assert.equal(called,0);assert.equal(f.cancelled.length,1);
  Object.assign(f.turns[0].session!,{status:'cancelled',result:{model_started:false}});
  f.update('resume');await f.goals.tick();
  assert.equal(f.sends.length,2);assert.equal(f.sends[1].native_goal_action,undefined);
});

test('native goal command edits mirror the same goal record without dispatching work',async t=>{
 const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'dsh'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
 const first=f.turns[0];first.session={...first.session,provider:'dsh',native_session_id:'same-native'} as any;
 const publish=(sessionId:string,goal:any,extra:any={})=>f.goals.observeNativeState(sessionId,{native:{method:'crossnode/nativeControlState',params:{provider:'dsh',native_session_id:'same-native',goal,source:'command',command_id:'cmd',...extra}}});
 const initial={id:'g-native',objective:'Complete the synthetic task',phase:'active',activation:'armed',roundsStarted:1};
 publish(first.id,initial);f.finish(null);
 const edit=f.append('edit-command','/goal edit revised');edit.session={...edit.session,provider:'dsh',native_session_id:'same-native'} as any;
 publish(edit.id,{...initial,objective:'Revised objective'});
 assert.equal(f.goals.get(f.chat.id)!.objective,'Revised objective');
 assert.equal(f.goals.get(f.chat.id)!.current_turn_id,edit.id);
 assert.equal(f.sends.length,1);
 publish(edit.id,{...initial,id:'foreign',objective:'Wrong goal'});
 assert.equal(f.goals.get(f.chat.id)!.objective,'Revised objective');
 const clear=f.append('clear-command','/goal clear');clear.session={...clear.session,provider:'dsh',native_session_id:'same-native'} as any;
 publish(clear.id,null);assert.equal(f.goals.get(f.chat.id)!.status,'stopped');assert.equal(f.sends.length,1);
});

const codexGoalView=(status='active')=>({threadId:'native-codex',createdAt:123,updatedAt:125,
  objective:'Complete the synthetic task',status,tokensUsed:100,timeUsedSeconds:3,tokenBudget:null});
function codexGoalEvent(f:ReturnType<typeof fixture>,method:'crossnode/nativeGoalState'|'crossnode/nativeGoalResult',fields:Record<string,unknown>={}){
  const turn=f.turns.at(-1)!;Object.assign(turn.session!,{provider:'codex',native_session_id:'native-codex'});
  f.db.exec('CREATE TABLE IF NOT EXISTS session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT)');
  const params={provider:'codex',native_session_id:'native-codex',goal_id:'goal-test',iterations:2,
    ...(method==='crossnode/nativeGoalState'?{goal:codexGoalView(),source:'set'}:{status:'completed',goal_status:'complete'}),...fields};
  const payload={native:{method,params}};
  f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)').run(turn.id,method==='crossnode/nativeGoalResult'?'turn.finished':'native.event',JSON.stringify(payload));
  f.goals.observeNativeState(turn.id,payload);
}
for (const [origin, resultStatus, expectedStatus, expectedReason] of [
  ['turn_error', 'failed', 'blocked', 'native_goal_paused_turn_error'],
  ['runtime_shutdown', 'cancelled', 'paused', 'native_goal_paused_runtime_shutdown'],
  ['user_pause', 'cancelled', 'paused', 'user_paused'],
  ['user_stop', 'failed', 'stopped', 'user_stopped'],
  ['agent_or_unknown', 'cancelled', 'paused', 'native_goal_paused'],
] as const) test(`#47 Codex settles ${origin} without launching another turn`, async t => {
  const f = fixture(t);
  Object.assign(f.chat.agent_profile!, {provider:'codex'});
  f.nativeGoalSupported(true); f.set(); await f.goals.tick();
  codexGoalEvent(f, 'crossnode/nativeGoalState');
  const cleared = origin === 'user_stop';
  codexGoalEvent(f, 'crossnode/nativeGoalState', {
    goal: cleared ? null : codexGoalView('paused'), source:'control', pause_origin: origin,
  });
  codexGoalEvent(f, 'crossnode/nativeGoalResult', {status:resultStatus, goal_status:cleared ? 'cleared' : 'paused'});
  codexGoalEvent(f, 'crossnode/nativeGoalState', {goal:codexGoalView('paused'), source:'update', pause_origin:'agent_or_unknown'});
  f.finish(null, resultStatus); await f.goals.tick();
  const actual = f.goals.get(f.chat.id)!;
  assert.equal(actual.status, expectedStatus);
  assert.equal(actual.reason, expectedReason);
  assert.equal(f.sends.length, 1);
});

test('#47 a reactivated Codex goal does not inherit an earlier pause origin', async t => {
  const f = fixture(t);
  Object.assign(f.chat.agent_profile!, {provider:'codex'});
  f.nativeGoalSupported(true); f.set(); await f.goals.tick();
  codexGoalEvent(f, 'crossnode/nativeGoalState', {goal:codexGoalView('paused'), pause_origin:'user_pause'});
  codexGoalEvent(f, 'crossnode/nativeGoalState', {source:'resume'});
  codexGoalEvent(f, 'crossnode/nativeGoalResult', {status:'cancelled', goal_status:'paused'});
  f.finish(null, 'cancelled'); await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.reason, 'native_goal_paused');
});

for (const stop of [false, true]) test(`#47 late Codex events leave a ${stop ? 'stopped' : 'completed'} goal unchanged`, async t => {
  const f = fixture(t);
  Object.assign(f.chat.agent_profile!, {provider:'codex'});
  f.nativeGoalSupported(true); f.set(); await f.goals.tick();
  codexGoalEvent(f, 'crossnode/nativeGoalState');
  if (stop) f.update('stop');
  else { codexGoalEvent(f, 'crossnode/nativeGoalResult'); f.finish(null); await f.goals.tick(); }
  const terminal = f.goals.get(f.chat.id)!;
  assert.equal(terminal.status, stop ? 'stopped' : 'completed');
  codexGoalEvent(f, 'crossnode/nativeGoalState', {source:'update', goal:codexGoalView('paused'), iterations:99});
  await f.goals.tick();
  assert.deepEqual(f.goals.get(f.chat.id), terminal);
});

test('Codex native goal records its original owner, waits through completed metadata, and finishes one Host execution',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'codex'});f.nativeGoalSupported(true);
  assert.equal(f.set().engine,'native');await f.goals.tick();
  assert.equal(f.sends[0].native_goal_id,'goal-test');assert.equal(f.sends[0].native_goal,'Complete the synthetic task');
  codexGoalEvent(f,'crossnode/nativeGoalState');
  codexGoalEvent(f,'crossnode/nativeGoalState',{goal:codexGoalView('complete'),iterations:3,source:'update'});
  await f.goals.tick();assert.equal(f.goals.get(f.chat.id)!.status,'active');assert.equal(f.goals.get(f.chat.id)!.native_iterations,3);
  codexGoalEvent(f,'crossnode/nativeGoalResult',{iterations:3});f.finish(null);await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'completed');assert.equal(f.sends.length,1);assert.equal(f.cancelled.length,0);
});
test('Codex resumed goal reuses the native identity, counts new native turns once, and old compatibility goals stay unchanged',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'codex'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  codexGoalEvent(f,'crossnode/nativeGoalState');codexGoalEvent(f,'crossnode/nativeGoalResult',{status:'cancelled',goal_status:'paused'});f.finish(null,'cancelled');await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'paused');f.update('resume');await f.goals.tick();
  assert.equal(f.sends.length,2);assert.equal(f.sends[1].native_goal_id,'goal-test');assert.equal(f.sends[1].native_goal_action,'resume');
  codexGoalEvent(f,'crossnode/nativeGoalState',{source:'restore',iterations:99});assert.equal(f.goals.get(f.chat.id)!.native_iterations,2);
  codexGoalEvent(f,'crossnode/nativeGoalState',{source:'resume',iterations:1});codexGoalEvent(f,'crossnode/nativeGoalState',{source:'update',iterations:1});
  assert.equal(f.goals.get(f.chat.id)!.native_iterations,3);
  codexGoalEvent(f,'crossnode/nativeGoalResult',{iterations:1});f.finish(null);await f.goals.tick();assert.equal(f.goals.get(f.chat.id)!.status,'completed');
  const bounded=fixture(t);Object.assign(bounded.chat.agent_profile!,{provider:'codex'});bounded.nativeGoalSupported(true);
  assert.equal(bounded.set(3).engine,'crossnode');await bounded.goals.tick();assert.equal(bounded.sends[0].native_goal_id,undefined);
  const recovered=new ConversationGoals(bounded.db,bounded.conversations,bounded.ports);assert.equal(recovered.get(bounded.chat.id)!.engine,'crossnode');await recovered.close();
});
test('Codex foreign state or an early native complete cannot supply goal completion',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'codex'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  codexGoalEvent(f,'crossnode/nativeGoalState',{goal_id:'other'});codexGoalEvent(f,'crossnode/nativeGoalResult');f.finish(null);await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'paused');assert.equal(f.goals.get(f.chat.id)!.completion_source,null);
  assert.equal(f.sends.length,1);
});
test('Codex pause button waits for exact native completion receipt and never falls back to kill on unknown',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'codex'});f.nativeGoalSupported(true);f.set();await f.goals.tick();codexGoalEvent(f,'crossnode/nativeGoalState');
  let calls=0;Object.assign(f.ports,{controlGoal:async()=>{calls++;codexGoalEvent(f,'crossnode/nativeGoalState',{goal:codexGoalView('paused'),source:'control'});return{status:'unknown'};}});
  await assert.rejects(f.goals.updateWithNativeControl({conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:f.goals.get(f.chat.id)!.revision,action:'pause',interrupt:true}),{code:'GOAL_CONTROL_UNCONFIRMED'});
  assert.equal(f.goals.get(f.chat.id)!.status,'active');assert.equal(f.cancelled.length,0);assert.equal(calls,1);
  Object.assign(f.ports,{controlGoal:async()=>{calls++;codexGoalEvent(f,'crossnode/nativeGoalResult',{status:'cancelled',goal_status:'paused'});return{status:'accepted'};}});
  assert.equal((await f.goals.updateWithNativeControl({conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:f.goals.get(f.chat.id)!.revision,action:'pause',interrupt:true})).status,'paused');
  assert.equal(f.cancelled.length,0);assert.equal(f.sends.length,1);
});

for(const status of ['budgetLimited','usageLimited','paused'])test('Codex native failure retains '+status+' instead of completing or scheduling another round',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'codex'});f.nativeGoalSupported(true);f.set();await f.goals.tick();
  codexGoalEvent(f,'crossnode/nativeGoalState',{goal:codexGoalView(status)});
  codexGoalEvent(f,'crossnode/nativeGoalResult',{status:'failed',goal_status:status});f.finish(null,'failed');await f.goals.tick();
  assert.equal(f.goals.get(f.chat.id)!.status,'blocked');assert.equal(f.sends.length,1);assert.equal(f.cancelled.length,0);
  assert.equal(f.goals.get(f.chat.id)!.reason,status==='paused'?'agent_reported_blocked':'native_goal_'+status);
});

test('Codex pause without interruption retains the native running reply while stopping future goal continuation',async t=>{
  const f=fixture(t);Object.assign(f.chat.agent_profile!,{provider:'codex'});f.nativeGoalSupported(true);f.set();await f.goals.tick();codexGoalEvent(f,'crossnode/nativeGoalState');
  Object.assign(f.ports,{controlGoal:async(_session:string,action:string,_id:string,interrupt:boolean)=>{
    assert.equal(action,'pause');assert.equal(interrupt,false);codexGoalEvent(f,'crossnode/nativeGoalState',{goal:codexGoalView('paused'),source:'control'});return{status:'accepted'};
  }});
  const value=await f.goals.updateWithNativeControl({conversation_id:f.chat.id,goal_id:'goal-test',expected_revision:f.goals.get(f.chat.id)!.revision,action:'pause',interrupt:false});
  assert.equal(value.status,'paused');assert.equal(f.turns[0].status,'running');assert.equal(f.cancelled.length,0);assert.equal(f.sends.length,1);
});
