import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createAntigravityRuntime } from '../packages/agent-host/src/antigravity-runtime.ts';
import {
  buildAntigravityResidentCatalog,
  readAntigravityModelCatalog,
} from '../packages/agent-host/src/antigravity-model-catalog.ts';
import { AntigravityLoginSessionManager } from '../packages/agent-host/src/antigravity-login.ts';
import {
  DurableRuntimeJournal,
  durableLeaseDigest,
  durableOwnerFilename,
} from '../packages/agent-host/src/durable-runtime.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { readRuntimeOwnerContext } from '../packages/agent-host/src/runtime-context-receipt.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';
import { nativeSubagentUpdateSchema } from '../packages/contracts/src/native-subagents.ts';
import {
  antigravityLiveRuntimeHash,
  previewAgentProfile,
} from '../packages/coordinator/src/agent-runtime.ts';
import {
  antigravityLoginScopeKey,
  prepareRemoteAntigravityLogin,
  validateRemoteAntigravityExecutable,
} from '../packages/coordinator/src/agent-models.ts';
import { ConversationBranches } from '../packages/coordinator/src/conversation-branches.ts';
import { Nodes, nodeRuntimeHash } from '../packages/coordinator/src/nodes.ts';
import { deriveNativeRecoveryEffects } from '../packages/coordinator/src/session-recovery.ts';
import { Sessions, type SessionDurableTurn } from '../packages/coordinator/src/sessions.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import { testPng } from './fixtures/png.ts';

test('durable Antigravity /compact binding succeeds on settled parent, rejects invalid control, and recovers interrupted compact parent', async (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  nodes.register({
    id: 'remote-win',
    name: 'School Windows Host',
    host: '192.0.2.10',
    username: 'atk',
    execution_user: 'atk',
    host_key_sha256: 'SHA256:' + 'b'.repeat(43),
    remote_root: 'C:/owned',
    remote_node: 'C:/node.exe',
    remote_platform: 'windows',
  });
  const sessions = new Sessions(db, nodes);
  t.after(async () => {
    sessions.live.clear();
    await sessions.close();
    nodes.close();
    db.close();
  });

  db.exec(`
    CREATE TABLE conversations(id TEXT PRIMARY KEY, project_id TEXT, agent_profile_id TEXT, deleted_at TEXT, archived_at TEXT);
    CREATE TABLE conversation_turns(sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, conversation_id TEXT, kind TEXT, grant_id TEXT, context_reset INTEGER, status TEXT, context_json TEXT);
  `);

  const at = '2026-11-23T00:00:00.000Z';
  const nodeHash = nodeRuntimeHash(nodes.config('remote-win'));
  const profileSnapshot = previewAgentProfile(
    {
      ...agentProfileSchema.parse({
        id: 'agy-win',
        name: 'School Antigravity',
        provider: 'antigravity',
        node_id: 'remote-win',
        executable: 'D:\\agy\\bin\\agy.exe',
        executable_args: [],
        web_search: 'disabled',
        environment_keys: [],
      }),
      revision: 1,
      created_at: at,
      updated_at: at,
      archived_at: null,
    },
    nodes,
    { resolveExecutable: false },
  );
  const profileJson = JSON.stringify(profileSnapshot);
  new ConversationBranches(db);

  db.prepare('INSERT INTO conversations VALUES(?, ?, ?, NULL, NULL)').run('chat-1', 'proj-1', 'agy-win');

  // Settled parent message turn with native_session_id = 'agy-session-1'.
  db.prepare(
    `INSERT INTO agent_sessions(
      id, project_id, node_id, grant_id, provider, key, request_hash, request_json,
      status, native_session_id, created_at, updated_at, runtime_directory, node_runtime_hash, agent_profile_json
    ) VALUES (?, ?, ?, ?, 'antigravity', ?, ?, ?, 'succeeded', 'agy-session-1', ?, ?, 'C:/owned/runtime-1', ?, ?)`,
  ).run(
    'turn-parent',
    'proj-1',
    'remote-win',
    'grant-parent',
    'key-parent',
    'hash-parent',
    JSON.stringify({ prompt: 'Hello Antigravity', timeout_ms: null }),
    at,
    at,
    nodeHash,
    profileJson,
  );
  db.prepare(
    `INSERT INTO conversation_turns(id, conversation_id, kind, grant_id, context_reset, status, context_json)
     VALUES ('turn-parent', 'chat-1', 'message', 'grant-parent', 0, 'succeeded', '{}')`,
  ).run();

  // Valid in-place /compact turn resuming 'turn-parent'.
  db.prepare(
    `INSERT INTO agent_sessions(
      id, project_id, node_id, grant_id, provider, key, request_hash, request_json,
      status, native_session_id, created_at, updated_at, runtime_directory, node_runtime_hash, agent_profile_json
    ) VALUES (?, ?, ?, ?, 'antigravity', ?, ?, ?, 'running', 'agy-session-1', ?, ?, 'C:/owned/runtime-1', ?, ?)`,
  ).run(
    'turn-compact',
    'proj-1',
    'remote-win',
    'grant-compact',
    'key-compact',
    'hash-compact',
    JSON.stringify({ prompt: '', control: 'compact', resume_from: 'turn-parent', timeout_ms: null }),
    at,
    at,
    nodeHash,
    profileJson,
  );
  db.prepare(
    `INSERT INTO conversation_turns(id, conversation_id, kind, grant_id, context_reset, status, context_json)
     VALUES ('turn-compact', 'chat-1', 'compact', 'grant-compact', 0, 'running', ?)`,
  ).run(JSON.stringify({ resume_from: 'turn-parent' }));

  const compactRecord: SessionDurableTurn = {
    session_id: 'turn-compact',
    conversation_id: 'chat-1',
    project_id: 'proj-1',
    node_id: 'remote-win',
    node_runtime_hash: nodeHash,
    runtime_directory: 'C:/owned/runtime-1',
    native_session_id: 'agy-session-1',
    lease_sha256: 'c'.repeat(64),
    runner: 'C:/owned/bundles/crossnode-persistent-session.mjs',
    mcpScript: 'C:/owned/bundles/crossnode-mcp.mjs',
    created_at: at,
  };

  assert.deepEqual(sessions.registerDurableTurn(compactRecord, { seq: 0, offset: 0 }), {
    seq: 0,
    offset: 0,
  });

  // Reconcile out-of-band native_title + compact completion.
  const lateTitles: Array<{ id: string; title: string; nativeSessionId: string }> = [];
  sessions.onEvent = (id, kind, payload) => {
    if (kind === 'title') {
      const data = payload as { title: string; native_session_id: string };
      lateTitles.push({ id, title: data.title, nativeSessionId: data.native_session_id });
    }
  };
  assert.equal(
    sessions.reconcileDurableFrame(
      compactRecord,
      {
        type: 'crossnode.runtime.native_title',
        id: 'turn-compact',
        native_session_id: 'agy-session-1',
        title: 'Refined Session Title',
        native_title_source: 'provider',
      },
      { seq: 1, offset: 120 },
    ),
    true,
  );
  assert.equal(lateTitles.length, 1);
  assert.equal(lateTitles[0]?.title, 'Refined Session Title');

  sessions.reconcileDurableFrame(
    compactRecord,
    {
      type: 'crossnode.runtime.event',
      id: 'turn-compact',
      event: {
        method: 'crossnode/antigravity',
        params: {
          sessionId: 'agy-session-1',
          event: 'turn_finished',
          action: 'compact',
          status: 'completed',
          stopReason: 'end_turn',
        },
      },
    },
    { seq: 2, offset: 320 },
  );
  sessions.reconcileDurableFrame(
    compactRecord,
    { type: 'crossnode.runtime.done', id: 'turn-compact', status: 'completed', reusable: true },
    { seq: 3, offset: 480 },
  );
  const finishedCompact = db
    .prepare("SELECT status, native_session_id FROM agent_sessions WHERE id='turn-compact'")
    .get()!;
  assert.equal(finishedCompact.status, 'succeeded');
  assert.equal(finishedCompact.native_session_id, 'agy-session-1');

  // Invalid control turns (e.g., compact without resume_from) still throw 'Durable turn context is invalid.'
  db.prepare(
    `INSERT INTO agent_sessions(
      id, project_id, node_id, grant_id, provider, key, request_hash, request_json,
      status, native_session_id, created_at, updated_at, runtime_directory, node_runtime_hash, agent_profile_json
    ) VALUES ('turn-bad-compact', 'proj-1', 'remote-win', 'grant-bad', 'antigravity', 'k-bad', 'h-bad', ?, 'running', NULL, ?, ?, 'C:/owned/runtime-1', ?, ?)`,
  ).run(JSON.stringify({ prompt: '', control: 'compact', timeout_ms: null }), at, at, nodeHash, profileJson);
  db.prepare(
    `INSERT INTO conversation_turns(id, conversation_id, kind, grant_id, context_reset, status, context_json)
     VALUES ('turn-bad-compact', 'chat-1', 'compact', 'grant-bad', 0, 'running', '{}')`,
  ).run();
  assert.throws(
    () =>
      sessions.registerDurableTurn(
        { ...compactRecord, session_id: 'turn-bad-compact', native_session_id: undefined },
        { seq: 0, offset: 0 },
      ),
    /Durable turn context is invalid\./,
  );
  db.prepare("DELETE FROM conversation_turns WHERE id='turn-bad-compact'").run();

  // Interrupted Antigravity compact turn without its own native_session_id recovers from parent!
  db.prepare(
    `INSERT INTO agent_sessions(
      id, project_id, node_id, grant_id, provider, key, request_hash, request_json,
      status, native_session_id, result_json, created_at, updated_at, runtime_directory, node_runtime_hash, agent_profile_json
    ) VALUES ('turn-interrupted-compact', 'proj-1', 'remote-win', 'grant-ic', 'antigravity', 'k-ic', 'h-ic', ?, 'unknown', NULL, ?, ?, ?, 'C:/owned/runtime-1', ?, ?)`,
  ).run(
    JSON.stringify({ prompt: '', control: 'compact', resume_from: 'turn-compact', timeout_ms: null }),
    JSON.stringify({ error: { code: 'DISCONNECTED', message: 'SSH lost' }, stop_reason: 'disconnected' }),
    at,
    at,
    nodeHash,
    profileJson,
  );
  db.prepare(
    `INSERT INTO conversation_turns(id, conversation_id, kind, grant_id, context_reset, status, context_json)
     VALUES ('turn-interrupted-compact', 'chat-1', 'compact', 'grant-ic', 0, 'unknown', ?)`,
  ).run(JSON.stringify({ resume_from: 'turn-compact' }));
  assert.deepEqual(sessions.recoveryEligibility('turn-interrupted-compact'), { available: true });

  // Antigravity first-turn promptAnchor + savedRuntimeFailureReason on durable failure.
  const promptText = 'Explain Antigravity durable recovery';
  db.prepare(
    `INSERT INTO agent_sessions(
      id, project_id, node_id, grant_id, provider, key, request_hash, request_json,
      status, native_session_id, created_at, updated_at, runtime_directory, node_runtime_hash, agent_profile_json
    ) VALUES ('turn-msg', 'proj-1', 'remote-win', 'grant-msg', 'antigravity', 'k-msg', 'h-msg', ?, 'running', NULL, ?, ?, 'C:/owned/runtime-2', ?, ?)`,
  ).run(JSON.stringify({ prompt: promptText, timeout_ms: null }), at, at, nodeHash, profileJson);
  db.prepare("DELETE FROM conversation_turns WHERE id='turn-interrupted-compact'").run();
  db.prepare(
    `INSERT INTO conversation_turns(id, conversation_id, kind, grant_id, context_reset, status, context_json)
     VALUES ('turn-msg', 'chat-1', 'message', 'grant-msg', 1, 'running', '{"new_context":true}')`,
  ).run();
  const msgRecord: SessionDurableTurn = {
    session_id: 'turn-msg',
    conversation_id: 'chat-1',
    project_id: 'proj-1',
    node_id: 'remote-win',
    node_runtime_hash: nodeHash,
    runtime_directory: 'C:/owned/runtime-2',
    expected_prompt_sha256: hash(promptText),
    lease_sha256: 'd'.repeat(64),
    runner: 'C:/owned/bundles/crossnode-persistent-session.mjs',
    mcpScript: 'C:/owned/bundles/crossnode-mcp.mjs',
    created_at: at,
  };
  sessions.registerDurableTurn(msgRecord, { seq: 0, offset: 0 });
  sessions.reconcileDurableFrame(
    msgRecord,
    {
      type: 'crossnode.runtime.event',
      id: 'turn-msg',
      event: {
        method: 'crossnode/promptAnchor',
        params: {
          provider: 'antigravity',
          native_session_id: 'agy-fresh-ctx',
          message_id: 'agy-prompt:3',
          prompt_sha256: hash(promptText),
        },
      },
    },
    { seq: 1, offset: 200 },
  );
  assert.equal(
    db.prepare("SELECT native_session_id FROM agent_sessions WHERE id='turn-msg'").get()!
      .native_session_id,
    'agy-fresh-ctx',
  );
  sessions.reconcileDurableFrame(
    msgRecord,
    {
      type: 'crossnode.runtime.event',
      id: 'turn-msg',
      event: runtimeFailure(
        Object.assign(new Error('Antigravity upstream network EOF.'), {
          code: 'NETWORK_UNREACHABLE',
        }),
        { code: 'PERSISTENT_RUNTIME_FAILED', provider: 'antigravity', phase: 'submitting_message' },
      ),
    },
    { seq: 2, offset: 400 },
  );
  sessions.reconcileDurableFrame(
    msgRecord,
    { type: 'crossnode.runtime.done', id: 'turn-msg', status: 'failed', model_started: true },
    { seq: 3, offset: 520 },
  );
  const failedResult = JSON.parse(
    String(db.prepare("SELECT result_json FROM agent_sessions WHERE id='turn-msg'").get()!.result_json),
  );
  assert.equal(failedResult.error.code, 'NETWORK_UNREACHABLE');
});

test('deriveNativeRecoveryEffects classifies Crossnode read-only MCP calls and Host-blocked native tools accurately', () => {
  const acpUpdate = (update: Record<string, unknown>, sessionId = 'agy-s') => ({
    method: 'session/update',
    params: { sessionId, update },
    crossnode: { replay: false },
  });
  const acpLife = (event: string, extra: Record<string, unknown> = {}, sessionId = 'agy-s') => ({
    method: 'crossnode/antigravity',
    params: { sessionId, event, ...extra },
  });

  // In-progress Crossnode read-only tool remains read_only even when a partial update omits `name`.
  assert.equal(
    deriveNativeRecoveryEffects('antigravity', [
      acpUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-read',
        name: 'mcp_crossnode_files_read',
        status: 'in_progress',
      }),
      acpUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-read',
        status: 'in_progress',
      }),
    ]),
    'read_only',
  );

  // In-progress Crossnode mutating tool is unconfirmed until completed.
  assert.equal(
    deriveNativeRecoveryEffects('antigravity', [
      acpUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-write',
        name: 'mcp_crossnode_changes_apply',
        status: 'in_progress',
      }),
    ]),
    'unconfirmed',
  );

  // Native tool rejected by Crossnode's ACP permission handler settles cleanly when ACP reports failed/cancelled.
  assert.equal(
    deriveNativeRecoveryEffects('antigravity', [
      acpUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-native',
        name: 'run_command',
        status: 'pending',
      }),
      acpLife('native_permission_blocked', {
        toolCallId: 'tc-native',
        reason: 'CROSSNODE_ONLY',
      }),
      acpUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-native',
        status: 'failed',
      }),
    ]),
    'settled',
  );

  // Unblocked native tool failure still stays unconfirmed.
  assert.equal(
    deriveNativeRecoveryEffects('antigravity', [
      acpUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-unblocked',
        name: 'run_command',
        status: 'in_progress',
      }),
      acpUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-unblocked',
        status: 'failed',
      }),
    ]),
    'unconfirmed',
  );
});

test(
  'Antigravity persistent worker supports live model/thought reconfiguration, survives post-turn session_info_update, emits native_title + catalog seed, and runs in-place compact',
  { skip: process.platform !== 'win32', timeout: 25000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-compat-'));
    const cli = path.join(directory, 'fake-agy.mjs');
    const command = path.join(directory, 'command.json');
    const boot = path.join(directory, 'boot.json');
    const mcp = path.join(directory, 'mcp.json');
    const bridge = path.join(directory, 'bridge.json');
    const token = path.join(directory, 'token');
    const wireLog = path.join(directory, 'wire.jsonl');
    const project = path.join(directory, 'project');
    const config = path.join(directory, 'account');
    const lease = 'b'.repeat(48);

    await fs.mkdir(project);
    await fs.mkdir(config);
    await fs.writeFile(token, 'synthetic'.repeat(10));
    await fs.writeFile(bridge, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: token }));
    await fs.writeFile(
      mcp,
      JSON.stringify({
        mcpServers: {
          crossnode: {
            command: process.execPath,
            args: ['unused.mjs'],
            env: { CROSSNODE_BRIDGE_CONFIG: bridge },
          },
        },
      }),
    );
    await fs.writeFile(
      boot,
      JSON.stringify({
        command_file: command,
        runtime_directory: directory,
        parent_stdin: true,
        protocol_version: 3,
        model_catalog_seed: true,
        control_lease: lease,
      }),
    );
    await fs.writeFile(
      cli,
      `
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const log = (v) => appendFileSync(${JSON.stringify(wireLog)}, JSON.stringify(v) + '\\n');
const send = (v) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
const option = (id, category, values, current = values[0]) => ({
  id,
  category,
  type: 'select',
  currentValue: current,
  options: values.map((value) => ({ value, name: value })),
});
let currentModel = 'gemini-4-neon';
let currentThought = 'high';
const buildConfig = () => [
  option('model', 'model', ['gemini-4-neon', 'gemini-4-hydrogen'], currentModel),
  option(
    'thought_level',
    'thought_level',
    currentModel === 'gemini-4-hydrogen' ? ['low', 'high', 'xhigh'] : ['low', 'high'],
    currentThought,
  ),
];
log({ boot: true });
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log(m);
  if (m.method === 'initialize') {
    send({
      id: m.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.14' },
        agentCapabilities: { loadSession: true },
      },
    });
    return;
  }
  if (m.method === 'session/new' || m.method === 'session/load') {
    send({
      id: m.id,
      result: {
        sessionId: 'agy-live-1',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] },
        configOptions: buildConfig(),
        _meta: { antigravity: { tier: { name: 'Google AI Ultra', id: 'g1-ultra-tier' } } },
      },
    });
    send({
      method: 'session/update',
      params: {
        sessionId: 'agy-live-1',
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'compact', description: 'Compact conversation history' },
            { name: 'plan', description: 'Create a plan' },
          ],
        },
      },
    });
    return;
  }
  if (m.method === 'session/set_config_option') {
    if (m.params.configId === 'model') {
      currentModel = m.params.value;
      if (currentModel !== 'gemini-4-hydrogen' && currentThought === 'xhigh') currentThought = 'high';
    } else if (m.params.configId === 'thought_level') {
      currentThought = m.params.value;
    }
    send({ id: m.id, result: { configOptions: buildConfig() } });
    return;
  }
  if (m.method === 'session/prompt') {
    const promptText = m.params.prompt?.[0]?.text ?? '';
    send({
      method: 'session/update',
      params: {
        sessionId: 'agy-live-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: promptText === '/compact' ? 'Compacted.' : 'Reply:' + currentModel + ':' + currentThought },
        },
      },
    });
    send({ id: m.id, result: { stopReason: 'end_turn' } });
    if (promptText === 'first turn') {
      setTimeout(() => {
        send({
          method: 'session/update',
          params: {
            sessionId: 'agy-live-1',
            update: { sessionUpdate: 'session_info_update', title: 'Generated After Turn' },
          },
        });
      }, 35);
    }
  }
});
`,
    );

    const runner = fileURLToPath(
      new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url),
    );
    const child = spawn(process.execPath, [runner, boot], {
      cwd: directory,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    t.after(async () => {
      child.stdin.end();
      const killTimer = setTimeout(() => child.kill(), 1500);
      try {
        await closed.catch(() => {});
      } finally {
        clearTimeout(killTimer);
      }
      await fs.rm(directory, { recursive: true, force: true });
    });

    const frames: Record<string, any>[] = [];
    let buffer = '';
    let stderr = '';
    child.stdout.on('data', (b) => {
      buffer += b.toString();
      for (;;) {
        const i = buffer.indexOf('\n');
        if (i < 0) break;
        const raw = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (raw) frames.push(JSON.parse(raw));
      }
    });
    child.stderr.on('data', (b) => {
      stderr += b.toString();
    });
    const until = async (check: () => boolean) => {
      const end = Date.now() + 12000;
      while (!check()) {
        if (Date.now() > end) {
          throw new Error('Worker timed out: ' + stderr + ' ' + JSON.stringify(frames.slice(-5)));
        }
        await delay(10);
      }
    };

    await until(() => frames.some((f) => f.type === 'crossnode.runtime.ready'));
    const ready = frames.find((f) => f.type === 'crossnode.runtime.ready')!;
    assert.equal(ready.antigravity_live_settings, true);

    const publish = async (payload: Record<string, unknown>) => {
      await fs.writeFile(command + '.tmp', JSON.stringify(payload));
      await fs.rename(command + '.tmp', command);
    };
    const baseInput = {
      provider: 'antigravity',
      executable: process.execPath,
      executable_args: [cli],
      mcp_config: mcp,
      native_cwd: project,
      native_controls: { provider: 'antigravity', permission_mode: 'default' },
      runtime: {
        native_config: { kind: 'antigravity', gemini_dir: config, app_data_dir: 'crossnode' },
      },
    };

    // Turn 1: initial model + reasoning_effort, followed by idle post-turn session_info_update.
    await publish({
      id: 'turn-1',
      input: {
        ...baseInput,
        prompt: 'first turn',
        model: 'gemini-4-neon',
        runtime: { ...baseInput.runtime, reasoning_effort: 'high' },
      },
    });
    await until(() => frames.some((f) => f.type === 'crossnode.runtime.done' && f.id === 'turn-1'));
    const done1Index = frames.findIndex(
      (f) => f.type === 'crossnode.runtime.done' && f.id === 'turn-1',
    );
    assert.equal(frames[done1Index]!.status, 'completed');
    assert.equal(frames[done1Index]!.reusable, true);

    // Verify promptAnchor & resident model_catalog_seed were emitted, and DurableRuntimeJournal persists Antigravity context receipts!
    const anchorFrame = frames.find(
      (f) => f.type === 'crossnode.runtime.event' && f.event?.method === 'crossnode/promptAnchor',
    );
    assert.equal(anchorFrame?.event?.params?.provider, 'antigravity');
    assert.equal(anchorFrame?.event?.params?.native_session_id, 'agy-live-1');

    const journalDir = path.join(directory, 'journal-test');
    await fs.mkdir(journalDir);
    const journal = new DurableRuntimeJournal(journalDir, lease);
    try {
      assert.equal(
        journal.claim('turn-1', { input: { provider: 'antigravity', prompt: 'first turn' } }),
        true,
      );
      journal.append(anchorFrame!);
      const ownerRaw = JSON.parse(
        await fs.readFile(path.join(journalDir, durableOwnerFilename), 'utf8'),
      );
      const ownerReceipt = readRuntimeOwnerContext(ownerRaw, durableLeaseDigest(lease));
      assert.ok(ownerReceipt && 'provider' in ownerReceipt);
      assert.equal(ownerReceipt.provider, 'antigravity');
      assert.equal(ownerReceipt.native_session_id, 'agy-live-1');
    } finally {
      journal.close();
    }

    const seedFrame = frames.find((f) => f.type === 'crossnode.runtime.model_catalog_seed');
    assert.ok(seedFrame);
    assert.deepEqual(
      seedFrame.catalog.models.map((m: { id: string }) => m.id),
      ['gemini-4-neon', 'gemini-4-hydrogen'],
    );
    assert.deepEqual(
      seedFrame.catalog.slash_commands?.map((c: { name: string }) => c.name),
      ['compact', 'plan'],
    );
    assert.equal(seedFrame.catalog.account?.plan, 'Google AI Ultra');

    // Wait for the async 35ms post-turn session_info_update: must emit native_title, NEVER a stray runtime.event!
    await until(() =>
      frames.some(
        (f) =>
          f.type === 'crossnode.runtime.native_title' && f.title === 'Generated After Turn',
      ),
    );
    const strayAfterDone1 = frames
      .slice(done1Index + 1)
      .filter((f) => f.type === 'crossnode.runtime.event' && f.id === 'turn-1');
    assert.deepEqual(strayAfterDone1, []);

    // Turn 2: switch model -> gemini-4-hydrogen and reasoning_effort -> xhigh LIVE without restarting agy!
    await publish({
      id: 'turn-2',
      input: {
        ...baseInput,
        resume: 'agy-live-1',
        prompt: 'second turn',
        model: 'gemini-4-hydrogen',
        runtime: { ...baseInput.runtime, reasoning_effort: 'xhigh' },
      },
    });
    await until(() => frames.some((f) => f.type === 'crossnode.runtime.done' && f.id === 'turn-2'));
    const decision2 = frames.find(
      (f) =>
        f.type === 'crossnode.runtime.event' &&
        f.id === 'turn-2' &&
        f.event?.method === 'crossnode/runtimeDecision',
    );
    assert.equal(decision2?.event?.params?.decision, 'reconfigure');

    // Turn 3: in-place /compact on the same resident agy process!
    await publish({
      id: 'turn-3',
      input: {
        ...baseInput,
        resume: 'agy-live-1',
        prompt: '/compact',
        control: 'compact',
        model: 'gemini-4-hydrogen',
        runtime: { ...baseInput.runtime, reasoning_effort: 'xhigh' },
      },
    });
    await until(() => frames.some((f) => f.type === 'crossnode.runtime.done' && f.id === 'turn-3'));
    const done3 = frames.find((f) => f.type === 'crossnode.runtime.done' && f.id === 'turn-3')!;
    assert.equal(done3.status, 'completed');
    assert.equal(done3.reusable, true);

    const wire = (await fs.readFile(wireLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(wire.filter((row) => row.boot).length, 1, 'agy process was never cold-restarted');
    assert.equal(wire.filter((row) => row.method === 'session/new').length, 1);
    assert.equal(wire.filter((row) => row.method === 'session/load').length, 0);
  },
);

test('Antigravity runtime projects invoke_subagent to crossnode/subagent (including image-generator wait) and resets live config defaults', async (t: TestContext) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-subagent-'));
  const cwd = path.join(dir, 'runtime');
  const appRoot = path.join(dir, 'appdata');
  const geminiDir = path.join(dir, 'gemini');
  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(appRoot, { recursive: true });
  await fs.mkdir(geminiDir, { recursive: true });

  const conversationId = '11111111-2222-3333-4444-555555555555';
  const researchChildId = '22222222-3333-4444-5555-666666666666';
  const brainBase = path.join(geminiDir, 'crossnode', 'brain');
  const brainDir = path.join(brainBase, conversationId);
  const generatedPngPath = path.join(brainDir, `poster_${Date.now()}.png`);

  const fakeAgy = path.join(dir, 'fake-subagent-agy.mjs');
  await fs.writeFile(
    fakeAgy,
    `
import fs from 'node:fs';
import { createInterface } from 'node:readline';
const send = (f) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...f }) + '\\n');
let currentModel = 'model-default';
let currentThought = 'medium';
const configOptions = () => [
  { id: 'model', category: 'model', type: 'select', currentValue: currentModel, options: [{ value: 'model-default', name: 'Default' }, { value: 'model-pro', name: 'Pro' }] },
  { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: currentThought, options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
];
createInterface({ input: process.stdin }).on('line', (line) => {
  const f = JSON.parse(line);
  if (f.method === 'initialize') {
    send({ id: f.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.14' }, agentCapabilities: { loadSession: true } } });
    return;
  }
  if (f.method === 'session/new') {
    send({ id: f.id, result: { sessionId: ${JSON.stringify(conversationId)}, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] }, configOptions: configOptions() } });
    return;
  }
  if (f.method === 'session/set_config_option') {
    if (f.params.configId === 'model') currentModel = f.params.value;
    if (f.params.configId === 'thought_level') currentThought = f.params.value;
    send({ id: f.id, result: { configOptions: configOptions() } });
    return;
  }
  if (f.method === 'session/prompt') {
    send({
      method: 'session/update',
      params: {
        sessionId: ${JSON.stringify(conversationId)},
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'sub-research',
          name: 'invoke_subagent',
          status: 'in_progress',
          rawInput: { TypeName: 'research', Role: 'Codebase Researcher', Prompt: 'Inspect modules' },
        },
      },
    });
    send({
      method: 'session/update',
      params: {
        sessionId: ${JSON.stringify(conversationId)},
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'sub-research',
          status: 'completed',
          rawOutput: 'Found 3 modules.',
        },
      },
    });
    fs.mkdirSync(${JSON.stringify(path.join(brainDir, '.system_generated', 'subagents'))}, { recursive: true });
    fs.writeFileSync(
      ${JSON.stringify(path.join(brainDir, '.system_generated', 'subagents', `${researchChildId}.json`))},
      JSON.stringify({ conversationId: ${JSON.stringify(researchChildId)}, subagentDescriptor: { typeName: 'research', role: 'Codebase Researcher' }, state: 'SUBAGENT_STATE_ALIVE' }),
    );
    fs.mkdirSync(${JSON.stringify(path.join(brainBase, researchChildId, '.system_generated', 'messages'))}, { recursive: true });
    fs.writeFileSync(
      ${JSON.stringify(path.join(brainBase, researchChildId, '.system_generated', 'messages', 'init.json'))},
      JSON.stringify({ timestamp: new Date().toISOString(), content: 'Inspect modules', sourceMetadata: { tool: { conversationId: ${JSON.stringify(conversationId)}, toolCall: { id: 'sub-research', name: 'invoke_subagent' } } } }),
    );
    fs.mkdirSync(${JSON.stringify(path.join(brainBase, researchChildId, '.system_generated', 'logs'))}, { recursive: true });
    fs.writeFileSync(
      ${JSON.stringify(path.join(brainBase, researchChildId, '.system_generated', 'logs', 'transcript.jsonl'))},
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date().toISOString(), content: 'Found 3 modules.' }) + '\\n',
    );
    send({
      method: 'session/update',
      params: {
        sessionId: ${JSON.stringify(conversationId)},
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'sub-img',
          name: 'invoke_subagent',
          status: 'in_progress',
          rawInput: { TypeName: 'image-generator', Prompt: 'Generate hero banner' },
        },
      },
    });
    send({
      method: 'session/update',
      params: {
        sessionId: ${JSON.stringify(conversationId)},
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'sub-img',
          status: 'completed',
          rawOutput: 'Async image subagent launched.',
        },
      },
    });
    send({ id: f.id, result: { stopReason: 'end_turn' } });
    setTimeout(() => {
      fs.mkdirSync(${JSON.stringify(brainDir)}, { recursive: true });
      fs.writeFileSync(${JSON.stringify(generatedPngPath)}, Buffer.from(${JSON.stringify(testPng().toString('base64'))}, 'base64'));
    }, 60);
  }
});
`,
  );

  const runtime = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [fakeAgy],
    cwd,
    env: { ...process.env, APPDATA: appRoot, HTTPS_PROXY: 'http://127.0.0.1:1' },
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    model: 'model-pro',
    reasoningEffort: 'high',
  });
  t.after(async () => {
    await runtime.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // Resetting model & reasoningEffort back to undefined restores initial ACP session defaults!
  const abort = new AbortController();
  assert.equal(await runtime.configureTurn({ model: undefined, reasoningEffort: undefined }, abort.signal), true);
  assert.equal(await runtime.configureTurn({ model: 'non-existent-model' }, abort.signal), false);

  const events: Record<string, any>[] = [];
  const res = await runtime.prompt({
    prompt: 'Run subagents',
    signal: abort.signal,
    emit: (frame) => events.push(frame),
  });
  assert.equal(res.status, 'completed');

  const subagentUpdates = events
    .filter((e) => e.method === 'crossnode/subagent')
    .map((e) => nativeSubagentUpdateSchema.parse(e.params));
  assert.equal(
    subagentUpdates.some(
      (u) =>
        u.provider === 'antigravity' &&
        u.native_id === 'sub-research' &&
        u.status === 'running' &&
        u.title === 'Codebase Researcher' &&
        u.task === 'Inspect modules',
    ),
    true,
  );
  assert.equal(
    subagentUpdates.some(
      (u) =>
        u.provider === 'antigravity' &&
        (u.native_id === researchChildId || (u.aliases ?? []).includes('sub-research')) &&
        u.status === 'completed' &&
        u.output === 'Found 3 modules.',
    ),
    true,
  );
  // Image-generator subagent must emit running and then completed once the image file is collected!
  const imgRunningIdx = events.findIndex(
    (e) => e.method === 'crossnode/subagent' && e.params?.native_id === 'sub-img' && e.params?.status === 'running',
  );
  const imgOutputIdx = events.findIndex((e) => e.method === 'crossnode/imageOutput');
  const imgDoneIdx = events.findIndex(
    (e) => e.method === 'crossnode/subagent' && e.params?.native_id === 'sub-img' && e.params?.status === 'completed',
  );
  assert.ok(imgRunningIdx >= 0 && imgOutputIdx > imgRunningIdx && imgDoneIdx > imgOutputIdx);

  // Verify antigravityLiveRuntimeHash ignores model and reasoning_effort while hashing executable & native_config.
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  t.after(() => {
    nodes.close();
    db.close();
  });
  const recordFields = {
    revision: 1,
    created_at: '2026-11-23T00:00:00.000Z',
    updated_at: '2026-11-23T00:00:00.000Z',
    archived_at: null,
  };
  const snapA = previewAgentProfile(
    {
      ...agentProfileSchema.parse({
        id: 'agy-p',
        name: 'Antigravity',
        provider: 'antigravity',
        node_id: 'local',
        executable: 'D:\\agy\\bin\\agy.exe',
        executable_args: [],
        model: 'model-a',
        reasoning_effort: 'low',
        web_search: 'disabled',
        environment_keys: [],
        native_config: { kind: 'antigravity', app_data_dir: 'crossnode' },
      }),
      ...recordFields,
    },
    nodes,
    { resolveExecutable: false },
  );
  const snapB = previewAgentProfile(
    {
      ...agentProfileSchema.parse({
        id: 'agy-p',
        name: 'Antigravity',
        provider: 'antigravity',
        node_id: 'local',
        executable: 'D:\\agy\\bin\\agy.exe',
        executable_args: [],
        model: 'model-b',
        reasoning_effort: 'xhigh',
        web_search: 'disabled',
        environment_keys: [],
        native_config: { kind: 'antigravity', app_data_dir: 'crossnode' },
      }),
      ...recordFields,
    },
    nodes,
    { resolveExecutable: false },
  );
  const snapOtherDir = previewAgentProfile(
    {
      ...agentProfileSchema.parse({
        id: 'agy-p',
        name: 'Antigravity',
        provider: 'antigravity',
        node_id: 'local',
        executable: 'D:\\agy\\bin\\agy.exe',
        executable_args: [],
        model: 'model-b',
        reasoning_effort: 'xhigh',
        web_search: 'disabled',
        environment_keys: [],
        native_config: { kind: 'antigravity', app_data_dir: 'crossnode-alt' },
      }),
      ...recordFields,
    },
    nodes,
    { resolveExecutable: false },
  );
  assert.equal(antigravityLiveRuntimeHash(snapA), antigravityLiveRuntimeHash(snapB));
  assert.notEqual(antigravityLiveRuntimeHash(snapA), antigravityLiveRuntimeHash(snapOtherDir));
});

test('readAntigravityModelCatalog waits up to 250ms for delayed available_commands_update and builds resident catalogs', async (t: TestContext) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-delayed-cmds-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const geminiDir = path.join(dir, 'gemini');
  const appRoot = path.join(dir, 'appdata');
  await fs.mkdir(geminiDir, { recursive: true });
  await fs.mkdir(appRoot, { recursive: true });

  const fakeAgy = path.join(dir, 'delayed-cmds.mjs');
  await fs.writeFile(
    fakeAgy,
    `
import { createInterface } from 'node:readline';
const send = (f) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...f }) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const f = JSON.parse(line);
  if (f.method === 'initialize') {
    send({ id: f.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.14' }, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } } });
    return;
  }
  if (f.method === 'session/new') {
    send({
      id: f.id,
      result: {
        sessionId: 'cat-s',
        configOptions: [
          { id: 'model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
          { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
        ],
      },
    });
    setTimeout(() => {
      send({
        method: 'session/update',
        params: {
          sessionId: 'cat-s',
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'compact', description: 'Compact context' }],
          },
        },
      });
    }, 55);
    return;
  }
  if (f.method === 'session/close') send({ id: f.id, result: {} });
});
`,
  );

  const catalog = await readAntigravityModelCatalog(
    {
      node_id: 'local',
      provider: 'antigravity',
      executable: process.execPath,
      executable_args: [fakeAgy],
      web_search: 'disabled',
      environment_keys: [],
      native_config: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    },
    5000,
    undefined,
    { probe: async () => true },
  );
  assert.equal(catalog.reason, null);
  assert.deepEqual(catalog.slash_commands?.map((c) => c.name), ['compact']);

  const resident = buildAntigravityResidentCatalog({
    configOptions: [
      { id: 'model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
      { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
    ],
    availableCommands: [{ name: 'compact', description: 'Compact context' }],
  });
  assert.ok(resident);
  assert.deepEqual(resident.slash_commands?.map((c) => c.name), ['compact']);
});

test('prepareRemoteAntigravityLogin falls back from Windows logon exit 197 to SSH credentials and completes OAuth code submission', async (t: TestContext) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  nodes.register({
    id: 'linux-node',
    name: 'Linux Server',
    host: '10.0.0.2',
    username: 'dev',
    execution_user: 'dev',
    host_key_sha256: 'SHA256:' + 'l'.repeat(43),
    remote_root: '/srv/crossnode',
    remote_platform: 'linux',
  });
  nodes.register({
    id: 'win-node',
    name: 'Remote Windows Workstation',
    host: '10.0.0.3',
    username: 'atk',
    execution_user: 'atk',
    host_key_sha256: 'SHA256:' + 'w'.repeat(43),
    remote_root: 'C:/Users/atk/.crossnode-remote',
    remote_node: 'C:/node.exe',
    remote_platform: 'windows',
  });
  (nodes as unknown as { ensureConnected: (id: string) => Promise<void> }).ensureConnected = async () => {};
  t.after(() => {
    nodes.close();
    db.close();
  });

  // Reject non-absolute Linux/Windows paths and non-agy binaries, while accepting remote Linux agy.
  assert.throws(
    () =>
      prepareRemoteAntigravityLogin(
        {
          node_id: 'linux-node',
          provider: 'antigravity',
          executable: 'agy',
          executable_args: [],
          web_search: 'disabled',
          environment_keys: [],
        },
        nodes,
      ),
    { code: 'EXECUTABLE_UNAVAILABLE' },
  );
  assert.throws(
    () => validateRemoteAntigravityExecutable('/usr/bin/bash', 'linux'),
    { code: 'NATIVE_CONFIG_INVALID' },
  );
  assert.equal(
    validateRemoteAntigravityExecutable('/home/crossnode/.local/bin/agy', 'linux'),
    '/home/crossnode/.local/bin/agy',
  );
  assert.equal(
    antigravityLoginScopeKey(
      {
        node_id: 'linux-node',
        provider: 'antigravity',
        executable: '/Home/Crossnode/.local/bin/agy',
      },
      'linux',
    ),
    'remote:linux-node:/Home/Crossnode/.local/bin/agy:crossnode:',
  );
  const linuxAttempts: Array<{ useWindowsLogon?: boolean; forceSshArg: string }> = [];
  const linuxLaunch = prepareRemoteAntigravityLogin(
    {
      node_id: 'linux-node',
      provider: 'antigravity',
      executable: '/home/crossnode/.local/bin/agy',
      executable_args: [],
      web_search: 'disabled',
      environment_keys: [],
      native_config: { kind: 'antigravity', app_data_dir: 'crossnode' },
    },
    nodes,
    {
      execChannel: async (_nodes, _nodeId, nodeArgs, options) => {
        linuxAttempts.push({ useWindowsLogon: options?.useWindowsLogon, forceSshArg: nodeArgs.at(-1) ?? '' });
        const ch = Object.assign(new EventEmitter(), {
          stderr: new PassThrough(),
          write: () => true,
          end: () => {},
          close: () => {},
        });
        setImmediate(() => {
          ch.emit('exit', 0);
          ch.emit('close', 0);
        });
        return { channel: ch as never, usedWindowsLogon: false };
      },
    },
  );
  assert.equal(
    linuxLaunch.command,
    "SSH_CONNECTION=1 '/home/crossnode/.local/bin/agy' login --no-browser",
  );
  const customGeminiLaunch = prepareRemoteAntigravityLogin(
    {
      node_id: 'linux-node',
      provider: 'antigravity',
      executable: '/home/crossnode/.local/bin/agy',
      executable_args: [],
      web_search: 'disabled',
      environment_keys: [],
      native_config: { kind: 'antigravity', gemini_dir: '/srv/custom-gemini', app_data_dir: 'crossnode' },
    },
    nodes,
  );
  assert.equal(
    customGeminiLaunch.command,
    "SSH_CONNECTION=1 '/home/crossnode/.local/bin/agy' acp --login --gemini-dir '/srv/custom-gemini' --app-data-dir 'crossnode'",
  );
  const linuxProc = await linuxLaunch.spawn();
  await new Promise<void>((resolve) => linuxProc.once('close', () => resolve()));
  assert.deepEqual(linuxAttempts, [{ useWindowsLogon: false, forceSshArg: '1' }]);
  const linuxPreview = previewAgentProfile(
    {
      id: 'agy-linux',
      name: 'Linux Antigravity',
      node_id: 'linux-node',
      provider: 'antigravity',
      executable: '/home/crossnode/.local/bin/agy',
      executable_args: [],
      environment_keys: [],
      web_search: 'disabled',
      native_config: { kind: 'antigravity', app_data_dir: 'crossnode' },
      revision: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      archived_at: null,
    },
    nodes,
  );
  assert.equal(linuxPreview.executable, '/home/crossnode/.local/bin/agy');
  assert.throws(
    () =>
      prepareRemoteAntigravityLogin(
        {
          node_id: 'win-node',
          provider: 'antigravity',
          executable: 'agy.exe',
          executable_args: [],
          web_search: 'disabled',
          environment_keys: [],
        },
        nodes,
      ),
    { code: 'EXECUTABLE_UNAVAILABLE' },
  );

  const attempts: Array<{ useWindowsLogon?: boolean; forceSshArg: string }> = [];
  const writtenStdin: string[] = [];
  let secondChannel!: EventEmitter & {
    stderr: PassThrough;
    write: (chunk: Buffer | string) => boolean;
    end: () => void;
    close: () => void;
  };

  const launch = prepareRemoteAntigravityLogin(
    {
      node_id: 'win-node',
      provider: 'antigravity',
      executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
      executable_args: [],
      web_search: 'disabled',
      environment_keys: [],
      native_config: { kind: 'antigravity', app_data_dir: 'crossnode' },
    },
    nodes,
    {
      execChannel: async (_nodes, _nodeId, nodeArgs, options) => {
        const forceSshArg = nodeArgs.at(-1) ?? '';
        attempts.push({ useWindowsLogon: options?.useWindowsLogon, forceSshArg });
        const ch = Object.assign(new EventEmitter(), {
          stderr: new PassThrough(),
          write: (chunk: Buffer | string) => {
            writtenStdin.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk);
            return true;
          },
          end: () => {},
          close: () => {},
        });
        if (options?.useWindowsLogon) {
          setImmediate(() => {
            ch.stderr.write(Buffer.from('WINDOWS_LOGON_EXEC_FAILED:1326\n'));
            ch.emit('exit', 197);
            ch.emit('close', 197);
          });
        } else {
          secondChannel = ch;
          setImmediate(() => {
            ch.emit(
              'data',
              Buffer.from(
                'Open this link in a browser to log in with Google: https://accounts.google.com/o/oauth2/v2/auth?state=remote123\n' +
                  'Then paste the authorization code, or the full URL of the page you land on, and press Enter:\n',
              ),
            );
          });
        }
        return { channel: ch as never, usedWindowsLogon: Boolean(options?.useWindowsLogon) };
      },
    },
  );

  const succeeded: unknown[] = [];
  const manager = new AntigravityLoginSessionManager({
    platform: 'win32',
    proxy: false,
    onSucceeded: (info) => succeeded.push(info),
  });
  t.after(() => manager.close());

  const started = await manager.startCustom(launch);
  assert.equal(manager.hasActive(undefined, launch.scopeKey), true);

  for (let i = 0; i < 40 && manager.get(started.id)?.state !== 'awaiting_code'; i++) {
    await delay(10);
  }
  assert.deepEqual(attempts, [
    { useWindowsLogon: true, forceSshArg: '0' },
    { useWindowsLogon: false, forceSshArg: '1' },
  ]);
  const awaiting = manager.get(started.id)!;
  assert.equal(awaiting.state, 'awaiting_code');
  assert.equal(awaiting.auth_url, 'https://accounts.google.com/o/oauth2/v2/auth?state=remote123');

  manager.submit(started.id, '  4/0A-remote-oauth-token  ');
  assert.deepEqual(writtenStdin, ['4/0A-remote-oauth-token\n']);

  secondChannel.emit('data', Buffer.from('Logged in as remote-user@example.com.\n'));
  secondChannel.emit('exit', 0);
  secondChannel.emit('close', 0);
  await delay(15);

  const finished = manager.get(started.id)!;
  assert.equal(finished.state, 'succeeded');
  assert.equal(finished.email, 'remote-user@example.com');
  assert.deepEqual(succeeded, [
    {
      executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
      email: 'remote-user@example.com',
      nodeId: 'win-node',
      scopeKey: launch.scopeKey,
    },
  ]);
});
