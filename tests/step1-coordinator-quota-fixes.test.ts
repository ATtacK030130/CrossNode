import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { Dashboard } from '../packages/coordinator/src/dashboard.ts';
import { SwarmStore, SWARM_COORDINATOR_NAME } from '../packages/swarm/src/index.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';
import { antigravityCompactQuotaSegments } from '../packages/workbench/src/lib-antigravity-quota.ts';
import type { QuotaWindow } from '../packages/workbench/src/lib-quota-presentation.ts';

function ratioWindow(
  id: string,
  usedPercent: number,
  resetsAt: string,
  extra: Partial<QuotaWindow> = {},
): QuotaWindow {
  return {
    id,
    unit: 'percent',
    used_percent: usedPercent,
    resets_at: resetsAt,
    ...extra,
  };
}

test('antigravityCompactQuotaSegments stays pinned to active model family even when another family is exhausted or limited', () => {
  const now = Date.parse('2026-11-03T05:00:00Z');
  const baseWindows: QuotaWindow[] = [
    ratioWindow('gemini_5h', 12, '2026-11-03T08:30:00Z', {
      scope: 'Gemini Models',
      window_minutes: 300,
    }),
    ratioWindow('gemini_wk', 44, '2026-11-07T05:00:00Z', {
      scope: 'Gemini Models',
      window_minutes: 10080,
    }),
    ratioWindow('3p_5h', 100, '2026-11-03T08:00:00Z', {
      scope: 'Claude and GPT models',
      window_minutes: 300,
      limited: true,
    }),
    ratioWindow('3p_wk', 90, '2026-11-07T05:00:00Z', {
      scope: 'Claude and GPT models',
      window_minutes: 10080,
    }),
  ];

  // Active Gemini model stays pinned to Gemini's 5h + weekly pair even though 3P is exhausted.
  const geminiSegments = antigravityCompactQuotaSegments(baseWindows, 'gemini-4-neon', now);
  assert.deepEqual(
    geminiSegments.map((s) => s.id),
    ['gemini_5h', 'gemini_wk'],
  );

  // Active Claude model stays pinned to 3P's pair (and shows its exhausted reset).
  const claudeSegments = antigravityCompactQuotaSegments(baseWindows, 'claude-opus-5-5', now);
  assert.deepEqual(
    claudeSegments.map((s) => s.id),
    ['3p_5h', '3p_wk'],
  );
  assert.equal(claudeSegments[0]!.resetShort, '3h');

  // Reverse case: Gemini exhausted while active model is Claude.
  const geminiExhausted: QuotaWindow[] = [
    ratioWindow('gemini_5h', 100, '2026-11-03T07:00:00Z', {
      scope: 'Gemini Models',
      window_minutes: 300,
      limited: true,
    }),
    ratioWindow('gemini_wk', 80, '2026-11-07T05:00:00Z', {
      scope: 'Gemini Models',
      window_minutes: 10080,
    }),
    ratioWindow('3p_5h', 15, '2026-11-03T08:00:00Z', {
      scope: 'Claude and GPT models',
      window_minutes: 300,
    }),
    ratioWindow('3p_wk', 30, '2026-11-07T05:00:00Z', {
      scope: 'Claude and GPT models',
      window_minutes: 10080,
    }),
  ];
  assert.deepEqual(
    antigravityCompactQuotaSegments(geminiExhausted, 'claude-sonnet-4-6', now).map((s) => s.id),
    ['3p_5h', '3p_wk'],
  );

  // When active model is unknown/unmatched, fall back to the exhausted/limited family.
  assert.deepEqual(
    antigravityCompactQuotaSegments(baseWindows, null, now).map((s) => s.id),
    ['3p_5h', '3p_wk'],
  );
  assert.deepEqual(
    antigravityCompactQuotaSegments(baseWindows, 'unrecognized-custom-model', now).map((s) => s.id),
    ['3p_5h', '3p_wk'],
  );
});

function createDashboardFixture() {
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
    CREATE TABLE conversation_turns(id TEXT, conversation_id TEXT, sequence INTEGER, parent_session_id TEXT, context_reset INTEGER, context_json TEXT, kind TEXT);
  `);
  const profiles: Record<string, any> = {
    valid_prof: {
      id: 'valid_prof',
      name: 'Valid Codex',
      provider: 'codex',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [],
      environment_keys: [],
      model: 'gpt-5',
      revision: 1,
      created_at: '2026-11-03T05:00:00.000Z',
      updated_at: '2026-11-03T05:00:00.000Z',
      archived_at: null,
    },
    extra_field_prof: {
      id: 'extra_field_prof',
      name: 'Future Runtime Fields',
      provider: 'codex',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [],
      environment_keys: [],
      model: 'gpt-5',
      unknown_future_runtime_flag: { nested: true },
      revision: 2,
      created_at: '2026-11-03T05:00:00.000Z',
      updated_at: '2026-11-03T05:00:00.000Z',
      archived_at: null,
    },
  };
  const service = new Dashboard(db, {
    project: (id: string) => {
      assert.equal(id, 'proj_1');
    },
    conversation: () => {
      throw new Error('not used');
    },
    teamConversation: () => {
      throw new Error('not used');
    },
    profile: (id: string) => profiles[id],
  });
  return { db, service, profiles };
}

test('Dashboard.emptyProfileSnapshot uses defensive safeParse fallback for unknown runtime fields', (t) => {
  const { db, service } = createDashboardFixture();
  t.after(() => db.close());

  const valid = service.emptyProfileSnapshot({
    project_id: 'proj_1',
    agent_profile_id: 'valid_prof',
    refresh: false,
  });
  assert.ok(valid.profile);
  assert.equal(valid.profile.id, 'valid_prof');
  assert.equal(valid.snapshot.agent_profile_id, 'valid_prof');
  assert.equal(valid.snapshot.provider, 'codex');

  const withExtraField = service.emptyProfileSnapshot({
    project_id: 'proj_1',
    agent_profile_id: 'extra_field_prof',
    refresh: false,
  });
  assert.equal(withExtraField.profile, null);
  assert.equal(withExtraField.snapshot.agent_profile_id, 'extra_field_prof');
  assert.equal(withExtraField.snapshot.provider, 'codex');
  assert.equal(withExtraField.snapshot.model, 'gpt-5');
});

test('Dashboard.get and quotaProfile tolerate malformed JSON in agent_sessions columns', (t) => {
  const { db, service } = createDashboardFixture();
  t.after(() => db.close());

  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)').run(
    'sess_corrupt',
    'proj_1',
    'local',
    'codex',
    'running',
    null,
    '{not-valid-json',
    '<<<broken>>>',
  );

  const snapshot = service.get({ project_id: 'proj_1', session_id: 'sess_corrupt' });
  assert.equal(snapshot.session_id, 'sess_corrupt');
  assert.equal(snapshot.provider, 'codex');
  assert.equal(snapshot.agent_profile_id, null);
  assert.equal(snapshot.model, null);

  // Also verify quotaProfile falls back cleanly when agent_profile_json is valid but request_json is malformed.
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)').run(
    'sess_partial_corrupt',
    'proj_1',
    'local',
    'codex',
    'running',
    null,
    JSON.stringify({
      profile_id: 'valid_prof',
      provider: 'codex',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [],
      model: 'gpt-5',
      runtime: { environment_keys: [] },
    }),
    '{corrupt-request-json',
  );
  const partialSnapshot = service.get({ project_id: 'proj_1', session_id: 'sess_partial_corrupt' });
  assert.equal(partialSnapshot.agent_profile_id, 'valid_prof');
  assert.equal(partialSnapshot.model, 'gpt-5');

  const quotaProf = service.quotaProfile(
    { project_id: 'proj_1', session_id: 'sess_partial_corrupt' },
    partialSnapshot,
  );
  assert.ok(quotaProf);
  assert.equal(quotaProf.id, 'valid_prof');
});

function createSwarmRefreshHarness(options: {
  useRealSessionCreate?: boolean;
  onRefresh?: (profileId: string) => Promise<void>;
}) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants: Grant[] = [];
  const revokedGrants = new Set<string>();
  const trace: string[] = [];
  const createdSessions: Array<{ agent_profile_id: string; expected_profile_revision: number }> = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  let grantSeq = 0;

  const mockHost = {
    config: {
      workspace: { id: 'proj_1' },
      state_dir: 'D:/tmp/crossnode-step1-swarm-test',
      grants,
    },
    store: {
      revoke: (id: string) => {
        revokedGrants.add(id);
      },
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
    [
      'prof_dsh',
      {
        id: 'prof_dsh',
        provider: 'dsh' as const,
        node_id: 'local',
        model: 'deepseek-reasoner',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
  ]);

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (profileId: string) => {
        const p = profiles.get(profileId);
        if (!p) throw new Error('Profile not found: ' + profileId);
        return p as ReturnType<SwarmService['ports']['profiles']['get']>;
      },
    },
    refreshDshConfiguration: async (profileId: string) => {
      trace.push(`refresh:${profileId}`);
      if (options.onRefresh) {
        await options.onRefresh(profileId);
      }
    },
    sessions: {
      create: (input: any) => {
        trace.push(`sessions.create:${input.agent_profile_id}:rev${input.expected_profile_revision}`);
        createdSessions.push({
          agent_profile_id: input.agent_profile_id,
          expected_profile_revision: input.expected_profile_revision,
        });
        return { id: input.id, status: 'running' } as never;
      },
      cancel: () => ({ id: 'cancelled', status: 'cancelled' }) as never,
      get: () => ({ id: 's', status: 'succeeded', events: [] }) as never,
    },
    resolveHostConversation: (convId: string) => ({
      agent_profile_id: convId === 'conv_dsh' ? 'prof_dsh' : 'prof_claude',
      checkout_id: 'primary',
      model: convId === 'conv_dsh' ? 'deepseek-reasoner' : 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    issueGrant: async (input) => {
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
        artifact_ids: [],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        swarm: input.swarm,
      };
      grants.push(grant);
      return { id };
    },
    ...(options.useRealSessionCreate
      ? {}
      : {
          dispatchTurn: async (ctx: SwarmTurnDispatchContext) => {
            trace.push(`dispatch:${ctx.member.name}:${ctx.member.agent_profile_id}`);
            dispatched.push(ctx);
            return undefined;
          },
        }),
  });

  return { db, store, service, profiles, trace, dispatched, createdSessions, revokedGrants };
}

test('SwarmService refreshes DSH configuration before dispatching DSH member turns and skips non-DSH members', async (t) => {
  const h = createSwarmRefreshHarness({});
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  // 1. DSH Swarm triggers refreshDshConfiguration strictly before dispatchTurn.
  const dshStart = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_dsh',
    prompt: 'Run DSH task',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_dsh_refresh',
  })) as { swarm: { id: string } };
  await h.service.dispatchMemberTurn(dshStart.swarm.id, SWARM_COORDINATOR_NAME);

  assert.deepEqual(h.trace, ['refresh:prof_dsh', 'dispatch:coordinator:prof_dsh']);

  // 2. Non-DSH (Claude) Swarm does NOT call refreshDshConfiguration.
  h.trace.length = 0;
  const claudeStart = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_claude',
    prompt: 'Run Claude task',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_claude_no_refresh',
  })) as { swarm: { id: string } };
  await h.service.dispatchMemberTurn(claudeStart.swarm.id, SWARM_COORDINATOR_NAME);

  assert.deepEqual(h.trace, ['dispatch:coordinator:prof_claude']);
});

test('SwarmService reads refreshed DSH profile revision before creating real session', async (t) => {
  const h = createSwarmRefreshHarness({
    useRealSessionCreate: true,
    onRefresh: async (profileId) => {
      const current = h.profiles.get(profileId);
      if (current) {
        current.revision += 1;
      }
    },
  });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const dshStart = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_dsh',
    prompt: 'Verify refreshed revision',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_dsh_revision',
  })) as { swarm: { id: string } };

  await h.service.dispatchMemberTurn(dshStart.swarm.id, SWARM_COORDINATOR_NAME);

  assert.deepEqual(h.trace, ['refresh:prof_dsh', 'sessions.create:prof_dsh:rev2']);
  assert.equal(h.createdSessions.length, 1);
  assert.equal(h.createdSessions[0]!.expected_profile_revision, 2);
});
