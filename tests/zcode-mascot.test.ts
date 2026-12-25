import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';
import { CLICK_SCENES, IDLE_SCENES, MASCOT_BOX, MascotMotion, idleOrder, sceneSeconds, type MascotScene } from '../packages/workbench/src/lib-zcode-mascot.ts';

const STEP = 1 / 60;
const settle = (motion: MascotMotion, what: string) => {
  let seconds = 0;
  for (; motion.moving; seconds += STEP) {
    assert.ok(seconds < 12, `${what} comes to rest`);
    const before = motion.view;
    motion.tick(STEP);
    motion.view.forEach((d, i) => {
      const was = before[i]!;
      assert.ok([d.x, d.y, d.r, d.a, d.lit].every(Number.isFinite) && d.r > 0 && d.a >= 0 && d.a <= 1.001, what);
      if (d.a > 0.05) assert.ok(d.x > MASCOT_BOX.left && d.x < MASCOT_BOX.left + MASCOT_BOX.width && d.y > MASCOT_BOX.top && d.y < MASCOT_BOX.top + MASCOT_BOX.height, `${what} leaves the canvas`);
      if (d.a > 0.3 && was.a > 0.3) assert.ok(Math.hypot(d.x - was.x, d.y - was.y) < 5, `${what} jumps`);
    });
  }
  return seconds;
};
/** The dots that are seen, whichever of them stands where. */
const seen = (motion: MascotMotion) => motion.view.filter((d) => d.a > 0.02).map((d) => `${d.x.toFixed(1)},${d.y.toFixed(1)}`).sort();
const letter = seen(new MascotMotion('z'));

test('every scene is a picture of its own that comes back to the same letter', () => {
  const motion = new MascotMotion('arrive');
  settle(motion, 'arrive');
  assert.deepEqual(seen(motion), letter);
  for (const scene of ['light', ...IDLE_SCENES, ...CLICK_SCENES] as MascotScene[]) {
    motion.go(scene);
    const seconds = settle(motion, scene);
    assert.ok(seconds >= sceneSeconds(scene), `${scene} plays to its end`);
    assert.deepEqual(seen(motion), letter, `${scene} ends as the letter`);
  }
  // A click may cut any scene short.
  for (const from of IDLE_SCENES) for (const to of CLICK_SCENES) {
    motion.go(from);
    for (let i = 0; i < 90; i++) motion.tick(STEP);
    motion.go(to);
    settle(motion, `${from} into ${to}`);
  }
});

test('typing and a near pointer move the letter only for a moment', () => {
  const motion = new MascotMotion('z');
  settle(motion, 'z');
  motion.ripple();
  assert.ok(motion.moving);
  settle(motion, 'ripple');
  motion.touch({ x: 10, y: 10 });
  settle(motion, 'a pointer that stays');
  assert.notDeepEqual(seen(motion), letter, 'the dots stay parted around it');
  motion.touch(null);
  settle(motion, 'the pointer gone');
  assert.ok(motion.view.filter((d) => d.a > 0.02).every((d) => letter.some((at) => { const [x, y] = at.split(',').map(Number); return Math.hypot(d.x - x!, d.y - y!) < 0.2; })));
});

test('left alone, a picture and a light take turns, and every picture comes before one is repeated', () => {
  const next = idleOrder(), shown = Array.from({ length: IDLE_SCENES.length * 8 }, next);
  assert.ok(shown.every((name, i) => (name === 'light') === (i % 2 === 1)));
  const pictures = shown.filter((name) => name !== 'light');
  for (let i = 0; i < pictures.length; i += IDLE_SCENES.length) assert.deepEqual(pictures.slice(i, i + IDLE_SCENES.length).sort(), [...IDLE_SCENES].sort());
  assert.ok(pictures.every((name, i) => name !== pictures[i - 1]));
});

test('ZCode stands on the composer, rests without a running frame, and a click leaves the focus in the input', { timeout: 60000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { ChatComposer } from '${source}/ui-conversation.tsx';
      import { ZcodeMascot } from '${source}/ui-zcode-mascot.tsx';
      import '${source}/styles.css';
      import '${source}/styles-theme.css';
      import '${source}/styles-chat.css';
      import '${source}/styles-redesign.css';
      createRoot(document.getElementById('root')).render(
        <div className="chat-foot" style={{ width: 700, margin: '120px auto 0' }}><ChatComposer mascot={<ZcodeMascot />} onSend={async () => true} /></div>);
    ` },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const text = (end: string) => bundle.outputFiles.find((file) => file.path.endsWith(end))!.text;
  const page = await browser.newPage({ viewport: { width: 960, height: 420 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent('<!doctype html><html data-theme="light"><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: text('.css') });
  await page.evaluate(() => {
    const real = window.requestAnimationFrame.bind(window);
    Object.assign(window, { frames: 0 });
    window.requestAnimationFrame = (callback) => { (window as unknown as { frames: number }).frames++; return real(callback); };
  });
  await page.addScriptTag({ content: text('.js'), type: 'module' });
  const frames = () => page.evaluate(() => (window as unknown as { frames: number }).frames);
  const button = page.locator('.composer-mascot-zcode > button');
  await button.waitFor();
  await page.waitForTimeout(3500);
  const before = await frames();
  await page.waitForTimeout(600);
  assert.equal(await frames(), before, 'nothing runs at rest');

  const form = (await page.locator('form.chat-composer').boundingBox())!, box = (await button.boundingBox())!;
  assert.ok(box.x >= form.x && box.x + box.width <= form.x + form.width, 'stands over the composer');
  assert.ok(Math.abs(box.y + box.height - form.y) <= 2, 'stands on its top edge: ' + JSON.stringify({ form, box }));
  const [wide, plain, room] = await page.locator('.chat-foot').evaluate((el) => {
    const slot = el.querySelector<HTMLElement>('.composer-mascot-slot')!, all = el.scrollWidth;
    slot.style.display = 'none';
    const without = el.scrollWidth;
    slot.style.display = '';
    return [all, without, el.clientWidth];
  });
  assert.ok(wide! <= Math.max(plain!, room! + 1), 'adds nothing to scroll sideways: ' + JSON.stringify({ wide, plain, room }));
  if (process.env.ZCODE_UI_SHOT) await page.screenshot({ path: process.env.ZCODE_UI_SHOT });

  await page.locator('form.chat-composer :is(textarea, [contenteditable="true"])').first().focus();
  const focused = await page.evaluateHandle(() => document.activeElement);
  await button.click();
  await page.waitForTimeout(300);
  assert.ok(await frames() > before + 5, 'a click plays a scene');
  assert.ok(await page.evaluate((el) => el !== document.body && el === document.activeElement, focused), 'the input keeps the focus');
  assert.deepEqual(errors, []);
});
