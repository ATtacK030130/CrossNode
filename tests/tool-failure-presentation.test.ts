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
