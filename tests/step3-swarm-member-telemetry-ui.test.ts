import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import type {
  PopoverPlacement,
  PopoverRect,
} from '../packages/workbench/src/ui-swarm-member-telemetry.tsx';

interface TelemetryHelpers {
  SWARM_PROVIDER_LABELS: Readonly<Record<string, string>>;
  swarmProviderLabel: (provider: string) => string;
  swarmQuotaRefreshTimeoutMs: (provider: string | null | undefined) => number;
  formatSwarmMemberModelEffort: (
    model: string | null | undefined,
    effort: string | null | undefined,
  ) => string | null;
  POPOVER_VIEWPORT_MARGIN: number;
  POPOVER_ANCHOR_GAP: number;
  WORKING_POLL_INTERVAL_MS: number;
  computeSwarmTelemetryPopoverPosition: (input: {
    anchor: PopoverRect;
    panel: { width: number; height: number };
    viewport: { width: number; height: number };
    margin?: number;
    gap?: number;
  }) => PopoverPlacement;
}

const tsxPath = path.resolve('packages/workbench/src/ui-swarm-member-telemetry.tsx');
const cssPath = path.resolve('packages/workbench/src/styles-swarm-member-telemetry.css');
const tsxSource = fs.readFileSync(tsxPath, 'utf8');
const cssSource = fs.readFileSync(cssPath, 'utf8');

/**
 * Load pure exported helpers from `ui-swarm-member-telemetry.tsx` via Node's built-in
 * `stripTypeScriptTypes` (zero CSS/DOM imports, zero child-process spawn).
 */
function loadHelpers(): TelemetryHelpers {
  const startMarker = '// --- swarm-member-telemetry-helpers:start ---';
  const endMarker = '// --- swarm-member-telemetry-helpers:end ---';
  const start = tsxSource.indexOf(startMarker);
  const end = tsxSource.indexOf(endMarker);
  assert.ok(
    start !== -1 && end > start,
    'Expected swarm-member-telemetry-helpers block in ui-swarm-member-telemetry.tsx',
  );
  const slice = tsxSource.slice(start, end);
  const stripped = stripTypeScriptTypes(slice, { mode: 'strip' }).replace(/^export\s+/gm, '');
  const body = `${stripped}
return {
  SWARM_PROVIDER_LABELS,
  swarmProviderLabel,
  swarmQuotaRefreshTimeoutMs,
  formatSwarmMemberModelEffort,
  POPOVER_VIEWPORT_MARGIN,
  POPOVER_ANCHOR_GAP,
  WORKING_POLL_INTERVAL_MS,
  computeSwarmTelemetryPopoverPosition,
};`;
  const runner = new Function(body);
  return runner() as TelemetryHelpers;
}

const helpers = loadHelpers();

const ALL_SEVEN_PROVIDERS = [
  'claude',
  'codex',
  'antigravity',
  'dsh',
  'minimax',
  'grok',
  'zcode',
] as const;

test('swarmProviderLabel covers all 7 providers and normalizes case/whitespace safely', () => {
  const expected: Record<(typeof ALL_SEVEN_PROVIDERS)[number], string> = {
    claude: 'Claude',
    codex: 'Codex',
    antigravity: 'Antigravity',
    dsh: 'DeepSeek',
    minimax: 'MiniMax',
    grok: 'Grok',
    zcode: 'ZCode',
  };

  for (const provider of ALL_SEVEN_PROVIDERS) {
    assert.equal(helpers.swarmProviderLabel(provider), expected[provider], `provider ${provider}`);
    assert.equal(
      helpers.swarmProviderLabel(`  ${provider.toUpperCase()}  `),
      expected[provider],
      `normalized provider ${provider}`,
    );
  }

  assert.equal(helpers.swarmProviderLabel('custom-agent'), 'custom-agent');
  assert.equal(helpers.swarmProviderLabel('   '), 'Unknown');
});

test('swarmQuotaRefreshTimeoutMs preserves 52000ms for Antigravity and 30000ms for all other providers', () => {
  assert.equal(helpers.swarmQuotaRefreshTimeoutMs('antigravity'), 52000);
  assert.equal(helpers.swarmQuotaRefreshTimeoutMs('  ANTIGRAVITY '), 52000);

  for (const provider of ['claude', 'codex', 'dsh', 'minimax', 'grok', 'zcode'] as const) {
    assert.equal(helpers.swarmQuotaRefreshTimeoutMs(provider), 30000, `timeout for ${provider}`);
  }
  assert.equal(helpers.swarmQuotaRefreshTimeoutMs(null), 30000);
  assert.equal(helpers.swarmQuotaRefreshTimeoutMs(undefined), 30000);
});

test('formatSwarmMemberModelEffort formats compact model and reasoning effort', () => {
  assert.equal(helpers.formatSwarmMemberModelEffort('claude-opus-4-6', 'high'), 'claude-opus-4-6 · high');
  assert.equal(helpers.formatSwarmMemberModelEffort('gpt-5.4', null), 'gpt-5.4');
  assert.equal(helpers.formatSwarmMemberModelEffort('  ', 'medium'), 'medium');
  assert.equal(helpers.formatSwarmMemberModelEffort(null, undefined), null);
});

test('computeSwarmTelemetryPopoverPosition clamps cleanly across SplitWorkspace edges and narrow viewports', () => {
  const { computeSwarmTelemetryPopoverPosition } = helpers;

  // Standard placement below anchor with room
  const below = computeSwarmTelemetryPopoverPosition({
    anchor: { left: 100, top: 80, right: 160, bottom: 112, width: 60, height: 32 },
    panel: { width: 356, height: 320 },
    viewport: { width: 1280, height: 800 },
  });
  assert.equal(below.left, 100);
  assert.equal(below.top, 120);
  assert.equal(below.bottom, undefined);

  // Near right edge (e.g., SplitWorkspace right Swarm pane): shifts left inside viewport
  const rightEdge = computeSwarmTelemetryPopoverPosition({
    anchor: { left: 1180, top: 90, right: 1250, bottom: 122, width: 70, height: 32 },
    panel: { width: 356, height: 320 },
    viewport: { width: 1280, height: 800 },
  });
  assert.ok(rightEdge.left >= 8);
  assert.ok(rightEdge.left + 356 <= 1280 - 8);
  assert.equal(rightEdge.left, 1250 - 356);

  // Near bottom edge: flips above anchor using `bottom`
  const bottomEdge = computeSwarmTelemetryPopoverPosition({
    anchor: { left: 200, top: 700, right: 260, bottom: 732, width: 60, height: 32 },
    panel: { width: 356, height: 320 },
    viewport: { width: 1280, height: 800 },
  });
  assert.equal(bottomEdge.top, undefined);
  assert.equal(bottomEdge.bottom, 800 - 700 + 8);
  assert.ok(bottomEdge.left >= 8 && bottomEdge.left + 356 <= 1280 - 8);

  // Ultra-narrow viewport (smaller than panel width): never negative left or top
  const narrow = computeSwarmTelemetryPopoverPosition({
    anchor: { left: 4, top: 200, right: 44, bottom: 232, width: 40, height: 32 },
    panel: { width: 356, height: 500 },
    viewport: { width: 320, height: 420 },
  });
  assert.equal(narrow.left, 8);
  assert.equal(narrow.top, 8);

  // Anchor beyond left edge (scrolled off-screen): clamps to left margin
  const offLeft = computeSwarmTelemetryPopoverPosition({
    anchor: { left: -40, top: 100, right: 10, bottom: 130, width: 50, height: 30 },
    panel: { width: 356, height: 240 },
    viewport: { width: 900, height: 700 },
  });
  assert.equal(offLeft.left, 8);
});

test('static source invariants: reuses dashboard sections, swarm telemetry RPC contract, 52000ms timeout, no auto_compact, no scale(0.85)', () => {
  // Reuses dashboard sections from ./ui-dashboard-sections.tsx
  assert.match(tsxSource, /from\s+['"]\.\/ui-dashboard-sections\.tsx['"]/);
  assert.match(tsxSource, /\buseDashboardDerived\b/);
  assert.match(tsxSource, /<DashboardContextSection\b/);
  assert.match(tsxSource, /derived\.showQuota\s*&&\s*\(\s*<DashboardQuotaSection\b/);
  assert.match(tsxSource, /<DashboardCacheSection\b/);
  assert.match(tsxSource, /<DashboardSpeedSection\b/);

  // Backend integration parameters: dashboard.get with swarm_id, swarm_member_name, trigger: 'popover_open'
  assert.match(tsxSource, /read\(\s*'dashboard\.get'/);
  assert.match(tsxSource, /\bswarm_id:\s*swarmId\b/);
  assert.match(tsxSource, /\bswarm_member_name:\s*member\.name\b/);
  assert.match(tsxSource, /trigger:\s*'popover_open'/);

  // Quota refresh integration & preserved Antigravity 52000ms timeout
  assert.match(tsxSource, /'dashboard\.quota\.refresh'/);
  assert.match(tsxSource, /antigravity'\s*\?\s*52000\s*:\s*30000/);

  // Exported signature
  assert.match(tsxSource, /export interface SwarmMemberTelemetryPopoverProps\b/);
  assert.match(tsxSource, /export function SwarmMemberTelemetryPopover\b/);
  assert.match(tsxSource, /export function swarmProviderLabel\b/);

  // Portal into document.body & keyboard/outside dismissal
  assert.match(tsxSource, /createPortal\(/);
  assert.match(tsxSource, /document\.body/);
  assert.match(tsxSource, /event\.key === 'Escape'/);
  assert.match(tsxSource, /pointerdown/);

  // Required CSS sizing constraints
  assert.match(cssSource, /width:\s*min\(356px,\s*calc\(100vw - 16px\)\)/);
  assert.match(cssSource, /max-height:\s*min\(76vh,\s*620px\)/);
  assert.match(cssSource, /overflow-y:\s*auto/);
  assert.match(cssSource, /overflow-x:\s*hidden/);

  // Strictly forbidden patterns across both TSX and CSS
  assert.doesNotMatch(tsxSource, /auto_compact/i);
  assert.doesNotMatch(cssSource, /auto_compact/i);
  assert.doesNotMatch(tsxSource, /scale\(\s*0\.85\s*\)/);
  assert.doesNotMatch(cssSource, /scale\(\s*0\.85\s*\)/);
  assert.doesNotMatch(cssSource, /transform:\s*scale\(/);
});
