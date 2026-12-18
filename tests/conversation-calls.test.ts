import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { publicError } from '../packages/contracts/src/index.ts';

const ACTIVE = new Set(['accepted', 'preparing', 'running', 'cancelling']);

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const value = await read();
    if (ready(value)) return value;
    await delay(30);
  }
  throw new Error('Timed out waiting for: ' + label);
}

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-calls-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-calls-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });

  const launchLog = path.join(directory, 'launches.jsonl');
  const scriptBody = `import fs from 'node:fs';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const emit = (value) => console.log(JSON.stringify(value));
const runWhenReady = (gateFile, fn) => {
  if (!gateFile || fs.existsSync(gateFile)) { fn(); return; }
  const timer = setInterval(() => {
    if (fs.existsSync(gateFile)) {
      clearInterval(timer);
      fn();
    }
  }, 20);
};
const handleTurn = (prompt, uuid) => {
  fs.appendFileSync(${JSON.stringify(launchLog)}, JSON.stringify({ argv, prompt, pid: process.pid }) + '\\n');
  const nativeMatch = prompt.match(/NATIVE:([a-z0-9-]+)/);
  const nativeId = nativeMatch ? nativeMatch[1] : 'native-' + process.pid;
  emit({ type: 'system', subtype: 'init', session_id: nativeId });
  if (uuid) {
    emit({
      type: 'user',
      uuid,
      session_id: nativeId,
      message: { role: 'user', content: [{ type: 'text', text: prompt }] },
    });
  }
  const gateMatch = prompt.match(/GATE:([^\\s<]+)/);
  const gateFile = gateMatch ? gateMatch[1] : null;
  const tagMatch = prompt.match(/TAG:([A-Za-z0-9_-]+)/);
  const reply = prompt.includes('LONG_OUTPUT')
    ? 'HEAD-' + 'A'.repeat(4200) + '-TAIL'
    : 'REPLY:' + (tagMatch ? tagMatch[1] : 'ok');
  runWhenReady(gateFile, () => {
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } });
    emit({
      type: 'result',
      subtype: 'success',
      session_id: nativeId,
      uuid: uuid ? 'result-' + uuid : undefined,
      is_error: false,
      result: reply,
    });
  });
};

if (argv.includes('--input-format')) {
  createInterface({ input: process.stdin }).on('line', (line) => {
    const input = JSON.parse(line);
    if (input.type === 'control_request') {
      emit({
        type: 'control_response',
        response: { subtype: 'success', request_id: input.request_id, response: {} },
      });
      return;
    }
    if (input.type !== 'user') return;
    const content = input.message?.content;
    const text =
      typeof content === 'string'
        ? content
        : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    handleTurn(text, input.uuid);
  });
} else {
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  handleTurn(prompt);
}
`;
  const call = async (method: string, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  for (const [id, name, model] of [
    ['agent-main', 'Primary Host Agent', 'synthetic-main'],
    ['agent-opus', 'Claude Collaborator', 'synthetic-opus'],
    ['agent-review', 'Review Collaborator', 'synthetic-review'],
  ]) {
    const roleScript = path.join(directory, `fake-${id}.mjs`);
    await fs.writeFile(roleScript, scriptBody);
    await call('agent_profiles.create', {
      id,
      name,
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [roleScript],
      model,
      web_search: 'disabled',
    });
  }

  const artifacts = new Artifacts(backend.db);
  const art1 = await artifacts.capture(host, 'inputs/file1.txt', Buffer.from('Attachment One'));
  const art2 = await artifacts.capture(host, 'inputs/file2.txt', Buffer.from('Attachment Two'));

  const chat = await call('conversations.create', {
    id: 'host-chat',
    project_id: fixture.config.workspace.id,
    agent_profile_id: 'agent-main',
    expected_profile_revision: 1,
  });

  const launches = async () => {
    const text = await fs.readFile(launchLog, 'utf8').catch(() => '');
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };

  const finished = (sessionId: string) =>
    until(
      () => call('sessions.get', { session_id: sessionId }),
      (s) => !ACTIVE.has(s.status) && !backend.sessions.live.has(sessionId),
      `session ${sessionId} finish`,
    );

  const grantTokenForSession = async (sessionId: string) => {
    const row = await until(
      async () =>
        backend.db.prepare('SELECT grant_id FROM agent_sessions WHERE id=?').get(sessionId) as
          | { grant_id?: string | null }
          | undefined,
      (r) => !!r?.grant_id,
      `grant for ${sessionId}`,
    );
    const grantId = String(row!.grant_id);
    const token = await fs.readFile(path.join(fixture.state, 'capabilities', grantId + '.token'), 'utf8');
    return { grantId, token: token.trim() };
  };

  return {
    directory,
    fixture,
    host,
    backend,
    chat,
    art1,
    art2,
    call,
    launches,
    finished,
    grantTokenForSession,
  };
}

test(
  'Ad-hoc Call workflow supports concurrent scoped collaboration, host_conversation_read, session reuse, truncation, and safe prelaunch recovery',
  { timeout: 45000 },
  async (t) => {
    const f = await setup(t);

    // Populate primary conversation with two turns.
    const t1 = await f.call('conversations.send', {
      conversation_id: f.chat.id,
      id: 'host-turn-1',
      expected_revision: f.chat.revision,
      text: 'KEYWORD_ALPHA inspect initial context NATIVE:main-native TAG:main1',
      idempotency_key: 'k-host-1',
    });
    await f.finished(t1.turn.session_id);

    const chatAfterT1 = await f.call('conversations.get', { conversation_id: f.chat.id });
    const t2 = await f.call('conversations.send', {
      conversation_id: f.chat.id,
      id: 'host-turn-2',
      expected_revision: chatAfterT1.revision,
      text: 'KEYWORD_BETA follow up NATIVE:main-native TAG:main2',
      idempotency_key: 'k-host-2',
    });
    await f.finished(t2.turn.session_id);

    // Dispatch concurrent collaborator batch:
    // - call-1 omits permission_mode -> defaults to full_access, uses LONG_OUTPUT + gate file
    // - call-2 downgrades to ask and carries a separate attachment
    const gate1 = path.join(f.directory, 'gate-call-1.flag');
    const batch = await f.call('conversations.calls.send', {
      conversation_id: f.chat.id,
      batch_id: 'batch-1',
      calls: [
        {
          id: 'call-1',
          idempotency_key: 'key-call-1',
          agent_profile_id: 'agent-opus',
          expected_profile_revision: 1,
          text: `GATE:${gate1} NATIVE:opus-native LONG_OUTPUT`,
          attachments: [{ artifact_id: f.art1.id }],
        },
        {
          id: 'call-2',
          idempotency_key: 'key-call-2',
          agent_profile_id: 'agent-review',
          expected_profile_revision: 1,
          permission_mode: 'ask',
          text: 'NATIVE:review-native TAG:review1',
          attachments: [{ artifact_id: f.art2.id }],
        },
      ],
    });

    assert.equal(batch.batch_id, 'batch-1');
    assert.equal(batch.calls.length, 2);
    const call1 = batch.calls.find((c: any) => c.id === 'call-1');
    const call2 = batch.calls.find((c: any) => c.id === 'call-2');
    assert.equal(call1.permission_mode, 'full_access');
    assert.equal(call2.permission_mode, 'ask');
    assert.equal(call1.anchor_turn_id, t2.turn.id);
    assert.equal(call2.anchor_turn_id, t2.turn.id);

    // Verify strict per-call grant isolation and full_access default on grant 1.
    const g1 = await f.grantTokenForSession(call1.sidecar_turn_id);
    const g2 = await f.grantTokenForSession(call2.sidecar_turn_id);
    const hostGrant1 = f.host.config.grants.find((g) => g.id === g1.grantId)!;
    const hostGrant2 = f.host.config.grants.find((g) => g.id === g2.grantId)!;
    assert.equal(hostGrant1.permission_mode, 'full_access');
    assert.equal(hostGrant2.permission_mode, 'ask');
    assert.deepEqual(hostGrant1.artifact_ids, [f.art1.id]);
    assert.deepEqual(hostGrant2.artifact_ids, [f.art2.id]);

    // While call-1 is still running behind gate1, exercise real Host MCP `host_conversation_read`.
    const page1 = (
      await f.host.invoke(g1.token, {
        protocol_version: '0.1',
        tool: 'host_conversation_read',
        arguments: { limit: 1 },
      })
    ) as { data: any };
    assert.equal(page1.data.total_turns, 2);
    assert.equal(page1.data.returned_turns, 1);
    assert.equal(page1.data.has_more, true);
    assert.equal(page1.data.turns[0].turn_id, t2.turn.id);
    assert.ok(page1.data.turns[0].user_text.includes('KEYWORD_BETA'));

    const page2 = (
      await f.host.invoke(g1.token, {
        protocol_version: '0.1',
        tool: 'host_conversation_read',
        arguments: { limit: 1, before_turn_id: page1.data.next_before_turn_id },
      })
    ) as { data: any };
    assert.equal(page2.data.returned_turns, 1);
    assert.equal(page2.data.has_more, false);
    assert.equal(page2.data.turns[0].turn_id, t1.turn.id);
    assert.ok(page2.data.turns[0].user_text.includes('KEYWORD_ALPHA'));

    // The host's own reply is done, but call-1 is still gated: the sidebar must see it as working.
    const hostWhileCalling = (await f.call('conversations.list', { project_id: f.fixture.config.workspace.id }))
      .find((c: any) => c.id === f.chat.id);
    assert.ok((hostWhileCalling.call_activity?.working_calls ?? 0) >= 1);

    const filtered = (
      await f.host.invoke(g1.token, {
        protocol_version: '0.1',
        tool: 'host_conversation_read',
        arguments: { query: 'KEYWORD_ALPHA' },
      })
    ) as { data: any };
    assert.equal(filtered.data.turns.length, 1);
    assert.equal(filtered.data.turns[0].turn_id, t1.turn.id);

    // Release gate1 and wait for both collaborators to settle.
    await fs.writeFile(gate1, 'go');
    await f.finished(call1.sidecar_turn_id);
    await f.finished(call2.sidecar_turn_id);

    // Sidecars must stay hidden from normal chat list, unread counts, and recycle bin,
    // while conversations.changes_summary still resolves cleanly for ConversationChangesCard.
    const visibleChats = await f.call('conversations.list', {
      project_id: f.fixture.config.workspace.id,
    });
    assert.deepEqual(
      visibleChats.map((c: any) => c.id),
      [f.chat.id],
    );
    assert.equal(visibleChats[0].call_activity, null);
    const unread = await f.call('conversations.unread_counts', {});
    const projectUnread = unread.find(
      (entry: any) => entry.project_id === f.fixture.config.workspace.id,
    );
    assert.equal(projectUnread?.unread ?? 0, 1);
    assert.deepEqual(
      await f.call('trash.list', { project_id: f.fixture.config.workspace.id, tab: 'deleted' }),
      { items: [], next_cursor: null },
    );
    const sidecarChanges = await f.call('conversations.changes_summary', {
      conversation_id: call1.sidecar_conversation_id,
      session_id: call1.sidecar_turn_id,
    });
    assert.ok(Array.isArray(sidecarChanges.files));

    // Re-calling the same agent (agent-opus) reuses the same seat/sidecar with native resume
    // and applies updated runtime_options cleanly.
    const batch2 = await f.call('conversations.calls.send', {
      conversation_id: f.chat.id,
      batch_id: 'batch-2',
      calls: [
        {
          id: 'call-3',
          idempotency_key: 'key-call-3',
          agent_profile_id: 'agent-opus',
          expected_profile_revision: 1,
          runtime_options: { model: 'synthetic-model-b', reasoning_effort: 'high' },
          permission_mode: 'auto',
          text: 'NATIVE:opus-native TAG:opus2',
        },
      ],
    });
    const call3 = batch2.calls.find((c: any) => c.id === 'call-3');
    assert.equal(call3.seat_id, call1.seat_id);
    assert.equal(call3.sidecar_conversation_id, call1.sidecar_conversation_id);
    const call3Session = await f.finished(call3.sidecar_turn_id);

    const seatAfterSecond = batch2.seats.find((s: any) => s.id === call1.seat_id);
    assert.equal(seatAfterSecond.sidecar_conversation_id, call1.sidecar_conversation_id);
    const session3Row = f.backend.db
      .prepare('SELECT request_json FROM agent_sessions WHERE id=?')
      .get(call3.sidecar_turn_id)!;
    const req3 = JSON.parse(String(session3Row.request_json));
    assert.equal(req3.resume_from, call1.sidecar_turn_id);
    assert.equal(call3Session.agent_profile.model, 'synthetic-model-b');
    assert.equal(call3Session.agent_profile.runtime.reasoning_effort, 'high');

    // Exclude call-2 from main context before main turn runs.
    const toggled = await f.call('conversations.calls.set_included', {
      conversation_id: f.chat.id,
      call_id: 'call-2',
      included: false,
    });
    assert.equal(toggled.included, false);

    // Prelaunch failure on the next main turn must roll back synced_to_turn_id.
    const originalLaunch = f.backend.conversations.ports.launch;
    let injectedPrelaunchFail = false;
    f.backend.conversations.ports.launch = (...args: Parameters<typeof originalLaunch>) => {
      if (!injectedPrelaunchFail) {
        injectedPrelaunchFail = true;
        throw Object.assign(new Error('Synthetic prelaunch failure'), { code: 'BUSY' });
      }
      return originalLaunch.apply(f.backend.conversations.ports, args);
    };
    const chatBeforeFail = await f.call('conversations.get', { conversation_id: f.chat.id });
    const failedPrelaunch = await f.call('conversations.send', {
      conversation_id: f.chat.id,
      id: 'host-turn-prelaunch-fail',
      expected_revision: chatBeforeFail.revision,
      text: 'Attempt before launch crash',
      idempotency_key: 'k-host-fail',
    });
    assert.equal(failedPrelaunch.turn.status, 'failed');
    f.backend.conversations.ports.launch = originalLaunch;

    const callsAfterPrelaunchFail = await f.call('conversations.calls.list', {
      conversation_id: f.chat.id,
    });
    assert.equal(
      callsAfterPrelaunchFail.calls.find((c: any) => c.id === 'call-1').synced_to_turn_id,
      null,
    );
    assert.equal(
      callsAfterPrelaunchFail.calls.find((c: any) => c.id === 'call-3').synced_to_turn_id,
      null,
    );

    // Now start the real next main turn gated by mainGate so we can test live `call_result_read`
    // and `host_conversation_read` rejection from a primary turn grant.
    const mainGate = path.join(f.directory, 'gate-main.flag');
    const chatBeforeSync = await f.call('conversations.get', { conversation_id: f.chat.id });
    const t3 = await f.call('conversations.send', {
      conversation_id: f.chat.id,
      id: 'host-turn-3',
      expected_revision: chatBeforeSync.revision,
      text: `GATE:${mainGate} NATIVE:main-native TAG:main3 Please synthesize`,
      idempotency_key: 'k-host-3',
    });

    // Displayed user message remains clean without injected XML.
    assert.equal(t3.turn.text, `GATE:${mainGate} NATIVE:main-native TAG:main3 Please synthesize`);

    // Primary turn cannot call host_conversation_read (sidecar-only).
    const mainGrant = await f.grantTokenForSession(t3.turn.session_id);
    await assert.rejects(
      f.host.invoke(mainGrant.token, {
        protocol_version: '0.1',
        tool: 'host_conversation_read',
        arguments: { limit: 1 },
      }),
      (err: unknown) => publicError(err).code === 'SCOPE_DENIED',
    );

    // Primary turn CAN read the truncated remainder of call-1 via call_result_read.
    const readFull = (
      await f.host.invoke(mainGrant.token, {
        protocol_version: '0.1',
        tool: 'call_result_read',
        arguments: { call_id: 'call-1', offset: 3600, limit: 2000 },
      })
    ) as { data: any };
    assert.equal(readFull.data.offset, 3600);
    assert.equal(readFull.data.has_more, false);
    assert.ok(readFull.data.content.endsWith('-TAIL'));
    assert.equal(readFull.data.total_chars, 'HEAD-'.length + 4200 + '-TAIL'.length);

    // Excluded call-2 cannot be read via call_result_read.
    await assert.rejects(
      f.host.invoke(mainGrant.token, {
        protocol_version: '0.1',
        tool: 'call_result_read',
        arguments: { call_id: 'call-2', offset: 0, limit: 500 },
      }),
      (err: unknown) => publicError(err).code === 'NOT_FOUND',
    );

    await fs.writeFile(mainGate, 'go');
    await f.finished(t3.turn.session_id);

    // Verify launched main prompt included call-1 (truncated) + call-3 and omitted excluded call-2.
    const launchEntries = await f.launches();
    const mainSyncLaunch = launchEntries.find((entry: any) =>
      entry.prompt.includes('TAG:main3 Please synthesize'),
    );
    assert.ok(mainSyncLaunch, 'main turn launch captured');
    assert.ok(mainSyncLaunch.prompt.startsWith('<called_agents_results>'));
    assert.ok(mainSyncLaunch.prompt.includes('call_id="call-1"'));
    assert.ok(mainSyncLaunch.prompt.includes('call_result_read'));
    assert.ok(mainSyncLaunch.prompt.includes('call_id="call-3"'));
    assert.ok(!mainSyncLaunch.prompt.includes('call_id="call-2"'));

    const callsAfterSync = await f.call('conversations.calls.list', {
      conversation_id: f.chat.id,
    });
    assert.equal(
      callsAfterSync.calls.find((c: any) => c.id === 'call-1').synced_to_turn_id,
      t3.turn.id,
    );
    assert.equal(
      callsAfterSync.calls.find((c: any) => c.id === 'call-3').synced_to_turn_id,
      t3.turn.id,
    );
    assert.equal(
      callsAfterSync.calls.find((c: any) => c.id === 'call-2').synced_to_turn_id,
      null,
    );

    // Owner thumbs-up on a finished reply and on a finished call celebrates once each.
    // This fixture leaves host-turn-3 with an unconfirmed outcome; it cannot be rated.
    assert.equal(f.backend.conversations.getTurn(t3.turn.id).status, 'unknown');
    await assert.rejects(
      f.call('conversations.feedback.set', {
        conversation_id: f.chat.id,
        target_kind: 'turn',
        target_id: t3.turn.id,
        rating: 'positive',
        expected_revision: 0,
      }),
      (err: unknown) => publicError(err).code === 'INVALID_STATE',
    );
    const ratedTurn = await f.call('conversations.feedback.set', {
      conversation_id: f.chat.id,
      target_kind: 'turn',
      target_id: t1.turn.id,
      rating: 'positive',
      expected_revision: 0,
    });
    assert.equal(ratedTurn.celebrate, true);
    const ratedCall = await f.call('conversations.feedback.set', {
      conversation_id: f.chat.id,
      target_kind: 'call',
      target_id: 'call-1',
      rating: 'positive',
      expected_revision: 0,
    });
    assert.equal(ratedCall.celebrate, true);
    const listedFeedback = await f.call('conversations.feedback.list', { conversation_id: f.chat.id });
    assert.deepEqual(
      listedFeedback.feedback.map((item: any) => `${item.target_kind}:${item.target_id}:${item.rating}`).sort(),
      ['call:call-1:positive', `turn:${t1.turn.id}:positive`].sort(),
    );

    // Audience: seats that finished a call successfully stay available for reuse.
    const opusSeat = callsAfterSync.seats.find((s: any) => s.agent_profile_id === 'agent-opus');
    const reviewSeat = callsAfterSync.seats.find((s: any) => s.agent_profile_id === 'agent-review');
    assert.equal(opusSeat.succeeded_calls, 2);
    assert.equal(opusSeat.last_call_id, 'call-3');
    assert.equal(opusSeat.in_audience, true);
    assert.equal(reviewSeat.succeeded_calls, 1);
    assert.equal(reviewSeat.in_audience, true);

    // Asking a collaborator to leave hides it without deleting its context or history.
    const dismissed = await f.call('conversations.calls.dismiss_seat', {
      conversation_id: f.chat.id,
      seat_id: reviewSeat.id,
    });
    assert.equal(dismissed.dismissed, true);
    assert.equal(dismissed.in_audience, false);
    assert.equal(dismissed.sidecar_conversation_id, reviewSeat.sidecar_conversation_id);
    const afterDismiss = await f.call('conversations.calls.list', { conversation_id: f.chat.id });
    assert.ok(afterDismiss.calls.some((c: any) => c.id === 'call-2'));

    // Calling it again brings it back to the audience on the same seat.
    const batch3 = await f.call('conversations.calls.send', {
      conversation_id: f.chat.id,
      batch_id: 'batch-3',
      calls: [
        {
          id: 'call-4',
          idempotency_key: 'key-call-4',
          agent_profile_id: 'agent-review',
          expected_profile_revision: 1,
          text: 'NATIVE:review-native TAG:review2',
        },
      ],
    });
    const call4 = batch3.calls.find((c: any) => c.id === 'call-4');
    assert.equal(call4.seat_id, reviewSeat.id);
    await f.finished(call4.sidecar_turn_id);
    const afterReturn = await f.call('conversations.calls.list', { conversation_id: f.chat.id });
    const returned = afterReturn.seats.find((s: any) => s.id === reviewSeat.id);
    assert.equal(returned.dismissed, false);
    assert.equal(returned.succeeded_calls, 2);
    assert.equal(returned.in_audience, true);
  },
);

test(
  'conversations.calls.cancel stops a restart-detached non-live durable call turn and emits call updates on cancelling/unknown',
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    const gate = path.join(f.directory, 'call-durable-cancel.gate');
    const batch = await f.call('conversations.calls.send', {
      conversation_id: f.chat.id,
      batch_id: 'batch-durable-cancel',
      calls: [
        {
          id: 'call-detached',
          idempotency_key: 'key-call-detached',
          agent_profile_id: 'agent-opus',
          expected_profile_revision: 1,
          text: `GATE:${gate} TAG:detached`,
        },
      ],
    });
    const run = batch.calls.find((c: any) => c.id === 'call-detached');
    assert.ok(run);
    await fs.writeFile(gate, 'go');
    await f.finished(run.sidecar_turn_id);
    // Simulate a coordinator restart where the turn is still running on a remote durable runtime
    // (no longer in sessions.live, but tracked in session_durable_turns).
    const now = new Date().toISOString();
    f.backend.db
      .prepare('UPDATE agent_sessions SET status=?,result_json=NULL,updated_at=? WHERE id=?')
      .run('running', now, run.sidecar_turn_id);
    f.backend.db
      .prepare('UPDATE conversation_turns SET status=?,updated_at=? WHERE id=?')
      .run('running', now, run.sidecar_turn_id);
    const sessRow = f.backend.db
      .prepare('SELECT id,project_id,node_id,node_runtime_hash,runtime_directory FROM agent_sessions WHERE id=?')
      .get(run.sidecar_turn_id) as Record<string, any>;
    const record = {
      session_id: run.sidecar_turn_id,
      conversation_id: run.sidecar_conversation_id,
      project_id: String(sessRow.project_id),
      node_id: String(sessRow.node_id),
      node_runtime_hash:
        typeof sessRow.node_runtime_hash === 'string' && /^sha256:[a-f0-9]{64}$/.test(sessRow.node_runtime_hash)
          ? sessRow.node_runtime_hash
          : 'sha256:' + 'b'.repeat(64),
      runtime_directory: String(sessRow.runtime_directory ?? '/tmp/call-detached'),
      lease_sha256: 'a'.repeat(64),
      runner: '/tmp/crossnode-persistent-session.mjs',
      mcpScript: '/tmp/crossnode-mcp.mjs',
      created_at: now,
    };
    f.backend.db
      .prepare(
        `INSERT INTO session_durable_turns(session_id,node_id,record_json,binding_json,cursor_seq,cursor_offset,state,detached_by_restart,updated_at)
         VALUES(?,?,?,?,1,100,'pending',1,?)`,
      )
      .run(run.sidecar_turn_id, record.node_id, JSON.stringify(record), '{}', now);
    // Stub durableBinding and onDurableCancellationRequested so we verify conversations.cancel
    // dispatches to sessions.cancel for non-live durable turns.
    (f.backend.sessions as any).durableBinding = () => ({ row: sessRow, binding: '{}' });
    const cancelledRecords: unknown[] = [];
    f.backend.sessions.onDurableCancellationRequested = (saved) => {
      cancelledRecords.push(saved);
    };
    const observedEvents: string[] = [];
    const origEvent = (f.backend.conversationCalls as any).ports.event;
    (f.backend.conversationCalls as any).ports.event = (kind: string, payload: any) => {
      observedEvents.push(kind);
      origEvent?.(kind, payload);
    };

    const cancelled = await f.call('conversations.calls.cancel', {
      conversation_id: f.chat.id,
      call_id: 'call-detached',
    });
    assert.equal(cancelled.status, 'cancelling');
    assert.equal(cancelledRecords.length, 1);
    const durableRow = f.backend.db
      .prepare('SELECT state FROM session_durable_turns WHERE session_id=?')
      .get(run.sidecar_turn_id) as { state: string };
    assert.equal(durableRow.state, 'cancel_requested');

    observedEvents.length = 0;
    f.backend.conversationCalls.observeSession(run.sidecar_turn_id, 'session.cancelling');
    f.backend.conversationCalls.observeSession(run.sidecar_turn_id, 'session.unknown');
    assert.deepEqual(observedEvents, ['conversation.calls.updated', 'conversation.calls.updated']);
  },
);

test('calls record where they were sent from: on their own, with a message, or mid-reply', { timeout: 45000 }, async (t) => {
  const f = await setup(t);
  const item = (id: string, agent: string, text: string) => ({
    id,
    idempotency_key: 'key-' + id,
    agent_profile_id: agent,
    expected_profile_revision: 1,
    permission_mode: 'ask',
    text,
  });
  const sent = async (batch: Record<string, unknown>, id: string) =>
    (await f.call('conversations.calls.send', { conversation_id: f.chat.id, ...batch })).calls.find((run: any) => run.id === id);

  const alone = await sent({ batch_id: 'b-alone', calls: [item('call-alone', 'agent-opus', 'TAG:alone')] }, 'call-alone');
  assert.deepEqual([alone.placement, alone.message_turn_id, alone.anchor_turn_id], ['after', null, null]);
  await f.finished('call-alone');

  // Calls still go first (unchanged scheduling order) and name the message turn they belong to.
  const withMessage = await sent(
    { batch_id: 'b-message', message_turn_id: 'host-message-1', calls: [item('call-message', 'agent-review', 'TAG:message')] },
    'call-message',
  );
  assert.deepEqual([withMessage.placement, withMessage.message_turn_id], ['message', 'host-message-1']);
  await f.finished('call-message');

  const gate = path.join(f.directory, 'gate-host.flag');
  const chat = await f.call('conversations.get', { conversation_id: f.chat.id });
  await f.call('conversations.send', {
    conversation_id: f.chat.id,
    id: 'host-message-1',
    expected_revision: chat.revision,
    text: `GATE:${gate} TAG:main`,
    idempotency_key: 'k-host-message',
  });

  // While the main reply is still being written, a call records the spot in that reply.
  const midReply = await sent({ batch_id: 'b-reply', calls: [item('call-reply', 'agent-opus', 'TAG:reply')] }, 'call-reply');
  assert.equal(midReply.placement, 'reply');
  assert.equal(midReply.anchor_turn_id, 'host-message-1');
  assert.equal(midReply.display_anchor.session_id, 'host-message-1');
  assert.equal(typeof midReply.display_anchor.offset, 'number');

  await fs.writeFile(gate, 'go');
  await f.finished('host-message-1');
  await f.finished('call-reply');
});

test(
  'collaborator questions surface with include_calls, report waiting_calls, respect host archive, and answer cleanly',
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    const gate = path.join(f.directory, 'call-question.gate');
    const batch = await f.call('conversations.calls.send', {
      conversation_id: f.chat.id,
      batch_id: 'batch-question',
      calls: [
        {
          id: 'call-q1',
          idempotency_key: 'key-call-q1',
          agent_profile_id: 'agent-opus',
          expected_profile_revision: 1,
          text: `GATE:${gate} TAG:question-call`,
        },
      ],
    });
    const run = batch.calls.find((c: any) => c.id === 'call-q1');
    assert.ok(run);

    // Issue a real agent_user_input operation from the collaborator's grant token.
    const callGrant = await f.grantTokenForSession(run.sidecar_turn_id);
    const created = await f.host.invoke(callGrant.token, {
      protocol_version: '0.1',
      tool: 'agent_user_input',
      arguments: {
        idempotency_key: 'collab-q-1',
        provider: 'claude',
        native_tool: 'AskUserQuestion',
        execution_node: 'local',
        questions: [
          {
            id: 'q1',
            question: 'Which approach should we take?',
            options: [{ label: 'Option A' }, { label: 'Option B' }],
            multi_select: false,
            allow_custom: true,
            secret: false,
          },
        ],
      },
    });
    const questionId = (created as { data: { id: string } }).data.id;

    // Default questions.list scoped to host excludes sidecar questions.
    const defaultList = await f.call('questions.list', {
      project_id: f.chat.project_id,
      conversation_id: f.chat.id,
      include_resolved: true,
    });
    assert.equal(defaultList.length, 0);

    // include_calls: true returns the collaborator question with call_id and host_conversation_id.
    const withCalls = await f.call('questions.list', {
      project_id: f.chat.project_id,
      conversation_id: f.chat.id,
      include_resolved: true,
      include_calls: true,
    });
    assert.equal(withCalls.length, 1);
    assert.equal(withCalls[0].id, questionId);
    assert.equal(withCalls[0].status, 'pending');
    assert.equal(withCalls[0].call_id, 'call-q1');
    assert.equal(withCalls[0].host_conversation_id, f.chat.id);
    assert.equal(withCalls[0].conversation_id, run.sidecar_conversation_id);

    // Host conversation call_activity tracks waiting_calls while the collaborator is waiting for input.
    const hostSnapshot = await f.call('conversations.get', { conversation_id: f.chat.id });
    assert.equal(hostSnapshot.call_activity?.working_calls, 1);
    assert.equal(hostSnapshot.call_activity?.waiting_calls, 1);

    // Archiving the host conversation blocks answering the sidecar question.
    const archivedHost = await f.call('conversations.archive', {
      conversation_id: f.chat.id,
      expected_revision: hostSnapshot.revision,
      archived: true,
    });
    await assert.rejects(
      f.call('questions.answer', {
        project_id: f.chat.project_id,
        question_id: questionId,
        answers: [{ id: 'q1', selected: ['Option A'] }],
      }),
      (err: unknown) => publicError(err).code === 'CONVERSATION_ARCHIVED',
    );
    await f.call('conversations.archive', {
      conversation_id: f.chat.id,
      expected_revision: archivedHost.revision,
      archived: false,
    });

    // Answering unblocks the question and preserves call attribution.
    const answered = await f.call('questions.answer', {
      project_id: f.chat.project_id,
      question_id: questionId,
      answers: [{ id: 'q1', selected: ['Option A'] }],
    });
    assert.equal(answered.status, 'answered');
    assert.equal(answered.call_id, 'call-q1');
    assert.equal(answered.host_conversation_id, f.chat.id);
    assert.deepEqual(answered.answers, [{ id: 'q1', selected: ['Option A'] }]);

    await fs.writeFile(gate, 'go');
    await f.finished(run.sidecar_turn_id);
  },
);

test(
  'collaborator sidecar queued interjection drains into a visible conversation_call_runs turn and respects host archive',
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t);
    const gate = path.join(f.directory, 'call-interject.gate');
    const batch = await f.call('conversations.calls.send', {
      conversation_id: f.chat.id,
      batch_id: 'batch-interject',
      calls: [
        {
          id: 'call-i1',
          idempotency_key: 'key-call-i1',
          agent_profile_id: 'agent-opus',
          expected_profile_revision: 1,
          text: `GATE:${gate} TAG:first-turn`,
        },
      ],
    });
    const run = batch.calls.find((c: any) => c.id === 'call-i1');
    const seat = batch.seats.find((s: any) => s.id === run.seat_id);
    assert.ok(run && seat);
    assert.ok(typeof seat.sidecar_revision === 'number' && seat.sidecar_revision >= 1);

    // Archiving the host blocks sidecar interjections.
    const hostBeforeArchive = await f.call('conversations.get', { conversation_id: f.chat.id });
    const hostArchived = await f.call('conversations.archive', {
      conversation_id: f.chat.id,
      expected_revision: hostBeforeArchive.revision,
      archived: true,
    });
    await assert.rejects(
      f.call('conversations.interject', {
        conversation_id: seat.sidecar_conversation_id,
        id: 'input-archived-1',
        idempotency_key: 'input-archived-1',
        expected_revision: seat.sidecar_revision,
        text: 'Blocked while host archived',
        attachments: [],
        mode: 'queue',
      }),
      (err: unknown) => publicError(err).code === 'CONVERSATION_ARCHIVED',
    );
    await f.call('conversations.archive', {
      conversation_id: f.chat.id,
      expected_revision: hostArchived.revision,
      archived: false,
    });

    // Queue a follow-up interjection on the collaborator's sidecar conversation while call-i1 is active.
    const queued = await f.call('conversations.interject', {
      conversation_id: seat.sidecar_conversation_id,
      id: 'input-collab-1',
      idempotency_key: 'input-collab-1',
      expected_revision: seat.sidecar_revision,
      text: 'TAG:queued-followup Please also check edge cases',
      attachments: [],
      mode: 'queue',
    });
    assert.equal(queued.status, 'queued');

    // Release call-i1; the queued interjection should drain into a real ConversationCallRun.
    await fs.writeFile(gate, 'go');
    await f.finished(run.sidecar_turn_id);

    const deadline = Date.now() + 10000;
    let settled: any = null;
    while (Date.now() < deadline) {
      settled = await f.call('conversations.interjection.get', {
        conversation_id: seat.sidecar_conversation_id,
        id: 'input-collab-1',
      });
      if (settled.status === 'accepted' && settled.delivered_session_id) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(settled?.status, 'accepted');
    assert.ok(settled?.delivered_session_id);
    await f.finished(settled.delivered_session_id);

    const after = await f.call('conversations.calls.list', { conversation_id: f.chat.id });
    const drainedCall = after.calls.find((c: any) => c.id === settled.delivered_session_id);
    assert.ok(drainedCall, 'Queued sidecar interjection must appear as a ConversationCallRun');
    assert.equal(drainedCall.seat_id, seat.id);
    assert.equal(drainedCall.text, 'TAG:queued-followup Please also check edge cases');
    assert.equal(drainedCall.status, 'succeeded');
  },
);
