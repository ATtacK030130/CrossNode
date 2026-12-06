import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationActivity, recordedActivity, type ActivityView, type StartupEvent } from '../packages/workbench/src/lib-agent-activity.ts';
import { compactDuration, responseElapsed } from '../packages/workbench/src/lib-conversation-timing.ts';
import { queueShortLabel, type QueueBlocker } from '../packages/workbench/src/lib-connections.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';

test('the status-strip clock uses fixed-width English units in every locale', () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    setLocale(locale);
    try {
      assert.equal(compactDuration(0), '0s');
      assert.equal(compactDuration(35_400), '35s');
      assert.equal(compactDuration(60_000), '1m 00s');
      assert.equal(compactDuration((12 * 60 + 5) * 1000), '12m 05s');
      assert.equal(compactDuration(3_600_000), '1h 00m 00s');
      assert.equal(compactDuration((80 * 60 + 5) * 1000), '1h 20m 05s');
      assert.equal(compactDuration(-5000), '0s');
    } finally { setLocale('zh-CN'); }
  }
});

test('elapsed reply time is null when lifecycle timestamps cannot be trusted', () => {
  const accepted_at = '2026-12-01T10:00:00.000Z';
  assert.equal(responseElapsed({ status: 'running', accepted_at }, Date.parse(accepted_at) + 4200), 4200);
  assert.equal(responseElapsed({ status: 'succeeded', accepted_at, finished_at: '2026-12-01T10:00:03.000Z' }), 3000);
  assert.equal(responseElapsed({ status: 'running', accepted_at: null }), null);
  assert.equal(responseElapsed({ status: 'succeeded', accepted_at, finished_at: '2026-12-01T09:00:00.000Z' }), null);
});

const start = '2026-12-01T10:00:00.000Z';
const phases = ['starting', 'queued', 'connecting_node', 'preparing_runtime', 'validating_message', 'configuring_permissions',
  'preparing_bridge', 'forking_session', 'starting_cli', 'initializing_agent', 'restoring_session', 'submitting_message',
  'reusing_runtime', 'compacting_context', 'recovering_compact', 'recovering_runtime', 'syncing_runtime', 'transferring_images',
  'waiting_model', 'thinking', 'responding', 'reading', 'searching', 'editing', 'running_command', 'testing', 'building',
  'browsing', 'waiting_approval', 'waiting_input', 'cancelling', 'finishing'];
const stages = ['checking_previous_runtime', 'previous_runtime_checked', 'replacing_runtime', 'previous_runtime_stopped',
  'checking_execution_environment', 'checking_components', 'uploading_components', 'verifying_components', 'components_reused',
  'components_uploaded', 'preparing_remote_runtime', 'starting_worker', 'waiting_worker_ready', 'worker_ready',
  'preparing_turn_files', 'turn_files_ready'];
const reasons = ['GLOBAL_CAPACITY', 'NODE_CAPACITY', 'PROVIDER_CAPACITY', 'PROJECT_CAPACITY', 'AGENT_RUNTIME_BUSY',
  'NODE_CPU_PRESSURE', 'WAITING_TURN', 'CHECKOUT_WRITE_LEASE_BUSY', 'CHECKOUT_LEASE_DRAINING', 'CHECKOUT_UNAVAILABLE',
  'SWARM_WORKER_CAP'];
const blocker: QueueBlocker = {
  owner_kind: 'session', owner_id: 's', checkout_id: 'primary', lease_state: 'active', drain_reason: null,
  since: null, session_status: 'running', conversation_id: 'c',
  conversation_title: '一个很长很长的会话标题，用来确认顶栏不会把它带进去', needs_owner_reconcile: false,
};
const strip = (activity: ActivityView | null) => activity?.short ?? activity?.label ?? '';
const stageEvent = (stage: string, payload: Record<string, unknown> = {}): StartupEvent =>
  ({ sequence: 1, session_id: 'session-a', kind: 'session.preparation', payload: { stage, elapsed_ms: 0, ...payload }, created_at: start });
const preparing = { status: 'running', session: { id: 'session-a', runtime: { activity: { phase: 'preparing_runtime', updated_at: start } } } };

function stripTexts(): string[] {
  const texts = phases.map((phase) => strip(recordedActivity({ phase, updated_at: start })));
  for (const tool of ['documents_read', 'images_read', 'video_frames']) texts.push(strip(recordedActivity({ phase: 'reading', tool })));
  for (const tool of [undefined, 'documents_read']) for (const transfer_state of ['receiving', 'waiting_connection'])
    for (const sizes of [{}, { received_bytes: 1_258_291 }, { received_bytes: 1_258_291, total_bytes: 3_565_158 }])
      texts.push(strip(recordedActivity({ phase: 'transferring_images', tool, transfer_state, ...sizes })));
  for (const stage of stages) texts.push(strip(conversationActivity(preparing, undefined, [stageEvent(stage)])));
  texts.push(strip(conversationActivity(preparing, undefined,
    [stageEvent('uploading_components', { transferred_bytes: 999_999, total_bytes: 1_000_000 })])));
  for (const reason of reasons) for (const holder of [null, blocker, { ...blocker, needs_owner_reconcile: true }])
    texts.push(queueShortLabel({ state: 'queued', reason, blocker: holder }));
  for (const flag of ['waiting_for_input', 'waiting_for_approval', 'inactivity_warning'])
    texts.push(strip(conversationActivity({ status: 'running', session: { id: 'session-a', runtime: { [flag]: true } } })));
  return texts;
}

// Width beside a 1h+ clock is about 95px at 12px: 7 Han characters, or 16 Latin characters.
const hanWidth = (text: string) => [...text].reduce((sum, char) =>
  sum + (/\s/u.test(char) ? 0.25 : /[㐀-鿿豈-￯]/u.test(char) ? 1 : 0.5), 0);

test('every status-strip activity fits beside a running clock without truncation', () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    setLocale(locale);
    try {
      const texts = stripTexts();
      assert.ok(texts.length > 80 && texts.every(Boolean), 'every reachable state yields text');
      for (const text of texts) {
        if (locale === 'en') assert.ok(text.length <= 16, `${JSON.stringify(text)} is ${text.length} characters`);
        else assert.ok(hanWidth(text) <= 7, `${JSON.stringify(text)} is ${hanWidth(text)} Han widths`);
        assert.doesNotMatch(text, /…|一个很长/u);
      }
    } finally { setLocale('zh-CN'); }
  }
});

test('short copy keeps the complete label for timelines and badges', () => {
  setLocale('en');
  try {
    const approval = recordedActivity({ phase: 'waiting_approval', updated_at: start })!;
    assert.equal(approval.label, 'Checking execution permissions');
    assert.equal(approval.short, 'Checking perms');
    const transfer = recordedActivity({ phase: 'transferring_images', tool: 'documents_read', transfer_state: 'receiving',
      received_bytes: 512, total_bytes: 2048 })!;
    assert.equal(transfer.short, 'Doc 25%');
    assert.match(transfer.label, /Received/);
    assert.equal(queueShortLabel({ state: 'queued', reason: 'CHECKOUT_WRITE_LEASE_BUSY', blocker }), 'Workspace busy');
  } finally { setLocale('zh-CN'); }
  assert.equal(queueShortLabel({ state: 'queued', reason: 'CHECKOUT_LEASE_DRAINING', blocker }), '等待收尾');
  assert.equal(queueShortLabel({ state: 'queued', reason: 'CHECKOUT_LEASE_DRAINING', blocker: { ...blocker, needs_owner_reconcile: true } }), '待确认释放');
});
