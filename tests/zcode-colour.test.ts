import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

/** Every place that wears ZCode's colour: [what, selector, property, least contrast with the page]. */
const WORN: Array<[string, string, string, number]> = [
  ['speed line', '.dashboard-speed-line', 'stroke', 7],
  ['speed area', '.dashboard-speed-area', 'fill', 0],
  ['speed companion', '.dashboard-speed-trail .dashboard-zcode path', 'fill', 7],
  ['speed badge', '.dashboard-clawd-badge .dashboard-zcode path', 'fill', 7],
  ['status words', '.turn-work', '--live-tone', 4.5],
  ['live dots', '.turn-work .zcode-dots', '--zd-base', 4.5],
  ['lit live dots', '.turn-work .zcode-dots', '--zd-lit', 7],
  ['step dot', '.turn-work', '--agent-dot', 7],
  ['letter dots', '.composer-mascot-zcode', '--zd-base', 7],
  ['lit letter dots', '.composer-mascot-zcode', '--zd-lit', 2.5],
  ['command words', 'form.chat-composer', '--cmd-ink', 7],
  ['account badge', '.mmx-voiceprint', 'color', 7],
];

test('ZCode wears the black and white of its own app in every theme', { timeout: 60000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { ChatComposer } from '${source}/ui-conversation.tsx';
      import { ZcodeMascot } from '${source}/ui-zcode-mascot.tsx';
      import { ZcodeDots } from '${source}/ui-zcode-dots.tsx';
      import { ZcodeAccountStrip } from '${source}/ui-zcode-account.tsx';
      import { ProviderMark } from '${source}/ui-provider-mark.tsx';
      import { MascotBadge, SpeedTrail } from '${source}/ui-dashboard-speed.tsx';
      import { claudeAccountSnapshots } from '${source}/lib-claude-account-cache.ts';
      import '${source}/styles.css';
      import '${source}/styles-theme.css';
      import '${source}/styles-chat.css';
      import '${source}/styles-redesign.css';
      import '${source}/styles-dashboard.css';
      import '${source}/styles-step-detail.css';
      import '${source}/styles-live-row.css';
      const account = { data: { source: 'zcode', status: 'available', plan: 'Pro' }, loading: false, error: null };
      claudeAccountSnapshots.snapshot = () => account;
      const samples = [42, 55, 48, 61, 58, 44, 66, 71, 52, 63, 58, 74];
      createRoot(document.getElementById('root')).render(
        <div style={{ width: 760, margin: '24px auto', display: 'grid', gap: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {['claude', 'codex', 'zcode', 'grok', 'dsh', 'minimax'].map((provider) => <ProviderMark key={provider} provider={provider} size={14} />)}
            <ProviderMark provider="zcode" size={44} />
            <span className="session-dashboard"><MascotBadge mascot="zcode" mood="idle" stride={0.4} /><SpeedTrail samples={samples} mascot="zcode" mood="idle" stride={0.4} /></span>
            <ZcodeAccountStrip profileId="p" />
          </div>
          <div className="turn-steps turn-work" data-provider="zcode" style={{ color: 'var(--live-tone)', display: 'flex', gap: 12 }}><ZcodeDots state="think" still /><ZcodeDots state="read" still />ZCode</div>
          <div className="chat-foot"><ChatComposer provider="zcode" mascot={<ZcodeMascot />} onSend={async () => true} /></div>
        </div>);
    ` },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic', minify: true,
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const text = (end: string) => bundle.outputFiles.find((file) => file.path.endsWith(end))!.text;
  const page = await browser.newPage({ viewport: { width: 960, height: 420 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent('<!doctype html><html data-theme="light"><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: text('.css') });
  await page.addScriptTag({ content: text('.js'), type: 'module' });
  await page.locator('.composer-mascot-zcode > button').waitFor();
  await page.waitForTimeout(3500);

  /** Computed colours as [r, g, b, a], painted so that any notation reads the same. */
  const colours = () => page.evaluate((worn) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const read = (value: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#f0f';
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const paper = read(getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
    return { paper, worn: worn.map(([, selector, property]) => {
      const el = document.querySelector(selector);
      return el ? read(getComputedStyle(el).getPropertyValue(property).trim()) : null;
    }) };
  }, WORN);
  const luminance = (c: number[]) => {
    const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: number[], b: number[]) => {
    const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (light! + 0.05) / (dark! + 0.05);
  };
  const seen: Record<string, unknown> = {};
  for (const [name, theme, scheme] of [['light', 'light', 'light'], ['dark', 'dark', 'light'], ['auto', 'auto', 'dark']] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    await page.waitForTimeout(700);
    const { paper, worn } = await colours();
    seen[name] = worn;
    worn.forEach((colour, i) => {
      const [what, , , least] = WORN[i]!;
      assert.ok(colour, `${what} is there`);
      const [r, g, b, a] = colour as [number, number, number, number];
      assert.ok(a > 0, `${what} has a colour (${name})`);
      // A faint area is read back from few levels, so its channels say little.
      if (a > 128) assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 10, `${what} is neutral (${name}): ${colour}`);
      if (least) assert.ok(contrast(colour, paper) >= least, `${what} stands out (${name}): ${contrast(colour, paper).toFixed(2)}`);
    });
    if (process.env.ZCODE_COLOUR_SHOT) await page.screenshot({ path: `${process.env.ZCODE_COLOUR_SHOT}-${name}.png` });
  }
  assert.deepEqual(seen.auto, seen.dark, 'following a dark system looks the same as choosing dark');
  assert.deepEqual(errors, []);
});
