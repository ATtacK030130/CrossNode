import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createAntigravityRuntime } from '../packages/agent-host/src/antigravity-runtime.ts';
import { materializeLocalAntigravityFork } from '../packages/agent-host/src/antigravity-fork.ts';
import { promptSha256 } from '../packages/agent-host/src/native-fork.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';
import { sessionForkAnchor } from '../packages/coordinator/src/session-fork.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';

const fakeAcp = `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const scenario = process.env.ACP_SCENARIO || 'ok';
let activeSessionId = 'agy-source-1';
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
const option = (id, category, values) => ({
  id, category, type: 'select', currentValue: values[0],
  options: values.map((value) => ({ value, name: value })),
});
const configOptions = [
  option('model', 'model', ['gemini-4-neon', 'gemini-4-carbon']),
  option('thought_level', 'thought_level', ['low', 'medium', 'high']),
];
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const f = JSON.parse(line);
  fs.appendFileSync(process.env.ACP_LOG, JSON.stringify(f) + '\\n');
  if (f.method === 'initialize') {
    const caps = {
      resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {},
      ...(scenario === 'no-fork-cap' ? {} : { fork: {} }),
    };
    send({
      id: f.id,
      result: {
        protocolVersion: 1,
        agentInfo: {
          name: 'Antigravity ACP Server',
          version: scenario === 'no-fork-cap' ? '1.5.15' : '1.5.25',
        },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: caps,
          promptCapabilities: { image: true },
        },
      },
    });
    return;
  }
  if (f.method === 'session/fork') {
    if (scenario === 'not-found') {
      send({ id: f.id, error: { code: -32002, message: 'Session not found: ' + f.params.sessionId } });
      return;
    }
    if (scenario === 'method-not-found') {
      send({ id: f.id, error: { code: -32601, message: 'Method not found: session/fork' } });
      return;
    }
    activeSessionId = scenario === 'same-session' ? f.params.sessionId : 'agy-forked-2';
    send({
      id: f.id,
      result: {
        sessionId: activeSessionId,
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] },
        configOptions,
      },
    });
    return;
  }
  if (f.method === 'session/prompt') {
    send({
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fork-reply:' + f.params.prompt[0].text } },
      },
    });
    send({ id: f.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } });
    return;
  }
  send({ id: f.id, result: {} });
});
`;

async function acpFixture(t: TestContext, scenario = 'ok') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-fork-'));
  const runtimes: Array<{ close(): Promise<void> }> = [];
  t.after(async () => {
    await Promise.all(runtimes.map((rt) => rt.close().catch(() => {})));
    await fs.rm(root, { recursive: true, force: true });
  });
  const cwd = path.join(root, 'run');
  const geminiDir = path.join(root, 'gemini');
  const script = path.join(root, 'fake-acp.mjs');
  const log = path.join(root, 'wire.jsonl');
  await fs.mkdir(cwd, { recursive: true });
  await fs.writeFile(script, fakeAcp);
  await fs.writeFile(log, '');
  const wire = async () =>
    (await fs.readFile(log, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return {
    cwd,
    wire,
    create: async (extra: Partial<Parameters<typeof createAntigravityRuntime>[0]> = {}) => {
      const rt = await createAntigravityRuntime({
        executable: process.execPath,
        executableArgs: [script],
        cwd,
        env: { ...process.env, ACP_SCENARIO: scenario, ACP_LOG: log },
        nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
        mcpServers: [{ name: 'crossnode', command: process.execPath, args: ['-v'], env: [] }],
        requestTimeoutMs: 5000,
        ...extra,
      });
      runtimes.push(rt);
      return rt;
    },
  };
}

test('createAntigravityRuntime executes ACP session/fork, emits progress, and runs prompts on the distinct child session', async (t) => {
  const f = await acpFixture(t, 'ok');
  const phases: string[] = [];
  const runtime = await f.create({
    fork: {
      source_native_session_id: 'agy-source-1',
      boundary: 'after',
      expected_prompt_sha256: promptSha256('origin prompt'),
    },
    progress: (phase) => phases.push(phase),
  });

  assert.equal(runtime.sessionId, 'agy-forked-2');
  assert.deepEqual(phases, ['starting_cli', 'initializing_agent', 'forking_session']);

  const events: Array<Record<string, unknown>> = [];
  const result = await runtime.prompt({
    prompt: 'continue in branch',
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
  });
  assert.deepEqual(result, { status: 'completed', sessionId: 'agy-forked-2', reusable: true });

  const frames = await f.wire();
  const forkFrame = frames.find((frame) => frame.method === 'session/fork');
  assert.ok(forkFrame, 'session/fork frame sent');
  assert.equal(forkFrame.params.sessionId, 'agy-source-1');
  assert.equal(forkFrame.params.cwd, f.cwd);
  assert.equal(frames.some((frame) => frame.method === 'session/new' || frame.method === 'session/load'), false);
  const promptFrame = frames.find((frame) => frame.method === 'session/prompt');
  assert.equal(promptFrame.params.sessionId, 'agy-forked-2');
  assert.ok(
    events.some(
      (event) =>
        event.method === 'session/update' &&
        (event.params as Record<string, any>)?.update?.content?.text === 'fork-reply:continue in branch',
    ),
  );
});

test('createAntigravityRuntime fails closed for unsupported fork boundaries, older CLIs, missing sessions, and echoed source IDs', async (t) => {
  const ok = await acpFixture(t, 'ok');
  await assert.rejects(
    ok.create({
      fork: {
        source_native_session_id: 'agy-source-1',
        expected_prompt_sha256: promptSha256('before-cut'),
      },
    }),
    { code: 'NATIVE_FORK_UNAVAILABLE' },
  );
  assert.equal((await ok.wire()).length, 0, 'before-turn cut fails before spawning CLI');

  await assert.rejects(
    ok.create({
      resume: 'agy-source-1',
      fork: {
        source_native_session_id: 'agy-source-1',
        boundary: 'after',
        expected_prompt_sha256: promptSha256('both'),
      },
    }),
    { code: 'INVALID_CONFIG' },
  );

  const oldCli = await acpFixture(t, 'no-fork-cap');
  await assert.rejects(
    oldCli.create({
      fork: {
        source_native_session_id: 'agy-source-1',
        boundary: 'after',
        expected_prompt_sha256: promptSha256('origin'),
      },
    }),
    { code: 'NATIVE_FORK_UNAVAILABLE' },
  );
  assert.equal(
    (await oldCli.wire()).some((frame) => frame.method === 'session/fork'),
    false,
    'never sends session/fork when initialize omits sessionCapabilities.fork',
  );

  for (const scenario of ['not-found', 'method-not-found'] as const) {
    const missing = await acpFixture(t, scenario);
    await assert.rejects(
      missing.create({
        fork: {
          source_native_session_id: 'agy-source-1',
          boundary: 'after',
          expected_prompt_sha256: promptSha256('origin'),
        },
      }),
      { code: 'NATIVE_FORK_UNAVAILABLE' },
    );
  }

  const sameId = await acpFixture(t, 'same-session');
  await assert.rejects(
    sameId.create({
      fork: {
        source_native_session_id: 'agy-source-1',
        boundary: 'after',
        expected_prompt_sha256: promptSha256('origin'),
      },
    }),
    { code: 'NATIVE_SESSION_MISMATCH' },
  );
});

test('sessionForkAnchor supports Antigravity after-boundary with promptAnchor or hash fallback and rejects before-boundary', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT)');
  assert.equal(
    sessionForkAnchor(db, 's1', 'antigravity', 'agy-native-1', 'hello'),
    null,
    'before-turn cut returns null for Antigravity',
  );
  assert.deepEqual(
    sessionForkAnchor(db, 's1', 'antigravity', 'agy-native-1', 'hello', 'after'),
    {
      source_native_session_id: 'agy-native-1',
      boundary: 'after',
      expected_prompt_sha256: promptSha256('hello'),
    },
  );
  db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)').run(
    's1',
    'native.event',
    JSON.stringify({
      native: {
        method: 'crossnode/promptAnchor',
        params: {
          provider: 'antigravity',
          native_session_id: 'agy-native-1',
          message_id: 'agy-prompt:3',
          prompt_sha256: promptSha256('hello'),
        },
      },
    }),
    new Date().toISOString(),
  );
  assert.deepEqual(
    sessionForkAnchor(db, 's1', 'antigravity', 'agy-native-1', 'hello', 'after'),
    {
      source_native_session_id: 'agy-native-1',
      boundary: 'after',
      before_message_id: 'agy-prompt:3',
    },
  );
});

test('Antigravity conversation fork succeeds at head, blocks mid-history, and fails closed if source advances before first branch send', async (t) => {
  assert.equal(providerCapabilities('antigravity').native_fork, true);
  assert.equal(providerCapabilities('antigravity').native_fork_scope, 'head_only');
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const sessions = new Sessions(db, nodes);
  t.after(async () => {
    await sessions.close();
    await nodes.close();
    db.close();
  });
  db.exec(`CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);`);
  const launches: Array<Record<string, any>> = [];
  const profile = { id: 'profile-agy', name: 'AGY', revision: 1, provider: 'antigravity', archived_at: null };
  const host = { closed: false, maintenance: false, config: { grants: [], command_profiles: [] }, store: { db } };
  const ports = {
    assertProject: () => {},
    host: () => host,
    validate: async () => {},
    issueGrant: async (input: any) => ({ id: 'grant-' + input.session_id }),
    abandonGrant: async () => {},
    launch(input: any) {
      launches.push(input);
      if (input.fork_from) {
        const check = sessions.forkEligibility(input.fork_from.session_id, input.fork_from.boundary);
        if (!check.allowed) throw Object.assign(new Error(check.message ?? 'denied'), { code: check.reason });
      }
      const nativeId = input.resume_from
        ? sessions.get(input.resume_from).native_session_id
        : 'agy-native-' + input.id;
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO agent_sessions
        (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at,runtime_directory)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        input.id, 'project', 'local', input.grant_id, 'antigravity', input.idempotency_key, 'req-hash',
        JSON.stringify(input), 'succeeded', nativeId, JSON.stringify({ model_started: true }), now, now, '/runtime/' + nativeId,
      );
      return sessions.get(input.id);
    },
  };
  const chat = new Conversations(db, sessions, { get: () => profile } as any, ports as any);
  chat.create({ id: 'src', project_id: 'project', agent_profile_id: 'profile-agy', expected_profile_revision: 1 });

  const addTurn = (id: string, nativeId: string, resumeFrom?: string) => {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, 'src', id, 'fixture', id, 'reply-' + id, 'succeeded', now, now);
    db.prepare(`INSERT INTO agent_sessions
      (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at,runtime_directory)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, 'project', 'local', 'grant-' + id, 'antigravity', id, 'req-hash',
      JSON.stringify({ prompt: id, ...(resumeFrom ? { resume_from: resumeFrom } : {}) }),
      'succeeded', nativeId, JSON.stringify({ model_started: true }), now, now, '/runtime/' + nativeId,
    );
    chat.branchStore.append('src', id);
  };

  addTurn('t1', 'agy-native-src');
  addTurn('t2', 'agy-native-src', 't1');

  // Mid-history turn t1 cannot be forked.
  assert.throws(
    () => chat.fork({ conversation_id: 'src', turn_id: 't1', expected_revision: chat.get('src').revision }),
    { code: 'CONVERSATION_FORK_UNAVAILABLE' },
  );

  // Latest head turn t2 can be forked into two independent branches.
  const branchA = chat.fork({ conversation_id: 'src', turn_id: 't2', expected_revision: chat.get('src').revision });
  const branchB = chat.fork({ conversation_id: 'src', turn_id: 't2', expected_revision: chat.get('src').revision });
  assert.equal(branchA.native_fork_pending, true);
  assert.equal(branchB.native_fork_pending, true);

  // First send on branchA uses fork_from(t2, after); second send resumes branchA's own child session.
  const first = await chat.send({
    id: 'a-1', conversation_id: branchA.id, text: 'hello branch A',
    idempotency_key: 'a-1', expected_revision: chat.get(branchA.id).revision,
  });
  assert.deepEqual(launches[0].fork_from, { session_id: 't2', boundary: 'after' });
  assert.equal(first.conversation.native_fork_pending, false);
  await chat.send({
    id: 'a-2', conversation_id: branchA.id, text: 'second in A',
    idempotency_key: 'a-2', expected_revision: chat.get(branchA.id).revision,
  });
  assert.equal(launches[1].resume_from, 'a-1');
  assert.equal(launches[1].fork_from, undefined);

  // Now advance the source conversation past t2 -> pending branchB must fail closed instead of leaking t3.
  addTurn('t3', 'agy-native-src', 't2');
  await assert.rejects(
    chat.send({
      id: 'b-1', conversation_id: branchB.id, text: 'stale fork send',
      idempotency_key: 'b-1', expected_revision: chat.get(branchB.id).revision,
    }),
    { code: 'CONVERSATION_FORK_UNAVAILABLE' },
  );
  assert.equal(launches.length, 2, 'stale fork must not launch a child turn');
});

test('materializeLocalAntigravityFork materializes child sessionId with empty mcpServers and cleans up failed dirs', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-eager-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  const geminiDir = path.join(root, 'gemini');
  const script = path.join(root, 'fake-acp.mjs');
  const log = path.join(root, 'wire.jsonl');
  await fs.writeFile(script, fakeAcp);
  await fs.writeFile(log, '');

  const okDir = path.join(root, 'fork-ok');
  const prevScenario = process.env.ACP_SCENARIO;
  const prevLog = process.env.ACP_LOG;
  process.env.ACP_SCENARIO = 'ok';
  process.env.ACP_LOG = log;
  t.after(() => {
    if (prevScenario === undefined) delete process.env.ACP_SCENARIO;
    else process.env.ACP_SCENARIO = prevScenario;
    if (prevLog === undefined) delete process.env.ACP_LOG;
    else process.env.ACP_LOG = prevLog;
  });

  const materialized = await materializeLocalAntigravityFork({
    executable: process.execPath,
    executable_args: [script],
    runtime_directory: okDir,
    source_native_session_id: 'agy-source-1',
    native_config: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode-test' },
    environment_keys: ['ACP_SCENARIO', 'ACP_LOG'],
    timeout_ms: 15000,
  });
  assert.equal(materialized.native_session_id, 'agy-forked-2');
  assert.equal(materialized.runtime_directory, okDir);

  const wire = (await fs.readFile(log, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const forkReq = wire.find((f) => f.method === 'session/fork');
  assert.ok(forkReq, 'must send ACP session/fork');
  assert.deepEqual(forkReq.params.mcpServers, [], 'eager fork must not require a live MCP bridge');
  assert.equal(wire.some((f) => f.method === 'session/prompt'), false, 'eager fork must never invoke model inference');

  // Failed eager fork must clean up the newly created runtime_directory and surface the error.
  process.env.ACP_SCENARIO = 'no-fork-cap';
  const failedDir = path.join(root, 'fork-failed');
  await assert.rejects(
    materializeLocalAntigravityFork({
      executable: process.execPath,
      executable_args: [script],
      runtime_directory: failedDir,
      source_native_session_id: 'agy-source-1',
      native_config: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode-test' },
      environment_keys: ['ACP_SCENARIO', 'ACP_LOG'],
      timeout_ms: 15000,
    }),
    { code: 'NATIVE_FORK_UNAVAILABLE' },
  );
  await assert.rejects(fs.lstat(failedDir), { code: 'ENOENT' });
});

test('Antigravity eager fork survives parent advancement, supports pre-launch retry, and allows nested eager forks', async (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const sessions = new Sessions(db, nodes);
  t.after(async () => {
    await sessions.close();
    await nodes.close();
    db.close();
  });
  db.exec(`CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);`);
  const profile = {
    id: 'profile-agy',
    name: 'Antigravity',
    provider: 'antigravity' as const,
    node_id: 'local',
    revision: 1,
    executable: 'agy',
    executable_args: [],
    environment_keys: [],
    archived_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const host = {
    closed: false,
    maintenance: false,
    config: { state_dir: '/tmp/state', workspace: { root: '/tmp/ws' }, grants: [], command_profiles: [] },
    store: { db },
  };
  const launches: Array<Record<string, any>> = [];
  const materializeCalls: Array<{
    fork_id: string;
    source_conversation_id: string;
    source_session_id: string;
    source_native_session_id: string;
  }> = [];
  let eagerSeq = 0;
  let failNextModelNotStarted = false;
  const ports = {
    assertProject: () => {},
    host: () => host,
    validate: async () => {},
    issueGrant: async () => ({ id: 'grant-' + (launches.length + 1) }),
    abandonGrant: async () => {},
    materializeAntigravityFork: async (input: {
      fork_id: string;
      source_conversation_id: string;
      source_session_id: string;
      source_native_session_id: string;
    }) => {
      materializeCalls.push(input);
      const n = ++eagerSeq;
      return {
        native_session_id: `agy-eager-child-${n}`,
        runtime_directory: `/runtime/fork-${input.fork_id}`,
      };
    },
    launch(input: any) {
      launches.push(input);
      if (input.fork_from) {
        const check = sessions.forkEligibility(input.fork_from.session_id, input.fork_from.boundary);
        if (!check.allowed) throw Object.assign(new Error(check.message ?? 'denied'), { code: check.reason });
      }
      const now = new Date().toISOString();
      if (failNextModelNotStarted) {
        failNextModelNotStarted = false;
        db.prepare(`INSERT INTO agent_sessions
          (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at,runtime_directory)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          input.id, 'project', 'local', input.grant_id, 'antigravity', input.idempotency_key, 'req-hash',
          JSON.stringify(input), 'failed', null, JSON.stringify({ model_started: false }), now, now,
          input.materialized_fork?.runtime_directory ?? '/runtime/failed',
        );
        return sessions.get(input.id);
      }
      const nativeId = input.materialized_fork
        ? input.materialized_fork.native_session_id
        : input.resume_from
          ? sessions.get(input.resume_from).native_session_id
          : 'agy-native-' + input.id;
      const runtimeDir = input.materialized_fork
        ? input.materialized_fork.runtime_directory
        : input.resume_from
          ? String(db.prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?').get(input.resume_from)?.runtime_directory)
          : '/runtime/' + nativeId;
      db.prepare(`INSERT INTO agent_sessions
        (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at,runtime_directory)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        input.id, 'project', 'local', input.grant_id, 'antigravity', input.idempotency_key, 'req-hash',
        JSON.stringify(input), 'succeeded', nativeId, JSON.stringify({ model_started: true }), now, now, runtimeDir,
      );
      return sessions.get(input.id);
    },
  };
  const chat = new Conversations(db, sessions, { get: () => profile } as any, ports as any);
  chat.create({ id: 'src', project_id: 'project', agent_profile_id: 'profile-agy', expected_profile_revision: 1 });

  const addTurn = (id: string, nativeId: string, resumeFrom?: string) => {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, 'src', id, 'fixture', id, 'reply-' + id, 'succeeded', now, now);
    db.prepare(`INSERT INTO agent_sessions
      (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at,runtime_directory)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, 'project', 'local', 'grant-' + id, 'antigravity', id, 'req-hash',
      JSON.stringify({ prompt: id, ...(resumeFrom ? { resume_from: resumeFrom } : {}) }),
      'succeeded', nativeId, JSON.stringify({ model_started: true }), now, now, '/runtime/' + nativeId,
    );
    chat.branchStore.append('src', id);
  };

  addTurn('t1', 'agy-native-src');
  addTurn('t2', 'agy-native-src', 't1');

  // Eagerly fork two independent branches A and B while src is at head t2.
  const branchA = await chat.forkConversation({
    conversation_id: 'src',
    turn_id: 't2',
    expected_revision: chat.get('src').revision,
  });
  const branchB = await chat.forkConversation({
    conversation_id: 'src',
    turn_id: 't2',
    expected_revision: chat.get('src').revision,
  });
  assert.equal(branchA.forked, true);
  assert.equal(branchA.native_fork_pending, false, 'eagerly materialized fork must not be pending');
  assert.equal(branchB.native_fork_pending, false);
  assert.equal(materializeCalls.length, 2);
  assert.equal(materializeCalls[0]!.source_native_session_id, 'agy-native-src');
  assert.equal(chat.forks.materialized(branchA.id)?.native_session_id, 'agy-eager-child-1');
  assert.equal(chat.forks.materialized(branchB.id)?.native_session_id, 'agy-eager-child-2');

  // Advance the source conversation past t2 -> BOTH eager branches MUST still work!
  addTurn('t3', 'agy-native-src', 't2');

  // Nested eager fork from unconsumed branchB (even after grandparent src advanced to t3!)
  const branchC = await chat.forkConversation({
    conversation_id: branchB.id,
    turn_id: 't2',
    expected_revision: chat.get(branchB.id).revision,
  });
  assert.equal(materializeCalls[2]!.source_native_session_id, 'agy-eager-child-2');
  assert.equal(chat.forks.materialized(branchC.id)?.native_session_id, 'agy-eager-child-3');

  // First send on branchA uses materialized_fork (no fork_from); second send resumes a-1 cleanly.
  await chat.send({
    id: 'a-1',
    conversation_id: branchA.id,
    text: 'hello after parent moved on',
    idempotency_key: 'a-1',
    expected_revision: chat.get(branchA.id).revision,
  });
  assert.equal(launches[0]!.fork_from, undefined);
  assert.equal(launches[0]!.resume_from, undefined);
  assert.deepEqual(launches[0]!.materialized_fork, {
    source_session_id: 't2',
    native_session_id: 'agy-eager-child-1',
    runtime_directory: `/runtime/fork-${branchA.id}`,
  });

  await chat.send({
    id: 'a-2',
    conversation_id: branchA.id,
    text: 'second turn in branchA',
    idempotency_key: 'a-2',
    expected_revision: chat.get(branchA.id).revision,
  });
  assert.equal(launches[1]!.resume_from, 'a-1');
  assert.equal(launches[1]!.materialized_fork, undefined);

  // Pre-launch failure (model_started: false) on branchB must keep materialized_fork on retry/resend!
  failNextModelNotStarted = true;
  await chat.send({
    id: 'b-1',
    conversation_id: branchB.id,
    text: 'first attempt fails pre-launch',
    idempotency_key: 'b-1',
    expected_revision: chat.get(branchB.id).revision,
  });
  db.prepare("UPDATE conversation_turns SET status='failed' WHERE id='b-1'").run();

  const editPreview = chat.editPreview({ conversation_id: branchB.id, turn_id: 'b-1' });
  assert.equal(editPreview.allowed, true);

  await chat.resend({
    id: 'b-1-retry',
    conversation_id: branchB.id,
    turn_id: 'b-1',
    text: 'retry after pre-launch failure',
    idempotency_key: 'b-1-retry',
    expected_revision: chat.get(branchB.id).revision,
  });
  assert.equal(launches[3]!.fork_from, undefined);
  assert.deepEqual(launches[3]!.materialized_fork, {
    source_session_id: 't2',
    native_session_id: 'agy-eager-child-2',
    runtime_directory: `/runtime/fork-${branchB.id}`,
  });

  // branchC (nested eager fork) also launches cleanly with its own agy-eager-child-3.
  await chat.send({
    id: 'c-1',
    conversation_id: branchC.id,
    text: 'hello nested eager fork',
    idempotency_key: 'c-1',
    expected_revision: chat.get(branchC.id).revision,
  });
  assert.deepEqual(launches[4]!.materialized_fork, {
    source_session_id: 't2',
    native_session_id: 'agy-eager-child-3',
    runtime_directory: `/runtime/fork-${branchC.id}`,
  });
});
