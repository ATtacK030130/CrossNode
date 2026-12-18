import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import {
  SWARM_COORDINATOR_NAME,
  SwarmStore,
  formatAuthorizedSlotsXml,
} from '../packages/swarm/src/index.ts';
import {
  Conversations,
  type ConversationTurnSwarmSlot,
} from '../packages/coordinator/src/conversations.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';

function setupSwarm(authorizedSlots: Parameters<SwarmStore['createSwarm']>[0]['authorized_slots'] = []) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const created = store.createSwarm({
    swarm_id: 'swarm_followup_1',
    project_id: 'proj_1',
    host_conversation_id: 'conv_host_1',
    title: 'Follow-up Slot Test',
    goal: 'Test follow-up slot authorization',
    initial_prompt: 'Start swarm',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    max_active_workers: 6,
    idempotency_key: 'create_followup_1',
    coordinator: {
      agent_profile_id: 'prof_claude_main',
      provider: 'claude',
      node_id: 'local',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
      checkout_id: 'primary',
    },
    authorized_slots: authorizedSlots,
  });
  return { db, store, created };
}

test('addAuthorizedSlots refreshes the same slot after repeated spawns, preserving its audit count', (t) => {
  const { db, store, created } = setupSwarm([
    {
      agent_profile_id: 'prof_us8_codex',
      provider: 'codex',
      node_id: 'us8',
      model: 'gpt-5.4',
      reasoning_effort: 'high',
      max_instances: 2,
      display_label: 'US8 Codex · gpt-5.4 · high',
    },
  ]);
  t.after(() => db.close());

  const swarmId = created.swarm.id;
  const initialSlot = created.authorized_slots[0];
  assert.ok(initialSlot);
  assert.equal(initialSlot.epoch, 1);
  assert.equal(initialSlot.max_instances, 2);

  // Follow-up epoch 2 re-authorizes the same (agent_profile_id, provider, node_id, model, reasoning_effort)
  const epoch2 = store.openNewEpoch(swarmId).epoch;
  const reused = store.addAuthorizedSlots(swarmId, epoch2, [
    {
      agent_profile_id: 'prof_us8_codex',
      provider: 'codex',
      node_id: 'us8',
      model: 'gpt-5.4',
      reasoning_effort: 'high',
      max_instances: 1,
      display_label: 'US8 Codex · gpt-5.4 · high (refreshed)',
    },
  ]);

  assert.equal(reused.length, 1);
  assert.equal(reused[0].slot_id, initialSlot.slot_id, 'should reuse existing slot_id');
  assert.equal(reused[0].epoch, epoch2, 'should update slot epoch to follow-up epoch');
  assert.equal(reused[0].display_label, 'US8 Codex · gpt-5.4 · high (refreshed)');
  assert.equal(reused[0].max_instances, 2, 'reauthorizing does not change the legacy marker');

  const allSlotsAfterReuse = store.listAuthorizedSlots(swarmId);
  assert.equal(allSlotsAfterReuse.length, 1, 'should not insert a duplicate row');

  // Spawn more workers in one batch than the legacy input value allowed.
  store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
    name: 'codex-1',
    brief: 'Run audit',
    permission: 'workspace_full',
    workspace: 'inherit',
    authorized_slot_id: initialSlot.slot_id,
    idempotency_key: 'spawn_codex_1',
    n: 3,
  });
  const reusedXml = formatAuthorizedSlotsXml(store.listAuthorizedSlots(swarmId), epoch2);
  assert.match(reusedXml, /spawned_count="3"[^>]*newly_authorized="true"/);
  assert.doesNotMatch(reusedXml, /remaining_instances|max_instances/);
  const epoch3 = store.openNewEpoch(swarmId).epoch;
  const refreshed = store.addAuthorizedSlots(swarmId, epoch3, [
    {
      agent_profile_id: 'prof_us8_codex',
      provider: 'codex',
      node_id: 'us8',
      model: 'gpt-5.4',
      reasoning_effort: 'high',
      max_instances: 2,
      display_label: 'US8 Codex · gpt-5.4 · high (refreshed again)',
    },
  ]);

  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].slot_id, initialSlot.slot_id);
  assert.equal(refreshed[0].epoch, epoch3);
  assert.equal(refreshed[0].spawned_count, 3);
  assert.equal(refreshed[0].max_instances, 2);
  assert.equal(store.listAuthorizedSlots(swarmId).length, 1);
});

test('addAuthorizedSlots retires stale slots when model or reasoning_effort changes', (t) => {
  const { db, store, created } = setupSwarm([
    {
      agent_profile_id: 'prof_us8_codex',
      provider: 'codex',
      node_id: 'us8',
      model: 'gpt-5.4',
      reasoning_effort: 'medium',
      max_instances: 2,
      display_label: 'US8 Codex · gpt-5.4 · medium',
    },
    {
      agent_profile_id: 'prof_dsh_other',
      provider: 'dsh',
      node_id: 'local',
      model: 'deepseek-reasoner',
      reasoning_effort: 'high',
      max_instances: 1,
      display_label: 'DSH · deepseek-reasoner',
    },
  ]);
  t.after(() => db.close());

  const swarmId = created.swarm.id;
  const oldCodexSlot = created.authorized_slots[0];
  const otherAgentSlot = created.authorized_slots[1];
  assert.ok(oldCodexSlot && otherAgentSlot);

  // Spawn 1 worker on oldCodexSlot so spawned_count = 1, max_instances = 2
  store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
    name: 'codex-old',
    brief: 'Initial task',
    permission: 'workspace_full',
    workspace: 'inherit',
    authorized_slot_id: oldCodexSlot.slot_id,
    idempotency_key: 'spawn_codex_old',
  });

  // Follow-up epoch 2 changes reasoning_effort from medium -> xhigh
  const epoch2 = store.openNewEpoch(swarmId).epoch;
  const added = store.addAuthorizedSlots(swarmId, epoch2, [
    {
      agent_profile_id: 'prof_us8_codex',
      provider: 'codex',
      node_id: 'us8',
      model: 'gpt-5.4',
      reasoning_effort: 'xhigh',
      max_instances: 1,
      display_label: 'US8 Codex · gpt-5.4 · xhigh',
    },
  ]);

  assert.equal(added.length, 1);
  const newCodexSlot = added[0];
  assert.notEqual(newCodexSlot.slot_id, oldCodexSlot.slot_id, 'should insert a new slot when reasoning_effort changes');
  assert.equal(newCodexSlot.epoch, epoch2);
  assert.equal(newCodexSlot.reasoning_effort, 'xhigh');

  const retiredOld = store.getAuthorizedSlot(swarmId, oldCodexSlot.slot_id);
  assert.equal(retiredOld.spawned_count, 1);
  assert.equal(retiredOld.max_instances, 0);
  assert.throws(
    () => store.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
      name: 'codex-stale',
      brief: 'Must not run with a retired authorization',
      permission: 'workspace_full',
      workspace: 'inherit',
      authorized_slot_id: oldCodexSlot.slot_id,
      idempotency_key: 'spawn_codex_stale',
    }),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' && /retired/.test(err.message ?? ''),
  );

  // Follow-up epoch 3 changes model to gpt-5.4-mini when spawned_count === 0
  const epoch3 = store.openNewEpoch(swarmId).epoch;
  const replacedModel = store.addAuthorizedSlots(swarmId, epoch3, [
    {
      agent_profile_id: 'prof_us8_codex',
      provider: 'codex',
      node_id: 'us8',
      model: 'gpt-5.4-mini',
      reasoning_effort: 'xhigh',
      max_instances: 1,
      display_label: 'US8 Codex · gpt-5.4-mini · xhigh',
    },
  ]);

  assert.equal(replacedModel.length, 1);
  const retiredEpoch2 = store.getAuthorizedSlot(swarmId, newCodexSlot.slot_id);
  assert.equal(retiredEpoch2.spawned_count, 0);
  assert.equal(retiredEpoch2.max_instances, 0, 'unspawned stale slot should be retired to 0');

  // Unrelated agent_profile_id slot remains untouched
  const untouchedOther = store.getAuthorizedSlot(swarmId, otherAgentSlot.slot_id);
  assert.equal(untouchedOther.max_instances, 1);
  assert.equal(untouchedOther.spawned_count, 0);

  // formatAuthorizedSlotsXml should list only the active new codex slot and the unrelated slot
  const xml = formatAuthorizedSlotsXml(store.listAuthorizedSlots(swarmId), epoch3);
  assert.ok(!xml.includes(oldCodexSlot.slot_id), 'retired epoch 1 slot must not appear in XML');
  assert.ok(!xml.includes(newCodexSlot.slot_id), 'retired epoch 2 slot must not appear in XML');
  assert.ok(xml.includes(`slot_id="${replacedModel[0].slot_id}"`), 'new epoch 3 slot must appear in XML');
  assert.ok(xml.includes(`slot_id="${otherAgentSlot.slot_id}"`), 'other active slot must remain in XML');

  // Explicit slot_id still preserves strict VERSION_CONFLICT check
  assert.throws(
    () =>
      store.addAuthorizedSlots(swarmId, epoch3, [
        {
          slot_id: replacedModel[0].slot_id,
          agent_profile_id: 'prof_us8_codex',
          provider: 'codex',
          node_id: 'us8',
          model: 'gpt-5.4-mini',
          reasoning_effort: 'xhigh',
          max_instances: 1,
          display_label: 'Duplicate explicit slot_id',
        },
      ]),
    /VERSION_CONFLICT|already exists/,
  );
});

test('formatAuthorizedSlotsXml marks newly_authorized slots only on follow-up epochs (> 1)', (t) => {
  const { db, store, created } = setupSwarm([
    {
      agent_profile_id: 'prof_codex_1',
      provider: 'codex',
      node_id: 'us8',
      model: 'gpt-5.4',
      reasoning_effort: 'high',
      max_instances: 1,
      display_label: 'Codex · epoch 1',
    },
  ]);
  t.after(() => db.close());

  const swarmId = created.swarm.id;
  const slotEpoch1 = created.authorized_slots[0];

  // Epoch 1 omits newly_authorized and <note>
  const xmlEpoch1 = formatAuthorizedSlotsXml(store.listAuthorizedSlots(swarmId), 1);
  assert.ok(xmlEpoch1.includes(`slot_id="${slotEpoch1.slot_id}"`));
  assert.ok(!xmlEpoch1.includes('newly_authorized="true"'), 'epoch 1 must omit newly_authorized');
  assert.ok(!xmlEpoch1.includes('<note>'), 'epoch 1 must omit <note>');

  // Omitting currentEpoch also omits newly_authorized and <note>
  const xmlNoEpoch = formatAuthorizedSlotsXml(store.listAuthorizedSlots(swarmId));
  assert.ok(!xmlNoEpoch.includes('newly_authorized="true"'));
  assert.ok(!xmlNoEpoch.includes('<note>'));

  // Add a follow-up slot in epoch 2
  const epoch2 = store.openNewEpoch(swarmId).epoch;
  const [slotEpoch2] = store.addAuthorizedSlots(swarmId, epoch2, [
    {
      agent_profile_id: 'prof_dsh_2',
      provider: 'dsh',
      node_id: 'local',
      model: 'deepseek-reasoner',
      reasoning_effort: 'high',
      max_instances: 1,
      display_label: 'DSH · epoch 2',
    },
  ]);

  const xmlEpoch2 = formatAuthorizedSlotsXml(store.listAuthorizedSlots(swarmId), epoch2);
  const expectedNote =
    '  <note>The user just authorized or updated the slot(s) marked newly_authorized=&quot;true&quot; in this turn (with locked model and reasoning_effort). Reuse an existing matching worker via swarm_post if its role, permission, model, and checkout already match; otherwise call swarm_spawn with their exact authorized_slot_id.</note>';
  assert.ok(xmlEpoch2.includes(expectedNote), 'follow-up epoch with matching slot must include <note>');

  const lines = xmlEpoch2.split('\n');
  const guidanceIdx = lines.findIndex((line) => line.includes('<guidance>'));
  const noteIdx = lines.findIndex((line) => line.includes('<note>'));
  assert.equal(noteIdx, guidanceIdx + 1, '<note> must appear right after <guidance>');

  const lineEpoch1 = lines.find((line) => line.includes(`slot_id="${slotEpoch1.slot_id}"`)) ?? '';
  const lineEpoch2 = lines.find((line) => line.includes(`slot_id="${slotEpoch2.slot_id}"`)) ?? '';
  assert.ok(!lineEpoch1.includes('newly_authorized="true"'), 'older epoch slot must not be marked newly_authorized');
  assert.ok(lineEpoch2.includes('newly_authorized="true"'), 'current follow-up epoch slot must be marked newly_authorized');
});

test('SwarmService injects newly_authorized slots XML on urgent mid-turn steer and follow-up dispatch', async (t) => {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);

  const grants: Grant[] = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  const interjections: Array<{ sessionId: string; id: string; text: string }> = [];
  let grantSeq = 0;
  let releaseCoordinatorTurn: (() => void) | null = null;

  const mockHost = {
    config: {
      workspace: { id: 'proj_1' },
      state_dir: 'D:/tmp/crossnode-swarm-test-state',
      grants,
    },
    store: {
      revoke: () => {},
      localGet: () => {
        throw new Error('NOT_FOUND');
      },
      reconciliation: () => null,
      db: new DatabaseSync(':memory:'),
    },
    commands: { running: new Map() },
  } as unknown as Host;

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (profileId: string) => {
        if (profileId === 'prof_claude') {
          return {
            id: 'prof_claude',
            provider: 'claude',
            node_id: 'local',
            model: 'claude-opus-4-6',
            reasoning_effort: 'high',
            revision: 1,
          } as never;
        }
        throw new Error('Profile not found: ' + profileId);
      },
    },
    sessions: {
      create: () => {
        throw new Error('Mock dispatchTurn intercepts session creation');
      },
      cancel: () => ({ id: 'cancelled', status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    },
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: 'primary',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    issueGrant: async (input) => {
      const id = `grant_sw_${++grantSeq}`;
      grants.push({
        id,
        token_hash: 'sha256:' + '0'.repeat(64),
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: [],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        swarm: input.swarm,
      });
      return { id };
    },
    hasUnlandedChanges: () => false,
    interjectionCapability: () => ({ supported: true }),
    interjectSession: async (sessionId, input) => {
      interjections.push({ sessionId, id: input.id, text: input.text });
      return { status: 'accepted', delivery: 'current_turn' };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      if (dispatched.length === 1) {
        await new Promise<void>((resolve) => {
          releaseCoordinatorTurn = resolve;
        });
      }
      return { outcome: 'succeeded', final_assistant_text: 'done' };
    },
  });
  t.after(async () => {
    releaseCoordinatorTurn?.();
    await service.close();
    db.close();
  });

  // Start swarm (epoch 1)
  const snapshot = (await service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_host_urgent',
    title: 'Urgent Steer Test',
    goal: 'Test urgent slot steer',
    prompt: 'Initial analysis',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_urgent_1',
  })) as { swarm: { id: string } };
  const swarmId = snapshot.swarm.id;

  // Trigger coordinator turn 1 (keeps coordinator in 'working' state until released)
  const turn1Promise = service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  for (let i = 0; i < 40 && store.getMember(swarmId, SWARM_COORDINATOR_NAME).member_state !== 'working'; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(store.getMember(swarmId, SWARM_COORDINATOR_NAME).member_state, 'working');

  // Send urgent follow-up authorizing a cross-provider @Codex slot mid-turn
  await service.ownerInvoke('swarm.send', {
    swarm_id: swarmId,
    text: '@Codex review the auth patch immediately',
    priority: 'urgent',
    idempotency_key: 'urgent_slot_1',
    authorized_slots: [
      {
        agent_profile_id: 'prof_us8_codex',
        provider: 'codex',
        node_id: 'us8',
        model: 'gpt-5.4',
        reasoning_effort: 'high',
        max_instances: 1,
        display_label: 'US8 Codex · gpt-5.4 · high',
      },
    ],
  });

  assert.equal(interjections.length, 1, 'should interject working coordinator');
  const slots = store.listAuthorizedSlots(swarmId);
  assert.equal(slots.length, 1);
  const steerText = interjections[0].text;
  assert.ok(steerText.startsWith('<swarm_authorized_slots '), 'urgent steer must prepend <swarm_authorized_slots>');
  assert.ok(steerText.includes(`slot_id="${slots[0].slot_id}"`), 'urgent steer must expose newly authorized slot_id');
  assert.ok(steerText.includes('newly_authorized="true"'), 'urgent steer must mark follow-up slot newly_authorized');
  assert.ok(steerText.includes('<note>The user just authorized or updated'), 'urgent steer must include <note>');
  assert.ok(steerText.includes('@Codex review the auth patch immediately'), 'urgent steer must keep delta envelope');

  // Release turn 1 and send a normal follow-up turn to verify dispatchMemberTurn passes swarm.epoch
  const release = releaseCoordinatorTurn as (() => void) | null;
  release?.();
  await turn1Promise;

  await service.ownerInvoke('swarm.send', {
    swarm_id: swarmId,
    text: '@Codex re-check with xhigh effort',
    priority: 'normal',
    idempotency_key: 'normal_slot_2',
    authorized_slots: [
      {
        agent_profile_id: 'prof_us8_codex',
        provider: 'codex',
        node_id: 'us8',
        model: 'gpt-5.4',
        reasoning_effort: 'xhigh',
        max_instances: 1,
        display_label: 'US8 Codex · gpt-5.4 · xhigh',
      },
    ],
  });

  await service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.ok(dispatched.length >= 2, 'coordinator follow-up turn should be dispatched');
  const followUpPrompt = dispatched[dispatched.length - 1]!.prompt;
  const activeSlotsAfterUpdate = store
    .listAuthorizedSlots(swarmId)
    .filter((s) => s.max_instances > 0);
  assert.equal(activeSlotsAfterUpdate.length, 1);
  assert.equal(activeSlotsAfterUpdate[0]!.reasoning_effort, 'xhigh');
  assert.ok(
    followUpPrompt.includes(`slot_id="${activeSlotsAfterUpdate[0]!.slot_id}"`),
    'follow-up dispatch prompt must include updated slot_id',
  );
  assert.ok(
    followUpPrompt.includes('newly_authorized="true"'),
    'follow-up dispatch prompt must mark newly authorized slot',
  );
  assert.ok(
    followUpPrompt.includes('<note>The user just authorized or updated'),
    'follow-up dispatch prompt must include <note>',
  );
});

function createTestConversations(db: DatabaseSync): Conversations {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_sessions(
      id TEXT PRIMARY KEY,
      provider TEXT,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  return new Conversations(
    db,
    {
      subscribe: () => () => {},
      live: new Map(),
      conversationRuntimes: {},
    } as never,
    {
      get: () => ({
        id: 'prof_claude',
        provider: 'claude',
        node_id: 'local',
        model: 'claude-opus-4-6',
        reasoning_effort: 'high',
        revision: 1,
      }),
    } as never,
    {
      assertProject: () => {},
      host: () => ({}) as never,
      issueGrant: async () => ({ id: 'g1' }),
      abandonGrant: async () => {},
      validate: async () => {},
      launch: () => ({ id: 's1' }) as never,
    },
  );
}

test('Conversations.attachSwarmCoordinatorTurn and getTurn round-trip swarm.authorized_slots cleanly', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());

  const conversations = createTestConversations(db);
  const conv = conversations.create({
    id: 'conv_slots_roundtrip',
    project_id: 'proj_1',
    agent_profile_id: 'prof_claude',
    expected_profile_revision: 1,
  });

  const expectedSlots: ConversationTurnSwarmSlot[] = [
    {
      slot_id: 'slot_rt_1',
      agent_profile_id: 'prof_us8_codex',
      provider: 'codex',
      node_id: 'us8',
      model: 'gpt-5.4',
      reasoning_effort: 'high',
      max_instances: 2,
      display_label: 'US8 Codex · gpt-5.4 · high',
    },
    {
      agent_profile_id: 'prof_local_dsh',
      provider: 'dsh',
      model: null,
      reasoning_effort: null,
      display_label: 'Local DSH',
    },
  ];

  conversations.attachSwarmCoordinatorTurn({
    conversationId: conv.id,
    sessionId: 'sess_swarm_slots_1',
    grantId: 'grant_slots_1',
    userText: '/swarm @Codex @Gemini inspect modules',
    swarm: {
      swarm_id: 'swarm_rt_1',
      role: 'coordinator',
      phase: 'dispatch',
      authorized_slots: expectedSlots,
    },
  });

  const roundTripped = conversations.getTurn('sess_swarm_slots_1');
  assert.deepEqual(roundTripped.swarm, {
    swarm_id: 'swarm_rt_1',
    role: 'coordinator',
    phase: 'dispatch',
    authorized_slots: expectedSlots,
  });

  // Malformed entries in context_json.swarm.authorized_slots are ignored; empty array omits field
  conversations.attachSwarmCoordinatorTurn({
    conversationId: conv.id,
    sessionId: 'sess_swarm_slots_mixed',
    grantId: 'grant_slots_2',
    userText: 'check malformed filtering',
    swarm: {
      swarm_id: 'swarm_rt_1',
      role: 'coordinator',
      phase: 'dispatch',
    },
  });
  db.prepare('UPDATE conversation_turns SET context_json = ? WHERE id = ?').run(
    JSON.stringify({
      swarm: {
        swarm_id: 'swarm_rt_1',
        role: 'coordinator',
        phase: 'dispatch',
        authorized_slots: [
          null,
          'not-an-object',
          { agent_profile_id: '', provider: 'codex', display_label: 'Empty profile' },
          { agent_profile_id: 'prof_x', provider: 'codex', display_label: '' },
          {
            slot_id: 'slot_valid',
            agent_profile_id: 'prof_codex',
            provider: 'codex',
            node_id: 'local',
            model: 'gpt-5.4',
            reasoning_effort: 'xhigh',
            max_instances: 1,
            display_label: 'Codex · gpt-5.4 · xhigh',
          },
        ],
      },
    }),
    'sess_swarm_slots_mixed',
  );
  const filteredTurn = conversations.getTurn('sess_swarm_slots_mixed');
  assert.deepEqual(filteredTurn.swarm?.authorized_slots, [
    {
      slot_id: 'slot_valid',
      agent_profile_id: 'prof_codex',
      provider: 'codex',
      node_id: 'local',
      model: 'gpt-5.4',
      reasoning_effort: 'xhigh',
      max_instances: 1,
      display_label: 'Codex · gpt-5.4 · xhigh',
    },
  ]);

  db.prepare('UPDATE conversation_turns SET context_json = ? WHERE id = ?').run(
    JSON.stringify({
      swarm: {
        swarm_id: 'swarm_rt_1',
        role: 'coordinator',
        phase: 'dispatch',
        authorized_slots: [{ agent_profile_id: '', provider: 'codex', display_label: 'Invalid' }],
      },
    }),
    'sess_swarm_slots_mixed',
  );
  const emptyFilteredTurn = conversations.getTurn('sess_swarm_slots_mixed');
  assert.equal(emptyFilteredTurn.swarm?.authorized_slots, undefined);
});

test('SwarmService preserves per-turn authorized_slots with model and reasoning_effort overrides on main-chat turns', async (t) => {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const conversations = createTestConversations(db);
  const hostConv = conversations.create({
    id: 'conv_per_turn_slots',
    project_id: 'proj_1',
    agent_profile_id: 'prof_claude',
    expected_profile_revision: 1,
  });

  const grants: Grant[] = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  let grantSeq = 0;

  const mockHost = {
    config: {
      workspace: { id: 'proj_1' },
      state_dir: 'D:/tmp/crossnode-swarm-per-turn-slots',
      grants,
    },
    store: {
      revoke: () => {},
      localGet: () => {
        throw new Error('NOT_FOUND');
      },
      reconciliation: () => null,
      db: new DatabaseSync(':memory:'),
    },
    commands: { running: new Map() },
  } as unknown as Host;

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (profileId: string) => {
        if (profileId === 'prof_claude') {
          return {
            id: 'prof_claude',
            provider: 'claude',
            node_id: 'local',
            model: 'claude-opus-4-6',
            reasoning_effort: 'high',
            revision: 1,
          } as never;
        }
        throw new Error('Profile not found: ' + profileId);
      },
    },
    sessions: {
      create: () => {
        throw new Error('Mock dispatchTurn intercepts session creation');
      },
      cancel: () => ({ id: 'cancelled', status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    },
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: 'primary',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    issueGrant: async (input) => {
      const id = `grant_pts_${++grantSeq}`;
      grants.push({
        id,
        token_hash: 'sha256:' + '0'.repeat(64),
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: [],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        swarm: input.swarm,
      });
      return { id };
    },
    attachCoordinatorMainTurn: (input) => conversations.attachSwarmCoordinatorTurn(input),
    hasUnlandedChanges: () => false,
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return { outcome: 'succeeded', final_assistant_text: `reply_${dispatched.length}` };
    },
  });
  t.after(async () => {
    await service.close();
    db.close();
  });

  // Turn 1: swarm.start with initial authorized slot (gpt-5.4 / medium)
  const started = (await service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: hostConv.id,
    title: 'Per-Turn Slots Test',
    goal: 'Verify per-turn authorized_slots persistence',
    prompt: '@Codex inspect backend',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_pts_1',
    authorized_slots: [
      {
        agent_profile_id: 'prof_us8_codex',
        provider: 'codex',
        node_id: 'us8',
        model: 'gpt-5.4',
        reasoning_effort: 'medium',
        max_instances: 1,
        display_label: 'US8 Codex · gpt-5.4 · medium',
      },
    ],
  })) as { swarm: { id: string } };
  const swarmId = started.swarm.id;

  await service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(dispatched.length, 1);
  const turn1Id = dispatched[0]!.session_id;
  const turn1 = conversations.getTurn(turn1Id);
  assert.equal(turn1.swarm?.phase, 'dispatch');
  assert.equal(turn1.swarm?.authorized_slots?.length, 1);
  assert.equal(turn1.swarm?.authorized_slots?.[0]?.agent_profile_id, 'prof_us8_codex');
  assert.equal(turn1.swarm?.authorized_slots?.[0]?.provider, 'codex');
  assert.equal(turn1.swarm?.authorized_slots?.[0]?.node_id, 'us8');
  assert.equal(turn1.swarm?.authorized_slots?.[0]?.model, 'gpt-5.4');
  assert.equal(turn1.swarm?.authorized_slots?.[0]?.reasoning_effort, 'medium');
  assert.equal(turn1.swarm?.authorized_slots?.[0]?.max_instances, 1);
  assert.equal(turn1.swarm?.authorized_slots?.[0]?.display_label, 'US8 Codex · gpt-5.4 · medium');
  assert.ok(turn1.swarm?.authorized_slots?.[0]?.slot_id);

  // Turn 2: two queued swarm.send calls before dispatch (one duplicate, one model/effort override)
  await service.ownerInvoke('swarm.send', {
    swarm_id: swarmId,
    text: '@Codex deep audit with xhigh',
    priority: 'normal',
    idempotency_key: 'send_pts_2a',
    authorized_slots: [
      {
        agent_profile_id: 'prof_us8_codex',
        provider: 'codex',
        node_id: 'us8',
        model: 'gpt-5.4-pro',
        reasoning_effort: 'xhigh',
        max_instances: 2,
        display_label: 'US8 Codex · gpt-5.4-pro · xhigh',
      },
    ],
  });
  await service.ownerInvoke('swarm.send', {
    swarm_id: swarmId,
    text: '@Codex + @Gemini cross-check',
    priority: 'normal',
    idempotency_key: 'send_pts_2b',
    authorized_slots: [
      {
        agent_profile_id: 'prof_us8_codex',
        provider: 'codex',
        node_id: 'us8',
        model: 'gpt-5.4-pro',
        reasoning_effort: 'xhigh',
        max_instances: 2,
        display_label: 'US8 Codex · gpt-5.4-pro · xhigh',
      },
      {
        agent_profile_id: 'prof_local_antigravity',
        provider: 'antigravity',
        node_id: 'local',
        model: 'gemini-3-pro',
        reasoning_effort: 'high',
        max_instances: 1,
        display_label: 'Local Antigravity · gemini-3-pro · high',
      },
    ],
  });

  await service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(dispatched.length, 2);
  const turn2Id = dispatched[1]!.session_id;
  const turn2 = conversations.getTurn(turn2Id);
  assert.equal(turn2.swarm?.phase, 'dispatch');
  assert.equal(turn2.swarm?.authorized_slots?.length, 2, 'duplicate queued slot should be deduped');
  assert.equal(turn2.swarm?.authorized_slots?.[0]?.model, 'gpt-5.4-pro');
  assert.equal(turn2.swarm?.authorized_slots?.[0]?.reasoning_effort, 'xhigh');
  assert.equal(turn2.swarm?.authorized_slots?.[0]?.display_label, 'US8 Codex · gpt-5.4-pro · xhigh');
  assert.equal(turn2.swarm?.authorized_slots?.[1]?.agent_profile_id, 'prof_local_antigravity');
  assert.equal(turn2.swarm?.authorized_slots?.[1]?.model, 'gemini-3-pro');
  assert.equal(turn2.swarm?.authorized_slots?.[1]?.reasoning_effort, 'high');

  // Re-verify Turn 1 still preserves its own original model & reasoning_effort
  const turn1Recheck = conversations.getTurn(turn1Id);
  assert.equal(turn1Recheck.swarm?.authorized_slots?.length, 1);
  assert.equal(turn1Recheck.swarm?.authorized_slots?.[0]?.model, 'gpt-5.4');
  assert.equal(turn1Recheck.swarm?.authorized_slots?.[0]?.reasoning_effort, 'medium');

  // Turn 3: plain follow-up without authorized_slots should not inherit previous turn's slots
  await service.ownerInvoke('swarm.send', {
    swarm_id: swarmId,
    text: 'Summarize findings without adding new specialists',
    priority: 'normal',
    idempotency_key: 'send_pts_3',
  });
  await service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(dispatched.length, 3);
  const turn3 = conversations.getTurn(dispatched[2]!.session_id);
  assert.equal(turn3.swarm?.phase, 'dispatch');
  assert.equal(turn3.swarm?.authorized_slots, undefined);
});

const codexSlot = {
  agent_profile_id: 'prof_codex',
  provider: 'codex',
  node_id: 'local',
  model: 'gpt-5.4',
  reasoning_effort: 'high',
  display_label: 'Codex',
} as const;

test('addAuthorizedSlots keeps models named in the entire batch regardless of input order', (t) => {
  const stale = { ...codexSlot, model: 'gpt-5.3-codex' };
  const fresh = { ...codexSlot, model: 'gpt-5.4-pro' };
  for (const input of [[codexSlot, fresh], [fresh, codexSlot]]) {
    const { db, store, created } = setupSwarm([codexSlot, stale]);
    t.after(() => db.close());
    const swarmId = created.swarm.id;
    const epoch2 = store.openNewEpoch(swarmId).epoch;
    const followUp = store.addAuthorizedSlots(swarmId, epoch2, input);
    assert.equal(followUp.length, 2);
    const active = store.listAuthorizedSlots(swarmId).filter((s) => s.max_instances > 0);
    assert.deepEqual(active.map((s) => s.model).sort(), ['gpt-5.4', 'gpt-5.4-pro']);
    assert.equal(active.find((s) => s.model === codexSlot.model)?.slot_id, created.authorized_slots[0].slot_id);
  }
});

test('upgrading a legacy store does not reopen spent or superseded authorization', (t) => {
  const { db, created } = setupSwarm([codexSlot, { ...codexSlot, model: 'gpt-5.4-pro' }]);
  t.after(() => db.close());
  // The old store could not distinguish a spent slot from one retired after use.
  db.exec("DELETE FROM schema_migrations WHERE namespace = 'swarm'");
  const [inactive, active] = created.authorized_slots;
  db.prepare('UPDATE swarm_authorized_slots SET spawned_count = 1 WHERE slot_id = ?').run(inactive.slot_id);
  const upgraded = new SwarmStore(db);
  const swarmId = created.swarm.id;
  assert.equal(upgraded.getAuthorizedSlot(swarmId, inactive.slot_id).max_instances, 0);
  assert.equal(upgraded.getAuthorizedSlot(swarmId, inactive.slot_id).spawned_count, 1);
  assert.equal(upgraded.getAuthorizedSlot(swarmId, active.slot_id).max_instances, 1);

  const [reauthorized] = upgraded.addAuthorizedSlots(swarmId, upgraded.openNewEpoch(swarmId).epoch, [codexSlot]);
  assert.notEqual(reauthorized.slot_id, inactive.slot_id);
  upgraded.spawnMembers(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'spawn_reauthorized',
    name: 'reauthorized',
    brief: 'Run two reviews',
    permission: 'read_only',
    workspace: 'inherit',
    authorized_slot_id: reauthorized.slot_id,
    n: 2,
  });
  const reopened = new SwarmStore(db).getAuthorizedSlot(swarmId, reauthorized.slot_id);
  assert.equal(reopened.max_instances, 1, 'reopening the DB does not rerun the data migration');
  assert.equal(reopened.spawned_count, 2);
});
