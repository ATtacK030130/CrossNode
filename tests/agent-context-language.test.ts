import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { contextPolicy, replyLanguagePolicy, executionPermissionPolicy } from '../packages/contracts/src/context-policy.ts';
import { turnPermissionContext } from '../packages/contracts/src/permissions.ts';
import { toolNames } from '../packages/contracts/src/index.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import { prepareDshProfile } from '../packages/agent-host/src/dsh.ts';
import { TeamStore } from '../packages/teams/src/store.ts';

const owner = { type: 'owner' } as const;

test('shared English language policy reaches generated Claude and DSH prompts without forcing English replies', async (t) => {
  assert.doesNotMatch(contextPolicy, /\p{Script=Han}/u);
  assert.match(contextPolicy, /language of the user's latest conversational message/);
  assert.match(contextPolicy, /unless the user has explicitly requested another language/);
  assert.match(contextPolicy, /skill text, project files and internal notices do not set the reply language/);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-language-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-language-'));
    await fs.rm(root, { recursive: true });
  });
  const mcpConfig = path.join(root, 'mcp.json');
  await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: { crossnode: {
    command: process.execPath, args: ['fixture-bridge.mjs'],
    env: { CROSSNODE_BRIDGE_CONFIG: path.join(root, 'bridge.json') },
  } } }));
  const bridgeConfig = path.join(root, 'bridge.json');
  await fs.writeFile(bridgeConfig, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: path.join(root, 'not-read.token') }));
  const client = new Client({ name: 'crossnode-language-test', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../packages/mcp-bridge/src/main.ts', import.meta.url))],
    env: { CROSSNODE_BRIDGE_CONFIG: bridgeConfig }, stderr: 'pipe' });
  transport.stderr?.on('data', () => {});
  try {
    await client.connect(transport);
    assert.equal(
      client.getInstructions(),
      replyLanguagePolicy +
        ' Crossnode tools act on the execution node (call workspace_info for project_name, workspace_root, permission_mode, and node_command); use images_read, video_frames, and documents_read for execution-node media and documents.',
    );
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((tool) => tool.name).sort(),
      toolNames.filter(name => !['agent_native_approval', 'agent_user_input', 'agent_user_input_cancel'].includes(name)).sort());
    for (const tool of tools.tools) {
      assert.equal(typeof tool.description, 'string', tool.name);
      assert.doesNotMatch(tool.description!, /\p{Script=Han}/u, tool.name);
    }
    assert.match(client.getInstructions()!, /Crossnode tools act on the execution node/);
    assert.match(client.getInstructions()!, /images_read, video_frames, and documents_read/);
    assert.match(tools.tools.find(tool=>tool.name==='workspace_info')!.description!, /project_name, workspace_root, checkout, permission_mode, and node_command/);
    assert.match(tools.tools.find(tool=>tool.name==='operations_get')!.description!, /compact operation receipt for this session or authorized branch history/);
    assert.match(tools.tools.find(tool=>tool.name==='events_list')!.description!, /Read this session's operation events using an increasing cursor/);
  } finally { await client.close(); }
  const claude = claudeLaunchSpec({ mcpConfig }).args;
  const prompt = claude[claude.indexOf('--append-system-prompt') + 1];
  assert.ok(prompt.includes(contextPolicy));
  assert.doesNotMatch(prompt, /\p{Script=Han}/u);
  const profile = await prepareDshProfile({ cwd: root, mcpConfig, dsh: {
    home: path.join(root, 'dsh'), profile: 'crossnode', provider: 'deepseek-official', patches: [],
  } });
  try {
    const rows = JSON.parse(await fs.readFile(path.join(profile.home, 'profiles', profile.profile, 'cordis.patch.yml'), 'utf8'))[0].insert;
    const system = rows.find((row: { id: string }) => row.id === 'system-prompt');
    assert.ok(system.config.personaPrefix.includes(contextPolicy));
    assert.doesNotMatch(system.config.personaPrefix, /\p{Script=Han}/u);
    assert.doesNotMatch(system.config.personaPrefix, /Stop and report unknown or partial results/);
    assert.match(system.config.personaPrefix, /Call workspace_info at turn start/);
  } finally { await profile.release(); }
});

test('current-turn permission guidance distinguishes executable and read-only turns without command presets', () => {
  const full = turnPermissionContext({ permission_mode: 'full_access', modes: ['read','edit','execute'], approval_tools: [] });
  assert.match(full, /"command_execution_available":true/);
  assert.match(full, /"command_requires_approval":false/);
  assert.match(full, /Execute task commands directly via commands_exec without asking for chat approval/);
  assert.match(full, /missing command profiles do not restrict commands_exec/);
  const ask = turnPermissionContext({ permission_mode: 'ask', modes: ['read','edit','execute'], approval_tools: [] });
  assert.match(ask, /"command_execution_available":true/);
  assert.match(ask, /"command_requires_approval":false/);
  assert.match(ask, /Execute task commands directly via commands_exec without asking for chat approval/);
  const read = turnPermissionContext({ permission_mode: 'read_only', modes: ['read'], approval_tools: [] });
  assert.match(read, /"command_execution_available":false/);
  assert.match(read, /Read-only turn; call workspace_info for current capabilities/);
  assert.doesNotMatch(read, /Execute task commands directly via commands_exec/);
  assert.ok(contextPolicy.includes(executionPermissionPolicy));
});

function team(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db);
  store.create({ id: 'team', project_id: 'project', task_id: 'task', name: 'Team', goal: 'Fixture',
    supervisor_member_id: 'lead', members: ['lead', 'worker'].map((id) => ({
      id, agent_profile_id: id, expected_profile_revision: 1, role: 'builder',
      scope: { modes: ['read', 'edit', 'execute'], command_profiles: ['test'] },
    })), limits: { max_jobs: 20, max_supervisor_rounds: 5, max_concurrent: 2 } });
  store.start('team', 1);
  const rev = () => store.get('team').revision;
  store.enqueue('team', rev(), { id: 'work', member_id: 'worker', title: 'Work', prompt: 'Work',
    access: 'read', kind: 'work' }, owner, 'enqueue');
  store.claim('team', 'work', 'session');
  store.bindSession('work', 'session', 'grant');
  const actor = { type: 'agent', member_id: 'worker', job_id: 'work', supervisor_term: 1 } as const;
  return { store, rev, actor };
}

test('team intervention notices use English while preserving owner text, confirmation notes and report summaries', (t) => {
  const { store, rev, actor } = team(t);
  const text = '请保留这段用户原文';
  const entry = store.interject('team', rev(), { id: 'append', member_id: 'worker', job_id: 'work',
    text, mode: 'append' }, owner, 'append');
  assert.equal(store.messages('team').at(-1)!.text,
    'The user sent additional information to worker. Message: ' + text);
  assert.equal(store.messages('team').find((message) => message.source === 'owner')!.text, text);
  const note = '用户说明保持原样';
  store.confirmInterjection('team', rev(), { interjection_id: entry.id, status: 'confirmed', note }, actor, 'confirm');
  assert.equal(store.messages('team').at(-1)!.text,
    'Member worker responded to the user intervention: confirmed; ' + note);
  const summary = '已按照用户补充完成';
  store.report('team', rev(), { id: 'report', job_id: 'work', interjection_id: entry.id, summary }, actor, 'report');
  assert.equal(store.messages('team').at(-1)!.text,
    'Member worker reported the user intervention outcome: ' + summary);
});

test('team interruption and approval continuation notices use English without changing the requested operation', (t) => {
  const { store, rev } = team(t);
  store.interject('team', rev(), { id: 'interrupt', member_id: 'worker', job_id: 'work',
    text: 'Stop now', mode: 'interrupt' }, owner, 'interrupt');
  assert.equal(store.messages('team').at(-1)!.text,
    'The user requested an interruption of worker; the execution node must confirm that work has stopped. Message: Stop now');
  assert.equal(store.getJob('work').cancel_requested, true);

  const second = team(t);
  second.store.finishJob('work', 'succeeded');
  const continuation = second.store.resumeApprovedJob('work', [{ operation_id: 'op-one',
    approval_state: 'approved', operation_status: 'succeeded' }]);
  assert.ok(continuation);
  assert.equal(second.store.messages('team').at(-1)!.text,
    'The approval decisions have been processed. Continuing work for worker. Operations: op-one succeeded');
  assert.equal(second.store.approvalContinuation(continuation.id)!.receipts[0].operation_id, 'op-one');
});
