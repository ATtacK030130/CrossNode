import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { runtimeConfigurationSnapshot } from '../packages/agent-host/src/runtime-config-stamp.ts';
import {
  SUBAGENT_POLICY_OFF_DENY_REASON,
  providerSubagentPolicyContext,
} from '../packages/agent-host/src/subagent-policy.ts';
import { createClaudeRuntime, type ClaudeRuntimeTransport } from '../packages/agent-host/src/claude-runtime.ts';
import { dshGuardSourceForMode } from '../packages/agent-host/src/dsh.ts';
import { dshControlsPluginSource } from '../packages/agent-host/src/dsh-session-controls.ts';

test('profile schema accepts subagent_policy for all 4 providers', () => {
  for (const provider of ['claude', 'codex', 'antigravity'] as const) {
    for (const subagent_policy of ['off', 'balanced', 'aggressive'] as const) {
      const parsed = agentProfileSchema.parse({
        id: `${provider}-${subagent_policy}`,
        name: provider,
        node_id: 'local',
        provider,
        subagent_policy,
      });
      assert.equal(parsed.subagent_policy, subagent_policy);
    }
  }
  const dshParsed = agentProfileSchema.parse({
    id: 'dsh-agg',
    name: 'DSH',
    node_id: 'local',
    provider: 'dsh',
    subagent_policy: 'aggressive',
    dsh: {
      home: 'C:\\crossnode\\dsh-home',
      profile: 'crossnode',
      provider: 'deepseek-official',
    },
  });
  assert.equal(dshParsed.subagent_policy, 'aggressive');
});

test('providerSubagentPolicyContext generates tailored per-turn policy guidance for Claude, Codex, and DSH', () => {
  for (const provider of ['claude', 'codex', 'dsh'] as const) {
    const off = providerSubagentPolicyContext(provider, 'off');
    const bal = providerSubagentPolicyContext(provider, 'balanced');
    const agg = providerSubagentPolicyContext(provider, 'aggressive');
    assert.match(off, /^[\r\n]+\[Crossnode subagent policy\]\n\{"mode":"off"\}/);
    assert.match(bal, /^[\r\n]+\[Crossnode subagent policy\]\n\{"mode":"balanced"\}/);
    assert.match(agg, /^[\r\n]+\[Crossnode subagent policy\]\n\{"mode":"aggressive"\}/);
    assert.equal(
      providerSubagentPolicyContext(provider, 'aggressive', {
        role: 'worker',
        depth: 1,
        unattended: true,
        worktree_jailed_writes: false,
      }),
      '',
      'Swarm workers defer to Swarm runtime prompts',
    );
  }
  assert.match(providerSubagentPolicyContext('claude', 'off'), /PreToolUse hook/);
  assert.match(providerSubagentPolicyContext('codex', 'off'), /multi_agent=false/);
  assert.match(providerSubagentPolicyContext('dsh', 'off'), /subagent_fork/);
});

test('runtimeConfigurationSnapshot restarts Grok only when the policy crosses off', async () => {
  const [off, balanced, aggressive] = await Promise.all((['off', 'balanced', 'aggressive'] as const).map((subagent_policy) =>
    runtimeConfigurationSnapshot({
      provider: 'grok',
      executable: process.execPath,
      runtime: { web_search: 'disabled', environment_keys: [], subagent_policy },
    })));
  assert.notEqual(off!.inferenceInvariantStamp, balanced!.inferenceInvariantStamp);
  assert.equal(balanced!.inferenceInvariantStamp, aggressive!.inferenceInvariantStamp);
});

test('runtimeConfigurationSnapshot enforces Codex off-boundary restart while keeping Claude and DSH hot-switchable', async () => {
  // Claude: all 3 tiers share inferenceInvariantStamp (zero-restart PreToolUse hook)
  const claudeOff = await runtimeConfigurationSnapshot({
    provider: 'claude',
    executable: process.execPath,
    runtime: { web_search: 'disabled', environment_keys: [], subagent_policy: 'off' },
  });
  const claudeBal = await runtimeConfigurationSnapshot({
    provider: 'claude',
    executable: process.execPath,
    runtime: { web_search: 'disabled', environment_keys: [], subagent_policy: 'balanced' },
  });
  const claudeAgg = await runtimeConfigurationSnapshot({
    provider: 'claude',
    executable: process.execPath,
    runtime: { web_search: 'disabled', environment_keys: [], subagent_policy: 'aggressive' },
  });
  assert.notEqual(claudeOff.stamp, claudeBal.stamp);
  assert.equal(claudeOff.inferenceInvariantStamp, claudeBal.inferenceInvariantStamp);
  assert.equal(claudeBal.inferenceInvariantStamp, claudeAgg.inferenceInvariantStamp);

  // DSH: subagent_policy hot-switches in-place, while model/effort changes still replace the process
  const dshOff = await runtimeConfigurationSnapshot({
    provider: 'dsh',
    executable: process.execPath,
    model: 'deepseek-reasoner',
    runtime: { web_search: 'disabled', environment_keys: [], reasoning_effort: 'high', subagent_policy: 'off' },
  });
  const dshAgg = await runtimeConfigurationSnapshot({
    provider: 'dsh',
    executable: process.execPath,
    model: 'deepseek-reasoner',
    runtime: { web_search: 'disabled', environment_keys: [], reasoning_effort: 'high', subagent_policy: 'aggressive' },
  });
  const dshOtherModel = await runtimeConfigurationSnapshot({
    provider: 'dsh',
    executable: process.execPath,
    model: 'deepseek-chat',
    runtime: { web_search: 'disabled', environment_keys: [], reasoning_effort: 'high', subagent_policy: 'aggressive' },
  });
  assert.notEqual(dshOff.stamp, dshAgg.stamp);
  assert.equal(dshOff.inferenceInvariantStamp, dshAgg.inferenceInvariantStamp);
  assert.notEqual(dshAgg.inferenceInvariantStamp, dshOtherModel.inferenceInvariantStamp);

  // Codex: balanced <-> aggressive hot-switches in-place; off <-> non-off replaces app-server
  const codexOff = await runtimeConfigurationSnapshot({
    provider: 'codex',
    executable: process.execPath,
    runtime: { web_search: 'disabled', environment_keys: [], subagent_policy: 'off' },
  });
  const codexBal = await runtimeConfigurationSnapshot({
    provider: 'codex',
    executable: process.execPath,
    runtime: { web_search: 'disabled', environment_keys: [], subagent_policy: 'balanced' },
  });
  const codexAgg = await runtimeConfigurationSnapshot({
    provider: 'codex',
    executable: process.execPath,
    runtime: { web_search: 'disabled', environment_keys: [], subagent_policy: 'aggressive' },
  });
  assert.notEqual(codexBal.stamp, codexAgg.stamp);
  assert.equal(codexBal.inferenceInvariantStamp, codexAgg.inferenceInvariantStamp, 'Codex balanced <-> aggressive stays in-place');
  assert.notEqual(codexOff.inferenceInvariantStamp, codexBal.inferenceInvariantStamp, 'Codex off <-> balanced triggers process replacement');
  assert.notEqual(codexOff.inferenceInvariantStamp, codexAgg.inferenceInvariantStamp, 'Codex off <-> aggressive triggers process replacement');
});

test('Claude CLI runtime registers PreToolUse hook for Agent and toggles deny/allow live via configureTurn', async () => {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sent: Record<string, any>[] = [];
  let setPolicyCalls: string[] = [];

  class FakeTransport extends EventEmitter {
    stdout = stdout;
    stderr = stderr;
    stdin = new Writable({
      write(chunk, _encoding, done) {
        for (const line of String(chunk).split('\n').filter(Boolean)) {
          const frame = JSON.parse(line);
          sent.push(frame);
          if (frame.type === 'control_request' && frame.request?.subtype === 'initialize') {
            stdout.write(JSON.stringify({
              type: 'control_response',
              response: { subtype: 'success', request_id: frame.request_id, response: { commands: [], models: [] } },
            }) + '\n');
          }
        }
        done();
      },
    });
    pid = 99999;
    exitCode: number | null = null;
    signalCode: NodeJS.Signals | null = null;
    kill() {
      this.exitCode = 0;
      this.emit('close', 0, null);
      return true;
    }
    setSubagentPolicy(policy: string) {
      setPolicyCalls.push(policy);
    }
  }

  const fake = new FakeTransport();
  const runtime = await createClaudeRuntime(
    {
      executable: process.execPath,
      cwd: process.cwd(),
      mcpConfig: 'C:\\unused\\mcp.json',
      subagentPolicy: 'off',
    },
    async () => fake as unknown as ClaudeRuntimeTransport,
  );

  // Verify initialize registers ^Agent$ PreToolUse hook
  const initFrame = sent.find((f) => f.type === 'control_request' && f.request?.subtype === 'initialize');
  assert.ok(initFrame);
  assert.deepEqual(initFrame.request.hooks, {
    PreToolUse: [{ matcher: '^Agent$', hookCallbackIds: ['crossnode_subagent_policy'] }],
  });

  // While policy === 'off', hook_callback denies Agent
  stdout.write(JSON.stringify({
    type: 'control_request',
    request_id: 'hook-1',
    request: { subtype: 'hook_callback', callback_id: 'crossnode_subagent_policy', input: { hook_event_name: 'PreToolUse', tool_name: 'Agent' } },
  }) + '\n');
  await new Promise((r) => setTimeout(r, 20));
  const denyReply = sent.find((f) => f.type === 'control_response' && f.response?.request_id === 'hook-1');
  assert.ok(denyReply);
  assert.equal(denyReply.response.subtype, 'success');
  assert.equal(denyReply.response.response.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(denyReply.response.response.hookSpecificOutput.permissionDecisionReason, SUBAGENT_POLICY_OFF_DENY_REASON);

  // Live configureTurn switches to aggressive without restarting or sending apply_flag_settings
  const ok = await runtime.configureTurn({ subagentPolicy: 'aggressive' }, new AbortController().signal);
  assert.equal(ok, true);
  assert.equal(setPolicyCalls.at(-1), 'aggressive');

  // Now hook_callback allows Agent (returns empty {})
  stdout.write(JSON.stringify({
    type: 'control_request',
    request_id: 'hook-2',
    request: { subtype: 'hook_callback', callback_id: 'crossnode_subagent_policy', input: { hook_event_name: 'PreToolUse', tool_name: 'Agent' } },
  }) + '\n');
  await new Promise((r) => setTimeout(r, 20));
  const allowReply = sent.find((f) => f.type === 'control_response' && f.response?.request_id === 'hook-2');
  assert.ok(allowReply);
  assert.deepEqual(allowReply.response.response, {});

  await runtime.close();
});

test('DSH generated guard and session-controls sources enforce subagent policy and support live setSubagentPolicy RPC', () => {
  const guardSrc = dshGuardSourceForMode(true, false);
  assert.match(guardSrc, /crossnodeSubagentPolicy/);
  assert.ok(guardSrc.includes(SUBAGENT_POLICY_OFF_DENY_REASON));

  const controlsSrc = dshControlsPluginSource(
    {
      server: 'C:\\fake\\server.mjs',
      protocol: 'C:\\fake\\protocol.mjs',
      tokenMeter: 'C:\\fake\\meter.mjs',
      compaction: 'C:\\fake\\compaction.mjs',
    },
    false,
    { subagentPolicy: 'off' },
  );
  assert.match(controlsSrc, /let subagentPolicy = "off"/);
  assert.match(controlsSrc, /crossnode\/setSubagentPolicy/);
  assert.match(controlsSrc, /name === 'subagent' \|\| name === 'subagent_fork'/);
});
