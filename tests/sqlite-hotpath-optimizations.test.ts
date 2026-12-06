import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { HostConfig } from '../packages/contracts/src/index.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { HostCheckouts } from '../packages/p0-host/src/checkouts.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { nodeRuntimeHash } from '../packages/coordinator/src/nodes.ts';

async function openTestHost(config: HostConfig): Promise<Host> {
  try {
    return await Host.open(config);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EPERM') throw error;
    const files = await Files.open(config.workspace.root);
    const store = new Store(path.join(config.state_dir, 'operations.sqlite'));
    store.recover();
    const checkouts = new HostCheckouts(store.db, config.workspace.id, config.state_dir, files);
    await checkouts.ensurePrimary();
    return new (Host as any)(config, files, checkouts, store, { close: async () => {} });
  }
}

async function setup(t: any, options: { allowQuotaReads?: boolean } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-sqlite-hotpath-'));
  const projectRoot = path.join(root, 'project');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(projectRoot, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  const token = randomBytes(32).toString('base64url');
  const config: HostConfig = {
    protocol_version: '0.1',
    node_id: 'windows-local-p0',
    workspace: { id: 'p0-workspace', root: projectRoot },
    state_dir: stateDir,
    port: 0,
    acknowledge_p0_limits: true,
    command_slots: 2,
    grants: [
      {
        id: 'p0-developer',
        token_hash: tokenHash(token),
        session_id: 'p0-session',
        workspace_id: 'p0-workspace',
        modes: ['read', 'edit', 'execute'],
        expires_at: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
        command_profiles: [],
        visual_origins: [],
      },
    ],
    command_profiles: [],
  };
  const fixture = { config };
  const host = await openTestHost(config);
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(root, 'service'),
    allowQuotaReads: options.allowQuotaReads ?? false,
  });
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-sqlite-hotpath-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any).data;
  const entry = path.join(root, 'never-launch.mjs');
  await fs.writeFile(entry, 'throw new Error("No model should launch");');
  return { root, fixture, host, backend, call, entry };
}

function planDetails(db: DatabaseSync, sql: string): string[] {
  return db
    .prepare('EXPLAIN QUERY PLAN ' + sql)
    .all()
    .map((row) => String(row.detail));
}

function indexNames(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    db
      .prepare(`PRAGMA index_list(${table})`)
      .all()
      .map((row) => String(row.name)),
  );
}

test('SQLite hot-path indexes are created and EXPLAIN QUERY PLAN uses SEARCH without full table scans', async (t) => {
  const { host, backend } = await setup(t);

  // Verify ledger (operations.sqlite) indexes
  const opIndexes = indexNames(host.store.db, 'operations');
  assert.ok(opIndexes.has('operations_tool_status'));
  assert.ok(opIndexes.has('operations_status'));
  const approvalIndexes = indexNames(host.store.db, 'approvals');
  assert.ok(approvalIndexes.has('approvals_state'));

  // Verify catalogue (catalogue.sqlite) indexes
  const sessionIndexes = indexNames(backend.db, 'agent_sessions');
  assert.ok(sessionIndexes.has('agent_sessions_grant_created'));
  assert.ok(sessionIndexes.has('agent_sessions_project_grant'));
  assert.ok(sessionIndexes.has('agent_sessions_status'));
  assert.ok(sessionIndexes.has('agent_sessions_provider_node_created'));

  const eventIndexes = indexNames(backend.db, 'session_events');
  assert.ok(eventIndexes.has('session_events_session_seq'));
  assert.ok(eventIndexes.has('session_events_session_kind_time'));

  const turnIndexes = indexNames(backend.db, 'conversation_turns');
  assert.ok(turnIndexes.has('conversation_turns_grant_seq'));

  // EXPLAIN QUERY PLAN proofs on operations.sqlite
  const restoredPlan = planDetails(
    host.store.db,
    "SELECT json_extract(result_json,'$.restored_operation_id') id FROM operations WHERE tool='changes_restore' AND status='succeeded'",
  );
  assert.ok(
    restoredPlan.some((d) => d.includes('SEARCH operations USING INDEX operations_tool_status')),
    `Expected SEARCH using operations_tool_status, got: ${JSON.stringify(restoredPlan)}`,
  );
  assert.ok(!restoredPlan.some((d) => /^SCAN operations\b/.test(d)));

  const pendingOpsPlan = planDetails(
    host.store.db,
    "SELECT COUNT(*) n FROM operations WHERE status IN ('accepted','running','awaiting_approval')",
  );
  assert.ok(
    pendingOpsPlan.some((d) => d.includes('SEARCH operations USING COVERING INDEX operations_status')),
    `Expected SEARCH using operations_status, got: ${JSON.stringify(pendingOpsPlan)}`,
  );
  assert.ok(!pendingOpsPlan.some((d) => /^SCAN operations\b/.test(d)));

  const recoverOpsPlan = planDetails(
    host.store.db,
    "SELECT * FROM operations WHERE status IN ('accepted','running')",
  );
  assert.ok(
    recoverOpsPlan.some((d) => d.includes('SEARCH operations USING INDEX operations_status')),
    `Expected SEARCH using operations_status, got: ${JSON.stringify(recoverOpsPlan)}`,
  );

  const approvalsPlan = planDetails(
    host.store.db,
    "SELECT 1 FROM approvals WHERE state IN ('approved','denied') LIMIT 1",
  );
  assert.ok(
    approvalsPlan.some((d) => d.includes('SEARCH approvals USING COVERING INDEX approvals_state')),
    `Expected SEARCH using approvals_state, got: ${JSON.stringify(approvalsPlan)}`,
  );

  // EXPLAIN QUERY PLAN proofs on catalogue.sqlite
  const sessionByGrantPlan = planDetails(
    backend.db,
    'SELECT provider FROM agent_sessions WHERE grant_id=? ORDER BY created_at DESC LIMIT 1',
  );
  assert.ok(
    sessionByGrantPlan.some((d) => d.includes('SEARCH agent_sessions USING INDEX agent_sessions_grant_created')),
    `Expected SEARCH using agent_sessions_grant_created, got: ${JSON.stringify(sessionByGrantPlan)}`,
  );

  const sessionByProjectGrantPlan = planDetails(
    backend.db,
    'SELECT id FROM agent_sessions WHERE project_id=? AND grant_id=?',
  );
  assert.ok(
    sessionByProjectGrantPlan.some((d) => d.includes('SEARCH agent_sessions USING INDEX agent_sessions_project_grant')),
    `Expected SEARCH using agent_sessions_project_grant, got: ${JSON.stringify(sessionByProjectGrantPlan)}`,
  );

  const sessionByStatusPlan = planDetails(
    backend.db,
    "SELECT COUNT(*) n FROM agent_sessions WHERE status IN ('accepted','preparing','running','cancelling')",
  );
  assert.ok(
    sessionByStatusPlan.some((d) => d.includes('SEARCH agent_sessions USING COVERING INDEX agent_sessions_status')),
    `Expected SEARCH using agent_sessions_status, got: ${JSON.stringify(sessionByStatusPlan)}`,
  );

  const turnByGrantPlan = planDetails(
    backend.db,
    'SELECT conversation_id FROM conversation_turns WHERE grant_id=? ORDER BY sequence DESC LIMIT 1',
  );
  assert.ok(
    turnByGrantPlan.some((d) => d.includes('SEARCH conversation_turns USING INDEX conversation_turns_grant_seq')),
    `Expected SEARCH using conversation_turns_grant_seq, got: ${JSON.stringify(turnByGrantPlan)}`,
  );

  const fallbackSessionsPlan = planDetails(
    backend.db,
    "SELECT id, agent_profile_json FROM agent_sessions WHERE provider='antigravity' AND node_id=? ORDER BY created_at DESC, id DESC LIMIT 100",
  );
  assert.ok(
    fallbackSessionsPlan.some((d) =>
      d.includes('SEARCH agent_sessions USING INDEX agent_sessions_provider_node_created'),
    ),
    `Expected SEARCH using agent_sessions_provider_node_created, got: ${JSON.stringify(fallbackSessionsPlan)}`,
  );

  const fallbackEventsDescPlan = planDetails(
    backend.db,
    "SELECT payload_json FROM session_events WHERE session_id=? AND kind='native.event' ORDER BY created_at DESC, seq DESC LIMIT 100",
  );
  assert.ok(
    fallbackEventsDescPlan.some((d) =>
      d.includes('SEARCH session_events USING INDEX session_events_session_kind_time'),
    ),
    `Expected SEARCH using session_events_session_kind_time, got: ${JSON.stringify(fallbackEventsDescPlan)}`,
  );
  assert.ok(!fallbackEventsDescPlan.some((d) => /^SCAN session_events\b/.test(d)));

  const reconcilePlan = planDetails(
    backend.db,
    `WITH latest AS MATERIALIZED (
      SELECT c.id AS conversation_id,c.project_id,
        CASE WHEN h.branch_id IS NOT NULL
          THEN json_extract(b.path_json,'$[#-1]')
          ELSE (SELECT id FROM conversation_turns WHERE conversation_id=c.id ORDER BY sequence DESC LIMIT 1)
        END AS latest_turn_id,
        COALESCE(r.through_sequence,0) AS min_seq
      FROM conversations c
      LEFT JOIN conversation_branch_heads h ON h.conversation_id=c.id
      LEFT JOIN conversation_branches b ON b.id=h.branch_id
      LEFT JOIN conversation_auto_resume_boundaries r ON r.conversation_id=c.id
      WHERE c.deleted_at IS NULL AND c.archived_at IS NULL AND c.sidecar_of IS NULL
    )
    SELECT t.id,t.conversation_id,latest.project_id,t.sequence,t.grant_id
    FROM latest
    CROSS JOIN conversation_turns t
    WHERE t.id=latest.latest_turn_id AND t.conversation_id=latest.conversation_id
      AND t.grant_id IS NOT NULL AND t.sequence>latest.min_seq
    ORDER BY t.sequence DESC`,
  );
  assert.ok(
    reconcilePlan.some((d) => d.includes('SEARCH t USING INDEX')),
    `Expected SEARCH on conversation_turns t, got: ${JSON.stringify(reconcilePlan)}`,
  );
  assert.ok(!reconcilePlan.some((d) => /^SCAN t\b/.test(d)));
});

test('dashboard.get computes snapshot and fetches conversation only once per RPC call', async (t) => {
  const { fixture, backend, call, entry } = await setup(t, { allowQuotaReads: true });
  // Stub dashboardQuotas.get so no external quota reader executes.
  let quotaCalls = 0;
  let capturedProfile: unknown = null;
  (backend.dashboardQuotas as any).get = async (profile: unknown, snapshot: unknown) => {
    quotaCalls++;
    capturedProfile = profile;
    return snapshot;
  };

  await call('agent_profiles.create', {
    id: 'agent-dash',
    name: 'Dash Agent',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [entry],
    web_search: 'disabled',
  });
  const chat = await call('conversations.create', {
    id: 'chat-dash',
    project_id: fixture.config.workspace.id,
    agent_profile_id: 'agent-dash',
    expected_profile_revision: 1,
  });

  let dashboardGetCalls = 0;
  let conversationGetCalls = 0;
  const origDashboardGet = backend.dashboard.get.bind(backend.dashboard);
  backend.dashboard.get = ((input: any, now?: number) => {
    dashboardGetCalls++;
    return origDashboardGet(input, now);
  }) as typeof backend.dashboard.get;

  const origConversationGet = backend.conversations.get.bind(backend.conversations);
  backend.conversations.get = ((id: string) => {
    conversationGetCalls++;
    return origConversationGet(id);
  }) as typeof backend.conversations.get;

  const params = { project_id: fixture.config.workspace.id, conversation_id: chat.id };
  const result = await call('dashboard.get', params);
  assert.equal(result.conversation_id, chat.id);
  assert.equal(quotaCalls, 1);
  assert.equal(dashboardGetCalls, 1, 'dashboard.get must compute snapshot only once per call');
  assert.equal(
    conversationGetCalls,
    1,
    'dashboard.get + quotaProfile must fetch the conversation only once per call',
  );
  assert.deepEqual(
    capturedProfile,
    backend.dashboard.quotaProfile(params),
    'Reused snapshot must yield the exact same quota profile as a fresh lookup',
  );
});

test('sessions.events() throws NOT_FOUND for unknown sessions and returns events without calling sessions.get()', async (t) => {
  const { fixture, backend } = await setup(t);
  const now = new Date().toISOString();
  const sessionId = 'sess-events-fast-path';
  backend.db
    .prepare(
      `INSERT INTO agent_sessions(
        id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      sessionId,
      fixture.config.workspace.id,
      'local',
      'grant-events-1',
      'claude',
      'key-events-1',
      'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      '{}',
      'running',
      now,
      now,
    );
  backend.db
    .prepare(
      'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
    )
    .run(sessionId, 'message.delta', JSON.stringify({ text: 'hello' }), now);
  backend.db
    .prepare(
      'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
    )
    .run(sessionId, 'session.activity', JSON.stringify({ phase: 'working' }), now);

  let getCalls = 0;
  backend.sessions.get = (() => {
    getCalls++;
    throw new Error('sessions.get() must not be called by sessions.events()');
  }) as typeof backend.sessions.get;

  assert.throws(() => backend.sessions.events('missing-session', 0, 50), { code: 'NOT_FOUND' });
  const events = backend.sessions.events(sessionId, 0, 50);
  assert.equal(getCalls, 0);
  assert.equal(events.length, 2);
  assert.equal(events[0]!.kind, 'message.delta');
  assert.deepEqual(events[0]!.payload, { text: 'hello' });

  const filtered = backend.sessions.events(sessionId, 0, 50, false, ['session.activity']);
  assert.equal(getCalls, 0);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]!.kind, 'message.delta');
});

test('readAntigravityCommandSupport and readDshCommandSupport use indexed bounded fallback, cache positive/negative results, and invalidate on events', async (t) => {
  const { fixture, backend, call, entry } = await setup(t);

  // 1. Antigravity profile: negative cache -> event invalidation -> bounded early/recent fallback -> positive cache
  const agyProfile = await call('agent_profiles.create', {
    id: 'agy-fast',
    name: 'Agy Fast',
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [entry],
    web_search: 'disabled',
  });

  let prepareCount = 0;
  const origPrepare = backend.db.prepare.bind(backend.db);
  backend.db.prepare = ((sql: string) => {
    prepareCount++;
    return origPrepare(sql);
  }) as typeof backend.db.prepare;

  // Cold miss returns {} and caches negative result
  assert.deepEqual(await backend.readAntigravityCommandSupport(agyProfile), {});
  const afterColdAgy = prepareCount;
  assert.ok(afterColdAgy >= 1);

  // Second call hits negative cache (zero DB queries)
  assert.deepEqual(await backend.readAntigravityCommandSupport(agyProfile), {});
  assert.equal(prepareCount, afterColdAgy, 'Negative result must be served from cache');

  // Seed a historical Antigravity session where available_commands was emitted at seq 1
  // followed by 110 other native.event rows, proving the bounded early-event fallback finds it.
  const agySessionId = 'sess-agy-fallback';
  const baseTime = Date.parse('2026-12-01T00:00:00.000Z');
  origPrepare(
    `INSERT INTO agent_sessions(
      id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,agent_profile_json,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    agySessionId,
    fixture.config.workspace.id,
    'local',
    'grant-agy-1',
    'antigravity',
    'key-agy-1',
    'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    '{}',
    'succeeded',
    JSON.stringify({ profile_id: agyProfile.id, executable: agyProfile.executable }),
    new Date(baseTime).toISOString(),
    new Date(baseTime).toISOString(),
  );
  origPrepare(
    'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
  ).run(
    agySessionId,
    'native.event',
    JSON.stringify({
      native: {
        method: 'crossnode/antigravity',
        params: {
          event: 'available_commands',
          commands: [{ name: 'compact', description: 'Compact context' }],
        },
      },
    }),
    new Date(baseTime + 1000).toISOString(),
  );
  for (let i = 0; i < 110; i++) {
    origPrepare(
      'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
    ).run(
      agySessionId,
      'native.event',
      JSON.stringify({ native: { method: 'crossnode/antigravity', params: { event: 'heartbeat', i } } }),
      new Date(baseTime + 2000 + i * 10).toISOString(),
    );
  }

  // Trigger event-driven cache invalidation
  backend.sessions.onEvent?.(agySessionId, 'native.event', {
    native: { method: 'crossnode/antigravity', params: { event: 'available_commands' } },
  });

  const foundAgy = await backend.readAntigravityCommandSupport(agyProfile);
  assert.deepEqual(foundAgy, {
    available_commands: [{ name: 'compact', description: 'Compact context' }],
  });
  const afterPositiveAgy = prepareCount;
  assert.deepEqual(await backend.readAntigravityCommandSupport(agyProfile), foundAgy);
  assert.equal(prepareCount, afterPositiveAgy, 'Positive Antigravity result must be served from cache');

  // 2. Remote DSH profile: negative cache -> event invalidation -> bounded fallback -> positive cache
  const remoteNodeConfig = {
    id: 'remote-node-1',
    name: 'Remote Node',
    transport: 'ssh' as const,
    host: 'example.invalid',
    port: 22,
    username: 'dev',
    remote_root: '/srv/work',
    remote_node: 'node',
  };
  (backend.nodes as any).config = (nodeId: string) => {
    if (nodeId === 'remote-node-1') return remoteNodeConfig;
    throw new Error(`Unexpected node lookup: ${nodeId}`);
  };
  const dshProfile: any = {
    id: 'dsh-remote-1',
    name: 'Remote DSH',
    provider: 'dsh',
    node_id: 'remote-node-1',
    executable: '/usr/local/bin/dsh',
    executable_args: [],
    revision: 3,
  };

  assert.deepEqual(await backend.readDshCommandSupport(dshProfile), {
    plan: false,
    permission: false,
    goal: false,
  });
  const afterColdDsh = prepareCount;
  assert.deepEqual(await backend.readDshCommandSupport(dshProfile), {
    plan: false,
    permission: false,
    goal: false,
  });
  assert.equal(prepareCount, afterColdDsh, 'Negative remote DSH result must be served from cache');

  const dshSessionId = 'sess-dsh-remote-1';
  const expectedRuntimeHash = nodeRuntimeHash(remoteNodeConfig as any);
  origPrepare(
    `INSERT INTO agent_sessions(
      id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,node_runtime_hash,agent_profile_json,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    dshSessionId,
    fixture.config.workspace.id,
    'remote-node-1',
    'grant-dsh-1',
    'dsh',
    'key-dsh-1',
    'sha256:2222222222222222222222222222222222222222222222222222222222222222',
    '{}',
    'succeeded',
    expectedRuntimeHash,
    JSON.stringify({ profile_id: dshProfile.id, profile_revision: dshProfile.revision }),
    new Date(baseTime + 5000).toISOString(),
    new Date(baseTime + 5000).toISOString(),
  );
  origPrepare(
    'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
  ).run(
    dshSessionId,
    'native.event',
    JSON.stringify({
      native: {
        method: 'crossnode/sessionConfigured',
        params: { native_commands: { plan: true, permission: true, goal: true } },
      },
    }),
    new Date(baseTime + 6000).toISOString(),
  );

  // Event-driven invalidation on crossnode/sessionConfigured
  backend.sessions.onEvent?.(dshSessionId, 'native.event', {
    native: { method: 'crossnode/sessionConfigured' },
  });

  const foundDsh = await backend.readDshCommandSupport(dshProfile);
  assert.deepEqual(foundDsh, { plan: true, permission: true, goal: true });
  const afterPositiveDsh = prepareCount;
  assert.deepEqual(await backend.readDshCommandSupport(dshProfile), foundDsh);
  assert.equal(prepareCount, afterPositiveDsh, 'Positive remote DSH result must be served from cache');
});

test('onToolReceipt guards agent_sessions grant_id lookup so it only runs for successful images_read calls', async (t) => {
  const { host, backend } = await setup(t);

  const grantLookups: string[] = [];
  const origPrepare = backend.db.prepare.bind(backend.db);
  backend.db.prepare = ((sql: string) => {
    if (sql.includes('SELECT provider FROM agent_sessions WHERE grant_id=?')) {
      grantLookups.push(sql);
    }
    return origPrepare(sql);
  }) as typeof backend.db.prepare;

  const fakeGrant = {
    id: 'grant-non-image',
    session_id: 'sess-1',
    workspace_id: host.config.workspace.id,
  } as any;
  const fakeContext = { request_id: 'req-1' } as any;

  await host.onToolReceipt?.(fakeGrant, 'files_read', {}, { ok: true, data: {} }, fakeContext);
  assert.equal(grantLookups.length, 0, 'Non-images_read tool call must not query agent_sessions');

  await host.onToolReceipt?.(
    fakeGrant,
    'images_read',
    {},
    { ok: false, error: { code: 'NOT_FOUND', message: 'missing' } },
    fakeContext,
  );
  assert.equal(grantLookups.length, 0, 'Failed images_read tool call must not query agent_sessions');

  await host.onToolReceipt?.(fakeGrant, 'images_read', {}, { ok: true, data: {} }, fakeContext);
  assert.equal(grantLookups.length, 1, 'Successful images_read tool call queries agent_sessions');
});
