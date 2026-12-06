import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fail, type Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import {
  SwarmStore,
  SWARM_COORDINATOR_NAME,
  swarmOwnerProcedures,
} from '../packages/swarm/src/index.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
  type SwarmTurnSettlement,
} from '../packages/coordinator/src/swarm-service.ts';
import { dispatchManagementProcedure } from '../packages/coordinator/src/backend-dispatch.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

function createAttachmentHarness(options?: {
  hostContextArtifactIds?: string[];
  invalidArtifactIds?: Set<string>;
  useRealSessionsCreate?: boolean;
}) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants: Grant[] = [];
  const issuedGrantInputs: Array<Parameters<SwarmService['ports']['issueGrant']>[0]> = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  const sessionCreateInputs: Array<Record<string, unknown>> = [];
  const attachedMainTurns: Array<{
    conversationId: string;
    sessionId: string;
    grantId: string;
    userText: string;
    titleHint?: string;
    attachments?: Array<{ artifact_id: string }>;
  }> = [];
  const interjectCalls: Array<{ sessionId: string; text: string }> = [];
  const validatedCalls: Array<{
    projectId: string;
    provider: string;
    attachments: ReadonlyArray<{ artifact_id: string }>;
  }> = [];
  let grantSeq = 0;

  const mockHost = {
    config: {
      workspace: { id: 'proj_1' },
      state_dir: 'D:/tmp/crossnode-swarm-attachments-test-state',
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
    commands: {
      running: new Map(),
    },
  } as unknown as Host;

  const profiles = new Map([
    [
      'prof_claude',
      {
        id: 'prof_claude',
        provider: 'claude' as const,
        node_id: 'local',
        model: 'claude-opus-4-6',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
  ]);

  let customDispatch: ((ctx: SwarmTurnDispatchContext) => Promise<SwarmTurnSettlement | void>) | null =
    null;

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (profileId: string) => {
        const p = profiles.get(profileId);
        if (!p) throw new Error('Profile not found: ' + profileId);
        return p as ReturnType<SwarmService['ports']['profiles']['get']>;
      },
    },
    sessions: {
      create: ((input: Record<string, unknown>) => {
        sessionCreateInputs.push(input);
        return { id: String(input.id), status: 'running' };
      }) as unknown as SwarmService['ports']['sessions']['create'],
      cancel: () => ({ id: 'cancelled', status: 'cancelled' }) as never,
      get: () => ({ id: 's', status: 'running' }) as never,
    },
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: 'primary',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    validateAttachments: (projectId, provider, attachments) => {
      validatedCalls.push({ projectId, provider, attachments });
      for (const item of attachments) {
        if (options?.invalidArtifactIds?.has(item.artifact_id)) {
          fail('NOT_FOUND', `Artifact ${item.artifact_id} not found.`);
        }
      }
    },
    listHostContextArtifactIds: () => options?.hostContextArtifactIds ?? [],
    attachCoordinatorMainTurn: (input) => {
      attachedMainTurns.push({
        conversationId: input.conversationId,
        sessionId: input.sessionId,
        grantId: input.grantId,
        userText: input.userText,
        titleHint: input.titleHint,
        attachments: input.attachments,
      });
      return { parentSessionId: null };
    },
    issueGrant: async (input) => {
      issuedGrantInputs.push(input);
      const id = `grant_sw_${++grantSeq}`;
      const grant: Grant = {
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
        artifact_ids: [...input.artifact_ids],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        swarm: input.swarm,
      };
      grants.push(grant);
      return { id };
    },
    interjectionCapability: () => ({
      supported: true,
    }),
    interjectSession: async (sessionId, input) => {
      interjectCalls.push({ sessionId, text: input.text });
      return { status: 'accepted' as const, delivery: 'current_turn' as const };
    },
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId,
      is_git: false,
      branch: null,
      head_oid: null,
      tree_oid: null,
      dirty_files: [],
    }),
    ...(options?.useRealSessionsCreate
      ? {}
      : {
          dispatchTurn: async (ctx) => {
            dispatched.push(ctx);
            if (customDispatch) return await customDispatch(ctx);
            return undefined;
          },
        }),
  });

  const getGrant = (id: string) => {
    const found = grants.find((g) => g.id === id);
    assert.ok(found, `Grant ${id} must exist`);
    return found;
  };

  return {
    db,
    store,
    service,
    grants,
    issuedGrantInputs,
    dispatched,
    sessionCreateInputs,
    attachedMainTurns,
    interjectCalls,
    validatedCalls,
    getGrant,
    setDispatch: (fn: typeof customDispatch) => {
      customDispatch = fn;
    },
  };
}

test('swarm.start with empty prompt + image attachment stores artifact_ids, grants them, projects Main Chat turn, and dispatches them', async () => {
  const h = createAttachmentHarness({
    hostContextArtifactIds: ['art_host_prev'],
    invalidArtifactIds: new Set(['art_invalid']),
  });

  // Rejects empty prompt AND empty attachments
  assert.throws(() => {
    swarmOwnerProcedures['swarm.start'].parse({
      project_id: 'proj_1',
      host_conversation_id: 'conv_1',
      prompt: '   ',
      permission_ceiling: 'read_only',
    });
  });

  // Rejects invalid attachments BEFORE mutating store
  await assert.rejects(
    () =>
      h.service.ownerInvoke('swarm.start', {
        project_id: 'proj_1',
        host_conversation_id: 'conv_1',
        prompt: '',
        attachments: [{ artifact_id: 'art_invalid' }],
        permission_ceiling: 'read_only',
        idempotency_key: 'start_invalid',
      }),
    (err: { code?: string }) => err.code === 'NOT_FOUND',
  );
  assert.equal(h.store.listSwarms('proj_1').length, 0);

  // Start with empty prompt and two attachments
  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_1',
    prompt: '',
    attachments: [{ artifact_id: 'art_img_1' }, { artifact_id: 'art_doc_1' }],
    permission_ceiling: 'read_only',
    idempotency_key: 'start_img_only',
  })) as ReturnType<SwarmStore['snapshot']>;

  await flushMicrotasks();

  assert.equal(h.validatedCalls.length, 2);
  assert.equal(h.validatedCalls[1]!.provider, 'claude');
  assert.deepEqual(h.validatedCalls[1]!.attachments, [
    { artifact_id: 'art_img_1' },
    { artifact_id: 'art_doc_1' },
  ]);

  // Initial board directive stores artifact_ids and safe defaults
  assert.equal(snap.swarm.title, 'Attached files');
  assert.equal(snap.swarm.goal, 'Inspect attached files');
  assert.equal(snap.recent_messages.length, 1);
  assert.equal(snap.recent_messages[0]!.body, 'Please inspect the attached files.');
  assert.deepEqual(snap.recent_messages[0]!.artifact_ids, ['art_img_1', 'art_doc_1']);
  assert.deepEqual(h.store.listSwarmArtifactIds(snap.swarm.id), ['art_img_1', 'art_doc_1']);

  // Coordinator grant includes both swarm attachments and host context artifacts
  assert.equal(h.issuedGrantInputs.length, 1);
  assert.deepEqual(h.issuedGrantInputs[0]!.artifact_ids, [
    'art_img_1',
    'art_doc_1',
    'art_host_prev',
  ]);

  // Main Chat projection receives attachments
  assert.equal(h.attachedMainTurns.length, 1);
  assert.deepEqual(h.attachedMainTurns[0]!.attachments, [
    { artifact_id: 'art_img_1' },
    { artifact_id: 'art_doc_1' },
  ]);

  // Dispatch receives turn attachments and coordinator protocol mentions forwarding
  assert.equal(h.dispatched.length, 1);
  assert.deepEqual(h.dispatched[0]!.attachments, [
    { artifact_id: 'art_img_1' },
    { artifact_id: 'art_doc_1' },
  ]);
  assert.match(
    h.dispatched[0]!.prompt,
    /swarm_spawn\(artifact_ids=\[\.\.\.\]\) or swarm_post\(artifact_ids=\[\.\.\.\]\)/,
  );
  assert.match(h.dispatched[0]!.prompt, /artifact_ids="art_img_1,art_doc_1"/);

  await h.service.close();
});

test('swarm.start passes turn attachments into real Sessions.create input', async () => {
  const h = createAttachmentHarness({ useRealSessionsCreate: true });

  await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_real',
    prompt: 'Check this screenshot',
    attachments: [{ artifact_id: 'art_real_1' }],
    permission_ceiling: 'read_only',
    idempotency_key: 'start_real_session',
  });

  await flushMicrotasks();

  assert.equal(h.sessionCreateInputs.length, 1);
  assert.deepEqual(h.sessionCreateInputs[0]!.attachments, [{ artifact_id: 'art_real_1' }]);
  assert.deepEqual(h.issuedGrantInputs[0]!.artifact_ids, ['art_real_1']);

  await h.service.close();
});

test('swarm.send with attachments delivers them properly and does NOT swallow urgent attachments in a text-only steer', async () => {
  const h = createAttachmentHarness();

  // First turn settles immediately
  h.setDispatch(async (ctx) => {
    if (ctx.prompt.includes('Initial task')) {
      return { outcome: 'succeeded', final_assistant_text: 'Ready for follow-up.' };
    }
    // Second turn stays in-flight (working) until we settle it manually
    return undefined;
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_2',
    prompt: 'Initial task',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_send_test',
  })) as ReturnType<SwarmStore['snapshot']>;

  await flushMicrotasks();
  assert.equal(h.dispatched.length, 1);
  assert.equal(h.dispatched[0]!.attachments, undefined);

  // Send text+image follow-up (enters working turn #2)
  await h.service.ownerInvoke('swarm.send', {
    swarm_id: snap.swarm.id,
    text: 'Look at this error image',
    attachments: [{ artifact_id: 'art_err_1' }],
    idempotency_key: 'send_with_img_1',
  });
  await flushMicrotasks();

  assert.equal(h.dispatched.length, 2);
  assert.deepEqual(h.dispatched[1]!.attachments, [{ artifact_id: 'art_err_1' }]);
  assert.deepEqual(h.issuedGrantInputs[1]!.artifact_ids, ['art_err_1']);
  assert.deepEqual(h.attachedMainTurns[1]!.attachments, [{ artifact_id: 'art_err_1' }]);

  const workingTurn = h.dispatched[1]!;
  const workingMember = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  assert.equal(workingMember.member_state, 'working');

  // While coordinator is WORKING, send an URGENT image-only follow-up!
  await h.service.ownerInvoke('swarm.send', {
    swarm_id: snap.swarm.id,
    text: '',
    attachments: [{ artifact_id: 'art_urgent_img' }],
    priority: 'urgent',
    from_main_chat: true,
    idempotency_key: 'send_urgent_img_only',
  });
  await flushMicrotasks();

  // Must NOT steer via text-only interjectSession because attachments cannot mutate a running grant/turn!
  assert.equal(h.interjectCalls.length, 0);
  assert.equal(h.dispatched.length, 2);

  const memberWhileQueued = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  assert.ok(
    memberWhileQueued.pending_wake_seq > memberWhileQueued.delivered_seq,
    'Urgent attachment message must remain queued for the next fresh turn',
  );

  // Now settle the running turn #2 -> coordinator must automatically wake into turn #3 with art_urgent_img!
  h.service.settleTurn(
    snap.swarm.id,
    SWARM_COORDINATOR_NAME,
    workingTurn.session_id,
    workingTurn.grant_id,
    null,
    {
      outcome: 'succeeded',
      final_assistant_text: 'Done with turn 2.',
    },
  );
  await flushMicrotasks();

  assert.equal(h.dispatched.length, 3);
  assert.deepEqual(h.dispatched[2]!.attachments, [{ artifact_id: 'art_urgent_img' }]);
  assert.deepEqual(h.issuedGrantInputs[2]!.artifact_ids, ['art_err_1', 'art_urgent_img']);
  assert.equal(h.attachedMainTurns[2]!.userText, '');
  assert.deepEqual(h.attachedMainTurns[2]!.attachments, [{ artifact_id: 'art_urgent_img' }]);

  // Verify text-only urgent send while working STILL uses native steer
  await h.service.ownerInvoke('swarm.send', {
    swarm_id: snap.swarm.id,
    text: 'Urgent text-only steer',
    priority: 'urgent',
    idempotency_key: 'send_urgent_text_only',
  });
  await flushMicrotasks();
  assert.equal(h.interjectCalls.length, 1);

  await h.service.close();
});

test('swarm_spawn and swarm_post forward authorized artifact_ids to workers and reject foreign IDs with SCOPE_DENIED', async (t) => {
  const h = createAttachmentHarness();
  t.after(() => h.service.close());

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_3',
    prompt: 'Analyze attached spec',
    attachments: [{ artifact_id: 'art_spec_1' }, { artifact_id: 'art_spec_2' }],
    permission_ceiling: 'read_only',
    idempotency_key: 'start_spawn_attachments',
  })) as ReturnType<SwarmStore['snapshot']>;

  await flushMicrotasks();
  assert.equal(h.dispatched.length, 1);
  const coordGrant = h.getGrant(h.dispatched[0]!.grant_id);
  assert.deepEqual(coordGrant.artifact_ids, ['art_spec_1', 'art_spec_2']);

  // Foreign artifact_id in swarm_spawn must be rejected with SCOPE_DENIED before creating worker
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_spawn', {
        idempotency_key: 'spawn_bad_art',
        name: 'inspector',
        brief: 'Inspect foreign artifact',
        permission: 'read_only',
        artifact_ids: ['art_foreign_999'],
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
  assert.equal(h.store.listMembers(snap.swarm.id).length, 1);

  // Foreign artifact_id in swarm_post must also be rejected with SCOPE_DENIED
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_post', {
        idempotency_key: 'post_bad_art',
        kind: 'directive',
        body: 'Check foreign file',
        mentions: ['coordinator'],
        artifact_ids: ['art_foreign_999'],
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // Authorized artifact_id in swarm_spawn forwards to brief post, worker grant, and worker dispatch
  const spawned = (await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_good_art',
    name: 'reviewer',
    brief: 'Inspect the attached spec diagram',
    permission: 'read_only',
    artifact_ids: ['art_spec_1'],
  })) as { brief_seqs: number[] };

  assert.equal(spawned.brief_seqs.length, 1);
  const briefMsg = h.store
    .readBoardMessages(snap.swarm.id, { from_seq: spawned.brief_seqs[0], to_seq: spawned.brief_seqs[0] })
    .messages[0]!;
  assert.deepEqual(briefMsg.artifact_ids, ['art_spec_1']);

  await flushMicrotasks();
  const workerDispatch = h.dispatched.find((d) => d.member.name === 'reviewer');
  assert.ok(workerDispatch, 'Worker must be dispatched');
  assert.deepEqual(workerDispatch.attachments, [{ artifact_id: 'art_spec_1' }]);
  const workerGrant = h.getGrant(workerDispatch.grant_id);
  assert.ok(workerGrant.artifact_ids?.includes('art_spec_1'));

  // Authorized swarm_post with art_spec_2 delivers to worker after worker settles
  h.service.settleTurn(
    snap.swarm.id,
    'reviewer',
    workerDispatch.session_id,
    workerDispatch.grant_id,
    'coordinator',
    {
      outcome: 'succeeded',
      final_assistant_text: 'Checked spec 1.',
    },
  );
  await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'post_spec_2',
    kind: 'directive',
    body: 'Now check spec 2 as well',
    mentions: ['reviewer'],
    artifact_ids: ['art_spec_2'],
  });
  await h.service.dispatchMemberTurn(snap.swarm.id, 'reviewer');

  const workerDispatches = h.dispatched.filter((d) => d.member.name === 'reviewer');
  assert.equal(workerDispatches.length, 2);
  assert.deepEqual(workerDispatches[1]!.attachments, [{ artifact_id: 'art_spec_2' }]);
  const workerGrant2 = h.getGrant(workerDispatches[1]!.grant_id);
  assert.ok(workerGrant2.artifact_ids?.includes('art_spec_2'));
});

test('Option A conversations.send routes attachment-only and text+attachment follow-ups to open Swarm', async () => {
  const ownerInvokeCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE conversations(id TEXT PRIMARY KEY, deleted_at TEXT, archived_at TEXT);
    CREATE TABLE conversation_turns(id TEXT PRIMARY KEY, conversation_id TEXT);
    INSERT INTO conversations(id, deleted_at, archived_at) VALUES('conv_opt_a', NULL, NULL);
    INSERT INTO conversation_turns(id, conversation_id) VALUES('turn_img_1', 'conv_opt_a');
  `);

  const mockBackend = {
    db,
    conversationGoals: { pauseForUser: () => {} },
    conversationPermissionChanges: new Set<string>(),
    refreshOwnerConversationConfiguration: async () => {},
    swarmService: {
      findOpenSwarmForConversation: (convId: string) =>
        convId === 'conv_opt_a' ? { id: 'swarm_open_1' } : null,
      ownerInvoke: async (method: string, params: Record<string, unknown>) => {
        ownerInvokeCalls.push({ method, params });
        return {};
      },
    },
    conversations: {
      get: (id: string) => ({ id }),
      getTurn: (id: string) => ({ id }),
      activePathLastTurnId: () => 'turn_img_1',
      send: async () => {
        throw new Error('Should have routed to open swarm instead of regular conversations.send');
      },
    },
  };

  await dispatchManagementProcedure(mockBackend as never, 'conversations.send', {
    id: 'turn_img_1',
    conversation_id: 'conv_opt_a',
    expected_revision: 1,
    idempotency_key: 'key_img_only',
    text: '',
    attachments: [{ artifact_id: 'art_opt_a_1' }],
  });

  assert.equal(ownerInvokeCalls.length, 1);
  assert.equal(ownerInvokeCalls[0]!.method, 'swarm.send');
  assert.equal(ownerInvokeCalls[0]!.params.swarm_id, 'swarm_open_1');
  assert.equal(ownerInvokeCalls[0]!.params.text, '');
  assert.deepEqual(ownerInvokeCalls[0]!.params.attachments, [{ artifact_id: 'art_opt_a_1' }]);
  assert.equal(ownerInvokeCalls[0]!.params.from_main_chat, true);
  assert.equal(ownerInvokeCalls[0]!.params.preferred_session_id, 'turn_img_1');
});

test('Conversations.listActiveContextArtifactIds respects context_reset and attachSwarmCoordinatorTurn persists attachments with empty text', () => {
  const db = new DatabaseSync(':memory:');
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
  new Artifacts(db);
  const insertArtifact = db.prepare(
    'INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at,metadata_json) VALUES(?,?,?,?,?,?,?)',
  );
  const artifactCreatedAt = new Date().toISOString();
  insertArtifact.run(
    'art_before_reset',
    'proj_1',
    'D:/tmp/old.txt',
    'sha256:' + 'a'.repeat(64),
    10,
    artifactCreatedAt,
    JSON.stringify({ name: 'old.txt', kind: 'file', mime_type: 'text/plain' }),
  );
  insertArtifact.run(
    'art_after_reset',
    'proj_1',
    'D:/tmp/new.png',
    'sha256:' + 'b'.repeat(64),
    20,
    artifactCreatedAt,
    JSON.stringify({ name: 'new.png', kind: 'image', mime_type: 'image/png' }),
  );
  insertArtifact.run(
    'art_swarm_turn',
    'proj_1',
    'D:/tmp/swarm.png',
    'sha256:' + 'c'.repeat(64),
    30,
    artifactCreatedAt,
    JSON.stringify({ name: 'swarm.png', kind: 'image', mime_type: 'image/png' }),
  );

  const conversations = new Conversations(
    db,
    {
      subscribe: () => () => {},
      live: new Map(),
      conversationRuntimes: {},
    } as never,
    {
      get: () => ({
        id: 'prof_1',
        provider: 'claude',
        node_id: 'local',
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

  const created = conversations.create({
    id: 'conv_ctx_1',
    project_id: 'proj_1',
    agent_profile_id: 'prof_1',
    expected_profile_revision: 1,
  });

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO conversation_turns(
       id,conversation_id,key,request_hash,text,status,parent_session_id,
       context_reset,created_at,updated_at,attachments_json,kind
     ) VALUES(?,?,?,?,?,'succeeded',NULL,0,?,?,?,'message')`,
  ).run(
    't1',
    created.id,
    'k1',
    'h1',
    'before reset',
    now,
    now,
    JSON.stringify([{ artifact_id: 'art_before_reset' }]),
  );
  db.prepare(
    `INSERT INTO conversation_turns(
       id,conversation_id,key,request_hash,text,status,parent_session_id,
       context_reset,created_at,updated_at,attachments_json,kind
     ) VALUES(?,?,?,?,?,'succeeded','t1',1,?,?,?,'message')`,
  ).run(
    't2',
    created.id,
    'k2',
    'h2',
    'after reset',
    now,
    now,
    JSON.stringify([{ artifact_id: 'art_after_reset' }]),
  );

  assert.deepEqual(conversations.listActiveContextArtifactIds(created.id), ['art_after_reset']);

  // attachSwarmCoordinatorTurn with empty userText and attachments persists attachments cleanly
  conversations.attachSwarmCoordinatorTurn({
    conversationId: created.id,
    sessionId: 't_swarm_1',
    grantId: 'grant_1',
    userText: '',
    swarm: { swarm_id: 'swarm_1', role: 'coordinator', phase: 'dispatch' },
    attachments: [{ artifact_id: 'art_swarm_turn' }],
  });

  const turn = conversations.getTurn('t_swarm_1');
  assert.equal(turn.text, '');
  assert.equal(turn.attachments.length, 1);
  assert.equal(turn.attachments[0]!.artifact_id, 'art_swarm_turn');
  assert.deepEqual(conversations.listActiveContextArtifactIds(created.id), [
    'art_after_reset',
    'art_swarm_turn',
  ]);
});
