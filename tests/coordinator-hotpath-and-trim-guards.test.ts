import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { ConversationCalls } from '../packages/coordinator/src/conversation-calls.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes as CoordinatorNodes } from '../packages/coordinator/src/nodes.ts';
import { dispatchManagementProcedure } from '../packages/coordinator/src/backend-dispatch.ts';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const names = (prefix: string, count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => prefix + '-' + (i + from));

function runtimeTrimFixture(t: TestContext) {
  const configuration = {
    id: 'vps',
    remote_platform: 'linux',
    remote_root: '/owned',
    username: 'root',
    execution_user: 'dev',
  };
  const nodes = {
    live: new Map([['vps', {}]]),
    config: () => configuration,
  } as unknown as Nodes;
  const pool = new ConversationRuntimes(nodes, 8, { localIdleTimeoutMs: null });
  const internal = pool as any;
  const live = new Set<string>();
  const denied = new Set<string>();
  const stopping: string[] = [];
  const retired: string[] = [];
  const ended = deferred();
  const started = Date.now() - 1_000_000;
  let clock = 0;

  pool.isSessionLive = (id) => live.has(id);
  pool.canHibernateRuntime = ({ conversationId, sessionId }) =>
    sessionId && live.has(sessionId)
      ? { allowed: false, reason: 'turn_unsettled' }
      : { allowed: !denied.has(conversationId), reason: 'test' };
  pool.onResidentRetired = (retirement) => retired.push(retirement.conversation_id);

  const add = (key: string, node = 'local', patch: Record<string, unknown> = {}) => {
    const stop = async () => {
      stopping.push(key);
      return true;
    };
    const remote = node !== 'local';
    const entry: any = {
      key,
      node,
      provider: 'codex',
      directory: '/runtime/' + key,
      lease: 'lease-' + key,
      durable: remote,
      alive: true,
      preparing: false,
      closing: undefined,
      transportLost: false,
      active: undefined,
      nativeMcpSupported: true,
      controlVersion: 3,
      nodeBinding: null,
      mcpUncertain: false,
      ...(remote ? { observerConnected: true, idleRetirementSupported: true } : {}),
      idleAt: started + ++clock,
      lastSessionId: 'turn-' + key,
      completedNativeId: 'native-' + key,
      host: { config: { workspace: { id: 'project' } }, shutdownHooks: new Set() },
      shutdown: async () => {},
      readyReject: () => {},
      transport: remote ? { closeIfIdle: stop, close: async () => {} } : { close: stop },
      ...patch,
    };
    internal.entries.set(key, entry);
    return entry;
  };

  const settle = (key: string) => {
    const entry = internal.entries.get(key);
    live.delete(entry.lastSessionId);
    pool.requestIdleTrim(entry.node);
  };

  const trimmed = () =>
    Promise.all([...internal.idleTrims.values()].map((trim: any) => trim.running));

  t.after(async () => {
    ended.resolve();
    internal.entries.clear();
    await pool.close();
  });

  return {
    pool,
    internal,
    denied,
    stopping,
    retired,
    add,
    settle,
    trimmed,
    keys: () => [...internal.entries.keys()] as string[],
  };
}

function coordinatorDbFixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE IF NOT EXISTS management_events(kind TEXT, payload_json TEXT, created_at TEXT);',
  );
  const nodes = new CoordinatorNodes(db);
  const sessions = new Sessions(db, nodes);
  const profiles = new AgentProfiles(db);
  profiles.create({
    id: 'profile-main',
    name: 'Main Claude',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
  });
  profiles.create({
    id: 'profile-peer',
    name: 'Peer Codex',
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
  });
  const conversations = new Conversations(db, sessions, profiles, {
    assertProject() {},
    host() {
      throw Object.assign(new Error('Closed'), { code: 'PROJECT_CLOSED' });
    },
    async validate() {},
    async issueGrant() {
      throw new Error('No execution expected');
    },
    async abandonGrant() {},
    launch() {
      throw new Error('No execution expected');
    },
  } as any);
  const calls = new ConversationCalls(db, conversations, sessions, profiles, {
    host() {
      return { closed: true } as any;
    },
  });

  t.after(async () => {
    await sessions.close();
    db.close();
  });

  return { db, sessions, profiles, conversations, calls };
}

test('mcpMaintenance excludes its process from idleOnly eviction and triggers requestIdleTrim on completion', async (t) => {
  for (const kind of ['reconnect', 'reload', 'oauth'] as const) {
    await t.test(`native MCP ${kind} guard and release trim`, async (sub) => {
      const f = runtimeTrimFixture(sub);
      f.pool.isSidecarConversation = (id) => id === 'side-mcp';
      for (const key of names('chat', 8)) f.add(key);
      f.add('side-mcp');

      const commandGate = deferred<any>();
      f.internal.nativeMcpCommand = async () => commandGate.promise;

      const controller = new AbortController();
      const op =
        kind === 'reconnect'
          ? f.pool.reconnectNativeMcp(
              'side-mcp',
              'turn-side-mcp',
              'native-side-mcp',
              'req-1',
              'crossnode',
              () => {},
              controller.signal,
            )
          : kind === 'reload'
            ? f.pool.reloadNativeMcp(
                'side-mcp',
                'turn-side-mcp',
                'native-side-mcp',
                'req-1',
                () => {},
                controller.signal,
              )
            : f.pool.startNativeMcpOAuth(
                'side-mcp',
                'turn-side-mcp',
                'native-side-mcp',
                'req-1',
                'crossnode',
                () => {},
                controller.signal,
              );

      assert.ok(
        f.internal.entries.get('side-mcp').mcpMaintenance,
        'mcpMaintenance guard must be active while native MCP command is in flight',
      );

      // While side-mcp is in mcpMaintenance, settling another turn must NOT evict any of the 8 healthy idle chats.
      f.settle('chat-7');
      await f.trimmed();
      assert.deepEqual(
        f.retired,
        [],
        'an entry under mcpMaintenance must not consume idle quota and evict another idle conversation',
      );

      // Once mcpMaintenance finishes, its finally block must trigger requestIdleTrim and retire the excess side-mcp entry.
      commandGate.resolve(
        kind === 'reload'
          ? { status: 'reloaded', native_session_id: 'native-side-mcp' }
          : kind === 'oauth'
            ? {
                status: 'completed',
                native_session_id: 'native-side-mcp',
                server_name: 'crossnode',
              }
            : {
                status: 'reconnected',
                native_session_id: 'native-side-mcp',
                server_name: 'crossnode',
              },
      );
      await op;
      await f.trimmed();

      assert.deepEqual(f.retired, ['side-mcp']);
      assert.deepEqual(f.keys(), names('chat', 8));
    });
  }

  await t.test('rejected mcpMaintenance still releases guard and triggers idle trim', async (sub) => {
    const f = runtimeTrimFixture(sub);
    f.pool.isSidecarConversation = (id) => id === 'side-mcp-err';
    for (const key of names('chat', 8)) f.add(key);
    f.add('side-mcp-err');

    const commandGate = deferred<any>();
    f.internal.nativeMcpCommand = async () => commandGate.promise;

    const op = f.pool.reconnectNativeMcp(
      'side-mcp-err',
      'turn-side-mcp-err',
      'native-side-mcp-err',
      'req-err',
      'crossnode',
      () => {},
      new AbortController().signal,
    );
    f.settle('chat-7');
    await f.trimmed();
    assert.deepEqual(f.retired, []);

    commandGate.reject(new Error('transport failed'));
    await assert.rejects(op, /transport failed/);
    await f.trimmed();

    assert.deepEqual(f.retired, ['side-mcp-err']);
    assert.deepEqual(f.keys(), names('chat', 8));
  });
});

test('backend-dispatch permission and fork guard release schedules idle trim for the guarded conversation node', async (t) => {
  const f = runtimeTrimFixture(t);
  const permissionChanges = new Set<string>();
  const forksInFlight = new Set<string>();
  f.pool.canHibernateRuntime = ({ conversationId }) =>
    permissionChanges.has(conversationId) || forksInFlight.has(conversationId)
      ? { allowed: false, reason: 'host_or_permission_transition' }
      : { allowed: !f.denied.has(conversationId), reason: 'test' };

  f.add('guarded');
  f.add('fork-source');
  f.denied.add('fork-source');
  for (const key of names('blocked', 8)) {
    f.add(key);
    f.denied.add(key);
  }

  // Simulate permission transition holding 'guarded' while another turn settles.
  permissionChanges.add('guarded');
  f.settle('blocked-7');
  await f.trimmed();
  assert.deepEqual(f.retired, []);
  permissionChanges.delete('guarded');

  const baseConv = {
    id: 'guarded',
    project_id: 'p',
    revision: 1,
    runtime_options: {},
    settings: {
      authorization: { permission_mode: 'read_only' },
      native_controls: {},
      disabled_extension_ids: [],
    },
    agent_profile: { provider: 'codex', node_id: 'local' },
    active_session_id: null,
    archived: false,
    deleted: false,
    forked: false,
    native_fork_pending: false,
  };
  const updatedConv = {
    ...baseConv,
    revision: 2,
    settings: {
      ...baseConv.settings,
      authorization: { permission_mode: 'auto' },
    },
  };
  const mockDb = new DatabaseSync(':memory:');
  mockDb.exec(
    'CREATE TABLE conversation_turns(id TEXT PRIMARY KEY, conversation_id TEXT, grant_id TEXT);' +
      'CREATE TABLE agent_sessions(id TEXT PRIMARY KEY, grant_id TEXT);',
  );
  t.after(() => mockDb.close());

  const mockBackend: any = {
    db: mockDb,
    assertConversationInput() {},
    conversationPermissionChanges: permissionChanges,
    conversationForksInFlight: forksInFlight,
    conversationGoals: { pauseForUser() {} },
    requireOpen: () => ({ store: { revoke() {} }, revokeGrant: async () => {} }),
    conversations: {
      get: () => baseConv,
      update: () => updatedConv,
      assertNoActiveTurnForUpdate() {},
      forkConversation: async () => ({ ...baseConv, id: 'forked-child' }),
    },
    extensions: { closeSession: async () => {}, closeIdleExcluded: async () => {} },
    swarmService: {},
    sessions: {
      conversationRuntimes: f.pool,
    },
    prepareFreshClaudeConversation: async () => {},
  };

  await dispatchManagementProcedure(mockBackend, 'conversations.update', {
    conversation_id: 'guarded',
    expected_revision: 1,
    settings: updatedConv.settings,
  });
  await f.trimmed();
  assert.deepEqual(f.retired, ['guarded'], 'permission transition finally triggers idle trim');

  // Release 'fork-source' from denied and verify fork transition guard release triggers idle trim.
  f.retired.length = 0;
  f.denied.delete('fork-source');
  forksInFlight.add('fork-source');
  f.settle('blocked-7');
  await f.trimmed();
  assert.deepEqual(f.retired, []);
  forksInFlight.delete('fork-source');

  await dispatchManagementProcedure(mockBackend, 'conversations.fork', {
    conversation_id: 'fork-source',
  });
  await f.trimmed();
  assert.deepEqual(f.retired, ['fork-source'], 'fork transition finally triggers idle trim');
});

test('Conversations.getTurn returns exact input_anchors in streaming and persisted states without 200KB projection_json stringify/parse', (t) => {
  const f = coordinatorDbFixture(t);
  f.conversations.create({
    id: 'chat-hot',
    project_id: 'proj-1',
    agent_profile_id: 'profile-main',
    expected_profile_revision: 1,
  });

  const hugeBody = 'X'.repeat(210_000);
  const persistedAnchors = [
    { id: 'anc-db-1', offset: 42, text: 'first steer' },
    { id: 'anc-db-2', offset: 1024 },
  ];
  const persistedProjectionJson = JSON.stringify({
    text: hugeBody,
    truncated: false,
    characters: hugeBody.length,
    input_anchors: persistedAnchors,
  });

  const now = '2027-01-02T00:00:00.000Z';
  f.db
    .prepare(
      `INSERT INTO conversation_turns(
         id,conversation_id,key,request_hash,text,assistant_text,projection_json,status,context_reset,output_truncated,created_at,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,0,0,?,?)`,
    )
    .run(
      'turn-persisted',
      'chat-hot',
      'k-persisted',
      'h-persisted',
      'hello',
      hugeBody,
      persistedProjectionJson,
      'succeeded',
      now,
      now,
    );

  f.db
    .prepare(
      `INSERT INTO conversation_turns(
         id,conversation_id,key,request_hash,text,assistant_text,projection_json,status,context_reset,output_truncated,created_at,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,0,0,?,?)`,
    )
    .run(
      'turn-empty-proj',
      'chat-hot',
      'k-empty',
      'h-empty',
      'hello empty',
      'short answer',
      '',
      'succeeded',
      now,
      now,
    );

  f.db
    .prepare(
      `INSERT INTO conversation_turns(
         id,conversation_id,key,request_hash,text,assistant_text,projection_json,status,context_reset,output_truncated,created_at,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,0,0,?,?)`,
    )
    .run(
      'turn-live',
      'chat-hot',
      'k-live',
      'h-live',
      'stream prompt',
      'stale prefix',
      persistedProjectionJson,
      'running',
      now,
      now,
    );

  const liveStreamBody = 'L'.repeat(215_000);
  const liveAnchors = [{ id: 'anc-live-1', offset: 12, text: 'live interjection' }];
  (f.conversations as any).liveProjections.set('turn-live', {
    conversationId: 'chat-hot',
    provider: 'claude',
    projection: {
      text: liveStreamBody,
      truncated: true,
      characters: liveStreamBody.length,
      input_anchors: liveAnchors,
    },
    lastSavedText: 'stale prefix',
    lastSavedTruncated: false,
    lastSavedJson: persistedProjectionJson,
    dirty: true,
    lastFlushedAt: 0,
    lastConversationTouchAt: 0,
    flushTimer: null,
  });

  const origParse = JSON.parse;
  const origStringify = JSON.stringify;
  let largeJsonParseCount = 0;
  let largeJsonStringifyCount = 0;
  const parseMock = t.mock.method(JSON, 'parse', (text: string, reviver?: any) => {
    if (typeof text === 'string' && text.length >= 50_000) largeJsonParseCount++;
    return origParse(text, reviver);
  });
  const stringifyMock = t.mock.method(JSON, 'stringify', (value: any, replacer?: any, space?: any) => {
    const out = origStringify(value, replacer, space);
    if (typeof out === 'string' && out.length >= 50_000) largeJsonStringifyCount++;
    return out;
  });

  // 1) Streaming dirty turn: reads directly from memory without stringifying/parsing 200KB projection
  const liveTurn = f.conversations.getTurn('turn-live');
  assert.equal(liveTurn.assistant_text.length, liveStreamBody.length);
  assert.equal(liveTurn.output_truncated, true);
  assert.deepEqual(liveTurn.input_anchors, liveAnchors);
  assert.equal(largeJsonStringifyCount, 0, 'streaming getTurn must not JSON.stringify 200KB projection');
  assert.equal(largeJsonParseCount, 0, 'streaming getTurn must not JSON.parse 200KB projection_json');

  // Returned anchors must be isolated from mutating internal liveProjections state
  liveTurn.input_anchors![0]!.offset = 999_999;
  assert.equal(f.conversations.getTurn('turn-live').input_anchors![0]!.offset, 12);

  // 2) Persisted turn: extracts only $.input_anchors in SQLite without parsing 200KB projection_json in JS
  const persistedTurn = f.conversations.getTurn('turn-persisted');
  assert.equal(persistedTurn.assistant_text.length, hugeBody.length);
  assert.deepEqual(persistedTurn.input_anchors, persistedAnchors);
  assert.equal(largeJsonStringifyCount, 0);
  assert.equal(largeJsonParseCount, 0, 'persisted getTurn must not JSON.parse 200KB projection_json');

  // 3) Empty/null projection_json safely yields []
  const emptyProjTurn = f.conversations.getTurn('turn-empty-proj');
  assert.deepEqual(emptyProjTurn.input_anchors, []);

  parseMock.mock.restore();
  stringifyMock.mock.restore();
});

test('ConversationCalls.hydrateSeat counts succeededCalls via SQL without O(N) getTurn loop while preserving unknown reconciliation', (t) => {
  const f = coordinatorDbFixture(t);
  f.conversations.create({
    id: 'host-chat',
    project_id: 'proj-1',
    agent_profile_id: 'profile-main',
    expected_profile_revision: 1,
  });
  f.conversations.create({
    id: 'sidecar-chat',
    project_id: 'proj-1',
    agent_profile_id: 'profile-peer',
    expected_profile_revision: 1,
  });
  f.db
    .prepare('UPDATE conversations SET sidecar_of=? WHERE id=?')
    .run('host-chat', 'sidecar-chat');

  const baseTime = Date.parse('2027-01-02T01:00:00.000Z');
  f.db
    .prepare(
      `INSERT INTO conversation_call_seats(
         id,project_id,host_conversation_id,agent_profile_id,sidecar_conversation_id,created_at,updated_at
       ) VALUES('seat-1','proj-1','host-chat','profile-peer','sidecar-chat',?,?)`,
    )
    .run(new Date(baseTime).toISOString(), new Date(baseTime).toISOString());

  const seedCallRun = (
    index: number,
    turnStatus: string | null,
    sessionStatus?: string | null,
  ) => {
    const callId = `call-${String(index).padStart(2, '0')}`;
    const turnId = `side-turn-${String(index).padStart(2, '0')}`;
    const ts = new Date(baseTime + index * 1000).toISOString();
    if (turnStatus !== null) {
      f.db
        .prepare(
          `INSERT INTO conversation_turns(
             id,conversation_id,key,request_hash,text,assistant_text,status,context_reset,output_truncated,created_at,updated_at
           ) VALUES(?,'sidecar-chat',?,?,?,'reply',?,0,0,?,?)`,
        )
        .run(turnId, `tk-${index}`, `th-${index}`, `ask ${index}`, turnStatus, ts, ts);
    }
    if (sessionStatus) {
      f.db
        .prepare(
          `INSERT INTO agent_sessions(
             id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at
           ) VALUES(?,'proj-1','local','g','codex',?,?,'{}',?,?,?, ?, ?)`,
        )
        .run(
          turnId,
          `sk-${index}`,
          `sh-${index}`,
          sessionStatus,
          `native-${index}`,
          JSON.stringify({ model_started: true }),
          ts,
          ts,
        );
    }
    f.db
      .prepare(
        `INSERT INTO conversation_call_runs(
           id,batch_id,project_id,host_conversation_id,seat_id,sidecar_conversation_id,sidecar_turn_id,
           agent_profile_id,anchor_turn_id,order_index,included,runtime_options_json,permission_mode,
           created_at,updated_at,key,request_hash
         ) VALUES(?,?,'proj-1','host-chat','seat-1','sidecar-chat',?,'profile-peer',NULL,?,1,'{}','read_only',?,?,?,?)`,
      )
      .run(callId, `batch-${index}`, turnId, index, ts, ts, `ck-${index}`, `ch-${index}`);
    return { callId, turnId };
  };

  // 10 succeeded, 3 failed, 2 cancelled, 1 running, 1 unrecorded turn row
  for (let i = 1; i <= 10; i++) seedCallRun(i, 'succeeded', 'succeeded');
  for (let i = 11; i <= 13; i++) seedCallRun(i, 'failed', 'failed');
  for (let i = 14; i <= 15; i++) seedCallRun(i, 'cancelled', 'cancelled');
  seedCallRun(16, 'running', 'running');
  const lastNormal = seedCallRun(17, null, null);

  const getTurnSpy = t.mock.method(f.conversations, 'getTurn');

  // dismissSeat invokes hydrateSeat directly: 0 getTurn calls needed when no turn is 'unknown'
  const seatSummary = f.calls.dismissSeat({
    conversation_id: 'host-chat',
    seat_id: 'seat-1',
  });
  assert.equal(getTurnSpy.mock.callCount(), 0, 'hydrateSeat must not call getTurn for settled/active non-unknown turns');
  assert.equal(seatSummary.succeeded_calls, 10);
  assert.equal(seatSummary.dismissed, true);
  assert.equal(seatSummary.in_audience, false);
  assert.equal(seatSummary.last_call_id, lastNormal.callId);

  // Add 2 'unknown' turns: one stays 'unknown', one reconciles to 'succeeded' via legacy Claude compact recovery
  const stillUnknown = seedCallRun(18, 'unknown', 'unknown');
  const reconciledTs = new Date(baseTime + 19_000).toISOString();
  f.db
    .prepare(
      `INSERT INTO conversation_turns(
         id,conversation_id,key,request_hash,text,assistant_text,status,kind,context_reset,output_truncated,created_at,updated_at
       ) VALUES('side-turn-19','sidecar-chat','tk-19','th-19','/compact','compacted','unknown','compact',1,0,?,?)`,
    )
    .run(reconciledTs, reconciledTs);
  f.db
    .prepare(
      `INSERT INTO agent_sessions(
         id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at
       ) VALUES('side-turn-19','proj-1','local','g','claude','sk-19','sh-19',?,'unknown','native-compact-19',?,?,?)`,
    )
    .run(
      JSON.stringify({ control: 'compact' }),
      JSON.stringify({
        final_event: {
          status: 'completed',
          native_session_id: 'native-compact-19',
          native: {
            type: 'result',
            local_command: 'compact',
            subtype: 'success',
            is_error: false,
            queued_turn_count: 0,
          },
        },
      }),
      reconciledTs,
      reconciledTs,
    );
  f.db
    .prepare(
      `INSERT INTO session_events(session_id,seq,kind,payload_json,created_at)
       VALUES('side-turn-19',1,'turn.finished',?,?)`,
    )
    .run(
      JSON.stringify({
        status: 'completed',
        native_session_id: 'native-compact-19',
      }),
      reconciledTs,
    );
  f.db
    .prepare(
      `INSERT INTO conversation_call_runs(
         id,batch_id,project_id,host_conversation_id,seat_id,sidecar_conversation_id,sidecar_turn_id,
         agent_profile_id,anchor_turn_id,order_index,included,runtime_options_json,permission_mode,
         created_at,updated_at,key,request_hash
       ) VALUES('call-19','batch-19','proj-1','host-chat','seat-1','sidecar-chat','side-turn-19','profile-peer',NULL,19,1,'{}','read_only',?,?,'ck-19','ch-19')`,
    )
    .run(reconciledTs, reconciledTs);

  getTurnSpy.mock.resetCalls();
  const afterUnknown = f.calls.dismissSeat({
    conversation_id: 'host-chat',
    seat_id: 'seat-1',
  });
  assert.deepEqual(
    getTurnSpy.mock.calls.map((c) => c.arguments[0]),
    [stillUnknown.turnId, 'side-turn-19'],
    'hydrateSeat calls getTurn ONLY for unknown turns needing reconciliation',
  );
  assert.equal(afterUnknown.succeeded_calls, 11);
  assert.equal(afterUnknown.last_call_id, 'call-19');

  // Verify calls.list only calls getTurn once per existing run (for hydrateRun) + 2 unknown turns in hydrateSeat, not 2*N
  getTurnSpy.mock.resetCalls();
  const listed = f.calls.list({ conversation_id: 'host-chat' });
  assert.equal(listed.calls.length, 19);
  assert.equal(listed.seats[0]?.succeeded_calls, 11);
  // 18 existing turns in hydrateRun + 2 unknown turns in hydrateSeat = 20 (vs 18 + 19 = 37 previously)
  assert.equal(getTurnSpy.mock.callCount(), 20);
});
