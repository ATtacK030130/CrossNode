import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  buildPlanFromEvents,
  buildPlanStateFromEvents,
  computeTurnSeedPlans,
  foldSessionPlan,
  isNativeChecklistTool,
  isPlanFinished,
  planActiveItems,
  planUnresolvedBlockers,
  reducePlanEvent,
  resolveConversationPlan,
  seedSessionPlanBeforeTurn,
  type Plan,
} from '../packages/contracts/src/plan.ts';
import { evaluateMinimaxPermissionGate } from '../packages/agent-host/src/minimax-runtime.ts';
import { evaluateZcodePermissionGate } from '../packages/agent-host/src/zcode-runtime.ts';
import { prepareDshProfile } from '../packages/agent-host/src/dsh.ts';
import { nativeApprovalBroker } from '../packages/agent-host/src/native-approval.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { deriveNativeRecoveryEffects } from '../packages/coordinator/src/session-recovery.ts';
import { buildSteps } from '../packages/workbench/src/lib-steps.ts';
import { buildPlan } from '../packages/workbench/src/lib-plan.ts';

function claudeUse(
  sequence: number,
  blocks: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
) {
  return {
    sequence,
    kind: 'native.event',
    payload: {
      native: {
        type: 'assistant',
        ...extra,
        message: { id: 'm-' + sequence, role: 'assistant', content: blocks },
      },
    },
  };
}

function claudeResult(
  sequence: number,
  toolUseId: string,
  content: string,
  toolUseResult?: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return {
    sequence,
    kind: 'native.event',
    payload: {
      native: {
        type: 'user',
        ...extra,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: toolUseId, content, ...(extra.is_error ? { is_error: true } : {}) }],
        },
        ...(toolUseResult ? { tool_use_result: toolUseResult } : {}),
      },
    },
  };
}

function agyUpdateSteps(
  sequence: number,
  steps: Array<Record<string, unknown>>,
  options: { updateKind?: 'tool_call' | 'tool_call_update'; status?: string; replay?: boolean; useArgsOnly?: boolean } = {},
) {
  const stepPayload = options.useArgsOnly ? { args: { steps } } : { args: { steps }, rawInput: { steps } };
  return {
    sequence,
    kind: 'native.event',
    payload: {
      native: {
        jsonrpc: '2.0',
        method: 'session/update',
        ...(options.replay ? { crossnode: { provider: 'antigravity', replay: true } } : {}),
        params: {
          sessionId: 'agy-s1',
          update: {
            sessionUpdate: options.updateKind ?? 'tool_call',
            toolCallId: 'call-' + sequence,
            name: 'update_steps',
            title: 'Run update_steps',
            status: options.status ?? 'in_progress',
            ...stepPayload,
          },
        },
      },
    },
  };
}

test('Claude TaskCreate / TaskUpdate / TaskList / TaskGet reduce incrementally, preserve activeForm & blockedBy, handle deletion and rollback, and stay hidden from steps', () => {
  const turn1Events = [
    claudeUse(1, [
      { type: 'tool_use', id: 'c1', name: 'TaskCreate', input: { subject: 'Design schema', activeForm: 'Designing schema' } },
    ]),
    claudeResult(2, 'c1', 'Task #1 created successfully: Design schema', {
      task: { id: '1', subject: 'Design schema', description: '' },
    }),
    claudeUse(3, [
      { type: 'tool_use', id: 'c2', name: 'TaskCreate', input: { subject: 'Wire UI', activeForm: 'Wiring UI' } },
    ]),
    // Fallback regex when tool_use_result is absent
    claudeResult(4, 'c2', 'Task #2 created successfully: Wire UI'),
    claudeUse(5, [
      { type: 'tool_use', id: 'u1', name: 'TaskUpdate', input: { taskId: '2', addBlockedBy: ['1'] } },
    ]),
    claudeResult(6, 'u1', 'Updated task #2', { success: true, taskId: '2', updatedFields: ['blockedBy'] }),
    claudeUse(7, [
      { type: 'tool_use', id: 'u2', name: 'TaskUpdate', input: { taskId: '1', status: 'in_progress' } },
    ]),
    claudeResult(8, 'u2', 'Updated task #1', { success: true, taskId: '1', updatedFields: ['status'] }),
    // Failed TaskUpdate rolls back cleanly
    claudeUse(9, [
      { type: 'tool_use', id: 'u-bad', name: 'TaskUpdate', input: { taskId: '1', status: 'deleted' } },
    ]),
    claudeResult(10, 'u-bad', 'Failed to delete', { success: false, taskId: '1', error: 'locked' }, { is_error: true }),
    // Subagent TaskCreate is ignored
    claudeUse(11, [
      { type: 'tool_use', id: 'c-sub', name: 'TaskCreate', input: { subject: 'Subagent private task' } },
    ], { parent_tool_use_id: 'sub-1' }),
  ];

  const turn1Plan = buildPlan('claude', turn1Events)!;
  assert.equal(turn1Plan.scope, 'session');
  assert.deepEqual(
    turn1Plan.items.map((item) => [item.taskId, item.text, item.activeText, item.status, item.blockedBy]),
    [
      ['1', 'Design schema', 'Designing schema', 'in_progress', undefined],
      ['2', 'Wire UI', 'Wiring UI', 'pending', ['1']],
    ],
  );
  assert.deepEqual(planUnresolvedBlockers(turn1Plan, turn1Plan.items[1]!), ['1']);
  // Checklist calls are hidden from operation steps.
  assert.deepEqual(buildSteps('claude', turn1Events, true), []);

  // Turn 2 updates Task #1 -> completed and Task #2 -> in_progress WITHOUT calling TaskList first.
  const turn2Events = [
    claudeUse(1, [
      { type: 'tool_use', id: 'u3', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } },
    ]),
    claudeResult(2, 'u3', 'Updated task #1', { success: true, taskId: '1', updatedFields: ['status'] }),
    claudeUse(3, [
      { type: 'tool_use', id: 'u4', name: 'TaskUpdate', input: { taskId: '2', status: 'in_progress' } },
    ]),
    claudeResult(4, 'u4', 'Updated task #2', { success: true, taskId: '2', updatedFields: ['status'] }),
    // TaskList sync preserves activeForm from earlier turns
    claudeUse(5, [{ type: 'tool_use', id: 'l1', name: 'TaskList', input: {} }]),
    claudeResult(6, 'l1', '#1 [completed] Design schema\n#2 [in_progress] Wire UI', {
      tasks: [
        { id: '1', subject: 'Design schema', status: 'completed', blockedBy: [] },
        { id: '2', subject: 'Wire UI', status: 'in_progress', blockedBy: ['1'] },
      ],
    }),
  ];

  const turn2Seeded = buildPlan('claude', turn2Events, turn1Plan)!;
  assert.equal(turn2Seeded.scope, 'session');
  assert.deepEqual(
    turn2Seeded.items.map((item) => [item.taskId, item.text, item.activeText, item.status]),
    [
      ['1', 'Design schema', 'Designing schema', 'completed'],
      ['2', 'Wire UI', 'Wiring UI', 'in_progress'],
    ],
  );
  // Task #1 is completed, so Task #2 has no unresolved blockers.
  assert.deepEqual(planUnresolvedBlockers(turn2Seeded, turn2Seeded.items[1]!), []);

  // Turn 3 deletes both tasks -> clearedSession = true, plan = null.
  const turn3Events = [
    claudeUse(1, [{ type: 'tool_use', id: 'd1', name: 'TaskUpdate', input: { taskId: '1', status: 'deleted' } }]),
    claudeResult(2, 'd1', 'Deleted #1', { success: true, taskId: '1' }),
    claudeUse(3, [{ type: 'tool_use', id: 'd2', name: 'TaskUpdate', input: { taskId: '2', status: 'deleted' } }]),
    claudeResult(4, 'd2', 'Deleted #2', { success: true, taskId: '2' }),
  ];
  const turn3State = buildPlanStateFromEvents('claude', turn3Events, turn2Seeded);
  assert.equal(turn3State.plan, null);
  assert.equal(turn3State.clearedSession, true);
});

test('AssistantOutputStore retains incremental TaskUpdate mutations across turns so foldSessionPlan resolves full items', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  const store = new AssistantOutputStore(db);
  const addSession = db.prepare('INSERT INTO agent_sessions VALUES(?,?)');
  const emit = db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)');

  addSession.run('turn-1', 'claude');
  for (const e of [
    claudeUse(1, [{ type: 'tool_use', id: 'c1', name: 'TaskCreate', input: { subject: 'Alpha', activeForm: 'Doing Alpha' } }]),
    claudeResult(2, 'c1', 'Task #1 created successfully: Alpha', { task: { id: '1', subject: 'Alpha' } }),
    claudeUse(3, [{ type: 'tool_use', id: 'c2', name: 'TaskCreate', input: { subject: 'Beta', activeForm: 'Doing Beta' } }]),
    claudeResult(4, 'c2', 'Task #2 created successfully: Beta', { task: { id: '2', subject: 'Beta' } }),
  ]) {
    emit.run('turn-1', e.kind, JSON.stringify(e.payload));
  }

  addSession.run('turn-2', 'claude');
  for (const e of [
    claudeUse(1, [{ type: 'tool_use', id: 'u2', name: 'TaskUpdate', input: { taskId: '2', status: 'completed' } }]),
    claudeResult(2, 'u2', 'Updated task #2', { success: true, taskId: '2' }),
  ]) {
    emit.run('turn-2', e.kind, JSON.stringify(e.payload));
  }

  const out1 = store.read('turn-1', 'succeeded', '');
  const out2 = store.read('turn-2', 'succeeded', '');
  assert.equal(out1.plan?.scope, 'session');
  assert.equal(out2.plan?.scope, 'session');
  assert.equal(out2.plan?.mutations?.length, 1);

  const folded = foldSessionPlan(out1.plan!, out2.plan!)!;
  assert.deepEqual(
    folded.items.map((item) => [item.taskId, item.text, item.activeText, item.status]),
    [
      ['1', 'Alpha', 'Doing Alpha', 'pending'],
      ['2', 'Beta', 'Doing Beta', 'completed'],
    ],
  );
});

test('Antigravity update_steps supports all 5 statuses, parallel in_progress, hides from steps, ignores replay, and stays read-only in recovery', () => {
  const events = [
    // Replayed historical update must be ignored
    agyUpdateSteps(1, [{ title: 'Stale replayed step', status: 'pending' }], { replay: true }),
    agyUpdateSteps(2, [
      { title: 'Inspect contracts', status: 'done' },
      { title: 'Edit backend', status: 'in_progress' },
      { title: 'Edit frontend', status: 'in_progress' },
      { title: 'Skip migration', status: 'skipped' },
      { title: 'Run smoke test', status: 'failed' },
    ]),
    agyUpdateSteps(3, [
      { title: 'Inspect contracts', status: 'done' },
      { title: 'Edit backend', status: 'done' },
      { title: 'Edit frontend', status: 'done' },
      { title: 'Skip migration', status: 'skipped' },
      { title: 'Run smoke test', status: 'failed' },
    ], { updateKind: 'tool_call_update', status: 'completed', useArgsOnly: true }),
  ];

  const plan = buildPlanFromEvents('antigravity', events)!;
  assert.equal(plan.sequence, 2);
  assert.deepEqual(
    plan.items.map((item) => [item.text, item.status]),
    [
      ['Inspect contracts', 'completed'],
      ['Edit backend', 'completed'],
      ['Edit frontend', 'completed'],
      ['Skip migration', 'skipped'],
      ['Run smoke test', 'failed'],
    ],
  );
  assert.equal(isPlanFinished(plan), false, 'failed item keeps plan unfinished');

  // Parallel in_progress detection
  const livePlan = buildPlanFromEvents('antigravity', events.slice(0, 2))!;
  assert.equal(planActiveItems(livePlan).length, 2);

  // All completed + skipped counts as finished
  const settledPlan = buildPlanFromEvents('antigravity', [
    agyUpdateSteps(4, [
      { title: 'A', status: 'done' },
      { title: 'B', status: 'skipped' },
    ]),
  ])!;
  assert.equal(isPlanFinished(settledPlan), true);

  // Hidden from steps
  assert.deepEqual(buildSteps('antigravity', events, true), []);

  // Treated as read-only (never causes native_effects = 'unconfirmed' if interrupted mid-call)
  const recovery = deriveNativeRecoveryEffects('antigravity', [events[1]!.payload]);
  assert.equal(recovery, 'read_only');

  // Bidirectional safety: mutating Antigravity native tool still marks unconfirmed
  const mutatingRecovery = deriveNativeRecoveryEffects('antigravity', [
    {
      native: {
        method: 'session/update',
        params: {
          sessionId: 'agy-s1',
          update: { sessionUpdate: 'tool_call', toolCallId: 'cmd-1', name: 'run_command', status: 'in_progress' },
        },
      },
    },
  ]);
  assert.equal(mutatingRecovery, 'unconfirmed');
});

test('resolveConversationPlan enforces session vs turn lifecycle, context_reset, and Swarm dispatch continuity', () => {
  const sessionUnfinished: Plan = {
    id: 'plan:1',
    sequence: 1,
    scope: 'session',
    items: [
      { key: 'task:1', taskId: '1', text: 'Alpha', status: 'completed' },
      { key: 'task:2', taskId: '2', text: 'Beta', status: 'pending' },
    ],
  };
  const sessionDoneMutation: Plan = {
    id: 'plan:2',
    sequence: 2,
    scope: 'session',
    items: [],
    mutations: [{ op: 'update', taskId: '2', status: 'completed' }],
  };

  // 1. Unfinished Claude session tasks persist across an unrelated Turn 2.
  const acrossUnrelated = resolveConversationPlan(
    [
      { id: 't1', sessionId: 's1', plan: sessionUnfinished },
      { id: 't2', sessionId: 's2', plan: null },
    ],
    { active: false },
  );
  assert.ok(acrossUnrelated);
  assert.equal(acrossUnrelated.plan.items.length, 2);
  assert.equal(acrossUnrelated.live, false);

  // 2. Turn 2 completes #2 -> still shown (collapsed) on the finishing turn.
  const finishedOnLatest = resolveConversationPlan(
    [
      { id: 't1', sessionId: 's1', plan: sessionUnfinished },
      { id: 't2', sessionId: 's2', plan: sessionDoneMutation },
    ],
    { active: false },
  );
  assert.ok(finishedOnLatest);
  assert.equal(isPlanFinished(finishedOnLatest.plan), true);

  // 3. Turn 3 starts without touching tasks -> already-finished session list steps aside.
  const steppedAside = resolveConversationPlan(
    [
      { id: 't1', sessionId: 's1', plan: sessionUnfinished },
      { id: 't2', sessionId: 's2', plan: sessionDoneMutation },
      { id: 't3', sessionId: 's3', plan: null },
    ],
    { active: true },
  );
  assert.equal(steppedAside, null);

  // 4. context_reset clears unfinished session tasks.
  const afterReset = resolveConversationPlan(
    [
      { id: 't1', sessionId: 's1', plan: sessionUnfinished },
      { id: 't2', sessionId: 's2', contextReset: true, plan: null },
    ],
    { active: false },
  );
  assert.equal(afterReset, null);

  // 5. Turn-scoped checklist (Antigravity / Codex / TodoWrite) stays on latest turn, steps aside on next turn.
  const turnPlan: Plan = {
    id: 'plan:1',
    sequence: 1,
    items: [{ key: 'Step A', text: 'Step A', status: 'completed' }],
  };
  const onLatest = resolveConversationPlan([{ id: 't1', sessionId: 's1', plan: turnPlan }], { active: false });
  assert.ok(onLatest);
  const nextTurn = resolveConversationPlan(
    [
      { id: 't1', sessionId: 's1', plan: turnPlan },
      { id: 't2', sessionId: 's2', plan: null },
    ],
    { active: true },
  );
  assert.equal(nextTurn, null);

  // 6. Swarm dispatch plan continuity remains live while same Swarm is active.
  const swarmCont = resolveConversationPlan(
    [
      { id: 't1', sessionId: 's1', plan: turnPlan, swarmId: 'sw-1', swarmPhase: 'dispatch' },
      { id: 't2', sessionId: 's2', plan: null, swarmId: 'sw-1', swarmPhase: 'report' },
    ],
    { active: false, swarmLive: true, activeSwarmId: 'sw-1' },
  );
  assert.ok(swarmCont);
  assert.equal(swarmCont.live, true);

  // 7. seedSessionPlanBeforeTurn carries seed across pagination and resets on contextReset.
  const seed = seedSessionPlanBeforeTurn(
    [
      { id: 't2', sessionId: 's2', plan: null },
      { id: 't3', sessionId: 's3', plan: null },
    ],
    1,
    sessionUnfinished,
  );
  assert.equal(seed?.items.length, 2);
});

test('P0-1 regression: delta-only TaskUpdate turn without seedPlan never false-clears session and computeTurnSeedPlans seeds every turn', () => {
  const turn1Plan: Plan = {
    id: 'plan:1',
    sequence: 1,
    scope: 'session',
    items: [
      { key: 'task:1', taskId: '1', text: 'Alpha', status: 'pending' },
      { key: 'task:2', taskId: '2', text: 'Beta', status: 'pending' },
    ],
  };
  const turn2Events = [
    claudeUse(1, [{ type: 'tool_use', id: 'u1', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } }]),
    claudeResult(2, 'u1', 'Updated task #1', { success: true, taskId: '1' }),
  ];

  // Without seedPlan, a delta-only TaskUpdate must NOT return clearedSession: true.
  const unseeded = buildPlanStateFromEvents('claude', turn2Events, null);
  assert.equal(unseeded.plan, null);
  assert.equal(unseeded.clearedSession, false);

  // Explicit empty TaskList sync without seedPlan DOES signal clearedSession: true.
  const emptyListEvents = [
    claudeUse(1, [{ type: 'tool_use', id: 'l-empty', name: 'TaskList', input: {} }]),
    claudeResult(2, 'l-empty', 'No tasks found', { tasks: [] }),
  ];
  assert.equal(buildPlanStateFromEvents('claude', emptyListEvents, null).clearedSession, true);

  // computeTurnSeedPlans computes per-turn seeds in O(N) so Turn 2 and Turn 3 both get accurate seeds.
  const turn2DeltaPlan: Plan = {
    id: 'plan:2',
    sequence: 1,
    scope: 'session',
    items: [],
    mutations: [{ op: 'update', taskId: '1', status: 'completed' }],
  };
  const turns = [
    { id: 't1', sessionId: 's1', plan: turn1Plan },
    { id: 't2', sessionId: 's2', plan: turn2DeltaPlan },
    { id: 't3', sessionId: 's3', plan: null },
  ];
  const seeds = computeTurnSeedPlans(turns);
  assert.equal(seeds[0], null);
  assert.deepEqual(seeds[1]?.items.map((i) => [i.taskId, i.status]), [['1', 'pending'], ['2', 'pending']]);
  assert.deepEqual(seeds[2]?.items.map((i) => [i.taskId, i.status]), [['1', 'completed'], ['2', 'pending']]);

  // Seeded Turn 2 produces full resolved list; Turn 3 keeps unfinished session list visible.
  const seededTurn2 = buildPlanStateFromEvents('claude', turn2Events, seeds[1]);
  assert.equal(seededTurn2.clearedSession, false);
  assert.deepEqual(seededTurn2.plan?.items.map((i) => [i.taskId, i.status]), [['1', 'completed'], ['2', 'pending']]);

  const resolved = resolveConversationPlan(turns, { active: false });
  assert.ok(resolved);
  assert.equal(resolved.sessionId, 's2');
  assert.deepEqual(resolved.plan.items.map((i) => [i.taskId, i.status]), [['1', 'completed'], ['2', 'pending']]);
});

test('P1-2/P1-3/P1-4/P2-1 reducer edge cases: parallel TaskUpdate rollback, checkpoint rehydration, in-flight TaskCreate folding, and TaskGet mutation', (t) => {
  // 1. Parallel 4 TaskUpdates where u1 and u3 fail -> mutationIndex shifts keep only u2 and u4.
  const seedState = [
    claudeUse(1, [
      { type: 'tool_use', id: 'c1', name: 'TaskCreate', input: { subject: 'T1' } },
      { type: 'tool_use', id: 'c2', name: 'TaskCreate', input: { subject: 'T2' } },
      { type: 'tool_use', id: 'c3', name: 'TaskCreate', input: { subject: 'T3' } },
      { type: 'tool_use', id: 'c4', name: 'TaskCreate', input: { subject: 'T4' } },
    ]),
    claudeResult(2, 'c1', 'Task #1 created', { task: { id: '1', subject: 'T1' } }),
    claudeResult(3, 'c2', 'Task #2 created', { task: { id: '2', subject: 'T2' } }),
    claudeResult(4, 'c3', 'Task #3 created', { task: { id: '3', subject: 'T3' } }),
    claudeResult(5, 'c4', 'Task #4 created', { task: { id: '4', subject: 'T4' } }),
  ].reduce((st, ev) => reducePlanEvent(st, 'claude', ev.sequence, ev.payload.native), undefined as any);

  const parallelTurnEvents = [
    claudeUse(10, [
      { type: 'tool_use', id: 'u1', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } },
      { type: 'tool_use', id: 'u2', name: 'TaskUpdate', input: { taskId: '2', status: 'completed' } },
      { type: 'tool_use', id: 'u3', name: 'TaskUpdate', input: { taskId: '3', status: 'deleted' } },
      { type: 'tool_use', id: 'u4', name: 'TaskUpdate', input: { taskId: '4', status: 'in_progress', blockedBy: ['1'] } },
    ]),
    claudeResult(11, 'u1', 'Err u1', { success: false }, { is_error: true }),
    claudeResult(12, 'u2', 'Ok u2', { success: true }),
    claudeResult(13, 'u3', 'Err u3', { success: false }, { is_error: true }),
    claudeResult(14, 'u4', 'Ok u4', { success: true }),
  ];
  let parallelState = { plan: { ...seedState.plan, mutations: [] } };
  for (const ev of parallelTurnEvents) {
    parallelState = reducePlanEvent(parallelState, 'claude', ev.sequence, ev.payload.native) as any;
  }
  assert.deepEqual(
    parallelState.plan.items.map((i: any) => [i.taskId, i.status, i.blockedBy]),
    [
      ['1', 'pending', undefined],
      ['2', 'completed', undefined],
      ['3', 'pending', undefined],
      ['4', 'in_progress', ['1']],
    ],
  );
  // Only u2 and u4 remain in mutations; failed u1 and u3 were cleanly removed without deleting u4.
  assert.deepEqual(
    parallelState.plan.mutations.map((m: any) => [m.op, m.taskId, m.status]),
    [
      ['update', '2', 'completed'],
      ['update', '4', 'in_progress'],
    ],
  );

  // 2. AssistantOutputStore persists pendingUpdates across DB rehydration and rolls back failed TaskUpdate.
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('c-rehydrate', 'claude');
  const emit = db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)');
  for (const e of [
    claudeUse(1, [{ type: 'tool_use', id: 'c1', name: 'TaskCreate', input: { subject: 'Keep me' } }]),
    claudeResult(2, 'c1', 'Task #1 created', { task: { id: '1', subject: 'Keep me' } }),
    claudeUse(3, [{ type: 'tool_use', id: 'u-fail', name: 'TaskUpdate', input: { taskId: '1', status: 'deleted' } }]),
  ]) {
    emit.run('c-rehydrate', e.kind, JSON.stringify(e.payload));
  }
  // Persist checkpoint mid-flight before tool_result arrives.
  const store1 = new AssistantOutputStore(db);
  const mid = store1.read('c-rehydrate', 'running', '');
  assert.equal(mid.plan?.items.length, 0);

  // Now feed failed tool_result into a brand-new AssistantOutputStore instance (cold rehydration from SQLite).
  const failRes = claudeResult(4, 'u-fail', 'Permission error', { success: false }, { is_error: true });
  emit.run('c-rehydrate', failRes.kind, JSON.stringify(failRes.payload));
  const store2 = new AssistantOutputStore(db);
  const afterRollback = store2.read('c-rehydrate', 'running', '');
  assert.deepEqual(afterRollback.plan?.items.map((i) => [i.taskId, i.text, i.status]), [['1', 'Keep me', 'pending']]);

  // 3. In-flight TaskCreate (pending:* only, no mutations yet) preserves Turn 1 items during foldSessionPlan.
  const turn1Base: Plan = {
    id: 'plan:1',
    sequence: 1,
    scope: 'session',
    items: [{ key: 'task:1', taskId: '1', text: 'Existing task', status: 'pending' }],
  };
  const turn2InFlight: Plan = {
    id: 'plan:10',
    sequence: 10,
    scope: 'session',
    items: [{ key: 'pending:call-new', text: 'Brand new task', status: 'pending' }],
  };
  const foldedInFlight = foldSessionPlan(turn1Base, turn2InFlight)!;
  assert.deepEqual(foldedInFlight.items.map((i) => i.text), ['Existing task', 'Brand new task']);

  // 4. TaskGet as the first call in a turn records a mutation and folds onto Turn 1.
  const turnGetEvents = [
    claudeUse(1, [{ type: 'tool_use', id: 'g1', name: 'TaskGet', input: { taskId: '1' } }]),
    claudeResult(2, 'g1', 'Task #1: Renamed via get', {
      task: { id: '1', subject: 'Renamed via get', status: 'completed', blockedBy: [] },
    }),
  ];
  let getState = undefined as any;
  for (const ev of turnGetEvents) {
    getState = reducePlanEvent(getState, 'claude', ev.sequence, ev.payload.native);
  }
  assert.equal(getState.plan?.mutations?.length, 1);
  const foldedGet = foldSessionPlan(turn1Base, getState.plan)!;
  assert.deepEqual(foldedGet.items.map((i) => [i.taskId, i.text, i.status]), [['1', 'Renamed via get', 'completed']]);
});

test('P1-1 & P1-5 end-to-end Conversations.messages pagination, carried_session_plan, >64 turns readPlan cache, context_reset, and cross-provider reset', async (t) => {
  const db = new DatabaseSync(':memory:');
  const sessions = new Sessions(db, new Nodes(db));
  const profiles = new AgentProfiles(db);
  profiles.create({ id: 'p-claude', name: 'Claude', provider: 'claude', node_id: 'local', executable: process.execPath });
  const chat = new Conversations(db, sessions, profiles, {
    assertProject() {},
    host() { throw Error('No Host access expected'); },
    async validate() {},
    async issueGrant() { throw Error('No execution expected'); },
    async abandonGrant() {},
    launch() { throw Error('No execution expected'); },
  } as any);
  chat.create({ id: 'chat', project_id: 'p', agent_profile_id: 'p-claude', expected_profile_revision: 1 });
  t.after(async () => { await sessions.close(); db.close(); });

  const now = '2026-12-26T00:00:00.000Z';
  const seedTurn = (id: string, provider = 'claude', contextReset = false) => {
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,context_reset,created_at,updated_at)
      VALUES(?,'chat',?,'fixture',?,'ok','succeeded',?,?,?)`).run(id, id, 'q-' + id, Number(contextReset), now, now);
    db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at)
      VALUES(?,'p','local','g',?,?,'fixture','{}','succeeded',?,'{}',?,?)`).run(id, provider, id, 'nat-' + id, now, now);
  };
  const emit = db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)');

  // Turn 0 creates #1 Alpha and #2 Beta
  seedTurn('turn-0');
  for (const e of [
    claudeUse(1, [{ type: 'tool_use', id: 'c1', name: 'TaskCreate', input: { subject: 'Alpha', activeForm: 'Doing Alpha' } }]),
    claudeResult(2, 'c1', 'Task #1 created', { task: { id: '1', subject: 'Alpha' } }),
    claudeUse(3, [{ type: 'tool_use', id: 'c2', name: 'TaskCreate', input: { subject: 'Beta', activeForm: 'Doing Beta' } }]),
    claudeResult(4, 'c2', 'Task #2 created', { task: { id: '2', subject: 'Beta' } }),
  ]) {
    emit.run('turn-0', e.kind, JSON.stringify(e.payload), now);
  }

  // Turns 1..67 are plain Q&A (> 64 turns to exercise lightweight planCache without thrashing memCache)
  for (let i = 1; i <= 67; i++) {
    seedTurn('turn-' + i);
  }

  // Turn 68 updates #1 -> completed (delta only, no TaskList)
  seedTurn('turn-68');
  for (const e of [
    claudeUse(1, [{ type: 'tool_use', id: 'u1', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } }]),
    claudeResult(2, 'u1', 'Updated #1', { success: true, taskId: '1' }),
  ]) {
    emit.run('turn-68', e.kind, JSON.stringify(e.payload), now);
  }

  // Turn 69 is plain Q&A
  seedTurn('turn-69');

  // 1. Paginated tail (limit: 2) resolves Turn 68 full items AND carries seed into Turn 68.
  const tail2 = chat.messages({ conversation_id: 'chat', limit: 2 }, { includeChanges: false });
  assert.equal(tail2.length, 2);
  assert.deepEqual(
    tail2[0]!.carried_session_plan?.items.map((i) => [i.taskId, i.status]),
    [['1', 'pending'], ['2', 'pending']],
  );
  assert.deepEqual(
    tail2[0]!.assistant_output?.plan?.items.map((i) => [i.taskId, i.text, i.activeText, i.status]),
    [
      ['1', 'Alpha', 'Doing Alpha', 'completed'],
      ['2', 'Beta', 'Doing Beta', 'pending'],
    ],
  );

  // 2. Single-turn turn_id lookup resolves Turn 68 cleanly.
  const single = chat.messages({ conversation_id: 'chat', turn_id: 'turn-68' }, { includeChanges: false });
  assert.deepEqual(
    single[0]!.assistant_output?.plan?.items.map((i) => [i.taskId, i.status]),
    [['1', 'completed'], ['2', 'pending']],
  );

  // 3. limit: 1 on Turn 69 carries the updated [completed, pending] session plan.
  const tail1 = chat.messages({ conversation_id: 'chat', limit: 1 }, { includeChanges: false });
  assert.equal(tail1[0]!.id, 'turn-69');
  assert.deepEqual(
    tail1[0]!.carried_session_plan?.items.map((i) => [i.taskId, i.status]),
    [['1', 'completed'], ['2', 'pending']],
  );

  // 4. Subsequent tail reads use lightweight planCache without thrashing memCache (>64 turns).
  const store = (chat as any).assistantOutputs as AssistantOutputStore;
  const memBefore = (store as any).memCache.size;
  const planCacheSize = (store as any).planCache.size;
  assert.ok(planCacheSize >= 68, `expected planCache to retain all 68+ turns, got ${planCacheSize}`);
  chat.messages({ conversation_id: 'chat', limit: 1 }, { includeChanges: false });
  assert.ok((store as any).memCache.size <= 64);
  assert.equal((store as any).memCache.size, memBefore);

  // 5. Mid-conversation switch to Antigravity update_steps resets Claude sessionPlan consistently before sliceStart.
  seedTurn('turn-70', 'antigravity');
  const agyEv = agyUpdateSteps(1, [{ title: 'Agy step', status: 'done' }]);
  emit.run('turn-70', agyEv.kind, JSON.stringify(agyEv.payload), now);
  seedTurn('turn-71', 'claude');
  const afterAgy = chat.messages({ conversation_id: 'chat', limit: 1 }, { includeChanges: false });
  assert.equal(afterAgy[0]!.carried_session_plan, undefined);

  // 6. context_reset clears carried_session_plan even across pagination boundaries.
  seedTurn('turn-72', 'claude');
  for (const e of [
    claudeUse(1, [{ type: 'tool_use', id: 'c9', name: 'TaskCreate', input: { subject: 'Pre-reset' } }]),
    claudeResult(2, 'c9', 'Task #9 created', { task: { id: '9', subject: 'Pre-reset' } }),
  ]) {
    emit.run('turn-72', e.kind, JSON.stringify(e.payload), now);
  }
  seedTurn('turn-73', 'claude', true);
  seedTurn('turn-74', 'claude');
  const afterReset = chat.messages({ conversation_id: 'chat', limit: 1 }, { includeChanges: false });
  assert.equal(afterReset[0]!.carried_session_plan, undefined);
});

test('MiniMax todowrite reduces session plan with cancelled->skipped, nameless tool_call_update, replay/subagent isolation, and step/recovery/gate handling', async () => {
  const mkUpdate = (seq: number, update: Record<string, unknown>, replay = false) => ({
    sequence: seq,
    kind: 'native.event',
    payload: {
      native: {
        method: 'session/update',
        params: { sessionId: 'mm-s1', update },
        crossnode: { provider: 'minimax', replay },
      },
    },
  });

  // 1. Turn 1: tool_call announces todowrite without full rawInput, then nameless tool_call_update carries todos.
  const turn1Events = [
    mkUpdate(1, { sessionUpdate: 'tool_call', toolCallId: 'id:1', name: 'todowrite', title: 'todowrite', status: 'in_progress' }),
    mkUpdate(2, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'id:1',
      status: 'completed',
      rawInput: {
        todos: [
          { content: 'Audit modules', status: 'completed', priority: 'high' },
          { content: 'Obsolete branch', status: 'cancelled', priority: 'low' },
          { content: 'Run verification', status: 'in_progress', priority: 'medium' },
        ],
      },
      rawOutput: { total: 3, active: 1, completed: 1, cancelled: 1 },
    }),
    // Subagent and replay frames must not overwrite main checklist.
    mkUpdate(3, {
      sessionUpdate: 'tool_call',
      toolCallId: 'id:sub',
      name: 'todowrite',
      source: 'subagent',
      rawInput: { todos: [{ content: 'Subagent secret', status: 'pending' }] },
    }),
    mkUpdate(
      4,
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'id:rep',
        name: 'todowrite',
        rawInput: { todos: [{ content: 'Replayed', status: 'pending' }] },
      },
      true,
    ),
  ];

  const t1 = buildPlanStateFromEvents('minimax', turn1Events);
  assert.equal(t1.clearedSession, false);
  assert.equal(t1.plan?.scope, 'session');
  assert.deepEqual(
    t1.plan?.items.map((item) => [item.text, item.status]),
    [
      ['Audit modules', 'completed'],
      ['Obsolete branch', 'skipped'],
      ['Run verification', 'in_progress'],
    ],
  );

  // 2. todowrite is hidden from folded steps and treated as read-only for recovery.
  const steps = buildSteps(
    'minimax',
    turn1Events.map((e) => ({ sequence: e.sequence, kind: e.kind, payload: e.payload })),
    true,
  );
  assert.equal(steps.length, 0);
  assert.equal(
    deriveNativeRecoveryEffects('minimax', [
      turn1Events[0]!.payload, // open todowrite without completion is still read_only
    ]),
    'read_only',
  );

  // 3. Turn 2: empty todos clears the carried session checklist.
  const turn2Events = [
    mkUpdate(1, {
      sessionUpdate: 'tool_call',
      toolCallId: 'id:2',
      name: 'todowrite',
      rawInput: { todos: [] },
    }),
  ];
  const t2 = buildPlanStateFromEvents('minimax', turn2Events, t1.plan);
  assert.equal(t2.plan, null);
  assert.equal(t2.clearedSession, true);

  // 4. Bidirectional permission gate + nativeApprovalBroker: todowrite allowed, bash/Edit denied in read_only.
  assert.deepEqual(
    evaluateMinimaxPermissionGate({ toolName: 'todowrite', isBridge: false, activePermission: 'read_only' }),
    { action: 'allow', reason: 'CHECKLIST_TOOL' },
  );
  assert.deepEqual(
    evaluateMinimaxPermissionGate({
      toolName: 'TodoWrite',
      isBridge: false,
      activePermission: 'ask',
      swarm: {
        role: 'worker',
        depth: 1,
        unattended: true,
        worktree_jailed_writes: false,
      },
    }),
    { action: 'allow', reason: 'CHECKLIST_TOOL' },
  );
  assert.equal(
    evaluateMinimaxPermissionGate({ toolName: 'bash', isBridge: false, activePermission: 'read_only' }).action,
    'deny',
  );
  const broker = nativeApprovalBroker(
    { call: async () => { throw new Error('must not contact bridge for checklist tool'); } } as any,
    'minimax',
    'local',
    new AbortController().signal,
  );
  const approved = await broker({ request_id: 'r1', tool_name: 'todowrite', input: { todos: [] } });
  assert.equal(approved.behavior, 'allow');
});

test('ZCode TodoWrite/TodoRead reduces session plan, ignores subagent/failed calls, hides steps, and respects disableTools in gate', () => {
  const mkZcode = (seq: number, update: Record<string, unknown>) => ({
    sequence: seq,
    kind: 'native.event',
    payload: {
      native: {
        method: 'session/update',
        params: { sessionId: 'zc-s1', update },
        crossnode: { provider: 'zcode', replay: false },
      },
    },
  });

  const events = [
    mkZcode(1, {
      sessionUpdate: 'tool_call',
      status: 'pending',
      toolCallId: 'zc-1',
      name: 'TodoWrite',
      title: 'TodoWrite',
      rawInput: {
        todos: [
          { id: 't1', content: 'Inspect adapter', activeForm: 'Inspecting adapter', status: 'in_progress' },
          { id: 't2', content: 'Add tests', status: 'pending' },
        ],
      },
    }),
    mkZcode(2, {
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      toolCallId: 'zc-1',
      name: 'TodoWrite',
      title: 'TodoWrite',
      rawOutput: 'ok',
    }),
    // Failed TodoWrite must not clobber existing plan.
    mkZcode(3, {
      sessionUpdate: 'tool_call_update',
      status: 'failed',
      toolCallId: 'zc-bad',
      name: 'TodoWrite',
      rawInput: { todos: [] },
    }),
    // Subagent TodoWrite must be ignored.
    mkZcode(4, {
      sessionUpdate: 'tool_call',
      status: 'pending',
      toolCallId: 'zc-sub',
      name: 'TodoWrite',
      parentToolCallId: 'parent-1',
      rawInput: { todos: [{ content: 'Child task', status: 'pending' }] },
    }),
  ];

  const built = buildPlanStateFromEvents('zcode', events);
  assert.equal(built.plan?.scope, 'session');
  assert.deepEqual(
    built.plan?.items.map((item) => [item.taskId, item.text, item.activeText, item.status]),
    [
      ['t1', 'Inspect adapter', 'Inspecting adapter', 'in_progress'],
      ['t2', 'Add tests', undefined, 'pending'],
    ],
  );

  // TodoRead completed result with JSON todos also syncs cleanly.
  const readBuilt = buildPlanStateFromEvents('zcode', [
    mkZcode(1, {
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      toolCallId: 'zc-read',
      name: 'TodoRead',
      title: 'TodoRead',
      rawOutput: JSON.stringify({
        todos: [
          { id: 't1', content: 'Inspect adapter', status: 'completed' },
          { id: 't2', content: 'Add tests', status: 'in_progress' },
        ],
      }),
    }),
  ]);
  assert.deepEqual(
    readBuilt.plan?.items.map((item) => [item.taskId, item.status]),
    [
      ['t1', 'completed'],
      ['t2', 'in_progress'],
    ],
  );

  // Hidden from steps + read_only in recovery.
  assert.equal(buildSteps('zcode', events, true).length, 0);
  assert.equal(deriveNativeRecoveryEffects('zcode', [events[0]!.payload]), 'read_only');

  // Bidirectional gate: TodoWrite/TodoRead allowed in read_only, denied when disableTools=true, Write denied in read_only.
  assert.deepEqual(
    evaluateZcodePermissionGate({ toolName: 'TodoWrite', isBridge: false, activePermission: 'read_only' }),
    { action: 'allow', reason: 'CHECKLIST_TOOL' },
  );
  assert.deepEqual(
    evaluateZcodePermissionGate({ toolName: 'TodoRead', isBridge: false, activePermission: 'read_only' }),
    { action: 'allow', reason: 'CHECKLIST_TOOL' },
  );
  assert.equal(
    evaluateZcodePermissionGate({
      toolName: 'TodoWrite',
      isBridge: false,
      activePermission: 'read_only',
      disableTools: true,
    }).action,
    'deny',
  );
  assert.equal(
    evaluateZcodePermissionGate({ toolName: 'Write', isBridge: false, activePermission: 'read_only' }).action,
    'deny',
  );
});

test('DSH todo/write reduces turn-scoped plan, hides todo_write steps, marks read_only recovery, and prepares tool-todo plugin only when available', async (t) => {
  const mkDsh = (seq: number, event: Record<string, unknown>) => ({
    sequence: seq,
    kind: 'native.event',
    payload: {
      native: {
        method: 'session.event',
        params: { sessionId: 'dsh-s1', event },
      },
    },
  });

  const events = [
    mkDsh(1, {
      type: 'tool/call',
      data: {
        callId: 'c1',
        name: 'todo_write',
        arguments: JSON.stringify({
          todos: [
            { content: 'Check DSH schema', status: 'in_progress' },
            { content: 'Update docs', status: 'pending' },
          ],
        }),
      },
    }),
    mkDsh(2, {
      type: 'todo/write',
      data: {
        todos: [
          { content: 'Check DSH schema', status: 'in_progress' },
          { content: 'Update docs', status: 'pending' },
        ],
      },
    }),
    mkDsh(3, {
      type: 'tool/result',
      data: { message: { toolCallId: 'c1', content: 'Updated todo list', isError: false } },
    }),
    mkDsh(4, {
      type: 'assistant/message',
      data: {
        message: {
          content: [{ type: 'tool_use', id: 'c1', name: 'todo_write', input: { todos: [] } }],
        },
      },
    }),
  ];

  const built = buildPlanStateFromEvents('dsh', events);
  assert.equal(built.plan?.scope, 'turn');
  assert.deepEqual(
    built.plan?.items.map((item) => [item.text, item.status]),
    [
      ['Check DSH schema', 'in_progress'],
      ['Update docs', 'pending'],
    ],
  );
  // Empty todo/write clears turn plan.
  const cleared = buildPlanStateFromEvents('dsh', [
    ...events,
    mkDsh(5, { type: 'todo/write', data: { todos: [] } }),
  ]);
  assert.equal(cleared.plan, null);
  assert.equal(cleared.clearedSession, false);

  // todo_write is hidden from folded DSH steps and read-only for recovery.
  assert.equal(buildSteps('dsh', events, true).length, 0);
  assert.equal(deriveNativeRecoveryEffects('dsh', [events[0]!.payload]), 'read_only');

  // Verify Pi remains honestly unsupported (no fabricated checklist tool).
  assert.equal(isNativeChecklistTool('pi', 'todowrite'), false);
  assert.equal(isNativeChecklistTool('pi', 'TodoWrite'), false);
  assert.equal(isNativeChecklistTool('pi', 'todo_write'), false);

  // prepareDshProfile mounts tool-todo when resolved and omits it when unavailable.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dsh-todo-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const mcpPath = path.join(root, 'mcp.json');
  await fs.writeFile(
    mcpPath,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['-e', ''],
          env: { CROSSNODE_BRIDGE_CONFIG: path.join(root, 'bridge.json') },
        },
      },
    }),
  );
  const homeWithTodo = path.join(root, 'home-with');
  const fakeTodoEntry = path.join(root, 'dsh-tool-todo.mjs');
  await fs.writeFile(fakeTodoEntry, 'export default {};\n');
  const withTodo = await prepareDshProfile({
    dsh: { home: homeWithTodo, profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    cwd: root,
    mcpConfig: mcpPath,
    launchPlan: {
      recipe: 'dsh-0.3',
      compatibility: 'compatible',
      supportedRange: '0.2.2 - 0.3.0-rc.4',
      launchMode: 'controlled_cli',
      toolTodo: fakeTodoEntry,
      missingModules: [],
      stampFingerprint: 'test',
    },
  });
  try {
    const patch = JSON.parse(
      await fs.readFile(path.join(homeWithTodo, 'profiles', withTodo.profile, 'cordis.patch.yml'), 'utf8'),
    );
    const rows = patch[0]?.insert ?? [];
    const todoRow = rows.find((entry: any) => entry.id === 'tool-todo');
    assert.ok(todoRow, 'expected tool-todo plugin row in cordis.patch.yml');
    assert.deepEqual(todoRow.config, { allowParallelInProgress: true });
    assert.ok(String(todoRow.name).startsWith('file://'));
  } finally {
    await withTodo.release();
  }

  const homeWithoutTodo = path.join(root, 'home-without');
  const withoutTodo = await prepareDshProfile({
    dsh: { home: homeWithoutTodo, profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    cwd: root,
    mcpConfig: mcpPath,
    launchPlan: {
      recipe: 'dsh-0.2',
      compatibility: 'compatible',
      supportedRange: '0.2.2 - 0.3.0-rc.4',
      launchMode: 'controlled_cli',
      missingModules: [],
      stampFingerprint: 'test',
    },
  });
  try {
    const patch = JSON.parse(
      await fs.readFile(path.join(homeWithoutTodo, 'profiles', withoutTodo.profile, 'cordis.patch.yml'), 'utf8'),
    );
    const rows = patch[0]?.insert ?? [];
    assert.equal(
      rows.find((entry: any) => entry.id === 'tool-todo'),
      undefined,
    );
  } finally {
    await withoutTodo.release();
  }
});

