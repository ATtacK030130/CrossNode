import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import {
  SwarmService,
  type SwarmServicePorts,
  type SwarmTurnDispatchContext,
  type SwarmTurnSettlement,
} from '../packages/coordinator/src/swarm-service.ts';
import { SWARM_COORDINATOR_NAME, SwarmStore, swarmMemberResumeAtMs } from '../packages/swarm/src/index.ts';

const HOUR = 3_600_000;
const GRACE = 15_000;
const START = Date.now();

function createHarness(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants = new Map<string, Grant>();
  const dispatched: SwarmTurnDispatchContext[] = [];
  const mainTurns: string[] = [];
  let grantSeq = 0;
  const clock = { now: START };
  const prefs = { autoContinue: true };
  const host = {
    config: { workspace: { id: 'proj_limit', root: 'D:/tmp/swarm-limit' }, state_dir: 'D:/tmp/swarm-limit-state', grants: [] },
    files: { root: 'D:/tmp/swarm-limit', rootIdentity: 'mock_limit' },
    runningCommandsForCheckout: () => 0,
    store: {
      db: new DatabaseSync(':memory:'),
      revoke: () => {},
      localGet: () => { throw new Error('NOT_FOUND'); },
      reconciliation: () => null,
    },
    commands: { running: new Map() },
  } as unknown as Host;
  const ports: SwarmServicePorts = {
    host: () => host,
    profiles: {
      get: () => ({
        id: 'prof_agy', name: 'Agy', provider: 'antigravity', node_id: 'local', model: 'model-a', reasoning_effort: 'high', revision: 1,
      }) as never,
    },
    sessions: {
      create: () => { throw new Error('dispatchTurn intercepts sessions.create'); },
      cancel: (id: string) => ({ id, status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    } as never,
    resolveHostConversation: () => ({ agent_profile_id: 'prof_agy', checkout_id: 'primary', model: 'model-a', reasoning_effort: 'high' }),
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId, head_oid: 'head_0', tree_oid: 'tree_0', branch: 'main', dirty_files: [], is_git: true,
    }),
    issueGrant: async (input) => {
      const id = `grant_limit_${++grantSeq}`;
      grants.set(id, {
        id, token_hash: 'sha256:' + '0'.repeat(64), session_id: input.session_id, workspace_id: input.project_id,
        permission_mode: input.permission_mode, modes: input.modes, expires_at: new Date(START + 24 * HOUR).toISOString(),
        command_profiles: [], browser_ids: [], visual_origins: [], artifact_ids: [], approval_tools: [],
        workspace_jailed: input.workspace_jailed, swarm: input.swarm,
      });
      return { id };
    },
    hasUnlandedChanges: () => false,
    nowMs: () => clock.now,
    isUsageLimitAutoContinueEnabled: () => prefs.autoContinue,
    attachCoordinatorMainTurn: ({ sessionId }) => {
      mainTurns.push(sessionId);
      return { parentSessionId: null };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return undefined;
    },
  };
  const services: SwarmService[] = [];
  const open = () => {
    const service = new SwarmService(db, store, ports);
    services.push(service);
    return service;
  };
  t.after(async () => {
    for (const service of services) await service.close();
    db.close();
  });
  const service = open();

  const waitFor = async (predicate: () => boolean, label: string) => {
    const deadline = Date.now() + 3000;
    while (!predicate()) {
      if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const turns = (name: string) => dispatched.filter((ctx) => ctx.member.name === name);
  const settle = async (swarmId: string, name: string, settlement: SwarmTurnSettlement, on = service) => {
    const ctx = turns(name).at(-1)!;
    await on.settleTurn(swarmId, name, ctx.session_id, ctx.grant_id, null, settlement);
    return ctx.session_id;
  };
  const limit = (resetInMs: number | null, worked = true): SwarmTurnSettlement => ({
    outcome: 'failed',
    had_external_evidence: worked,
    native_session_id: 'native_1',
    error: {
      code: 'ANTIGRAVITY_RATE_LIMITED',
      message: 'Antigravity 当前模型额度已达上限',
      ...(resetInMs === null ? {} : { usage_limit: { resets_at: new Date(clock.now + resetInMs).toISOString() } }),
    },
  });
  const start = async (workers: string[] = []) => {
    const snap = (await service.ownerInvoke('swarm.start', {
      project_id: 'proj_limit', host_conversation_id: 'conv_limit', prompt: 'Split the work',
      permission_ceiling: 'workspace_full', write_ceiling_confirmed: true, idempotency_key: 'start_limit',
    })) as { swarm: { id: string } };
    const swarmId = snap.swarm.id;
    await service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
    for (const name of workers) {
      await service.invoke(grants.get(turns(SWARM_COORDINATOR_NAME).at(-1)!.grant_id)!, 'swarm_spawn', {
        idempotency_key: `spawn_${name}`, name, brief: `Task for ${name}`, permission: 'workspace_full', workspace: 'inherit',
      });
    }
    await waitFor(() => workers.every((name) => turns(name).length === 1), 'initial worker turns');
    return swarmId;
  };
  const coordinator = (swarmId: string) => store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  return { clock, prefs, store, service, open, dispatched, mainTurns, turns, settle, limit, start, waitFor, coordinator };
}

test('a coordinator nudge turn that hits the limit continues at the real reset time, visibly', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.start(['worker-a']);
  await h.settle(swarmId, SWARM_COORDINATOR_NAME, { outcome: 'succeeded', final_assistant_text: 'Working on it.' });
  assert.equal(h.mainTurns.length, 1);

  // A silent watchdog nudge: nothing unread and no main chat turn.
  (h.service as any).pendingWatchdogNudge.set(`${swarmId}:${SWARM_COORDINATOR_NAME}`, 'Please check progress.');
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.turns(SWARM_COORDINATOR_NAME).length, 2);
  assert.equal(h.mainTurns.length, 1);

  const source = await h.settle(swarmId, SWARM_COORDINATOR_NAME, h.limit(HOUR));
  assert.equal(h.coordinator(swarmId).member_state, 'queued');
  assert.equal(swarmMemberResumeAtMs(h.coordinator(swarmId)), START + HOUR + GRACE);
  assert.deepEqual(h.service.usageLimitWaitConversationIds(), ['conv_limit']);
  assert.equal(h.service.usageLimitWaitForConversation('conv_limit')?.source_session_id, source);

  // Well past the old five-minute cap, and still before the reset.
  h.clock.now = START + HOUR;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.turns(SWARM_COORDINATOR_NAME).length, 2);

  h.clock.now = START + HOUR + GRACE;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const resumed = h.turns(SWARM_COORDINATOR_NAME)[2]!;
  assert.match(resumed.prompt, /cut off by a provider usage limit\. Continue where you left off/);
  assert.equal(h.mainTurns.at(-1), resumed.session_id);
  assert.equal(h.service.usageLimitWaitForConversation('conv_limit'), null);
});

test('a wait survives a restart and resumes exactly once', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.start();
  await h.settle(swarmId, SWARM_COORDINATOR_NAME, h.limit(HOUR));
  await h.service.close();

  const restarted = h.open();
  await restarted.runWatchdogTick();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(h.turns(SWARM_COORDINATOR_NAME).length, 1);
  await restarted.close();

  h.clock.now = START + 2 * HOUR;
  const later = h.open();
  await later.runWatchdogTick();
  await later.runWatchdogTick();
  await h.waitFor(() => h.turns(SWARM_COORDINATOR_NAME).length === 2, 'resumed after restart');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(h.turns(SWARM_COORDINATOR_NAME).length, 2);
});

test('a limited worker waits alone and its manager learns when it continues', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.start(['worker-a', 'worker-b']);
  await h.settle(swarmId, SWARM_COORDINATOR_NAME, { outcome: 'succeeded', final_assistant_text: 'Briefed.' });
  await h.settle(swarmId, 'worker-a', h.limit(HOUR));

  const resumeAt = new Date(START + HOUR + GRACE).toISOString();
  const notices = h.store.readBoardMessages(swarmId, { limit: 100 }).messages.filter((m) => m.body.startsWith('[Host] Worker'));
  assert.equal(notices.length, 1);
  assert.ok(notices[0]!.body.includes(`continues by itself at ${resumeAt}`), notices[0]!.body);
  assert.doesNotMatch(notices[0]!.body, /will not continue/);
  assert.equal(h.store.getMember(swarmId, 'worker-b').member_state, 'working');
  await h.waitFor(() => h.turns(SWARM_COORDINATOR_NAME).length === 2, 'manager woken');
  assert.ok(h.turns(SWARM_COORDINATOR_NAME)[1]!.prompt.includes(`resumes_at="${resumeAt}"`));
});

test('an owner message, a retry and a model switch each end the wait at once', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.start(['worker-a', 'worker-b']);
  for (const name of [SWARM_COORDINATOR_NAME, 'worker-a', 'worker-b']) await h.settle(swarmId, name, h.limit(HOUR));

  await h.service.ownerInvoke('swarm.send', { swarm_id: swarmId, text: 'Try again now', idempotency_key: 'send_now', await_dispatch: true });
  assert.equal(h.turns(SWARM_COORDINATOR_NAME).length, 2);
  assert.match(h.turns(SWARM_COORDINATOR_NAME)[1]!.prompt, /Try again now/);

  const retried = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId, target_name: 'worker-a', idempotency_key: 'retry_now',
  })) as { queued: boolean };
  assert.equal(retried.queued, true);
  await h.waitFor(() => h.turns('worker-a').length === 2, 'retried worker');

  await h.service.ownerInvoke('swarm.member_switch_model', {
    swarm_id: swarmId, target_name: 'worker-b', reasoning_effort: 'low', reason: 'Only the effort', idempotency_key: 'switch_effort',
  });
  assert.equal(swarmMemberResumeAtMs(h.store.getMember(swarmId, 'worker-b')), START + HOUR + GRACE);
  await h.service.ownerInvoke('swarm.member_switch_model', {
    swarm_id: swarmId, target_name: 'worker-b', model: 'model-b', reason: 'Other quota', idempotency_key: 'switch_model',
  });
  await h.waitFor(() => h.turns('worker-b').length === 2, 'switched worker');
});

test('auto-continue off or an unknown reset time leaves the member failed but retryable', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.start(['worker-a']);
  await h.settle(swarmId, SWARM_COORDINATOR_NAME, h.limit(null));
  assert.equal(h.coordinator(swarmId).member_state, 'failed');
  assert.equal(h.service.usageLimitWaitForConversation('conv_limit'), null);

  await h.settle(swarmId, 'worker-a', h.limit(HOUR));
  assert.equal(h.store.getMember(swarmId, 'worker-a').member_state, 'queued');
  h.prefs.autoContinue = false;
  h.service.reconcileUsageLimitWaits();
  assert.equal(h.store.getMember(swarmId, 'worker-a').member_state, 'failed');
  const retried = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId, target_name: 'worker-a', idempotency_key: 'retry_off',
  })) as { queued: boolean };
  assert.equal(retried.queued, true);
  await h.waitFor(() => h.turns('worker-a').length === 2, 'manual retry');
  await h.settle(swarmId, 'worker-a', h.limit(HOUR));
  assert.equal(h.store.getMember(swarmId, 'worker-a').member_state, 'failed');
});

test('limits without progress back off and then stop; progress starts the count again', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.start();
  // The provider keeps naming a reset time that has already passed.
  let previousDelay = 0;
  for (let hit = 1; hit <= 5; hit++) {
    await h.settle(swarmId, SWARM_COORDINATOR_NAME, h.limit(-HOUR, false));
    const delay = swarmMemberResumeAtMs(h.coordinator(swarmId))! - h.clock.now;
    assert.ok(delay > previousDelay, `hit ${hit}: ${delay}ms`);
    previousDelay = delay;
    h.clock.now += delay;
    await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
    assert.equal(h.turns(SWARM_COORDINATOR_NAME).length, hit + 1);
  }
  await h.settle(swarmId, SWARM_COORDINATOR_NAME, h.limit(-HOUR, false));
  assert.equal(h.coordinator(swarmId).member_state, 'failed');
  assert.equal(h.service.usageLimitWaitForConversation('conv_limit')?.chain_limited, true);

  await h.service.ownerInvoke('swarm.send', { swarm_id: swarmId, text: 'Go on', idempotency_key: 'go_on', await_dispatch: true });
  for (let hit = 0; hit < 7; hit++) {
    await h.settle(swarmId, SWARM_COORDINATOR_NAME, h.limit(HOUR));
    h.clock.now += HOUR + GRACE;
    await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  }
  assert.equal(h.coordinator(swarmId).member_state, 'working');
});

test('a paused Swarm stays paused after the reset and continues once resumed', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.start();
  await h.settle(swarmId, SWARM_COORDINATOR_NAME, h.limit(HOUR));
  await h.service.ownerInvoke('swarm.pause', { swarm_id: swarmId, reason: 'Hold' });
  h.clock.now = START + 2 * HOUR;
  await h.service.runWatchdogTick();
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.turns(SWARM_COORDINATOR_NAME).length, 1);
  assert.equal(h.service.usageLimitWaitForConversation('conv_limit')?.paused, true);

  await h.service.ownerInvoke('swarm.resume', { swarm_id: swarmId });
  await h.waitFor(() => h.turns(SWARM_COORDINATOR_NAME).length === 2, 'resumed by the owner');
});

test('the main chat card follows the coordinator wait, and its actions go through the Swarm', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-limit-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'no-service') });
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  let releaseLaunches!: () => void;
  const holdLaunches = new Promise<void>((resolve) => { releaseLaunches = resolve; });
  t.after(async () => {
    await backend.swarmService.close();
    releaseLaunches();
    await Promise.all([...backend.sessions.live.values()].map((session) => session.done));
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any).data;
  const launched: string[] = [];
  (backend.sessions as any).launch = ({ id }: { id: string }) => {
    launched.push(id);
    backend.db.prepare("UPDATE agent_sessions SET status='running' WHERE id=?").run(id);
    return holdLaunches;
  };
  const until = async (predicate: () => boolean, label: string) => {
    for (let i = 0; i < 200 && !predicate(); i++) await new Promise((resolve) => setTimeout(resolve, 15));
    assert.ok(predicate(), label);
  };
  const projectId = fixture.config.workspace.id;
  await call('agent_profiles.create', {
    id: 'codex-limit', name: 'Codex Limit', node_id: 'local', provider: 'codex', executable: process.execPath,
    model: 'gpt-5.4', reasoning_effort: 'high', web_search: 'disabled',
  });
  await call('conversations.create', {
    id: 'limit-chat', project_id: projectId, agent_profile_id: 'codex-limit', expected_profile_revision: 1,
  });
  await call('swarm.start', {
    project_id: projectId, host_conversation_id: 'limit-chat', prompt: 'Investigate module A',
    permission_ceiling: 'read_only', write_ceiling_confirmed: false, base_mode: 'head', idempotency_key: 'start-limit',
  });
  await until(() => launched.length === 1, 'coordinator started');

  const hitLimit = async (id: string) => {
    const error = {
      code: 'CODEX_USAGE_LIMIT', message: 'limit',
      usage_limit: { window: 'session', resets_at: new Date(Date.now() + HOUR).toISOString() },
    };
    const swarm = backend.swarmStore.getSwarmByConversation('limit-chat')!;
    const member = backend.swarmStore.getMember(swarm.id, SWARM_COORDINATOR_NAME);
    backend.sessions.live.delete(id);
    backend.db.prepare("UPDATE agent_sessions SET status='failed',result_json=? WHERE id=?").run(JSON.stringify({ error }), id);
    backend.db.prepare("UPDATE conversation_turns SET status='failed',error_json=? WHERE id=?").run(JSON.stringify(error), id);
    await backend.swarmService.settleTurn(swarm.id, SWARM_COORDINATOR_NAME, id, member.active_grant_id!, null, {
      outcome: 'failed', had_external_evidence: true, error: error as never,
    });
  };
  await hitLimit(launched[0]!);
  const card = (await call('conversations.get', { conversation_id: 'limit-chat' })).usage_limit_continue_state;
  assert.equal(card.state, 'scheduled');
  assert.equal(card.source_session_id, launched[0]);
  const listed = backend.conversations.list({ project_id: projectId } as never).find((c) => c.id === 'limit-chat')!;
  assert.equal(listed.usage_limit_continue_state?.state, 'scheduled');

  // Continue now: one new coordinator turn inside the Swarm, no ordinary reply beside it.
  const resumed = await call('conversations.usage_limit_continue.resume_now', {
    conversation_id: 'limit-chat', source_session_id: launched[0], idempotency_key: 'resume-1',
  });
  await until(() => launched.length === 2, 'coordinator continued');
  assert.equal(resumed.turn.id, launched[1]);
  const swarm = backend.swarmStore.getSwarmByConversation('limit-chat')!;
  assert.equal(backend.swarmStore.getMember(swarm.id, SWARM_COORDINATOR_NAME).active_session_id, launched[1]);
  assert.equal((await call('conversations.get', { conversation_id: 'limit-chat' })).usage_limit_continue_state, null);

  // Cancel: the Swarm stops waiting and the conversation service does not take over.
  await hitLimit(launched[1]!);
  const cancelled = await call('conversations.usage_limit_continue.cancel', {
    conversation_id: 'limit-chat', source_session_id: launched[1],
  });
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(backend.swarmStore.getMember(swarm.id, SWARM_COORDINATOR_NAME).member_state, 'failed');
});
