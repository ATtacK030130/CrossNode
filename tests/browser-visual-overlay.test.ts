import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';
import { BrowserAxTracker } from '../packages/coordinator/src/browser-ax.ts';
import { BrowserLive } from '../packages/coordinator/src/browser-live.ts';
import { BrowserObserver } from '../packages/coordinator/src/browser-observer.ts';
import { executeBrowserStep } from '../packages/coordinator/src/browser-actions.ts';
import { Browsers } from '../packages/coordinator/src/browsers.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import {
  buildVisualCursorDismissScript, buildVisualCursorHideForScreenshotScript,
  buildVisualCursorRestoreAfterScreenshotScript, buildVisualCursorThinkingScript,
  buildVisualCursorUpdateScript, computeCursorGlideMs, shouldUseFastCursor,
} from '../packages/coordinator/src/browser-visual-overlay.ts';

const ctrl = 'window.__crossnodeAgentCursor';
const host = '[data-crossnode-agent-cursor="1"]';
const actor = { session_id: 'agent-visual', label: 'Gemini' };
const origin = 'https://example.org';

test('glide timing, fast overrides and distance bounds', () => {
  const start = { x: 0, y: 0 };
  for (const [x, expected] of [[5, 0], [6, 150], [300, 206], [1000, 340]] as const)
    assert.equal(computeCursorGlideMs(start, { x, y: 0 }), expected);
  assert.equal(computeCursorGlideMs(null, start), 160);
  assert.equal(computeCursorGlideMs(start, { x: 200, y: 300 }, true), 0);
  assert.equal(shouldUseFastCursor(), true);
  const keys = ['NODE_TEST_CONTEXT', 'NODE_ENV', 'CROSSNODE_FAST_CURSOR'];
  const saved = new Map(keys.map(k => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.equal(shouldUseFastCursor(), false);
    for (const k of keys) {
      process.env[k] = k === 'NODE_ENV' ? 'test' : '1';
      assert.equal(shouldUseFastCursor(), true);
      delete process.env[k];
    }
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('bundled scripts run without bundle helpers, glide in Edge, stay visible and leave AX unchanged', async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, reducedMotion: 'no-preference' });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setContent('<button>Submit</button>');
  // Inspect the closed root from the test harness only.
  await page.evaluate(`(() => {
    const attach=Element.prototype.attachShadow;
    Element.prototype.attachShadow=function(opts){
      const root=attach.call(this,opts);
      if(this.matches('${host}')) window.inspectRoot=root;
      return root;
    };
  })()`);
  const ax = new BrowserAxTracker();
  t.after(() => ax.dispose());
  const before = await ax.capture(page, 1, { include_hidden: true });
  const bundle = await build({ entryPoints: ['packages/coordinator/src/browser-visual-overlay.ts'],
    platform: 'node', format: 'esm', bundle: true, write: false, keepNames: true, minify: true });
  const engine = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.contents).toString('base64'));
  const script = engine.buildVisualCursorUpdateScript({
    mode: 'typing', label: '正在输入…', x: 785, y: 580, agentName: actor.label,
    targetBox: { left: 32, top: 63, width: 112, height: 34, radius: 8 }, autoThinkAfterMs: 100,
  });
  for (const source of [script, engine.buildLocatedVisualCursorScript({ mode: 'acting', label: '点击' }),
    engine.buildVisualCursorHideForScreenshotScript(), engine.buildVisualCursorRestoreAfterScreenshotScript(),
    engine.buildVisualCursorDismissScript(), engine.buildVisualCursorThinkingScript()])
    assert.doesNotMatch(source, /__name\s*\(/);
  const result = await page.evaluate(script) as { ok: boolean; glideMs: number };
  assert.equal(result.ok, true);
  assert.equal(result.glideMs, computeCursorGlideMs({ x: 448, y: 264 }, { x: 785, y: 580 }));
  const cursor = page.locator(host);
  assert.equal(await cursor.getAttribute('aria-hidden'), 'true');
  assert.deepEqual(await page.evaluate(`[getComputedStyle(${ctrl}.host).pointerEvents,${ctrl}.host.shadowRoot]`), ['none', null]);
  await page.waitForFunction(`${ctrl}.x>448 && ${ctrl}.x<785 && inspectRoot.querySelector('.cn-trail-dot')`,
    undefined, { timeout: 1200 });
  await page.waitForFunction(`${ctrl}.mode==='thinking'`);
  assert.deepEqual(await page.evaluate(`[${ctrl}.x,${ctrl}.y,${ctrl}.label]`), [785, 580, 'Gemini 思考中…']);
  assert.deepEqual(await page.evaluate(`(() => {
    const box=inspectRoot.querySelector('.cn-target-box').getBoundingClientRect();
    const pill=inspectRoot.querySelector('.pill').getBoundingClientRect();
    return [box.x,box.y,box.width,box.height,pill.right<=innerWidth,pill.bottom<=innerHeight,inspectRoot.querySelector('.cn-spinner').offsetWidth];
  })()`), [32, 63, 112, 34, true, true, 12]);
  const after = await ax.capture(page, 1, { include_hidden: true });
  assert.equal(after.tree, before.tree);
  assert.equal(after.text, before.text);
  assert.equal(after.refs.length, before.refs.length);
  await page.evaluate(buildVisualCursorHideForScreenshotScript());
  assert.equal(await cursor.isVisible(), false);
  await page.evaluate(buildVisualCursorHideForScreenshotScript());
  await page.evaluate(buildVisualCursorRestoreAfterScreenshotScript());
  assert.equal(await cursor.isVisible(), false);
  await page.evaluate(buildVisualCursorRestoreAfterScreenshotScript());
  assert.equal(await cursor.isVisible(), true);
  await page.waitForTimeout(2600);
  assert.equal(await page.evaluate(ctrl + '.mode'), 'thinking');
  assert.equal(await cursor.isVisible(), true);
  await page.evaluate(buildVisualCursorUpdateScript({ mode: 'acting', label: '点击', ripple: true, fastMode: true }));
  assert.equal(await page.evaluate("inspectRoot.querySelectorAll('.ring').length"), 2);
  await page.evaluate(buildVisualCursorHideForScreenshotScript());
  await page.evaluate(buildVisualCursorDismissScript());
  await page.evaluate(buildVisualCursorRestoreAfterScreenshotScript());
  assert.equal(await cursor.isVisible(), false);
  await cursor.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(ctrl), undefined);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual(await page.evaluate(buildVisualCursorUpdateScript({ mode: 'attention', label: '等待发送确认…', x: 10, y: 12 })),
    { ok: true, glideMs: 0 });
  await page.evaluate(buildVisualCursorThinkingScript('AI', undefined, 60));
  await cursor.waitFor({ state: 'detached', timeout: 1500 });
  assert.deepEqual(errors, []);
});

test('Playwright dispatch sees the arrived cursor and releaseSession only clears matching tabs', async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const browsers = new Browsers(new Artifacts(db), db);
  const tabs = await Promise.all(['first', 'second', 'other'].map(async id => {
    const page = await browser.newPage();
    await page.setContent('<button onclick="window.arrived=[window.__crossnodeAgentCursor.label,window.__crossnodeAgentCursor.x,this.getBoundingClientRect().x+this.offsetWidth/2]">Submit</button>');
    const interaction = new BrowserLive(page, id, origin, () => {});
    t.after(() => interaction.close());
    interaction.observe(id === 'other' ? { session_id: 'other' } : actor);
    browsers.live.set(id, { interaction } as Parameters<typeof browsers.live.set>[1]);
    await interaction.showThinkingCursor();
    return { page, interaction };
  }));
  const { page, interaction } = tabs[0]!;
  const observer = new BrowserObserver(page);
  const ax = new BrowserAxTracker();
  t.after(() => observer.dispose());
  t.after(() => ax.dispose());
  await executeBrowserStep({ page, observer, ax, docEpoch: () => 1, visual: {
    showVisualCursor: step => interaction.showVisualCursor({ ...step, fastMode: false }),
    showThinkingCursor: () => interaction.showThinkingCursor(),
    showAttentionCursor: label => interaction.showAttentionCursor(label),
  } }, { action: 'click', selector: 'button' });
  const [label, x, expected] = await page.evaluate<[string, number, number]>('window.arrived');
  assert.equal(label, '点击「Submit」');
  assert.ok(Math.abs(x - expected) < 1);
  await browsers.releaseSession(actor.session_id);
  for (const tab of tabs.slice(0, 2)) {
    assert.equal(tab.interaction.state().controller_session_id, null);
    await tab.page.locator(host).waitFor({ state: 'detached' });
  }
  assert.equal(tabs[2]!.interaction.state().controller_session_id, 'other');
  assert.equal(await tabs[2]!.page.locator(host).isVisible(), true);
});
