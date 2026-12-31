import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import {
  agentControlCapabilities,
  resolveNativeControls,
} from '../packages/agent-host/src/native-controls.ts';
import { claudeModels } from '../packages/agent-host/src/model-catalog.ts';
import { createClaudeRuntime, type ClaudeRuntimeTransport } from '../packages/agent-host/src/claude-runtime.ts';

function fakeClaudeTransport(handler: (frame: Record<string, any>, emit: (msg: Record<string, any>) => void) => void) {
  const sent: Record<string, any>[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const emit = (msg: Record<string, any>) => stdout.write(JSON.stringify(msg) + '\n');
  const emitter = new EventEmitter();
  const stdin = new Writable({
    write(_chunk, _enc, cb) { cb(); },
  });
  let exitCode: number | null = null;
  const transport = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    pid: 12345,
    get exitCode() { return exitCode; },
    signalCode: null as NodeJS.Signals | null,
    kill() {
      exitCode = 0;
      stdout.end();
      emitter.emit('close', 0, null);
      return true;
    },
    sendFrame(value: unknown, onSubmissionStarted?: () => void) {
      onSubmissionStarted?.();
      const frame = value as Record<string, any>;
      sent.push(frame);
      queueMicrotask(() => handler(frame, emit));
    },
  }) as unknown as ClaudeRuntimeTransport;
  return { transport, sent };
}

test('native-controls validates Claude session modes and rejects them for other providers', () => {
  const valid = resolveNativeControls('claude', {
    provider: 'claude',
    permission_mode: 'default',
    fast_mode: true,
    output_style: 'Concise',
    advisor_model: 'opus',
  });
  assert.equal(valid.fast_mode, true);
  assert.equal(valid.output_style, 'Concise');
  assert.equal(valid.advisor_model, 'opus');

  const offAdvisor = resolveNativeControls('claude', {
    provider: 'claude',
    permission_mode: 'acceptEdits',
    advisor_model: 'off',
  });
  assert.equal(offAdvisor.advisor_model, 'off');

  const codexFast = resolveNativeControls('codex', {
    provider: 'codex',
    sandbox_mode: 'workspace-write',
    fast_mode: true,
  });
  assert.equal(codexFast.fast_mode, true);
  assert.equal(agentControlCapabilities('codex').codex_modes?.fast_mode.supported, true);

  assert.throws(
    () =>
      resolveNativeControls('codex', {
        provider: 'codex',
        sandbox_mode: 'workspace-write',
        output_style: 'Concise',
      }),
    /Output style and advisor model belong to Claude Code/,
  );

  assert.throws(
    () =>
      resolveNativeControls('dsh', {
        provider: 'dsh',
        sandbox_mode: 'workspace-write',
        fast_mode: true,
      }),
    /Fast mode belongs to Claude Code, Codex or Grok/,
  );

  const caps = agentControlCapabilities('claude');
  const claudeModes = caps.claude_modes;
  assert.ok(claudeModes && 'ultracode' in claudeModes);
  assert.equal(claudeModes.fast_mode.supported, true);
  assert.equal(claudeModes.ultracode.supported, true);
  assert.deepEqual(claudeModes.output_styles, [
    'default',
    'Concise',
    'Explanatory',
    'Proactive',
    'Learning',
  ]);
  assert.deepEqual(claudeModes.advisor_models, ['fable', 'opus', 'sonnet', 'off']);
  assert.equal(caps.functions.compact.accepts_instructions, true);
  assert.ok(caps.slash_commands?.some((c) => c.name === 'code-review' && c.aliases?.includes('review')));
  assert.ok(caps.slash_commands?.some((c) => c.name === 'batch' && c.requires_argument === true));
  assert.ok(caps.slash_commands?.some((c) => c.name === 'loop' && c.aliases?.includes('proactive')));
});

test('claudeModels projects supports_fast_mode from initialize catalog', () => {
  const catalog = claudeModels({
    models: [
      { value: 'opus', displayName: 'Opus', supportsFastMode: true, supportedEffortLevels: ['low', 'high'] },
      { value: 'sonnet', displayName: 'Sonnet', supportsFastMode: false, supportedEffortLevels: ['medium'] },
    ],
  });
  assert.equal(catalog.models[0]?.supports_fast_mode, true);
  assert.equal(catalog.models[1]?.supports_fast_mode, false);
});

test('claude-runtime applies, reuses, and resets fastMode/outputStyle/advisorModel via apply_flag_settings', async () => {
  const flagRequests: Record<string, unknown>[] = [];
  const { transport } = fakeClaudeTransport((frame, emit) => {
    if (frame.type === 'control_request') {
      const { subtype } = frame.request;
      if (subtype === 'initialize') {
        emit({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: frame.request_id,
            response: {
              commands: [
                { name: 'compact', builtin: true },
                { name: 'goal', builtin: true },
              ],
              models: [],
            },
          },
        });
      } else if (subtype === 'set_permission_mode') {
        emit({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: frame.request_id,
            response: { mode: frame.request.mode },
          },
        });
      } else if (subtype === 'apply_flag_settings') {
        flagRequests.push(frame.request.settings);
        emit({
          type: 'control_response',
          response: { subtype: 'success', request_id: frame.request_id, response: {} },
        });
      }
    } else if (frame.type === 'user') {
      emit({ type: 'user', uuid: frame.uuid, session_id: 'sess-1', message: frame.message });
      emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'sess-1',
        uuid: 'res-' + frame.uuid,
        queued_turn_count: 0,
      });
    }
  });

  const runtime = await createClaudeRuntime(
    {
      executable: 'claude',
      cwd: process.cwd(),
      mcpConfig: process.platform === 'win32' ? 'C:\\tmp\\mcp.json' : '/tmp/mcp.json',
      nativeControls: { provider: 'claude', permission_mode: 'default' },
    },
    async () => transport,
  );

  try {
    const appliedEvents: Record<string, any>[] = [];
    const collect = (e: Record<string, any>) => {
      if (e.method === 'crossnode/nativeControlsApplied') appliedEvents.push(e.params);
    };

    // Turn 1: enable fast_mode, output_style, advisor_model
    await runtime.prompt({
      prompt: 'hello',
      nativeControls: {
        provider: 'claude',
        permission_mode: 'default',
        fast_mode: true,
        output_style: 'Concise',
        advisor_model: 'opus',
      },
      signal: new AbortController().signal,
      emit: collect,
    });
    assert.deepEqual(flagRequests, [{ fastMode: true, outputStyle: 'Concise', advisorModel: 'opus' }]);
    assert.equal(appliedEvents[0]?.fast_mode, true);
    assert.equal(appliedEvents[0]?.output_style, 'Concise');
    assert.equal(appliedEvents[0]?.advisor_model, 'opus');

    // Turn 2: same settings -> no duplicate apply_flag_settings
    await runtime.prompt({
      prompt: 'again',
      nativeControls: {
        provider: 'claude',
        permission_mode: 'default',
        fast_mode: true,
        output_style: 'Concise',
        advisor_model: 'opus',
      },
      signal: new AbortController().signal,
      emit: collect,
    });
    assert.equal(flagRequests.length, 1);

    // Turn 3: reset back to defaults -> sends null overlay resets
    await runtime.prompt({
      prompt: 'reset',
      nativeControls: {
        provider: 'claude',
        permission_mode: 'default',
      },
      signal: new AbortController().signal,
      emit: collect,
    });
    assert.deepEqual(flagRequests[1], { fastMode: null, outputStyle: null, advisorModel: null });
  } finally {
    await runtime.close();
  }
});

test('claude-runtime fails closed when apply_flag_settings is rejected and never sends user prompt', async () => {
  const userFrames: Record<string, any>[] = [];
  const { transport } = fakeClaudeTransport((frame, emit) => {
    if (frame.type === 'control_request') {
      const { subtype } = frame.request;
      if (subtype === 'initialize') {
        emit({
          type: 'control_response',
          response: { subtype: 'success', request_id: frame.request_id, response: { commands: [], models: [] } },
        });
      } else if (subtype === 'set_permission_mode') {
        emit({
          type: 'control_response',
          response: { subtype: 'success', request_id: frame.request_id, response: { mode: frame.request.mode } },
        });
      } else if (subtype === 'apply_flag_settings') {
        emit({
          type: 'control_response',
          response: { subtype: 'error', request_id: frame.request_id, error: 'Unsupported output style' },
        });
      }
    } else if (frame.type === 'user') {
      userFrames.push(frame);
    }
  });

  const runtime = await createClaudeRuntime(
    {
      executable: 'claude',
      cwd: process.cwd(),
      mcpConfig: process.platform === 'win32' ? 'C:\\tmp\\mcp.json' : '/tmp/mcp.json',
      nativeControls: { provider: 'claude', permission_mode: 'default' },
    },
    async () => transport,
  );

  await assert.rejects(
    () =>
      runtime.prompt({
        prompt: 'should not send',
        nativeControls: { provider: 'claude', permission_mode: 'default', output_style: 'UnknownStyle' },
        signal: new AbortController().signal,
        emit: () => {},
      }),
    (err: any) => err?.code === 'NATIVE_MODE_REJECTED',
  );
  assert.equal(userFrames.length, 0);
});

test('claude-runtime compact forwards custom instructions and validates input', async () => {
  const sentPrompts: string[] = [];
  const { transport } = fakeClaudeTransport((frame, emit) => {
    if (frame.type === 'control_request' && frame.request.subtype === 'initialize') {
      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: frame.request_id,
          response: { commands: [{ name: 'compact', builtin: true }], models: [] },
        },
      });
    } else if (frame.type === 'user') {
      const content = frame.message?.content;
      sentPrompts.push(typeof content === 'string' ? content : content?.[0]?.text ?? '');
      emit({ type: 'user', uuid: frame.uuid, session_id: 'sess-c', message: frame.message });
      emit({
        type: 'system',
        subtype: 'compact_boundary',
        session_id: 'sess-c',
        compact_metadata: { trigger: 'manual', pre_tokens: 12000 },
      });
      emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'sess-c',
        uuid: 'res-' + frame.uuid,
        queued_turn_count: 0,
      });
    }
  });

  const runtime = await createClaudeRuntime(
    {
      executable: 'claude',
      cwd: process.cwd(),
      mcpConfig: process.platform === 'win32' ? 'C:\\tmp\\mcp.json' : '/tmp/mcp.json',
      resume: 'sess-c',
    },
    async () => transport,
  );

  try {
    const res = await runtime.control({
      action: 'compact',
      instructions: 'Preserve API contract decisions',
      signal: new AbortController().signal,
      emit: () => {},
    });
    assert.equal(res.status, 'completed');
    assert.equal(sentPrompts[0], '/compact Preserve API contract decisions');

    await assert.rejects(
      () =>
        runtime.control({
          action: 'compact',
          instructions: 'bad\x00instruction',
          signal: new AbortController().signal,
          emit: () => {},
        }),
      (err: any) => err?.code === 'INVALID_INPUT',
    );
  } finally {
    await runtime.close();
  }
});

test('claude-runtime applies ultracode, re-applies it after effort change, and disables it in Swarm mode', async () => {
  const valid = resolveNativeControls('claude', {
    provider: 'claude',
    permission_mode: 'default',
    ultracode: true,
  });
  assert.equal(valid.ultracode, true);

  assert.throws(
    () =>
      resolveNativeControls('codex', {
        provider: 'codex',
        sandbox_mode: 'workspace-write',
        ultracode: true,
      }),
    /Ultracode belongs to Claude Code/,
  );

  const flagRequests: Record<string, unknown>[] = [];
  const { transport } = fakeClaudeTransport((frame, emit) => {
    if (frame.type === 'control_request') {
      const { subtype } = frame.request;
      if (subtype === 'initialize') {
        emit({
          type: 'control_response',
          response: { subtype: 'success', request_id: frame.request_id, response: { commands: [], models: [] } },
        });
      } else if (subtype === 'set_permission_mode') {
        emit({
          type: 'control_response',
          response: { subtype: 'success', request_id: frame.request_id, response: { mode: frame.request.mode } },
        });
      } else if (subtype === 'apply_flag_settings') {
        flagRequests.push(frame.request.settings);
        emit({
          type: 'control_response',
          response: { subtype: 'success', request_id: frame.request_id, response: {} },
        });
      }
    } else if (frame.type === 'user') {
      emit({ type: 'user', uuid: frame.uuid, session_id: 'sess-u', message: frame.message });
      emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'sess-u',
        uuid: 'res-' + frame.uuid,
        queued_turn_count: 0,
      });
    }
  });

  const runtime = await createClaudeRuntime(
    {
      executable: 'claude',
      cwd: process.cwd(),
      mcpConfig: process.platform === 'win32' ? 'C:\\tmp\\mcp.json' : '/tmp/mcp.json',
      model: 'claude-opus-4-7',
      reasoningEffort: 'high',
      nativeControls: { provider: 'claude', permission_mode: 'default' },
    },
    async () => transport,
  );

  try {
    const appliedEvents: Record<string, any>[] = [];
    const collect = (e: Record<string, any>) => {
      if (e.method === 'crossnode/nativeControlsApplied') appliedEvents.push(e.params);
    };

    // Turn 1: turn ultracode on
    await runtime.prompt({
      prompt: 'big refactor',
      nativeControls: { provider: 'claude', permission_mode: 'default', ultracode: true },
      signal: new AbortController().signal,
      emit: collect,
    });
    assert.deepEqual(flagRequests[0], { ultracode: true });
    assert.equal(appliedEvents[0]?.ultracode, true);

    // Changing effortLevel via configureTurn resets ultracode in native SDK unless re-sent
    const configured = await runtime.configureTurn(
      { model: 'claude-opus-4-7', reasoningEffort: 'xhigh' },
      new AbortController().signal,
    );
    assert.equal(configured, true);
    assert.deepEqual(flagRequests[1], { effortLevel: 'xhigh' });

    // Turn 2: next prompt automatically re-applies ultracode: true
    await runtime.prompt({
      prompt: 'continue refactor',
      nativeControls: { provider: 'claude', permission_mode: 'default', ultracode: true },
      signal: new AbortController().signal,
      emit: collect,
    });
    assert.deepEqual(flagRequests[2], { ultracode: true });
    assert.equal(appliedEvents[1]?.ultracode, true);

    // Turn 3: turning ultracode off sends null reset
    await runtime.prompt({
      prompt: 'small fix',
      nativeControls: { provider: 'claude', permission_mode: 'default' },
      signal: new AbortController().signal,
      emit: collect,
    });
    assert.deepEqual(flagRequests[3], { ultracode: null });
    assert.equal(appliedEvents[2]?.ultracode, undefined);
  } finally {
    await runtime.close();
  }

  // Swarm mode never applies ultracode even if nativeControls sets it
  const swarmFlags: Record<string, unknown>[] = [];
  const { transport: swarmTransport } = fakeClaudeTransport((frame, emit) => {
    if (frame.type === 'control_request') {
      if (frame.request.subtype === 'apply_flag_settings') swarmFlags.push(frame.request.settings);
      emit({
        type: 'control_response',
        response: { subtype: 'success', request_id: frame.request_id, response: {} },
      });
    } else if (frame.type === 'user') {
      emit({ type: 'user', uuid: frame.uuid, session_id: 'sess-sw', message: frame.message });
      emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'sess-sw',
        uuid: 'res-' + frame.uuid,
        queued_turn_count: 0,
      });
    }
  });
  const swarmRuntime = await createClaudeRuntime(
    {
      executable: 'claude',
      cwd: process.cwd(),
      mcpConfig: process.platform === 'win32' ? 'C:\\tmp\\mcp.json' : '/tmp/mcp.json',
      nativeControls: { provider: 'claude', permission_mode: 'default' },
      swarm: { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
    },
    async () => swarmTransport,
  );
  try {
    await swarmRuntime.prompt({
      prompt: 'swarm task',
      nativeControls: { provider: 'claude', permission_mode: 'default', ultracode: true },
      signal: new AbortController().signal,
      emit: () => {},
    });
    assert.equal(swarmFlags.length, 0);
  } finally {
    await swarmRuntime.close();
  }
});
