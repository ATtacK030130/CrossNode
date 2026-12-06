import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SquadStore } from '../packages/squads/src/store.ts';
import { squadDefinitionSchema, squadRunCreateSchema } from '../packages/squads/src/contracts.ts';

function fixture() {
  const db = new DatabaseSync(':memory:');
  const profiles = new Map([
    ['codex', 1],
    ['claude', 2],
    ['dsh', 1],
  ]);
  let checks = 0;
  const store = new SquadStore(db, {
    assertAgentProfile(profileId, expected) {
      checks++;
      const revision = profiles.get(profileId);
      if (!revision) throw Object.assign(new Error('Missing profile'), { code: 'NOT_FOUND' });
      if (expected !== undefined && expected !== revision)
        throw Object.assign(new Error('Changed profile'), { code: 'VERSION_CONFLICT' });
    },
  });
  const definition = {
    id: 'my-team',
    name: 'My team',
    members: [
      { id: 'leader', agent_profile_id: 'codex', runtime_options: { model: 'model-a' } },
      { id: 'designer', agent_profile_id: 'claude' },
    ],
    supervisor_member_id: 'leader',
  };
  const run = {
    id: 'first',
    squad_id: definition.id,
    expected_squad_revision: 1,
    project_id: 'project',
    task_id: 'task',
    goal: 'Build the feature',
    members: [
      { member_id: 'leader', expected_profile_revision: 1, scope: { modes: ['read' as const] } },
      {
        member_id: 'designer',
        expected_profile_revision: 2,
        scope: { modes: ['read' as const, 'edit' as const] },
      },
    ],
  };
  return { db, profiles, store, definition, run, checks: () => checks };
}

test('Squad creation requires members and an owner-appointed supervisor, but no task or goal', () => {
  const f = fixture();
  try {
    const squad = f.store.create(f.definition);
    assert.equal(squad.revision, 1);
    assert.equal(squad.archived, false);
    assert.equal(f.store.list().length, 1);
    assert.equal(f.store.listRuns().length, 0);
    assert.equal(
      f.db
        .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('agent_sessions','teams')")
        .get()?.n,
      0,
    );
    assert.equal(f.checks(), 2);
    assert.throws(() => squadDefinitionSchema.parse({ ...f.definition, goal: 'premature task' }));
    assert.throws(() =>
      squadDefinitionSchema.parse({ ...f.definition, supervisor_member_id: 'missing' }),
    );
  } finally {
    f.db.close();
  }
});

test('A squad rejects duplicate profile or member identities and rolls back missing-profile mutations', () => {
  const f = fixture();
  try {
    assert.throws(() =>
      f.store.create({
        ...f.definition,
        members: [f.definition.members[0], { id: 'copy', agent_profile_id: 'codex' }],
      }),
    );
    assert.throws(() =>
      f.store.create({
        ...f.definition,
        members: [f.definition.members[0], { id: 'leader', agent_profile_id: 'claude' }],
      }),
    );
    assert.throws(
      () =>
        f.store.create({
          ...f.definition,
          members: [f.definition.members[0], { id: 'missing', agent_profile_id: 'absent' }],
        }),
      { code: 'NOT_FOUND' },
    );
    assert.equal(f.store.list().length, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM squad_member_identities').get()?.n, 0);
  } finally {
    f.db.close();
  }
});

test('Owner updates retain immutable revisions, change the supervisor explicitly and enforce CAS', () => {
  const f = fixture();
  try {
    f.store.create(f.definition);
    const updated = f.store.update(f.definition.id, 1, {
      ...f.definition,
      name: 'New name',
      supervisor_member_id: 'designer',
    });
    assert.equal(updated.revision, 2);
    assert.equal(updated.definition.supervisor_member_id, 'designer');
    assert.throws(() => f.store.update(f.definition.id, 1, f.definition), {
      code: 'VERSION_CONFLICT',
    });
    assert.deepEqual(
      f.store.history(f.definition.id).map((r) => [r.revision, r.definition.name]),
      [
        [2, 'New name'],
        [1, 'My team'],
      ],
    );
    assert.throws(() => f.store.update(f.definition.id, 2, { ...f.definition, id: 'another' }), {
      code: 'SCOPE_DENIED',
    });
  } finally {
    f.db.close();
  }
});

test('Removing and rejoining a member preserves identity; rebinding another profile cannot inherit it', () => {
  const f = fixture();
  try {
    f.store.create(f.definition);
    const alone = { ...f.definition, members: [f.definition.members[0]] };
    f.store.update(f.definition.id, 1, alone);
    assert.throws(
      () =>
        f.store.update(f.definition.id, 2, {
          ...f.definition,
          members: [f.definition.members[0], { id: 'designer', agent_profile_id: 'dsh' }],
        }),
      { code: 'SCOPE_DENIED' },
    );
    assert.throws(
      () =>
        f.store.update(f.definition.id, 2, {
          ...f.definition,
          members: [f.definition.members[0], { id: 'new-designer', agent_profile_id: 'claude' }],
        }),
      { code: 'SCOPE_DENIED' },
    );
    assert.equal(f.store.update(f.definition.id, 2, f.definition).revision, 3);
  } finally {
    f.db.close();
  }
});

test('Archived squads retain history and existing runs but cannot create new runs', () => {
  const f = fixture();
  try {
    f.store.create(f.definition);
    const run = f.store.createRun(f.run);
    const archived = f.store.archive(f.definition.id, 1);
    assert.equal(archived.archived, true);
    assert.equal(archived.revision, 2);
    assert.equal(f.store.list().length, 0);
    assert.equal(f.store.list({ include_archived: true }).length, 1);
    assert.equal(f.store.history(f.definition.id).length, 2);
    assert.throws(() => f.store.update(f.definition.id, 2, f.definition), {
      code: 'SQUAD_ARCHIVED',
    });
    assert.throws(
      () => f.store.createRun({ ...f.run, id: 'new-run', expected_squad_revision: 2 }),
      { code: 'SQUAD_ARCHIVED' },
    );
    assert.deepEqual(f.store.createRun(f.run), run);
  } finally {
    f.db.close();
  }
});

test('Run creation accepts an owner-supervised subset, freezes scopes and models, and never executes', () => {
  const f = fixture();
  try {
    f.store.create(f.definition);
    const run = f.store.createRun({ ...f.run, members: [f.run.members[0]] });
    assert.equal(run.members.length, 1);
    assert.equal(run.supervisor_member_id, 'leader');
    assert.equal(run.members[0].runtime_options?.model, 'model-a');
    assert.equal(run.binding_state, 'pending');
    assert.equal(run.team_id, 'squad-run-first');
    assert.equal(f.store.teamDefinition(run.id).members[0].role, 'reviewer');
    f.store.update(f.definition.id, 1, { ...f.definition, supervisor_member_id: 'designer' });
    assert.equal(f.store.getRun(run.id).supervisor_member_id, 'leader');
    assert.equal(f.store.getRun(run.id).squad_snapshot.supervisor_member_id, 'leader');
  } finally {
    f.db.close();
  }
});

test('Run creation rejects stale profiles, missing supervisors, unknown members and overlong team IDs', () => {
  const f = fixture();
  try {
    f.store.create(f.definition);
    assert.throws(() => f.store.createRun({ ...f.run, members: [f.run.members[1]] }), {
      code: 'SCOPE_DENIED',
    });
    assert.throws(
      () =>
        f.store.createRun({
          ...f.run,
          members: [{ ...f.run.members[0], expected_profile_revision: 999 }],
        }),
      { code: 'VERSION_CONFLICT' },
    );
    assert.throws(
      () => f.store.createRun({ ...f.run, members: [{ ...f.run.members[0], member_id: 'alien' }] }),
      { code: 'SCOPE_DENIED' },
    );
    assert.throws(() => f.store.createRun({ ...f.run, expected_squad_revision: 999 }), {
      code: 'VERSION_CONFLICT',
    });
    assert.throws(() => squadRunCreateSchema.parse({ ...f.run, id: 'a'.repeat(91) }));
    assert.equal(f.store.listRuns().length, 0);
  } finally {
    f.db.close();
  }
});

test('The largest permitted run identity yields a valid Team ID and explicit run inference wins over squad defaults', () => {
  const f = fixture();
  try {
    f.store.create(f.definition);
    const run = f.store.createRun({
      ...f.run,
      id: 'a'.repeat(90),
      members: [
        { ...f.run.members[0], runtime_options: { model: 'run-model', reasoning_effort: 'high' } },
      ],
    });
    const team = f.store.teamDefinition(run.id);
    assert.equal(team.id.length, 100);
    assert.equal(team.members[0].runtime_options?.model, 'run-model');
    assert.equal(team.members[0].runtime_options?.reasoning_effort, 'high');
    assert.equal(
      f.store.get(f.definition.id).definition.members[0].runtime_options?.model,
      'model-a',
    );
    run.members[0].runtime_options!.model = 'caller-mutated';
    run.squad_snapshot.name = 'caller-mutated';
    const reloaded = f.store.getRun(run.id);
    assert.equal(reloaded.members[0].runtime_options?.model, 'run-model');
    assert.equal(reloaded.squad_snapshot.name, f.definition.name);
  } finally {
    f.db.close();
  }
});

test('Run idempotency recognizes original requests before live profile and squad checks', () => {
  const f = fixture();
  try {
    f.store.create(f.definition);
    const original = f.store.createRun(f.run);
    const checks = f.checks();
    f.profiles.clear();
    f.store.archive(f.definition.id, 1);
    assert.deepEqual(f.store.createRun(f.run), original);
    assert.equal(f.checks(), checks);
    assert.throws(() => f.store.createRun({ ...f.run, goal: 'Changed goal' }), {
      code: 'IDEMPOTENCY_CONFLICT',
    });
    assert.throws(() => f.store.createRun({ ...f.run, expected_squad_revision: 2 }), {
      code: 'IDEMPOTENCY_CONFLICT',
    });
  } finally {
    f.db.close();
  }
});

test('Deterministic execution bindings are idempotent and recover in a new store instance', () => {
  const f = fixture();
  try {
    f.store.create(f.definition);
    const pending = f.store.createRun(f.run);
    assert.throws(() => f.store.bindRun(pending.id, 'other-team'), { code: 'SCOPE_DENIED' });
    const bound = f.store.bindRun(pending.id, pending.team_id);
    assert.equal(bound.binding_state, 'bound');
    assert.deepEqual(f.store.bindRun(pending.id, pending.team_id), bound);
    const reopened = new SquadStore(f.db);
    assert.deepEqual(reopened.getRun(pending.id), bound);
    assert.deepEqual(
      reopened.listRuns({ squad_id: f.definition.id, project_id: 'project', task_id: 'task' }),
      [bound],
    );
    assert.equal(reopened.listRuns({ project_id: 'other' }).length, 0);
    assert.deepEqual(reopened.createRun(f.run), bound);
  } finally {
    f.db.close();
  }
});

test('Squad writes use savepoints and do not commit or roll back an outer transaction', () => {
  const f = fixture();
  try {
    f.db.exec('BEGIN');
    f.store.create(f.definition);
    assert.throws(() => f.store.update(f.definition.id, 99, f.definition), {
      code: 'VERSION_CONFLICT',
    });
    assert.equal(f.store.get(f.definition.id).revision, 1);
    f.db.exec('ROLLBACK');
    assert.equal(f.store.list().length, 0);
  } finally {
    f.db.close();
  }
});
