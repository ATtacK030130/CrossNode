import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { runCodex } from './codex.ts';
import { BridgeClient } from '../../mcp-bridge/src/client.ts';
import { sessionTimeoutSchema, startSessionDeadline } from './session-time-limit.ts';
import { runtimeSettingsSchema, nodeChildEnvironment } from './runtime-settings.ts';
import { nativeAgentEnvironment } from './native-config.ts';
import { nativeImageInputsSchema } from './image-input.ts';
import { runtimeFailure, runtimeFailurePhase } from './runtime-failure.ts';
import type { RuntimeFailurePhase } from './runtime-failure.ts';
import { nativeControlsSchema } from './native-controls.ts';
import { nativeApprovalBroker } from './native-approval.ts';
import { nativeUserInputBroker } from './native-user-input.ts';
import { nativeElicitationBroker } from './native-elicitation.ts';
const input = z
  .object({
    provider: z.literal('codex'),
    codex_system_proxy: z.literal(true).optional(),
    executable: z.string(),
    executable_args: z.array(z.string()).default([]),
    mcp_config: z.string(),
    prompt: z.string().min(1).max(100000),
    images: nativeImageInputsSchema.default([]),
    model: z.string().optional(),
    resume: z.string().optional(),
    monitor_stdin: z.boolean(),
    timeout_ms: sessionTimeoutSchema,
    runtime: runtimeSettingsSchema.optional(),
    native_controls: nativeControlsSchema.optional(),
    native_cwd: z.string().optional(),
    execution_node: z.string().optional(),
    mode: z.enum(['default','plan']).optional(),
    request_thread_title: z.literal(true).optional(),
    native_goal: z.string().min(1).optional(),
    native_goal_id:z.string().min(1).max(200).optional(),
    native_goal_action:z.literal('resume').optional(),
  })
  .strict()
  .parse(JSON.parse(await fs.readFile(process.argv[2], 'utf8')));
const abort = new AbortController();
let stopReason: 'timeout' | 'cancelled' | null = null;
const stop = (reason: 'timeout' | 'cancelled') => {
  if (abort.signal.aborted) return;
  stopReason = reason;
  abort.abort();
};
const cancel = () => stop('cancelled');
process.once('SIGTERM', cancel);
process.once('SIGHUP', cancel);
process.once('SIGINT', cancel);
if (input.monitor_stdin) {
  process.stdin.resume();
  process.stdin.once('data', cancel);
  process.stdin.once('end', cancel);
}
let phase: RuntimeFailurePhase = 'preparing_bridge';
const emit = (value: Record<string, any>) => {
  phase = runtimeFailurePhase(phase, value);
  process.stdout.write(JSON.stringify(value) + '\n');
};
const disposeDeadline = startSessionDeadline(input.timeout_ms, () => {
  if (abort.signal.aborted) return;
  emit({ type: 'crossnode.error', code: 'SESSION_TIMEOUT' });
  stop('timeout');
});
try {
  const mcp = JSON.parse(await fs.readFile(input.mcp_config, 'utf8'));
  const bridge = new BridgeClient(
    JSON.parse(await fs.readFile(mcp.mcpServers.crossnode.env.CROSSNODE_BRIDGE_CONFIG, 'utf8')),
  );
  phase = 'preparing_agent';
  const result = await runCodex({
    executable: input.executable,
    respectSystemProxy: input.codex_system_proxy,
    executableArgs: input.executable_args,
    cwd: input.native_cwd ?? path.dirname(input.mcp_config),
    imageOutputDir: path.dirname(input.mcp_config),
    mode: input.mode,
    requestThreadTitle: input.request_thread_title,
    nativeControls: input.native_controls,
    nativeGoal:input.native_goal,
    nativeGoalId:input.native_goal_id,
    nativeGoalAction:input.native_goal_action,
    nativeApproval: nativeApprovalBroker(bridge,'codex',input.execution_node ?? 'agent-host',abort.signal),
    nativeUserInput: nativeUserInputBroker(bridge,'codex',input.execution_node ?? 'agent-host',abort.signal),
    nativeElicitation: nativeElicitationBroker(bridge,input.execution_node ?? 'agent-host',abort.signal,undefined,'codex'),
    prompt: input.prompt,
    images: input.images,
    model: input.model,
    reasoningEffort: input.runtime?.reasoning_effort,
    webSearch: input.runtime?.web_search,
    env: input.runtime
      ? await nativeAgentEnvironment('codex', input.runtime)
      : nodeChildEnvironment(),
    nativeConfig: input.runtime?.native_config,
    resume: input.resume,
    bridge,
    signal: abort.signal,
    emit,
    dashboard: update => emit({ method: 'crossnode/dashboard', params: update }),
    stderr: (b) => process.stderr.write(b),
  });
  const exitCode = result.status === 'completed' && !abort.signal.aborted ? 0 : 1;
  emit({
    type: 'crossnode.exit',
    exit_code: exitCode,
    cancelled: stopReason === 'cancelled',
    stop_reason: stopReason,
  });
  process.exitCode = exitCode;
} catch (error) {
  if (!abort.signal.aborted) emit(runtimeFailure(error, {code: 'CODEX_SESSION_FAILED', provider: 'codex', phase}));
  emit({
    type: 'crossnode.exit',
    exit_code: 1,
    cancelled: stopReason === 'cancelled',
    stop_reason: stopReason,
  });
  process.exitCode = 1;
} finally {
  disposeDeadline();
  process.stdin.pause();
}
