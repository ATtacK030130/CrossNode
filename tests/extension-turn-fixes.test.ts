import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { sessionExtensionChanges } from '../packages/workbench/src/lib-extension-changes.ts';

const ACTIVE = new Set(['accepted', 'preparing', 'running', 'cancelling']);

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const value = await read();
    if (ready(value)) return value;
    await delay(30);
  }
  throw new Error('Timed out waiting for: ' + label);
}

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ext-fixes-'));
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
    await fs.rm(resolved, { recursive: true, force: true });
  });

  const promptLog = path.join(directory, 'prompts.jsonl');
  const cli = path.join(directory, 'fake-claude.mjs');
  await fs.writeFile(
    cli,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const emit = (v) => console.log(JSON.stringify(v));
const nativeId = 'native-ext-fixes-thread';
let seq = 0;
const runWhenReady = (gateFile, fn) => {
  if (!gateFile || fs.existsSync(gateFile)) { fn(); return; }
  const timer = setInterval(() => {
    if (fs.existsSync(gateFile)) {
      clearInterval(timer);
      fn();
    }
  }, 20);
};
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'control_request') {
    if (msg.request?.subtype === 'initialize') {
      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          response: { commands: [{ name: 'compact', builtin: true, description: 'Compact' }] },
        },
      });
      return;
    }
    emit({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    return;
  }
  if (msg.type === 'user') {
    const content = msg.message?.content;
    const text = typeof content === 'string'
      ? content
      : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (text.trim() === '/compact' || text.trim().startsWith('/compact ')) {
      emit({ type: 'system', subtype: 'init', session_id: nativeId });
      emit({ ...msg, session_id: nativeId });
      emit({
        type: 'system',
        subtype: 'compact_boundary',
        session_id: nativeId,
        uuid: 'boundary-' + (++seq),
        compact_metadata: { trigger: 'manual', pre_tokens: 1000, post_tokens: 200 },
      });
      emit({
        type: 'result',
        subtype: 'success',
        session_id: nativeId,
        uuid: 'compact-res-' + seq,
        is_error: false,
        result: 'Compacted',
      });
      return;
    }
    fs.appendFileSync(${JSON.stringify(promptLog)}, JSON.stringify({ uuid: msg.uuid, text }) + '\\n');
    emit({ type: 'system', subtype: 'init', session_id: nativeId });
    emit({ ...msg, session_id: nativeId });
    const gateMatch = text.match(/GATE:([^\\s]+)/);
    runWhenReady(gateMatch ? gateMatch[1] : null, () => {
      emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'OK:' + (++seq) }] }, session_id: nativeId });
      emit({ type: 'result', subtype: 'success', session_id: nativeId, uuid: 'res-' + msg.uuid, is_error: false, result: 'OK:' + seq });
    });
  }
});
`,
  );

  const call = async (method: string, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  const profile = await call('agent_profiles.create', {
    id: 'claude-fix',
    name: 'Claude Fix',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [cli],
    model: 'synthetic',
    web_search: 'disabled',
  });
  const chat = await call('conversations.create', {
    id: 'chat-fix',
    project_id: fixture.config.workspace.id,
    agent_profile_id: profile.id,
    expected_profile_revision: profile.revision,
  });

  const finished = (sessionId: string) =>
    until(
      () => call('sessions.get', { session_id: sessionId }),
      (session) => !ACTIVE.has(session.status) && !backend.sessions.live.has(sessionId),
      'session ' + sessionId,
    );

  const readPrompts = async () => {
    const raw = await fs.readFile(promptLog, 'utf8').catch(() => '');
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { uuid: string; text: string });
  };

  return { directory, fixture, host, backend, call, profile, chat, finished, readPrompts };
}

test('sessionExtensionChanges suppresses failed unstarted turns and projects skipped items cleanly', () => {
  assert.equal(
    sessionExtensionChanges({
      native_session_id: null,
      result: { model_started: false },
      extensions: { changes: { added: [{ id: 'a', name: 'A' }], removed: [], updated: [], skipped: [] } },
    }),
    null,
    'unstarted failed turn does not display misleading extension-updated banner',
  );
  assert.deepEqual(
    sessionExtensionChanges({
      native_session_id: 'native-1',
      result: { model_started: true },
      extensions: {
        changes: {
          added: [{ id: 'a', name: 'Alpha' }],
          removed: [],
          updated: [],
          skipped: [{ id: 'm', name: 'Unprobed MCP' }],
        },
      },
    }),
    { added: ['Alpha'], removed: [], updated: [], skipped: ['Unprobed MCP'] },
  );
});

test('expected_extensions_hash is enforced on conversations.send (initial and resume) and sessions.create', { timeout: 30000 }, async (t) => {
  const f = await setup(t);
  await f.call('extensions.create', {
    id: 'alpha',
    kind: 'skill',
    metadata: { name: 'alpha', description: 'Alpha skill', version: '1' },
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# alpha' }],
  });
  await f.call('extension_bindings.create', {
    id: 'bind-alpha',
    scope: { type: 'project', target_id: f.fixture.config.workspace.id },
    allow: ['alpha'],
  });
  const staleHash = 'sha256:' + '0'.repeat(64);
  const currentChat = await f.call('conversations.get', { conversation_id: f.chat.id });

  await assert.rejects(
    f.call('conversations.send', {
      conversation_id: f.chat.id,
      id: 'turn-stale-1',
      expected_revision: currentChat.revision,
      text: 'should fail',
      idempotency_key: 'idem-stale-1',
      settings: { ...currentChat.settings, expected_extensions_hash: staleHash },
    }),
    { code: 'VERSION_CONFLICT' },
  );

  const t1 = await f.call('conversations.send', {
    conversation_id: f.chat.id,
    id: 'turn-1',
    expected_revision: currentChat.revision,
    text: 'first turn',
    idempotency_key: 'idem-1',
  });
  await f.finished(t1.turn.session_id);

  const afterT1 = await f.call('conversations.get', { conversation_id: f.chat.id });
  await assert.rejects(
    f.call('conversations.send', {
      conversation_id: f.chat.id,
      id: 'turn-stale-2',
      expected_revision: afterT1.revision,
      text: 'should also fail on resume',
      idempotency_key: 'idem-stale-2',
      settings: { ...afterT1.settings, expected_extensions_hash: staleHash },
    }),
    { code: 'VERSION_CONFLICT' },
  );

  const grant = await f.call('grants.issue', {
    project_id: f.fixture.config.workspace.id,
    session_id: 'direct-resume-stale',
    modes: ['read'],
    command_profiles: [],
    browser_ids: [],
    visual_origins: [],
    artifact_ids: [],
    approval_tools: [],
    ttl_seconds: 300,
  });
  await assert.rejects(
    f.call('sessions.create', {
      id: 'direct-resume-stale',
      project_id: f.fixture.config.workspace.id,
      grant_id: grant.id,
      agent_profile_id: f.profile.id,
      expected_profile_revision: f.profile.revision,
      prompt: 'direct resume',
      idempotency_key: 'idem-direct-stale',
      resume_from: 'turn-1',
      expected_extensions_hash: staleHash,
    }),
    { code: 'VERSION_CONFLICT' },
  );
});

test('compact preserves pending extension changes for the next prompt turn and edit resend uses the pre-cut baseline', { timeout: 35000 }, async (t) => {
  const f = await setup(t);
  await f.call('extensions.create', {
    id: 'alpha',
    kind: 'skill',
    metadata: { name: 'alpha', description: 'Alpha skill', version: '1' },
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# alpha' }],
  });
  await f.call('extension_bindings.create', {
    id: 'bind-alpha',
    scope: { type: 'project', target_id: f.fixture.config.workspace.id },
    allow: ['alpha'],
  });

  const t1 = await f.call('conversations.send', {
    conversation_id: f.chat.id,
    id: 'turn-1',
    expected_revision: f.chat.revision,
    text: 'hello one',
    idempotency_key: 'k-1',
  });
  await f.finished(t1.turn.session_id);

  await f.call('extensions.create', {
    id: 'sound',
    kind: 'skill',
    metadata: { name: 'sound', description: 'Sound skill', version: '1' },
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# sound' }],
  });
  await f.call('extension_bindings.create', {
    id: 'bind-sound',
    scope: { type: 'project', target_id: f.fixture.config.workspace.id },
    allow: ['sound'],
  });

  const beforeCompact = await f.call('conversations.get', { conversation_id: f.chat.id });
  const t2 = await f.call('conversations.compact', {
    conversation_id: f.chat.id,
    id: 'turn-compact',
    expected_revision: beforeCompact.revision,
    idempotency_key: 'k-compact',
  });
  const compactSession = await f.finished(t2.turn.session_id);
  assert.equal(compactSession.status, 'succeeded');
  assert.equal(compactSession.extensions?.changes, null, 'compact neither announces nor consumes extension changes');

  const afterCompact = await f.call('conversations.get', { conversation_id: f.chat.id });
  const t3 = await f.call('conversations.send', {
    conversation_id: f.chat.id,
    id: 'turn-3',
    expected_revision: afterCompact.revision,
    text: 'hello after compact',
    idempotency_key: 'k-3',
  });
  const s3 = await f.finished(t3.turn.session_id);
  assert.equal(s3.status, 'succeeded');
  assert.deepEqual(
    s3.extensions?.changes?.added.map((e: { id: string }) => e.id),
    ['sound'],
    'turn after compact inherits baseline from turn-1',
  );
  const prompts = await f.readPrompts();
  assert.match(
    prompts.at(-1)!.text,
    /Changed since the previous turn, effective now: added sound \(skill\)\./,
    'Agent received the extension change notice on the turn after compact',
  );

  const baseline = (f.backend.sessions as unknown as {
    resolveExtensionBaselineSessionId: (target: {
      resume_from?: string;
      fork_from?: { session_id: string; boundary?: 'after' };
    }) => string | null;
  }).resolveExtensionBaselineSessionId({ fork_from: { session_id: 'turn-3' } });
  assert.equal(baseline, 'turn-1', 'fork_from without boundary steps before turn-3 and walks past compact to turn-1');

  const rebuiltChanges = (f.backend.sessions as unknown as {
    sessionExtensionChanges: (id: string) => { added: { id: string }[] } | null;
  }).sessionExtensionChanges('turn-3');
  assert.deepEqual(rebuiltChanges?.added.map((e) => e.id), ['sound']);
});

test('Calls and Side Questions skip unprobed MCPs and honor host conversation extension_ids', { timeout: 30000 }, async (t) => {
  const f = await setup(t);
  await f.call('extensions.create', {
    id: 'alpha',
    kind: 'skill',
    metadata: { name: 'alpha', description: 'Alpha skill', version: '1' },
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# alpha' }],
  });
  await f.call('extensions.create', {
    id: 'unprobed-mcp',
    kind: 'mcp',
    name: 'Unprobed MCP',
    node_id: 'local',
    trust: 'owner_trusted',
    allowed_tools: ['echo'],
    transport: { type: 'stdio', command: process.execPath, args: ['unused.mjs'], cwd: process.cwd() },
  });
  await f.call('extension_bindings.create', {
    id: 'bind-both',
    scope: { type: 'project', target_id: f.fixture.config.workspace.id },
    allow: ['alpha', 'unprobed-mcp'],
  });

  const t1 = await f.call('conversations.send', {
    conversation_id: f.chat.id,
    id: 'host-turn-1',
    expected_revision: f.chat.revision,
    text: 'seed host',
    idempotency_key: 'k-host-1',
  });
  await f.finished(t1.turn.session_id);

  const callBatch = await f.call('conversations.calls.send', {
    conversation_id: f.chat.id,
    batch_id: 'batch-ext',
    calls: [
      {
        id: 'call-ext-1',
        idempotency_key: 'k-call-ext-1',
        agent_profile_id: f.profile.id,
        expected_profile_revision: f.profile.revision,
        text: 'collaborator run',
      },
    ],
  });
  const callSession = await f.finished(callBatch.calls[0].sidecar_turn_id);
  assert.equal(callSession.status, 'succeeded', 'call was not blocked by unprobed MCP');
  assert.deepEqual(callSession.extensions?.extensions.map((e: { id: string }) => e.id), ['alpha']);
  assert.deepEqual(callSession.extensions?.changes?.skipped.map((e: { id: string }) => e.id), ['unprobed-mcp']);

  const sq = await f.call('conversations.side_questions.create', {
    conversation_id: f.chat.id,
    id: 'sq-ext-1',
    quoted_text: 'excerpt',
  });
  await f.call('conversations.side_questions.send', {
    conversation_id: f.chat.id,
    side_question_id: sq.id,
    id: 'sq-turn-1',
    idempotency_key: 'k-sq-1',
    text: 'side question run',
  });
  const sqSession = await f.finished('sq-turn-1');
  assert.equal(sqSession.status, 'succeeded', 'side question was not blocked by unprobed MCP');
  assert.deepEqual(sqSession.extensions?.extensions.map((e: { id: string }) => e.id), ['alpha']);
  assert.deepEqual(sqSession.extensions?.changes?.skipped.map((e: { id: string }) => e.id), ['unprobed-mcp']);

  const latestHost = await f.call('conversations.get', { conversation_id: f.chat.id });
  await f.call('conversations.update', {
    conversation_id: f.chat.id,
    expected_revision: latestHost.revision,
    settings: { ...latestHost.settings, extension_ids: ['alpha'] },
  });
  await f.call('conversations.side_questions.send', {
    conversation_id: f.chat.id,
    side_question_id: sq.id,
    id: 'sq-turn-2',
    idempotency_key: 'k-sq-2',
    text: 'side question scoped',
  });
  const sqSession2 = await f.finished('sq-turn-2');
  assert.equal(sqSession2.status, 'succeeded');
  assert.equal(sqSession2.extensions?.changes, null, 'host extension_ids respected; unprobed-mcp not selected or skipped');
});

async function projectExtensions(t: TestContext) {
  const f = await setup(t);
  const skill = await f.call('extensions.create', {
    id: 'apple-design',
    kind: 'skill',
    metadata: { name: 'apple-design', description: 'Fixture instructions', version: '1' },
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# apple-design' }],
  });
  const mcp = await f.call('extensions.create', {
    id: 'independent-mcp',
    kind: 'mcp',
    name: 'Independent MCP',
    node_id: 'local',
    trust: 'owner_trusted',
    allowed_tools: ['increment'],
    transport: {
      type: 'stdio',
      command: process.execPath,
      args: [path.resolve('tests/fixtures/extension-mcp-server.mjs')],
      cwd: f.directory,
    },
  });
  await f.call('extensions.probe', { id: mcp.definition.id });
  const binding = await f.call('extension_bindings.create', {
    id: 'project-tools',
    scope: { type: 'project', target_id: f.fixture.config.workspace.id },
    allow: [skill.definition.id, mcp.definition.id],
  });

  return { ...f, skill, mcp, binding };
}

test('queued MCP revocation survives a second stop and the queue authorization check', async t => {
  const f = await projectExtensions(t);
  let ready!: () => void, release!: () => void;
  const preparing = new Promise<void>(resolve => { ready = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  f.backend.sessions.prepareNode = async () => {
    ready();
    await gate;
  };
  try {
    const { turn } = await f.call('conversations.send', {
      conversation_id: f.chat.id, id: 'queued-turn', expected_revision: f.chat.revision,
      text: 'queued', idempotency_key: 'queued-turn', settings: { authorization: { modes: ['read', 'execute'] } },
    });
    await preparing;
    const id = turn.session_id;
    await f.call('extensions.archive', { id: f.mcp.definition.id, expected_revision: f.mcp.revision });
    assert.equal(f.backend.sessions.live.get(id)?.stop_reason, 'permission_changed');
    await f.backend.sessions.cancel(id);
    assert.equal(f.backend.sessions.live.get(id)?.stop_reason, 'permission_changed');
    // Leave preparation pending through an authorization check against the revoked grant.
    await delay(1100);
    assert.equal(f.backend.sessions.live.get(id)?.stop_reason, 'permission_changed');
    release();
    const session = await f.finished(id);
    assert.equal(session.status, 'cancelled');
    assert.equal(session.result.stop_reason, 'permission_changed');
    assert.equal(session.result.error.code, 'EXTENSION_REVOKED');
    const saved = f.backend.db.prepare('SELECT error_json FROM conversation_turns WHERE id=?').get(id);
    assert.equal(JSON.parse(String(saved?.error_json)).code, 'EXTENSION_REVOKED');
    assert.equal(session.native_session_id, null);
  } finally {
    release();
  }
});

async function startProjectTurn(t: TestContext) {
  const f = await projectExtensions(t);
  const { mcp } = f;
  const gate = path.join(f.directory, 'turn.gate');
  const conversation_id = f.chat.id;
  const { turn } = await f.call('conversations.send', {
    conversation_id,
    id: 'project-turn',
    expected_revision: f.chat.revision,
    text: `hold GATE:${gate}`,
    idempotency_key: 'project-turn',
    settings: { authorization: { modes: ['read', 'execute'] } },
  });
  const session = await until(
    () => f.call('sessions.get', { session_id: turn.session_id }),
    (current) => current.status === 'running' && Boolean(current.native_session_id),
    'project turn started',
  );
  const token = await fs.readFile(path.join(f.fixture.state, 'capabilities', session.grant_id + '.token'), 'utf8');
  const invoke = async (tool: string, args: Record<string, unknown> = {}) => {
    const result = await f.host.invoke(token.trim(), { protocol_version: '0.1', tool, arguments: args });
    return (result as { data: any }).data;
  };
  const increment = (key: string) => invoke('mcp_call', {
    extension_id: mcp.definition.id,
    tool: 'increment',
    arguments: {},
    idempotency_key: key,
  });
  const message = async () => (await f.call('conversations.messages', { conversation_id }))[0];
  assert.equal((await increment('before')).result.result.content[0].text, '1');
  return { ...f, session, gate, conversation_id, message, invoke, increment };
}

for (const change of ['disable', 'archive'] as const) {
  test(`Project Skill ${change} keeps the current turn and its independent MCP running, then refreshes on resume`, async (t) => {
    const f = await startProjectTurn(t);
    const { definition, revision } = f.skill;
    const target = { id: definition.id, expected_revision: revision };
    if (change === 'archive') await f.call('extensions.archive', target);
    else await f.call('extensions.update', { ...target, definition: { ...definition, enabled: false } });

    assert.equal((await f.message()).status, 'running');
    assert.equal(f.host.store.revoked(f.session.grant_id), false);
    await assert.rejects(f.invoke('skills_read', { extension_id: definition.id }), { code: 'EXTENSION_REVOKED' });
    assert.equal((await f.increment('after')).result.result.content[0].text, '2', 'the original MCP process survives');
    await fs.writeFile(f.gate, 'go');
    assert.equal((await f.finished(f.session.id)).status, 'succeeded');
    assert.partialDeepStrictEqual(await f.message(), { status: 'succeeded', error: null });

    const chat = await f.call('conversations.get', { conversation_id: f.conversation_id });
    const next = await f.call('conversations.send', {
      conversation_id: f.conversation_id,
      id: 'project-resume',
      expected_revision: chat.revision,
      text: 'follow-up',
      idempotency_key: 'project-resume',
    });
    const resumed = await f.finished(next.turn.session_id);
    assert.equal(resumed.status, 'succeeded');
    assert.equal(next.turn.context_reset, false);
    assert.deepEqual(resumed.extensions.extensions.map((entry: { id: string }) => entry.id), [f.mcp.definition.id]);
    assert.deepEqual(resumed.extensions.changes.removed.map((entry: { id: string }) => entry.id), [definition.id]);
  });
}

for (const [action, code] of [
  ['disable MCP', 'EXTENSION_REVOKED'],
  ['archive project binding', 'BINDING_REVOKED'],
  ['manual cancel', null],
] as const) {
  test(`Running turn cancellation preserves its cause for ${action}`, async (t) => {
    const f = await startProjectTurn(t);
    if (action === 'disable MCP') {
      const { definition, revision } = f.mcp;
      await f.call('extensions.update', {
        id: definition.id,
        expected_revision: revision,
        definition: { ...definition, enabled: false },
      });
    } else if (action === 'archive project binding') {
      await f.call('extension_bindings.archive', {
        id: f.binding.definition.id,
        expected_revision: f.binding.revision,
      });
    } else {
      await f.call('conversations.cancel', { conversation_id: f.conversation_id });
    }
    assert.equal(f.host.store.revoked(f.session.grant_id), true);
    await assert.rejects(f.increment('after-revocation'), { code: 'GRANT_REVOKED' });
    assert.equal((await f.finished(f.session.id)).status, 'cancelled');
    const turn = await f.message();
    assert.equal(turn.status, 'cancelled');
    if (code) assert.equal(turn.error?.code, code);
    else assert.equal(turn.error, null);
  });
}

test('an older cancellation recovers its matching extension audit reason on read only', async t => {
  const f = await startProjectTurn(t);
  await f.call('conversations.cancel', { conversation_id: f.conversation_id });
  const session = await f.finished(f.session.id);
  const db = f.backend.db;
  const insert = db.prepare("INSERT INTO management_events(kind,payload_json,created_at) VALUES('session.extensions_revoked',?,?)");
  const audit = { session_id: session.id, error: { code: 'EXTENSION_REVOKED', message: 'legacy details' } };
  insert.run(JSON.stringify({ ...audit, session_id: 'another' }), session.created_at);
  insert.run(JSON.stringify(audit), new Date(Date.parse(session.updated_at) + 1000).toISOString());
  insert.run(JSON.stringify({ ...audit, cancelled_turn: false }), session.created_at);
  assert.equal((await f.message()).error, null);
  insert.run(JSON.stringify(audit), session.updated_at);
  const historical = await f.message();
  assert.equal(historical.status, 'cancelled');
  assert.equal(historical.error.code, 'EXTENSION_REVOKED');
  assert.doesNotMatch(historical.error.message, /legacy details/);
  assert.equal(db.prepare('SELECT error_json FROM conversation_turns WHERE id=?').get(session.id)?.error_json, null);
});

test('disabling an MCP in conversation settings immediately disposes its parked idle MCP process', { timeout: 30000 }, async (t) => {
  const f = await setup(t);
  const mcpServer = path.join(f.directory, 'echo-mcp.mjs');
  await fs.writeFile(
    mcpServer,
    `import { createInterface } from 'node:readline';
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1.0.0' } } });
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } }] } });
  } else if (msg.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(process.pid) }] } });
  }
});
`,
  );
  await f.call('extensions.create', {
    id: 'echo-mcp',
    kind: 'mcp',
    name: 'Echo MCP',
    node_id: 'local',
    trust: 'owner_trusted',
    allowed_tools: ['echo'],
    transport: { type: 'stdio', command: process.execPath, args: [mcpServer], cwd: process.cwd() },
  });
  await f.call('extension_bindings.create', {
    id: 'bind-echo',
    scope: { type: 'project', target_id: f.fixture.config.workspace.id },
    allow: ['echo-mcp'],
  });
  await f.call('extensions.probe', { id: 'echo-mcp' });

  const gateFile = path.join(f.directory, 'mcp-turn.gate');
  const t1 = await f.call('conversations.send', {
    conversation_id: f.chat.id,
    id: 'mcp-turn-1',
    expected_revision: f.chat.revision,
    text: `run with mcp GATE:${gateFile}`,
    idempotency_key: 'k-mcp-1',
  });
  await until(
    () => f.call('sessions.get', { session_id: t1.turn.session_id }),
    (session) => session.status === 'running' && Boolean(session.native_session_id),
    'mcp-turn-1 running with native session',
  );
  const s1 = f.backend.db.prepare('SELECT grant_id FROM agent_sessions WHERE id=?').get('mcp-turn-1') as { grant_id: string };
  await f.backend.extensions.invoke(
    { id: s1.grant_id, session_id: 'mcp-turn-1', workspace_id: f.fixture.config.workspace.id } as any,
    'mcp_call',
    { extension_id: 'echo-mcp', tool: 'echo', arguments: {}, idempotency_key: 'k-echo-call' },
  );
  await fs.writeFile(gateFile, 'go');
  await f.finished(t1.turn.session_id);
  assert.deepEqual(f.backend.extensions.retainedMcpSessions(), ['mcp-turn-1'], 'MCP process is parked idle');

  const chat = await f.call('conversations.get', { conversation_id: f.chat.id });
  await f.call('conversations.update', {
    conversation_id: f.chat.id,
    expected_revision: chat.revision,
    settings: { ...chat.settings, disabled_extension_ids: ['echo-mcp'] },
  });
  assert.deepEqual(f.backend.extensions.retainedMcpSessions(), [], 'parked idle MCP process disposed immediately');
});

test('a newly bound local MCP enters the first conversation turn without a manual probe', { timeout: 30000 }, async t => {
  const f = await setup(t);
  await f.call('extensions.create', {
    id: 'local-echo-mcp', name: 'Local MCP', kind: 'mcp', node_id: 'local', trust: 'owner_trusted',
    allowed_tools: ['echo'],
    transport: { type: 'stdio', command: process.execPath, cwd: process.cwd(),
      args: [path.resolve('tests/fixtures/extension-mcp-server.mjs'), 'normal'] },
  });
  await f.call('extension_bindings.create', {
    id: 'local-tools', scope: { type: 'project', target_id: f.fixture.config.workspace.id }, allow: ['local-echo-mcp'],
  });
  assert.equal(f.backend.extensions.probeCache()['local-echo-mcp'], undefined);
  const sent = await f.call('conversations.send', {
    conversation_id: f.chat.id, id: 'new-local-mcp', expected_revision: f.chat.revision,
    text: 'Use assigned tools', idempotency_key: 'new-local-mcp',
  });
  const session = await f.finished(sent.turn.session_id);
  assert.equal(session.status, 'succeeded');
  assert.equal(f.backend.extensions.probeCache()['local-echo-mcp']?.ready, true);
  assert.deepEqual(session.extensions?.changes?.skipped ?? [], []);
  assert.deepEqual(f.backend.extensions.sessionCatalog(session.id)?.catalogs['local-echo-mcp']?.tools.map(tool => tool.name), ['echo']);
});
