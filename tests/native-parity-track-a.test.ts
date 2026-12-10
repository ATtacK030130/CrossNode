import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';
import {
  buildResumeCompatibility,
  compareRuntimeCompatibility,
  type RuntimeCompatibilitySnapshot,
} from '../packages/coordinator/src/runtime-compatibility.ts';
import { SwarmStore } from '../packages/swarm/src/index.ts';
import { SwarmService, type SwarmTurnDispatchContext } from '../packages/coordinator/src/swarm-service.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import {
  buildEmbeddedRedirectReasonMap,
  formatNativeToolRedirectMessage,
  lookupNativeToolRedirect,
} from '../packages/agent-host/src/native-tool-redirects.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import { ClaudeDashboardCollector, claudeContextSummary } from '../packages/agent-host/src/dashboard-claude.ts';
import { joinMarkdownEnvelope, splitMarkdownEnvelope } from '../packages/workbench/src/lib-document-stage.ts';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Mirrors sessions.ts: an option injected into the runtime is re-hashed into the snapshot. */
function claudeSnapshot(runtimeExtras: Record<string, unknown> = {}): RuntimeCompatibilitySnapshot {
  const profile = agentProfileSchema.parse({
    id: 'fixture-agent',
    name: 'Agent',
    node_id: 'local',
    provider: 'claude',
    executable: 'C:/fixture/claude.exe',
    model: 'fixture-model',
  });
  const preview = clone(
    previewAgentProfile({ ...profile, revision: 1, created_at: '', updated_at: '', archived_at: null }, {} as Nodes),
  );
  const runtime = { ...preview.runtime, ...runtimeExtras };
  const snapshot = {
    ...preview,
    runtime,
    runtime_hash: hash(
      canonical({
        provider: preview.provider,
        node_id: preview.node_id,
        node_runtime_hash: preview.node_runtime_hash,
        executable: preview.executable,
        executable_args: preview.executable_args,
        model: preview.model,
        runtime,
      }),
    ),
  } as RuntimeCompatibilitySnapshot;
  snapshot.resume_compatibility = buildResumeCompatibility(snapshot);
  return snapshot;
}

test('a conversation auto-compact threshold no longer blocks session start or resume', () => {
  const plain = claudeSnapshot();
  // Before the fix this threw UNSUPPORTED_COMPATIBILITY_VERSION inside Sessions.create.
  const windowed = claudeSnapshot({ auto_compact: { mode: 'window', window_tokens: 200_000 } });
  const off = claudeSnapshot({ auto_compact: { mode: 'off' } });
  const swarmAndCompact = claudeSnapshot({
    auto_compact: { mode: 'default' },
  });
  assert.ok(windowed.resume_compatibility);
  assert.ok(swarmAndCompact.resume_compatibility);
  // Setting, changing or clearing the threshold keeps the native context.
  for (const [previous, next] of [
    [plain, windowed],
    [windowed, off],
    [off, plain],
  ] as const) {
    assert.deepEqual(compareRuntimeCompatibility(previous, next), {
      compatible: true,
      reason: 'COMPATIBLE',
      changed_fields: [],
    });
    assert.equal(compareRuntimeCompatibility(previous, next, { allowInferenceChange: true }).compatible, true);
  }
  // Unknown runtime fields are still refused instead of silently ignored.
  assert.throws(() => claudeSnapshot({ future_runtime_field: true }), /UNSUPPORTED_COMPATIBILITY_VERSION/);
});

async function flush(rounds = 10) {
  for (let i = 0; i < rounds; i += 1) await new Promise<void>((resolve) => setTimeout(resolve, 10));
}

function swarmHarness(options: { hostSessionStatus?: string | null; recoverTo?: string } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY, project_id TEXT, node_id TEXT, provider TEXT,
    status TEXT, native_session_id TEXT, runtime_directory TEXT, agent_profile_json TEXT)`);
  if (options.hostSessionStatus) {
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)').run(
      'host_turn_1', 'proj_1', 'local', 'claude', options.hostSessionStatus, 'native-1', 'C:/runtime',
      JSON.stringify({ profile_id: 'prof_claude' }),
    );
  }
  const store = new SwarmStore(db);
  const grants: Grant[] = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  const attached: Array<{ resumeFrom?: string | null; contextReset?: boolean }> = [];
  const recoveries: string[] = [];
  let grantSeq = 0;
  const host = {
    config: { workspace: { id: 'proj_1' }, state_dir: 'D:/tmp/track-a-swarm', grants },
    store: { revoke: () => {}, localGet: () => { throw new Error('NOT_FOUND'); }, reconciliation: () => null, db },
    commands: { running: new Map() },
  } as unknown as Host;
  const service = new SwarmService(db, store, {
    host: () => host,
    profiles: {
      get: () => ({ id: 'prof_claude', provider: 'claude', node_id: 'local', model: 'opus', reasoning_effort: 'high', revision: 1 }) as never,
    },
    sessions: {
      create: (() => ({ id: 's', status: 'running' })) as never,
      cancel: () => ({ id: 'c', status: 'cancelled' }) as never,
      get: () => ({ id: 's', status: 'running' }) as never,
    },
    resolveHostConversation: () => ({ agent_profile_id: 'prof_claude', checkout_id: 'primary', model: 'opus', reasoning_effort: 'high' }),
    resolveHostConversationContext: () => ({ last_session_id: 'host_turn_1' }),
    recoverHostConversationIfInterrupted: async (conversationId) => {
      recoveries.push(conversationId);
      if (options.recoverTo) db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run(options.recoverTo, 'host_turn_1');
    },
    attachCoordinatorMainTurn: (input) => {
      attached.push({ resumeFrom: input.resumeFrom, contextReset: input.contextReset });
      return { parentSessionId: 'host_turn_1' };
    },
    issueGrant: async (input) => {
      const id = `grant_${++grantSeq}`;
      grants.push({
        id, token_hash: 'sha256:' + '0'.repeat(64), session_id: input.session_id, workspace_id: input.project_id,
        permission_mode: input.permission_mode, modes: input.modes, expires_at: new Date(Date.now() + 3600_000).toISOString(),
        command_profiles: [], browser_ids: [], visual_origins: [], artifact_ids: [...input.artifact_ids], approval_tools: [],
        workspace_jailed: input.workspace_jailed, swarm: input.swarm,
      } as Grant);
      return { id };
    },
    interjectionCapability: () => ({ supported: true }),
    interjectSession: async () => ({ status: 'accepted' as const, delivery: 'current_turn' as const }),
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId, is_git: false, branch: null, head_oid: null, tree_oid: null, dirty_files: [],
    }),
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return undefined;
    },
  });
  const start = (extra: Record<string, unknown> = {}) =>
    service.ownerInvoke('swarm.start', {
      project_id: 'proj_1',
      host_conversation_id: 'conv_1',
      prompt: 'inspect modules',
      permission_ceiling: 'read_only',
      ...extra,
    });
  return { db, service, dispatched, attached, recoveries, start, close: () => { void service.close?.(); db.close(); } };
}

test('swarm.start resumes a resumable host context by default', async () => {
  const h = swarmHarness({ hostSessionStatus: 'succeeded' });
  try {
    await h.start();
    await flush();
    assert.equal(h.dispatched[0]?.resume_from, 'host_turn_1');
    assert.equal(h.attached[0]?.resumeFrom, 'host_turn_1');
    assert.equal(h.attached[0]?.contextReset, undefined);
  } finally {
    h.close();
  }
});

test('swarm.start with new_context never resumes the host session and marks a context break', async () => {
  const h = swarmHarness({ hostSessionStatus: 'succeeded' });
  try {
    await h.start({ new_context: true });
    await flush();
    assert.equal(h.dispatched[0]?.resume_from, undefined);
    assert.equal(h.attached[0]?.resumeFrom, undefined);
    assert.equal(h.attached[0]?.contextReset, true);
  } finally {
    h.close();
  }
});

test('an interrupted but recoverable host turn is reconciled before the coordinator decides to resume', async () => {
  const h = swarmHarness({ hostSessionStatus: 'unknown', recoverTo: 'failed' });
  try {
    await h.start();
    await flush();
    assert.deepEqual(h.recoveries.slice(0, 1), ['conv_1']);
    assert.equal(h.dispatched[0]?.resume_from, 'host_turn_1');
  } finally {
    h.close();
  }
});

test('an unresumable host session starts fresh and records the context break instead of hiding it', async () => {
  const h = swarmHarness({ hostSessionStatus: 'unknown' });
  try {
    await h.start();
    await flush();
    assert.equal(h.dispatched[0]?.resume_from, undefined);
    assert.equal(h.attached[0]?.contextReset, true);
  } finally {
    h.close();
  }
});

function testConversations(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_sessions(id TEXT PRIMARY KEY, provider TEXT, status TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, kind TEXT NOT NULL,
      payload_json TEXT NOT NULL, created_at TEXT NOT NULL);`);
  return new Conversations(
    db,
    { subscribe: () => () => {}, live: new Map(), conversationRuntimes: {} } as never,
    { get: () => ({ id: 'prof_claude', provider: 'claude', node_id: 'local', model: 'opus', reasoning_effort: 'high', revision: 1 }) } as never,
    {
      assertProject: () => {},
      host: () => ({}) as never,
      issueGrant: async () => ({ id: 'g1' }),
      abandonGrant: async () => {},
      validate: async () => {},
      launch: () => ({ id: 's1' }) as never,
    },
  );
}

test('attachSwarmCoordinatorTurn writes context_reset only for a fresh coordinator after existing history', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const conversations = testConversations(db);
  const conv = conversations.create({ id: 'conv_reset', project_id: 'proj_1', agent_profile_id: 'prof_claude', expected_profile_revision: 1 });
  const swarm = { swarm_id: 'swarm_1', role: 'coordinator' as const, phase: 'dispatch' as const };
  const reset = (id: string) =>
    Number(db.prepare('SELECT context_reset FROM conversation_turns WHERE id=?').get(id)?.context_reset);
  // First turn of an empty conversation: nothing to break even when asked.
  conversations.attachSwarmCoordinatorTurn({ conversationId: conv.id, sessionId: 'sess_a', grantId: 'g', userText: '/swarm a', swarm, contextReset: true });
  assert.equal(reset('sess_a'), 0);
  // Continuing turn keeps the chain.
  conversations.attachSwarmCoordinatorTurn({ conversationId: conv.id, sessionId: 'sess_b', grantId: 'g', userText: '/swarm b', swarm, resumeFrom: 'sess_a' });
  assert.equal(reset('sess_b'), 0);
  // Fresh coordinator after history: an explicit context break.
  conversations.attachSwarmCoordinatorTurn({ conversationId: conv.id, sessionId: 'sess_c', grantId: 'g', userText: '/swarm c', swarm, contextReset: true });
  assert.equal(reset('sess_c'), 1);
  assert.equal(conversations.getTurn('sess_c').context_reset, true);
});

test('native tool redirects match every naming style and cover cross-provider and media tools', () => {
  for (const name of ['MultiEdit', 'multi_edit', 'multi-edit', 'Multi Edit']) {
    assert.deepEqual(lookupNativeToolRedirect(name)?.mcpTools, ['changes_apply'], name);
  }
  const expectations: Record<string, string> = {
    Read: 'files_read',
    NotebookEdit: 'changes_apply',
    apply_patch: 'changes_apply',
    replace_file_content: 'changes_apply',
    write_to_file: 'changes_apply',
    Glob: 'files_list',
    codebase_search: 'files_search',
    LSP: 'files_search',
    exec_command: 'commands_exec',
    BashOutput: 'commands_status',
    TaskOutput: 'commands_status',
    KillShell: 'commands_cancel',
    TaskStop: 'commands_cancel',
    view_image: 'images_read',
    read_pdf: 'documents_read',
    SendMessage: 'swarm_post',
    ListAgents: 'swarm_status',
    Skill: 'extensions_list',
    ReadMcpResourceTool: 'extensions_list',
    read_url_content: 'browser_open',
  };
  for (const [name, tool] of Object.entries(expectations)) {
    assert.ok(lookupNativeToolRedirect(name)?.mcpTools.includes(tool), `${name} → ${tool}`);
  }
  assert.equal(lookupNativeToolRedirect('mcp__crossnode__files_read'), null);
  assert.equal(lookupNativeToolRedirect('totally_unknown_tool'), null);
  assert.match(formatNativeToolRedirectMessage('WebSearch'), /web_search setting/);
  assert.match(formatNativeToolRedirectMessage('CronCreate'), /not available/);
  // Generated AGY/DSH hooks compute lower_snake keys: both shapes must be present.
  const embedded = buildEmbeddedRedirectReasonMap();
  for (const key of ['multiedit', 'multi_edit', 'apply_patch', 'applypatch', 'read', 'killshell']) {
    assert.ok(embedded[key], key);
  }
});

const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

test('restricted Claude defers MCP schemas through ToolSearch and gets a native tool map', () => {
  const { args } = claudeLaunchSpec({ mcpConfig: 'C:/fixture/mcp.json' });
  assert.ok(value(args, '--tools').split(',').includes('ToolSearch'));
  assert.ok(args.includes('ToolSearch'), 'ToolSearch is pre-allowed so its permission never reaches the owner');
  const prompt = value(args, '--append-system-prompt');
  assert.match(prompt, /Crossnode tool map/);
  assert.match(prompt, /Read → files_read/);
  assert.match(prompt, /Use AskUserQuestion/);
  // The connection test stays tool-free.
  assert.equal(value(claudeLaunchSpec({ mcpConfig: 'C:/fixture/mcp.json', connectionTest: true }).args, '--tools'), '');
});

test('unattended Swarm workers are never told to use AskUserQuestion; jailed worktrees get the write map', () => {
  const swarm = {
    swarm_id: 'swarm_1', member_name: 'w1', role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: true,
  } as never;
  const native = claudeLaunchSpec({
    mcpConfig: 'C:/fixture/mcp.json',
    nativeControls: { provider: 'claude', permission_mode: 'bypassPermissions' },
    swarm,
  }).args;
  const prompt = value(native, '--append-system-prompt');
  assert.doesNotMatch(prompt, /Use AskUserQuestion/);
  assert.match(prompt, /swarm_post/);
  assert.match(prompt, /disabled in this isolated worktree/);
  const restricted = claudeLaunchSpec({ mcpConfig: 'C:/fixture/mcp.json', swarm }).args;
  assert.equal(value(restricted, '--tools').includes('AskUserQuestion'), false);
  assert.doesNotMatch(value(restricted, '--append-system-prompt'), /Use AskUserQuestion/);
});

test('Claude-reported context categories are marked reported; only recomputed rows are estimates', () => {
  const context = claudeContextSummary({
    totalTokens: 50_000,
    maxTokens: 200_000,
    categories: [
      { id: 'system_prompt', name: 'System prompt', tokens: 4_000, kind: 'used' },
      { id: 'messages', name: 'Messages', tokens: 46_000, kind: 'used' },
      { id: 'free_space', name: 'Free space', tokens: 150_000, kind: 'free' },
    ],
  });
  assert.ok(context?.breakdown);
  assert.ok(context.breakdown.categories.every((category) => category.quality === 'reported'));
});

test('a slow Claude context reply backs off instead of disabling the breakdown for the whole runtime', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const requests: Record<string, any>[] = [];
  const collector = new ClaudeDashboardCollector(() => {});
  collector.beginTurn('claude-native');
  collector.observe({ type: 'system', session_id: 'claude-native', subtype: 'init', model: 'sonnet', claude_code_version: '2.1.300' });
  const first = collector.refreshContext((request) => requests.push(request));
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1_500);
  await first;
  // Inside the backoff window nothing is sent…
  await collector.refreshContext((request) => requests.push(request));
  assert.equal(requests.length, 1);
  // …but after it the breakdown is requested again rather than being disabled for good.
  t.mock.timers.tick(2_001);
  const third = collector.refreshContext((request) => requests.push(request));
  assert.equal(requests.length, 2);
  collector.receiveControl({
    type: 'control_response',
    response: { request_id: requests[1]!.request_id, subtype: 'success', response: { totalTokens: 1_000, maxTokens: 20_000 } },
  });
  await third;
  collector.close();
});

test('Markdown envelope keeps BOM, front matter, CRLF and the final newline byte for byte', () => {
  const source = '\uFEFF---\r\nname: demo-skill\r\ndescription: does things\r\n---\r\n\r\n# Title\r\n\r\n* item\r\n';
  const envelope = splitMarkdownEnvelope(source);
  assert.equal(envelope.bom, '\uFEFF');
  assert.equal(envelope.eol, '\r\n');
  assert.equal(envelope.frontMatter, '---\r\nname: demo-skill\r\ndescription: does things\r\n---\r\n\r\n');
  assert.equal(envelope.body, '# Title\n\n* item\n');
  // Unchanged body (as the editor would re-serialize it) reproduces the file exactly.
  assert.equal(joinMarkdownEnvelope(envelope, envelope.body), source);
  // A WYSIWYG edit only changes the body; header, BOM and line endings survive.
  assert.equal(
    joinMarkdownEnvelope(envelope, '# Title\n\n- item\n- second\n'),
    '\uFEFF---\r\nname: demo-skill\r\ndescription: does things\r\n---\r\n\r\n# Title\r\n\r\n- item\r\n- second\r\n',
  );

  const plain = splitMarkdownEnvelope('# Notes\n\nNo trailing newline');
  assert.equal(plain.frontMatter, '');
  assert.equal(plain.finalNewline, false);
  assert.equal(joinMarkdownEnvelope(plain, '# Notes\n\nEdited\n'), '# Notes\n\nEdited');

  const toml = splitMarkdownEnvelope('+++\ntitle = "x"\n+++\nBody\n');
  assert.equal(toml.frontMatter, '+++\ntitle = "x"\n+++\n');
  assert.equal(joinMarkdownEnvelope(toml, 'Body changed\n'), '+++\ntitle = "x"\n+++\nBody changed\n');

  const headerOnly = splitMarkdownEnvelope('---\na: 1\n---');
  assert.equal(headerOnly.body, '');
  assert.equal(joinMarkdownEnvelope(headerOnly, ''), '---\na: 1\n---');
  assert.equal(joinMarkdownEnvelope(headerOnly, 'New body\n'), '---\na: 1\n---\nNew body');

  // A rule later in the document is ordinary Markdown, not front matter.
  assert.equal(splitMarkdownEnvelope('# A\n\n---\n\nB\n').frontMatter, '');
});

test('a chat owned by an open Swarm routes owner sends to the Swarm and makes system continuations wait', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const conversations = testConversations(db);
  const conv = conversations.create({ id: 'conv_swarm_owned', project_id: 'proj_1', agent_profile_id: 'prof_claude', expected_profile_revision: 1 });
  const routed: Array<Record<string, any>> = [];
  let eligible = true;
  conversations.openSwarmRouter = {
    owns: (id) => id === conv.id,
    send: async (input) => {
      routed.push(input);
      return eligible ? ({ conversation: conv, turn: { id: String(input.id) } } as never) : null;
    },
    post: async () => {},
  };
  const input = { id: 'turn_owner', conversation_id: conv.id, idempotency_key: 'turn_owner', expected_revision: conv.revision, prompt: 'hello' };
  const result = await conversations.send(input);
  assert.equal(result.turn.id, 'turn_owner');
  assert.equal(routed.length, 1);
  await assert.rejects(conversations.send({ ...input, id: 'turn_system', idempotency_key: 'turn_system' }, undefined, 'system'), {
    code: 'BUSY',
  });
  assert.equal(routed.length, 1, 'a server continuation never reaches the Swarm coordinator');
  // Ineligible messages (e.g. a new context) fall through to the ordinary path, not into the Swarm.
  eligible = false;
  await assert.rejects(conversations.send({ ...input, id: 'turn_new', idempotency_key: 'turn_new' }), (error: any) => error?.code !== 'BUSY');
  assert.equal(routed.length, 2);
});

test('a new-context message to an open Swarm restarts the Coordinator context inside the Swarm instead of colliding with it', async () => {
  const h = swarmHarness({ hostSessionStatus: 'succeeded' });
  try {
    const snap = (await h.start()) as { swarm: { id: string } };
    await flush();
    const first = h.dispatched[0]!;
    assert.equal(first.resume_from, 'host_turn_1');
    assert.equal(h.service.isCoordinatorActiveForConversation('conv_1'), true, 'a running Coordinator occupies the host runtime');
    assert.equal(h.service.isCoordinatorActiveForConversation('conv_other'), false);
    await h.service.settleTurn(snap.swarm.id, 'coordinator', first.session_id, first.grant_id, null, {
      outcome: 'succeeded', native_session_id: 'native-coord-1',
    });
    assert.equal(h.service.isCoordinatorActiveForConversation('conv_1'), false);
    const send = (key: string, extra: Record<string, unknown> = {}) => h.service.ownerInvoke('swarm.send', {
      swarm_id: snap.swarm.id, text: 'next step ' + key, from_main_chat: true, await_dispatch: true, idempotency_key: key, ...extra,
    });

    await send('fresh', { new_context: true, priority: 'urgent' });
    const fresh = h.dispatched.at(-1)!;
    assert.notEqual(fresh.session_id, first.session_id);
    assert.equal(fresh.resume_from, undefined, 'neither the last Coordinator turn nor the host session is resumed');
    assert.equal(h.attached.at(-1)?.contextReset, true, 'the host chat records the context break');
    assert.equal(h.attached.at(-1)?.resumeFrom, undefined);
    await assert.rejects(send('fresh', { priority: 'urgent' }), { code: 'IDEMPOTENCY_CONFLICT' });
    await h.service.settleTurn(snap.swarm.id, 'coordinator', fresh.session_id, fresh.grant_id, null, {
      outcome: 'succeeded', native_session_id: 'native-coord-2',
    });

    // The reset is one-shot: the next message continues the new context.
    await send('after');
    const after = h.dispatched.at(-1)!;
    assert.equal(after.resume_from, fresh.session_id);
    assert.equal(h.attached.at(-1)?.contextReset, undefined);
  } finally {
    h.close();
  }
});

test('a direct conversation turn is refused before any turn row exists while a Swarm Coordinator holds the runtime', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const conversations = testConversations(db);
  const conv = conversations.create({ id: 'conv_hidden_coord', project_id: 'proj_1', agent_profile_id: 'prof_claude', expected_profile_revision: 1 });
  let busy = true;
  conversations.openSwarmRouter = {
    owns: () => false, // e.g. a Swarm closing while its watchdog turn still runs, or an ineligible message
    isCoordinatorBusy: (id) => id === conv.id && busy,
    send: async () => null,
    post: async () => {},
  };
  const turns = () => Number(db.prepare('SELECT COUNT(*) n FROM conversation_turns WHERE conversation_id=?').get(conv.id)!.n);
  const before = turns();
  for (const extra of [{}, { new_context: true }]) {
    await assert.rejects(
      conversations.send({ id: 'turn_direct', conversation_id: conv.id, idempotency_key: 'turn_direct',
        expected_revision: conv.revision, text: 'hello', ...extra }),
      (error: any) => error?.code === 'BUSY' && /Swarm/.test(error.message),
    );
  }
  assert.equal(turns(), before, 'no context-reset turn is left behind to blank the context and speed readings');
  busy = false;
  await assert.rejects(
    conversations.send({ id: 'turn_direct', conversation_id: conv.id, idempotency_key: 'turn_direct', expected_revision: conv.revision, text: 'hello' }),
    (error: any) => !/Swarm/.test(String(error?.message)),
  );
});

test('the open-Swarm router forwards a new-context owner message to swarm.send instead of bypassing the Swarm', async (t) => {
  const { routeOwnerMessageToOpenSwarm } = await import('../packages/coordinator/src/backend-dispatch.ts');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY, deleted_at TEXT, archived_at TEXT);
    CREATE TABLE conversation_turns(id TEXT PRIMARY KEY, conversation_id TEXT);
    INSERT INTO conversations VALUES('conv_1', NULL, NULL);`);
  const sent: Array<Record<string, unknown>> = [];
  const backend = {
    db,
    swarmService: {
      findOpenSwarmForConversation: () => ({ id: 'swarm_1' }),
      ownerInvoke: async (method: string, params: Record<string, unknown>) => {
        assert.equal(method, 'swarm.send');
        sent.push(params);
        db.prepare('INSERT INTO conversation_turns VALUES(?,?)').run(String(params.preferred_session_id), 'conv_1');
      },
    },
    conversations: { get: (id: string) => ({ id }), getTurn: (id: string) => ({ id }), activePathLastTurnId: () => null },
  };
  const routed = await routeOwnerMessageToOpenSwarm(backend as never, {
    id: 'turn_new', conversation_id: 'conv_1', idempotency_key: 'k1', text: 'start over', new_context: true,
  });
  assert.equal(routed?.turn.id, 'turn_new');
  assert.equal(sent[0]!.new_context, true);
  await routeOwnerMessageToOpenSwarm(backend as never, { id: 'turn_2', conversation_id: 'conv_1', idempotency_key: 'k2', text: 'go on' });
  assert.equal('new_context' in sent[1]!, false);
  assert.equal(await routeOwnerMessageToOpenSwarm(backend as never, { id: 'turn_3', conversation_id: 'conv_1', idempotency_key: 'k3', text: 'x', fork_from: 'turn_2' }), null);
});
