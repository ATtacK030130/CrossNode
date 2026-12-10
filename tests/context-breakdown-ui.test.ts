import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import {
  CONTEXT_DISPLAY_PREF_KEY,
  OVERVIEW_SECTION_IDS,
  contextDisplayPrefStore,
  defaultContextDisplayPref,
  getContextDisplayPref,
  parseContextDisplayPref,
  resetContextDisplayPref,
  setContextDisplayLocation,
  setOverviewSectionCollapsed,
  setQuotaDisplayLocation,
} from '../packages/workbench/src/lib-context-display-pref.ts';
import type { AutoCompactOption, AutoCompactSetting } from '../packages/workbench/src/ui-context-breakdown.tsx';

interface ContextBreakdownHelpers {
  buildAutoCompactPresets: (windowTokens: number | null | undefined) => AutoCompactOption[];
  formatCompactTokens: (tokens: number, locale: 'zh-CN' | 'zh-TW' | 'en') => string;
  autoCompactSelection: (setting: AutoCompactSetting | null | undefined) => string;
  autoCompactFromSelection: (value: string) => AutoCompactSetting;
}

const panelPath = path.resolve('packages/workbench/src/ui-context-breakdown.tsx');
const panelSource = fs.readFileSync(panelPath, 'utf8');

/**
 * Load the pure exported helpers straight out of `ui-context-breakdown.tsx` via Node's built-in
 * `stripTypeScriptTypes`, so this test never pulls in JSX, CSS, React or the DOM.
 */
function loadHelpers(): ContextBreakdownHelpers {
  const startMarker = '// --- context-breakdown-helpers:start ---';
  const endMarker = '// --- context-breakdown-helpers:end ---';
  const start = panelSource.indexOf(startMarker);
  const end = panelSource.indexOf(endMarker);
  assert.ok(start !== -1 && end > start, 'Expected context-breakdown-helpers section in ui-context-breakdown.tsx');
  const slice = panelSource.slice(start, end);
  const stripped = stripTypeScriptTypes(slice, { mode: 'strip' }).replace(/^export\s+/gm, '');
  const body = `${stripped}\nreturn {
    buildAutoCompactPresets,
    formatCompactTokens,
    autoCompactSelection,
    autoCompactFromSelection,
  };`;
  return new Function(body)() as ContextBreakdownHelpers;
}

const helpers = loadHelpers();

test('context display preference falls back to defaults for unreadable or foreign values', () => {
  const defaults = defaultContextDisplayPref();
  assert.deepEqual(parseContextDisplayPref(null), defaults);
  assert.deepEqual(parseContextDisplayPref(undefined), defaults);
  assert.deepEqual(parseContextDisplayPref('not json'), defaults);
  assert.deepEqual(parseContextDisplayPref('[]'), defaults);
  assert.deepEqual(parseContextDisplayPref('null'), defaults);
  assert.deepEqual(parseContextDisplayPref('42'), defaults);
  assert.equal(defaults.contextDisplayLocation, 'both');
  assert.equal(defaults.quotaDisplayLocation, 'both');
  assert.deepEqual(defaults.overviewCollapsedSections, ['connectors']);
});

test('context display preference keeps valid values and drops unknown ones', () => {
  const parsed = parseContextDisplayPref(
    JSON.stringify({
      contextDisplayLocation: 'sidebar',
      quotaDisplayLocation: 'popover',
      overviewCollapsedSections: ['changes', 'nope', 'environment', 'changes'],
    }),
  );
  assert.equal(parsed.contextDisplayLocation, 'sidebar');
  assert.equal(parsed.quotaDisplayLocation, 'popover');
  // Canonical order, no duplicates, unknown ids dropped.
  assert.deepEqual(parsed.overviewCollapsedSections, ['environment', 'changes']);
});

test('context display preference rejects a wrong-typed location and section list', () => {
  const parsed = parseContextDisplayPref(
    JSON.stringify({
      contextDisplayLocation: 'nowhere',
      quotaDisplayLocation: 7,
      overviewCollapsedSections: 'context',
    }),
  );
  assert.equal(parsed.contextDisplayLocation, 'both');
  assert.equal(parsed.quotaDisplayLocation, 'both');
  assert.deepEqual(parsed.overviewCollapsedSections, ['connectors']);
});

test('context display preference store updates and toggles sections', () => {
  resetContextDisplayPref();
  assert.deepEqual(getContextDisplayPref(), defaultContextDisplayPref());

  setContextDisplayLocation('sidebar');
  setQuotaDisplayLocation('popover');
  assert.equal(getContextDisplayPref().contextDisplayLocation, 'sidebar');
  assert.equal(getContextDisplayPref().quotaDisplayLocation, 'popover');

  setOverviewSectionCollapsed('context', true);
  assert.deepEqual(getContextDisplayPref().overviewCollapsedSections, ['context', 'connectors']);
  setOverviewSectionCollapsed('connectors', false);
  assert.deepEqual(getContextDisplayPref().overviewCollapsedSections, ['context']);

  // A no-op write keeps the same object identity, so subscribers do not re-render.
  const before = contextDisplayPrefStore.get();
  setOverviewSectionCollapsed('context', true);
  assert.equal(contextDisplayPrefStore.get(), before);

  resetContextDisplayPref();
  assert.deepEqual(getContextDisplayPref(), defaultContextDisplayPref());
});

test('the preference storage key and section ids are stable', () => {
  assert.equal(CONTEXT_DISPLAY_PREF_KEY, 'crossnode.contextDisplayPref.v1');
  assert.deepEqual(
    [...OVERVIEW_SECTION_IDS],
    ['environment', 'context', 'connectors', 'outputs', 'background', 'changes'],
  );
});

test('auto-compact presets hide thresholds larger than the model window', () => {
  assert.deepEqual(
    helpers.buildAutoCompactPresets(200_000).map((option) => option.value),
    ['default', 'window:100000', 'window:200000', 'off'],
  );
  const fullLadder = [
    'default',
    'window:100000',
    'window:200000',
    'window:400000',
    'window:600000',
    'window:1000000',
    'off',
  ];
  assert.deepEqual(helpers.buildAutoCompactPresets(null).map((option) => option.value), fullLadder);
  assert.deepEqual(helpers.buildAutoCompactPresets(1_000_000).map((option) => option.value), fullLadder);
  // A window smaller than the smallest preset leaves only the model default and off.
  assert.deepEqual(helpers.buildAutoCompactPresets(50_000).map((option) => option.value), ['default', 'off']);
  // Garbage never invents a preset and never hides the whole ladder.
  assert.deepEqual(helpers.buildAutoCompactPresets(Number.NaN).map((option) => option.value), fullLadder);
  assert.deepEqual(helpers.buildAutoCompactPresets(-1).map((option) => option.value), fullLadder);

  const presets = helpers.buildAutoCompactPresets(200_000);
  assert.deepEqual(presets[0], { value: 'default', mode: 'default', windowTokens: null });
  assert.deepEqual(presets[1], { value: 'window:100000', mode: 'window', windowTokens: 100_000 });
  assert.deepEqual(presets.at(-1), { value: 'off', mode: 'off', windowTokens: null });
});

test('compact token formatting reads in 万 for Chinese and K/M for English', () => {
  assert.equal(helpers.formatCompactTokens(100_000, 'zh-CN'), '10万');
  assert.equal(helpers.formatCompactTokens(200_000, 'zh-CN'), '20万');
  assert.equal(helpers.formatCompactTokens(1_000_000, 'zh-CN'), '100万');
  assert.equal(helpers.formatCompactTokens(150_000, 'zh-CN'), '15万');
  assert.equal(helpers.formatCompactTokens(9_500, 'zh-CN'), '9500');
  assert.equal(helpers.formatCompactTokens(100_000, 'zh-TW'), '10万');
  assert.equal(helpers.formatCompactTokens(100_000, 'en'), '100K');
  assert.equal(helpers.formatCompactTokens(1_000_000, 'en'), '1M');
  assert.equal(helpers.formatCompactTokens(1_500_000, 'en'), '1.5M');
  assert.equal(helpers.formatCompactTokens(9_500, 'en'), '9.5K');
  assert.equal(helpers.formatCompactTokens(-5, 'zh-CN'), '0');
  assert.equal(helpers.formatCompactTokens(Number.NaN, 'en'), '0');
});

test('auto-compact selection round-trips through the dropdown value', () => {
  assert.equal(helpers.autoCompactSelection(null), 'default');
  assert.equal(helpers.autoCompactSelection(undefined), 'default');
  assert.equal(helpers.autoCompactSelection({ mode: 'default' }), 'default');
  assert.equal(helpers.autoCompactSelection({ mode: 'off' }), 'off');
  assert.equal(helpers.autoCompactSelection({ mode: 'window', window_tokens: 200_000 }), 'window:200000');
  // An unusable window value falls back to the model default instead of a broken option.
  assert.equal(helpers.autoCompactSelection({ mode: 'window' }), 'default');
  assert.equal(helpers.autoCompactSelection({ mode: 'window', window_tokens: 0 }), 'default');
  assert.equal(helpers.autoCompactSelection({ mode: 'window', window_tokens: Number.NaN }), 'default');

  assert.deepEqual(helpers.autoCompactFromSelection('default'), { mode: 'default' });
  assert.deepEqual(helpers.autoCompactFromSelection('off'), { mode: 'off' });
  assert.deepEqual(helpers.autoCompactFromSelection('window:400000'), { mode: 'window', window_tokens: 400_000 });
  assert.deepEqual(helpers.autoCompactFromSelection('window:abc'), { mode: 'default' });
  assert.deepEqual(helpers.autoCompactFromSelection('window:0'), { mode: 'default' });
  assert.deepEqual(helpers.autoCompactFromSelection('nonsense'), { mode: 'default' });
});
