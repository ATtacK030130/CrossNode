import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import {
  dashboardCacheReadingSchema,
  dashboardContextBreakdownSchema,
  type DashboardUpdate,
} from '../packages/contracts/src/dashboard.ts';
import {
  dashboardGetSchema,
  dashboardProcedures,
  dashboardTargetSchema,
} from '../packages/coordinator/src/dashboard-contracts.ts';
import {
  Dashboard,
  type SwarmMemberTelemetryTarget,
} from '../packages/coordinator/src/dashboard.ts';

const ALL_7_PROVIDERS: readonly DashboardUpdate['provider'][] = [
  'claude',
  'codex',
  'dsh',
  'antigravity',
  'minimax',
  'grok',
  'zcode',
];

const TIME = '2026-12-10T10:00:00.000Z';

function createFixture(options?: {
  withSwarmPort?: boolean;
  contextBreakdownHints?: ConstructorParameters<typeof Dashboard>[1]['contextBreakdownHints'];
  initialContext?: ConstructorParameters<typeof Dashboard>[1]['initialContext'];
}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agent_sessions(
      id TEXT PRIMARY KEY,
      project_id TEXT,
      node_id TEXT,
      provider TEXT,
      status TEXT,
      native_session_id TEXT,
      agent_profile_json TEXT,
      request_json TEXT
    );
    CREATE TABLE team_jobs(team_id TEXT, member_id TEXT, session_id TEXT, status TEXT, created_at TEXT);
    CREATE TABLE conversation_branch_heads(conversation_id TEXT, branch_id TEXT);
    CREATE TABLE conversation_branches(id TEXT, conversation_id TEXT, path_json TEXT);
    CREATE TABLE conversation_turns(
      id TEXT,
      conversation_id TEXT,
      sequence INTEGER,
      parent_session_id TEXT,
      context_reset INTEGER,
      context_json TEXT,
      kind TEXT
    );
    CREATE TABLE token_usage_entries(
      session_id TEXT,
      entry_key TEXT,
      input_tokens INTEGER,
      cache_read_tokens INTEGER,
      cache_write_tokens INTEGER,
      calls INTEGER,
      observed_at TEXT
    );
  `);

  const profiles: Record<string, any> = {};
  for (const provider of ALL_7_PROVIDERS) {
    profiles[`prof_${provider}`] = {
      id: `prof_${provider}`,
      name: `Profile ${provider}`,
      provider,
      node_id: 'local',
      executable: process.execPath,
      executable_args: [],
      environment_keys: [],
      model: `${provider}-model-v1`,
      revision: 1,
      created_at: TIME,
      updated_at: TIME,
      archived_at: null,
    };
  }
  profiles.prof_extra_fields = {
    id: 'prof_extra_fields',
    name: 'Profile With Extra Fields',
    provider: 'grok',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [],
    environment_keys: [],
    model: 'grok-base-v1',
    unknown_future_flag: { nested: true },
    revision: 1,
    created_at: TIME,
    updated_at: TIME,
    archived_at: null,
  };

  const chats: Record<string, any> = {
    host_conv: {
      id: 'host_conv',
      project_id: 'p',
      agent_profile_id: 'prof_claude',
      agent_profile: profiles.prof_claude,
      runtime_options: { model: 'claude-host-override' },
      active_session_id: 'sess_host',
      last_session_id: 'sess_host',
    },
  };

  const members = new Map<string, SwarmMemberTelemetryTarget>();
  const memberKey = (swarmId: string, memberName: string) => `${swarmId}::${memberName}`;

  const service = new Dashboard(db, {
    project: (projectId) => {
      if (projectId !== 'p' && projectId !== 'other_proj') {
        throw new CrossnodeError('NOT_FOUND', 'Project not found.');
      }
      return { id: projectId };
    },
    conversation: (id) => {
      const chat = chats[id];
      if (!chat) throw new CrossnodeError('NOT_FOUND', 'Conversation not found.');
      return chat;
    },
    teamConversation: () => {
      throw new Error('unused');
    },
    profile: (id) => {
      const prof = profiles[id];
      if (!prof) throw new CrossnodeError('NOT_FOUND', `Profile ${id} not found.`);
      return prof;
    },
    ...(options?.initialContext ? { initialContext: options.initialContext } : {}),
    ...(options?.contextBreakdownHints ? { contextBreakdownHints: options.contextBreakdownHints } : {}),
    ...(options?.withSwarmPort !== false
      ? {
          swarmMemberTelemetry: ({ swarmId, memberName }) =>
            members.get(memberKey(swarmId, memberName)) ?? null,
        }
      : {}),
  });

  const registerMember = (target: SwarmMemberTelemetryTarget) => {
    members.set(memberKey(target.swarmId, target.memberName), target);
  };

  const insertSession = (
    id: string,
    provider: DashboardUpdate['provider'],
    opts?: {
      projectId?: string;
      profileId?: string;
      status?: string;
      nativeSessionId?: string | null;
      model?: string;
      frozenRuntime?: Record<string, unknown>;
    },
  ) => {
    const profileId = opts?.profileId ?? `prof_${provider}`;
    const model = opts?.model ?? `${provider}-model-v1`;
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)').run(
      id,
      opts?.projectId ?? 'p',
      'local',
      provider,
      opts?.status ?? 'succeeded',
      opts?.nativeSessionId === undefined ? `native-${id}` : opts.nativeSessionId,
      JSON.stringify({
        profile_id: profileId,
        provider,
        node_id: 'local',
        executable: process.execPath,
        executable_args: [],
        model,
        ...(opts?.frozenRuntime ? { runtime: opts.frozenRuntime } : {}),
      }),
      JSON.stringify({ model, agent_profile_id: profileId }),
    );
  };

  const insertTurn = (
    id: string,
    conversationId: string,
    sequence: number,
    parentSessionId: string | null,
    context?: Record<string, unknown>,
    kind = 'message',
  ) => {
    db.prepare('INSERT INTO conversation_turns VALUES(?,?,?,?,?,?,?)').run(
      id,
      conversationId,
      sequence,
      parentSessionId,
      0,
      context ? JSON.stringify(context) : null,
      kind,
    );
  };

  const insertUsage = (
    sessionId: string,
    input: number,
    cacheRead: number,
    cacheWrite: number,
    calls = 1,
    entryKey = 'e1',
  ) => {
    db.prepare('INSERT INTO token_usage_entries VALUES(?,?,?,?,?,?,?)').run(
      sessionId,
      entryKey,
      input,
      cacheRead,
      cacheWrite,
      calls,
      TIME,
    );
  };

  return { db, service, profiles, chats, registerMember, insertSession, insertTurn, insertUsage };
}

test('dashboard-contracts validates swarm_id and swarm_member_name pairing and rejects auto_compact', () => {
  for (const schema of [
    dashboardGetSchema,
    dashboardTargetSchema,
    dashboardProcedures['dashboard.get'],
    dashboardProcedures['dashboard.quota.refresh'],
  ]) {
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        conversation_id: 'host_conv',
        swarm_id: 'sw_1',
        swarm_member_name: 'worker-1',
      }).success,
      true,
    );
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        swarm_id: 'sw_1',
        swarm_member_name: '  worker-1  ',
      }).success,
      true,
    );
    // Supplying only one of swarm_id / swarm_member_name is rejected.
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        conversation_id: 'host_conv',
        swarm_id: 'sw_1',
      }).success,
      false,
    );
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        conversation_id: 'host_conv',
        swarm_member_name: 'worker-1',
      }).success,
      false,
    );
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        swarm_id: 'sw_1',
      }).success,
      false,
    );
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        swarm_member_name: 'worker-1',
      }).success,
      false,
    );
    // Blank or overlong swarm_member_name rejected.
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        swarm_id: 'sw_1',
        swarm_member_name: '   ',
      }).success,
      false,
    );
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        swarm_id: 'sw_1',
        swarm_member_name: 'a'.repeat(65),
      }).success,
      false,
    );
    // Cannot combine swarm target with team_conversation_id or session_id.
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        team_conversation_id: 'team_1',
        swarm_id: 'sw_1',
        swarm_member_name: 'worker-1',
      }).success,
      false,
    );
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        session_id: 'sess_1',
        swarm_id: 'sw_1',
        swarm_member_name: 'worker-1',
      }).success,
      false,
    );
    // Strictly rejects unknown auto_compact field.
    assert.equal(
      schema.safeParse({
        project_id: 'p',
        conversation_id: 'host_conv',
        auto_compact: true,
      }).success,
      false,
    );
  }
});

test('dashboard.get with swarm_id + swarm_member_name resolves worker telemetry and isolates cache/continuity from host', (t) => {
  const hintQueries: Array<Record<string, unknown>> = [];
  const f = createFixture({
    contextBreakdownHints: (q) => {
      hintQueries.push({ ...q });
      return { system_prompt_tokens: 3000 };
    },
  });
  t.after(() => f.db.close());

  // Host conversation (Claude) has its own session, context, speed, quota, and cache turns.
  f.insertSession('sess_host_prev', 'claude', {
    nativeSessionId: 'native-host',
    model: 'claude-host-override',
  });
  f.insertSession('sess_host', 'claude', {
    nativeSessionId: 'native-host',
    model: 'claude-host-override',
  });
  f.insertTurn('sess_host_prev', 'host_conv', 1, null);
  f.insertTurn('sess_host', 'host_conv', 2, 'sess_host_prev', { resume_from: 'sess_host_prev' });
  f.insertUsage('sess_host_prev', 500, 9500, 0, 2);
  f.insertUsage('sess_host', 100, 9900, 0, 1);

  f.service.observe(
    'sess_host',
    {
      version: 1,
      provider: 'claude',
      observed_at: TIME,
      native_session_id: 'native-host',
      model: 'claude-host-override',
      context: {
        used_tokens: 90_000,
        window_tokens: 200_000,
        used_percent: 45,
        quality: 'reported',
      },
      speed: {
        tokens_per_second: 120,
        output_tokens: 1200,
        duration_ms: 10_000,
        quality: 'reported',
        phase: 'complete',
        basis: 'generation',
      },
      quota: {
        status: 'available',
        account_key: 'claude-host-acct',
        windows: [{ id: 'primary', unit: 'percent', used_percent: 88 }],
      },
    },
    TIME,
  );

  // Worker (Codex) has two sessions sharing its own native_session_id chain.
  f.insertSession('sess_worker_1', 'codex', {
    nativeSessionId: 'native-worker-chain',
    model: 'codex-worker-v2',
  });
  f.insertSession('sess_worker_2', 'codex', {
    nativeSessionId: 'native-worker-chain',
    model: 'codex-worker-v2',
  });
  f.insertUsage('sess_worker_1', 200, 600, 200, 1);
  f.insertUsage('sess_worker_2', 100, 900, 0, 1);

  f.service.observe(
    'sess_worker_2',
    {
      version: 1,
      provider: 'codex',
      observed_at: TIME,
      native_session_id: 'native-worker-chain',
      model: 'codex-worker-v2',
      context: {
        used_tokens: 18_000,
        window_tokens: 128_000,
        used_percent: (18_000 / 128_000) * 100,
        quality: 'reported',
      },
      speed: {
        tokens_per_second: 42.5,
        output_tokens: 425,
        duration_ms: 10_000,
        quality: 'reported',
        phase: 'complete',
        basis: 'generation',
      },
      quota: {
        status: 'available',
        account_key: 'codex-worker-acct',
        windows: [{ id: 'primary', unit: 'percent', used_percent: 17 }],
      },
    },
    TIME,
  );

  f.registerMember({
    projectId: 'p',
    swarmId: 'sw_1',
    memberName: 'worker-codex',
    sessionId: 'sess_worker_2',
    agentProfileId: 'prof_codex',
    provider: 'codex',
    model: 'codex-worker-v2',
    reasoningEffort: 'high',
    conversationId: 'host_conv',
  });

  // Query WITH conversation_id: must bypass host_conv's latest session and resolve worker-codex.
  const workerSnap = f.service.get(
    {
      project_id: 'p',
      conversation_id: 'host_conv',
      swarm_id: 'sw_1',
      swarm_member_name: 'worker-codex',
    },
    Date.parse(TIME),
  );

  assert.equal(workerSnap.session_id, 'sess_worker_2');
  assert.equal(workerSnap.agent_profile_id, 'prof_codex');
  assert.equal(workerSnap.provider, 'codex');
  assert.equal(workerSnap.model, 'codex-worker-v2');
  assert.equal(workerSnap.conversation_id, 'host_conv');

  // Context & breakdown belong strictly to the worker.
  assert.equal(workerSnap.context.used_tokens, 18_000);
  assert.equal(workerSnap.context.window_tokens, 128_000);
  assert.ok(workerSnap.context.breakdown);
  dashboardContextBreakdownSchema.parse(workerSnap.context.breakdown);
  const usedSum = workerSnap.context.breakdown.categories
    .filter((c) => c.kind === 'used')
    .reduce((sum, c) => sum + c.tokens, 0);
  assert.equal(usedSum, 18_000);
  assert.equal(hintQueries.length, 1);
  assert.deepEqual(hintQueries[0], {
    projectId: 'p',
    conversationId: 'host_conv',
    sessionId: 'sess_worker_2',
    agentProfileId: 'prof_codex',
    provider: 'codex',
  });

  // Speed & quota belong strictly to the worker.
  assert.equal(workerSnap.speed.tokens_per_second, 42.5);
  assert.equal(workerSnap.quota.windows[0]?.used_percent, 17);

  // Cache belongs strictly to the worker's native_session_id chain (2 worker sessions, 0 host turns).
  assert.ok(workerSnap.cache);
  dashboardCacheReadingSchema.parse(workerSnap.cache);
  assert.equal(workerSnap.cache.last_turn.hit_rate_percent, 90);
  assert.equal(workerSnap.cache.last_turn.calls, 1);
  assert.equal(workerSnap.cache.session.calls, 2);
  assert.equal(workerSnap.cache.session.cache_read_tokens, 1500);
  assert.equal(workerSnap.cache.session.input_tokens, 300);
  assert.equal(workerSnap.cache.session.cache_write_tokens, 200);
  assert.equal(workerSnap.cache.stale, false);

  // Host conversation continuity must NOT be populated on worker snapshot.
  assert.equal(workerSnap.context_continuity, undefined);

  // Query WITHOUT conversation_id also resolves identically.
  const standaloneSnap = f.service.get(
    {
      project_id: 'p',
      swarm_id: 'sw_1',
      swarm_member_name: 'worker-codex',
    },
    Date.parse(TIME),
  );
  assert.equal(standaloneSnap.session_id, 'sess_worker_2');
  assert.equal(standaloneSnap.context.used_tokens, 18_000);
  assert.equal(standaloneSnap.cache?.session.calls, 2);
});

test('swarm member telemetry supports all 7 providers including grok and zcode', (t) => {
  const f = createFixture();
  t.after(() => f.db.close());

  for (const [idx, provider] of ALL_7_PROVIDERS.entries()) {
    const sessionId = `sess_worker_${provider}`;
    const memberName = `worker-${provider}`;
    const model = `${provider}-swarm-v1`;
    const usedTokens = 12_000 + idx * 1000;

    f.insertSession(sessionId, provider, {
      model,
      nativeSessionId: `native-swarm-${provider}`,
    });
    f.insertUsage(sessionId, 200, 800, 0, 1);
    const observed = f.service.observe(
      sessionId,
      {
        version: 1,
        provider,
        observed_at: TIME,
        native_session_id: `native-swarm-${provider}`,
        model,
        context: {
          used_tokens: usedTokens,
          window_tokens: 128_000,
          used_percent: (usedTokens / 128_000) * 100,
          quality: 'reported',
        },
        speed: {
          tokens_per_second: 30 + idx,
          output_tokens: 300,
          duration_ms: 10_000,
          quality: 'reported',
          phase: 'complete',
          basis: 'generation',
        },
        quota: {
          status: 'available',
          windows: [{ id: 'primary', unit: 'percent', used_percent: 10 + idx }],
        },
      },
      TIME,
    );
    assert.equal(observed, true, `observe failed for ${provider}`);

    f.registerMember({
      projectId: 'p',
      swarmId: 'sw_all7',
      memberName,
      sessionId,
      agentProfileId: `prof_${provider}`,
      provider,
      model,
      reasoningEffort: provider === 'grok' || provider === 'zcode' ? 'medium' : null,
      conversationId: 'host_conv',
    });

    const input = {
      project_id: 'p',
      conversation_id: 'host_conv',
      swarm_id: 'sw_all7',
      swarm_member_name: memberName,
    };
    const snap = f.service.get(input, Date.parse(TIME));
    assert.equal(snap.provider, provider, `${provider}: provider mismatch`);
    assert.equal(snap.agent_profile_id, `prof_${provider}`, `${provider}: profile mismatch`);
    assert.equal(snap.session_id, sessionId, `${provider}: session mismatch`);
    assert.equal(snap.model, model, `${provider}: model mismatch`);
    assert.equal(snap.context.used_tokens, usedTokens, `${provider}: context mismatch`);
    assert.ok(snap.context.breakdown, `${provider}: missing breakdown`);
    dashboardContextBreakdownSchema.parse(snap.context.breakdown);
    assert.equal(snap.speed.tokens_per_second, 30 + idx, `${provider}: speed mismatch`);
    assert.equal(snap.quota.windows[0]?.used_percent, 10 + idx, `${provider}: quota mismatch`);
    assert.equal(snap.cache?.last_turn.hit_rate_percent, 80, `${provider}: cache mismatch`);

    const qp = f.service.quotaProfile(input, snap);
    assert.ok(qp, `${provider}: missing quotaProfile`);
    assert.equal(qp.id, `prof_${provider}`);
    assert.equal(qp.provider, provider);
    assert.equal(qp.model, model);
    if (provider === 'grok' || provider === 'zcode') {
      assert.equal(qp.reasoning_effort, 'medium');
    }
  }
});

test('cold swarm member (sessionId: null) returns safe empty profile snapshot without leaking host data', (t) => {
  let initialContextCalls = 0;
  const f = createFixture({
    initialContext: () => {
      initialContextCalls++;
      return {
        phase: 'initial',
        identity: 'host-initial-id',
        reading: {
          context: {
            used_tokens: 7777,
            window_tokens: 200_000,
            used_percent: 3.88,
            quality: 'estimated',
          },
          observed_at: TIME,
          model: 'claude-host-initial',
        },
      };
    },
  });
  t.after(() => f.db.close());

  // Populate host session with telemetry that must NOT leak.
  f.insertSession('sess_host', 'claude', { model: 'claude-host-override' });
  f.insertUsage('sess_host', 100, 900, 0, 1);
  f.service.observe(
    'sess_host',
    {
      version: 1,
      provider: 'claude',
      observed_at: TIME,
      model: 'claude-host-override',
      context: { used_tokens: 55_000, window_tokens: 200_000, used_percent: 27.5, quality: 'reported' },
      speed: {
        tokens_per_second: 99,
        output_tokens: 990,
        duration_ms: 10_000,
        quality: 'reported',
        phase: 'complete',
        basis: 'generation',
      },
      quota: {
        status: 'available',
        windows: [{ id: 'primary', unit: 'percent', used_percent: 75 }],
      },
    },
    TIME,
  );

  // Cold worker with a custom model override.
  f.registerMember({
    projectId: 'p',
    swarmId: 'sw_cold',
    memberName: 'cold-grok',
    sessionId: null,
    agentProfileId: 'prof_grok',
    provider: 'grok',
    model: 'grok-4-fast',
    reasoningEffort: 'low',
    conversationId: 'host_conv',
  });

  const snap = f.service.get(
    {
      project_id: 'p',
      conversation_id: 'host_conv',
      swarm_id: 'sw_cold',
      swarm_member_name: 'cold-grok',
    },
    Date.parse(TIME),
  );
  assert.equal(snap.session_id, null);
  assert.equal(snap.agent_profile_id, 'prof_grok');
  assert.equal(snap.provider, 'grok');
  assert.equal(snap.model, 'grok-4-fast');
  assert.equal(snap.context.used_tokens, null);
  assert.equal(snap.context.quality, 'unavailable');
  assert.equal(snap.speed.tokens_per_second, null);
  assert.equal(snap.speed.phase, 'idle');
  assert.equal(snap.quota.status, 'unavailable');
  assert.deepEqual(snap.quota.windows, []);
  assert.equal(snap.cache, undefined);
  assert.equal(initialContextCalls, 0);

  // Cold worker whose profile has unknown runtime fields still returns defensively without crashing.
  f.registerMember({
    projectId: 'p',
    swarmId: 'sw_cold',
    memberName: 'cold-extra',
    sessionId: null,
    agentProfileId: 'prof_extra_fields',
    provider: 'grok',
    model: null,
    reasoningEffort: null,
    conversationId: 'host_conv',
  });
  const extraSnap = f.service.get({
    project_id: 'p',
    conversation_id: 'host_conv',
    swarm_id: 'sw_cold',
    swarm_member_name: 'cold-extra',
  });
  assert.equal(extraSnap.session_id, null);
  assert.equal(extraSnap.agent_profile_id, 'prof_extra_fields');
  assert.equal(extraSnap.provider, 'grok');
  assert.equal(extraSnap.model, 'grok-base-v1');
  assert.equal(extraSnap.context.used_tokens, null);
});

test('unknown member, foreign project, missing port, and mismatched swarm params fail cleanly', (t) => {
  const f = createFixture();
  t.after(() => f.db.close());

  f.registerMember({
    projectId: 'other_proj',
    swarmId: 'sw_foreign',
    memberName: 'worker-1',
    sessionId: null,
    agentProfileId: 'prof_codex',
    provider: 'codex',
    model: 'codex-model-v1',
    reasoningEffort: null,
    conversationId: 'foreign_conv',
  });

  // Unknown member -> NOT_FOUND
  assert.throws(
    () =>
      f.service.get({
        project_id: 'p',
        conversation_id: 'host_conv',
        swarm_id: 'sw_missing',
        swarm_member_name: 'ghost',
      }),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'NOT_FOUND',
  );

  // Foreign project -> NOT_FOUND
  assert.throws(
    () =>
      f.service.get({
        project_id: 'p',
        conversation_id: 'host_conv',
        swarm_id: 'sw_foreign',
        swarm_member_name: 'worker-1',
      }),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'NOT_FOUND',
  );

  // Mismatched swarm_id without swarm_member_name -> INVALID_REQUEST
  assert.throws(
    () =>
      f.service.get({
        project_id: 'p',
        conversation_id: 'host_conv',
        swarm_id: 'sw_foreign',
      }),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'INVALID_REQUEST',
  );

  // Mismatched swarm_member_name without swarm_id -> INVALID_REQUEST
  assert.throws(
    () =>
      f.service.get({
        project_id: 'p',
        conversation_id: 'host_conv',
        swarm_member_name: 'worker-1',
      }),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'INVALID_REQUEST',
  );

  // Missing swarmMemberTelemetry port -> NOT_FOUND
  const noPort = createFixture({ withSwarmPort: false });
  t.after(() => noPort.db.close());
  assert.throws(
    () =>
      noPort.service.get({
        project_id: 'p',
        swarm_id: 'sw_1',
        swarm_member_name: 'worker-1',
      }),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'NOT_FOUND',
  );
});

test('quotaProfile resolves worker profile instead of host conversation profile (cold, completed, and active)', (t) => {
  const f = createFixture();
  t.after(() => f.db.close());

  f.insertSession('sess_host', 'claude', { status: 'running', model: 'claude-host-override' });
  f.insertSession('sess_zcode_done', 'zcode', { status: 'succeeded', model: 'zcode-v2' });
  f.insertSession('sess_grok_active', 'grok', {
    status: 'running',
    model: 'grok-active-v3',
    frozenRuntime: { reasoning_effort: 'high' },
  });

  f.registerMember({
    projectId: 'p',
    swarmId: 'sw_q',
    memberName: 'worker-zcode',
    sessionId: 'sess_zcode_done',
    agentProfileId: 'prof_zcode',
    provider: 'zcode',
    model: 'zcode-override-v9',
    reasoningEffort: 'high',
    conversationId: 'host_conv',
  });
  f.registerMember({
    projectId: 'p',
    swarmId: 'sw_q',
    memberName: 'worker-grok-active',
    sessionId: 'sess_grok_active',
    agentProfileId: 'prof_grok',
    provider: 'grok',
    model: 'grok-active-v3',
    reasoningEffort: 'high',
    conversationId: 'host_conv',
  });
  f.registerMember({
    projectId: 'p',
    swarmId: 'sw_q',
    memberName: 'worker-cold',
    sessionId: null,
    agentProfileId: 'prof_minimax',
    provider: 'minimax',
    model: 'minimax-m2',
    reasoningEffort: 'medium',
    conversationId: 'host_conv',
  });

  // 1. Completed session: must NOT inherit host_conv's runtime_options.model ('claude-host-override').
  const doneInput = {
    project_id: 'p',
    conversation_id: 'host_conv',
    swarm_id: 'sw_q',
    swarm_member_name: 'worker-zcode',
  };
  const doneSnap = f.service.get(doneInput);
  const doneProfile = f.service.quotaProfile(doneInput, doneSnap);
  assert.ok(doneProfile);
  assert.equal(doneProfile.id, 'prof_zcode');
  assert.equal(doneProfile.provider, 'zcode');
  assert.equal(doneProfile.model, 'zcode-override-v9');
  assert.equal(doneProfile.reasoning_effort, 'high');

  // Also works when called directly without an existingSnapshot.
  const doneProfileDirect = f.service.quotaProfile(doneInput);
  assert.deepEqual(doneProfileDirect, doneProfile);

  // 2. Active session: resolves from frozen worker session (not host session).
  const activeInput = {
    project_id: 'p',
    conversation_id: 'host_conv',
    swarm_id: 'sw_q',
    swarm_member_name: 'worker-grok-active',
  };
  const activeProfile = f.service.quotaProfile(activeInput);
  assert.ok(activeProfile);
  assert.equal(activeProfile.id, 'prof_grok');
  assert.equal(activeProfile.provider, 'grok');
  assert.equal(activeProfile.model, 'grok-active-v3');
  assert.equal(activeProfile.reasoning_effort, 'high');

  // 3. Cold member (sessionId: null): resolves worker's own profile + model + reasoning_effort.
  const coldInput = {
    project_id: 'p',
    conversation_id: 'host_conv',
    swarm_id: 'sw_q',
    swarm_member_name: 'worker-cold',
  };
  const coldSnap = f.service.get(coldInput);
  const coldProfile = f.service.quotaProfile(coldInput, coldSnap);
  assert.ok(coldProfile);
  assert.equal(coldProfile.id, 'prof_minimax');
  assert.equal(coldProfile.provider, 'minimax');
  assert.equal(coldProfile.model, 'minimax-m2');
  assert.equal(coldProfile.reasoning_effort, 'medium');

  // 4. Host conversation without swarm params still resolves host Claude profile.
  const hostProfile = f.service.quotaProfile({
    project_id: 'p',
    conversation_id: 'host_conv',
  });
  assert.ok(hostProfile);
  assert.equal(hostProfile.id, 'prof_claude');
  assert.equal(hostProfile.provider, 'claude');
  assert.equal(hostProfile.model, 'claude-host-override');
});
