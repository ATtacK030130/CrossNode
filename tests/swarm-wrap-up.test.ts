import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fail, type Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';
import {
  SWARM_COORDINATOR_NAME,
  SWARM_WRAPPED_REASON,
  SWARM_WRAP_UP_IDLE_MS,
  SwarmStore,
  isSwarmWrapped,
} from '../packages/swarm/src/index.ts';
import { isCoordinatorCalmStandby, isSwarmActiveForMainChat } from '../packages/workbench/src/lib-swarm-core.ts';

const MINUTE = 60_000;

async function createHarness(
  t: TestContext,
  options: { workstreams?: Array<{ status: string }>; createSession?: (input: Record<string, unknown>) => void } = {},
) {
  let now = Date.now();
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions (
    id TEXT PRIMARY KEY, project_id TEXT, node_id TEXT, provider TEXT, status TEXT NOT NULL,
    native_session_id TEXT, runtime_directory TEXT, agent_profile_json TEXT, last_activity_at TEXT,
    created_at TEXT
  )`);
  const store = new SwarmStore(db, { now: () => new Date(now).toISOString() });
  const live = new Map<string, unknown>();
  const dispatched: SwarmTurnDispatchContext[] = [];
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const grants: Grant[] = [];
  const host: { last: string | null } = { last: null };
  const mockHost = {
    config: { workspace: { id: 'proj_w', root: 'D:/tmp/wrap' }, state_dir: 'D:/tmp/wrap-state', grants },
    files: { root: 'D:/tmp/wrap', rootIdentity: 'mock' },
    runningCommandsForCheckout: () => 0,
    store: { db: new DatabaseSync(':memory:'), revoke: () => {}, reconciliation: () => null },
    commands: { running: new Map() },
  } as unknown as Host;
  const profile = {
    id: 'prof_claude', provider: 'claude', node_id: 'local', model: 'claude-opus-4-6', reasoning_effort: 'high', revision: 1,
  };
  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: { get: () => profile as never },
    sessions: {
      create: (input: unknown) => {
        options.createSession?.(input as Record<string, unknown>);
        return { id: 's' } as never;
      },
      cancel: () => ({ id: 's', status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
      live,
    } as unknown as SwarmService['ports']['sessions'],
    resolveHostConversation: () => ({ agent_profile_id: 'prof_claude', checkout_id: 'primary' }),
    resolveHostConversationContext: () => ({ last_session_id: host.last }),
    issueGrant: async (input) => {
      const id = `grant_${grants.length + 1}`;
      grants.push({ id, session_id: input.session_id, workspace_id: input.project_id, swarm: input.swarm } as never);
      return { id };
    },
    hasUnlandedChanges: () => false,
    ...(options.createSession
      ? {}
      : { dispatchTurn: async (ctx: SwarmTurnDispatchContext) => { dispatched.push(ctx); return undefined; } }),
    nowMs: () => now,
    event: (kind, payload) => { events.push({ kind, payload }); },
  });
  t.after(async () => { await service.close(); db.close(); });

  const started = (await service.ownerInvoke('swarm.start', {
    project_id: 'proj_w',
    host_conversation_id: 'conv_w',
    prompt: 'Do the task',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_w',
  })) as { swarm: { id: string } };
  const swarmId = started.swarm.id;
  await service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const lastOwn = () =>
    db.prepare('SELECT session_id, grant_id, created_at FROM swarm_member_sessions WHERE swarm_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(swarmId) as { session_id: string; grant_id: string; created_at: string };
  const settle = async () => {
    const own = lastOwn();
    host.last = own.session_id;
    await service.settleTurn(swarmId, SWARM_COORDINATOR_NAME, own.session_id, own.grant_id, null, {
      outcome: 'succeeded',
      final_assistant_text: 'All done.',
      native_session_id: 'native-coordinator',
    });
  };
  store.updateOverview(swarmId, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'ov_1',
    workstreams: (options.workstreams ?? [{ status: 'verified' }]).map((ws, i) => ({
      id: `ws_${i}`, title: `Work ${i}`, owner: null, ...ws,
    })) as never,
  });
  if (!options.createSession) await settle();

  return {
    db, store, service, dispatched, events, live, host, swarmId, lastOwn, settle,
    status: () => store.getSwarm(swarmId),
    advance: (ms: number) => { now += ms; },
    tick: () => service.runWatchdogTick(),
    /** An ordinary main-chat turn that ran after the coordinator's last one. */
    ordinaryTurn: (id: string, patch: Record<string, unknown> = {}) => {
      const row = {
        id, project_id: 'proj_w', node_id: 'local', provider: 'claude', status: 'succeeded',
        native_session_id: 'native-chat', runtime_directory: 'D:/tmp/rt',
        agent_profile_json: JSON.stringify({ profile_id: 'prof_claude' }),
        created_at: new Date(Date.parse(lastOwn().created_at) + 1_000).toISOString(),
        ...patch,
      } as Record<string, string>;
      const keys = Object.keys(row);
      db.prepare(`INSERT INTO agent_sessions(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
        .run(...keys.map((key) => row[key]!));
      host.last = id;
    },
    send: (text: string, key: string) =>
      service.ownerInvoke('swarm.send', { swarm_id: swarmId, text, idempotency_key: key }),
  };
}

test('a finished Swarm returns the main chat to ordinary conversation after 30 idle minutes', async (t) => {
  const h = await createHarness(t);
  assert.equal(SWARM_WRAP_UP_IDLE_MS, 30 * MINUTE);
  assert.equal(h.service.findOpenSwarmForConversation('conv_w')?.id, h.swarmId);

  h.advance(29 * MINUTE);
  await h.tick();
  assert.equal(h.status().status, 'active', 'still within the idle window');

  h.advance(2 * MINUTE);
  await h.tick();
  assert.equal(h.status().status, 'paused');
  assert.equal(h.status().attention_reason, SWARM_WRAPPED_REASON);
  assert.equal(isSwarmWrapped(h.status()), true);
  assert.equal(h.service.findOpenSwarmForConversation('conv_w'), null, 'ordinary messages stay ordinary');
  assert.equal(isSwarmActiveForMainChat(h.status()), false);
  assert.equal(h.store.listMembers(h.swarmId).length, 1, 'members are kept');
  assert.ok(isCoordinatorCalmStandby(h.store.getMember(h.swarmId, SWARM_COORDINATOR_NAME), h.store.snapshot(h.swarmId)));
  assert.deepEqual(
    h.events.filter((e) => e.kind === 'swarm.paused').map((e) => e.payload.reason),
    [SWARM_WRAPPED_REASON],
  );
});

for (const [name, workstreams, arrange] of [
  ['no workstreams (the coordinator may be asking a question)', [], () => {}],
  ['a workstream is unfinished', [{ status: 'verified' }, { status: 'blocked' }], () => {}],
  ['a member failed', undefined, (h) => {
    h.store.updateMemberState(h.swarmId, SWARM_COORDINATOR_NAME, { member_state: 'failed' });
  }],
  ['a member is running', undefined, (h) => {
    h.store.updateMemberState(h.swarmId, SWARM_COORDINATOR_NAME, { member_state: 'working', runtime_state: 'active' });
  }],
  ['a landing waits for the owner', undefined, (h) => {
    const { landing } = h.store.createLanding(h.swarmId, { idempotency_key: 'l1', member_names: [], request_hash: 'x' });
    h.store.updateLanding(h.swarmId, landing.id, { status: 'held_for_user' });
  }],
  ['a landing is being staged', undefined, (h) => {
    const { landing } = h.store.createLanding(h.swarmId, { idempotency_key: 'l1', member_names: [], request_hash: 'x' });
    h.store.updateLanding(h.swarmId, landing.id, { status: 'staging' });
  }],
  ['the owner paused it', undefined, (h) => { h.store.pauseSwarm(h.swarmId, 'lunch'); }],
] as Array<[string, Array<{ status: string }> | undefined, (h: Awaited<ReturnType<typeof createHarness>>) => void]>) {
  test(`a Swarm is not wrapped up when ${name}`, async (t) => {
    const h = await createHarness(t, { workstreams });
    arrange(h);
    h.advance(3 * 60 * MINUTE);
    await h.tick();
    assert.equal(isSwarmWrapped(h.status()), false);
  });
}

test('/swarm reopens a wrapped Swarm, but not one the owner paused', async (t) => {
  const h = await createHarness(t);
  h.advance(31 * MINUTE);
  await h.tick();
  assert.equal(isSwarmWrapped(h.status()), true);

  await h.send('One more thing', 'send_1');
  assert.equal(h.status().status, 'active');
  assert.equal(h.status().attention_reason, null);
  assert.equal(h.events.filter((e) => e.kind === 'swarm.resumed').length, 1);
  await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.dispatched.length, 2);
  assert.match(h.dispatched[1]!.prompt, /One more thing/);
  await h.settle();

  await h.service.ownerInvoke('swarm.pause', { swarm_id: h.swarmId });
  await h.send('Queued while paused', 'send_2');
  assert.equal(h.status().status, 'paused', 'an owner pause is only lifted by the owner');
  await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.dispatched.length, 2);
});

for (const replyActive of [false, true]) {
  test(`@Agent in the main chat reopens a wrapped Swarm and authorizes that agent (${replyActive ? 'during a reply' : 'idle'})`, async (t) => {
    const h = await createHarness(t);
    h.advance(31 * MINUTE);
    await h.tick();
    if (replyActive) {
      h.ordinaryTurn('chat_1', { status: 'running' });
      h.live.set('chat_1', {});
    }
    // The same request the composer sends for a message that names an agent.
    await h.service.ownerInvoke('swarm.send', {
      swarm_id: h.swarmId,
      text: '@Codex review this',
      authorized_slots: [{
        agent_profile_id: 'prof_codex', provider: 'codex', node_id: 'local', model: 'gpt-5.4',
        reasoning_effort: null, max_instances: 1, display_label: 'Codex',
      }],
      from_main_chat: true,
      ...(replyActive ? { priority: 'urgent' } : { await_dispatch: true }),
      idempotency_key: 'mention_1',
    });
    assert.equal(h.status().status, 'active');
    assert.equal(h.status().attention_reason, null);
    assert.ok(h.store.listAuthorizedSlots(h.swarmId).some((slot) => slot.agent_profile_id === 'prof_codex'));
    if (replyActive) {
      await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
      assert.equal(h.dispatched.length, 1, 'the coordinator waits for the running reply');
      h.live.delete('chat_1');
      h.db.prepare("UPDATE agent_sessions SET status = 'succeeded' WHERE id = 'chat_1'").run();
      await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
    }
    assert.equal(h.dispatched.length, 2);
    assert.match(h.dispatched[1]!.prompt, /@Codex review this/);
  });
}

test('Resume restarts the idle clock instead of being wrapped up again at once', async (t) => {
  const h = await createHarness(t);
  h.advance(31 * MINUTE);
  await h.tick();
  await h.service.ownerInvoke('swarm.resume', { swarm_id: h.swarmId });
  await h.tick();
  assert.equal(h.status().status, 'active');
  h.advance(31 * MINUTE);
  await h.tick();
  assert.equal(isSwarmWrapped(h.status()), true);
});

test('the coordinator continues from ordinary turns made after the wrap-up', async (t) => {
  const h = await createHarness(t);
  h.advance(31 * MINUTE);
  await h.tick();
  h.ordinaryTurn('chat_1');
  await h.send('Continue with the team', 'send_1');
  await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.dispatched[1]!.resume_from, 'chat_1');
  assert.match(h.dispatched[1]!.prompt, /<swarm_protocol/, 'the chat may have started a new context');
});

test('the coordinator keeps its own session when the ordinary turn cannot be resumed or is older', async (t) => {
  for (const patch of [
    { provider: 'codex' },
    { native_session_id: '' },
    { created_at: '2020-01-01T00:00:00.000Z' },
  ]) {
    const h = await createHarness(t);
    const own = h.lastOwn().session_id;
    h.ordinaryTurn('chat_1', patch);
    await h.send('Continue', 'send_1');
    await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
    assert.equal(h.dispatched[1]!.resume_from, own, JSON.stringify(patch));
  }
});

test('a coordinator turn waits for the ordinary reply it continues from', async (t) => {
  const h = await createHarness(t);
  h.advance(31 * MINUTE);
  await h.tick();
  h.ordinaryTurn('chat_1', { status: 'running' });
  h.live.set('chat_1', {});
  await h.send('Continue', 'send_1');
  await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.dispatched.length, 1, 'nothing starts while the reply still owns the session');
  assert.equal(h.store.getMember(h.swarmId, SWARM_COORDINATOR_NAME).member_state, 'queued');

  h.live.delete('chat_1');
  h.db.prepare("UPDATE agent_sessions SET status = 'succeeded' WHERE id = 'chat_1'").run();
  await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.dispatched.length, 2);
  assert.equal(h.dispatched[1]!.resume_from, 'chat_1');
});

test('when the ordinary session is refused, the coordinator falls back to its own session', async (t) => {
  const inputs: Array<Record<string, unknown>> = [];
  const h = await createHarness(t, {
    createSession: (input) => {
      inputs.push(input);
      if (input.resume_from === 'chat_1') fail('EXTENSIONS_CHANGED', 'Extensions changed.');
    },
  });
  const own = h.lastOwn().session_id;
  await h.settle();
  h.ordinaryTurn('chat_1');
  await h.send('Continue', 'send_1');
  await h.service.dispatchMemberTurn(h.swarmId, SWARM_COORDINATOR_NAME);
  assert.deepEqual(inputs.slice(1).map((input) => input.resume_from), ['chat_1', own]);
});
