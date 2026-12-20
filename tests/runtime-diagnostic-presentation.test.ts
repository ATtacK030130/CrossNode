import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSteps } from '../packages/workbench/src/lib-steps.ts';
import { errorPresentation } from '../packages/workbench/src/lib-failure-presentation.ts';
import {
  readRuntimeDiagnostic, resultRuntimeDiagnostic, runtimeDiagnosticFacts, runtimeDiagnosticText, submissionStateText,
} from '../packages/workbench/src/lib-runtime-diagnostic.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';

const diagnostic = {
  version: 1, provider: 'dsh', phase: 'initializing_agent', code: 'DSH_VERSION_UNSUPPORTED', underlying_code: 'DSH_TOOLS_MODE',
  reason: 'DSH 0.3.0-rc.4 不在支持范围内', dsh_version: '0.3.0-rc.4', supported_range: '>=0.2.2 <0.3.0',
  node_version: 'v24.1.0', required_node_range: '^24.22.3 || >=26.13.1', compatibility: 'incompatible',
  adapter_recipe: 'dsh-0.2', launch_mode: 'embedded_sdk', exit_code: 1, exit_signal: null,
  submission_state: 'not_submitted', diagnostic_id: 'diag_01',
  stderr: 'C:\\Users\\secret\\token=abc', stack: 'PRIVATE_STACK',
};
const errorEvent = (native: Record<string, unknown>) =>
  buildSteps('dsh', [{ sequence: 1, kind: 'native.event', payload: { native: { type: 'crossnode.error', ...native } } }], true);

test('runtime diagnostics copy only the v1 whitelist and never raw stderr or stacks', () => {
  const value = readRuntimeDiagnostic(diagnostic)!;
  const text = runtimeDiagnosticText(value);
  assert.match(text, /diag_01/);
  assert.doesNotMatch(text, /stderr|secret|token|PRIVATE_STACK/);
  assert.equal(readRuntimeDiagnostic({ ...diagnostic, submission_state: 'maybe' })!.submission_state, 'unknown');
  assert.equal(readRuntimeDiagnostic({ code: 'X' })!.submission_state, 'unknown', 'legacy events without the field stay unconfirmed');
  assert.equal(resultRuntimeDiagnostic({ error: { code: 'X', diagnostic } })?.diagnostic_id, 'diag_01');
  assert.equal(resultRuntimeDiagnostic({ error: { code: 'X' }, stderr: 'raw' }), undefined);
});

test('submission state wording: only not_submitted invites a retry', () => {
  setLocale('zh-CN');
  assert.match(submissionStateText('not_submitted'), /未提交给模型.*可手动重试/);
  assert.match(submissionStateText('confirmed'), /SDK 已接收/);
  assert.doesNotMatch(submissionStateText('confirmed'), /重试/);
  assert.equal(submissionStateText('unknown'), '提交状态未确认');
});

test('a crossnode.error row keeps codes out of its summary and expands into structured facts', () => {
  const [step] = errorEvent({ code: 'DSH_SESSION_FAILED', message: 'DSH 版本不受支持', diagnostic });
  assert.equal(step.kind, 'error');
  assert.equal(step.diagnostic?.diagnostic_id, 'diag_01');
  assert.equal(step.failure?.label, 'DSH version unsupported');
  assert.equal(step.failure?.reason, 'Initialize Agent');
  assert.equal(step.detail, undefined);
  for (const text of [step.target, step.failure!.label, step.failure!.reason]) assert.doesNotMatch(text, /DSH_[A-Z_]+/);
  setLocale('zh-CN');
  const facts = Object.fromEntries(runtimeDiagnosticFacts(step.diagnostic!));
  assert.equal(facts['错误码'], 'DSH_VERSION_UNSUPPORTED / DSH_TOOLS_MODE');
  assert.equal(facts['退出码 / 信号'], '1');
  assert.match(facts['DSH 版本'], /0\.3\.0-rc\.4 \(支持 >=0\.2\.2 <0\.3\.0\)/);
  assert.match(facts['Node 版本'], /v24\.1\.0 \(要求 \^24\.22\.3/);
  assert.equal(facts['适配模板'], 'dsh-0.2');
});

test('legacy flat crossnode.error events still expand; plain legacy codes keep their old row', () => {
  const [legacy] = errorEvent({ code: 'PERSISTENT_RUNTIME_FAILED', diagnostic_version: 1, phase: 'starting_cli', underlying_code: 'ENOENT', message: '无法启动' });
  assert.equal(legacy.diagnostic?.underlying_code, 'ENOENT');
  assert.equal(legacy.diagnostic?.submission_state, 'unknown');
  assert.equal(legacy.failure?.label, 'Runtime failed');
  assert.equal(legacy.target, '无法启动');
  const [exitOnly] = errorEvent({ code: 'SOMETHING', exit_code: 3 });
  assert.equal(exitOnly.diagnostic?.exit_code, 3);
  const [plain] = errorEvent({ code: 'AUTH_REQUIRED', message: 'login' });
  assert.equal(plain.diagnostic, undefined);
  assert.equal(plain.target, 'AUTH_REQUIRED');
});

test('DSH and runtime failure codes map to fixed reasons', () => {
  setLocale('en');
  try {
    for (const code of ['PERSISTENT_RUNTIME_FAILED', 'DSH_SESSION_FAILED', 'DSH_PROFILE_INCOMPATIBLE', 'DSH_NODE_VERSION_UNSUPPORTED',
      'DSH_VERSION_UNSUPPORTED', 'DSH_INITIALIZE_TIMEOUT', 'DSH_TRANSPORT_CLOSED']) {
      const value = errorPresentation({ code, message: 'raw native text' })!;
      assert.equal(value.category, 'runtime_failed', code);
      assert.doesNotMatch(value.reason, /raw native text/);
    }
  } finally { setLocale('zh-CN'); }
});
