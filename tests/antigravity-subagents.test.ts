import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AntigravitySubagentTracker,
  antigravitySubagentPolicyContext,
  prepareAntigravityCrossnodeHook,
  writeAntigravitySubagentPolicy,
  writeAntigravityWebSearchPolicy,
} from '../packages/agent-host/src/antigravity-subagents.ts';
import { createAntigravityRuntime } from '../packages/agent-host/src/antigravity-runtime.ts';
import { splitAntigravitySlashPrompt } from '../packages/agent-host/src/antigravity-slash-commands.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { runtimeConfigurationSnapshot } from '../packages/agent-host/src/runtime-config-stamp.ts';
import { antigravityLiveRuntimeHash, claudeLiveRuntimeHash, codexLiveRuntimeHash, previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { extractAntigravitySource } from '../packages/mcp-bridge/src/antigravity-source.ts';
import { NativeSubagents } from '../packages/coordinator/src/native-subagents.ts';
import { subagentStepEvents } from '../packages/workbench/src/lib-native-subagents.ts';
import { buildSteps } from '../packages/workbench/src/lib-steps.ts';
import { nativeSubagentUpdateSchema } from '../packages/contracts/src/native-subagents.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';

async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return dir;
}

async function writeJson(filePath: string, value: unknown) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function appendJsonl(filePath: string, entry: unknown) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, JSON.stringify(entry) + '\n', 'utf8');
}

function createProjectionDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agent_sessions(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'running');
    CREATE TABLE session_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO agent_sessions(id, status) VALUES('sess-1','running'),('sess-2','running');
  `);
  const stopCalls: Array<{ sessionId: string; nativeId: string; attemptId?: string }> = [];
  const store = new NativeSubagents(db, {
    scope: sessionId => ({
      project_id: 'proj-1',
      session_id: sessionId,
      conversation_id: 'conv-1',
      team_id: null,
      member_id: null,
      owner_name: 'Antigravity',
      execution_node: 'local',
    }),
    canControl: () => true,
    stop: async (sessionId, nativeId, _requestId, attemptId) => {
      stopCalls.push({ sessionId, nativeId, attemptId });
      return { status: 'accepted' };
    },
  });
  const feed = (sessionId: string, event: Record<string, unknown>) => {
    const payload = { native: event };
    db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)').run(
      sessionId,
      'native.event',
      JSON.stringify(payload),
      new Date().toISOString(),
    );
    store.observe(sessionId, 'native.event', payload);
  };
  return { db, store, feed, stopCalls };
}

test('extractAntigravitySource attributes child and grandchild MCP _meta while leaving root unattributed', () => {
  assert.equal(extractAntigravitySource(undefined), undefined);
  assert.equal(extractAntigravitySource(null), undefined);
  assert.equal(
    extractAntigravitySource({
      'antigravity.google/conversation_id': 'root-uuid',
      'antigravity.google/root_conversation_id': 'root-uuid',
    }),
    undefined,
  );
  assert.deepEqual(
    extractAntigravitySource({
      'antigravity.google/conversation_id': 'child-uuid',
      'antigravity.google/parent_conversation_id': 'root-uuid',
      'antigravity.google/root_conversation_id': 'root-uuid',
      'antigravity.google/artifacts_dir': 'C:\\Users\\test\\.gemini\\crossnode\\brain\\child-uuid',
    }),
    { native_id: 'child-uuid', parent_native_id: 'root-uuid' },
  );
  assert.deepEqual(
    extractAntigravitySource({
      'antigravity.google/conversation_id': 'grandchild-uuid',
      'antigravity.google/parent_conversation_id': 'child-uuid',
      'antigravity.google/root_conversation_id': 'root-uuid',
    }),
    { native_id: 'grandchild-uuid', parent_native_id: 'child-uuid' },
  );
  assert.equal(
    extractAntigravitySource({
      'antigravity.google/conversation_id': 'bad\nid',
      'antigravity.google/parent_conversation_id': 'root-uuid',
    }),
    undefined,
  );
});

test('prepareAntigravityCrossnodeHook installs fail-closed PreToolUse allowlist for owned MCP and safe built-ins', async t => {
  const cwd = await tempDir(t, 'cns-agy-hook-');
  const { hookScript, hooksFile } = await prepareAntigravityCrossnodeHook(cwd, ['crossnode']);
  const config = JSON.parse(await fs.readFile(hooksFile, 'utf8'));
  assert.equal(config.hooks.PreToolUse[0].matcher, '.*');
  assert.ok(config.hooks.PreToolUse[0].hooks[0].command.includes(hookScript));

  const runHook = (payload: string) =>
    spawnSync(process.execPath, [hookScript], { input: payload, encoding: 'utf8', windowsHide: true });

  const checkDecision = (name: string, args: Record<string, unknown> = {}) => {
    const res = runHook(JSON.stringify({ conversationId: 'child-1', toolCall: { name, args } }));
    assert.equal(res.status, 0, `hook exited ${res.status}: ${res.stderr}`);
    return JSON.parse(res.stdout.trim()) as { decision: string; reason?: string };
  };

  // Owned MCP bridge tools are auto-approved for parent and subagents alike.
  assert.equal(checkDecision('mcp_crossnode_files_read', { paths: ['a.ts'] }).decision, 'auto_approve');
  assert.equal(checkDecision('call_mcp_tool', { ServerName: 'crossnode', ToolName: 'files_read' }).decision, 'auto_approve');
  assert.equal(checkDecision('list_resources', { ServerName: 'crossnode' }).decision, 'auto_approve');

  // Unowned MCP servers are denied.
  assert.equal(checkDecision('mcp_other_read').decision, 'deny');
  assert.equal(checkDecision('call_mcp_tool', { ServerName: 'other', ToolName: 'exec' }).decision, 'deny');

  // Safe non-local coordination & media built-ins are allowed.
  for (const safe of ['invoke_subagent', 'define_subagent', 'send_message', 'manage_subagents', 'ask_question', 'generate_image', 'search_web']) {
    assert.equal(checkDecision(safe).decision, 'allow', `${safe} should be allowed`);
  }

  // Native local file/shell/browser/workflow tools are hard-denied.
  for (const blocked of ['read_file', 'write_file', 'edit_file', 'run_command', 'manage_task', 'schedule', 'run_workflow', 'swarm', 'browser_open']) {
    assert.equal(checkDecision(blocked).decision, 'deny', `${blocked} should be denied`);
  }

  // Malformed JSON or missing toolCall exits non-zero (fail-closed in agy 1.5.x).
  assert.notEqual(runHook('NOT_JSON').status, 0);
  assert.notEqual(runHook('{}').status, 0);

  // Disabling webSearch removes search_web from allowlist.
  const disabled = await prepareAntigravityCrossnodeHook(cwd, ['crossnode'], { webSearch: 'disabled' });
  const res = spawnSync(process.execPath, [disabled.hookScript], {
    input: JSON.stringify({ conversationId: 'root', toolCall: { name: 'search_web', args: {} } }),
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(JSON.parse(res.stdout.trim()).decision, 'deny');
});

test('AntigravitySubagentTracker merges parallel same-named tasks 1:1, projects nested trees, transcript steps, wake-ups, and per-child cancel', async t => {
  const brainBaseDir = await tempDir(t, 'cns-agy-brain-');
  const rootId = 'root-session-1';
  const childA = 'child-uuid-a';
  const childB = 'child-uuid-b';
  const grandchildA1 = 'grandchild-uuid-a1';
  const events: Array<Record<string, unknown>> = [];
  const cancelledIds: string[] = [];
  const { db, store, feed } = createProjectionDb();
  t.after(() => db.close());

  const tracker = new AntigravitySubagentTracker({
    brainBaseDir,
    rootSessionId: rootId,
    emit: event => {
      events.push(event);
      feed('sess-1', event);
    },
    sendCancelChild: id => cancelledIds.push(id),
    pollIntervalMs: 60_000,
    unlinkedGraceMs: 50,
  });
  t.after(() => tracker.close());

  tracker.beginTurn();

  // Parent launches two parallel subagents with the EXACT SAME role, type, and prompt.
  for (const callId of ['call-same-1', 'call-same-2']) {
    tracker.observeParentToolUpdate('invoke_subagent', {
      sessionUpdate: 'tool_call',
      toolCallId: callId,
      name: 'invoke_subagent',
      args: { TypeName: 'self', Role: 'Code Reviewer', Prompt: 'Inspect README.md' },
      status: 'in_progress',
    });
    // Asynchronous invoke_subagent completion receipt MUST NOT settle the subagent as completed!
    tracker.observeParentToolUpdate('invoke_subagent', {
      sessionUpdate: 'tool_call_update',
      toolCallId: callId,
      name: 'invoke_subagent',
      status: 'completed',
    });
  }

  // Both remain running before brain files land.
  let cards = store.list({ project_id: 'proj-1', conversation_id: 'conv-1' });
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map(c => c.status), ['running', 'running']);
  assert.deepEqual(cards.map(c => c.can_stop), [false, false]);

  // Write subagents/<childA>.json BEFORE messages to verify race guard prevents duplicate cards!
  await writeJson(path.join(brainBaseDir, rootId, '.system_generated', 'subagents', `${childA}.json`), {
    conversationId: childA,
    subagentDescriptor: { typeName: 'self', role: 'Code Reviewer' },
    state: 'SUBAGENT_STATE_ALIVE',
  });
  await tracker.syncBrain();
  assert.equal(store.list({ project_id: 'proj-1', conversation_id: 'conv-1' }).length, 2, 'must not split card before toolCallId message lands');

  // Now write exact toolCallId messages for both parallel same-named children + nested grandchild under childA.
  await writeJson(path.join(brainBaseDir, childA, '.system_generated', 'messages', 'msg-a-init.json'), {
    timestamp: '2026-11-24T16:00:01Z',
    content: 'Inspect README.md',
    sourceMetadata: { tool: { conversationId: rootId, toolCall: { id: 'call-same-1', name: 'invoke_subagent' } } },
  });
  await writeJson(path.join(brainBaseDir, rootId, '.system_generated', 'subagents', `${childB}.json`), {
    conversationId: childB,
    subagentDescriptor: { typeName: 'self', role: 'Code Reviewer' },
    state: 'SUBAGENT_STATE_ALIVE',
  });
  await writeJson(path.join(brainBaseDir, childB, '.system_generated', 'messages', 'msg-b-init.json'), {
    timestamp: '2026-11-24T16:00:02Z',
    content: 'Inspect README.md',
    sourceMetadata: { tool: { conversationId: rootId, toolCall: { id: 'call-same-2', name: 'invoke_subagent' } } },
  });
  await writeJson(path.join(brainBaseDir, childA, '.system_generated', 'subagents', `${grandchildA1}.json`), {
    conversationId: grandchildA1,
    subagentDescriptor: { typeName: 'research', role: 'Nested Helper' },
    state: 'SUBAGENT_STATE_ALIVE',
  });
  await writeJson(path.join(brainBaseDir, grandchildA1, '.system_generated', 'messages', 'msg-gc-init.json'), {
    timestamp: '2026-11-24T16:00:03Z',
    content: 'Check LICENSE',
    sourceMetadata: { tool: { conversationId: childA, toolCall: { id: 'call-gc-1', name: 'invoke_subagent' } } },
  });

  await tracker.syncBrain();

  // Exactly 3 cards: childA (merged with call-same-1), childB (merged with call-same-2), grandchildA1 (parent = childA).
  cards = store.list({ project_id: 'proj-1', conversation_id: 'conv-1' });
  assert.equal(cards.length, 3);
  const cardA = cards.find(c => c.native_id === 'call-same-1' || (c.aliases ?? []).includes(childA))!;
  const cardB = cards.find(c => c.native_id === 'call-same-2' || (c.aliases ?? []).includes(childB))!;
  const cardGc = cards.find(c => c.native_id === grandchildA1)!;
  assert.ok(cardA && cardB && cardGc);
  assert.equal(cardA.can_stop, true);
  assert.equal(cardB.can_stop, true);
  assert.equal(cardGc.parent_native_id, childA);
  assert.equal(cardA.attempt_seq, 1);

  // Child A runs an MCP tool in transcript.jsonl, reports back to parent, and goes idle.
  const transcriptA = path.join(brainBaseDir, childA, '.system_generated', 'logs', 'transcript.jsonl');
  await appendJsonl(transcriptA, {
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    model: 'gemini-3.5-flash-lite',
    created_at: new Date().toISOString(),
    tool_calls: [{ name: 'mcp_crossnode_files_read', args: { paths: '["README.md"]', toolSummary: '"Read README"' } }],
  });
  await appendJsonl(transcriptA, {
    step_index: 2,
    type: 'GENERIC',
    status: 'DONE',
    created_at: new Date().toISOString(),
    content: 'Created At: 2026-11-24\nCompleted At: 2026-11-24\nREADME content ok',
  });
  await writeJson(path.join(brainBaseDir, rootId, '.system_generated', 'messages', 'reply-from-a.json'), {
    timestamp: new Date().toISOString(),
    content: 'README verified clean.',
    sourceMetadata: { tool: { conversationId: childA, toolCall: { id: 'child-send-1', name: 'send_message' } } },
  });
  await appendJsonl(transcriptA, {
    step_index: 3,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    model: 'gemini-3.5-flash-lite',
    created_at: new Date().toISOString(),
    content: 'Done reporting to parent.',
  });

  // Grandchild gets killed via manage_subagents -> SUBAGENT_STATE_KILLED.
  await writeJson(path.join(brainBaseDir, childA, '.system_generated', 'subagents', `${grandchildA1}.json`), {
    conversationId: grandchildA1,
    subagentDescriptor: { typeName: 'research', role: 'Nested Helper' },
    state: 'SUBAGENT_STATE_KILLED',
  });

  await tracker.syncBrain();

  const detailA = store.get({ project_id: 'proj-1', subagent_id: cardA.id });
  assert.equal(detailA.status, 'completed');
  assert.equal(detailA.model, 'gemini-3.5-flash-lite');
  assert.equal(detailA.output, 'README verified clean.');
  // Verify Workbench step rendering consumes our crossnode/subagentEvent seamlessly!
  const stepsA = buildSteps('antigravity', subagentStepEvents(detailA.events), true);
  assert.equal(stepsA.length, 1);
  assert.equal(stepsA[0]!.toolName, 'files_read');
  assert.equal(stepsA[0]!.status, 'ok');

  const detailGc = store.get({ project_id: 'proj-1', subagent_id: cardGc.id });
  assert.equal(detailGc.status, 'cancelled');

  // Stop ONLY Child B via its provisional alias (call-same-2) while checking mismatch/terminal guards.
  await assert.rejects(tracker.stopSubagent('call-same-1'), { code: 'SUBAGENT_ALREADY_TERMINAL' });
  await assert.rejects(tracker.stopSubagent('call-same-2', undefined, 'wrong-attempt'), { code: 'ATTEMPT_MISMATCH' });
  await tracker.stopSubagent('call-same-2', undefined, 'call-same-2');
  assert.deepEqual(cancelledIds, [childB]);
  assert.equal(store.get({ project_id: 'proj-1', subagent_id: cardB.id }).status, 'cancelled');

  // Wake up Child A via parent send_message -> starts attempt #2 on the SAME card!
  tracker.observeParentToolUpdate('send_message', {
    sessionUpdate: 'tool_call',
    toolCallId: 'call-wake-a-2',
    name: 'send_message',
    args: { Recipient: childA, Message: 'Now inspect package.json' },
    status: 'in_progress',
  });
  let afterWake = store.get({ project_id: 'proj-1', subagent_id: cardA.id });
  assert.equal(afterWake.status, 'running');
  assert.equal(afterWake.attempt_seq, 2);
  assert.equal(afterWake.attempt_id, 'call-wake-a-2');
  assert.equal(afterWake.attempts.length, 2);

  await writeJson(path.join(brainBaseDir, childA, '.system_generated', 'messages', 'msg-a-wake2.json'), {
    timestamp: new Date().toISOString(),
    content: 'Now inspect package.json',
    sourceMetadata: { tool: { conversationId: rootId, toolCall: { id: 'call-wake-a-2', name: 'send_message' } } },
  });
  await appendJsonl(transcriptA, {
    step_index: 4,
    type: 'SYSTEM_MESSAGE',
    status: 'DONE',
    created_at: new Date().toISOString(),
    content: 'Now inspect package.json',
  });
  await appendJsonl(transcriptA, {
    step_index: 5,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: new Date().toISOString(),
    content: 'package.json verified.',
  });
  await tracker.syncBrain();
  afterWake = store.get({ project_id: 'proj-1', subagent_id: cardA.id });
  assert.equal(afterWake.status, 'completed');
  assert.equal(afterWake.attempt_seq, 2);
  assert.equal(afterWake.output, 'package.json verified.');
  assert.equal(store.list({ project_id: 'proj-1', conversation_id: 'conv-1' }).length, 3);

  // Every emitted crossnode/subagent frame satisfies the strict contract schema.
  for (const ev of events.filter(e => e.method === 'crossnode/subagent')) {
    nativeSubagentUpdateSchema.parse(ev.params);
  }
});

test('AntigravitySubagentTracker cold resume baselines history without replay and tracks resumed wake-ups', async t => {
  const brainBaseDir = await tempDir(t, 'cns-agy-resume-');
  const rootId = 'root-resume-1';
  const childId = 'child-resume-uuid';

  await writeJson(path.join(brainBaseDir, rootId, '.system_generated', 'subagents', `${childId}.json`), {
    conversationId: childId,
    subagentDescriptor: { typeName: 'self', role: 'Persistent Worker' },
    state: 'SUBAGENT_STATE_ALIVE',
  });
  await writeJson(path.join(brainBaseDir, childId, '.system_generated', 'messages', 'msg-1.json'), {
    timestamp: '2026-11-24T15:00:00Z',
    content: 'Turn 1 work',
    sourceMetadata: { tool: { conversationId: rootId, toolCall: { id: 'call-turn1', name: 'invoke_subagent' } } },
  });
  const transcriptFile = path.join(brainBaseDir, childId, '.system_generated', 'logs', 'transcript.jsonl');
  await appendJsonl(transcriptFile, {
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: '2026-11-24T15:00:01Z',
    tool_calls: [{ name: 'mcp_crossnode_files_list', args: {} }],
  });
  await appendJsonl(transcriptFile, {
    step_index: 2,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: '2026-11-24T15:00:02Z',
    content: 'Turn 1 finished',
  });

  const emitted: Array<Record<string, unknown>> = [];
  const cancelled: string[] = [];
  const tracker = new AntigravitySubagentTracker({
    brainBaseDir,
    rootSessionId: rootId,
    emit: ev => emitted.push(ev),
    sendCancelChild: id => cancelled.push(id),
    pollIntervalMs: 60_000,
  });
  t.after(() => tracker.close());

  // Seed with provisional native_id + real childId in aliases (matching Coordinator DB after provisional promotion).
  tracker.seedKnownSubagents([
    {
      native_id: 'call-turn1',
      parent_native_id: rootId,
      title: 'Persistent Worker',
      status: 'completed',
      attempt_id: 'call-turn1',
      attempt_seq: 1,
      aliases: [childId],
    },
  ]);
  await tracker.baselineBrain();
  assert.equal(emitted.length, 0, 'baselineBrain must not replay historical subagent events');
  assert.equal(tracker.isKnownChildSession(childId), true);

  tracker.beginTurn();
  await tracker.syncBrain();
  assert.equal(emitted.length, 0, 'idle resumed child must stay silent until woken');

  // Turn 2 wakes the resumed child via send_message!
  tracker.observeParentToolUpdate('send_message', {
    sessionUpdate: 'tool_call',
    toolCallId: 'call-turn2-wake',
    name: 'send_message',
    args: { Recipient: childId, Message: 'Continue on Turn 2' },
    status: 'in_progress',
  });
  assert.equal(emitted.length, 1);
  const wakeParams = emitted[0]!.params as Record<string, unknown>;
  assert.equal(wakeParams.native_id, childId);
  assert.ok(Array.isArray(wakeParams.aliases) && wakeParams.aliases.includes('call-turn1'));
  assert.equal(wakeParams.attempt_seq, 2);
  assert.equal(wakeParams.status, 'running');
  assert.equal(wakeParams.can_stop, true);

  // Per-child stop works on the resumed child too!
  await tracker.stopSubagent('call-turn1', undefined, 'call-turn2-wake');
  assert.deepEqual(cancelled, [childId]);
});

test('createAntigravityRuntime supports forward ACP subagent_update, child session routing, child permission gating, per-child cancel, and foreign isolation', async t => {
  const dir = await tempDir(t, 'cns-agy-rt-sub-');
  const script = path.join(dir, 'fake-agy.mjs');
  const wireLog = path.join(dir, 'wire.jsonl');
  await fs.writeFile(
    script,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const rootId = 'root-acp-1', childId = 'child-acp-1', scenario = process.env.SCENARIO;
const send = f => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...f }) + '\\n');
let promptId = null;
const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  const f = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(wireLog)}, JSON.stringify(f) + '\\n');
  if (f.method === 'initialize') {
    send({ id: f.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.15' }, agentCapabilities: { loadSession: true } } });
    return;
  }
  if (f.method === 'session/new') {
    send({ id: f.id, result: {
      sessionId: rootId,
      modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
      configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'model-a' }] }],
    } });
    return;
  }
  if (f.method === 'session/prompt') {
    promptId = f.id;
    if (scenario === 'foreign') {
      send({ method: 'session/update', params: { sessionId: 'unknown-foreign', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'leak' } } } });
      return;
    }
    send({ method: 'session/update', params: { sessionId: rootId, update: { sessionUpdate: 'tool_call', toolCallId: 'call-inv-1', name: 'invoke_subagent', args: { TypeName: 'self', Role: 'ACP Child', Prompt: 'Do work' }, status: 'in_progress' } } });
    send({ method: 'session/update', params: { sessionId: rootId, update: { sessionUpdate: 'subagent_update', subagentSessionId: childId, toolCallId: 'call-inv-1', role: 'ACP Child', status: 'running' } } });
    send({ method: 'session/update', params: { sessionId: childId, update: { sessionUpdate: 'tool_call', toolCallId: 'child-tc-1', name: 'mcp_crossnode_files_read', args: { paths: ['a.ts'] }, status: 'in_progress' } } });
    send({ id: 'perm-bridge', method: 'session/request_permission', params: { sessionId: childId, toolCall: { toolCallId: 'child-tc-1', name: 'mcp_crossnode_files_read', kind: 'other' }, options: [{ optionId: 'allow-1', kind: 'allow_once' }, { optionId: 'reject-1', kind: 'reject_once' }] } });
    send({ id: 'perm-native', method: 'session/request_permission', params: { sessionId: childId, toolCall: { toolCallId: 'child-tc-2', name: 'read_file', kind: 'read' }, options: [{ optionId: 'allow-2', kind: 'allow_once' }, { optionId: 'reject-2', kind: 'reject_once' }] } });
    return;
  }
  if (f.method === 'session/cancel' && f.params?.sessionId === childId && promptId !== null) {
    // Only child was cancelled; parent turn completes cleanly!
    const id = promptId; promptId = null;
    send({ id, result: { stopReason: 'end_turn' } });
  }
});
`,
    'utf8',
  );

  const geminiDir = path.join(dir, '.gemini');
  const runtime = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: dir,
    env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:1', SCENARIO: 'child-acp' },
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    mcpServers: [{ name: 'crossnode', command: process.execPath, args: [], env: [] }],
  });
  let foreignRuntime: Awaited<ReturnType<typeof createAntigravityRuntime>> | undefined;
  try {
    const events: Array<Record<string, unknown>> = [];
    const turnPromise = runtime.prompt({
      prompt: 'Run a subagent',
      signal: new AbortController().signal,
      emit: ev => events.push(ev),
    });

    // Wait until child update arrives, then cancel ONLY the child!
    for (let i = 0; i < 100 && !events.some(e => e.method === 'crossnode/subagentEvent'); i++) {
      await delay(20);
    }
    assert.ok(events.some(e => e.method === 'crossnode/subagentEvent'), 'expected routed child session/update');
    await runtime.stopSubagent('child-acp-1');

    const result = await turnPromise;
    assert.equal(result.status, 'completed', 'cancelling only child must let parent turn finish');

    const wire = (await fs.readFile(wireLog, 'utf8'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, any>);
    const cancels = wire.filter(f => f.method === 'session/cancel');
    assert.deepEqual(cancels.map(c => c.params.sessionId), ['child-acp-1']);
    assert.equal(wire.find(f => f.id === 'perm-bridge')?.result?.outcome?.optionId, 'allow-1');
    assert.equal(wire.find(f => f.id === 'perm-native')?.result?.outcome?.optionId, 'reject-2');

    // Verify capability table reflects per_task_stop: true for antigravity.
    assert.equal(providerCapabilities('antigravity').subagents.per_task_stop, true);

    // Unknown foreign session/update STILL fails closed with NATIVE_SESSION_MISMATCH!
    foreignRuntime = await createAntigravityRuntime({
      executable: process.execPath,
      executableArgs: [script],
      cwd: dir,
      env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:1', SCENARIO: 'foreign' },
      nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    });
    await assert.rejects(
      foreignRuntime.prompt({ prompt: 'test', signal: new AbortController().signal, emit: () => {} }),
      { code: 'NATIVE_SESSION_MISMATCH' },
    );
  } finally {
    await foreignRuntime?.close();
    await runtime.close();
  }
});

test('AntigravitySubagentTracker settles unconfirmed regular subagent honestly as unknown when parent ends without child completion', async t => {
  const brainBaseDir = await tempDir(t, 'cns-agy-unconfirmed-');
  const events: Array<Record<string, unknown>> = [];
  const tracker = new AntigravitySubagentTracker({
    brainBaseDir,
    rootSessionId: 'root-u',
    emit: ev => events.push(ev),
    sendCancelChild: () => {},
    pollIntervalMs: 60_000,
  });
  t.after(() => tracker.close());

  tracker.beginTurn();
  tracker.observeParentToolUpdate('invoke_subagent', {
    sessionUpdate: 'tool_call',
    toolCallId: 'call-unconfirmed',
    name: 'invoke_subagent',
    args: { TypeName: 'self', Role: 'Silent Worker', Prompt: 'Background check' },
    status: 'in_progress',
  });
  tracker.observeParentToolUpdate('invoke_subagent', {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-unconfirmed',
    name: 'invoke_subagent',
    status: 'completed',
  });
  await tracker.settleTurn('completed');

  const last = events.filter(e => e.method === 'crossnode/subagent').at(-1)?.params as Record<string, unknown>;
  assert.equal(last.status, 'unknown');
  assert.equal(last.observation_reason, 'SUBAGENT_RESULT_UNCONFIRMED');
});

test('AntigravitySubagentTracker ignores agy messages/read.json so attempt_seq stays 1 and output is never wiped', async t => {
  const brainBaseDir = await tempDir(t, 'cns-agy-readjson-');
  const rootId = 'root-readjson';
  const childId = 'child-readjson';
  const { db, store, feed } = createProjectionDb();
  t.after(() => db.close());

  const tracker = new AntigravitySubagentTracker({
    brainBaseDir,
    rootSessionId: rootId,
    emit: ev => feed('sess-1', ev),
    sendCancelChild: () => {},
    pollIntervalMs: 60_000,
  });
  t.after(() => tracker.close());

  tracker.beginTurn();
  tracker.observeParentToolUpdate('invoke_subagent', {
    sessionUpdate: 'tool_call',
    toolCallId: 'call-read-1',
    name: 'invoke_subagent',
    args: { TypeName: 'self', Role: 'Demo Checker', Prompt: 'Check files' },
    status: 'in_progress',
  });

  // Write BOTH read.json AND the real message before the first brain sync (regression: read.json used to sort first!).
  await writeJson(path.join(brainBaseDir, rootId, '.system_generated', 'subagents', `${childId}.json`), {
    conversationId: childId,
    subagentDescriptor: { typeName: 'self', role: 'Demo Checker' },
    state: 'SUBAGENT_STATE_ALIVE',
  });
  await writeJson(path.join(brainBaseDir, childId, '.system_generated', 'messages', 'read.json'), {
    'msg-real-1': true,
  });
  await writeJson(path.join(brainBaseDir, childId, '.system_generated', 'messages', 'msg-real-1.json'), {
    id: 'msg-real-1',
    sender: rootId,
    recipient: childId,
    timestamp: '2026-11-24T17:23:41Z',
    content: 'Check files',
    sourceMetadata: { tool: { conversationId: rootId, toolCall: { id: 'call-read-1', name: 'invoke_subagent' } } },
  });
  await writeJson(path.join(brainBaseDir, rootId, '.system_generated', 'messages', 'read.json'), {
    'reply-1': true,
  });
  await tracker.syncBrain();

  // Child completes and sends reply; another read.json update lands right after.
  await writeJson(path.join(brainBaseDir, rootId, '.system_generated', 'messages', 'reply-1.json'), {
    id: 'reply-1',
    sender: childId,
    recipient: rootId,
    timestamp: '2026-11-24T17:23:45Z',
    content: 'All checks passed.',
    sourceMetadata: { tool: { conversationId: childId, toolCall: { id: 'send-1', name: 'send_message' } } },
  });
  await appendJsonl(path.join(brainBaseDir, childId, '.system_generated', 'logs', 'transcript.jsonl'), {
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    model: 'gemini-3.5-flash',
    created_at: new Date().toISOString(),
    content: 'Done.',
  });
  await writeJson(path.join(brainBaseDir, childId, '.system_generated', 'messages', 'read.json'), {
    'msg-real-1': true,
  });
  await tracker.syncBrain();

  const cards = store.list({ project_id: 'proj-1', conversation_id: 'conv-1' });
  assert.equal(cards.length, 1);
  const detail = store.get({ project_id: 'proj-1', subagent_id: cards[0]!.id });
  assert.equal(detail.attempt_seq, 1, 'messages/read.json must never bump attempt_seq to 2');
  assert.equal(detail.attempts.length, 1);
  assert.equal(detail.status, 'completed');
  assert.equal(detail.output, 'All checks passed.');
  assert.ok(detail.aliases?.includes(childId) || detail.native_id === childId);
});

test('createAntigravityRuntime keeps turn open for active async subagents after parent end_turn, supports cancel and bounded timeout', async t => {
  const dir = await tempDir(t, 'cns-agy-wait-sub-');
  const script = path.join(dir, 'fake-agy-early-end.mjs');
  const wireLog = path.join(dir, 'wire.jsonl');
  const geminiDir = path.join(dir, '.gemini');
  const brainBase = path.join(geminiDir, 'crossnode', 'brain');
  const rootId = 'root-early-end';
  const childId = 'child-early-end';

  await fs.writeFile(
    script,
    `import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
const rootId = ${JSON.stringify(rootId)};
const childId = ${JSON.stringify(childId)};
const brainBase = ${JSON.stringify(brainBase)};
const mode = process.env.WAIT_MODE || 'finish';
const send = f => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...f }) + '\\n');
const writeJ = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); };
const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  const f = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(wireLog)}, JSON.stringify(f) + '\\n');
  if (f.method === 'initialize') {
    send({ id: f.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.14' }, agentCapabilities: { loadSession: true } } });
    return;
  }
  if (f.method === 'session/new') {
    send({ id: f.id, result: {
      sessionId: rootId,
      modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
      configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'model-a' }] }],
    } });
    return;
  }
  if (f.method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: rootId, update: { sessionUpdate: 'tool_call', toolCallId: 'call-early-1', name: 'invoke_subagent', args: { TypeName: 'self', Role: 'Async Worker', Prompt: 'Inspect' }, status: 'in_progress' } } });
    writeJ(path.join(brainBase, rootId, '.system_generated', 'subagents', childId + '.json'), {
      conversationId: childId,
      subagentDescriptor: { typeName: 'self', role: 'Async Worker' },
      state: 'SUBAGENT_STATE_ALIVE',
    });
    writeJ(path.join(brainBase, childId, '.system_generated', 'messages', 'init.json'), {
      id: 'init',
      sender: rootId,
      timestamp: new Date().toISOString(),
      content: 'Inspect',
      sourceMetadata: { tool: { conversationId: rootId, toolCall: { id: 'call-early-1', name: 'invoke_subagent' } } },
    });
    // Parent immediately returns end_turn while child is still working!
    send({ id: f.id, result: { stopReason: 'end_turn' } });
    if (mode === 'finish') {
      setTimeout(() => {
        writeJ(path.join(brainBase, rootId, '.system_generated', 'messages', 'reply.json'), {
          id: 'reply',
          sender: childId,
          timestamp: new Date().toISOString(),
          content: 'Finished asynchronously after end_turn!',
          sourceMetadata: { tool: { conversationId: childId, toolCall: { id: 'send-1', name: 'send_message' } } },
        });
        const logPath = path.join(brainBase, childId, '.system_generated', 'logs', 'transcript.jsonl');
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date().toISOString(), content: 'Done.' }) + '\\n');
      }, 250);
    }
  }
});
`,
    'utf8',
  );

  // Case 1: Child finishes asynchronously after parent end_turn -> turn waits and settles child completed!
  const rt1 = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: dir,
    env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:1', WAIT_MODE: 'finish' },
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    subagentWaitTimeoutMs: 5000,
  });
  try {
    const events: Array<Record<string, any>> = [];
    const res = await rt1.prompt({ prompt: 'go', signal: new AbortController().signal, emit: ev => events.push(ev) });
    assert.equal(res.status, 'completed');
    assert.equal(res.reusable, true);
    const awaitIdx = events.findIndex(e => e.method === 'crossnode/antigravity' && e.params?.event === 'awaiting_subagents');
    const doneIdx = events.findIndex(e => e.method === 'crossnode/subagent' && e.params?.status === 'completed');
    const turnEndIdx = events.findIndex(e => e.method === 'crossnode/antigravity' && e.params?.event === 'turn_finished');
    assert.ok(awaitIdx >= 0, 'expected awaiting_subagents lifecycle event');
    assert.ok(doneIdx > awaitIdx && doneIdx < turnEndIdx, 'child must complete before turn_finished');
    assert.equal(events[doneIdx]!.params.output, 'Finished asynchronously after end_turn!');
    assert.equal(events[doneIdx]!.params.attempt_seq, 1);
  } finally {
    await rt1.close();
  }

  // Clean brain for Case 2: interruptCurrent() while awaiting_subagents cancels running child cleanly!
  await fs.rm(brainBase, { recursive: true, force: true });
  await fs.rm(wireLog, { force: true });
  const rt2 = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: dir,
    env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:1', WAIT_MODE: 'hang' },
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    subagentWaitTimeoutMs: 5000,
  });
  try {
    const events: Array<Record<string, any>> = [];
    const turn = rt2.prompt({ prompt: 'go', signal: new AbortController().signal, emit: ev => events.push(ev) });
    for (let i = 0; i < 100 && !events.some(e => e.params?.event === 'awaiting_subagents'); i++) await delay(20);
    const stop = await rt2.interruptCurrent();
    assert.equal(stop.status, 'stopped');
    assert.equal(stop.reusable, true);
    assert.equal((await turn).status, 'completed');
    const wire = (await fs.readFile(wireLog, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(wire.filter(f => f.method === 'session/cancel').map(f => f.params.sessionId), [childId]);
    assert.equal(events.filter(e => e.method === 'crossnode/subagent').at(-1)?.params?.status, 'cancelled');
  } finally {
    await rt2.close();
  }

  // Clean brain for Case 3: bounded subagentWaitTimeoutMs settles honestly as unknown + SUBAGENT_WAIT_TIMEOUT!
  await fs.rm(brainBase, { recursive: true, force: true });
  const rt3 = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: dir,
    env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:1', WAIT_MODE: 'hang' },
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    subagentWaitTimeoutMs: 80,
  });
  try {
    const events: Array<Record<string, any>> = [];
    assert.equal((await rt3.prompt({ prompt: 'go', signal: new AbortController().signal, emit: ev => events.push(ev) })).status, 'completed');
    const last = events.filter(e => e.method === 'crossnode/subagent').at(-1)?.params;
    assert.equal(last?.status, 'unknown');
    assert.equal(last?.observation_reason, 'SUBAGENT_WAIT_TIMEOUT');
  } finally {
    await rt3.close();
  }
});

test('Antigravity 3-tier subagent policy enforces live hook guardrails, splits slash commands cleanly, and keeps resident worker hash invariant', async t => {
  const cwd = await tempDir(t, 'cns-agy-subpolicy-');
  const { hookScript, policyFile } = await prepareAntigravityCrossnodeHook(cwd, ['crossnode'], {
    subagentPolicy: 'balanced',
  });
  const callHook = (name: string, args: Record<string, unknown> = {}) => {
    const res = spawnSync(process.execPath, [hookScript], {
      input: JSON.stringify({ conversationId: 'root', toolCall: { name, args } }),
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout.trim()) as { decision: string; reason?: string };
  };

  // 1. Default balanced: allows `self` and `image-generator`, hard-blocks MCP-less built-ins (`research`, `/boost` `DeepInvestigator` & `DeepCoder`).
  assert.equal(callHook('invoke_subagent', { TypeName: 'self', Role: 'Scout' }).decision, 'allow');
  assert.equal(callHook('invoke_subagent', { TypeName: 'image-generator', Prompt: 'draw' }).decision, 'allow');
  for (const blockedType of ['research', 'DeepInvestigator', 'deepinvestigator', 'DeepCoder', 'deepcoder']) {
    const denied = callHook('invoke_subagent', { TypeName: blockedType, Role: 'Worker' });
    assert.equal(denied.decision, 'deny', `${blockedType} must be denied`);
    assert.match(denied.reason ?? '', /TypeName="self"/);
    assert.match(denied.reason ?? '', /Crossnode MCP tools/);
  }

  // 2. Hot-switch to `off` without rewriting hook script: hard-denies `self`, still allows `image-generator`.
  await writeAntigravitySubagentPolicy(cwd, 'off');
  assert.equal(JSON.parse(await fs.readFile(policyFile, 'utf8')).policy, 'off');
  assert.equal(callHook('invoke_subagent', { TypeName: 'self', Role: 'Scout' }).decision, 'deny');
  assert.equal(callHook('invoke_subagent', { TypeName: 'image-generator', Prompt: 'draw' }).decision, 'allow');

  // 3. Hot-switch to `aggressive`: re-allows `self`, still blocks MCP-less built-ins (`research`, `DeepInvestigator`, `DeepCoder`).
  await writeAntigravitySubagentPolicy(cwd, 'aggressive');
  assert.equal(callHook('invoke_subagent', { TypeName: 'self', Role: 'Parallel Worker' }).decision, 'allow');
  assert.equal(callHook('invoke_subagent', { TypeName: 'research', Role: 'Reader' }).decision, 'deny');
  assert.equal(callHook('invoke_subagent', { TypeName: 'DeepInvestigator', Role: 'Investigator' }).decision, 'deny');
  assert.equal(callHook('invoke_subagent', { TypeName: 'DeepCoder', Role: 'Coder' }).decision, 'deny');

  // 4. Tail policy context matches each tier, puts user-explicit precedence above defaults,
  //    omits unenforced max_parallel caps, and splits cleanly for ACP slash commands.
  const offCtx = antigravitySubagentPolicyContext('off');
  const balCtx = antigravitySubagentPolicyContext('balanced');
  const aggCtx = antigravitySubagentPolicyContext('aggressive');
  assert.match(offCtx, /"mode":"off"/);
  assert.match(balCtx, /"mode":"balanced"/);
  assert.match(aggCtx, /"mode":"aggressive"/);
  assert.doesNotMatch(offCtx, /max_parallel/);
  assert.doesNotMatch(balCtx, /max_parallel/);
  assert.doesNotMatch(aggCtx, /max_parallel/);
  assert.match(offCtx, /Hard constraint/i);
  assert.match(offCtx, /batching all independent/i);
  assert.match(balCtx, /User-explicit instructions .* take precedence/i);
  assert.match(aggCtx, /User-explicit instructions .* take precedence/i);
  assert.match(balCtx, /DeepInvestigator.*DeepCoder/);
  assert.match(aggCtx, /DeepInvestigator.*DeepCoder/);
  assert.match(aggCtx, /on the very first action/i);
  assert.match(aggCtx, /batch all independent Crossnode MCP tool calls in parallel/i);
  const split = splitAntigravitySlashPrompt('/grill-me refine plan' + aggCtx);
  assert.equal(split.length, 2);
  assert.equal(split[0]!.text, '/grill-me refine plan');
  assert.match(split[1]!.text, /^\[Crossnode subagent policy\]/);

  // 5. Profile schema accepts subagent_policy across all providers; Antigravity live hashes stay invariant across all 3 tiers!
  assert.equal(
    agentProfileSchema.parse({ id: 'c1', name: 'Claude', node_id: 'local', provider: 'claude', subagent_policy: 'aggressive' }).subagent_policy,
    'aggressive',
  );
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  t.after(() => { nodes.close(); db.close(); });
  const baseProfile = {
    id: 'agy-1',
    name: 'Antigravity',
    node_id: 'local',
    provider: 'antigravity' as const,
    executable: process.execPath,
  };
  const meta = {
    revision: 1,
    created_at: '2026-11-25T00:00:00Z',
    updated_at: '2026-11-25T00:00:00Z',
    archived_at: null,
  };
  const snapOff = previewAgentProfile({ ...agentProfileSchema.parse({ ...baseProfile, subagent_policy: 'off' }), ...meta }, nodes);
  const snapAgg = previewAgentProfile({ ...agentProfileSchema.parse({ ...baseProfile, subagent_policy: 'aggressive' }), ...meta }, nodes);
  assert.equal(antigravityLiveRuntimeHash(snapOff), antigravityLiveRuntimeHash(snapAgg), 'switching subagent_policy must not replace resident worker');

  const stampOff = await runtimeConfigurationSnapshot({ provider: 'antigravity', executable: process.execPath, runtime: snapOff.runtime });
  const stampAgg = await runtimeConfigurationSnapshot({ provider: 'antigravity', executable: process.execPath, runtime: snapAgg.runtime });
  assert.notEqual(stampOff.stamp, stampAgg.stamp, 'full stamp detects policy change to trigger live configureTurn');
  assert.equal(stampOff.inferenceInvariantStamp, stampAgg.inferenceInvariantStamp, 'inferenceInvariantStamp stays identical for in-place reconfigure');
});

test('Antigravity runtime records effective subagentPolicy and parallel batch metrics on turn_started/turn_finished across live configureTurn', async t => {
  const dir = await tempDir(t, 'crossnode-agy-turn-metrics-');
  const fakeAgy = path.join(dir, 'fake-agy.mjs');
  const geminiDir = path.join(dir, 'gemini');
  const cwd = path.join(dir, 'run');
  await fs.mkdir(cwd, { recursive: true });
  await fs.writeFile(
    fakeAgy,
    `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
let turn = 0;
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.14' } } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-metrics', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] }, configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }] }] } });
  } else if (msg.method === 'session/prompt') {
    turn++;
    const update = payload => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-metrics', update: payload } });
    if (turn === 1) {
      // 3 overlapping tool calls in one wave (2 MCP + 1 non-image invoke_subagent) + 1 image-generator ignored in invokeSubagentCalls
      update({ sessionUpdate: 'tool_call', toolCallId: 'tc-1', name: 'mcp_crossnode_files_read', status: 'in_progress' });
      update({ sessionUpdate: 'tool_call', toolCallId: 'tc-2', name: 'mcp_crossnode_files_search', status: 'in_progress' });
      update({ sessionUpdate: 'tool_call', toolCallId: 'tc-3', name: 'invoke_subagent', args: { TypeName: 'self', Role: 'Scout' }, status: 'in_progress' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-2', status: 'completed' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-3', status: 'completed' });
      update({ sessionUpdate: 'tool_call', toolCallId: 'tc-img', name: 'invoke_subagent', args: { TypeName: 'image-generator', Prompt: 'cat' }, status: 'completed' });
    } else {
      update({ sessionUpdate: 'tool_call', toolCallId: 'tc-4', name: 'mcp_crossnode_files_read', status: 'in_progress' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-4', status: 'completed' });
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`,
    'utf8',
  );

  const runtime = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [fakeAgy],
    cwd,
    env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:1' },
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    subagentPolicy: 'aggressive',
    imageWaitTimeoutMs: 50,
    subagentWaitTimeoutMs: 50,
  });
  try {
    const turn1Events: Array<Record<string, unknown>> = [];
    await runtime.prompt({
      prompt: 'first turn',
      signal: new AbortController().signal,
      emit: e => turn1Events.push(e),
    });
    const started1 = turn1Events.find(e => e.method === 'crossnode/antigravity' && (e.params as Record<string, unknown>)?.event === 'turn_started')?.params as Record<string, unknown>;
    const finished1 = turn1Events.find(e => e.method === 'crossnode/antigravity' && (e.params as Record<string, unknown>)?.event === 'turn_finished')?.params as Record<string, unknown>;
    assert.equal(started1?.subagentPolicy, 'aggressive');
    assert.equal(finished1?.subagentPolicy, 'aggressive');
    const m1 = finished1?.metrics as Record<string, number>;
    assert.equal(m1.toolCalls, 4);
    assert.equal(m1.invokeSubagentCalls, 1, 'image-generator must not be counted in general invokeSubagentCalls');
    assert.equal(m1.maxToolBatch, 3);
    assert.equal(typeof m1.durationMs, 'number');

    // Hot-switch policy to off and verify turn 2 reports effective policy = off
    assert.equal(await runtime.configureTurn({ subagentPolicy: 'off' }, new AbortController().signal), true);
    const turn2Events: Array<Record<string, unknown>> = [];
    await runtime.prompt({
      prompt: 'second turn',
      signal: new AbortController().signal,
      emit: e => turn2Events.push(e),
    });
    const finished2 = turn2Events.find(e => e.method === 'crossnode/antigravity' && (e.params as Record<string, unknown>)?.event === 'turn_finished')?.params as Record<string, unknown>;
    assert.equal(finished2?.subagentPolicy, 'off');
    const m2 = finished2?.metrics as Record<string, number>;
    assert.equal(m2.toolCalls, 1);
    assert.equal(m2.invokeSubagentCalls, 0);
    assert.equal(m2.maxToolBatch, 1);
  } finally {
    await runtime.close();
  }
});

test('Antigravity web_search hot-switches live via policy file, fails closed when corrupt, emits accurate redirect when off, and keeps resident worker hash invariant', async t => {
  const cwd = await tempDir(t, 'cns-agy-websearch-');
  const { hookScript, webSearchPolicyFile } = await prepareAntigravityCrossnodeHook(cwd, ['crossnode'], {
    webSearch: 'disabled',
  });
  const callHook = (name: string, args: Record<string, unknown> = {}) => {
    const res = spawnSync(process.execPath, [hookScript], {
      input: JSON.stringify({ conversationId: 'root', toolCall: { name, args } }),
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout.trim()) as { decision: string; reason?: string };
  };

  // 1. Default disabled: denies search_web with helpful redirect (not generic local-tools denial).
  const initialDenied = callHook('search_web', { query: 'Crossnode' });
  assert.equal(initialDenied.decision, 'deny');
  assert.match(initialDenied.reason ?? '', /browser_open/);
  assert.match(initialDenied.reason ?? '', /native web search/i);
  assert.doesNotMatch(initialDenied.reason ?? '', /^Native local tools are disabled/);

  // 2. Hot-switch to live without rewriting hook script: allows search_web immediately.
  await writeAntigravityWebSearchPolicy(cwd, 'live');
  assert.equal(JSON.parse(await fs.readFile(webSearchPolicyFile, 'utf8')).webSearch, 'live');
  assert.equal(callHook('search_web', { query: 'Crossnode' }).decision, 'allow');

  // 3. Hot-switch back to disabled: denies search_web immediately.
  await writeAntigravityWebSearchPolicy(cwd, 'disabled');
  assert.equal(callHook('search_web', { query: 'Crossnode' }).decision, 'deny');

  // 4. Corrupt policy file fails closed to disabled.
  await fs.writeFile(webSearchPolicyFile, '{not valid json', 'utf8');
  assert.equal(callHook('search_web', { query: 'Crossnode' }).decision, 'deny');

  // 5. Resident live runtime hash & config stamp:
  //    Antigravity stays invariant across web_search toggle (zero-restart configureTurn);
  //    Claude and Codex change hash/invariant so resident worker cleanly replaces & resumes.
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  t.after(() => { nodes.close(); db.close(); });
  const meta = {
    revision: 1,
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    archived_at: null,
  };
  const agyOff = previewAgentProfile(
    { ...agentProfileSchema.parse({ id: 'agy-ws', name: 'Antigravity', node_id: 'local', provider: 'antigravity', executable: process.execPath, web_search: 'disabled' }), ...meta },
    nodes,
  );
  const agyLive = previewAgentProfile(
    { ...agentProfileSchema.parse({ id: 'agy-ws', name: 'Antigravity', node_id: 'local', provider: 'antigravity', executable: process.execPath, web_search: 'live' }), ...meta },
    nodes,
  );
  assert.notEqual(agyOff.runtime_hash, agyLive.runtime_hash);
  assert.equal(antigravityLiveRuntimeHash(agyOff), antigravityLiveRuntimeHash(agyLive));

  const claudeOff = previewAgentProfile(
    { ...agentProfileSchema.parse({ id: 'cl-ws', name: 'Claude', node_id: 'local', provider: 'claude', executable: process.execPath, web_search: 'disabled' }), ...meta },
    nodes,
  );
  const claudeLive = previewAgentProfile(
    { ...agentProfileSchema.parse({ id: 'cl-ws', name: 'Claude', node_id: 'local', provider: 'claude', executable: process.execPath, web_search: 'live' }), ...meta },
    nodes,
  );
  assert.notEqual(claudeLiveRuntimeHash(claudeOff), claudeLiveRuntimeHash(claudeLive));

  const codexOff = previewAgentProfile(
    { ...agentProfileSchema.parse({ id: 'cx-ws', name: 'Codex', node_id: 'local', provider: 'codex', executable: process.execPath, web_search: 'disabled' }), ...meta },
    nodes,
  );
  const codexLive = previewAgentProfile(
    { ...agentProfileSchema.parse({ id: 'cx-ws', name: 'Codex', node_id: 'local', provider: 'codex', executable: process.execPath, web_search: 'live' }), ...meta },
    nodes,
  );
  assert.notEqual(codexLiveRuntimeHash(codexOff), codexLiveRuntimeHash(codexLive));

  const agyStampOff = await runtimeConfigurationSnapshot({
    provider: 'antigravity',
    executable: process.execPath,
    executable_args: [],
    runtime: { ...agyOff.runtime, web_search: 'disabled' },
  });
  const agyStampLive = await runtimeConfigurationSnapshot({
    provider: 'antigravity',
    executable: process.execPath,
    executable_args: [],
    runtime: { ...agyLive.runtime, web_search: 'live' },
  });
  assert.notEqual(agyStampOff.stamp, agyStampLive.stamp);
  assert.equal(agyStampOff.inferenceInvariantStamp, agyStampLive.inferenceInvariantStamp);

  const claudeStampOff = await runtimeConfigurationSnapshot({
    provider: 'claude',
    executable: process.execPath,
    executable_args: [],
    runtime: { ...claudeOff.runtime, web_search: 'disabled' },
  });
  const claudeStampLive = await runtimeConfigurationSnapshot({
    provider: 'claude',
    executable: process.execPath,
    executable_args: [],
    runtime: { ...claudeLive.runtime, web_search: 'live' },
  });
  assert.notEqual(claudeStampOff.inferenceInvariantStamp, claudeStampLive.inferenceInvariantStamp);
});
