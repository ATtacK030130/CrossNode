import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  AppearanceStore,
  appearanceDefinitionSchema,
  appearanceProcedures,
  appearanceSetSchema,
  flavorLinesForState,
} from '../packages/teams/src/appearance.ts';
import {
  deriveMemberPresence,
  presenceStates,
  presenceTaskKey,
} from '../packages/teams/src/presence.ts';
import type { MemberPresenceInput, PresenceJobSnapshot } from '../packages/teams/src/presence.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { fail } from '../packages/contracts/src/index.ts';

const profileInput = {
  id: 'agent-a',
  name: 'Synthetic Agent',
  node_id: 'local',
  provider: 'claude' as const,
  executable: process.execPath,
  model: 'fixture-model',
};
const presentation = {
  character_ref: 'imported-character-1',
  label: '自定义名称',
  actions: { working: 'user-action-1', waiting_approval: 'user-action-2' },
  flavor: {
    enabled: true,
    lines: [{ id: 'line-1', text: '装饰文案，不是执行证据。', states: ['working' as const] }],
  },
};

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db);
  profiles.create(profileInput);
  const appearances = new AppearanceStore(db, {
    assertAgentProfile: (id) => {
      profiles.get(id);
    },
    now: () => '2026-10-25T00:00:00.000Z',
  });
  return { db, profiles, appearances };
}

test('appearance schemas accept only opaque resource IDs and fixed semantic states', () => {
  const parsed = appearanceDefinitionSchema.parse(presentation);
  assert.equal(parsed.flavor?.lines[0].source, 'flavor');
  for (const character_ref of [
    'https://example.invalid/image.png',
    'file:///C:/a.png',
    'C:\\a.png',
    '/tmp/a.png',
    '../a',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
  ])
    assert.equal(
      appearanceDefinitionSchema.safeParse({ character_ref }).success,
      false,
      character_ref,
    );
  for (const appearance of [
    { character_ref: 'x', command: 'run-code' },
    { api_key: 'must-not-store' },
    { actions: { imaginary_mood: 'asset-1' } },
    { actions: { working: '/tmp/action.js' } },
    { flavor: { enabled: true, model: 'remote-model', lines: [] } },
    {
      flavor: {
        enabled: true,
        lines: [{ id: 'text', source: 'actual_thought', text: 'not allowed' }],
      },
    },
    {
      flavor: {
        enabled: true,
        lines: [
          { id: 'duplicate', text: 'a' },
          { id: 'duplicate', text: 'b' },
        ],
      },
    },
    { flavor: { enabled: true, lines: [{ id: 'a', text: 'a', states: ['working', 'working'] }] } },
  ])
    assert.equal(appearanceDefinitionSchema.safeParse(appearance).success, false);
  assert.deepEqual(appearanceDefinitionSchema.parse({}), {});
  for (const state of presenceStates)
    assert.equal(
      appearanceDefinitionSchema.safeParse({ actions: { [state]: 'asset-id' } }).success,
      true,
    );
});

test('appearance get/list/CAS/history create and replace independently of Agent runtime and session identity', (t) => {
  const { db, profiles, appearances } = fixture(t);
  const original = profiles.get('agent-a');
  const runtimeHash = previewAgentProfile(original, {} as Nodes).runtime_hash;
  db.exec('CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,native_session_id TEXT NOT NULL)');
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session-a', 'native-session-preserved');
  assert.equal(appearances.get('agent-a'), null);
  assert.deepEqual(appearances.list(), []);
  assert.deepEqual(appearances.history('agent-a'), []);
  const created = appearances.set({
    agent_profile_id: 'agent-a',
    expected_revision: 0,
    appearance: presentation,
  });
  assert.equal(created.revision, 1);
  assert.equal(created.source, 'presentation');
  assert.equal(created.affects_runtime, false);
  assert.equal(created.appearance.flavor?.lines[0].source, 'flavor');
  assert.equal(created.created_at, created.updated_at);
  assert.deepEqual(appearances.list(), [created]);
  const changed = appearances.set({
    agent_profile_id: 'agent-a',
    expected_revision: 1,
    appearance: { character_ref: 'imported-character-2' },
  });
  assert.equal(changed.revision, 2);
  assert.equal(
    changed.appearance.label,
    undefined,
    'Full replacement does not preserve omitted settings.',
  );
  assert.deepEqual(appearances.history('agent-a'), [changed, created]);
  assert.deepEqual(appearances.history('agent-a', 1), [changed]);
  assert.deepEqual(profiles.get('agent-a'), original);
  assert.equal(previewAgentProfile(profiles.get('agent-a'), {} as Nodes).runtime_hash, runtimeHash);
  assert.equal(
    db.prepare('SELECT native_session_id FROM agent_sessions WHERE id=?').get('session-a')
      ?.native_session_id,
    'native-session-preserved',
  );
  assert.equal(profiles.history('agent-a').length, 1);
});

test('appearance CAS rejects stale revisions even on no-op saves and clearing retains history', (t) => {
  const { appearances } = fixture(t);
  assert.throws(
    () => appearances.set({ agent_profile_id: 'agent-a', expected_revision: 1, appearance: {} }),
    { code: 'VERSION_CONFLICT' },
  );
  const first = appearances.set({
    agent_profile_id: 'agent-a',
    expected_revision: 0,
    appearance: { character_ref: 'x' },
  });
  assert.throws(
    () =>
      appearances.set({
        agent_profile_id: 'agent-a',
        expected_revision: 0,
        appearance: { character_ref: 'x' },
      }),
    { code: 'VERSION_CONFLICT' },
  );
  assert.deepEqual(
    appearances.set({
      agent_profile_id: 'agent-a',
      expected_revision: 1,
      appearance: { character_ref: 'x' },
    }),
    first,
  );
  assert.equal(appearances.history('agent-a').length, 1);
  const cleared = appearances.set({
    agent_profile_id: 'agent-a',
    expected_revision: 1,
    appearance: {},
  });
  assert.equal(cleared.revision, 2);
  assert.deepEqual(cleared.appearance, {});
  assert.deepEqual(
    appearances.set({
      agent_profile_id: 'agent-a',
      expected_revision: 2,
      appearance: { label: undefined },
    }),
    cleared,
  );
  assert.equal(appearances.history('agent-a').length, 2);
  for (const expected_revision of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(
      appearanceSetSchema.safeParse({
        agent_profile_id: 'agent-a',
        expected_revision,
        appearance: {},
      }).success,
      false,
    );
  assert.throws(() => appearances.history('agent-a', 0));
});

test('appearance snapshots are independent and write/history failures roll back together', (t) => {
  const { db, profiles, appearances } = fixture(t);
  const first = appearances.set({
    agent_profile_id: 'agent-a',
    expected_revision: 0,
    appearance: presentation,
  });
  first.appearance.actions!.working = 'outside-mutation';
  first.appearance.flavor!.lines[0].text = 'outside-mutation';
  assert.equal(appearances.get('agent-a')?.appearance.actions?.working, 'user-action-1');
  assert.notEqual(
    appearances.history('agent-a')[0].appearance.flavor?.lines[0].text,
    'outside-mutation',
  );
  const before = appearances.get('agent-a');
  // A different ID alone is the same discovered CLI and is intentionally deduplicated.
  profiles.create({
    ...profileInput,
    id: 'agent-b',
    executable_args: [path.resolve('tests/fixtures/team-agent.mjs')],
  });
  db.exec(`CREATE TRIGGER refuse_presentation_history BEFORE INSERT ON agent_appearance_revisions
    BEGIN SELECT RAISE(ABORT, 'synthetic history refusal'); END;`);
  assert.throws(
    () => appearances.set({ agent_profile_id: 'agent-a', expected_revision: 1, appearance: {} }),
    /synthetic history refusal/,
  );
  assert.deepEqual(appearances.get('agent-a'), before);
  assert.throws(
    () => appearances.set({ agent_profile_id: 'agent-b', expected_revision: 0, appearance: {} }),
    /synthetic history refusal/,
  );
  assert.equal(appearances.get('agent-b'), null);
  assert.equal(appearances.history('agent-b').length, 0);
  assert.throws(
    () => appearances.set({ agent_profile_id: 'missing', expected_revision: 0, appearance: {} }),
    { code: 'NOT_FOUND' },
  );
  assert.equal(appearances.list().length, 1);
});

test('appearance revisions persist across a real SQLite reopen without accessing any character asset', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-team-presentation-'));
  t.after(async () => {
    const resolved = await fs.realpath(directory);
    assert.equal(resolved, path.resolve(directory));
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-team-presentation-'));
    await fs.rm(resolved, { recursive: true });
  });
  const database = path.join(directory, 'presentation.sqlite');
  const assertAgentProfile = (id: string) => {
    if (id !== 'agent-a') fail('NOT_FOUND', 'Synthetic profile is absent.');
  };
  let db = new DatabaseSync(database);
  let expected;
  try {
    const store = new AppearanceStore(db, { assertAgentProfile });
    store.set({ agent_profile_id: 'agent-a', expected_revision: 0, appearance: presentation });
    expected = store.set({
      agent_profile_id: 'agent-a',
      expected_revision: 1,
      appearance: { label: 'Later import', character_ref: 'not-yet-imported-resource' },
    });
  } finally {
    db.close();
  }
  db = new DatabaseSync(database);
  try {
    const store = new AppearanceStore(db, { assertAgentProfile });
    assert.deepEqual(store.get('agent-a'), expected);
    assert.deepEqual(
      store.history('agent-a').map((row) => row.revision),
      [2, 1],
    );
  } finally {
    db.close();
  }
  assert.deepEqual(await fs.readdir(directory), ['presentation.sqlite']);
});

test('appearance procedures reject hidden executable/runtime fields and flavor remains marked decorative', () => {
  assert.deepEqual(Object.keys(appearanceProcedures), [
    'appearances.get',
    'appearances.list',
    'appearances.set',
    'appearances.history',
  ]);
  assert.equal(
    appearanceProcedures['appearances.set'].safeParse({
      agent_profile_id: 'agent-a',
      expected_revision: 0,
      appearance: {},
      runtime_hash: 'change-runtime',
    }).success,
    false,
  );
  const appearance = appearanceDefinitionSchema.parse({
    flavor: {
      enabled: true,
      lines: [
        { id: 'any', text: 'Any state decoration' },
        { id: 'work', states: ['working'], text: 'Working decoration' },
        { id: 'wait', states: ['waiting_approval'], text: 'Waiting decoration' },
      ],
    },
  });
  assert.deepEqual(
    flavorLinesForState(appearance, 'working').map((line) => line.id),
    ['any', 'work'],
  );
  assert.ok(flavorLinesForState(appearance, 'working').every((line) => line.source === 'flavor'));
  assert.deepEqual(
    flavorLinesForState(
      { ...appearance, flavor: { ...appearance.flavor!, enabled: false } },
      'working',
    ),
    [],
  );
  const selected = flavorLinesForState(appearance, 'working');
  selected[0].text = 'mutation';
  assert.equal(flavorLinesForState(appearance, 'working')[0].text, 'Any state decoration');
});

const member = { id: 'member-a', agent_profile_id: 'agent-a', role: 'builder' };
const team = {
  definition: { id: 'team-a', project_id: 'project-a', task_id: 'task-a', members: [member] },
  status: 'running',
};
const job: PresenceJobSnapshot = {
  id: 'job-a',
  team_id: 'team-a',
  member_id: 'member-a',
  status: 'running',
  depends_on: [],
  session_id: 'session-a',
};
const session = {
  id: 'session-a',
  project_id: 'project-a',
  status: 'running',
  agent_profile: { profile_id: 'agent-a' },
  runtime: {
    last_activity_at: '2026-10-25T00:00:00.000Z',
    waiting_for_approval: false,
    inactivity_warning: false,
    active_tool: false,
  },
};
const live: MemberPresenceInput = { team, member, job, session };

test('presence task keys isolate the same Agent across members, teams and simultaneous jobs', () => {
  const working = deriveMemberPresence(live);
  const another = deriveMemberPresence({
    ...live,
    job: { ...job, id: 'job-b', session_id: 'session-b' },
    session: { ...session, id: 'session-b', runtime: { waiting_for_approval: true } },
  });
  assert.equal(working.state, 'working');
  assert.equal(another.state, 'waiting_approval');
  assert.notEqual(working.task_key, another.task_key);
  assert.equal(working.agent_profile_id, another.agent_profile_id);
  assert.equal(
    deriveMemberPresence({
      ...live,
      job: { ...job, session_id: 'resumed-session' },
      session: { ...session, id: 'resumed-session' },
    }).task_key,
    working.task_key,
  );
  assert.notEqual(presenceTaskKey('a/b', 'c', 'd'), presenceTaskKey('a', 'b/c', 'd'));
  assert.notEqual(presenceTaskKey('team-a', 'member-a', null), working.task_key);
});

test('missing jobs are standby and paused teams do not disguise still-running sessions', () => {
  assert.equal(deriveMemberPresence({ team, member }).state, 'standby');
  assert.equal(
    deriveMemberPresence({ team: { ...team, status: 'draft' }, member }).state,
    'standby',
  );
  assert.equal(
    deriveMemberPresence({ team: { ...team, status: 'paused' }, member }).state,
    'paused',
  );
  assert.equal(
    deriveMemberPresence({ ...live, team: { ...team, status: 'paused' } }).state,
    'working',
  );
  const queued = { ...job, session_id: null, status: 'queued' };
  assert.equal(
    deriveMemberPresence({ team: { ...team, status: 'paused' }, member, job: queued }).state,
    'paused',
  );
  assert.equal(deriveMemberPresence({ team, member, job: queued }).state, 'queued');
  assert.equal(
    deriveMemberPresence({ team, member, job: { ...queued, status: 'starting' } }).state,
    'starting',
  );
  assert.equal(
    deriveMemberPresence({ ...live, session: { ...session, status: 'accepted' } }).state,
    'starting',
  );
});

test('wrong member/project/profile/session bindings and absent live evidence fail closed to unknown', () => {
  for (const input of [
    { ...live, member: { ...member, agent_profile_id: 'other-agent' } },
    { ...live, job: { ...job, team_id: 'other-team' } },
    { ...live, job: { ...job, member_id: 'other-member' } },
    { ...live, session: { ...session, id: 'other-session' } },
    { ...live, session: { ...session, project_id: 'other-project' } },
    { ...live, session: { ...session, agent_profile: { profile_id: 'other-agent' } } },
    { ...live, job: null },
    { ...live, session: null },
    { ...live, job: { ...job, session_id: null }, session: null },
    { ...live, session: { ...session, status: 'future-status' } },
  ])
    assert.equal(deriveMemberPresence(input).state, 'unknown');
});

test('explicit disconnect/unknown/approval override working and cancellation is not prematurely completed', () => {
  assert.equal(
    deriveMemberPresence({ ...live, connection: { connected: false } }).state,
    'disconnected',
  );
  assert.equal(
    deriveMemberPresence({
      ...live,
      session: { ...session, status: 'unknown', result: { stop_reason: 'disconnected' } },
    }).state,
    'disconnected',
  );
  assert.equal(
    deriveMemberPresence({ ...live, job: { ...job, status: 'unknown' } }).state,
    'unknown',
  );
  assert.equal(
    deriveMemberPresence({
      ...live,
      session: { ...session, runtime: { waiting_for_approval: true, inactivity_warning: true } },
    }).state,
    'waiting_approval',
  );
  assert.equal(
    deriveMemberPresence({ ...live, session: { ...session, status: 'cancelling' } }).state,
    'blocked',
  );
  const cancelled = deriveMemberPresence({ ...live, job: { ...job, cancel_requested: true } });
  assert.equal(cancelled.state, 'blocked');
  assert.equal(cancelled.reason, 'cancellation_pending');
  assert.equal(
    deriveMemberPresence({ ...live, job: { ...job, status: 'succeeded' } }).state,
    'unknown',
    'A terminal job cannot hide an active session.',
  );
});

test('dependency snapshots distinguish queued, waiting and blocked without accepting missing or foreign evidence', () => {
  const pending = { ...job, status: 'queued', session_id: null, depends_on: ['dependency'] };
  const dependency = {
    ...job,
    id: 'dependency',
    member_id: 'another-member',
    session_id: null,
    status: 'succeeded',
  };
  const input: MemberPresenceInput = { team, member, job: pending };
  assert.equal(deriveMemberPresence(input).state, 'waiting_dependency');
  assert.equal(
    deriveMemberPresence({
      ...input,
      dependency_jobs: [{ ...dependency, team_id: 'foreign-team' }],
    }).state,
    'waiting_dependency',
  );
  assert.equal(deriveMemberPresence({ ...input, dependency_jobs: [dependency] }).state, 'queued');
  assert.equal(
    deriveMemberPresence({ ...input, dependency_jobs: [{ ...dependency, status: 'running' }] })
      .state,
    'waiting_dependency',
  );
  for (const status of ['failed', 'cancelled', 'unknown'])
    assert.equal(
      deriveMemberPresence({ ...input, dependency_jobs: [{ ...dependency, status }] }).state,
      'blocked',
    );
  assert.equal(
    deriveMemberPresence({ ...input, dependency_jobs: [dependency, dependency] }).state,
    'unknown',
  );
  assert.equal(
    deriveMemberPresence({ ...input, job: { ...pending, depends_on: [pending.id] } }).state,
    'unknown',
  );
  assert.equal(
    deriveMemberPresence({ ...live, job: { ...job, depends_on: ['old-dependency'] } }).state,
    'working',
    'Missing historical dependency snapshots do not stop an already-running session.',
  );
});

test('freshness requires explicit evidence/clock and long active tools or approvals are not inactivity failures', () => {
  const late = '2026-10-25T06:00:00.000Z';
  assert.equal(
    deriveMemberPresence({ ...live, now: late }).state,
    'working',
    'No implicit fixed duration.',
  );
  assert.equal(deriveMemberPresence({ ...live, now: late, stale_after_ms: 60000 }).state, 'stale');
  assert.equal(
    deriveMemberPresence({
      ...live,
      session: { ...session, runtime: { inactivity_warning: true } },
    }).state,
    'stale',
  );
  assert.equal(
    deriveMemberPresence({
      ...live,
      now: late,
      stale_after_ms: 60000,
      session: { ...session, runtime: { ...session.runtime, active_tool: true } },
    }).state,
    'working',
  );
  assert.equal(
    deriveMemberPresence({
      ...live,
      now: late,
      stale_after_ms: 60000,
      session: { ...session, runtime: { ...session.runtime, waiting_for_approval: true } },
    }).state,
    'waiting_approval',
  );
  assert.equal(
    deriveMemberPresence({
      ...live,
      now: late,
      stale_after_ms: 60000,
      connection: { connected: true, observed_at: session.runtime.last_activity_at },
      session: { ...session, runtime: { active_tool: true } },
    }).state,
    'stale',
    'Stale connection observation differs from a long tool execution.',
  );
  assert.equal(deriveMemberPresence({ ...live, now: 'bad-clock' }).state, 'unknown');
  assert.equal(deriveMemberPresence({ ...live, stale_after_ms: 0 }).state, 'unknown');
});

test('session success, process exit, tests and owner team acceptance remain independent facts', () => {
  const success = { ...session, status: 'succeeded', result: { exit_code: 0 } };
  const report = deriveMemberPresence({ ...live, session: success });
  assert.equal(report.state, 'completed');
  assert.equal(report.model_reported_complete, true);
  assert.equal(report.session_exit_code, 0);
  assert.equal(report.test_verification, 'not_inferred');
  assert.equal(report.team_user_acceptance, 'not_recorded');
  const accepted = deriveMemberPresence({
    ...live,
    team: { ...team, status: 'accepted' },
    session: success,
  });
  assert.equal(accepted.team_user_acceptance, 'accepted');
  assert.equal(accepted.test_verification, 'not_inferred');
  const failedAfterMessage = deriveMemberPresence({
    ...live,
    session: {
      ...session,
      status: 'failed',
      result: { exit_code: 1, final_event: { kind: 'turn.finished', status: 'completed' } },
    },
  });
  assert.equal(failedAfterMessage.state, 'failed');
  assert.equal(failedAfterMessage.model_reported_complete, true);
  assert.equal(failedAfterMessage.session_exit_code, 1);
  const history = deriveMemberPresence({
    team,
    member,
    job: { ...job, status: 'succeeded' },
    connection: { connected: false },
  });
  assert.equal(
    history.state,
    'completed',
    'A later node disconnect does not rewrite finished task history.',
  );
  assert.equal(
    history.model_reported_complete,
    null,
    'A job label alone is not the supplied model completion record.',
  );
  assert.equal(
    deriveMemberPresence({ ...live, session: { ...session, status: 'cancelled' } }).state,
    'cancelled',
  );
});

test('presence is deterministic, does not mutate snapshots, and cannot incorporate flavor as execution evidence', () => {
  const frozen = structuredClone(live);
  const freeze = (value: any): any => {
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    }
    return value;
  };
  freeze(frozen);
  const first = deriveMemberPresence(frozen);
  assert.deepEqual(deriveMemberPresence(frozen), first);
  assert.deepEqual(frozen, live);
  assert.equal(first.semantic_action, first.state);
  assert.equal(first.source, 'execution_evidence');
  assert.ok(first.evidence.every((entry) => entry.source !== ('flavor' as any)));
  const irrelevant = {
    ...frozen,
    flavor: { source: 'flavor', text: 'I have finished and tests passed.' },
  };
  assert.deepEqual(deriveMemberPresence(irrelevant), first);
});
