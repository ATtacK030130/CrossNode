import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { TeamConversations } from '../packages/coordinator/src/team-conversations.ts';
import { TeamStore } from '../packages/teams/src/store.ts';
import { SquadStore } from '../packages/squads/src/store.ts';
import { Tasks } from '../packages/coordinator/src/tasks.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { requestErrorOutcome } from '../packages/contracts/src/request-outcome.ts';

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let teams = new TeamStore(db, { recover: false });
  const squads = new SquadStore(db),
    tasks = new Tasks(db, {} as any);
  squads.create({
    id: 'squad',
    name: 'Test squad',
    supervisor_member_id: 'lead',
    members: [{ id: 'lead', agent_profile_id: 'profile' }],
  });
  const state: { fault: string | null; reject: boolean; afterCreate?: () => void } = {
    fault: null,
    reject: false,
  };
  const calls = { task: 0, create: 0, start: 0, send: 0 };
  const fault = (point: string) => {
    if (state.fault === point) {
      state.fault = null;
      throw new Error('Injected ' + point);
    }
  };
  const createTask = tasks.create.bind(tasks);
  tasks.create = (input) => {
    calls.task++;
    fault('task.before');
    const value = createTask(input);
    fault('task.after');
    return value;
  };
  const getRun = (runId: string) => {
    const run = squads.getRun(runId),
      exists = db.prepare('SELECT 1 FROM teams WHERE id=?').get(run.team_id);
    const team = exists ? teams.get(run.team_id) : null;
    return { ...run, status: team?.status ?? 'draft', team_revision: team?.revision ?? null };
  };
  const service = {
    store: squads,
    getRun,
    teams: {
      get store() {
        return teams;
      },
      async ownerInvoke(method: string, p: any) {
        assert.equal(method, 'teams.send');
        calls.send++;
        fault('send.before');
        if (state.reject) throw new CrossnodeError('SCOPE_DENIED', 'Synthetic definite rejection');
        const result = teams.send(p.team_id, p.expected_revision, p.id, p.text, p.idempotency_key);
        fault('send.after');
        return result;
      },
    },
    async ownerInvoke(method: string, p: any) {
      if (method === 'squads.runs.create') {
        calls.create++;
        fault('run.before');
        const result = squads.createRun(p);
        state.afterCreate?.();
        fault('run.after');
        return result;
      }
      assert.equal(method, 'squads.runs.start');
      calls.start++;
      fault('start.before');
      const run = squads.getRun(p.run_id);
      if (!db.prepare('SELECT 1 FROM teams WHERE id=?').get(run.team_id)) {
        teams.create(squads.teamDefinition(run.id));
        squads.bindRun(run.id, run.team_id);
        fault('start.bound');
      }
      if (teams.get(run.team_id).status === 'draft')
        teams.start(run.team_id, p.expected_team_revision);
      fault('start.after');
      return getRun(run.id);
    },
  };
  const profiles = { get: (id: string) => ({ id, revision: 1, archived_at: null }) };
  const ports = { host: () => ({ config: { command_profiles: [] } }) as any, event: () => {} };
  let chat = new TeamConversations(db, service as any, tasks, profiles as any, ports);
  chat.create({
    id: 'chat',
    project_id: 'project',
    squad_id: 'squad',
    expected_squad_revision: 1,
    authorization: 'project',
  });
  const first = {
    conversation_id: 'chat',
    expected_revision: 1,
    id: 'first-turn',
    text: 'Build a useful thing',
    idempotency_key: 'first',
  };
  return {
    db,
    squads,
    tasks,
    state,
    calls,
    service,
    ports,
    first,
    get chat() {
      return chat;
    },
    get teams() {
      return teams;
    },
    restart(recoverTeams = false) {
      if (recoverTeams) teams = new TeamStore(db);
      chat = new TeamConversations(db, service as any, tasks, profiles as any, ports);
      return chat;
    },
    followup(id = 'followup') {
      return {
        conversation_id: 'chat',
        expected_revision: chat.get('chat').revision,
        id,
        text: 'Continue this work',
        idempotency_key: id,
      };
    },
    count(table: string) {
      return Number(db.prepare('SELECT COUNT(*) AS count FROM ' + table).get()!.count);
    },
  };
}

for (const point of [
  'task.before',
  'task.after',
  'run.before',
  'run.after',
  'start.before',
  'start.bound',
  'start.after',
]) {
  test(`first send safely recovers ${point} on explicit original-key retry`, async (t) => {
    const f = setup(t);
    f.state.fault = point;
    await assert.rejects(f.chat.send(f.first), new RegExp('Injected ' + point));
    const interrupted = f.chat.get('chat');
    assert.equal(interrupted.phase, 'needs_attention');
    assert.equal(interrupted.pending_send?.request?.text, f.first.text);
    if (point.startsWith('task.')) {
      assert.equal(f.count('tasks'), 0);
      assert.equal(interrupted.task_id, null);
    } else {
      assert.equal(f.count('tasks'), 1);
      assert.ok(interrupted.task_id, 'created task is bound before run creation');
    }
    const started = f.calls.start;
    f.restart();
    assert.equal(f.calls.start, started, 'constructor never starts work');
    await assert.rejects(
      f.chat.send({
        ...f.first,
        id: 'different',
        idempotency_key: 'different',
        expected_revision: interrupted.revision,
      }),
      { code: 'STATE_UNKNOWN' },
    );
    const recovered = await f.chat.send(f.first);
    assert.equal(recovered.phase, 'ready');
    assert.equal(recovered.pending_send, null);
    assert.equal(f.count('tasks'), 1);
    assert.equal(f.count('squad_runs'), 1);
    assert.equal(f.count('teams'), 1);
    if (point === 'start.after')
      assert.equal(f.calls.start, 1, 'accepted start is never submitted again');
    const counts = { ...f.calls };
    await f.chat.send(f.first);
    assert.deepEqual(f.calls, counts);
  });
}

test('recovery acknowledges a started run without clearing coordinator recovery barriers', async (t) => {
  const f = setup(t);
  f.state.fault = 'start.after';
  await assert.rejects(f.chat.send(f.first));
  f.restart(true);
  const before = f.chat.get('chat');
  assert.equal(before.run?.status, 'needs_attention');
  const recovered = await f.chat.send(f.first);
  assert.equal(recovered.run?.status, 'needs_attention');
  assert.equal(recovered.phase, 'ready');
  assert.equal(f.calls.start, 1);
});

test('followup definite rejection is durable and does not lock the conversation', async (t) => {
  const f = setup(t);
  await f.chat.send(f.first);
  const next = f.followup();
  f.state.reject = true;
  await assert.rejects(f.chat.send(next), (error) => {
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });
  assert.equal(f.chat.get('chat').phase, 'ready');
  assert.equal(f.chat.get('chat').pending_send, null);
  f.state.reject = false;
  f.restart();
  await assert.rejects(f.chat.send(next), { code: 'SCOPE_DENIED' });
  const reply = await f.chat.send(f.followup('new-request'));
  assert.equal(reply.phase, 'ready');
  assert.equal(f.count('team_jobs'), 1);
  assert.equal(f.calls.send, 2);
});

test('accepted followup recovers its original TeamStore intent after an observer exception and restart', async (t) => {
  const f = setup(t);
  await f.chat.send(f.first);
  const next = f.followup();
  f.state.fault = 'send.after';
  await assert.rejects(f.chat.send(next), /Injected send.after/);
  assert.equal(f.count('team_jobs'), 1);
  const run = f.chat.get('chat').run!;
  f.teams.pause(run.team_id, f.teams.get(run.team_id).revision);
  const revision = f.teams.get(run.team_id).revision,
    epoch = f.teams.get(run.team_id).budget_usage.epoch;
  f.restart();
  const recovered = await f.chat.send(next);
  assert.equal(recovered.phase, 'ready');
  assert.equal(recovered.run?.status, 'paused');
  assert.equal(f.teams.get(run.team_id).revision, revision);
  assert.equal(f.teams.get(run.team_id).budget_usage.epoch, epoch);
  assert.equal(f.count('team_jobs'), 1);
  assert.equal(f.count('team_messages'), 1);
  assert.equal(f.calls.send, 1);
});

test('unknown pre-submission followup exception can be retried with the saved revision and original key', async (t) => {
  const f = setup(t);
  await f.chat.send(f.first);
  const next = f.followup();
  f.state.fault = 'send.before';
  await assert.rejects(f.chat.send(next));
  assert.equal(f.count('team_jobs'), 0);
  f.restart();
  await f.chat.send(next);
  assert.equal(f.count('team_jobs'), 1);
  assert.equal(f.calls.send, 2);
});

test('manual titles survive first send, asynchronous preparation and repeated original-key recovery', async (t) => {
  const f = setup(t);
  f.chat.update({ conversation_id: 'chat', expected_revision: 1, title: 'My manual title' });
  const input = { ...f.first, expected_revision: 2 };
  f.state.afterCreate = () => {
    const current = f.chat.get('chat');
    f.chat.update({
      conversation_id: 'chat',
      expected_revision: current.revision,
      title: 'Renamed during prepare',
    });
    f.state.afterCreate = undefined;
  };
  f.state.fault = 'run.after';
  await assert.rejects(f.chat.send(input));
  f.restart();
  const result = await f.chat.send(input);
  assert.equal(result.title, 'Renamed during prepare');
  assert.equal(result.title_source, 'manual');
});

test('best effort UI notification failures do not turn accepted writes into ambiguous sends', async (t) => {
  const f = setup(t);
  f.ports.event = () => {
    throw new Error('subscriber failed');
  };
  const first = await f.chat.send(f.first);
  assert.equal(first.phase, 'ready');
  assert.equal(first.pending_send, null);
  const next = await f.chat.send(f.followup());
  assert.equal(next.phase, 'ready');
  assert.equal(f.count('team_jobs'), 1);
});

test('legacy pending first-send journal with an already started run is recovered as first send, never a followup', async (t) => {
  const f = setup(t);
  f.state.fault = 'start.after';
  await assert.rejects(f.chat.send(f.first));
  f.db
    .prepare("UPDATE team_conversation_sends SET stage='legacy',request_json=NULL,plan_json=NULL")
    .run();
  f.restart();
  const value = await f.chat.send(f.first);
  assert.equal(value.phase, 'ready');
  assert.equal(f.calls.start, 1);
  assert.equal(f.calls.send, 0);
  assert.equal(f.count('team_jobs'), 0);
});

test('mismatched original payload cannot recover an interrupted first send', async (t) => {
  const f = setup(t);
  f.state.fault = 'run.before';
  await assert.rejects(f.chat.send(f.first));
  const calls = { ...f.calls };
  await assert.rejects(f.chat.send({ ...f.first, text: 'Different task' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.deepEqual(f.calls, calls);
  assert.equal(f.chat.get('chat').phase, 'needs_attention');
});

test('legacy accepted followup recovers the original implicit TeamStore revision from its queued event', async (t) => {
  const f = setup(t);
  await f.chat.send(f.first);
  const next = f.followup();
  f.state.fault = 'send.after';
  await assert.rejects(f.chat.send(next));
  f.db
    .prepare(
      "UPDATE team_conversation_sends SET stage='legacy',request_json=NULL,plan_json=NULL WHERE intent_key=?",
    )
    .run(next.idempotency_key);
  f.restart();
  await f.chat.send(next);
  assert.equal(f.count('team_jobs'), 1);
  assert.equal(f.calls.send, 1);
});

test('an occupied TeamStore key is an explicit rejection and leaves existing work unchanged', async (t) => {
  const f = setup(t);
  await f.chat.send(f.first);
  const run = f.chat.get('chat').run!;
  f.teams.send(run.team_id, run.team_revision!, 'other', 'Existing owner work', 'occupied');
  const next = { ...f.followup(), idempotency_key: 'occupied' };
  await assert.rejects(f.chat.send(next), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(f.chat.get('chat').phase, 'ready');
  assert.equal(f.count('team_jobs'), 1);
  await f.chat.send(f.followup('new-key'));
  assert.equal(f.count('team_jobs'), 2);
});

for (const followup of [false, true])
  test(`journal commit failure after ${followup ? 'followup acceptance' : 'first start'} recovers without repeating the accepted action`, async (t) => {
    const f = setup(t);
    if (followup) await f.chat.send(f.first);
    const input = followup ? f.followup() : f.first;
    f.db.exec(
      "CREATE TEMP TRIGGER reject_journal_commit BEFORE UPDATE ON team_conversation_sends WHEN NEW.state='succeeded' BEGIN SELECT RAISE(ABORT,'injected journal failure'); END",
    );
    await assert.rejects(f.chat.send(input), /injected journal failure/);
    assert.equal(f.chat.get('chat').phase, 'needs_attention');
    const counts = { ...f.calls };
    f.db.exec('DROP TRIGGER reject_journal_commit');
    f.restart();
    const result = await f.chat.send(input);
    assert.equal(result.phase, 'ready');
    assert.equal(result.pending_send, null);
    assert.deepEqual(f.calls, counts, 'durable accepted action is acknowledged, not resubmitted');
  });

test('concurrent identical first-send requests share one active operation', async (t) => {
  const f = setup(t);
  const [first, second] = await Promise.all([f.chat.send(f.first), f.chat.send(f.first)]);
  assert.equal(first.run_id, second.run_id);
  assert.equal(f.calls.task, 1);
  assert.equal(f.calls.create, 1);
  assert.equal(f.calls.start, 1);
});
