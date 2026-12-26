import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveSwarmMemberAccessScope } from '../packages/swarm/src/contracts.ts';
import { dispatchManagementProcedure } from '../packages/coordinator/src/backend-dispatch.ts';
import { CodexGoalExecution } from '../packages/agent-host/src/codex-goal.ts';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import type { CodexNativeGoalResult, CodexNativeGoalState } from '../packages/contracts/src/codex-native-goal.ts';

test('#48 deriveSwarmMemberAccessScope reflects host full_access, worker jail fail-closed, and coordinator host policy', () => {
  // Default / omitted host mode stays fail-closed (project-jailed) for workers.
  assert.deepEqual(
    deriveSwarmMemberAccessScope({ role: 'worker', permission: 'workspace_full' }),
    {
      filesystem_scope: 'project',
      write_access: true,
      command_execution: true,
      external_dirs: 'denied',
      task_browser: 'unavailable',
      task_browser_reason: 'swarm_worker_isolated',
    },
  );
  // ask/auto host mode lets workspace_full workers read external dirs while denying external writes.
  assert.deepEqual(
    deriveSwarmMemberAccessScope(
      { role: 'worker', permission: 'workspace_full' },
      { hostPermissionMode: 'auto' },
    ),
    {
      filesystem_scope: 'execution_node',
      write_access: true,
      command_execution: true,
      external_dirs: 'read_only',
      task_browser: 'unavailable',
      task_browser_reason: 'swarm_worker_isolated',
    },
  );
  // Explicit allow_external_read opt-in on a read_only worker exposes read-only external access when host allows it.
  assert.deepEqual(
    deriveSwarmMemberAccessScope(
      { role: 'worker', permission: 'read_only', allow_external_read: true },
      { hostPermissionMode: 'full_access' },
    ),
    {
      filesystem_scope: 'execution_node',
      write_access: false,
      command_execution: false,
      external_dirs: 'read_only',
      task_browser: 'unavailable',
      task_browser_reason: 'swarm_worker_isolated',
    },
  );
  // workspace_full worker under full_access host matches host filesystem/external-dir policy, still isolated from task browser.
  assert.deepEqual(
    deriveSwarmMemberAccessScope(
      { role: 'worker', permission: 'workspace_full' },
      { hostPermissionMode: 'full_access' },
    ),
    {
      filesystem_scope: 'execution_node',
      write_access: true,
      command_execution: true,
      external_dirs: 'host_policy',
      task_browser: 'unavailable',
      task_browser_reason: 'swarm_worker_isolated',
    },
  );
  // read_only worker stays project-jailed even when host is full_access.
  assert.deepEqual(
    deriveSwarmMemberAccessScope(
      { role: 'worker', permission: 'read_only' },
      { hostPermissionMode: 'full_access' },
    ),
    {
      filesystem_scope: 'project',
      write_access: false,
      command_execution: false,
      external_dirs: 'denied',
      task_browser: 'unavailable',
      task_browser_reason: 'swarm_worker_isolated',
    },
  );
  assert.deepEqual(
    deriveSwarmMemberAccessScope({ role: 'coordinator', permission: 'workspace_full' }),
    {
      filesystem_scope: 'execution_node',
      write_access: true,
      command_execution: true,
      external_dirs: 'host_policy',
      task_browser: 'host_policy',
      task_browser_reason: null,
    },
  );
  assert.deepEqual(
    deriveSwarmMemberAccessScope({ role: 'coordinator', permission: 'read_only' }),
    {
      filesystem_scope: 'project',
      write_access: false,
      command_execution: false,
      external_dirs: 'denied',
      task_browser: 'host_policy',
      task_browser_reason: 'read_only',
    },
  );
});

test('#47 rejected resend leaves the goal alone; accepted owner actions identify the pause request', async () => {
  const reasons: string[] = [];
  const backend = {
    conversationForksInFlight: new Set(['conversation']), conversationPermissionChanges: new Set(),
    conversationGoals: { pauseForUser: (_id: string, reason: string) => reasons.push(reason) },
    conversations: { selectBranch() {}, rewind() {}, resend() {}, cancel() {} },
    refreshOwnerConversationConfiguration() {}, cancelUnpublishedSends() {},
    swarmService: { cancelActiveMembersForConversation() {} },
  };
  const invoke = (method: Parameters<typeof dispatchManagementProcedure>[1]) =>
    dispatchManagementProcedure(backend as never, method, { conversation_id: 'conversation' });
  await assert.rejects(invoke('conversations.resend'), { code: 'BUSY' });
  assert.deepEqual(reasons, []);
  backend.conversationForksInFlight.clear();
  await invoke('conversations.branch.select');
  await invoke('conversations.rewind');
  await invoke('conversations.resend');
  await invoke('conversations.cancel');
  assert.deepEqual(reasons, ['branch_switched', 'conversation_rewound', 'turn_resent', 'user_stopped_turn']);
});

test('#47 normalizeCodexEvent surfaces resume_guard and fork_guard audit events', () => {
  assert.deepEqual(
    normalizeCodexEvent({
      method: 'crossnode/nativeGoalGuard',
      params: {
        provider: 'codex',
        native_session_id: 'thr_1',
        pause_origin: 'resume_guard',
        previous_status: 'active',
        resulting_status: 'paused',
      },
    }),
    {
      kind: 'native.event',
      native_type: 'crossnode/nativeGoalGuard',
      native_session_id: 'thr_1',
      pause_origin: 'resume_guard',
    },
  );
  assert.deepEqual(
    normalizeCodexEvent({
      method: 'crossnode/nativeGoalGuard',
      params: {
        provider: 'codex',
        native_session_id: 'thr_2',
        pause_origin: 'fork_guard',
        previous_status: 'active',
        resulting_status: 'paused',
      },
    }),
    {
      kind: 'native.event',
      native_type: 'crossnode/nativeGoalGuard',
      native_session_id: 'thr_2',
      pause_origin: 'fork_guard',
    },
  );
});

test('#47 CodexGoalExecution records distinct pause_origin for turn_error, runtime_shutdown, and user_pause', async () => {
  const mkGoal = (status: 'active' | 'paused') => ({
    threadId: 'thr_goal',
    createdAt: 1000,
    updatedAt: 1001,
    objective: 'finish work',
    status,
    tokensUsed: 10,
    timeUsedSeconds: 1,
  });

  // 1. turn_error auto-pause
  {
    const states: CodexNativeGoalState[] = [];
    let finished: CodexNativeGoalResult | null = null;
    const exec = new CodexGoalExecution({
      id: 'goal_1',
      objective: 'finish work',
      session: 'thr_goal',
      rpc: async (method) => {
        if (method === 'thread/goal/set') return { goal: mkGoal(states.length ? 'paused' : 'active') };
        throw new Error('unexpected rpc ' + method);
      },
      state: (s) => states.push(s),
      quiescent: () => true,
      interrupt: async () => {},
      finish: async (r) => { finished = r; },
    });
    await exec.begin(false);
    exec.started('turn_1');
    await exec.completed({ params: { turn: { id: 'turn_1', status: 'failed', error: { message: 'boom' } } } });
    assert.equal(states.at(-1)?.pause_origin, 'turn_error');
    assert.equal((finished as CodexNativeGoalResult | null)?.pause_origin, 'turn_error');
  }

  // 2. runtime_shutdown auto-pause
  {
    const states: CodexNativeGoalState[] = [];
    const exec = new CodexGoalExecution({
      id: 'goal_2',
      objective: 'finish work',
      session: 'thr_goal',
      rpc: async () => ({ goal: mkGoal(states.length ? 'paused' : 'active') }),
      state: (s) => states.push(s),
      quiescent: () => true,
      interrupt: async () => {},
      finish: async () => {},
    });
    await exec.begin(false);
    await exec.pauseBeforeClose('runtime_shutdown');
    assert.equal(states.at(-1)?.pause_origin, 'runtime_shutdown');
  }

  // 3. user_pause via control
  {
    const states: CodexNativeGoalState[] = [];
    let finished: CodexNativeGoalResult | null = null;
    const exec = new CodexGoalExecution({
      id: 'goal_3',
      objective: 'finish work',
      session: 'thr_goal',
      rpc: async () => ({ goal: mkGoal(states.length ? 'paused' : 'active') }),
      state: (s) => states.push(s),
      quiescent: () => true,
      interrupt: async () => {},
      finish: async (r) => { finished = r; },
    });
    await exec.begin(false);
    await exec.control('pause', undefined, false);
    assert.equal(states.at(-1)?.pause_origin, 'user_pause');
    assert.equal((finished as CodexNativeGoalResult | null)?.pause_origin, 'user_pause');
  }
});
