import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CrossnodeError, type Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
  type SwarmTurnSettlement,
} from '../packages/coordinator/src/swarm-service.ts';
import {
  buildWorkerFailureNotice,
  classifySwarmWorkerFailure,
  SWARM_COORDINATOR_NAME,
  SwarmStore,
} from '../packages/swarm/src/index.ts';

function createHarness(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants = new Map<string, Grant>();
  const dispatched: SwarmTurnDispatchContext[] = [];
  const dispatchErrors = new Map<string, Error>();
  let grantSeq = 0;
  const host = {
    config: {
      workspace: { id: 'proj_notice', root: 'D:/tmp/swarm-notice-test' },
      state_dir: 'D:/tmp/swarm-notice-test-state',
      grants: [],
    },
    files: { root: 'D:/tmp/swarm-notice-test', rootIdentity: 'mock_notice' },
    runningCommandsForCheckout: () => 0,
    store: {
      db: new DatabaseSync(':memory:'),
      revoke: () => {},
      localGet: () => {
        throw new Error('NOT_FOUND');
      },
      reconciliation: () => null,
    },
    commands: { running: new Map() },
  } as unknown as Host;
  const profile = {
    id: 'prof_claude',
    name: 'Claude Main',
    provider: 'claude' as const,
    node_id: 'local',
    model: 'claude-opus-4-6',
    reasoning_effort: 'high',
    revision: 1,
  };
  const service = new SwarmService(db, store, {
    host: () => host,
    profiles: {
      get: () => profile as ReturnType<SwarmService['ports']['profiles']['get']>,
    },
    sessions: {
      create: () => {
        throw new Error('dispatchTurn intercepts sessions.create');
      },
      cancel: (id: string) => ({ id, status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    },
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: 'primary',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId,
      head_oid: 'head_0',
      tree_oid: 'tree_0',
      branch: 'main',
      dirty_files: [],
      is_git: true,
    }),
    issueGrant: async (input) => {
      const id = `grant_notice_${++grantSeq}`;
      grants.set(id, {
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
    dispatchTurn: async (ctx) => {
      const error = dispatchErrors.get(ctx.member.name);
      if (error) throw error;
      dispatched.push(ctx);
      return undefined;
    },
  });
  t.after(async () => {
    await service.close();
    db.close();
  });

  const waitFor = async (predicate: () => boolean, label: string) => {
    const deadline = Date.now() + 3000;
    while (!predicate()) {
      if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const turns = (name: string) => dispatched.filter((ctx) => ctx.member.name === name);
  const settle = async (swarmId: string, name: string, settlement: SwarmTurnSettlement) => {
    const ctx = turns(name).at(-1)!;
    await service.settleTurn(swarmId, name, ctx.session_id, ctx.grant_id, null, settlement);
  };
  const notices = (swarmId: string) =>
    store
      .readBoardMessages(swarmId, { limit: 100 })
      .messages.filter((m) => m.sender_name === null && m.body.startsWith('[Host] Worker'));
  const coordinatorGrant = () => grants.get(turns(SWARM_COORDINATOR_NAME).at(-1)!.grant_id)!;

  /** Coordinator has briefed `workers`, finished its own turn, and every worker is running. */
  const startWith = async (workers: string[]) => {
    const snap = (await service.ownerInvoke('swarm.start', {
      project_id: 'proj_notice',
      host_conversation_id: 'conv_notice',
      prompt: 'Split the work',
      permission_ceiling: 'workspace_full',
      write_ceiling_confirmed: true,
      idempotency_key: 'start_notice',
    })) as { swarm: { id: string } };
    const swarmId = snap.swarm.id;
    await service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
    for (const name of workers) {
      await service.invoke(coordinatorGrant(), 'swarm_spawn', {
        idempotency_key: `spawn_${name}`,
        name,
        brief: `Task for ${name}`,
        permission: 'workspace_full',
        workspace: 'inherit',
      });
    }
    await settle(swarmId, SWARM_COORDINATOR_NAME, {
      outcome: 'succeeded',
      final_assistant_text: 'Briefed the team.',
    });
    await waitFor(
      () => workers.every((name) => dispatchErrors.has(name) || turns(name).length === 1),
      'initial worker turns',
    );
    return swarmId;
  };

  return { store, service, dispatched, dispatchErrors, turns, settle, notices, coordinatorGrant, waitFor, startWith };
}

const AUTH_ERROR = { code: 'CLAUDE_AUTHENTICATION_FAILED', message: 'OAuth session expired.' };

test('a worker stopped by a login failure is reported once to its manager, and peers keep running', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.startWith(['worker-a', 'worker-b']);

  await h.settle(swarmId, 'worker-a', { outcome: 'failed', error: AUTH_ERROR });

  const [notice, ...rest] = h.notices(swarmId);
  assert.equal(rest.length, 0);
  assert.deepEqual(notice!.mentions, [SWARM_COORDINATOR_NAME]);
  assert.match(notice!.body, /Worker "worker-a" stopped and will not continue by itself/);
  assert.match(notice!.body, /CLAUDE_AUTHENTICATION_FAILED: OAuth session expired\./);
  assert.match(notice!.body, /No tool activity was recorded/);
  assert.match(notice!.body, /every worker on Agent "Claude Main"/);

  await h.waitFor(() => h.turns(SWARM_COORDINATOR_NAME).length === 2, 'coordinator woken by the notice');
  assert.match(h.turns(SWARM_COORDINATOR_NAME)[1]!.prompt, /worker-a.{0,8} stopped and will not continue by itself/);
  assert.equal(h.store.getMember(swarmId, 'worker-b').member_state, 'working');
  assert.equal(h.turns('worker-b').length, 1);
});

test('owner retries of one assignment stay quiet; a new assignment that fails is reported again', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.startWith(['worker-a']);
  await h.settle(swarmId, 'worker-a', { outcome: 'failed', error: AUTH_ERROR });
  await h.waitFor(() => h.turns(SWARM_COORDINATOR_NAME).length === 2, 'coordinator woken');

  await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-a',
    idempotency_key: 'retry_1',
  });
  await h.waitFor(() => h.turns('worker-a').length === 2, 'owner retry');
  await h.settle(swarmId, 'worker-a', { outcome: 'failed', error: AUTH_ERROR });
  assert.equal(h.notices(swarmId).length, 1);

  await h.service.invoke(h.coordinatorGrant(), 'swarm_post', {
    idempotency_key: 'post_new_task',
    kind: 'directive',
    body: 'Please take this other task.',
    mentions: ['worker-a'],
  });
  await h.waitFor(() => h.turns('worker-a').length === 3, 'new assignment');
  await h.settle(swarmId, 'worker-a', { outcome: 'failed', error: AUTH_ERROR });
  assert.equal(h.notices(swarmId).length, 2);
});

test('a configuration change found at launch is reported with the step only the user can take', async (t) => {
  const h = createHarness(t);
  h.dispatchErrors.set('worker-a', new CrossnodeError('NATIVE_CONFIG_CHANGED', 'The native configuration changed.'));
  const swarmId = await h.startWith(['worker-a']);
  await h.waitFor(() => h.notices(swarmId).length === 1, 'launch failure notice');
  const body = h.notices(swarmId)[0]!.body;
  assert.match(body, /only the user can reload it/);
  assert.match(body, /No tool activity was recorded/);
  assert.equal(h.store.getMember(swarmId, 'worker-a').member_state, 'failed');
});

test('a failure after tool activity asks for a check of the current files first', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.startWith(['worker-a']);
  await h.settle(swarmId, 'worker-a', {
    outcome: 'failed',
    had_external_evidence: true,
    error: { code: 'RUNTIME_FAILED', message: 'Process exited.' },
  });
  assert.match(h.notices(swarmId)[0]!.body, /ran tools before failing: check the current files/);
});

test('turns that continue by themselves or belong to the coordinator are not reported', async (t) => {
  const h = createHarness(t);
  const swarmId = await h.startWith(['worker-a', 'worker-b', 'worker-c']);
  await h.settle(swarmId, 'worker-a', {
    outcome: 'failed',
    error: { code: 'RATE_LIMITED', message: '429 Too Many Requests: rate limit exceeded' },
  });
  assert.equal(h.store.getMember(swarmId, 'worker-a').member_state, 'queued');
  await h.settle(swarmId, 'worker-b', { outcome: 'cancelled' });
  assert.equal(h.notices(swarmId).length, 0);

  await h.settle(swarmId, 'worker-c', { outcome: 'succeeded', final_assistant_text: 'Done.' });
  await h.waitFor(() => h.turns(SWARM_COORDINATOR_NAME).length === 2, 'coordinator woken by a result');
  await h.settle(swarmId, SWARM_COORDINATOR_NAME, { outcome: 'failed', error: AUTH_ERROR });
  assert.equal(h.store.getMember(swarmId, SWARM_COORDINATOR_NAME).member_state, 'failed');
  assert.equal(h.notices(swarmId).length, 0);
});

test('failure wording: known login codes, configuration changes, and everything else', () => {
  for (const code of [
    'CLAUDE_AUTHENTICATION_FAILED',
    'CLAUDE_CLOUD_CREDENTIAL_ERROR',
    'CODEX_AUTHENTICATION_FAILED',
    'AUTHENTICATION_REQUIRED',
    'AUTH_REQUIRED',
  ]) {
    assert.equal(classifySwarmWorkerFailure(code), 'authentication', code);
  }
  assert.equal(classifySwarmWorkerFailure('NATIVE_CONFIG_CHANGED'), 'configuration');
  for (const code of ['SCOPE_DENIED', 'RUNTIME_FAILED', 'SESSION_TIMEOUT', '', null, undefined]) {
    assert.equal(classifySwarmWorkerFailure(code), 'other', String(code));
  }
  const notice = buildWorkerFailureNotice({
    member_name: 'worker-a',
    agent_label: 'Agent',
    error: { code: 'RUNTIME_FAILED', message: 'request failed, api_key=sk-abcdefghijklmnopqrstuvwxyz' },
    had_tool_activity: false,
  });
  assert.doesNotMatch(notice, /abcdefghijklmnop/);
  assert.match(notice, /re-brief it with a directed swarm_post/);
});
