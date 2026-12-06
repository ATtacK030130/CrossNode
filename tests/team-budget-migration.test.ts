import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { TeamConversations } from '../packages/coordinator/src/team-conversations.ts';
import { SquadService } from '../packages/coordinator/src/squad-service.ts';
import { TeamStore } from '../packages/teams/src/store.ts';
import { SquadStore } from '../packages/squads/src/store.ts';
import { Tasks } from '../packages/coordinator/src/tasks.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';
import type { TeamDefinition } from '../packages/teams/src/contracts.ts';

const oldLimits = { max_concurrent: 2, max_jobs: 80, max_supervisor_rounds: 16 };
const openLimits = { max_concurrent: null, max_jobs: null, max_supervisor_rounds: null };

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const teams = new TeamStore(db, { recover: false });
  const squads = new SquadStore(db);
  const tasks = new Tasks(db, {} as any);
  squads.create({ id: 'squad', name: 'A squad', supervisor_member_id: 'lead',
    members: [{ id: 'lead', agent_profile_id: 'profile' }] });
  const calls = { create: 0, start: 0 };
  const service = Object.assign(Object.create(SquadService.prototype), {
    store: squads, teams: { store: teams,
      async ownerInvoke(method: string, p: any) {
        assert.equal(method, 'teams.send');
        return teams.send(p.team_id, p.expected_revision, p.id, p.text, p.idempotency_key);
      },
    },
    async ownerInvoke(method: string, p: any) {
      if (method === 'squads.runs.create') {
        calls.create++;
        return squads.createRun(p);
      }
      assert.equal(method, 'squads.runs.start');
      calls.start++;
      const run = squads.getRun(p.run_id);
      if (!db.prepare('SELECT 1 FROM teams WHERE id=?').get(run.team_id)) {
        teams.create(squads.teamDefinition(run.id));
        squads.bindRun(run.id, run.team_id);
      }
      teams.start(run.team_id, p.expected_team_revision);
      return service.getRun(run.id);
    },
  });
  const profiles = { get: (id: string) => ({ id, revision: 1, archived_at: null }) };
  const ports = { host: () => ({ config: { command_profiles: [] } }) as any, event() {} };
  let chat = new TeamConversations(db, service, tasks, profiles as any, ports);
  const create = (id: string) => chat.create({ id, project_id: 'project', squad_id: 'squad',
    expected_squad_revision: 1, authorization: 'project' });
  function seed(id: string, options: {
    limits?: TeamDefinition['limits']; pending?: boolean; edited?: boolean; ambiguous?: boolean;
  } = {}) {
    create(id);
    const row = db.prepare('SELECT payload_json FROM team_conversations WHERE id=?').get(id)!;
    const record = JSON.parse(String(row.payload_json));
    const suffix = hash(id).slice(7, 39);
    const plan = { kind: 'first', run_id: 'teamchat-run-' + suffix,
      task_id: 'teamchat-task-' + suffix, title: 'Legacy work' };
    const input = { conversation_id: id, expected_revision: 1, id: 'first-' + id,
      text: 'Legacy work', idempotency_key: 'first' };
    tasks.create({ id: plan.task_id, project_id: 'project', title: plan.title,
      description: input.text });
    const request = { id: plan.run_id, squad_id: 'squad', expected_squad_revision: 1,
      project_id: 'project', task_id: plan.task_id, goal: input.text,
      members: record.members.map(({ agent_profile_id: _profile, ...member }: any) => member),
      limits: options.limits ?? oldLimits };
    const run = squads.createRun(request);
    if (!options.pending) {
      teams.create(squads.teamDefinition(run.id));
      if (options.edited) {
        const team = teams.get(run.team_id);
        teams.update(run.team_id, team.revision, { ...team.definition, name: 'Owner edited draft' });
      }
      squads.bindRun(run.id, run.team_id);
      teams.start(run.team_id, teams.get(run.team_id).revision);
      teams.needsAttention(run.team_id, 'SUPERVISOR_ENQUEUE_REJECTED:TEAM_BUDGET_EXHAUSTED');
    }
    Object.assign(record, { task_id: plan.task_id, run_id: options.pending ? null : run.id,
      phase: options.pending ? 'preparing' : 'ready', revision: 2 });
    db.prepare('UPDATE team_conversations SET payload_json=? WHERE id=?').run(JSON.stringify(record), id);
    db.prepare(`INSERT INTO team_conversation_sends
      (conversation_id,intent_key,request_hash,state,request_json,plan_json,stage) VALUES(?,?,?,?,?,?,?)`)
      .run(id, 'first', hash(canonical(input)), options.pending ? 'pending' : 'succeeded',
        JSON.stringify(input), options.ambiguous ? null : JSON.stringify(plan),
        options.pending ? 'task_bound' : 'committed');
    return { run, input, request, plan };
  }
  return { db, teams, squads, calls, tasks, service, seed, create,
    get chat() { return chat; },
    restart() { chat = new TeamConversations(db, service, tasks, profiles as any, ports); return chat; },
  };
}

test('legacy generated conversation budgets migrate once without resuming work or changing creation receipts', t => {
  const f = fixture(t), seeded = f.seed('legacy');
  const before = f.teams.get(seeded.run.team_id);
  const originalReceipt = f.db.prepare('SELECT request_hash FROM squad_runs WHERE id=?').get(seeded.run.id);
  f.restart();
  const after = f.teams.get(seeded.run.team_id);
  assert.deepEqual(after.definition.limits, openLimits);
  assert.equal(after.revision, before.revision + 1);
  assert.equal(after.status, before.status);
  assert.equal(after.attention_reason, before.attention_reason);
  assert.equal(after.usage.jobs, 0);
  assert.deepEqual(f.calls, { create: 0, start: 0 });
  assert.deepEqual(f.squads.getRun(seeded.run.id).limits, oldLimits, 'immutable creation snapshot is retained');
  assert.deepEqual(f.squads.createRun(seeded.request).limits, oldLimits, 'old creation request remains idempotent');
  assert.deepEqual(f.service.getRun(seeded.run.id).limits, openLimits, 'public run view reports effective limits');
  assert.deepEqual(f.db.prepare('SELECT request_hash FROM squad_runs WHERE id=?').get(seeded.run.id), originalReceipt);
  assert.equal(f.teams.history(seeded.run.team_id, 10).find(r => r.revision === before.revision)?.definition.limits.max_jobs, 80);
  const events = () => f.db.prepare("SELECT COUNT(*) n FROM team_events WHERE team_id=? AND kind='team.limits_changed'").get(seeded.run.team_id)!.n;
  assert.equal(events(), 1);
  f.restart();
  assert.equal(f.teams.get(seeded.run.team_id).revision, after.revision);
  assert.equal(events(), 1);
});

test('migration preserves explicit limits, edited drafts, missing provenance and imported runs', t => {
  const f = fixture(t);
  const custom = f.seed('custom', { limits: { ...oldLimits, max_jobs: 20 } });
  const edited = f.seed('edited', { edited: true });
  const ambiguous = f.seed('ambiguous', { ambiguous: true });
  const external = f.seed('source');
  // This run now has only from_run adoption provenance, just like an explicit owner-created run.
  f.db.prepare('DELETE FROM team_conversation_sends WHERE conversation_id=?').run('source');
  f.db.prepare('DELETE FROM team_conversations WHERE id=?').run('source');
  const imported = f.chat.fromRun(external.run.id);
  assert.match(imported.id, /^teamchat-import-/);
  const ids = [custom, edited, ambiguous, external].map(x => x.run.team_id);
  const before = ids.map(id => f.teams.get(id));
  f.restart();
  ids.forEach((id, i) => {
    const after = f.teams.get(id);
    assert.deepEqual(after.definition.limits, before[i].definition.limits);
    assert.equal(after.revision, before[i].revision);
  });
});

test('pre-upgrade task_bound retry uses original run limits and only migrates after explicit start', async t => {
  const f = fixture(t), seeded = f.seed('pending', { pending: true });
  f.restart();
  assert.deepEqual(f.calls, { create: 0, start: 0 });
  assert.equal(f.chat.get('pending').phase, 'needs_attention');
  assert.deepEqual(f.service.getRun(seeded.run.id).limits, oldLimits, 'unbound run shows its original snapshot');
  const result = await f.chat.send(seeded.input);
  assert.equal(result.phase, 'ready');
  assert.deepEqual(f.teams.get(seeded.run.team_id).definition.limits, openLimits);
  assert.deepEqual(f.calls, { create: 1, start: 1 });
  await f.chat.send(seeded.input);
  assert.deepEqual(f.calls, { create: 1, start: 1 });
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM squad_runs').get()!.n, 1);
});

test('an interrupted pre-upgrade start keeps its draft revision until the original start is retried', async t => {
  const f = fixture(t), seeded = f.seed('bound-draft', { pending: true });
  f.teams.create(f.squads.teamDefinition(seeded.run.id));
  f.squads.bindRun(seeded.run.id, seeded.run.team_id);
  f.db.prepare("UPDATE team_conversations SET payload_json=json_set(payload_json,'$.run_id',?) WHERE id=?")
    .run(seeded.run.id, 'bound-draft');
  f.db.prepare("UPDATE team_conversation_sends SET stage='start_requested' WHERE conversation_id=?")
    .run('bound-draft');
  f.restart();
  assert.equal(f.teams.get(seeded.run.team_id).revision, 1);
  assert.deepEqual(f.calls, { create: 0, start: 0 });
  await f.chat.send(seeded.input);
  assert.deepEqual(f.calls, { create: 0, start: 1 });
  assert.deepEqual(f.teams.get(seeded.run.team_id).definition.limits, openLimits);
});

test('legacy journal reconstruction preserves an existing run creation request', async t => {
  const f = fixture(t), seeded = f.seed('legacy-journal', { pending: true });
  f.db.prepare("UPDATE team_conversation_sends SET plan_json=NULL,request_json=NULL,stage='legacy' WHERE conversation_id=?")
    .run('legacy-journal');
  f.restart();
  const result = await f.chat.send(seeded.input);
  assert.equal(result.phase, 'ready');
  assert.deepEqual(result.run?.limits, openLimits);
  assert.deepEqual(f.squads.createRun(seeded.request).limits, oldLimits);
  assert.deepEqual(f.calls, { create: 1, start: 1 });
});

test('migration does not invalidate an unfinished followup expected revision', async t => {
  const f = fixture(t), seeded = f.seed('followup');
  const before = f.teams.get(seeded.run.team_id);
  const input = { conversation_id: 'followup', expected_revision: 2,
    expected_team_revision: before.revision, id: 'followup-turn', text: 'Continue', idempotency_key: 'next' };
  const plan = { kind: 'followup', task_id: seeded.run.task_id, run_id: seeded.run.id,
    team_id: seeded.run.team_id, expected_team_revision: before.revision, title: 'Continue' };
  f.db.prepare(`INSERT INTO team_conversation_sends
    (conversation_id,intent_key,request_hash,state,request_json,plan_json,stage) VALUES(?,?,?,?,?,?,?)`)
    .run('followup', 'next', hash(canonical(input)), 'pending', JSON.stringify(input),
      JSON.stringify(plan), 'send_requested');
  f.db.prepare("UPDATE team_conversations SET payload_json=json_set(payload_json,'$.phase','preparing') WHERE id=?")
    .run('followup');
  f.restart();
  assert.equal(f.teams.get(seeded.run.team_id).revision, before.revision);
  await f.chat.send(input);
  assert.deepEqual(f.teams.get(seeded.run.team_id).definition.limits, openLimits);
  assert.equal(f.teams.jobs(seeded.run.team_id).length, 1);
  await f.chat.send(input);
  assert.equal(f.teams.jobs(seeded.run.team_id).length, 1);
});

test('new first send records unbounded defaults in its durable plan', async t => {
  const f = fixture(t);
  f.create('new');
  const result = await f.chat.send({ conversation_id: 'new', expected_revision: 1,
    id: 'first-new', text: 'New work', idempotency_key: 'first' });
  assert.deepEqual(result.run?.limits, openLimits);
  const plan = JSON.parse(String(f.db.prepare('SELECT plan_json FROM team_conversation_sends WHERE conversation_id=?').get('new')!.plan_json));
  assert.deepEqual(plan.limits, openLimits);
});
