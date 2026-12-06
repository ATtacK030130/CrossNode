import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';
import type { QuotaWindow } from '../packages/workbench/src/lib-quota-presentation.ts';
import {
  antigravityForecast,
  antigravityForecastText,
  antigravityQuotaGroups,
  antigravityWindowLabel,
  currentAntigravityGroup,
  orderAntigravityGroups,
} from '../packages/workbench/src/lib-antigravity-quota.ts';

const now = Date.parse('2026-11-17T04:00:00Z');
const at = (ms: number) => new Date(now + ms).toISOString();
const H = 3600000;
const windows: QuotaWindow[] = [
  { id: 'five_hour', scope: 'Gemini Models', unit: 'percent', used_percent: 2, window_minutes: 300, resets_at: at(3.6 * H) },
  { id: 'claude_and_gpt_models_five_hour', scope: 'Claude and GPT models', unit: 'percent', used_percent: 0, window_minutes: 300, resets_at: at(5 * H) },
  { id: 'gemini_models_weekly', scope: 'Gemini Models', unit: 'percent', used_percent: 75, window_minutes: 10080, resets_at: at(93 * H) },
  { id: 'claude_and_gpt_models_weekly', scope: 'Claude and GPT models', unit: 'percent', used_percent: 9, window_minutes: 10080, resets_at: at(97 * H) },
];

test('Antigravity windows are grouped per model family with the full scope name', () => {
  setLocale('en');
  const groups = antigravityQuotaGroups(windows);
  assert.deepEqual(
    groups.map((group) => [group.name, group.family, group.views.map((view) => antigravityWindowLabel(view, 'column'))]),
    [
      ['Claude and GPT models', 'thirdParty', ['5 hours', 'Weekly']],
      ['Gemini Models', 'gemini', ['5 hours', 'Weekly']],
    ],
  );
});

test('the current model family is listed first', () => {
  const groups = antigravityQuotaGroups(windows);
  assert.equal(currentAntigravityGroup(groups, 'gemini-4-hydrogen')?.name, 'Gemini Models');
  assert.equal(currentAntigravityGroup(groups, 'claude-sonnet-5-5')?.name, 'Claude and GPT models');
  assert.equal(currentAntigravityGroup(groups, 'unknown-model'), null);
  assert.deepEqual(
    orderAntigravityGroups(groups, 'gemini-4-hydrogen').map((group) => group.name),
    ['Gemini Models', 'Claude and GPT models'],
  );
  assert.deepEqual(
    orderAntigravityGroups(groups, 'unknown-model').map((group) => group.name),
    ['Claude and GPT models', 'Gemini Models'],
  );
});

test('the tooltip projection flags a weekly window on pace to run out before reset', () => {
  setLocale('en');
  const gemini = antigravityQuotaGroups(windows)[1]!;
  const weekly = gemini.views.find((view) => view.window.window_minutes === 10080)!;
  const forecast = antigravityForecast(weekly, now)!;
  // 75% used after 75 of 168 hours: the current pace runs out before the reset.
  assert.equal(forecast.outlook, 'exhaust');
  assert.ok(forecast.exhaustInMs! > 0 && forecast.exhaustInMs! < 93 * H);
  assert.match(antigravityForecastText(forecast), /^Runs out in ~/);
});

test('unused and already-reset windows make no projection claim', () => {
  const groups = antigravityQuotaGroups([
    { id: 'a', scope: 'Claude and GPT models', unit: 'percent', used_percent: 0, window_minutes: 300, resets_at: at(H) },
    { id: 'b', scope: 'Gemini Models', unit: 'percent', used_percent: 40, window_minutes: 300, resets_at: at(-H) },
  ]);
  assert.equal(antigravityForecast(groups[0]!.views[0]!, now)?.outlook, 'idle');
  assert.equal(antigravityForecast(groups[1]!.views[0]!, now), null);
});

test('antigravityQuotaGroups and currentAntigravityGroup classify unprefixed Argon/Carbon/Hydrogen/Neon and structured 3p/third-party scopes', () => {
  const structuredWindows: QuotaWindow[] = [
    { id: 'argon_5h', scope: 'Argon', unit: 'percent', used_percent: 10, window_minutes: 300, resets_at: at(4 * H) },
    { id: 'carbon_wk', scope: 'Carbon', unit: 'percent', used_percent: 25, window_minutes: 10080, resets_at: at(80 * H) },
    { id: 'hydrogen_5h', scope: 'Hydrogen', unit: 'percent', used_percent: 15, window_minutes: 300, resets_at: at(3 * H) },
    { id: 'neon_5h', scope: 'Neon', unit: 'percent', used_percent: 5, window_minutes: 300, resets_at: at(2 * H) },
    { id: 'third_party_3p', scope: '3p', unit: 'percent', used_percent: 30, window_minutes: 300, resets_at: at(4 * H) },
    { id: 'third_party_dash', scope: 'third-party', unit: 'percent', used_percent: 45, window_minutes: 10080, resets_at: at(90 * H) },
    { id: 'third_party_under', scope: 'third_party', unit: 'percent', used_percent: 50, window_minutes: 10080, resets_at: at(95 * H) },
  ];
  const structuredGroups = antigravityQuotaGroups(structuredWindows);
  assert.equal(structuredGroups.length, 7);
  assert.deepEqual(
    Object.fromEntries(structuredGroups.map((group) => [group.name, group.family])),
    {
      Argon: 'gemini',
      Carbon: 'gemini',
      Hydrogen: 'gemini',
      Neon: 'gemini',
      '3p': 'thirdParty',
      'third-party': 'thirdParty',
      third_party: 'thirdParty',
    },
  );

  // Models without a `gemini` prefix still match the Gemini family group.
  const baseGroups = antigravityQuotaGroups(windows);
  for (const model of ['Argon', 'argon-pro', 'Carbon', 'carbon-2', 'Hydrogen', 'hydrogen-fast', 'Neon', 'neon-lite']) {
    assert.equal(currentAntigravityGroup(baseGroups, model)?.name, 'Gemini Models', `model=${model}`);
    assert.equal(orderAntigravityGroups(baseGroups, model)[0]?.name, 'Gemini Models', `order model=${model}`);
  }
  for (const model of ['3p', '3p-sonnet', 'third-party', 'third_party', 'Third Party']) {
    assert.equal(currentAntigravityGroup(baseGroups, model)?.name, 'Claude and GPT models', `model=${model}`);
    assert.equal(orderAntigravityGroups(baseGroups, model)[0]?.name, 'Claude and GPT models', `order model=${model}`);
  }

  // Structured scope pairs (`Argon` + `3p`) pair cleanly with unprefixed models and third-party labels.
  const structuredPair = antigravityQuotaGroups([
    { id: 'pair_3p', scope: '3p', unit: 'percent', used_percent: 20, window_minutes: 300, resets_at: at(4 * H) },
    { id: 'pair_argon', scope: 'Argon', unit: 'percent', used_percent: 40, window_minutes: 300, resets_at: at(3 * H) },
  ]);
  assert.equal(currentAntigravityGroup(structuredPair, 'Hydrogen')?.name, 'Argon');
  assert.equal(currentAntigravityGroup(structuredPair, 'third-party')?.name, '3p');
  assert.deepEqual(
    orderAntigravityGroups(structuredPair, 'Neon').map((group) => group.name),
    ['Argon', '3p'],
  );
});
