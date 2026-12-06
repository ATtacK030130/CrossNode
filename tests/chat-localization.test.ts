import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from '../packages/workbench/src/lib-i18n.ts';
import { liveLabels } from '../packages/workbench/src/lib-chat-i18n.ts';
import { recordedActivity } from '../packages/workbench/src/lib-agent-activity.ts';
import {
  responseDuration,
  responseTiming,
} from '../packages/workbench/src/lib-conversation-timing.ts';
import {
  quotaSummary,
  quotaWindowLabel,
  type QuotaWindow,
} from '../packages/workbench/src/lib-quota-presentation.ts';

test('chat labels and durations switch both ways without module reloads', () => {
  try {
    setLocale('zh-CN');
    assert.equal(recordedActivity({ phase: 'thinking' })?.label, '思考中');
    assert.equal(responseDuration(61000), '1 分 1 秒');
    setLocale('en');
    assert.equal(recordedActivity({ phase: 'thinking' })?.label, 'Thinking');
    assert.equal(recordedActivity({ phase: 'thinking' })?.phase, 'thinking');
    assert.equal(responseDuration(3661000), '1h 1m 1s');
    assert.equal(responseTiming({ status: 'unknown' }).label, 'Duration unknown');
    setLocale('zh-CN');
    assert.equal(recordedActivity({ phase: 'thinking' })?.label, '思考中');
  } finally {
    setLocale('zh-CN');
  }
});

test('static label collections remain live while array methods and keys stay usable', () => {
  const labels = liveLabels(() => ({ read: t('读取', 'Read') }));
  const choices = liveLabels(() => [['read', t('读取', 'Read')]] as const);
  try {
    setLocale('en');
    assert.deepEqual(Object.entries(labels), [['read', 'Read']]);
    assert.deepEqual(
      choices.map((choice) => choice[1]),
      ['Read'],
    );
    assert.deepEqual([...choices], [['read', 'Read']]);
    setLocale('zh-CN');
    assert.equal(labels.read, '读取');
    assert.equal(choices[0][0], 'read');
    assert.equal(choices[0][1], '读取');
  } finally {
    setLocale('zh-CN');
  }
});

test('quota UI localizes fallback labels without rewriting provider-owned labels', () => {
  const window = {
    label: '我的额度名称',
    unit: 'percent',
    remaining: 42,
    used_percent: 58,
  } as QuotaWindow;
  try {
    setLocale('en');
    assert.equal(quotaWindowLabel(window), '我的额度名称');
    assert.equal(quotaSummary([]).detail, 'Quota not loaded');
    assert.equal(quotaSummary([window, window]).value, '42%');
    assert.equal(quotaSummary([window, window]).detail, '我的额度名称 · Left 42%');
  } finally {
    setLocale('zh-CN');
  }
});
