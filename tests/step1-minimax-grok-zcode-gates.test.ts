import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMinimaxPermissionGate } from '../packages/agent-host/src/minimax-runtime.ts';
import { evaluateGrokPermissionGate } from '../packages/agent-host/src/grok-runtime.ts';
import {
  computeToolDenylist,
  evaluateZcodePermissionGate,
} from '../packages/agent-host/src/zcode-runtime.ts';
import { evaluatePiPermissionGate } from '../packages/agent-host/src/pi-runtime.ts';
import {
  SUBAGENT_POLICY_OFF_DENY_REASON,
  providerSubagentPolicyContext,
} from '../packages/agent-host/src/subagent-policy.ts';
import {
  NATIVE_SUBAGENT_WAIT_LINE,
  SWARM_UNATTENDED_DENY_MESSAGE,
  grokSwarmPolicyContext,
  type SwarmRuntimeControls,
} from '../packages/agent-host/src/swarm-controls.ts';
import {
  buildEmbeddedRedirectReasonMap,
  claudeCrossnodeToolCheatSheet,
  formatNativeToolRedirectMessage,
  lookupNativeToolRedirect,
} from '../packages/agent-host/src/native-tool-redirects.ts';

const WORKER_SWARM: SwarmRuntimeControls = {
  role: 'worker',
  depth: 1,
  unattended: true,
  worktree_jailed_writes: false,
};

const WORKER_SWARM_DEPTH2: SwarmRuntimeControls = {
  role: 'worker',
  depth: 2,
  unattended: true,
  worktree_jailed_writes: true,
};

const COORDINATOR_SWARM: SwarmRuntimeControls = {
  role: 'coordinator',
  depth: 0,
  unattended: false,
  worktree_jailed_writes: false,
};

type GateEvaluator = (input: {
  toolName: string | null | undefined;
  isBridge: boolean;
  activePermission: string;
  subagentPolicy?: 'off' | 'balanced' | 'aggressive' | null;
  swarm?: SwarmRuntimeControls;
}) =>
  | { action: 'allow'; reason: 'CROSSNODE_BRIDGE' | 'CHECKLIST_TOOL' | 'FULL_ACCESS' }
  | {
      action: 'deny';
      reason:
        | 'READ_ONLY'
        | 'SWARM_NATIVE_ORCHESTRATION_DENIED'
        | 'SUBAGENT_POLICY_OFF'
        | 'SWARM_UNATTENDED';
      message: string;
    }
  | { action: 'delegate' };

const GATE_PROVIDERS: ReadonlyArray<{
  name: string;
  bridgeTool: string;
  evaluate: GateEvaluator;
}> = [
  {
    name: 'MiniMax',
    bridgeTool: 'mcp__crossnode__files_read',
    evaluate: evaluateMinimaxPermissionGate,
  },
  {
    name: 'Grok',
    bridgeTool: 'crossnode__files_read',
    evaluate: evaluateGrokPermissionGate,
  },
  {
    name: 'ZCode',
    bridgeTool: 'mcp__crossnode__files_read',
    evaluate: evaluateZcodePermissionGate,
  },
  {
    name: 'Pi',
    bridgeTool: 'mcp__crossnode__files_read',
    evaluate: evaluatePiPermissionGate,
  },
];

for (const provider of GATE_PROVIDERS) {
  test(`${provider.name} permission gate enforces 7-step priority order consistently`, () => {
    // 1. Crossnode bridge MCP tools are always allowed (even under read_only + unattended + subagent off)
    assert.deepEqual(
      provider.evaluate({
        toolName: provider.bridgeTool,
        isBridge: true,
        activePermission: 'read_only',
        subagentPolicy: 'off',
        swarm: WORKER_SWARM,
      }),
      { action: 'allow', reason: 'CROSSNODE_BRIDGE' },
    );

    // 2. read_only & crossnode_read_only deny native tools with actionable MCP redirect hints
    for (const mode of ['read_only', 'crossnode_read_only']) {
      const bashDeny = provider.evaluate({
        toolName: 'bash',
        isBridge: false,
        activePermission: mode,
      });
      assert.equal(bashDeny.action, 'deny');
      if (bashDeny.action === 'deny') {
        assert.equal(bashDeny.reason, 'READ_ONLY');
        assert.match(bashDeny.message, /commands_exec/);
      }

      const editDeny = provider.evaluate({
        toolName: 'Edit',
        isBridge: false,
        activePermission: mode,
      });
      assert.equal(editDeny.action, 'deny');
      if (editDeny.action === 'deny') {
        assert.equal(editDeny.reason, 'READ_ONLY');
        assert.match(editDeny.message, /changes_apply/);
      }
    }

    for (const toolName of ['Read /docs/workflow.md', 'Read schedule.txt', 'Read /tmp/worktree/file.ts']) {
      const result = provider.evaluate({
        toolName, isBridge: false, activePermission: 'full_access', swarm: WORKER_SWARM,
      });
      assert.notEqual(result.action, 'deny', provider.name + ': ' + toolName);
    }

    // 3. Swarm mode denies native orchestration / worktree / schedule tools even under full_access
    for (const tool of [
      'swarm',
      'EnterWorktree',
      'exit_worktree',
      'schedule',
      'CronCreate',
      'run_workflow',
      'workflow.run',
      'cron.create daily',
      'native/workflow/run',
      'EnterWorktree example',
      'SendMessage',
      'TeamCreate',
      'define_subagent',
      'manage_subagents',
    ]) {
      for (const swarm of [COORDINATOR_SWARM, WORKER_SWARM]) {
        const res = provider.evaluate({
          toolName: tool,
          isBridge: false,
          activePermission: 'full_access',
          subagentPolicy: 'aggressive',
          swarm,
        });
        assert.equal(res.action, 'deny', `${provider.name} must deny ${tool} in Swarm mode`);
        if (res.action === 'deny') {
          assert.equal(res.reason, 'SWARM_NATIVE_ORCHESTRATION_DENIED');
          assert.ok(res.message.length > 0);
        }
      }
    }

    // 3b. Unattended Swarm workers deny interactive prompt tools even under full_access
    for (const promptTool of ['questionnaire', 'ask_user', 'AskUserQuestion', 'EnterPlanMode']) {
      const workerPrompt = provider.evaluate({
        toolName: promptTool,
        isBridge: false,
        activePermission: 'full_access',
        swarm: WORKER_SWARM,
      });
      assert.equal(workerPrompt.action, 'deny');
      if (workerPrompt.action === 'deny') {
        assert.equal(workerPrompt.reason, 'SWARM_NATIVE_ORCHESTRATION_DENIED');
        assert.equal(workerPrompt.message, SWARM_UNATTENDED_DENY_MESSAGE);
      }

      // Interactive coordinator (unattended: false) is not blocked from asking the user
      const coordPrompt = provider.evaluate({
        toolName: promptTool,
        isBridge: false,
        activePermission: 'auto',
        swarm: COORDINATOR_SWARM,
      });
      assert.deepEqual(coordPrompt, { action: 'delegate' });
    }

    // 4a. subagentPolicy === 'off' denies native subagent tools even under full_access
    for (const subagentTool of ['Agent', 'subagent', 'subagent_fork', 'Task', 'spawn_agent', 'spawn_subagent', 'invoke_subagent']) {
      const offRes = provider.evaluate({
        toolName: subagentTool,
        isBridge: false,
        activePermission: 'full_access',
        subagentPolicy: 'off',
      });
      assert.deepEqual(offRes, {
        action: 'deny',
        reason: 'SUBAGENT_POLICY_OFF',
        message: SUBAGENT_POLICY_OFF_DENY_REASON,
      });
    }

    // 4b. Swarm worker follows user's subagentPolicy: balanced/aggressive allow under full_access,
    // off denies with SUBAGENT_POLICY_OFF, and read_only still denies all native tools (including subagents).
    for (const policy of ['balanced', 'aggressive', undefined] as const) {
      const workerSubagent = provider.evaluate({
        toolName: 'subagent',
        isBridge: false,
        activePermission: 'full_access',
        subagentPolicy: policy,
        swarm: WORKER_SWARM,
      });
      assert.deepEqual(workerSubagent, { action: 'allow', reason: 'FULL_ACCESS' });
    }
    const workerSubagentOff = provider.evaluate({
      toolName: 'subagent',
      isBridge: false,
      activePermission: 'full_access',
      subagentPolicy: 'off',
      swarm: WORKER_SWARM,
    });
    assert.deepEqual(workerSubagentOff, {
      action: 'deny',
      reason: 'SUBAGENT_POLICY_OFF',
      message: SUBAGENT_POLICY_OFF_DENY_REASON,
    });
    const workerReadOnlySubagent = provider.evaluate({
      toolName: 'subagent',
      isBridge: false,
      activePermission: 'read_only',
      subagentPolicy: 'balanced',
      swarm: WORKER_SWARM,
    });
    assert.equal(workerReadOnlySubagent.action, 'deny');
    if (workerReadOnlySubagent.action === 'deny') {
      assert.equal(workerReadOnlySubagent.reason, 'READ_ONLY');
    }

    // 5. CRITICAL FIX: full_access + swarm.unattended ALLOWS normal non-orchestration tools
    for (const normalTool of ['bash', 'shell', 'Edit', 'read_file', 'grep']) {
      assert.deepEqual(
        provider.evaluate({
          toolName: normalTool,
          isBridge: false,
          activePermission: 'full_access',
          subagentPolicy: 'balanced',
          swarm: WORKER_SWARM,
        }),
        { action: 'allow', reason: 'FULL_ACCESS' },
      );
    }

    // 6. ask / auto / default + swarm.unattended FAILS CLOSED with SWARM_UNATTENDED + MCP redirect hint
    for (const perm of ['ask', 'auto', 'default']) {
      const res = provider.evaluate({
        toolName: 'bash',
        isBridge: false,
        activePermission: perm,
        swarm: WORKER_SWARM,
      });
      assert.equal(res.action, 'deny');
      if (res.action === 'deny') {
        assert.equal(res.reason, 'SWARM_UNATTENDED');
        assert.match(res.message, /commands_exec/);
      }

      // Unknown native tool falls back cleanly to SWARM_UNATTENDED_DENY_MESSAGE
      const unknownRes = provider.evaluate({
        toolName: 'custom_internal_tool_xyz',
        isBridge: false,
        activePermission: perm,
        swarm: WORKER_SWARM,
      });
      assert.deepEqual(unknownRes, {
        action: 'deny',
        reason: 'SWARM_UNATTENDED',
        message: SWARM_UNATTENDED_DENY_MESSAGE,
      });
    }

    // 7. Non-Swarm ask / auto / default delegates to normal nativeApproval flow
    for (const perm of ['ask', 'auto', 'default']) {
      assert.deepEqual(
        provider.evaluate({
          toolName: 'bash',
          isBridge: false,
          activePermission: perm,
          subagentPolicy: 'balanced',
        }),
        { action: 'delegate' },
      );
    }
  });
}

test('Grok compact mode and ZCode disableTools deny non-bridge native tools with READ_ONLY', () => {
  const grokCompact = evaluateGrokPermissionGate({
    toolName: 'shell',
    isBridge: false,
    activePermission: 'full_access',
    isCompact: true,
  });
  assert.equal(grokCompact.action, 'deny');
  if (grokCompact.action === 'deny') {
    assert.equal(grokCompact.reason, 'READ_ONLY');
    assert.match(grokCompact.message, /commands_exec/);
  }

  const zcodeDisabled = evaluateZcodePermissionGate({
    toolName: 'Write',
    isBridge: false,
    activePermission: 'full_access',
    disableTools: true,
  });
  assert.equal(zcodeDisabled.action, 'deny');
  if (zcodeDisabled.action === 'deny') {
    assert.equal(zcodeDisabled.reason, 'READ_ONLY');
    assert.match(zcodeDisabled.message, /changes_apply/);
  }
});

test('ZCode computeToolDenylist preserves read_only baseline and extends for subagentPolicy=off and Swarm', () => {
  assert.deepEqual(computeToolDenylist('read_only', false), [
    'Bash',
    'Edit',
    'Write',
    'MultiEdit',
    'NotebookEdit',
  ]);
  assert.equal(computeToolDenylist('full_access', false), undefined);

  const subagentOff = computeToolDenylist('full_access', false, { subagentPolicy: 'off' }) ?? [];
  assert.ok(subagentOff.includes('Agent'));
  assert.ok(subagentOff.includes('Task'));
  assert.ok(subagentOff.includes('subagent'));
  assert.ok(!subagentOff.includes('Bash'));

  const swarmCoord = computeToolDenylist('full_access', false, {
    subagentPolicy: 'balanced',
    swarm: COORDINATOR_SWARM,
  }) ?? [];
  assert.ok(swarmCoord.includes('EnterWorktree'));
  assert.ok(swarmCoord.includes('CronCreate'));
  assert.ok(swarmCoord.includes('Swarm'));
  assert.ok(!swarmCoord.includes('AskUserQuestion'));
  assert.ok(!swarmCoord.includes('Agent'));

  const swarmWorker = computeToolDenylist('full_access', false, {
    subagentPolicy: 'balanced',
    swarm: WORKER_SWARM_DEPTH2,
  }) ?? [];
  assert.ok(swarmWorker.includes('Bash'), 'worktree_jailed_writes must block native write/shell tools');
  assert.ok(swarmWorker.includes('EnterWorktree'));
  assert.ok(swarmWorker.includes('AskUserQuestion'));
  assert.ok(!swarmWorker.includes('Agent'), 'balanced policy permits native subagent tools for worker');
  assert.ok(!swarmWorker.includes('subagent'));

  const swarmWorkerOff = computeToolDenylist('full_access', false, {
    subagentPolicy: 'off',
    swarm: WORKER_SWARM_DEPTH2,
  }) ?? [];
  assert.ok(swarmWorkerOff.includes('Agent'), 'off policy must block native subagent tools for worker');
  assert.ok(swarmWorkerOff.includes('subagent'));
});

test('providerSubagentPolicyContext routes grok in Swarm mode to grokSwarmPolicyContext without MiniMax copy', () => {
  const grokWorkerDepth1 = providerSubagentPolicyContext('grok', 'balanced', WORKER_SWARM);
  assert.equal(grokWorkerDepth1, grokSwarmPolicyContext(WORKER_SWARM, 'balanced'));
  assert.match(grokWorkerDepth1, /"native_subagent_policy":"balanced"/);
  assert.match(grokWorkerDepth1, /You may use native Grok subagents/);
  assert.doesNotMatch(grokWorkerDepth1, /MiniMax/i);
  assert.doesNotMatch(grokWorkerDepth1, /ZCode/i);
  assert.match(grokWorkerDepth1, /Unattended Swarm mode is active/);

  const grokWorkerOff = providerSubagentPolicyContext('grok', 'off', WORKER_SWARM);
  assert.match(grokWorkerOff, /"native_subagent_policy":"off"/);
  assert.match(grokWorkerOff, /Native Grok subagents are disabled/);

  const grokWorkerDepth2 = providerSubagentPolicyContext('grok', 'aggressive', WORKER_SWARM_DEPTH2);
  assert.match(grokWorkerDepth2, /"native_subagent_policy":"aggressive"/);
  assert.match(grokWorkerDepth2, /You may use native Grok subagents/);
  assert.match(grokWorkerDepth2, /isolated worktree/);
  assert.doesNotMatch(grokWorkerDepth2, /MiniMax/i);

  const grokCoord = providerSubagentPolicyContext('grok', 'aggressive', COORDINATOR_SWARM);
  assert.match(grokCoord, /"native_subagent_policy":"aggressive"/);
  assert.match(grokCoord, /swarm_spawn/);
  assert.doesNotMatch(grokCoord, /MiniMax/i);

  // Verify minimax, zcode, and pi still route to their own provider wording
  const minimaxWorker = providerSubagentPolicyContext('minimax', 'balanced', WORKER_SWARM);
  assert.match(minimaxWorker, /You may use native MiniMax subagents/);
  const zcodeWorker = providerSubagentPolicyContext('zcode', 'balanced', WORKER_SWARM);
  assert.match(zcodeWorker, /You may use native ZCode subagents/);
  const piWorker = providerSubagentPolicyContext('pi', 'balanced', WORKER_SWARM);
  assert.match(piWorker, /Pi has no native subagents in Crossnode/);
  assert.doesNotMatch(piWorker, /You may use native/);
  assert.doesNotMatch(piWorker, /MiniMax|ZCode|Grok/i);
});

test('Agents that can run subagents in the background are told to collect results before the turn ends', () => {
  for (const swarm of [undefined, WORKER_SWARM, COORDINATOR_SWARM]) {
    for (const provider of ['minimax', 'zcode', 'grok'] as const) {
      for (const policy of ['balanced', 'aggressive'] as const) {
        assert.ok(providerSubagentPolicyContext(provider, policy, swarm).includes(NATIVE_SUBAGENT_WAIT_LINE), provider);
      }
      assert.ok(!providerSubagentPolicyContext(provider, 'off', swarm).includes(NATIVE_SUBAGENT_WAIT_LINE), provider);
    }
    assert.ok(!providerSubagentPolicyContext('pi', 'balanced', swarm).includes(NATIVE_SUBAGENT_WAIT_LINE));
  }
});

test('native-tool-redirects lookup, formatting, embedded map, and Claude cheat sheet contracts', () => {
  // Normalization: MultiEdit, multi_edit, multi-edit all resolve identically
  const m1 = lookupNativeToolRedirect('MultiEdit');
  const m2 = lookupNativeToolRedirect('multi_edit');
  const m3 = lookupNativeToolRedirect('multi-edit');
  assert.ok(m1 && m2 && m3);
  assert.deepEqual(m1.mcpTools, ['changes_apply']);
  assert.deepEqual(m2.mcpTools, m1.mcpTools);
  assert.deepEqual(m3.mcpTools, m1.mcpTools);

  // MCP-qualified names never redirect
  assert.equal(lookupNativeToolRedirect('mcp__crossnode__files_read'), null);

  // Core aliases resolve accurately
  assert.deepEqual(lookupNativeToolRedirect('apply_patch')?.mcpTools, ['changes_apply']);
  assert.deepEqual(lookupNativeToolRedirect('Bash')?.mcpTools, ['commands_exec']);
  assert.deepEqual(lookupNativeToolRedirect('read_file')?.mcpTools, ['files_read']);
  assert.deepEqual(lookupNativeToolRedirect('Grep')?.mcpTools, ['files_search']);
  assert.deepEqual(lookupNativeToolRedirect('Glob')?.mcpTools, ['files_list']);
  assert.deepEqual(lookupNativeToolRedirect('enter_worktree')?.mcpTools, ['swarm_spawn']);

  // formatNativeToolRedirectMessage returns redirect for known tools and fallback for unknown tools
  const formatted = formatNativeToolRedirectMessage('Bash', 'fallback');
  assert.match(formatted, /commands_exec/);
  assert.match(formatted, /wait_ms/);
  assert.equal(formatNativeToolRedirectMessage('completely_unknown_tool_abc', 'custom fallback'), 'custom fallback');

  // buildEmbeddedRedirectReasonMap emits both normalized and legacy snake_case keys
  const embedded = buildEmbeddedRedirectReasonMap();
  assert.ok(embedded.multiedit && embedded.multi_edit);
  assert.ok(embedded.applypatch && embedded.apply_patch);
  assert.match(embedded.bash ?? '', /commands_exec/);

  // claudeCrossnodeToolCheatSheet accuracy checks: wait_ms <= 30000, context_lines 0-5, no swarm_schedule
  for (const mode of ['restricted', 'worktree_jailed'] as const) {
    const sheet = claudeCrossnodeToolCheatSheet(mode);
    assert.match(sheet, /wait_ms\s*(?:≤|<=)\s*30000/);
    assert.match(sheet, /context_lines 0-5/);
    assert.doesNotMatch(sheet, /swarm_schedule/);
  }
});
