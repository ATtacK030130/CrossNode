import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { createFixture } from '../scripts/fixture.ts';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-interject-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'no-service'),
  });
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  backend.prepareFreshClaudeConversation = async () => {};
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(resolved, path.resolve(directory));
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any).data;
  return { host, fixture, backend, call, projectId: fixture.config.workspace.id };
}

async function startCoordinator(t: TestContext, runtimeOptions: Record<string, unknown>) {
  const { backend, call, projectId, host } = await setup(t);
  await call('agent_profiles.create', {
    id: 'codex-swarm-profile',
    name: 'Codex Swarm Profile',
    node_id: 'local',
    provider: 'codex',
    executable: process.execPath,
    model: 'gpt-5.4',
    reasoning_effort: 'high',
    web_search: 'disabled',
  });
  await call('conversations.create', {
    id: 'swarm-steer-chat',
    project_id: projectId,
    agent_profile_id: 'codex-swarm-profile',
    expected_profile_revision: 1,
    runtime_options: runtimeOptions,
    settings: {
      authorization: {
        permission_mode: 'full_access',
        full_access_confirmed: true,
        modes: ['read', 'edit', 'execute'],
      },
    },
  });

  // Intercept session execution so the coordinator turn stays actively running without spawning a real CLI.
  let activeSessionId: string | null = null;
  let releaseLaunch!: () => void;
  const holdLaunch = new Promise<void>(resolve => { releaseLaunch = resolve; });
  const delivered: Array<{ sessionId: string; id: string; text: string }> = [];
  const interrupts: string[] = [];
  let capabilityCalls = 0;

  (backend.sessions as any).launch = ({ id }: { id: string }) => {
    activeSessionId = id;
    backend.db.prepare("UPDATE agent_sessions SET status='running' WHERE id=?").run(id);
    return holdLaunch;
  };
  const origClose = backend.close.bind(backend);
  backend.close = async () => {
    await backend.swarmService.close();
    releaseLaunch();
    await Promise.all([...backend.sessions.live.values()].map(session => session.done));
    return await origClose();
  };
  const optionsFor = (id: string) => JSON.parse(String(backend.db.prepare(
    'SELECT inference_options_json FROM agent_sessions WHERE id=?',
  ).get(id)!.inference_options_json));

  backend.sessions.conversationRuntimes.interjectionCapability = (_convId, sessionId) => {
    capabilityCalls++;
    return sessionId === activeSessionId
      ? { supported: true }
      : { supported: false, reason: 'NO_ACTIVE_TURN' };
  };
  backend.sessions.conversationRuntimes.interject = async (_convId, sessionId, input) => {
    delivered.push({ sessionId, id: input.id, text: input.text });
    return { status: 'accepted', delivery: 'current_turn', native_message_id: `native_${input.id}` };
  };
  (backend.conversations.interjections as any).ports.interrupt = (_convId: string, sessionId: string) => {
    interrupts.push(sessionId);
  };

  // Start a read-only Swarm on a full_access host conversation (verifying host permission never widens coordinator grant).
  await call('swarm.start', {
    project_id: projectId,
    host_conversation_id: 'swarm-steer-chat',
    title: 'Interject Test Swarm',
    goal: 'Verify steer and queue send_now on visible coordinator turn',
    prompt: 'Investigate module A',
    permission_ceiling: 'read_only',
    write_ceiling_confirmed: false,
    base_mode: 'head',
    idempotency_key: 'start-interject-swarm',
  });

  // Wait for coordinator wake dispatch to attach turn and create session.
  for (let i = 0; i < 40 && !activeSessionId; i++) await tick();
  assert.ok(activeSessionId, 'coordinator turn should be active');

  const conv = backend.conversations.get('swarm-steer-chat');
  assert.equal(conv.active_session_id, activeSessionId);
  assert.deepEqual(optionsFor(activeSessionId), runtimeOptions);
  const grant = host.config.grants.find(g => g.session_id === activeSessionId)!;
  assert.equal(grant.permission_mode, 'read_only');
  return { backend, call, conv, activeSessionId, grant, optionsFor, delivered, interrupts, capabilityCalls: () => capabilityCalls };
}

test('Swarm coordinator keeps explicit clears instead of reapplying profile defaults', async t => {
  const { call, conv } = await startCoordinator(t, { model: null, reasoning_effort: null, subagent_policy: null });
  const result = await call('conversations.interject', {
    id: 'steer-cleared', conversation_id: conv.id, idempotency_key: 'steer-cleared',
    expected_revision: conv.revision, text: 'Continue', mode: 'steer',
  });
  assert.equal(result.status, 'dispatching');
});

test('Swarm coordinator steers the next visible turn after a deferred model switch', async t => {
  const { backend, call, grant, conv, optionsFor, delivered } = await startCoordinator(t, {
    model: 'gpt-5.4', subagent_policy: 'aggressive',
  });
  const service = backend.swarmService;
  const swarm_id = grant.swarm!.swarm_id;
  service.ports.listModels = () => ({ models: [{ id: 'gpt-5.4-mini' }] });
  await service.invoke(grant, 'swarm_switch_model', {
    target_name: 'coordinator', model: 'gpt-5.4-mini', reasoning_effort: null,
    reason: 'Use the smaller model next turn', idempotency_key: 'switch-next',
  });
  assert.equal(backend.conversations.get(conv.id).runtime_options.model, 'gpt-5.4');
  backend.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id=?").run(grant.session_id);
  backend.db.prepare("UPDATE conversation_turns SET status='succeeded' WHERE id=?").run(grant.session_id);
  await service.settleTurn(swarm_id, 'coordinator', grant.session_id, grant.id, null, {
    outcome: 'succeeded', final_assistant_text: 'Ready',
  });
  await service.ownerInvoke('swarm.send', { swarm_id, text: 'Next task', idempotency_key: 'next', await_dispatch: true });
  const next = backend.conversations.get(conv.id);
  assert.ok(next.active_session_id && next.active_session_id !== grant.session_id);
  assert.deepEqual(next.runtime_options, { model: 'gpt-5.4-mini', subagent_policy: 'aggressive' });
  assert.deepEqual(optionsFor(next.active_session_id), next.runtime_options);
  await call('conversations.interject', {
    id: 'steer-next', conversation_id: conv.id, idempotency_key: 'steer-next',
    expected_revision: next.revision, text: 'Continue', mode: 'steer',
  });
  await tick();
  assert.deepEqual(delivered, [{ sessionId: next.active_session_id, id: 'steer-next', text: 'Continue' }]);
});

test('Swarm coordinator visible turns support native steer and queue send_now without spurious interrupts', async (t) => {
  const { backend, call, conv, activeSessionId, delivered, interrupts, capabilityCalls } = await startCoordinator(t, {
    reasoning_effort: 'persistent', subagent_policy: 'aggressive',
  });

  // 1. Direct steer (Alt+Enter) delivers natively into the active turn with zero interrupts.
  const steered = await call('conversations.interject', {
    id: 'steer-1',
    conversation_id: 'swarm-steer-chat',
    idempotency_key: 'steer-1',
    expected_revision: conv.revision,
    text: 'Also check edge case 1',
    mode: 'steer',
  });
  await tick();
  assert.equal(steered.status, 'dispatching');
  assert.equal(backend.conversations.interjections.get({ conversation_id: 'swarm-steer-chat', id: 'steer-1' }).delivery, 'current_turn');
  assert.equal(interrupts.length, 0);
  assert.ok(capabilityCalls() >= 1);

  // 2. Queue then send_now with interrupt_if_unsteerable: true steers natively instead of interrupting!
  const queued = await call('conversations.interject', {
    id: 'queue-1',
    conversation_id: 'swarm-steer-chat',
    idempotency_key: 'queue-1',
    expected_revision: conv.revision,
    text: 'Also check edge case 2',
    mode: 'queue',
  });
  assert.equal(queued.status, 'queued');
  const promoted = await call('conversations.interjection.send_now', {
    conversation_id: 'swarm-steer-chat',
    id: 'queue-1',
    interrupt_if_unsteerable: true,
  });
  await tick();
  assert.equal(promoted.status, 'dispatching');
  assert.equal(backend.conversations.interjections.get({ conversation_id: 'swarm-steer-chat', id: 'queue-1' }).delivery, 'current_turn');
  assert.deepEqual(
    delivered.map((d) => [d.sessionId, d.text]),
    [
      [activeSessionId, 'Also check edge case 1'],
      [activeSessionId, 'Also check edge case 2'],
    ],
  );
  assert.deepEqual(interrupts, []);

  // 3. Submitting an interjection with altered runtime_options still blocks native steer and falls back to interrupt.
  const changedInterject = await call('conversations.interject', {
    id: 'steer-changed',
    conversation_id: 'swarm-steer-chat',
    idempotency_key: 'steer-changed',
    expected_revision: conv.revision,
    text: 'Use the new model',
    mode: 'steer',
    interrupt_if_unsteerable: true,
    runtime_options: {
      model: 'gpt-5.4-mini',
      reasoning_effort: 'persistent',
      subagent_policy: 'aggressive',
    },
  });
  assert.equal(changedInterject.status, 'queued');
  assert.deepEqual(interrupts, [activeSessionId]);
});

test('conversations.cancel stops both coordinator and active/queued Swarm workers while keeping Swarm open', async (t) => {
  const { backend, call, grant, conv, activeSessionId } = await startCoordinator(t, {
    subagent_policy: 'aggressive',
  });
  const service = backend.swarmService;
  const swarmId = grant.swarm!.swarm_id;

  const cancelledSessions: Array<{ id: string; nativeInterrupt?: boolean }> = [];
  const origCancel = backend.sessions.cancel.bind(backend.sessions);
  backend.sessions.cancel = (async (id: string, reason?: any, options?: any) => {
    cancelledSessions.push({ id, nativeInterrupt: options?.nativeInterrupt });
    try {
      return await origCancel(id, reason, options);
    } catch {
      return undefined as any;
    }
  }) as typeof backend.sessions.cancel;

  // Enroll three workers: one actively working, one queued, and one already failed.
  await service.invoke(grant, 'swarm_spawn', {
    name: 'worker-run',
    brief: 'Long running task',
    permission: 'read_only',
    workspace: 'inherit',
    idempotency_key: 'spawn-worker-run',
  });
  await service.invoke(grant, 'swarm_spawn', {
    name: 'worker-queued',
    brief: 'Queued task',
    permission: 'read_only',
    workspace: 'inherit',
    idempotency_key: 'spawn-worker-queued',
  });
  await service.invoke(grant, 'swarm_spawn', {
    name: 'worker-failed',
    brief: 'Previously failed task',
    permission: 'read_only',
    workspace: 'inherit',
    idempotency_key: 'spawn-worker-failed',
  });
  for (let i = 0; i < 40; i++) {
    const wRun = service.store.getMember(swarmId, 'worker-run');
    if (wRun.member_state === 'working' && wRun.active_session_id) break;
    await tick();
  }
  const workerRunBefore = service.store.getMember(swarmId, 'worker-run');
  assert.equal(workerRunBefore.member_state, 'working');
  assert.ok(workerRunBefore.active_session_id);

  // Pin worker-queued as queued (no session yet) and worker-failed as failed with an error.
  service.store.updateMemberState(swarmId, 'worker-queued', {
    member_state: 'queued',
    runtime_state: 'cold',
    active_session_id: null,
    active_grant_id: null,
  });
  service.store.updateMemberState(swarmId, 'worker-failed', {
    member_state: 'failed',
    runtime_state: 'cold',
    active_session_id: null,
    active_grant_id: null,
    last_error: { code: 'PRIOR_ERROR', message: 'Keep prior failure state' },
  });

  // 1. Clicking Stop in main chat cancels BOTH coordinator and active/queued workers.
  await call('conversations.cancel', { conversation_id: conv.id });

  const cancelledIds = new Set(cancelledSessions.map((entry) => entry.id));
  assert.ok(cancelledIds.has(activeSessionId), 'coordinator session should be cancelled');
  assert.ok(cancelledIds.has(workerRunBefore.active_session_id!), 'working worker session should be cancelled');
  assert.ok(
    cancelledSessions.some((entry) => entry.id === workerRunBefore.active_session_id && entry.nativeInterrupt === true),
    'worker cancellation should pass nativeInterrupt: true',
  );
  assert.equal(service.store.getMember(swarmId, 'coordinator').member_state, 'stopped');
  assert.equal(service.store.getMember(swarmId, 'worker-run').member_state, 'stopped');
  assert.equal(service.store.getMember(swarmId, 'worker-run').active_session_id, null);
  assert.equal(service.store.getMember(swarmId, 'worker-queued').member_state, 'stopped');
  // Unrelated failed member is untouched and Swarm stays active.
  assert.equal(service.store.getMember(swarmId, 'worker-failed').member_state, 'failed');
  assert.equal(service.store.getMember(swarmId, 'worker-failed').last_error?.code, 'PRIOR_ERROR');
  assert.equal(service.store.getSwarm(swarmId).status, 'active');

  // 2. When coordinator is already waiting (idle main turn) and only a worker is running,
  // conversations.cancel still stops that worker.
  cancelledSessions.length = 0;
  backend.sessions.live.delete(activeSessionId);
  backend.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id=?").run(activeSessionId);
  backend.db.prepare("UPDATE conversation_turns SET status='succeeded' WHERE id=?").run(activeSessionId);
  assert.equal(backend.conversations.get(conv.id).active_session_id, null);
  service.store.updateMemberState(swarmId, 'coordinator', {
    member_state: 'waiting',
    runtime_state: 'warm',
    active_session_id: null,
    active_grant_id: null,
  });
  service.store.updateMemberState(swarmId, 'worker-run', {
    member_state: 'working',
    runtime_state: 'active',
    active_session_id: 'sws_worker_solo_running',
    active_grant_id: null,
  });

  await call('conversations.cancel', { conversation_id: conv.id });
  assert.deepEqual(cancelledSessions, [{ id: 'sws_worker_solo_running', nativeInterrupt: true }]);
  assert.equal(service.store.getMember(swarmId, 'worker-run').member_state, 'stopped');
  assert.equal(service.store.getMember(swarmId, 'coordinator').member_state, 'waiting');
});
