import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

/** Each agent's progress colour: [light, dark]. Antigravity is a blend, given by its two ends. */
const COLOURS: Record<string, [string[], string[]]> = {
  claude: [['#c96442'], ['#d97757']],
  codex: [['#10a37f'], ['#3fcf9f']],
  antigravity: [['#3056d3', '#6d4ee0'], ['#8fb0ff', '#b49cff']],
  dsh: [['#4d6bfe'], ['#7b93ff']],
  minimax: [['#eb2c6b'], ['#ff5c93']],
  grok: [['#0a0a0a'], ['#e8e9ec']],
  zcode: [['#0b0c0d'], ['#eceeee']],
};
const PROVIDERS = Object.keys(COLOURS);

type Rgb = [number, number, number];
const hex = (value: string): Rgb => [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)) as Rgb;
const rgb = (value: string): Rgb => value.match(/[\d.]+/g)!.slice(0, 3).map(Number) as Rgb;
const luminance = (colour: Rgb) => {
  const [r, g, b] = colour.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light! + 0.05) / (dark! + 0.05);
};

test('task checklist progress wears the colour of its agent, while failed, interrupted and skipped look the same for all', { timeout: 60000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { PlanCard } from '${source}/ui-plan.tsx';
      import '${source}/styles.css';
      import '${source}/styles-theme.css';
      import '${source}/styles-chat.css';
      import '${source}/styles-redesign.css';
      import '${source}/styles-step-detail.css';
      const plan = (id, statuses) => ({ id, sequence: 1, scope: 'session', items: statuses.map((status, i) => ({ key: id + i, text: 'Step ' + status, status })) });
      const running = ['completed', 'completed', 'in_progress', 'failed', 'skipped', 'pending'];
      const Agent = ({ provider }) => (
        <div data-agent={provider ?? 'unknown'} style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
          <b>{provider ?? 'unknown'}</b>
          <div data-case="live"><PlanCard provider={provider} plan={plan('live', running)} live docked /></div>
          <div data-case="stopped"><PlanCard provider={provider} plan={plan('stopped', ['in_progress'])} live={false} interrupted docked open /></div>
          <div data-case="folded"><PlanCard provider={provider} plan={plan('folded', ['completed'])} live={false} docked /></div>
        </div>);
      createRoot(document.getElementById('root')).render(
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, padding: 16 }}>
          {[...${JSON.stringify(PROVIDERS)}, undefined].map((provider) => <Agent key={provider ?? 'unknown'} provider={provider} />)}
        </div>);
    ` },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const text = (end: string) => bundle.outputFiles.find((file) => file.path.endsWith(end))!.text;
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent('<!doctype html><html data-theme="light"><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: text('.css') });
  await page.addScriptTag({ content: text('.js'), type: 'module' });
  await page.locator('[data-agent="unknown"] [data-case="folded"] .turn-plan').waitFor();

  const read = (agent: string) => page.evaluate((name) => {
    const root = document.querySelector(`[data-agent="${name}"]`)!;
    const ring = (selector: string) => {
      const el = root.querySelector(selector + ' .turn-plan-ring')!;
      const style = getComputedStyle(el);
      return { fill: style.fill, stroke: style.stroke };
    };
    /** The colours a paint shows: its own, or the stops of the blend it points to. */
    const shown = (paint: string) => {
      const id = paint.match(/url\("?#([^")]+)/)?.[1];
      if (!id) return [paint];
      return [...document.getElementById(id)!.querySelectorAll('stop')].map((stop) => getComputedStyle(stop).stopColor);
    };
    const live = (status: string) => ring(`[data-case="live"] [data-status="${status}"]`);
    return {
      progress: [
        live('completed').fill, live('completed').stroke, live('in_progress').stroke,
        ring('[data-case="folded"] .turn-plan-head-mark').fill,
      ].map(shown),
      shared: [live('failed'), live('skipped'), live('pending').stroke, ring('[data-case="stopped"] [data-status="interrupted"]')],
      paper: getComputedStyle(root.querySelector('.turn-plan')!).backgroundColor,
      tick: getComputedStyle(root.querySelector('.turn-plan-check')!).stroke,
    };
  }, agent);

  for (const [name, theme, scheme, at] of [['light', 'light', 'light', 0], ['dark', 'dark', 'light', 1], ['auto', 'auto', 'dark', 1]] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await page.waitForTimeout(700);
    const unknown = await read('unknown');
    for (const provider of PROVIDERS) {
      const seen = await read(provider);
      const expected = COLOURS[provider]![at].map(hex);
      for (const paint of seen.progress) assert.deepEqual(paint.map(rgb), expected, `${provider} progress (${name})`);
      assert.deepEqual(seen.shared, unknown.shared, `${provider} keeps the shared status colours (${name})`);
      for (const colour of expected) {
        assert.ok(contrast(colour, rgb(seen.paper)) >= 3, `${provider} ring stands out (${name}): ${contrast(colour, rgb(seen.paper)).toFixed(2)}`);
        assert.ok(contrast(colour, rgb(seen.tick)) >= 3, `${provider} tick stands out (${name}): ${contrast(colour, rgb(seen.tick)).toFixed(2)}`);
      }
    }
    const claude = hex(COLOURS.claude![0 + at]![0]!);
    assert.notDeepEqual(rgb(unknown.progress[0]![0]!), claude, `an unknown agent does not borrow Claude's orange (${name})`);
    if (process.env.PLAN_COLOUR_SHOT) await page.screenshot({ path: `${process.env.PLAN_COLOUR_SHOT}-${name}.png` });
  }
  assert.deepEqual(errors, []);
});
