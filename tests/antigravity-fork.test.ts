import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createAntigravityRuntime } from '../packages/agent-host/src/antigravity-runtime.ts';
import { materializeLocalAntigravityFork } from '../packages/agent-host/src/antigravity-fork.ts';
import { promptSha256 } from '../packages/agent-host/src/native-fork.ts';
import { controlFilename } from '../packages/agent-host/src/runtime-control.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';
import { sessionForkAnchor } from '../packages/coordinator/src/session-fork.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { materializeAntigravityFork } from '../packages/coordinator/src/antigravity-eager-fork.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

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

test('AntigravityRuntime.forkSession forks in-process, ignores late child commands update, and still fails closed on foreign session updates', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-inproc-fork-'));
  const runtimes: Array<{ close(): Promise<void> }> = [];
  t.after(async () => {
    await Promise.all(runtimes.map((rt) => rt.close().catch(() => {})));
    await fs.rm(root, { recursive: true, force: true });
  });
  const cwd = path.join(root, 'run');
  const childCwd = path.join(root, 'child-run');
  const geminiDir = path.join(root, 'gemini');
  const script = path.join(root, 'fake-acp-inproc.mjs');
  const log = path.join(root, 'wire.jsonl');
  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(childCwd, { recursive: true });
  await fs.writeFile(log, '');
  await fs.writeFile(
    script,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
const option = (id, category, values) => ({
  id, category, type: 'select', currentValue: values[0],
  options: values.map((value) => ({ value, name: value })),
});
const configOptions = [
  option('model', 'model', ['gemini-4-neon']),
  option('thought_level', 'thought_level', ['low', 'high']),
];
createInterface({ input: process.stdin }).on('line', (line) => {
  const f = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(f) + '\\n');
  if (f.method === 'initialize') {
    send({
      id: f.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.32' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {}, load: {}, fork: {} } },
      },
    });
    return;
  }
  if (f.method === 'session/new') {
    send({ id: f.id, result: { sessionId: 'agy-parent-1', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] }, configOptions } });
    return;
  }
  if (f.method === 'session/fork') {
    send({ id: f.id, result: { sessionId: 'agy-child-2', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] }, configOptions } });
    // Reproduce real agy 1.5.32 async available_commands_update emitted for the forked child even after session/close.
    setTimeout(() => {
      send({
        method: 'session/update',
        params: { sessionId: 'agy-child-2', update: { sessionUpdate: 'available_commands_update', availableCommands: [] } },
      });
    }, 30);
    return;
  }
  if (f.method === 'session/close') {
    send({ id: f.id, result: {} });
    return;
  }
  if (f.method === 'session/prompt') {
    if (f.params.prompt[0].text === 'trigger-foreign') {
      send({
        method: 'session/update',
        params: { sessionId: 'agy-foreign-999', update: { sessionUpdate: 'available_commands_update', availableCommands: [] } },
      });
      return;
    }
    send({
      method: 'session/update',
      params: { sessionId: f.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok:' + f.params.prompt[0].text } } },
    });
    send({ id: f.id, result: { stopReason: 'end_turn', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } } });
    return;
  }
  send({ id: f.id, result: {} });
});
`,
  );

  const runtime = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd,
    mcpServers: [],
    env: process.env,
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
  });
  runtimes.push(runtime);
  assert.equal(runtime.sessionId, 'agy-parent-1');

  // Mismatched sourceNativeSessionId must fail cleanly without touching the process.
  await assert.rejects(
    runtime.forkSession!({ sourceNativeSessionId: 'agy-wrong-source', cwd: childCwd }),
    (err: any) => err?.code === 'RESIDENT_FORK_UNAVAILABLE',
  );

  // Valid in-process fork succeeds, sends session/close, and ignores late child available_commands_update.
  const forked = await runtime.forkSession!({ sourceNativeSessionId: 'agy-parent-1', cwd: childCwd });
  assert.equal(forked.native_session_id, 'agy-child-2');
  await delay(80);
  assert.equal(runtime.alive, true);
  assert.equal(runtime.sessionId, 'agy-parent-1');

  const events: Array<Record<string, any>> = [];
  const nextTurn = await runtime.prompt({
    prompt: 'still-parent',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
  });
  assert.equal(nextTurn.status, 'completed');
  assert.equal(nextTurn.sessionId, 'agy-parent-1');
  assert.ok(
    events.some(
      (e) => e.method === 'session/update' && e.params?.update?.content?.text === 'ok:still-parent',
    ),
  );

  const wire = (await fs.readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(wire.filter((f) => f.method === 'session/fork').length, 1);
  assert.equal(wire.filter((f) => f.method === 'session/close' && f.params?.sessionId === 'agy-child-2').length, 1);

  // Bidirectional check: an unknown foreign sessionId update MUST STILL fail closed with NATIVE_SESSION_MISMATCH.
  await assert.rejects(
    runtime.prompt({
      prompt: 'trigger-foreign',
      signal: new AbortController().signal,
      emit: () => {},
    }),
    (err: any) => err?.code === 'NATIVE_SESSION_MISMATCH',
  );
});

test('materializeLocalAntigravityFork uses forkOnly slimdown without writing PreToolUse hook files', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-forkonly-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  const geminiDir = path.join(root, 'gemini');
  const script = path.join(root, 'fake-acp.mjs');
  const log = path.join(root, 'wire.jsonl');
  await fs.writeFile(script, fakeAcp);
  await fs.writeFile(log, '');

  const forkDir = path.join(root, 'fork-dir');
  const prevLog = process.env.ACP_LOG;
  const prevScenario = process.env.ACP_SCENARIO;
  process.env.ACP_LOG = log;
  process.env.ACP_SCENARIO = 'ok';
  try {
    const res = await materializeLocalAntigravityFork({
      executable: process.execPath,
      executable_args: [script],
      runtime_directory: forkDir,
      source_native_session_id: 'agy-source-1',
      native_config: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
      environment_keys: ['ACP_LOG', 'ACP_SCENARIO'],
      timeout_ms: 15000,
    });
    assert.equal(res.native_session_id, 'agy-forked-2');
    // forkOnly must skip hook installation since the process never executes tools.
    await assert.rejects(fs.lstat(path.join(forkDir, '.agents', 'hooks.json')));
  } finally {
    if (prevLog === undefined) delete process.env.ACP_LOG;
    else process.env.ACP_LOG = prevLog;
    if (prevScenario === undefined) delete process.env.ACP_SCENARIO;
    else process.env.ACP_SCENARIO = prevScenario;
  }
});

test('persistent-runner handles idle fork_session control action on resident Antigravity worker without spawning a second CLI', { skip: process.platform !== 'win32', timeout: 20000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-resfork-'));
  const cli = path.join(directory, 'fixture.mjs');
  const command = path.join(directory, 'command.json');
  const boot = path.join(directory, 'boot.json');
  const mcp = path.join(directory, 'mcp.json');
  const bridge = path.join(directory, 'bridge.json');
  const token = path.join(directory, 'token');
  const log = path.join(directory, 'wire.jsonl');
  const project = path.join(directory, 'project');
  const config = path.join(directory, 'account');
  const forkCwd = path.join(directory, 'fork-child-dir');
  const badForkCwd = path.join(directory, 'fork-bad-dir');
  const lease = 'b'.repeat(48);
  await fs.mkdir(project);
  await fs.mkdir(config);
  await fs.writeFile(token, 'synthetic'.repeat(10));
  await fs.writeFile(bridge, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: token }));
  await fs.writeFile(mcp, JSON.stringify({ mcpServers: { crossnode: { command: process.execPath, args: ['unused.mjs'], env: { CROSSNODE_BRIDGE_CONFIG: bridge } } } }));
  await fs.writeFile(boot, JSON.stringify({ command_file: command, runtime_directory: directory, parent_stdin: true, protocol_version: 3, control_lease: lease }));
  await fs.writeFile(
    cli,
    `import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const log = (v) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(v) + '\\n');
const send = (v) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
log({ boot: true });
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log(m);
  if (m.method === 'initialize') {
    send({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.32' }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {}, load: {}, fork: {} } } } });
    return;
  }
  if (m.method === 'session/new') {
    send({ id: m.id, result: { sessionId: 'same-agy', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } } });
    return;
  }
  if (m.method === 'session/fork') {
    send({ id: m.id, result: { sessionId: 'forked-agy-2', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } } });
    setTimeout(() => send({ method: 'session/update', params: { sessionId: 'forked-agy-2', update: { sessionUpdate: 'available_commands_update', availableCommands: [] } } }), 20);
    return;
  }
  if (m.method === 'session/close') { send({ id: m.id, result: {} }); return; }
  if (m.method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ans:' + m.params.prompt[0].text } } } });
    send({ id: m.id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ id: m.id, result: {} });
});
`,
  );

  const runner = fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url));
  const child = spawn(process.execPath, [runner, boot], { cwd: directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  t.after(async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 2000);
    try { await closed; } finally { clearTimeout(timer); }
    await fs.rm(directory, { recursive: true, force: true });
  });

  const frames: Record<string, any>[] = [];
  let buffer = '', stderr = '';
  child.stdout.on('data', (b) => {
    buffer += b.toString();
    for (;;) {
      const i = buffer.indexOf('\n');
      if (i < 0) break;
      frames.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
  child.stderr.on('data', (b) => { stderr += b.toString(); });
  const until = async (check: () => boolean) => {
    const end = Date.now() + 10000;
    while (!check()) {
      if (Date.now() > end) throw new Error('Worker timed out ' + stderr + ' ' + JSON.stringify(frames.slice(-4)));
      await delay(10);
    }
  };

  await until(() => frames.some((f) => f.type === 'crossnode.runtime.ready'));
  const ready = frames.find((f) => f.type === 'crossnode.runtime.ready')!;
  assert.equal(ready.antigravity_resident_fork, true);

  const publish = async (id: string, text: string) => {
    await fs.writeFile(
      command + '.tmp',
      JSON.stringify({
        id,
        input: {
          provider: 'antigravity',
          executable: process.execPath,
          executable_args: [cli],
          mcp_config: mcp,
          prompt: text,
          native_cwd: project,
          native_controls: { provider: 'antigravity', permission_mode: 'default' },
          ...(id !== 'first' ? { resume: 'same-agy' } : {}),
          runtime: { native_config: { kind: 'antigravity', gemini_dir: config, app_data_dir: 'crossnode' } },
        },
      }),
    );
    await fs.rename(command + '.tmp', command);
  };
  await publish('first', 'hello');
  await until(() => frames.some((f) => f.type === 'crossnode.runtime.done' && f.id === 'first'));
  assert.equal(frames.find((f) => f.type === 'crossnode.runtime.done' && f.id === 'first')!.reusable, true);

  // Send idle fork_session control file on the resident worker!
  const forkFile = path.join(directory, controlFilename(lease, 'fork-1'));
  await fs.writeFile(
    forkFile + '.tmp',
    JSON.stringify({
      lease,
      session_id: 'first',
      id: 'fork-1',
      text: '',
      action: 'fork_session',
      expected_native_session_id: 'same-agy',
      fork_cwd: forkCwd,
      expires_at: Date.now() + 10000,
      sequence: 1,
    }),
  );
  await fs.rename(forkFile + '.tmp', forkFile);
  await until(() => frames.some((f) => f.type === 'crossnode.runtime.fork_session' && f.id === 'fork-1'));
  const forkReply = frames.find((f) => f.type === 'crossnode.runtime.fork_session' && f.id === 'fork-1')!;
  assert.deepEqual(forkReply.result, { ok: true, native_session_id: 'forked-agy-2' });
  assert.equal((await fs.lstat(forkCwd)).isDirectory(), true);

  // Negative check: mismatched expected_native_session_id rejects and does not leave a stray fork directory.
  const badFile = path.join(directory, controlFilename(lease, 'fork-bad'));
  await fs.writeFile(
    badFile + '.tmp',
    JSON.stringify({
      lease,
      session_id: 'first',
      id: 'fork-bad',
      text: '',
      action: 'fork_session',
      expected_native_session_id: 'wrong-agy',
      fork_cwd: badForkCwd,
      expires_at: Date.now() + 10000,
      sequence: 2,
    }),
  );
  await fs.rename(badFile + '.tmp', badFile);
  await until(() => frames.some((f) => f.type === 'crossnode.runtime.fork_session' && f.id === 'fork-bad'));
  const badReply = frames.find((f) => f.type === 'crossnode.runtime.fork_session' && f.id === 'fork-bad')!;
  assert.equal(badReply.result.ok, false);
  assert.equal(badReply.result.code, 'RESIDENT_FORK_UNAVAILABLE');
  await assert.rejects(fs.lstat(badForkCwd));

  // Wait past the child's delayed available_commands_update and verify Turn 2 still runs cleanly on the same resident CLI!
  await delay(60);
  await publish('second', 'after-fork');
  await until(() => frames.some((f) => f.type === 'crossnode.runtime.done' && f.id === 'second'));
  const secondDone = frames.find((f) => f.type === 'crossnode.runtime.done' && f.id === 'second')!;
  assert.equal(secondDone.status, 'completed');
  assert.equal(secondDone.reusable, true);

  const wire = (await fs.readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(wire.filter((f) => f.boot).length, 1, 'resident fork must not spawn a second agy CLI');
  assert.equal(wire.filter((f) => f.method === 'session/fork').length, 1);
  assert.equal(wire.filter((f) => f.method === 'session/close').length, 1);
});

test('materializeAntigravityFork prefers resident fast path and falls back to cold fork when resident is unavailable', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-eager-fast-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  const geminiDir = path.join(root, 'gemini');
  const script = path.join(root, 'fake-acp.mjs');
  const log = path.join(root, 'wire.jsonl');
  await fs.writeFile(script, fakeAcp);
  await fs.writeFile(log, '');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(stateDir, { recursive: true });

  const profile: any = {
    id: 'prof-agy',
    name: 'Antigravity',
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [script],
    web_search: 'disabled',
    environment_keys: ['ACP_LOG', 'ACP_SCENARIO'],
    native_config: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    revision: 1,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    archived_at: null,
  };
  const nodes = new Nodes(new DatabaseSync(':memory:'));
  const host: any = { config: { state_dir: stateDir } };

  // 1. Hot path: residentFork succeeds -> returns immediately without spawning fake-acp.mjs!
  let residentCalledWith: any = null;
  const fastResult = await materializeAntigravityFork({
    profile,
    nodes,
    host,
    forkId: 'chat-fork-hot',
    sourceConversationId: 'conv-src',
    sourceSessionId: 'sess-src',
    sourceNativeSessionId: 'agy-source-1',
    residentFork: async (req) => {
      residentCalledWith = req;
      return { native_session_id: 'agy-resident-child-1' };
    },
  });
  assert.equal(fastResult.native_session_id, 'agy-resident-child-1');
  assert.equal(fastResult.runtime_directory, path.join(stateDir, 'agent-runs', 'fork-chat-fork-hot'));
  assert.equal(residentCalledWith.conversationId, 'conv-src');
  assert.equal(residentCalledWith.sourceSessionId, 'sess-src');
  assert.equal(await fs.readFile(log, 'utf8'), '', 'hot path must not spawn a cold ACP process');

  // 2. Cold fallback: residentFork returns null -> falls back to cold materializeLocalAntigravityFork!
  const prevLog = process.env.ACP_LOG;
  const prevScenario = process.env.ACP_SCENARIO;
  process.env.ACP_LOG = log;
  process.env.ACP_SCENARIO = 'ok';
  try {
    const coldResult = await materializeAntigravityFork({
      profile,
      nodes,
      host,
      forkId: 'chat-fork-cold',
      sourceConversationId: 'conv-src',
      sourceSessionId: 'sess-src',
      sourceNativeSessionId: 'agy-source-1',
      residentFork: async () => null,
    });
    assert.equal(coldResult.native_session_id, 'agy-forked-2');
    // Allow background close to settle before temp dir cleanup.
    await delay(100);
    const wire = (await fs.readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(wire.filter((f) => f.method === 'session/fork').length, 1);
  } finally {
    if (prevLog === undefined) delete process.env.ACP_LOG;
    else process.env.ACP_LOG = prevLog;
    if (prevScenario === undefined) delete process.env.ACP_SCENARIO;
    else process.env.ACP_SCENARIO = prevScenario;
  }
});

test('prepareFreshClaudeConversation prewarms newly materialized Antigravity forks while skipping pending forks', async () => {
  const prepared: any[] = [];
  const skipped: string[] = [];
  const baseConversation: any = {
    id: 'chat-fork-1',
    project_id: 'proj-1',
    agent_profile_id: 'prof-agy',
    turn_count: 2,
    last_session_id: 't2',
    active_session_id: null,
    archived: false,
    deleted: false,
    forked: true,
    native_fork_pending: false,
    checkout_id: 'primary',
    runtime_options: {},
    settings: { native_controls: { provider: 'antigravity', permission_mode: 'default' } },
  };
  const fakeBackend: any = {
    closing: false,
    pendingPrewarmOpens: new Map(),
    recordClaudePrewarm: (ev: any) => { if (ev.reason) skipped.push(ev.reason); },
    conversations: {
      materializedFork: (id: string) =>
        id === 'chat-fork-1'
          ? { source_session_id: 't2', native_session_id: 'agy-child-99', runtime_directory: 'D:/state/fork-chat-fork-1' }
          : null,
      get: () => baseConversation,
    },
    agentProfiles: {
      get: () => ({
        id: 'prof-agy',
        name: 'Antigravity',
        provider: 'antigravity',
        node_id: 'local',
        executable: process.execPath,
        executable_args: [],
        web_search: 'disabled',
        environment_keys: [],
        revision: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        archived_at: null,
      }),
    },
    nodes: new Nodes(new DatabaseSync(':memory:')),
    swarmService: { mainChatLaunch: () => null },
    open: async () => ({ closed: false, checkouts: { getOptional: () => ({ status: 'ready', generation: 1 }) } }),
    sessions: {
      knownSubagents: () => [],
      conversationRuntimes: {
        hasAliveResident: () => false,
        prepareFreshConversation: (opts: any) => { prepared.push(opts); },
      },
    },
  };

  await (Backend.prototype as any).prepareFreshClaudeConversation.call(fakeBackend, baseConversation, 'created');
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0].conversationId, 'chat-fork-1');
  assert.deepEqual(prepared[0].history, {
    source: 't2',
    native: 'agy-child-99',
    directory: 'D:/state/fork-chat-fork-1',
  });

  // Bidirectional negative check: a non-materialized pending fork MUST still be skipped.
  prepared.length = 0;
  skipped.length = 0;
  await (Backend.prototype as any).prepareFreshClaudeConversation.call(
    fakeBackend,
    { ...baseConversation, id: 'chat-fork-pending', native_fork_pending: true },
    'created',
  );
  assert.equal(prepared.length, 0);
  assert.ok(skipped.includes('not_empty_or_unavailable'));
});
