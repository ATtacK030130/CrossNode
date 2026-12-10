import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { runDsh } from './dsh.ts';
import { runtimeSettingsSchema } from './runtime-settings.ts';
import { nativeAgentEnvironment } from './native-config.ts';
import { dshNativeResolutionOptions } from './dsh-native.ts';
import { sessionTimeoutSchema, startSessionDeadline } from './session-time-limit.ts';
import { nativeImageInputsSchema } from './image-input.ts';
import { runtimeFailure, runtimeFailurePhase } from './runtime-failure.ts';
import type { RuntimeFailurePhase } from './runtime-failure.ts';
import { nativeControlsSchema } from './native-controls.ts';
import { dshControlIntentSchema } from './dsh-control-state.ts';
import { nativeApprovalBroker } from './native-approval.ts';
import { nativeUserInputBroker } from './native-user-input.ts';
import { BridgeClient } from '../../mcp-bridge/src/client.ts';

const input = z
  .object({
    provider: z.literal('dsh'),
    executable: z.string().min(1),
    executable_args: z.array(z.string()).default([]),
    mcp_config: z.string().min(1),
    prompt: z.string().min(1).max(100000),
    images: nativeImageInputsSchema.default([]),
    model: z.string().min(1).optional(),
    resume: z.string().optional(),
    runtime: runtimeSettingsSchema,
    dsh_lease_id: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional(),
    monitor_stdin: z.boolean(),
    timeout_ms: sessionTimeoutSchema,
    native_controls: nativeControlsSchema.optional(),
    dsh_control_intent: dshControlIntentSchema.optional(),
    dsh_control_requested: dshControlIntentSchema.optional(),
    dsh_native_plan: z.boolean().optional(),
    native_cwd: z.string().optional(),
    execution_node: z.string().optional(),
    mode: z.enum(['default','plan']).optional(),
    native_goal: z.string().min(1).optional(),
    native_goal_action: z.literal('resume').optional(),
  })
  .strict()
  .parse(JSON.parse(await fs.readFile(process.argv[2], 'utf8')));
const abort = new AbortController();
let stopReason: 'cancelled' | 'timeout' | null = null;
const stop = (reason: 'cancelled' | 'timeout') => {
  if (!abort.signal.aborted) {
    stopReason = reason;
    abort.abort();
  }
};
const cancel = () => stop('cancelled');
process.once('SIGTERM', cancel);
process.once('SIGINT', cancel);
process.once('SIGHUP', cancel);
if (input.monitor_stdin) {
  process.stdin.resume();
  process.stdin.once('data', cancel);
  process.stdin.once('end', cancel);
}
let phase: RuntimeFailurePhase = 'preparing_agent';
const emit = (value: Record<string, any>) => {
  phase = runtimeFailurePhase(phase, value);
  process.stdout.write(JSON.stringify(value) + '\n');
};
const disposeDeadline = startSessionDeadline(input.timeout_ms, () => {
  emit({ type: 'crossnode.error', code: 'SESSION_TIMEOUT' });
  stop('timeout');
});
try {
  if (!input.runtime.dsh) throw Object.assign(new Error('A controlled DSH profile is required.'), {code: 'INVALID_CONFIG'});
  const mcp = JSON.parse(await fs.readFile(input.mcp_config,'utf8'));
  const bridge = new BridgeClient(JSON.parse(await fs.readFile(mcp.mcpServers.crossnode.env.CROSSNODE_BRIDGE_CONFIG,'utf8')));
  const result = await runDsh({
    executable: input.executable,
    executableArgs: input.executable_args,
    cwd: input.native_cwd ?? path.dirname(input.mcp_config),
    imageOutputDir: path.dirname(input.mcp_config),
    mode: input.mode,
    nativeControls: input.native_controls,
    controlIntent: input.dsh_control_intent,
    controlRequested: input.dsh_control_requested,
    nativePlan: input.dsh_native_plan,
    nativeGoal: input.native_goal,
    nativeGoalAction: input.native_goal_action,
    nativeApproval: nativeApprovalBroker(bridge,'dsh',input.execution_node ?? 'agent-host',abort.signal),
    nativeUserInput: nativeUserInputBroker(bridge,'dsh',input.execution_node ?? 'agent-host',abort.signal),
    mcpConfig: input.mcp_config,
    prompt: input.prompt,
    images: input.images,
    model: input.model,
    modelProvider: input.runtime.model_provider,
    resume: input.resume,
    reasoningEffort: input.runtime.reasoning_effort,
    dsh: input.runtime.dsh,
    nativeConfig: input.runtime.native_config,
    leaseId: input.dsh_lease_id,
    environment: await nativeAgentEnvironment(
      'dsh',
      input.runtime,
      process.env,
      dshNativeResolutionOptions({ ...input, signal: abort.signal }),
    ),
    signal: abort.signal,
    emit,
    dashboard: update => emit({ method: 'crossnode/dashboard', params: update }),
    stderr: (chunk) => process.stderr.write(chunk),
  });
  const exit = result.status === 'completed' && !abort.signal.aborted ? 0 : 1;
  emit({
    type: 'crossnode.exit',
    exit_code: exit,
    cancelled: stopReason === 'cancelled',
    stop_reason: stopReason,
  });
  process.exitCode = exit;
} catch (error) {
  if (!abort.signal.aborted) emit(runtimeFailure(error, {code: 'DSH_SESSION_FAILED', provider: 'dsh', phase}));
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
