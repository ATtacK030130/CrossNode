import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { SwarmStore, SWARM_COORDINATOR_NAME, type SwarmHostPermissionMode } from '../packages/swarm/src/index.ts';
import { SwarmService } from '../packages/coordinator/src/swarm-service.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { previewAgentProfile, withSwarmControls } from '../packages/coordinator/src/agent-runtime.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';

const profile: any = {
  ...agentProfileSchema.parse({ id: 'profile', name: 'isolated', provider: 'claude', node_id: 'server',
    executable: '/usr/bin/claude', model: 'profile-model', reasoning_effort: 'low' }),
  revision: 1, created_at: 'now', updated_at: 'now', archived_at: null,
};
const node = { remote_platform: 'linux', remote_root: '/owned', username: 'root', execution_user: 'dev' };
const nodes: any = { live: new Map([['server', {}]]), config: () => node };
const history = { source: 'previous', native: 'native-original', directory: '/owned/runtime' };

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:'), store = new SwarmStore(db);
  const created: any[] = [];
  let permission: SwarmHostPermissionMode = 'full_access';
  const chat: any = { id: 'chat', project_id: 'project', agent_profile_id: 'profile', turn_count: 2,
    last_session_id: 'previous', active_session_id: null, archived: false, deleted: false, forked: false,
    // The toolbar's own native controls differ from what a Swarm turn launches with.
    settings: { native_controls: { provider: 'claude', permission_mode: 'bypassPermissions', output_style: 'Explanatory' } },
    runtime_options: { model: 'chat-model', reasoning_effort: 'high', subagent_policy: 'off' } };
  const { swarm } = store.createSwarm({ swarm_id: 'swarm', project_id: 'project', host_conversation_id: 'chat',
    title: 'Isolated', goal: 'Isolated', initial_prompt: 'Start', permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true, max_active_workers: 2, idempotency_key: 'create', authorized_slots: [],
    coordinator: { agent_profile_id: 'profile', provider: 'claude', node_id: 'server', model: 'chat-model',
      reasoning_effort: 'high', checkout_id: 'primary' } });
  const service = new SwarmService(db, store, {
    host: () => ({ config: { workspace: { id: 'project' }, grants: [] }, store: { revoke() {} } }) as any,
    profiles: { get: () => profile } as any,
    sessions: { create: (input: any) => { created.push(input); throw new Error('captured'); } } as any,
    resolveHostConversation: () => ({ agent_profile_id: 'profile', checkout_id: 'primary', permission_mode: permission }) as any,
    resolveHostConversationContext: () => ({ last_session_id: 'previous', runtime_options: chat.runtime_options }),
    issueGrant: async () => ({ id: 'grant' }),
  });
  t.after(async () => { await service.close(); db.close(); });
  return { store, service, created, chat, swarmId: swarm.id, setPermission: (mode: SwarmHostPermissionMode) => { permission = mode; } };
}

for (const mode of ['full_access', 'read_only'] as const)
  test('the prepared Swarm main-chat launch equals the dispatched one under ' + mode, async (t) => {
    const f = fixture(t);
    f.setPermission(mode);
    const launch = f.service.mainChatLaunch('chat')!;
    await f.service.dispatchMemberTurn(f.swarmId, SWARM_COORDINATOR_NAME);
    assert.ok(f.created.length > 0);
    const sent = f.created[0];
    assert.deepEqual(launch.swarm_controls, sent.swarm_controls);
    assert.deepEqual(launch.native_controls, sent.native_controls);
    assert.deepEqual(launch.runtime_options, sent.runtime_options);
    assert.equal(launch.native_controls === undefined, mode === 'read_only');
  });

test('a paused Swarm and an ordinary chat launch as ordinary sends', (t) => {
  const f = fixture(t);
  assert.equal(f.service.mainChatLaunch('another-chat'), null);
  f.store.pauseSwarm(f.swarmId);
  assert.equal(f.service.mainChatLaunch('chat'), null);
});

test('opening a Swarm main chat prepares a worker that its next message can claim', async (t) => {
  const f = fixture(t);
  const pool = new ConversationRuntimes(nodes), internals = pool as any;
  t.after(() => pool.close());
  pool.onDurableTurnRegistered = (_record, cursor) => cursor;
  pool.onDurableFrame = (_id, _cursor, apply) => apply();
  internals.bundles = { identity: async () => 'bundle' };
  const starts: any[] = [];
  internals.start = async (entry: any) => {
    starts.push(entry);
    internals.receiver(entry)('stdout', Buffer.from(JSON.stringify({ type: 'crossnode.runtime.ready',
      protocol_version: 3, control_lease: entry.lease, claude_prewarm: true }) + '\n'));
    return { close: async () => {} };
  };
  const requested: any[] = [], reasons: string[] = [];
  let miss: string | undefined, valid!: () => boolean;
  const backend: any = { closing: false, pendingPrewarmOpens: new Map(), nodes, swarmService: f.service,
    recordClaudePrewarm: (event: any) => reasons.push(event.reason), prewarmRuntime() {},
    agentProfiles: { get: () => profile }, conversations: { get: () => f.chat },
    open: async () => ({ closed: false, config: { state_dir: '/unused', workspace: { id: 'project' } }, shutdownHooks: new Set() }),
    sessions: { prepareHistoryDirectory: async () => true,
      claudeHistoryTarget: (_chat: string, _project: string, snapshot: any) => { requested.push(snapshot); return miss ? { miss } : history; },
      conversationRuntimes: { hasAliveResident: () => false,
        prepareFreshConversation: (input: any) => { valid = input.valid; return pool.prepareFreshConversation(input); } } } };
  const open = () => (Backend.prototype as any).prepareFreshClaudeConversation.call(backend, f.chat, 'selected');

  await open();
  assert.equal(starts.length, 1);
  assert.equal(starts[0].directory, history.directory);
  assert.equal(starts[0].prewarm.input.runtime.swarm.role, 'coordinator');

  // Reproduce what Sessions.create binds for the real send.
  await f.service.dispatchMemberTurn(f.swarmId, SWARM_COORDINATOR_NAME);
  const sent = f.created[0];
  const bound = withSwarmControls(previewAgentProfile({ ...profile, model: sent.runtime_options.model,
    reasoning_effort: sent.runtime_options.reasoning_effort, subagent_policy: sent.runtime_options.subagent_policy }, nodes),
    sent.swarm_controls);
  assert.equal(requested[0].runtime_hash, bound.runtime_hash);
  assert.equal(pool.freshConversationDirectory('chat', bound, sent.native_controls, 'resume', history, 'turn'), history.directory);

  // Only the model and effort can switch on the prepared process.
  const chosen = f.chat.runtime_options;
  f.chat.runtime_options = { ...chosen, model: 'other-model', reasoning_effort: 'low' };
  assert.equal(valid(), true);
  f.chat.runtime_options = { ...chosen, web_search: 'live' };
  assert.equal(valid(), false);
  f.chat.runtime_options = chosen;

  // Ending the Swarm changes how the next message launches, so the spare no longer applies.
  assert.equal(valid(), true);
  f.store.pauseSwarm(f.swarmId);
  assert.equal(valid(), false);
  await open();
  assert.equal(requested[1].runtime.swarm, undefined);

  miss = 'history_after_compact';
  await open();
  assert.equal(reasons.at(-1), 'history_after_compact');
});
