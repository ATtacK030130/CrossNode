import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSteps, resultStatus } from '../packages/workbench/src/lib-steps.ts';
import { browserToolFailure, parseToolResultJson } from '../packages/workbench/src/lib-browser-tool-error.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';

const receipt = (code: string, fields: Record<string, unknown> = {}) => ({
  execution_node_id: 'local-project', workspace_id: 'project',
  data: { id: 'op-browser', status: 'failed', result: { error: { code, message: 'Native failure message', ...fields }, files: [] } },
});

test('DSH Error-prefixed operation receipts show the actual browser failure and preserve diagnostics', () => {
  const raw = 'Error: ' + JSON.stringify(receipt('BROWSER_PAGE_CHANGED'));
  const events = [
    { sequence: 1, kind: 'native.event', payload: { native: { method: 'session.event', params: { event: {
      type: 'tool/call', data: { callId: 'click', name: 'mcp__crossnode__browser_action',
        arguments: JSON.stringify({ browser_id: 'tab', action: 'click', selector: 'button', expected_revision: 3 }) },
    } } } } },
    { sequence: 2, kind: 'native.event', payload: { native: { method: 'session.event', params: { event: {
      type: 'tool/result', data: { message: { toolCallId: 'click', isError: true, content: [{ type: 'text', text: raw }] } },
    } } } } },
  ];
  const [step] = buildSteps('dsh', events, true);
  assert.equal(step.status, 'failed');
  assert.equal(step.operationId, 'op-browser');
  assert.match(step.detail!, /Page changed.*action not performed/);
  assert.doesNotMatch(step.detail!, /execution_node_id|Error:|Native failure/);
  assert.equal(step.result, raw, 'the expanded result retains the original evidence');
  assert.deepEqual(parseToolResultJson(step.result as string), receipt('BROWSER_PAGE_CHANGED'));
});

test('nested MCP content and structured receipts retain expected and current revision metadata', () => {
  const failure = receipt('BROWSER_PAGE_CHANGED', { browser_recovery: {
    action_executed: false, expected_revision: 3, current_revision: 6, next_action: 'review_snapshot',
    snapshot: { page_revision: 6, page_changed: false, control: { mode: 'agent' } },
  } });
  for (const wrapped of [
    { result: { isError: true, content: [{ type: 'text', text: 'Error: ' + JSON.stringify(failure) }] } },
    { structuredContent: failure },
    failure,
  ]) {
    const result = resultStatus(wrapped, true);
    assert.equal(result.status, 'failed');
    assert.equal(result.operationId, 'op-browser');
    assert.match(result.detail!, /已返回新快照/);
    assert.match(result.detail!, /版本 3 → 6/);
  }
});

test('missing revision is explained and owner control never implies no effects without evidence', () => {
  assert.match(resultStatus(receipt('BROWSER_SNAPSHOT_REQUIRED'), true).detail!, /缺少页面版本.*本次未执行/);
  const owner = resultStatus(receipt('BROWSER_OWNER_CONTROLLED'), true);
  assert.match(owner.detail!, /用户正在操作浏览器/);
  assert.doesNotMatch(owner.detail!, /未执行/);
  const known = resultStatus(receipt('BROWSER_OWNER_CONTROLLED', { browser_recovery: { action_executed: false } }), true);
  assert.match(known.detail!, /本次未执行/);
});

test('owner wait takes priority over a diagnostic snapshot after a preflight rejection', () => {
  for (const code of ['BROWSER_PAGE_CHANGED', 'BROWSER_SNAPSHOT_REQUIRED']) {
    const result = resultStatus(receipt(code, { browser_recovery: {
      action_executed: false, next_action: 'wait_for_owner',
      snapshot: { page_revision: 8, page_changed: false, control: { mode: 'owner' } },
    } }), true);
    assert.match(result.detail!, /用户正在操作浏览器.*等待控制权返回/);
    assert.match(result.detail!, /本次未执行/);
    assert.doesNotMatch(result.detail!, /已返回新快照|请重新读取/);
  }
});

test('superseded recovery snapshots still require a new read', () => {
  for (const next_action of ['read_snapshot', 'review_snapshot']) {
    const result = resultStatus(receipt('BROWSER_PAGE_CHANGED', { browser_recovery: {
      action_executed: false, next_action,
      snapshot: { page_revision: 8, page_changed: true, control: { mode: 'agent' } },
    } }), true);
    assert.match(result.detail!, /请重新读取页面/);
    assert.doesNotMatch(result.detail!, /已返回新快照/);
  }
  const result = resultStatus(receipt('BROWSER_SNAPSHOT_REQUIRED', { browser_recovery: {
    action_executed: false, next_action: 'read_snapshot', snapshot: { page_revision: 8, page_changed: false },
  } }), true);
  assert.match(result.detail!, /请重新读取页面/);
  assert.doesNotMatch(result.detail!, /已返回新快照/);
});

test('unknown effects and page text cannot be reinterpreted as a rejected browser action', () => {
  const uncertain = receipt('BROWSER_PAGE_CHANGED');
  uncertain.data.status = 'unknown';
  assert.equal(browserToolFailure(uncertain), undefined);
  assert.equal(resultStatus('Error: ' + JSON.stringify(uncertain), true).status, 'incomplete');
  assert.equal(browserToolFailure({ data: { text: JSON.stringify(receipt('BROWSER_PAGE_CHANGED')), elements: [] } }), undefined);
  assert.equal(browserToolFailure('The page says BROWSER_PAGE_CHANGED'), undefined);
  assert.equal(browserToolFailure(receipt('BROWSER_EFFECT_UNKNOWN')), undefined);
  assert.match(resultStatus(receipt('BROWSER_EFFECT_UNKNOWN'), true).detail!, /BROWSER_EFFECT_UNKNOWN/);
});

test('browser error localization switches without translating the preserved raw result', () => {
  setLocale('en');
  try {
    const raw = 'Error: ' + JSON.stringify(receipt('BROWSER_PAGE_CHANGED'));
    assert.match(resultStatus(raw, true).detail!, /Page changed; action not performed/);
    assert.deepEqual(parseToolResultJson(raw), receipt('BROWSER_PAGE_CHANGED'));
  } finally { setLocale('zh-CN'); }
});

test('browser_open, browser_tabs and browser_release are classified as browser steps', () => {
  const events = [
    { sequence: 1, kind: 'native.event', payload: { native: { type: 'assistant', message: { content: [
      { type: 'tool_use', id: 't1', name: 'mcp__crossnode__browser_tabs', input: {} },
      { type: 'tool_use', id: 't2', name: 'mcp__crossnode__browser_open', input: { url: 'https://ui.shadcn.com/charts/bar', idempotency_key: 'k1' } },
      { type: 'tool_use', id: 't3', name: 'mcp__crossnode__browser_release', input: { browser_id: 'tab-1' } },
    ] } } } },
  ];
  const steps = buildSteps('claude', events, true);
  assert.deepEqual(steps.map(s => [s.kind, s.verb, s.target]), [
    ['browser', 'View tabs', ''],
    ['browser', 'Open page', 'https://ui.shadcn.com/charts/bar'],
    ['browser', 'Release browser control', 'tab-1'],
  ]);
});
