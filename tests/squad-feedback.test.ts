import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { FeedbackStore, feedbackConfigurationHash } from '../packages/squads/src/feedback.ts';
import type { FeedbackTarget } from '../packages/squads/src/feedback.ts';
import { feedbackProcedures } from '../packages/squads/src/feedback-contracts.ts';

function fixture() {
  const db = new DatabaseSync(':memory:');
  let resolves = 0;
  let allow = true;
  let target: FeedbackTarget = {
    episode_id: 'project/task',
    project_id: 'project',
    member_id: 'codex',
    configuration: {
      model: 'fixture-model',
      actual_model: 'fixture-model',
      confirmed: true,
      profile_revision: 1,
    },
    evidence: { job_ids: ['job'], session_ids: ['session'] },
  };
  const store = new FeedbackStore(db, {
    assertMember(squad, member) {
      assert.equal(squad, 'squad');
      if (member) assert.ok(['codex', 'claude'].includes(member));
    },
    resolveTarget() {
      resolves++;
      if (!allow)
        throw Object.assign(new Error('No actual contribution'), { code: 'SCOPE_DENIED' });
      return structuredClone(target);
    },
  });
  return {
    db,
    store,
    setTarget(patch: Partial<FeedbackTarget>) {
      target = { ...target, ...patch };
    },
    deny() {
      allow = false;
    },
    resolves: () => resolves,
    record(patch: Record<string, unknown> = {}) {
      return store.record({
        id: 'feedback',
        squad_id: 'squad',
        run_id: 'run',
        member_id: 'codex',
        kind: 'implementation',
        domain: 'back-end',
        rating: 'positive',
        idempotency_key: 'record',
        ...patch,
      });
    },
  };
}

test('A new member has no fabricated score or user feedback', (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const result = f.store.attributes({ squad_id: 'squad', member_id: 'codex' });
  assert.deepEqual(result.items, []);
  assert.equal(result.empty_state, 'unknown');
  assert.equal(result.training_model_weights, false);
  assert.equal(result.changes_permissions, false);
});

test('Feedback requires an actual contribution and cannot accept caller-supplied evidence or identity', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  f.deny();
  await assert.rejects(f.record(), { code: 'SCOPE_DENIED' });
  assert.equal(f.store.list({ squad_id: 'squad' }).items.length, 0);
  await assert.rejects(f.record({ evidence: { job_ids: ['forged'] } }));
  await assert.rejects(f.record({ source: 'agent' }));
});

test('Idempotency is checked before current contribution validation and changed content conflicts', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const first = await f.record();
  f.deny();
  assert.deepEqual(await f.record(), first);
  assert.equal(f.resolves(), 1);
  await assert.rejects(f.record({ rating: 'needs_improvement' }), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('Concurrent identical requests share one slot and one original result', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const [a, b] = await Promise.all([f.record(), f.record()]);
  assert.deepEqual(a, b);
  assert.equal(f.store.list({ squad_id: 'squad' }).items.length, 1);
  assert.equal(f.store.history({ id: a.id }).length, 1);
});

test('Front-end and back-end are independent slots; retries and other runs cannot inflate the same task episode', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  await f.record();
  await f.record({
    id: 'front',
    domain: 'front-end',
    rating: 'needs_improvement',
    idempotency_key: 'front',
  });
  await assert.rejects(f.record({ id: 'again', run_id: 'other-run', idempotency_key: 'again' }), {
    code: 'VERSION_CONFLICT',
  });
  const items = f.store.attributes({ squad_id: 'squad' }).items;
  assert.equal(items.find((r) => r.domain === 'back-end')?.score, 60);
  assert.equal(items.find((r) => r.domain === 'front-end')?.score, 40);
  assert.ok(items.every((r) => r.independent_tasks === 1));
});

test('Revision, withdrawal and re-recording rebuild the same episode without duplicate experience', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const first = await f.record();
  const next = f.store.revise({
    id: first.id,
    expected_revision: 1,
    rating: 'needs_improvement',
    idempotency_key: 'revise',
  });
  assert.equal(next.revision, 2);
  assert.equal(f.store.attributes({ squad_id: 'squad' }).items[0].score, 40);
  assert.throws(
    () =>
      f.store.revise({
        id: first.id,
        expected_revision: 1,
        rating: 'positive',
        idempotency_key: 'stale',
      }),
    { code: 'VERSION_CONFLICT' },
  );
  const withdrawn = f.store.withdraw({
    id: first.id,
    expected_revision: 2,
    idempotency_key: 'withdraw',
  });
  assert.equal(withdrawn.status, 'withdrawn');
  assert.deepEqual(f.store.attributes({ squad_id: 'squad' }).items, []);
  assert.equal(f.store.list({ squad_id: 'squad', include_withdrawn: true }).items.length, 1);
  assert.equal(f.store.history({ id: first.id }).length, 3);
  await f.record({ id: 'replacement', idempotency_key: 'replacement' });
  assert.equal(f.store.attributes({ squad_id: 'squad' }).items[0].independent_tasks, 1);
});

test('A later positive contribution can improve an early negative history without a permanent role ban', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  await f.record({ rating: 'needs_improvement' });
  for (let i = 0; i < 4; i++) {
    f.setTarget({ episode_id: 'project/task-' + i });
    await f.record({ id: 'positive-' + i, idempotency_key: 'positive-' + i });
  }
  const result = f.store.attributes({ squad_id: 'squad' }).items[0];
  assert.ok(result.score! > 50);
  assert.equal(result.has_mixed_feedback, true);
  assert.equal(result.independent_tasks, 5);
  assert.equal(f.store.preferencesGet({ squad_id: 'squad' }).length, 0);
});

test('Environment failures remain recorded but do not become competence failures', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  await f.record({
    rating: 'needs_improvement',
    reason: 'environment',
    comment: 'SSH unavailable',
  });
  const item = f.store.attributes({ squad_id: 'squad' }).items[0];
  assert.equal(item.score, null);
  assert.equal(item.status, 'unknown');
  assert.equal(item.independent_tasks, 0);
  assert.equal(item.environmental, 1);
});

test('Allocation context only uses the current project and never includes raw comments, evidence or secrets', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  await f.record({ comment: 'private-note-project-A' });
  f.setTarget({
    project_id: 'other-project',
    episode_id: 'other/task',
    evidence: { job_ids: ['private-job'], token: 'private-token' },
  });
  await f.record({ id: 'private', idempotency_key: 'private', comment: 'private-note-project-B' });
  const context = f.store.context({ squad_id: 'squad', project_id: 'project' });
  assert.equal(context.items[0].independent_tasks, 1);
  assert.equal(context.raw_content_omitted, true);
  const body = JSON.stringify(context);
  for (const secret of [
    'private-note-project-A',
    'private-note-project-B',
    'private-job',
    'private-token',
    'other-project',
  ])
    assert.ok(!body.includes(secret));
  assert.equal(f.store.attributes({ squad_id: 'squad' }).items[0].independent_tasks, 2);
});

test('Unknown actual model is not counted as confirmed and changed configurations retain qualified history', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  f.setTarget({
    configuration: {
      model: 'requested',
      confirmed: true,
      password: 'do-not-store',
      token: 'do-not-store',
    },
  });
  const old = await f.record();
  assert.equal(old.configuration.confirmed, false);
  assert.ok(!JSON.stringify(old).includes('do-not-store'));
  assert.equal(
    f.store.attributes({ squad_id: 'squad', current_configuration_hash: old.configuration_hash })
      .items[0].current_configuration_verified_tasks,
    0,
  );
  const different = 'sha256:' + 'a'.repeat(64);
  const result = f.store.context({
    squad_id: 'squad',
    project_id: 'project',
    current_configuration_hash: different,
  });
  assert.equal(result.items[0].transferred_historical_tasks, 1);
  assert.equal(result.items[0].unconfirmed_configuration_tasks, 1);
  assert.ok(result.items[0].score! < 60);
});

test('Cosmetic profile revisions and receipt availability do not reset equivalent runtime experience', () => {
  const requested = {
    model: 'fixture-model',
    model_provider: 'route',
    reasoning_effort: 'high',
    profile_revision: 1,
  };
  const receipt = {
    ...requested,
    requested_model: 'fixture-model',
    actual_model: 'fixture-model',
    confirmed: true,
    profile_revision: 2,
  };
  assert.equal(feedbackConfigurationHash(requested), feedbackConfigurationHash(receipt));
  assert.notEqual(
    feedbackConfigurationHash(requested),
    feedbackConfigurationHash({ ...requested, model: 'another-model' }),
  );
  assert.notEqual(
    feedbackConfigurationHash(requested),
    feedbackConfigurationHash({ ...requested, model_provider: 'other-route' }),
  );
});

test('Mixed-model contributions retain safe deduplicated variants but never verify a single model', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const modelA = {
    model: 'model-a',
    actual_model: 'model-a',
    confirmed: true,
    model_provider: 'route-a',
    password: 'secret-password',
  };
  const modelB = {
    model: 'model-b',
    actual_model: 'model-b',
    confirmed: true,
    model_provider: 'route-b',
    token: 'secret-token',
  };
  f.setTarget({ configuration: { confirmed: false }, configurations: [modelA, modelA, modelB] });
  const record = await f.record();
  assert.equal(record.mixed_configuration, true);
  assert.equal(record.configuration_variants.length, 2);
  assert.equal(record.configuration.confirmed, false);
  assert.equal(record.configuration.actual_model, null);
  assert.equal(record.configuration.requested_model, null);
  assert.notEqual(record.configuration_hash, feedbackConfigurationHash(null));
  const encoded = JSON.stringify(record);
  assert.ok(encoded.includes('model-a') && encoded.includes('model-b'));
  assert.ok(!encoded.includes('secret-password') && !encoded.includes('secret-token'));
  const summary = f.store.attributes({
    squad_id: 'squad',
    current_configuration_hash: record.configuration_hash,
  }).items[0];
  assert.equal(summary.independent_tasks, 1);
  assert.equal(summary.current_configuration_verified_tasks, 0);
  assert.equal(summary.unconfirmed_configuration_tasks, 1);
  f.setTarget({ episode_id: 'project/other-task', configurations: [modelB, modelA] });
  const reversed = await f.record({ id: 'reversed', idempotency_key: 'reversed' });
  assert.equal(reversed.configuration_hash, record.configuration_hash);
});

test('Configuration snapshots are bounded to twelve variants without falsely collapsing mixed history', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  f.setTarget({
    configurations: Array.from({ length: 20 }, (_, i) => ({
      model: 'model-' + i,
      actual_model: 'model-' + i,
      confirmed: true,
    })),
  });
  const record = await f.record();
  assert.equal(record.configuration_variants.length, 12);
  assert.equal(record.mixed_configuration, true);
  assert.equal(record.configuration.confirmed, false);
  assert.equal(f.store.attributes({ squad_id: 'squad' }).items[0].independent_tasks, 1);
});

test('Old persisted records and idempotency results receive safe mixed-configuration defaults when read', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const record = await f.record();
  const legacy = { ...record } as Partial<typeof record>;
  delete legacy.configuration_variants;
  delete legacy.mixed_configuration;
  f.db
    .prepare('UPDATE squad_feedback SET payload_json=? WHERE id=?')
    .run(JSON.stringify(legacy), record.id);
  f.db
    .prepare('UPDATE squad_feedback_revisions SET payload_json=? WHERE id=?')
    .run(JSON.stringify(legacy), record.id);
  f.db
    .prepare("UPDATE squad_feedback_intents SET result_json=? WHERE scope='record:squad'")
    .run(JSON.stringify(legacy));
  for (const read of [
    f.store.get(record.id),
    f.store.history({ id: record.id })[0],
    f.store.list({ squad_id: 'squad' }).items[0],
    await f.record(),
  ]) {
    assert.deepEqual(read.configuration_variants, [record.configuration]);
    assert.equal(read.mixed_configuration, false);
  }
});

test('Explicit role preferences are separate, versioned and revocable; notes stay out of Agent context', (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const input = {
    squad_id: 'squad',
    member_id: 'codex',
    kind: 'implementation',
    domain: 'front-end',
    expected_revision: 0,
    preference: 'forbid',
    note: 'private-preference',
    idempotency_key: 'preference',
  };
  const preference = f.store.preferencesSet(input);
  assert.equal(preference.revision, 1);
  assert.deepEqual(f.store.preferencesSet(input), preference);
  assert.throws(() => f.store.preferencesSet({ ...input, idempotency_key: 'new' }), {
    code: 'VERSION_CONFLICT',
  });
  assert.equal(
    f.store.context({ squad_id: 'squad', project_id: 'project' }).preferences[0].preference,
    'forbid',
  );
  assert.ok(
    !JSON.stringify(f.store.context({ squad_id: 'squad', project_id: 'project' })).includes(
      'private-preference',
    ),
  );
  f.store.preferencesSet({
    ...input,
    expected_revision: 1,
    preference: null,
    idempotency_key: 'clear',
  });
  assert.equal(f.store.context({ squad_id: 'squad', project_id: 'project' }).preferences.length, 0);
});

test('User-saved working conventions survive feedback withdrawal and can be independently archived', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const feedback = await f.record();
  const convention = f.store.conventionsSave({
    id: 'convention',
    squad_id: 'squad',
    member_id: 'codex',
    kind: 'implementation',
    domain: 'front-end',
    expected_revision: 0,
    text: 'Provide actual browser verification',
    idempotency_key: 'convention',
  });
  assert.equal(convention.source, 'owner');
  f.store.withdraw({ id: feedback.id, expected_revision: 1, idempotency_key: 'withdraw' });
  assert.equal(f.store.context({ squad_id: 'squad', project_id: 'project' }).conventions.length, 1);
  f.store.conventionsArchive({
    id: convention.id,
    expected_revision: 1,
    idempotency_key: 'archive',
  });
  assert.equal(f.store.context({ squad_id: 'squad', project_id: 'project' }).conventions.length, 0);
});

test('Feedback records survive store reopening with revisions and safe configuration snapshots intact', async (t) => {
  const f = fixture();
  t.after(() => f.db.close());
  const first = await f.record();
  const reopened = new FeedbackStore(f.db, {
    resolveTarget() {
      throw new Error('Replay must not resolve');
    },
  });
  assert.deepEqual(reopened.get({ id: first.id }), first);
  assert.equal(reopened.attributes({ squad_id: 'squad' }).items[0].score, 60);
  assert.deepEqual(
    await reopened.record({
      id: 'feedback',
      squad_id: 'squad',
      run_id: 'run',
      member_id: 'codex',
      kind: 'implementation',
      domain: 'back-end',
      rating: 'positive',
      idempotency_key: 'record',
    }),
    first,
  );
});

test('Feedback contracts reject arbitrary authority and malformed update requests', () => {
  assert.equal(feedbackProcedures['squads.taxonomy'].safeParse({}).success, true);
  assert.equal(
    feedbackProcedures['squads.preferences.set'].safeParse({
      squad_id: 'squad',
      member_id: 'codex',
      kind: 'admin',
      domain: 'general',
      preference: 'prefer',
      expected_revision: 0,
      idempotency_key: 'key',
    }).success,
    false,
  );
  assert.equal(
    feedbackProcedures['squads.feedback.revise'].safeParse({
      id: 'f',
      expected_revision: 0,
      rating: 'positive',
      idempotency_key: 'key',
    }).success,
    false,
  );
});
