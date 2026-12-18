import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSteps, summarizeSteps, type StepEvent } from '../packages/workbench/src/lib-steps.ts';
import { errorPresentation, toolFailurePresentation } from '../packages/workbench/src/lib-failure-presentation.ts';
import { configurationRejectionTitle } from '../packages/workbench/src/lib-context-continuation.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';

const validation = '<tool_use_error>InputValidationError: mcp__crossnode__changes_apply was called with input that could not be parsed as JSON.\nYou sent (first 200 of 18 bytes): secret-content\nCommon causes: unescaped backslashes, control characters, or truncated output. Retry with valid JSON.</tool_use_error>';
function call(input: unknown, result: unknown, isError = true): StepEvent[] {
  return [
    { sequence: 1, kind: 'native.event', payload: { native: { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'call', name: 'mcp__crossnode__changes_apply', input }] } } } },
    { sequence: 2, kind: 'native.event', payload: { native: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call', is_error: isError, content: typeof result === 'string' ? result : JSON.stringify(result) }] } } } },
  ];
}

test('native malformed input is marked not executed, with an exact safe JSON location and original evidence retained', () => {
  const raw = '{"value":"secret"}]}';
  const input = { __unparsedToolInput: { raw, len: new TextEncoder().encode(raw).length } };
  const [step] = buildSteps('claude', call(input, validation), true);
  assert.equal(step.status, 'failed');
  assert.equal(step.failure?.category, 'invalid_input');
  assert.equal(step.failure.label, 'Invalid parameters · not executed');
  assert.match(step.failure.reason, /Extra content after the JSON value \(character 19\)/);
  assert.doesNotMatch(step.failure.reason, /secret|backslash|truncat|You sent/);
  assert.deepEqual(step.input, input);assert.equal(step.result, validation);
  assert.equal(summarizeSteps([step]).failed, 1);
});

test('missing or clipped arguments never produce an invented JSON position or truncation cause', () => {
  for (const input of [{}, { __unparsedToolInput: { raw: '{"a":', len: 200 } }]) {
    const [step] = buildSteps('claude', call(input, validation), true);
    assert.equal(step.failure?.reason, 'Tool arguments are not valid JSON');
    assert.doesNotMatch(step.failure.reason, /character|truncat|backslash/);
  }
});

test('native schema rejection retains field/type diagnostics without echoing input', () => {
  const result = '<tool_use_error>InputValidationError: files[0].path: expected string\nYou sent: private-value</tool_use_error>';
  const [step] = buildSteps('claude', call({}, result), true);
  assert.equal(step.failure?.label, 'Invalid parameters · not executed');
  assert.equal(step.failure.reason, 'files[0].path: expected string');
});

test('ordinary text and generic invalid requests are not promoted to proof of non-execution', () => {
  const [ordinary] = buildSteps('claude', call({}, validation, false), true);
  assert.equal(ordinary.status, 'ok');assert.equal(ordinary.failure, undefined);
  const presentation = toolFailurePresentation({ error: { code: 'INVALID_REQUEST', message: 'Bad range' } }, {}, 'failed');
  assert.equal(presentation?.label, '参数错误');assert.doesNotMatch(presentation!.label, /未执行/);
  assert.match(errorPresentation({ code: 'INVALID_REQUEST', message: 'Bad range' }, { rejected: true })!.label, /未执行/);
  assert.doesNotMatch(errorPresentation({ code: 'INVALID_REQUEST', message: 'Bad range' }, { rejected: true, uncertain: true })!.label, /未执行/);
});

test('actual command exit failures show the exit code and first stderr line, not a policy denial inferred from output', () => {
  const result = { data: { id: 'op', status: 'failed', result: { exit_code: 7, stdout: '', stderr: 'Permission denied by compiler\nfull diagnostics', error: { code: 'SCOPE_DENIED', message: 'Program text' } } } };
  const failure = toolFailurePresentation(result, {}, 'failed');
  assert.equal(failure?.label, '命令执行失败');
  assert.equal(failure.reason, '退出码 7 · Permission denied by compiler');
  assert.equal(toolFailurePresentation({ exit_code: 0 }, {}, 'ok'), undefined);
});

test('permission rejections are distinct from pending approvals and user cancellations', () => {
  const rejected = { error: { code: 'SCOPE_DENIED', message: 'Path is outside the authorized project.' } };
  const [step] = buildSteps('claude', call({}, rejected), true);
  assert.equal(step.failure?.label, 'Permission denied');assert.equal(step.failure.reason, rejected.error.message);
  for (const status of ['awaiting_approval', 'cancelled']) {
    const [unchanged] = buildSteps('claude', call({}, { data: { id: 'op', status } }), true);
    assert.equal(unchanged.status, status === 'awaiting_approval' ? 'waiting' : 'failed');
    if (status === 'awaiting_approval') assert.equal(unchanged.failure, undefined);
    else assert.equal(unchanged.failure?.label, 'Cancelled');
  }
});

for (const status of ['unknown', 'partial']) test('transport '+status+' retains incomplete status, the operation and the unconfirmed outcome', () => {
  const result = { data: { id: 'op-original', status, result: { error: { code: 'TRANSPORT_UNKNOWN', message: 'Tool response channel closed.' } } } };
  const [step] = buildSteps('claude', call({}, result), true);
  assert.equal(step.status, 'incomplete');assert.equal(step.operationId, 'op-original');
  assert.equal(step.failure?.label, 'Connection interrupted · outcome unconfirmed');assert.equal(step.failure.reason, 'Tool response channel closed.');
  assert.doesNotMatch(step.failure.label, /not executed/);assert.deepEqual(JSON.parse(step.result as string), result);
  assert.equal(summarizeSteps([step]).failed, 0);
});

test('unknown outcomes never turn a nested permission or parameter cause into a no-effects assertion', () => {
  for (const code of ['SCOPE_DENIED', 'INVALID_REQUEST']) {
    const [step] = buildSteps('claude', call({}, { data: { id: 'op', status: 'unknown', error: { code, message: 'Underlying cause' } } }), true);
    assert.equal(step.status, 'incomplete');assert.doesNotMatch(step.failure?.label ?? '', /not executed|Permission denied/);
  }
});

test('command poll folding keeps one failure and derives the latest execution reason', () => {
  const event = (sequence: number, native: unknown): StepEvent => ({ sequence, kind: 'native.event', payload: { native } });
  const events = [
    event(1, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'start', name: 'mcp__crossnode__commands_exec', input: { executable: 'pwsh.exe', idempotency_key: 'once' } }] } }),
    event(2, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'start', content: JSON.stringify({ data: { id: 'op', status: 'running' } }) }] } }),
    event(3, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'poll', name: 'mcp__crossnode__commands_status', input: { operation_id: 'op' } }] } }),
    event(4, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'poll', content: JSON.stringify({ data: { id: 'op', status: 'failed', result: { exit_code: 1, stderr: 'TypeScript compilation failed' } } }) }] } }),
  ];
  const steps = buildSteps('claude', events, true);
  assert.equal(steps.length, 1);assert.equal(steps[0].detail, 'Exit code 1');
  assert.equal(steps[0].failure?.label, 'Command failed');assert.match(steps[0].failure.reason, /TypeScript compilation failed/);
  assert.equal(summarizeSteps(steps).failed, 1);
});

test('session failure titles use native authentication and connection causes without treating model rejection as tool non-execution', () => {
  assert.equal(configurationRejectionTitle({ code: 'CLAUDE_AUTHENTICATION_FAILED', message: '登录已失效，请重新登录。' }), '认证失败：登录已失效，请重新登录。');
  assert.equal(configurationRejectionTitle({ code: 'CLAUDE_MODEL_CONNECTION_FAILED', message: '模型服务连接失败。' }), '连接中断：模型服务连接失败。');
  assert.equal(configurationRejectionTitle({ code: 'CLAUDE_MODEL_REQUEST_REJECTED', message: '模型服务拒绝了请求。' }), '模型服务拒绝了请求。');
});

test('failure labels follow locale while source diagnostics remain untouched', () => {
  setLocale('en');
  try {
    const [step] = buildSteps('claude', call({}, validation), true);
    assert.equal(step.failure?.label, 'Invalid parameters · not executed');
    assert.equal(step.failure.reason, 'Tool arguments are not valid JSON');assert.equal(step.result, validation);
  } finally { setLocale('zh-CN'); }
});

test('compact folded command failure uses polled commands_output stderr for collapsed reason', () => {
  const event = (sequence: number, native: unknown): StepEvent => ({ sequence, kind: 'native.event', payload: { native } });
  const events = [
    event(1, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'start', name: 'mcp__crossnode__commands_exec', input: { executable: 'node', idempotency_key: 'compact-err' } }] } }),
    event(2, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'start', content: JSON.stringify({ data: { id: 'op', status: 'running' } }) }] } }),
    event(3, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'poll', name: 'mcp__crossnode__commands_status', input: { operation_id: 'op' } }] } }),
    event(4, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'poll', content: JSON.stringify({ data: { id: 'op', status: 'failed', result: { exit_code: 1, output: { stdout_end_offset: 0, stderr_end_offset: 24, read_tool: 'commands_output' } } } }) }] } }),
    event(5, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'out', name: 'mcp__crossnode__commands_output', input: { operation_id: 'op' } }] } }),
    event(6, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'out', content: JSON.stringify({ data: { operation_id: 'op', status: 'failed', stdout: 'ok line', stderr: 'Error: missing config\nstack trace' } }) }] } }),
  ];
  const [step] = buildSteps('claude', events, true);
  assert.equal(step.status, 'failed');
  assert.equal(step.failure?.category, 'command_failed');
  assert.equal(step.failure?.reason, 'Exit code 1 · Error: missing config');
});

test('NOT_FOUND presentation preserves message and gates notExecuted on explicit rejection marker', () => {
  const unflagged = errorPresentation({ code: 'NOT_FOUND', message: 'The program was not found in the execution node PATH.' });
  assert.equal(unflagged?.label, '未找到目标');
  assert.equal(unflagged?.notExecuted, undefined);
  const flagged = errorPresentation({ code: 'NOT_FOUND', message: 'The program was not found in the execution node PATH.' }, { rejected: true });
  assert.equal(flagged?.label, '未找到目标 · 未执行');
  assert.equal(flagged?.notExecuted, true);
});

test('Antigravity ACP hook-denied write_file extracts Path, nested content, and classifies tool_routed without speculative stats', () => {
  setLocale('en');
  try {
    const hookText =
      'tool call denied by pre-tool hook: Native tool "write_file" is routed through Crossnode MCP. Use `changes_apply`: Create or replace files with `changes_apply`.';
    const events: StepEvent[] = [
      {
        sequence: 1,
        kind: 'native.event',
        payload: {
          native: {
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'agy-1',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'call_wf_1',
                name: 'write_file',
                status: 'in_progress',
                args: { Path: 'D:\\PythonCode\\Agent\\测试\\初音未来.html', Content: '<html>big</html>', Overwrite: true },
                rawInput: { Path: 'D:\\PythonCode\\Agent\\测试\\初音未来.html', Content: '<html>big</html>', Overwrite: true },
              },
            },
          },
        },
      },
      {
        sequence: 2,
        kind: 'native.event',
        payload: {
          native: {
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'agy-1',
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'call_wf_1',
                name: 'write_file',
                status: 'failed',
                locations: [{ path: '/D:/PythonCode/Agent/测试/初音未来.html' }],
                rawOutput: '',
                content: [{ type: 'content', content: { type: 'text', text: hookText } }],
              },
            },
          },
        },
      },
    ];
    const [step] = buildSteps('antigravity', events, true);
    assert.equal(step.kind, 'change');
    assert.equal(step.status, 'failed');
    assert.equal(step.target, 'D:\\PythonCode\\Agent\\测试\\初音未来.html');
    assert.deepEqual(step.files, ['D:\\PythonCode\\Agent\\测试\\初音未来.html']);
    assert.equal(step.stats, undefined);
    assert.equal(step.failure?.category, 'tool_routed');
    assert.equal(step.failure?.label, 'Blocked by Crossnode');
    assert.equal(step.failure?.reason, 'Use changes_apply');
    assert.equal(step.failure?.notExecuted, true);
  } finally {
    setLocale('zh-CN');
  }
});

test('successful MCP read containing hook-denial text is never misclassified as failed', () => {
  const events: StepEvent[] = [
    {
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'agy-2',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'call_read_1',
              name: 'mcp_crossnode_files_read',
              status: 'completed',
              rawInput: { paths: ['notes.txt'] },
              rawOutput: 'tool call denied by pre-tool hook: sample doc text',
            },
          },
        },
      },
    },
  ];
  const [step] = buildSteps('antigravity', events, true);
  assert.equal(step.status, 'ok');
  assert.equal(step.failure, undefined);
});

test('completed hook-denied run_command is caught and nested non-hook ACP failure still surfaces detail', () => {
  setLocale('en');
  try {
    const [routedCmd] = buildSteps('antigravity', [{
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          method: 'session/update',
          params: {
            sessionId: 'agy-hook-cmd',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'cmd_1',
              name: 'run_command',
              status: 'completed',
              rawInput: { CommandLine: 'echo hi' },
              rawOutput: 'tool call denied by pre-tool hook: Native tool "run_command" is routed through Crossnode MCP. Use `commands_exec`.',
            },
          },
        },
      },
    }], true);
    assert.equal(routedCmd.status, 'failed');
    assert.equal(routedCmd.failure?.category, 'tool_routed');
    assert.equal(routedCmd.failure?.reason, 'Use commands_exec');

    const nestedErr = [{ type: 'content', content: { type: 'text', text: 'Disk quota exceeded' } }];
    const [arrayFail] = buildSteps('antigravity', [{
      sequence: 1,
      kind: 'native.event',
      payload: {
        native: {
          method: 'session/update',
          params: {
            sessionId: 'agy-arr-fail',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'wf_err',
              name: 'write_file',
              status: 'failed',
              rawInput: { Path: 'D:\\tmp\\out.html' },
              rawOutput: '',
              content: nestedErr,
            },
          },
        },
      },
    }], true);
    assert.equal(arrayFail.status, 'failed');
    assert.deepEqual(arrayFail.result, nestedErr);
    assert.equal(arrayFail.detail, 'Disk quota exceeded');
  } finally {
    setLocale('zh-CN');
  }
});

test('ACP keeps read blocks, native arguments and actual result after metadata-only Host receipt', () => {
  const acp = (sequence: number, fields: Record<string, unknown>): StepEvent => ({
    sequence, kind: 'native.event', payload: { native: { method: 'session/update', params: {
      sessionId: 'read', update: { sessionUpdate: 'tool_call_update', toolCallId: 'r', ...fields },
    } } },
  });
  const content = Array.from({ length: 10 }, (_, i) => ({ type: 'text', text: String(i) }));
  const [read] = buildSteps('antigravity', [
    acp(1, { name: 'mcp_crossnode_files_read', rawInput: { paths: ['a'] }, status: 'in_progress' }),
    { sequence: 2, kind: 'host.tool_result', payload: { tool: 'files_read', input: { paths: ['a'] }, result: { data: {} } } },
    acp(3, { status: 'completed', rawInput: {}, content }),
  ], true);
  assert.deepEqual(read.files, ['a']);
  assert.deepEqual(read.result, content);
  const denial = 'tool call denied by pre-tool hook: Native tool "write_file" is routed through Crossnode MCP. Use `changes_apply`.';
  for (const name of ['read_file', 'write_file']) {
    const [step] = buildSteps('antigravity', [acp(1, { name, rawInput: {}, args: { Path: '/D:/abc.txt' },
      status: 'completed', rawOutput: denial })], true);
    assert.equal(step.target, 'D:/abc.txt');
    assert.equal(step.status, name === 'read_file' ? 'ok' : 'failed');
  }
});

test('Host receipt and ACP tool_call_update merge bidirectionally by field without losing failure or stats', () => {
  setLocale('en');
  try {
    const callEvent = (seq: number): StepEvent => ({
      sequence: seq,
      kind: 'native.event',
      payload: {
        native: {
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'agy-3',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'call_apply_1',
              name: 'mcp_crossnode_changes_apply',
              status: 'in_progress',
              rawInput: { idempotency_key: 'k-1', files: [{ path: '初音未来.html', expected_hash: null, content: 'hi' }] },
            },
          },
        },
      },
    });
    const hostFail = (seq: number): StepEvent => ({
      sequence: seq,
      kind: 'host.tool_result',
      payload: {
        tool: 'changes_apply',
        input: { idempotency_key: 'k-1', files: [{ path: '初音未来.html' }] },
        result: {
          data: {
            id: 'op_1',
            status: 'failed',
            error: {
              code: 'VERSION_CONFLICT',
              message: 'Target file already exists (expected_hash: null is create-only; nothing was written).',
            },
          },
        },
      },
    });
    const acpDone = (seq: number): StepEvent => ({
      sequence: seq,
      kind: 'native.event',
      payload: {
        native: {
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'agy-3',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'call_apply_1',
              name: 'mcp_crossnode_changes_apply',
              status: 'completed',
              rawOutput: 'ok',
            },
          },
        },
      },
    });

    // Order A: Host failed arrives before ACP completed -> must stay failed
    const [a] = buildSteps('antigravity', [callEvent(1), hostFail(2), acpDone(3)], true);
    assert.equal(a.status, 'failed');
    assert.equal(a.failure?.category, 'file_conflict');
    assert.equal(a.failure?.label, 'Already exists');
    assert.equal(a.failure?.notExecuted, true);

    // Order B: ACP completed arrives before Host failed -> Host receipt overrides to failed
    const [b] = buildSteps('antigravity', [callEvent(1), acpDone(2), hostFail(3)], true);
    assert.equal(b.status, 'failed');
    assert.equal(b.failure?.category, 'file_conflict');
    assert.equal(b.failure?.label, 'Already exists');
    assert.equal(b.failure?.notExecuted, true);

    const host = (data: unknown): StepEvent => ({ ...hostFail(2), payload: {
      tool: 'changes_apply', input: { idempotency_key: 'k-1' }, result: { data },
    } });
    const update = (fields: Record<string, unknown>): StepEvent => ({
      sequence: 3, kind: 'native.event', payload: { native: { method: 'session/update',
        params: { sessionId: 'agy-3', update: { sessionUpdate: 'tool_call_update',
          toolCallId: 'call_apply_1', status: 'completed', ...fields } } } },
    });
    const success = host({ id: 'op_1', status: 'succeeded' });
    const rejected = host({ error: { code: 'VERSION_CONFLICT', message: 'File changed (nothing was written).' } });
    const json = JSON.stringify({ data: { id: 'op_1', status: 'succeeded', result: {
      files: [{ additions: 2, deletions: 1 }],
    } } });
    for (const hostFirst of [true, false]) {
      const merge = (receipt: StepEvent, terminal: StepEvent) => buildSteps('antigravity', [callEvent(1),
        ...(hostFirst ? [receipt, terminal] : [terminal, receipt]).map((e, i) => ({ ...e, sequence: i + 2 })),
      ], true)[0];
      const delivered = merge(success, update({ rawOutput: json }));
      assert.equal(delivered.stats?.additions, 2);
      assert.equal(delivered.result, json);
      assert.equal(delivered.operationId, 'op_1');
      assert.equal(merge(success, update({ status: 'failed' })).status, 'incomplete');
      assert.equal(merge(rejected, acpDone(3)).status, 'failed');
      // Contradictory op id or failed status in ACP payload must never leak stats/output onto op_1
      if (hostFirst) {
        const wrongOp = JSON.stringify({ data: { id: 'op_2', status: 'succeeded', result: { files: [{ additions: 8, deletions: 0 }] } } });
        const mismatched = merge(success, update({ rawOutput: wrongOp }));
        assert.equal(mismatched.operationId, 'op_1');
        assert.equal(mismatched.stats, undefined);
      }
      const failedSameOp = JSON.stringify({ data: { id: 'op_1', status: 'failed', result: { files: [{ additions: 8, deletions: 0 }] } } });
      assert.equal(merge(success, update({ rawOutput: failedSameOp })).stats, undefined);
    }
    assert.equal(buildSteps('antigravity', [callEvent(1), update({ isError: true,
      rawOutput: { data: { status: 'partial' } } })], true)[0].status, 'incomplete');

    // Commit-time VERSION_CONFLICT must NOT claim notExecuted
    const commitConflict = errorPresentation({ code: 'VERSION_CONFLICT', message: 'File changed before mutation.' });
    assert.equal(commitConflict?.category, 'file_conflict');
    assert.equal(commitConflict?.notExecuted, undefined);
  } finally {
    setLocale('zh-CN');
  }
});
