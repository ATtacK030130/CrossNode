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
  tightestQuotaSegment: <T extends { level?: string | null; pending?: boolean }>(
    segments: readonly T[],
  ) => T | null;
  SWARM_TELEMETRY_RESERVE_HEIGHT: number;
  SWARM_TELEMETRY_MIN_HEIGHT: number;
  placeSwarmTelemetryPopover: (input: {
    anchor: PopoverRect;
    panel: { width: number; height: number };
    viewport: { width: number; height: number };
    side?: 'above' | 'below';
    margin?: number;
    gap?: number;
    reserveHeight?: number;
    minHeight?: number;
  }) => PopoverPlacement & { side: 'above' | 'below'; maxHeight: number };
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
  tightestQuotaSegment,
  SWARM_TELEMETRY_RESERVE_HEIGHT,
  SWARM_TELEMETRY_MIN_HEIGHT,
  placeSwarmTelemetryPopover,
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

test('a wide window-level panel opened from the right-hand Swarm pane extends left past the pane edge', () => {
  // Roster avatar near the right edge of a 1680px window; the Swarm pane starts around x=1210.
  const placed = helpers.computeSwarmTelemetryPopoverPosition({
    anchor: { left: 1314, top: 560, right: 1396, bottom: 650, width: 82, height: 90 },
    panel: { width: 640, height: 460 },
    viewport: { width: 1680, height: 1017 },
  });
  assert.equal(placed.left, 1396 - 640);
  assert.ok(placed.left < 1210, 'crosses the Swarm pane left edge');
  assert.ok(placed.left + 640 <= 1680 - 8);
});

// The roster avatar in the user's 1688×1017 window sits low in the right-hand Swarm pane.
const ROSTER_ANCHOR = { left: 1314, top: 560, right: 1396, bottom: 650, width: 82, height: 90 };
const WINDOW = { width: 1688, height: 1017 };

test('a still-loading card reserves room, so it opens on the side that fits the loaded card', () => {
  // While loading the card is only ~300px tall and would fit below (351px of room) — but the
  // loaded card is ~520px, so choosing "below" would force a flip or a cramped scroll later.
  const placed = helpers.placeSwarmTelemetryPopover({
    anchor: ROSTER_ANCHOR,
    panel: { width: 640, height: 300 },
    viewport: WINDOW,
  });
  assert.equal(placed.side, 'above');
  assert.equal(placed.bottom, 1017 - 560 + 8);
  assert.equal(placed.top, undefined);
  assert.equal(placed.maxHeight, 560 - 8 - 8);
  assert.equal(placed.left, 1396 - 640);
});

test('once the side is locked, content height never moves the card', () => {
  const at = (height: number) =>
    helpers.placeSwarmTelemetryPopover({
      anchor: ROSTER_ANCHOR,
      panel: { width: 640, height },
      viewport: WINDOW,
      side: 'above',
    });
  const first = at(180);
  for (const height of [260, 420, 520, 700, 900]) {
    assert.deepEqual(at(height), first, `height ${height}`);
  }
  // Same for a card that opened below a high anchor (the spotlight "Status" button).
  const status = { left: 1300, top: 400, right: 1360, bottom: 428, width: 60, height: 28 };
  const below = (height: number) =>
    helpers.placeSwarmTelemetryPopover({ anchor: status, panel: { width: 640, height }, viewport: WINDOW, side: 'below' });
  assert.equal(below(200).top, 436);
  assert.deepEqual(below(200), below(560));
});

test('an unlocked card prefers below, then above, then the roomier side, never leaving the window', () => {
  const high = { left: 1300, top: 120, right: 1360, bottom: 150, width: 60, height: 30 };
  assert.equal(helpers.placeSwarmTelemetryPopover({ anchor: high, panel: { width: 640, height: 500 }, viewport: WINDOW }).side, 'below');

  // Short window: neither side fits 440px, so the roomier side wins and the card scrolls inside.
  const short = { width: 1200, height: 600 };
  const mid = { left: 900, top: 330, right: 980, bottom: 380, width: 80, height: 50 };
  const cramped = helpers.placeSwarmTelemetryPopover({ anchor: mid, panel: { width: 640, height: 500 }, viewport: short });
  assert.equal(cramped.side, 'above');
  assert.equal(cramped.maxHeight, 330 - 8 - 8);

  // A locked side whose anchor scrolled to the window edge keeps a usable minimum height.
  const atBottom = { left: 900, top: 580, right: 980, bottom: 598, width: 80, height: 18 };
  const pinned = helpers.placeSwarmTelemetryPopover({ anchor: atBottom, panel: { width: 640, height: 500 }, viewport: short, side: 'below' });
  assert.equal(pinned.top, 600 - 8 - helpers.SWARM_TELEMETRY_MIN_HEIGHT);
  assert.equal(pinned.maxHeight, helpers.SWARM_TELEMETRY_MIN_HEIGHT);
});

test('tightestQuotaSegment headlines the window closest to its limit', () => {
  const pick = helpers.tightestQuotaSegment;
  assert.equal(pick([]), null);
  assert.equal(
    pick([
      { id: '5h', level: 'normal' },
      { id: 'week', level: 'full' },
      { id: 'other', level: 'high' },
    ])?.id,
    'week',
  );
  assert.equal(pick([{ id: 'a', level: 'normal' }, { id: 'b', level: 'normal' }])?.id, 'a');
  assert.equal(pick([{ id: 'p', level: 'full', pending: true }, { id: 'n', level: 'normal' }])?.id, 'n');
});

test('summary strip + two detail columns, collapsing to one column in narrow windows', () => {
  assert.match(tsxSource, /className="swarm-telemetry-kpis"/);
  assert.equal((tsxSource.match(/className="swarm-telemetry-kpi"/g) ?? []).length, 4);
  assert.equal((tsxSource.match(/className="swarm-telemetry-col dashboard-usage-panel"/g) ?? []).length, 2);
  assert.doesNotMatch(tsxSource, /swarm-telemetry-footer/);
  assert.match(cssSource, /grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, 1fr\)/);
  assert.match(cssSource, /@container swarm-telemetry \(max-width: 520px\)/);
});

test('the card stays hidden until its first reading settles, then fades in and eases later size changes', () => {
  assert.match(tsxSource, /SWARM_TELEMETRY_REVEAL_GRACE_MS = \d+/);
  assert.match(tsxSource, /visibility: position && revealed \? 'visible' : 'hidden'/);
  assert.match(tsxSource, /data-revealed=\{position && revealed \? 'true' : undefined\}/);
  // Height easing is off while hidden, so the first load settles before the reveal.
  assert.match(tsxSource, /<SmoothHeight className="swarm-telemetry-smooth" enabled=\{revealed\}>/);
  // The side is locked at reveal and only a window resize may re-choose it.
  assert.match(tsxSource, /if \(revealed\) lockedSideRef\.current = next\.side;/);
  assert.match(tsxSource, /const replaceOnResize = \(\) => \{\s*lockedSideRef\.current = null;/);
  assert.match(cssSource, /\[data-revealed='true'\] \{\s*animation: swarm-telemetry-enter/);
  assert.match(cssSource, /@keyframes swarm-telemetry-enter/);
  // Reduced motion turns the entrance off.
  assert.match(cssSource, /prefers-reduced-motion: reduce\)[\s\S]*\[data-revealed='true'\][\s\S]*animation: none/);
});

test('content does not rise or drop after the reveal: no stale-only rows while refreshing, skeleton reserves the loaded height', () => {
  // A remembered reading is shown as-is during the open-time refresh, so the stale-only notes
  // (which would vanish a moment later and drop the bottom-anchored card) never appear.
  assert.match(tsxSource, /const showRetainedAsIs = Boolean\(current\?\.loading && !current\?\.error && retained\);/);
  assert.match(tsxSource, /const data = showRetainedAsIs \? retained : current\?\.data;/);
  // The first-load skeleton reserves the last loaded body height, so the arrival is a fill-in.
  assert.match(tsxSource, /SWARM_TELEMETRY_DEFAULT_BODY_RESERVE = \d+/);
  assert.match(tsxSource, /const awaitingFirstReading = !data && Boolean\(current\?\.loading\);/);
  assert.match(tsxSource, /minHeight: settledBodyHeight \?\? SWARM_TELEMETRY_DEFAULT_BODY_RESERVE/);
  assert.match(tsxSource, /if \(data && height > 0\) settledBodyHeight = height;/);
});

test('an opened context detail group is capped in popovers and scrolls inside, the sidebar keeps the full list', () => {
  const ctxCss = fs.readFileSync(path.resolve('packages/workbench/src/styles-context-breakdown.css'), 'utf8');
  assert.match(
    ctxCss,
    /\.ctx-breakdown\[data-variant='popover'\] \.ctx-detail-items \{\s*max-height: calc\(6\.5 \* 16px[^;]*;\s*overflow-y: auto;/,
  );
  assert.doesNotMatch(ctxCss, /\[data-variant='sidebar'\] \.ctx-detail-items \{[^}]*max-height/);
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

  // Required CSS sizing constraints: sized by the window, not the Swarm side pane
  assert.match(cssSource, /width:\s*min\(640px,\s*calc\(100vw - 16px\)\)/);
  assert.match(cssSource, /max-height:\s*min\(86vh,\s*720px,\s*var\(--swarm-telemetry-avail, 100vh\)\)/);
  assert.match(cssSource, /overflow-y:\s*auto/);
  assert.match(cssSource, /overflow-x:\s*hidden/);

  // Strictly forbidden patterns across both TSX and CSS
  assert.doesNotMatch(tsxSource, /auto_compact/i);
  assert.doesNotMatch(cssSource, /auto_compact/i);
  assert.doesNotMatch(tsxSource, /scale\(\s*0\.85\s*\)/);
  assert.doesNotMatch(cssSource, /scale\(\s*0\.85\s*\)/);
  assert.doesNotMatch(cssSource, /transform:\s*scale\(/);
});
