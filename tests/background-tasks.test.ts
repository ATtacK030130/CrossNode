import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import type {
  BackgroundTaskItem,
  BackgroundTasksListResult,
  BackgroundTaskStopResult,
} from '../packages/coordinator/src/background-tasks.ts';
import {
  categoryGlyphKind,
  formatBackgroundTasksHeaderSummary,
  formatBackgroundTasksPillLabel,
  formatResidentBreakdown,
  formatTaskStatusBadge,
  formatTaskTimingLabel,
  groupBackgroundTasks,
  summarizeBackgroundTasks,
} from '../packages/workbench/src/lib-background-tasks.ts';

async function setupHarness(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-bg-tasks-'));
  const fixtureA = await createFixture(path.join(directory, 'fixture-a'));
  const betaRoot = path.join(directory, 'beta-root');
  await fs.mkdir(betaRoot, { recursive: true });

  const hostA = await Host.open(fixtureA.config);
  await hostA.listen();
  const owner = new WorkbenchServer(hostA, {
    connectionServiceDirectory: path.join(directory, 'no-connections'),
  });
  owner.backend.teamService.scheduler.ports.availableSlots = () => 0;
  owner.backend.teamService.scheduler.tick = async () => {};

  t.after(async () => {
    await owner.close();
    await hostA.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-bg-tasks-'));
    await fs.rm(real, { recursive: true, force: true });
  });

  const { launch_url } = await owner.listen();
  const login = await fetch(launch_url, { redirect: 'manual' });
  assert.equal(login.status, 303);
  const cookie = login.headers.get('set-cookie')!.split(';', 1)[0]!;
  await login.body?.cancel();

  const call = async <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    const response = await fetch(owner.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: owner.endpoint,
        'Content-Type': 'application/json',
        'X-Crossnode-Control': '1',
      },
      body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
    });
    const body = (await response.json()) as {
      ok: boolean;
      data?: T;
      error?: { code?: string; message?: string };
    };
    if (!body.ok) {
      throw Object.assign(new Error(body.error?.message ?? 'RPC failed'), {
        code: body.error?.code,
      });
    }
    return body.data as T;
  };

  await call('projects.register', {
    id: 'project-beta',
    name: 'Beta Service',
    root: betaRoot,
  });
  await call('projects.open', { project_id: 'project-beta' });
  const hostB = owner.backend.requireOpen('project-beta');

  await call('agent_profiles.create', {
    id: 'prof-cc',
    name: 'Claude Code',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    model: 'claude-opus-4-6',
    web_search: 'disabled',
  });

  return {
    owner,
    backend: owner.backend,
    hostA,
    hostB,
    projectA: hostA.config.workspace.id,
    projectB: hostB.config.workspace.id,
    call,
  };
}

test('background_tasks.list starts empty and rejects unknown project_id cleanly', async (t) => {
  const { call } = await setupHarness(t);
  const initial = await call<BackgroundTasksListResult>('background_tasks.list', {});
  assert.deepEqual(initial.tasks, []);
  assert.ok(Number.isFinite(Date.parse(initial.generated_at)));

  await assert.rejects(
    () => call('background_tasks.list', { project_id: 'nonexistent-project-id' }),
    (err: { code?: string }) => err.code === 'NOT_FOUND',
  );
});

test('background_tasks aggregates running/waiting/resident tiers, preserves owner-stop continuation semantics, and enforces swarm project scope', async (t) => {
  const { backend, hostA, projectA, projectB, call } = await setupHarness(t);
  try {
  const now = '2026-12-15T05:00:00.000Z';

  // 1. Managed service (resident) + its backing operation (deduplicated) + standalone command (running)
  hostA.store.db
    .prepare(
      `INSERT INTO operations (id, grant_id, tool, key, request_hash, status, result_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    )
    .run('op-svc-dev', hostA.config.grants[0]!.id, 'commands_start', 'k-svc', 'h-svc', 'running', '2026-12-15T04:50:00.000Z', now);
  hostA.store.db
    .prepare('INSERT INTO operation_requests (operation_id, payload_json) VALUES (?, ?)')
    .run('op-svc-dev', JSON.stringify({ executable: 'npm', args: ['run', 'dev'] }));
  backend.db
    .prepare(
      `INSERT INTO services (id, project_id, profile_id, url, max_duration_ms, operation_id, created_at, checkout_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'primary')`,
    )
    .run('svc-web', projectA, 'web-dev', 'http://127.0.0.1:5173', 600000, 'op-svc-dev', '2026-12-15T04:50:00.000Z');

  hostA.store.db
    .prepare(
      `INSERT INTO operations (id, grant_id, tool, key, request_hash, status, result_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    )
    .run('op-build-cmd', hostA.config.grants[0]!.id, 'commands_exec', 'k-build', 'h-build', 'running', '2026-12-15T04:55:00.000Z', now);
  hostA.store.db
    .prepare('INSERT INTO operation_requests (operation_id, payload_json) VALUES (?, ?)')
    .run('op-build-cmd', JSON.stringify({ executable: 'cmd.exe', args: ['/d', '/s', '/c', 'npm run test:watch'] }));
  const cancelledOps: string[] = [];
  (hostA.commands.running as Map<string, unknown>).set('op-build-cmd', {});
  hostA.commands.cancel = (async (opId: string) => {
    cancelledOps.push(opId);
    (hostA.commands.running as Map<string, unknown>).delete(opId);
    return { id: opId, status: 'cancelled' } as never;
  }) as typeof hostA.commands.cancel;

  // 2. Conversation + active model_turn + child command linked to that active session
  const convA = await call<{ id: string }>('conversations.create', {
    id: 'conv-main-feature',
    project_id: projectA,
    agent_profile_id: 'prof-cc',
    expected_profile_revision: 1,
  });
  backend.db.prepare('UPDATE conversations SET title=? WHERE id=?').run('Main Feature Work', convA.id);
  const convWait = await call<{ id: string }>('conversations.create', {
    id: 'conv-wait-build',
    project_id: projectA,
    agent_profile_id: 'prof-cc',
    expected_profile_revision: 1,
  });
  backend.db.prepare('UPDATE conversations SET title=? WHERE id=?').run('Waiting Build Chat', convWait.id);

  backend.db
    .prepare(
      `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, created_at, updated_at)
       VALUES (?, ?, 'local', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'sess-main-turn',
      projectA,
      'grant-main',
      'claude',
      'key-sess-main-turn',
      'hash-sess-main-turn',
      JSON.stringify({ model: 'claude-opus-4-6', prompt: 'Refactor state' }),
      'running',
      '2026-12-15T04:56:00.000Z',
      now,
    );
  backend.db
    .prepare(
      `INSERT INTO conversation_turns (id, conversation_id, key, request_hash, text, kind, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'prompt', 'running', ?, ?)`,
    )
    .run('sess-main-turn', convA.id, 'turn-key-1', 'turn-hash-1', 'Refactor state', '2026-12-15T04:56:00.000Z', now);
  (backend.sessions.live as Map<string, unknown>).set('sess-main-turn', {
    host: hostA,
    status: 'running',
    cancelled: false,
    waiting_for_approval: false,
    waiting_for_input: false,
    last_activity_at: now,
  });

  // Child command owned by sess-main-turn via grant.session_id
  hostA.config.grants.push({
    ...hostA.config.grants[0]!,
    id: 'grant-child-sess',
    session_id: 'sess-main-turn',
  });
  hostA.store.db
    .prepare(
      `INSERT INTO operations (id, grant_id, tool, key, request_hash, status, result_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    )
    .run('op-child-lint', 'grant-child-sess', 'commands_exec', 'k-child', 'h-child', 'running', '2026-12-15T04:57:00.000Z', now);
  hostA.store.db
    .prepare('INSERT INTO operation_requests (operation_id, payload_json) VALUES (?, ?)')
    .run('op-child-lint', JSON.stringify({ executable: 'npm', args: ['run', 'lint'] }));
  (hostA.commands.running as Map<string, unknown>).set('op-child-lint', {});

  // 3. ConversationBackground waiting continuation tied to op-build-cmd
  backend.db
    .prepare(
      `INSERT INTO conversation_background_continuations (
         source_session_id, conversation_id, task_turn_id, target_turn_id,
         operation_ids_json, binding_hash, state, reason, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'waiting', NULL, ?, ?)`,
    )
    .run(
      'sess-bg-source',
      convWait.id,
      'sess-bg-source',
      'turn-bg-target',
      JSON.stringify(['op-build-cmd']),
      'binding-hash-1',
      '2026-12-15T04:55:10.000Z',
      now,
    );

  // 4. Remote durable turn (reconnecting, remote node offline)
  backend.db
    .prepare(
      `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, created_at, updated_at)
       VALUES (?, ?, 'remote-gpu-1', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'sess-durable-remote',
      projectB,
      'grant-remote',
      'claude',
      'key-sess-durable-remote',
      'hash-sess-durable-remote',
      JSON.stringify({ model: 'claude-sonnet-4-6' }),
      'running',
      '2026-12-15T04:52:00.000Z',
      now,
    );
  backend.db
    .prepare(
      `INSERT INTO session_durable_turns (session_id, node_id, record_json, binding_json, cursor_seq, cursor_offset, state, detached_by_restart, updated_at)
       VALUES (?, 'remote-gpu-1', ?, '{}', 0, 0, 'pending', 1, ?)`,
    )
    .run(
      'sess-durable-remote',
      JSON.stringify({ project_id: projectB, node_id: 'remote-gpu-1', created_at: '2026-12-15T04:52:00.000Z' }),
      now,
    );

  // 5. Active Swarm member (deduplicates its underlying session)
  backend.db
    .prepare(
      `INSERT INTO swarms (id, project_id, host_conversation_id, title, status, permission_ceiling, epoch_wake_limit, overview_json, board_head_seq, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', 'read_only', 30, '{}', 1, ?, ?)`,
    )
    .run('swarm-1', projectA, convA.id, 'Parallel Audit', '2026-12-15T04:53:00.000Z', now);
  backend.db
    .prepare(
      `INSERT INTO swarm_members (
         swarm_id, name, member_id, role, depth, origin, agent_profile_id, provider, node_id, model,
         permission, workspace_mode, checkout_id, conversation_id, active_session_id,
         member_state, runtime_state, created_at, updated_at
       ) VALUES (?, ?, 'mem-verifier', 'worker', 1, 'spawn', 'prof-cc', 'claude', 'local', 'claude-opus-4-6',
                 'read_only', 'inherit', 'primary', ?, ?,
                 'working', 'running', ?, ?)`,
    )
    .run('swarm-1', 'verifier', convA.id, 'sess-swarm-worker', '2026-12-15T04:54:00.000Z', now);
  (backend.sessions.live as Map<string, unknown>).set('sess-swarm-worker', {
    host: hostA,
    status: 'running',
    cancelled: false,
    last_activity_at: now,
  });

  // 6. Managed browsers: one normal (resident) + one blocked on real pending dialog (waiting)
  (backend.browsers.live as Map<string, unknown>).set('br-normal', {
    project_id: projectA,
    origin: 'http://127.0.0.1:5173',
    navigation_mode: 'service',
    interaction: {
      state: () => ({ title: 'Local App', url: 'http://127.0.0.1:5173', display_url: 'http://127.0.0.1:5173' }),
    },
    observer: {
      getPendingDialog: () => null,
    },
  });
  (backend.browsers.live as Map<string, unknown>).set('br-auth', {
    project_id: projectA,
    origin: 'https://example.com',
    navigation_mode: 'public',
    interaction: {
      state: () => ({
        title: 'Confirm Deploy',
        url: 'https://example.com/deploy',
        display_url: 'https://example.com/deploy',
      }),
    },
    observer: {
      getPendingDialog: () => ({
        id: 'dlg-1',
        type: 'confirm',
        message: 'Proceed?',
        default_value: '',
        opened_at: now,
      }),
    },
  });

  // Fetch full list
  const listed = await call<BackgroundTasksListResult>('background_tasks.list', {});
  const byId = new Map(listed.tasks.map((item) => [item.id, item]));

  // Deduplication checks
  assert.ok(!byId.has(`command:${projectA}:op-svc-dev`), 'service operation must not duplicate as command');
  assert.ok(!byId.has(`session:${projectA}:sess-swarm-worker`), 'swarm member session must not duplicate as model_turn');

  // Tier classification checks
  const svcTask = byId.get(`service:${projectA}:svc-web`);
  const brTask = byId.get(`browser:${projectA}:br-normal`);
  const cmdTask = byId.get(`command:${projectA}:op-build-cmd`);
  assert.equal(svcTask?.tier, 'resident');
  assert.equal(brTask?.tier, 'resident');
  assert.equal(byId.get(`browser:${projectA}:br-auth`)?.tier, 'waiting');
  assert.equal(byId.get(`background_wait:${projectA}:sess-bg-source`)?.tier, 'waiting');
  assert.equal(cmdTask?.tier, 'running');
  assert.equal(cmdTask?.title, 'npm run test:watch');
  assert.equal(byId.get(`swarm_member:swarm-1:verifier`)?.tier, 'running');

  // Local project execution node IDs (`local-<projectId>`) must normalize to online local node
  assert.equal(cmdTask?.node_id, 'local');
  assert.equal(cmdTask?.node_connected, true);
  assert.equal(cmdTask?.node_name, null);
  assert.ok(!cmdTask?.subtitle?.includes('local-') && !cmdTask?.subtitle?.includes('离线'));
  assert.equal(svcTask?.node_id, 'local');
  assert.equal(svcTask?.node_connected, true);
  assert.equal(brTask?.node_id, 'local');
  assert.equal(brTask?.node_connected, true);

  // Parent-child linking check
  assert.equal(
    byId.get(`command:${projectA}:op-child-lint`)?.parent_task_id,
    `session:${projectA}:sess-main-turn`,
  );

  // Remote node disconnected visibility
  const remoteTask = byId.get(`session:${projectB}:sess-durable-remote`);
  assert.ok(remoteTask);
  assert.equal(remoteTask.status, 'reconnecting');
  assert.equal(remoteTask.node_id, 'remote-gpu-1');
  assert.equal(remoteTask.node_connected, false);

  // Deterministic tier ordering: running -> waiting -> resident
  const tiers = listed.tasks.map((item) => item.tier);
  const firstWaiting = tiers.indexOf('waiting');
  const firstResident = tiers.indexOf('resident');
  assert.ok(firstWaiting > 0 && firstResident > firstWaiting);

  // Project filter
  const betaOnly = await call<BackgroundTasksListResult>('background_tasks.list', { project_id: projectB });
  assert.deepEqual(betaOnly.tasks.map((item) => item.id), [`session:${projectB}:sess-durable-remote`]);

  // Swarm member stop enforces project_id ownership
  await assert.rejects(
    () =>
      call('background_tasks.stop', {
        task_id: 'swarm_member:swarm-1:verifier',
        project_id: projectB,
      }),
    (err: { code?: string }) => err.code === 'INVALID_REQUEST',
  );

  // Stopping a background command MUST cancel its ConversationBackground wait as owner_stopped first
  const stopCmd = await call<BackgroundTaskStopResult>('background_tasks.stop', {
    task_id: `command:${projectA}:op-build-cmd`,
    project_id: projectA,
  });
  assert.equal(stopCmd.outcome, 'stopped');
  assert.equal(stopCmd.stopped, true);
  assert.deepEqual(cancelledOps, ['op-build-cmd']);
  const waitRow = backend.db
    .prepare('SELECT state, reason FROM conversation_background_continuations WHERE source_session_id=?')
    .get('sess-bg-source') as { state: string; reason: string };
  assert.equal(waitRow.state, 'cancelled');
  assert.equal(waitRow.reason, 'owner_stopped');
  } finally {
    backend.sessions.live.clear();
    backend.browsers.live.clear();
    hostA.commands.running.clear();
  }
});

test('sidecar side-questions, collaborator calls, remote agent node_id, and standalone compact_jobs list accurately', async (t) => {
  const { backend, hostA, projectA, call } = await setupHarness(t);
  try {
    const now = '2026-12-15T05:00:00.000Z';
    const hostConv = await call<{ id: string }>('conversations.create', {
      id: 'conv-host-sidecar',
      project_id: projectA,
      agent_profile_id: 'prof-cc',
      expected_profile_revision: 1,
    });
    backend.db.prepare('UPDATE conversations SET title=? WHERE id=?').run('Host Chat', hostConv.id);

    // Side-question sidecar conversation & active turn (uses real conversation_side_questions schema)
    const sqConvId = 'conv-side-q-1';
    backend.db
      .prepare(
        `INSERT INTO conversations (id, project_id, agent_profile_id, expected_profile_revision, title, title_source, sidecar_of, revision, runtime_options_json, settings_json, create_hash, created_at, updated_at)
         VALUES (?, ?, 'prof-cc', 1, 'Side Question', 'user', ?, 1, '{}', '{}', 'ch-sq-1', ?, ?)`,
      )
      .run(sqConvId, projectA, hostConv.id, now, now);
    backend.db
      .prepare(
        `INSERT INTO conversation_side_questions (id, project_id, host_conversation_id, sidecar_conversation_id, title, title_is_default, created_at, updated_at)
         VALUES ('sq-1', ?, ?, ?, 'Check cache miss', 0, ?, ?)`,
      )
      .run(projectA, hostConv.id, sqConvId, now, now);
    backend.db
      .prepare(
        `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, created_at, updated_at)
         VALUES ('sess-sq-1', ?, 'remote-linux-1', 'grant-sq-1', 'claude', 'key-sq-1', 'hash-sq-1', '{"model":"claude-opus-4-6"}', 'running', ?, ?)`,
      )
      .run(projectA, now, now);
    backend.db
      .prepare(
        `INSERT INTO conversation_turns (id, conversation_id, key, request_hash, text, kind, status, created_at, updated_at)
         VALUES ('sess-sq-1', ?, 'tk-sq-1', 'th-sq-1', 'Why miss?', 'message', 'running', ?, ?)`,
      )
      .run(sqConvId, now, now);
    (backend.sessions.live as Map<string, unknown>).set('sess-sq-1', {
      host: hostA,
      status: 'running',
      cancelled: false,
      last_activity_at: now,
    });
    // Mark live remote session as recovering_runtime via Sessions.durableConnections
    ((backend.sessions as unknown as { durableConnections: Map<string, { connected: boolean }> }).durableConnections).set(
      'sess-sq-1',
      { connected: false },
    );

    // Collaborator call sidecar conversation & active turn (uses real conversation_call_runs schema)
    const callConvId = 'conv-call-1';
    backend.db
      .prepare(
        `INSERT INTO conversations (id, project_id, agent_profile_id, expected_profile_revision, title, title_source, sidecar_of, revision, runtime_options_json, settings_json, create_hash, created_at, updated_at)
         VALUES (?, ?, 'prof-cc', 1, 'Call Seat', 'user', ?, 1, '{}', '{}', 'ch-call-1', ?, ?)`,
      )
      .run(callConvId, projectA, hostConv.id, now, now);
    backend.db
      .prepare(
        `INSERT INTO conversation_call_seats (id, project_id, host_conversation_id, agent_profile_id, sidecar_conversation_id, created_at, updated_at)
         VALUES ('seat-1', ?, ?, 'prof-cc', ?, ?, ?)`,
      )
      .run(projectA, hostConv.id, callConvId, now, now);
    backend.db
      .prepare(
        `INSERT INTO conversation_call_runs (id, batch_id, project_id, host_conversation_id, seat_id, sidecar_conversation_id, sidecar_turn_id, agent_profile_id, runtime_options_json, permission_mode, created_at, updated_at, key, request_hash)
         VALUES ('run-1', 'batch-1', ?, ?, 'seat-1', ?, 'sess-call-1', 'prof-cc', '{}', 'read_only', ?, ?, 'ck-1', 'ch-1')`,
      )
      .run(projectA, hostConv.id, callConvId, now, now);
    backend.db
      .prepare(
        `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, created_at, updated_at)
         VALUES ('sess-call-1', ?, 'local', 'grant-call-1', 'claude', 'key-call-1', 'hash-call-1', '{"model":"claude-opus-4-6"}', 'running', ?, ?)`,
      )
      .run(projectA, now, now);
    backend.db
      .prepare(
        `INSERT INTO conversation_turns (id, conversation_id, key, request_hash, text, kind, status, created_at, updated_at)
         VALUES ('sess-call-1', ?, 'tk-call-1', 'th-call-1', 'Review diff', 'message', 'running', ?, ?)`,
      )
      .run(callConvId, now, now);
    (backend.sessions.live as Map<string, unknown>).set('sess-call-1', {
      host: hostA,
      status: 'running',
      cancelled: false,
      last_activity_at: now,
    });

    // Standalone recovering compact job (must declare can_stop: false and real node_id)
    backend.db
      .prepare(
        `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, created_at, updated_at)
         VALUES ('sess-compact-orphan', ?, 'remote-linux-2', 'grant-cmp-1', 'claude', 'key-cmp-1', 'hash-cmp-1', '{"control":"compact"}', 'running', ?, ?)`,
      )
      .run(projectA, now, now);
    backend.db
      .prepare(
        `INSERT INTO session_compact_jobs (session_id, node_id, node_runtime_hash, runtime_directory, native_session_id, lease_sha256, created_at, binding_json, state)
         VALUES ('sess-compact-orphan', 'remote-linux-2', 'sha256:0000000000000000000000000000000000000000000000000000000000000000', '/tmp/r', 'nat-1', '0000000000000000000000000000000000000000000000000000000000000000', ?, '{}', 'pending')`,
      )
      .run(now);

    // Recoverable post-restart compact job (unknown + interrupted_by_restart) must still surface
    backend.db
      .prepare(
        `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, result_json, created_at, updated_at)
         VALUES ('sess-compact-restarted', ?, 'remote-linux-2', 'grant-cmp-2', 'claude', 'key-cmp-2', 'hash-cmp-2', '{"control":"compact"}', 'unknown', '{"interrupted_by_restart":true,"error":{"code":"STATE_UNKNOWN"}}', ?, ?)`,
      )
      .run(projectA, now, now);
    backend.db
      .prepare(
        `INSERT INTO session_compact_jobs (session_id, node_id, node_runtime_hash, runtime_directory, native_session_id, lease_sha256, created_at, binding_json, state)
         VALUES ('sess-compact-restarted', 'remote-linux-2', 'sha256:0000000000000000000000000000000000000000000000000000000000000000', '/tmp/r2', 'nat-2', '1111111111111111111111111111111111111111111111111111111111111111', ?, '{}', 'pending')`,
      )
      .run(now);

    // Stale pending compact jobs whose sessions already finished or died unclassified must NOT surface
    for (const [id, status, resultJson] of [
      ['sess-compact-done', 'succeeded', null],
      ['sess-compact-failed', 'failed', '{"error":{"code":"COMPACT_JOB_FAILED"}}'],
      ['sess-compact-unclassified', 'unknown', '{"error":{"code":"COMPACT_JOB_FAILED"}}'],
    ] as const) {
      backend.db
        .prepare(
          `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, result_json, created_at, updated_at)
           VALUES (?, ?, 'remote-linux-2', ?, 'claude', ?, ?, '{"control":"compact"}', ?, ?, ?, ?)`,
        )
        .run(id, projectA, 'grant-' + id, 'key-' + id, 'hash-' + id, status, resultJson, now, now);
      backend.db
        .prepare(
          `INSERT INTO session_compact_jobs (session_id, node_id, node_runtime_hash, runtime_directory, native_session_id, lease_sha256, created_at, binding_json, state)
           VALUES (?, 'remote-linux-2', 'sha256:0000000000000000000000000000000000000000000000000000000000000000', '/tmp/stale', 'nat-stale', '2222222222222222222222222222222222222222222222222222222222222222', ?, '{}', 'pending')`,
        )
        .run(id, now);
    }

    const listed = await call<BackgroundTasksListResult>('background_tasks.list', {});
    const byId = new Map(listed.tasks.map((item) => [item.id, item]));

    const sqTask = byId.get(`session:${projectA}:sess-sq-1`);
    assert.ok(sqTask, 'side-question session must list without SQL errors');
    assert.equal(sqTask.title, 'Check cache miss · Host Chat');
    assert.equal(sqTask.node_id, 'remote-linux-1', 'live session must report actual agent_sessions.node_id');
    assert.equal(sqTask.status, 'reconnecting', 'recovering_runtime must surface as reconnecting');

    const callTask = byId.get(`session:${projectA}:sess-call-1`);
    assert.ok(callTask, 'collaborator call session must list cleanly');
    assert.equal(callTask.title, '@Claude Code · Host Chat');

    const compactTask = byId.get(`session:${projectA}:sess-compact-orphan`);
    assert.ok(compactTask, 'standalone pending compact job must list cleanly');
    assert.equal(compactTask.can_stop, false, 'standalone recovering compact job must not claim can_stop');
    assert.equal(compactTask.node_id, 'remote-linux-2');

    assert.ok(
      byId.has(`session:${projectA}:sess-compact-restarted`),
      'recoverable post-restart compact job must remain visible while reconnecting',
    );
    assert.equal(
      byId.has(`session:${projectA}:sess-compact-done`),
      false,
      'stale pending compact job for succeeded session must not appear as reconnecting',
    );
    assert.equal(
      byId.has(`session:${projectA}:sess-compact-failed`),
      false,
      'stale pending compact job for failed session must not appear as reconnecting',
    );
    assert.equal(
      byId.has(`session:${projectA}:sess-compact-unclassified`),
      false,
      'stale pending compact job for unclassified unknown session must not appear as reconnecting',
    );
  } finally {
    backend.sessions.live.clear();
    ((backend.sessions as unknown as { durableConnections: Map<string, unknown> }).durableConnections).clear();
  }
});

test('background_tasks.stop enforces real DB project ownership, blocks preparing continuation race, and guards stale subagent/swarm rounds', async (t) => {
  const { backend, projectA, projectB, call } = await setupHarness(t);
  try {
    const now = '2026-12-15T05:00:00.000Z';
    const convA = await call<{ id: string }>('conversations.create', {
      id: 'conv-race-a',
      project_id: projectA,
      agent_profile_id: 'prof-cc',
      expected_profile_revision: 1,
    });

    // 1. Cross-project ownership enforcement for background_wait & session
    backend.db
      .prepare(
        `INSERT INTO conversation_background_continuations (
           source_session_id, conversation_id, task_turn_id, target_turn_id,
           operation_ids_json, binding_hash, state, reason, created_at, updated_at
         ) VALUES ('sess-wait-a', ?, 'sess-wait-a', 'turn-wait-target-a', '["op-1"]', 'bh-1', 'waiting', NULL, ?, ?)`,
      )
      .run(convA.id, now, now);

    // Forge task_id claiming projectB for projectA's background_wait
    await assert.rejects(
      () =>
        call('background_tasks.stop', {
          task_id: `background_wait:${projectB}:sess-wait-a`,
          project_id: projectB,
        }),
      (err: { code?: string }) => err.code === 'INVALID_REQUEST',
    );
    const stillWaiting = backend.db
      .prepare('SELECT state FROM conversation_background_continuations WHERE source_session_id=?')
      .get('sess-wait-a') as { state: string };
    assert.equal(stillWaiting.state, 'waiting', 'cross-project stop must not mutate project A continuation');

    // Forge task_id claiming projectB for projectA's session
    backend.db
      .prepare(
        `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, created_at, updated_at)
         VALUES ('sess-own-a', ?, 'local', 'g-own-a', 'claude', 'k-own-a', 'h-own-a', '{}', 'running', ?, ?)`,
      )
      .run(projectA, now, now);
    await assert.rejects(
      () =>
        call('background_tasks.stop', {
          task_id: `session:${projectB}:sess-own-a`,
          project_id: projectB,
        }),
      (err: { code?: string }) => err.code === 'INVALID_REQUEST',
    );

    // 2. P0-2 Preparing race: cancel during checkExtensions must prevent turn creation & model launch
    let releaseExtensions!: () => void;
    let enteredExtensions!: () => void;
    const extensionsEntered = new Promise<void>((resolve) => {
      enteredExtensions = resolve;
    });
    const extensionsGate = new Promise<void>((resolve) => {
      releaseExtensions = resolve;
    });
    const origCheckExtensions = backend.conversations.ports.checkExtensions;
    const origCreateSession = backend.sessions.create.bind(backend.sessions);
    let sessionLaunches = 0;
    backend.conversations.ports.checkExtensions = async () => {
      enteredExtensions();
      await extensionsGate;
    };
    backend.sessions.create = ((...args: Parameters<typeof origCreateSession>) => {
      sessionLaunches += 1;
      return origCreateSession(...args);
    }) as typeof backend.sessions.create;

    try {
      backend.db
        .prepare("UPDATE conversation_background_continuations SET state='preparing' WHERE source_session_id='sess-wait-a'")
        .run();
      const sendPromise = (
        backend.conversations.background as unknown as {
          ports: { send: (input: Record<string, unknown>) => Promise<unknown> };
        }
      ).ports.send({
        conversation_id: convA.id,
        id: 'turn-wait-target-a',
        idempotency_key: 'turn-wait-target-a',
        expected_revision: 1,
        new_context: false,
        attachments: [],
        text: 'Server-managed continuation',
      });

      await extensionsEntered;
      const stopWait = await call<BackgroundTaskStopResult>('background_tasks.stop', {
        task_id: `background_wait:${projectA}:sess-wait-a`,
        project_id: projectA,
      });
      assert.equal(stopWait.outcome, 'stopped');
      assert.equal(stopWait.stopped, true);
      releaseExtensions();

      await assert.rejects(sendPromise, (err: { code?: string }) => err.code === 'CANCELLED');
      assert.equal(sessionLaunches, 0, 'cancelled preparing continuation must never launch a model turn');
      const recordedTarget = backend.db
        .prepare('SELECT id FROM conversation_turns WHERE id=?')
        .get('turn-wait-target-a');
      assert.equal(recordedTarget, undefined, 'cancelled preparing continuation must not record a turn');
    } finally {
      backend.conversations.ports.checkExtensions = origCheckExtensions;
      backend.sessions.create = origCreateSession;
    }

    // 3. P1-1 & P1-2: Swarm stale expected_session_id returns rejected without stopping new round
    backend.db
      .prepare(
        `INSERT INTO swarms (id, project_id, host_conversation_id, title, status, permission_ceiling, epoch_wake_limit, overview_json, board_head_seq, created_at, updated_at)
         VALUES ('swarm-guard', ?, ?, 'Guard Test', 'active', 'read_only', 30, ?, 1, ?, ?)`,
      )
      .run(projectA, convA.id, JSON.stringify({ goal: 'Guard Test', workstreams: [], decisions: [] }), now, now);
    backend.db
      .prepare(
        `INSERT INTO swarm_members (
           swarm_id, name, member_id, role, depth, origin, agent_profile_id, provider, node_id, model,
           permission, workspace_mode, checkout_id, conversation_id, active_session_id,
           member_state, runtime_state, created_at, updated_at
         ) VALUES ('swarm-guard', 'worker-a', 'mem-guard-a', 'worker', 1, 'autonomous_spawn', 'prof-cc', 'claude', 'local', 'claude-opus-4-6',
                   'read_only', 'inherit', 'primary', ?, 'sess-round-2',
                   'working', 'active', ?, ?)`,
      )
      .run(convA.id, now, now);

    const staleSwarmStop = await call<BackgroundTaskStopResult>('background_tasks.stop', {
      task_id: 'swarm_member:swarm-guard:worker-a',
      project_id: projectA,
      expected_session_id: 'sess-round-1',
    });
    assert.equal(staleSwarmStop.outcome, 'rejected');
    assert.equal(staleSwarmStop.stopped, false);
    assert.equal(staleSwarmStop.reason, 'SESSION_MISMATCH');
    const memberAfterStale = backend.db
      .prepare("SELECT member_state, active_session_id FROM swarm_members WHERE swarm_id='swarm-guard' AND name='worker-a'")
      .get() as { member_state: string; active_session_id: string };
    assert.equal(memberAfterStale.member_state, 'working');
    assert.equal(memberAfterStale.active_session_id, 'sess-round-2');

    // 4. P1-1 & P1-2: Native subagent attempt_id mismatch -> rejected, accepted -> accepted (not stopped)
    const origSubagentStop = backend.subagents.stop.bind(backend.subagents);
    try {
      backend.subagents.stop = (async (args) => {
        if (args.attempt_id === 'att-old') {
          return { status: 'rejected', reason: 'ATTEMPT_MISMATCH' };
        }
        return { status: 'accepted', attempt_id: args.attempt_id ?? 'att-2', attempt_seq: args.attempt_seq ?? 2 };
      }) as typeof backend.subagents.stop;

      const mismatchRes = await call<BackgroundTaskStopResult>('background_tasks.stop', {
        task_id: `subagent:${projectA}:sub-1`,
        project_id: projectA,
        attempt_id: 'att-old',
        attempt_seq: 1,
      });
      assert.equal(mismatchRes.outcome, 'rejected');
      assert.equal(mismatchRes.stopped, false);
      assert.equal(mismatchRes.reason, 'ATTEMPT_MISMATCH');

      const acceptedRes = await call<BackgroundTaskStopResult>('background_tasks.stop', {
        task_id: `subagent:${projectA}:sub-1`,
        project_id: projectA,
        attempt_id: 'att-2',
        attempt_seq: 2,
      });
      assert.equal(acceptedRes.outcome, 'accepted');
      assert.equal(acceptedRes.stopped, false);
    } finally {
      backend.subagents.stop = origSubagentStop;
    }
  } finally {
    backend.sessions.live.clear();
  }
});

test('a Swarm worker\'s subagents sit under it, open in its chat, and fold past the first three', async (t) => {
  const { backend, projectA, projectB, call } = await setupHarness(t);
  const now = '2026-12-15T05:00:00.000Z';
  const conv = await call<{ id: string }>('conversations.create', {
    id: 'conv-swarm-host',
    project_id: projectA,
    agent_profile_id: 'prof-cc',
    expected_profile_revision: 1,
  });
  backend.db
    .prepare(
      `INSERT INTO swarms (id, project_id, host_conversation_id, title, status, permission_ceiling, epoch_wake_limit, overview_json, board_head_seq, created_at, updated_at)
       VALUES ('swarm-subs', ?, ?, 'Audit', 'active', 'read_only', 30, '{}', 1, ?, ?)`,
    )
    .run(projectA, conv.id, now, now);
  for (const name of ['worker-a', 'worker-b']) {
    const session = 'sess-' + name;
    backend.db
      .prepare(
        `INSERT INTO swarm_members (
           swarm_id, name, member_id, role, depth, origin, agent_profile_id, provider, node_id, model,
           permission, workspace_mode, checkout_id, conversation_id, active_session_id,
           member_state, runtime_state, created_at, updated_at
         ) VALUES ('swarm-subs', ?, ?, 'worker', 1, 'spawn', 'prof-cc', 'claude', 'local', 'claude-opus-4-6',
                   'read_only', 'inherit', 'primary', ?, ?, 'working', 'active', ?, ?)`,
      )
      .run(name, 'mem-' + name, 'member-' + name, session, now, now);
    backend.db
      .prepare(
        `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, created_at, updated_at)
         VALUES (?, ?, 'local', 'grant-w', 'claude', ?, ?, '{}', 'running', ?, ?)`,
      )
      .run(session, projectA, 'k-' + session, 'h-' + session, now, now);
    backend.db
      .prepare(
        `INSERT INTO swarm_member_sessions(session_id, swarm_id, member_id, member_name, conversation_id, grant_id, status, created_at, updated_at)
         VALUES (?, 'swarm-subs', ?, ?, ?, 'grant-w', 'active', ?, ?)`,
      )
      .run(session, 'mem-' + name, name, 'member-' + name, now, now);
  }
  const run = (session: string, index: number, status: 'running' | 'completed' = 'running') =>
    backend.subagents.update(session, {
      provider: 'claude', native_id: 'child-' + index, title: 'Check ' + index, status, can_stop: true,
      started_at: `2026-12-15T05:00:0${index}.000Z`,
    });
  for (let index = 1; index <= 5; index++) run('sess-worker-a', index);
  run('sess-worker-a', 6, 'completed');
  run('sess-worker-b', 1);

  const { tasks } = await call<BackgroundTasksListResult>('background_tasks.list', {});
  const rows = groupBackgroundTasks(tasks).running.map((task) => [task.member_name, task.kind, task.title]);
  assert.deepEqual(rows.filter(([name, kind]) => name === 'worker-a' && kind === 'subagent').map(([, , title]) => title), [
    'Check 5', 'Check 4', 'Check 3', '另有 2 个子任务运行中',
  ]);
  assert.equal(rows.length, 7);
  assert.equal(rows.findIndex(([, , title]) => title === 'Check 5'), rows.findIndex(([name, kind]) => name === 'worker-a' && kind === 'swarm_member') + 1);
  assert.equal(summarizeBackgroundTasks(tasks).runningCount, 2, 'only the members count as running');

  const latest = tasks.find((task) => task.title === 'Check 5')!;
  const target = { kind: 'swarm', project_id: projectA, conversation_id: conv.id, swarm_id: 'swarm-subs', member_name: 'worker-a' };
  assert.equal(latest.parent_task_id, 'swarm_member:swarm-subs:worker-a');
  assert.match(latest.subtitle!, /@worker-a 的子任务$/);
  assert.deepEqual(latest.navigation, { ...target, subagent_id: latest.id.split(':')[2] });
  const more = tasks.find((task) => task.title.startsWith('另有'))!;
  assert.equal(more.can_stop, false);
  assert.deepEqual(more.navigation, { ...target, subagent_id: null, running_subagents: true });
  assert.deepEqual((await call<BackgroundTasksListResult>('background_tasks.list', { project_id: projectB })).tasks, []);

  // The workbench reads the same turn through its own procedures.
  const overview = await call<{ members: Array<{ member_name: string; running: number }> }>('subagents.swarm.get', { project_id: projectA, swarm_id: 'swarm-subs' });
  assert.deepEqual(overview.members.map((item) => [item.member_name, item.running]), [['worker-a', 5], ['worker-b', 1]]);
  const turn = await call<{ counts: { total: number }; records: unknown[] }>('subagents.turn.get', { project_id: projectA, session_id: 'sess-worker-a', filter: 'running', limit: 2 });
  assert.equal(turn.counts.total, 6);
  assert.equal(turn.records.length, 2);
  const family = await call<Array<{ title: string }>>('subagents.family.get', { project_id: projectA, subagent_id: latest.id.split(':')[2]! });
  assert.deepEqual(family.map((item) => item.title), ['Check 5']);
});

test('lib-background-tasks keeps resident resources and child commands out of the primary running count', () => {
  const zh = (z: string) => z;
  const en = (_z: string, e: string) => e;
  const baseMs = Date.parse('2026-12-15T05:00:00.000Z');

  const mk = (overrides: Partial<BackgroundTaskItem>): BackgroundTaskItem => ({
    id: overrides.id ?? 't1',
    tier: overrides.tier ?? 'running',
    kind: overrides.kind ?? 'command',
    status: overrides.status ?? 'running',
    title: overrides.title ?? 'Task',
    subtitle: overrides.subtitle ?? null,
    project_id: 'p1',
    project_name: 'Work',
    started_at: '2026-12-15T04:58:42.000Z',
    can_stop: true,
    navigation: null,
    ...overrides,
  });

  // 1 active model turn + 1 child command + 1 waiting continuation + 2 services + 3 terminals + 4 browsers
  const tasks: BackgroundTaskItem[] = [
    mk({ id: 'session:p1:s1', tier: 'running', kind: 'model_turn', title: 'Claude · UI' }),
    mk({
      id: 'command:p1:op1',
      tier: 'running',
      kind: 'command',
      parent_task_id: 'session:p1:s1',
      title: 'npm run check',
    }),
    mk({ id: 'background_wait:p1:s0', tier: 'waiting', kind: 'background_wait', status: 'waiting', title: 'Wait CI' }),
    mk({ id: 'service:p1:svc1', tier: 'resident', kind: 'service', title: 'Vite' }),
    mk({ id: 'service:p1:svc2', tier: 'resident', kind: 'service', title: 'API' }),
    mk({ id: 'terminal:p1:t1', tier: 'resident', kind: 'terminal', title: 'pwsh 1' }),
    mk({ id: 'terminal:p1:t2', tier: 'resident', kind: 'terminal', title: 'pwsh 2' }),
    mk({ id: 'terminal:p1:t3', tier: 'resident', kind: 'terminal', title: 'pwsh 3' }),
    mk({ id: 'browser:p1:b1', tier: 'resident', kind: 'browser', title: 'Tab 1' }),
    mk({ id: 'browser:p1:b2', tier: 'resident', kind: 'browser', title: 'Tab 2' }),
    mk({ id: 'browser:p1:b3', tier: 'resident', kind: 'browser', title: 'Tab 3' }),
    mk({ id: 'browser:p1:b4', tier: 'resident', kind: 'browser', title: 'Tab 4' }),
  ];

  const summary = summarizeBackgroundTasks(tasks);
  assert.equal(summary.runningCount, 1, 'child command and 9 resident resources must not inflate runningCount');
  assert.equal(summary.childRunningCount, 1);
  assert.equal(summary.waitingCount, 1);
  assert.equal(summary.residentCount, 9);
  assert.equal(summary.primaryCount, 1);

  assert.equal(formatBackgroundTasksPillLabel(tasks, zh), '1 个运行中');
  assert.equal(formatBackgroundTasksPillLabel(tasks, en), '1 running');
  assert.equal(formatBackgroundTasksHeaderSummary(tasks, zh), '1 个运行中 · 1 个等待中 · 9 项常驻');

  const grouped = groupBackgroundTasks(tasks);
  assert.deepEqual(
    grouped.running.map((item) => item.id),
    ['session:p1:s1', 'command:p1:op1'],
  );
  assert.equal(grouped.waiting.length, 1);
  assert.equal(grouped.resident.length, 9);
  assert.equal(formatResidentBreakdown(grouped.resident, zh), '开发服务 2 · 终端 3 · 浏览器 4');
  assert.equal(formatTaskTimingLabel(tasks[0]!, baseMs), '1m 18s');

  // Resident-only pill stays calm and clear
  assert.equal(formatBackgroundTasksPillLabel(grouped.resident, zh), '常驻资源 9');
  assert.equal(formatBackgroundTasksPillLabel(grouped.waiting, zh), '1 个等待中');

  assert.equal(categoryGlyphKind('background_wait'), 'hourglass');
  assert.equal(categoryGlyphKind('terminal'), 'terminal');
  assert.equal(formatTaskStatusBadge('reconnecting', zh), '重连中');
  assert.equal(formatTaskStatusBadge('running', zh), null);
});

test('workbench UI wires tiered BackgroundTasksIndicator, drawer jump consumers, and exported contracts', () => {
  const uiSource = readFileSync(
    new URL('../packages/workbench/src/ui-background-tasks.tsx', import.meta.url),
    'utf8',
  );
  const cssSource = readFileSync(
    new URL('../packages/workbench/src/styles-background-tasks.css', import.meta.url),
    'utf8',
  );
  const titlebarCssSource = readFileSync(
    new URL('../packages/workbench/src/styles-titlebar.css', import.meta.url),
    'utf8',
  );
  const shellSource = readFileSync(
    new URL('../packages/workbench/src/view-shell.tsx', import.meta.url),
    'utf8',
  );
  const titlebarSource = readFileSync(
    new URL('../packages/workbench/src/ui-titlebar.tsx', import.meta.url),
    'utf8',
  );
  const convSource = readFileSync(
    new URL('../packages/workbench/src/sessions/ConversationDetail.tsx', import.meta.url),
    'utf8',
  );
  const swarmPaneSource = readFileSync(
    new URL('../packages/workbench/src/ui-swarm-pane.tsx', import.meta.url),
    'utf8',
  );
  const teamSource = readFileSync(
    new URL('../packages/workbench/src/ui-team-chat.tsx', import.meta.url),
    'utf8',
  );
  const sidebarSource = readFileSync(
    new URL('../packages/workbench/src/sessions/ConversationSidebar.tsx', import.meta.url),
    'utf8',
  );
  const schemaJson = readFileSync(
    new URL('../packages/contracts/generated/management-api.schema.json', import.meta.url),
    'utf8',
  );
  const openapiJson = readFileSync(
    new URL('../packages/contracts/generated/openapi.json', import.meta.url),
    'utf8',
  );

  // Zero-task 0px footprint when healthy (stays visible on error for retry) + Escape / click-outside + debounced SSE refresh
  assert.match(uiSource, /if \(!hasTasks && !state\.error\) return null;/);
  assert.match(uiSource, /event\.key === 'Escape'/);
  assert.match(uiSource, /document\.addEventListener\('pointerdown', onPointerDown, true\)/);
  assert.match(uiSource, /}, 400\);/);
  assert.match(uiSource, /}, 10_000\);/);
  assert.match(titlebarCssSource, /\.app-titlebar-status:empty\s*\{\s*display:\s*none;/);
  assert.match(cssSource, /\.app-titlebar \.bg-tasks-pill\b/);

  // Mounted globally once in AppTitlebar (left of dock tools) and removed from composer toolbars so bottom controls are never squeezed
  assert.match(titlebarSource, /className="app-titlebar-status"/);
  assert.match(
    shellSource,
    /rightStatus=\{<BackgroundTasksIndicator projectId=\{project\?\.id \?\? null\} placement="bottom" \/>\}/,
  );
  assert.doesNotMatch(convSource, /BackgroundTasksIndicator/);
  assert.doesNotMatch(teamSource, /BackgroundTasksIndicator/);
  assert.doesNotMatch(sidebarSource, /BackgroundTasksIndicator/);
  assert.match(convSource, /consumeDockToolOpen/);
  assert.match(swarmPaneSource, /consumeDockToolOpen/);

  // Exported schemas & OpenAPI include background_tasks.list and background_tasks.stop
  assert.match(schemaJson, /"background_tasks\.list"/);
  assert.match(schemaJson, /"background_tasks\.stop"/);
  assert.match(openapiJson, /background_tasks\.list/);
  assert.match(openapiJson, /background_tasks\.stop/);
});

test('round-2 audit regressions: multi-session cancel, targeted turn cancel, cross-project command guard, late-capture OWNER_STOPPED, failed-turn wait, and agent_test accepted', async (t) => {
  const { backend, hostA, projectA, projectB, call } = await setupHarness(t);
  const now = '2026-12-15T08:00:00.000Z';
  const grantId = hostA.config.grants[0]!.id;

  const seedChatWithDoneOp = async (convId: string, srcId: string, targetId: string, opId: string) => {
    await call<{ id: string }>('conversations.create', {
      id: convId,
      project_id: projectA,
      agent_profile_id: 'prof-cc',
      expected_profile_revision: 1,
    });

    backend.db
      .prepare(
        `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, native_session_id, runtime_directory, result_json, created_at, updated_at)
         VALUES (?, ?, 'local', ?, 'claude', ?, ?, '{}', 'succeeded', ?, '/tmp/rt', '{}', ?, ?)`,
      )
      .run(srcId, projectA, grantId, `k-${srcId}`, `h-${srcId}`, `nat-${srcId}`, now, now);
    backend.db
      .prepare(
        `INSERT INTO conversation_turns (id, conversation_id, key, request_hash, text, kind, status, grant_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'Run build', 'message', 'succeeded', ?, ?, ?)`,
      )
      .run(srcId, convId, `tk-${srcId}`, `th-${srcId}`, grantId, now, now);
    backend.conversations.branchStore.ensure(convId);
    backend.db
      .prepare('UPDATE conversation_branches SET path_json=? WHERE conversation_id=?')
      .run(JSON.stringify([srcId]), convId);

    const chat = backend.conversations.get(convId);
    const bindingHash = (
      backend.conversations.background as unknown as { binding: (c: typeof chat) => string }
    ).binding(chat);

    hostA.store.db
      .prepare(
        `INSERT INTO operations (id, grant_id, tool, key, request_hash, status, result_json, created_at, updated_at)
         VALUES (?, ?, 'commands_exec', ?, ?, 'succeeded', '{"exit_code":0}', ?, ?)`,
      )
      .run(opId, grantId, `ko-${opId}`, `ho-${opId}`, now, now);

    backend.db
      .prepare(
        `INSERT INTO conversation_background_continuations (
           source_session_id, conversation_id, task_turn_id, target_turn_id,
           operation_ids_json, binding_hash, state, reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'waiting', NULL, ?, ?)`,
      )
      .run(srcId, convId, srcId, targetId, JSON.stringify([opId]), bindingHash, now, now);
  };

  // 1. Multi-session batch reconciliation: cancelling B while A is awaiting send must NOT revive B
  await seedChatWithDoneOp('conv-batch-a', 'src-batch-a', 'tgt-batch-a', 'op-batch-a');
  await seedChatWithDoneOp('conv-batch-b', 'src-batch-b', 'tgt-batch-b', 'op-batch-b');
  const bgPorts = (
    backend.conversations.background as unknown as {
      ports: { send: (input: { id: string }) => Promise<unknown> };
    }
  ).ports;
  const origBgSend = bgPorts.send;
  const launchedTargets: string[] = [];
  let releaseA!: () => void;
  let enteredA!: () => void;
  const aEntered = new Promise<void>((resolve) => {
    enteredA = resolve;
  });
  const aGate = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  bgPorts.send = async (input) => {
    launchedTargets.push(input.id);
    if (input.id === 'tgt-batch-a') {
      enteredA();
      await aGate;
    }
    return {};
  };
  try {
    const reconcilePromise = backend.conversations.background.reconcile();
    await Promise.race([aEntered, reconcilePromise]);
    assert.deepEqual(launchedTargets, ['tgt-batch-a'], 'reconcile should have entered A before cancelling B');
    const cancelB = await call<BackgroundTaskStopResult>('background_tasks.stop', {
      task_id: `background_wait:${projectA}:src-batch-b`,
      project_id: projectA,
    });
    assert.equal(cancelB.outcome, 'stopped');
    releaseA();
    await reconcilePromise;

    assert.deepEqual(launchedTargets, ['tgt-batch-a'], 'cancelled batch item B must never launch');
    const rowB = backend.db
      .prepare('SELECT state, reason FROM conversation_background_continuations WHERE source_session_id=?')
      .get('src-batch-b') as { state: string; reason: string };
    assert.equal(rowB.state, 'cancelled');
    assert.equal(rowB.reason, 'owner_stopped');
  } finally {
    bgPorts.send = origBgSend;
  }

  // 2. Targeted cancel must NOT cancel an unrelated pending manual message in the same conversation
  await seedChatWithDoneOp('conv-manual-safe', 'src-old-wait', 'tgt-old-wait', 'op-old-wait');
  const manualPending = { cancelled: false, project_id: projectA, turn_id: 'manual-later' };
  backend.conversations.pending.set('conv-manual-safe', manualPending);
  try {
    const res = await call<BackgroundTaskStopResult>('background_tasks.stop', {
      task_id: `background_wait:${projectA}:src-old-wait`,
      project_id: projectA,
    });
    assert.equal(res.outcome, 'stopped');
    assert.equal(manualPending.cancelled, false, 'cancelling old background wait must not cancel unrelated pending turn');
  } finally {
    backend.conversations.pending.delete('conv-manual-safe');
  }

  // 3. Cross-project command stop must NOT cancel project A's continuation
  await seedChatWithDoneOp('conv-cross-cmd', 'src-cross-cmd', 'tgt-cross-cmd', 'op-only-in-a');
  const crossCmdStop = await call<BackgroundTaskStopResult>('background_tasks.stop', {
    task_id: `command:${projectB}:op-only-in-a`,
    project_id: projectB,
  });
  assert.equal(crossCmdStop.outcome, 'rejected');
  assert.equal(crossCmdStop.stopped, false);
  const crossWaitRow = backend.db
    .prepare('SELECT state FROM conversation_background_continuations WHERE source_session_id=?')
    .get('src-cross-cmd') as { state: string };
  assert.equal(crossWaitRow.state, 'waiting', 'cross-project command stop must not touch project A continuation');
  // Clean up Case 3's waiting row before running Case 4's reconcile()
  const cleanupCross = await call<BackgroundTaskStopResult>('background_tasks.stop', {
    task_id: `background_wait:${projectA}:src-cross-cmd`,
    project_id: projectA,
  });
  assert.equal(cleanupCross.outcome, 'stopped');

  // 4. Stop real command BEFORE continuation is captured -> persisted OWNER_STOPPED blocks late reconciliation
  const realOpId = 'op-real-owner-stop';
  hostA.store.db
    .prepare(
      `INSERT INTO operations (id, grant_id, tool, key, request_hash, status, result_json, created_at, updated_at)
       VALUES (?, ?, 'commands_exec', 'k-real-stop', 'h-real-stop', 'running', NULL, ?, ?)`,
    )
    .run(realOpId, grantId, now, now);
  hostA.commands.start(
    realOpId,
    {
      id: 'node-sleep',
      executable: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 30000)'],
      timeout_ms: 30000,
      max_output_bytes: 65536,
    },
    hostA.config.workspace.root,
  );
  const stopRealRes = await call<BackgroundTaskStopResult>('background_tasks.stop', {
    task_id: `command:${projectA}:${realOpId}`,
    project_id: projectA,
  });
  assert.equal(stopRealRes.outcome, 'stopped');
  const opRowAfterStop = hostA.store.db
    .prepare('SELECT status, result_json FROM operations WHERE id=?')
    .get(realOpId) as { status: string; result_json: string };
  assert.equal(opRowAfterStop.status, 'cancelled');
  assert.equal(JSON.parse(opRowAfterStop.result_json).stop_reason, 'OWNER_STOPPED');

  // Now simulate late continuation registration after command was already owner-stopped
  await call<{ id: string }>('conversations.create', {
    id: 'conv-late-cap',
    project_id: projectA,
    agent_profile_id: 'prof-cc',
    expected_profile_revision: 1,
  });
  backend.db
    .prepare(
      `INSERT INTO agent_sessions (id, project_id, node_id, grant_id, provider, key, request_hash, request_json, status, native_session_id, runtime_directory, result_json, created_at, updated_at)
       VALUES ('src-late-cap', ?, 'local', ?, 'claude', 'k-late', 'h-late', '{}', 'succeeded', 'nat-late', '/tmp/rt', '{}', ?, ?)`,
    )
    .run(projectA, grantId, now, now);
  backend.db
    .prepare(
      `INSERT INTO conversation_turns (id, conversation_id, key, request_hash, text, kind, status, grant_id, created_at, updated_at)
       VALUES ('src-late-cap', 'conv-late-cap', 'tk-late', 'th-late', 'Run long cmd', 'message', 'succeeded', ?, ?, ?)`,
    )
    .run(grantId, now, now);
  backend.conversations.branchStore.ensure('conv-late-cap');
  backend.db
    .prepare('UPDATE conversation_branches SET path_json=? WHERE conversation_id=?')
    .run(JSON.stringify(['src-late-cap']), 'conv-late-cap');
  const lateChat = backend.conversations.get('conv-late-cap');
  const lateBinding = (
    backend.conversations.background as unknown as { binding: (c: typeof lateChat) => string }
  ).binding(lateChat);
  backend.db
    .prepare(
      `INSERT INTO conversation_background_continuations (
         source_session_id, conversation_id, task_turn_id, target_turn_id,
         operation_ids_json, binding_hash, state, reason, created_at, updated_at
       ) VALUES ('src-late-cap', 'conv-late-cap', 'src-late-cap', 'tgt-late-cap', ?, ?, 'waiting', NULL, ?, ?)`,
    )
    .run(JSON.stringify([realOpId]), lateBinding, now, now);

  const lateLaunchedTargets: string[] = [];
  bgPorts.send = async (input) => {
    lateLaunchedTargets.push(input.id);
    return {};
  };
  try {
    await backend.conversations.background.reconcile();
    assert.deepEqual(lateLaunchedTargets, [], 'owner-stopped command must never trigger a late continuation');
    const lateRow = backend.db
      .prepare("SELECT state, reason FROM conversation_background_continuations WHERE source_session_id='src-late-cap'")
      .get() as { state: string; reason: string };
    assert.equal(lateRow.state, 'cancelled');
    assert.equal(lateRow.reason, 'owner_stopped');
  } finally {
    bgPorts.send = origBgSend;
  }

  // 5. Latest turn failed before creating an agent_session must NOT stall prior background wait forever
  await seedChatWithDoneOp('conv-auth-fail', 'src-auth-ok', 'tgt-auth-cont', 'op-auth-done');
  backend.db
    .prepare(
      `INSERT INTO conversation_turns (id, conversation_id, key, request_hash, text, kind, status, created_at, updated_at)
       VALUES ('turn-auth-failed', 'conv-auth-fail', 'tk-af', 'th-af', 'Denied prompt', 'message', 'failed', ?, ?)`,
    )
    .run(now, now);
  backend.db
    .prepare('UPDATE conversation_branches SET path_json=? WHERE conversation_id=?')
    .run(JSON.stringify(['src-auth-ok', 'turn-auth-failed']), 'conv-auth-fail');
  const resumedAfterFail: string[] = [];
  bgPorts.send = async (input) => {
    resumedAfterFail.push(input.id);
    return {};
  };
  try {
    await backend.conversations.background.reconcile();
    assert.deepEqual(resumedAfterFail, ['tgt-auth-cont']);
  } finally {
    bgPorts.send = origBgSend;
  }

  // 6. agent_test cancellation returns 'accepted' when state is still 'cancelling'
  const origTestCancel = backend.agentTests.cancel.bind(backend.agentTests);
  try {
    backend.agentTests.cancel = ((testId: string) => ({
      id: testId,
      state: 'cancelling',
    })) as unknown as typeof backend.agentTests.cancel;
    const cancelTestRes = await call<BackgroundTaskStopResult>('background_tasks.stop', {
      task_id: 'agent_test:test-123',
    });
    assert.equal(cancelTestRes.outcome, 'accepted');
    assert.equal(cancelTestRes.stopped, false);
  } finally {
    backend.agentTests.cancel = origTestCancel;
  }
});
