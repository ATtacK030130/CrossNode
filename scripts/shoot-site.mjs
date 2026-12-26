// After node scripts/build-site.mjs, run node scripts/shoot-site.mjs to retake the README's pictures
// of the website (docs/assets/{hero,tour,split,swarm,tunnel,topology,undo}-{zh,en}-{light,dark}.webp),
// the moving members-{light,dark}.webp and the site's own link preview, site/assets/og-card.png.
// --out <folder> writes there instead (stills as PNG), to look at before replacing anything.
// --only tour,hero limits the scenes. Needs FFmpeg with libwebp.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const start = new URL('../site/index.html', import.meta.url).href;
const option = (name) => {
  const at = process.argv.indexOf('--' + name);
  return at < 0 ? null : process.argv[at + 1];
};
const out = option('out');
const only = option('only')?.split(',');
const langs = option('lang')?.split(',') ?? ['zh', 'en'];
const themes = option('theme')?.split(',') ?? ['light', 'dark'];

// Hold the film at a moment, but let it run up to it, so the live glyphs and portraits are moving.
async function film(page, seconds) {
  await page.locator('.expand-desktop').click();
  await page.waitForSelector('.tour[data-view=full]');
  const seek = (value) =>
    page.locator('.film input').evaluate((el, time) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, time);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
  await seek(seconds - 0.9);
  await page.locator('.play').evaluate((el) => el.click());
  await page.waitForFunction(
    (time) => Number(document.querySelector('.film input').value) >= time,
    seconds,
    { polling: 'raf' },
  );
}

const scenes = {
  hero: {
    // The first rows are the empty space under the hidden header.
    size: [1520, 894],
    skip: 22,
    async set(page) {
      await page.addStyleTag({ content: '.top,.fan-guide{visibility:hidden}' });
      // Let the cards fan out, then point at Claude to show its route.
      await page.waitForTimeout(1300);
      await page.evaluate(() => {
        const deck = document.querySelector('.hero');
        const stage = deck.querySelector('.hero-stage');
        scrollTo({
          top: (deck.offsetHeight - stage.offsetHeight) * 0.12,
          behavior: 'instant',
        });
      });
      await page.waitForTimeout(400);
      await page.locator('.print[data-art=claude]').hover();
      await page.waitForTimeout(700);
    },
  },
  tour: { size: [1440, 762], set: (page) => film(page, 2.2) },
  split: { size: [1440, 762], set: (page) => film(page, 18) },
  swarm: { size: [1440, 762], set: (page) => film(page, 25) },
  tunnel: { size: [1440, 762], set: (page) => film(page, 40) },
  topology: {
    size: [1440, 702],
    async set(page) {
      await page.addStyleTag({ content: '.top{display:none}' });
      await page.locator('#capabilities').evaluate((el) => {
        const first = el.querySelector('h2').getBoundingClientRect();
        const last = el.querySelector('.explain').getBoundingClientRect();
        const middle = (first.top + last.bottom) / 2;
        scrollTo({ top: scrollY + middle - innerHeight / 2, behavior: 'instant' });
      });
      await page.waitForTimeout(500);
    },
  },
  undo: {
    size: [1440, 532],
    async set(page) {
      await page.addStyleTag({ content: '.top{display:none}' });
      await page.locator('#safety').evaluate((el) => {
        const box = el.getBoundingClientRect();
        scrollTo({
          top: scrollY + (box.top + box.bottom) / 2 - innerHeight / 2,
          behavior: 'instant',
        });
      });
      await page.waitForTimeout(400);
    },
  },
};

// The members strip: every portrait at work, from the site's own videos and sidebar marks.
async function membersStrip(page) {
  await page.evaluate(async () => {
    const names = [
      ['Claude', 'claude'],
      ['Codex', 'codex'],
      ['DeepSeek', 'deepseek'],
      ['Antigravity', 'antigravity'],
      ['MiniMax', 'minimax'],
      ['Grok', 'grok'],
      ['ZCode'],
      ['Pi'],
    ];
    const marks = [...document.querySelectorAll('.desktop .session')].map((el) =>
      el.querySelector('svg, img'),
    );
    const strip = document.createElement('div');
    strip.className = 'members-strip';
    for (const [i, [name, folder]] of names.entries()) {
      const cell = strip.appendChild(document.createElement('div'));
      const disc = cell.appendChild(document.createElement('span'));
      if (folder) {
        const video = disc.appendChild(document.createElement('video'));
        video.muted = true;
        video.preload = 'auto';
        video.src = 'assets/' + folder + '/working.mp4';
      } else disc.appendChild(marks[i].cloneNode(true));
      const label = cell.appendChild(document.createElement('b'));
      if (folder) label.appendChild(marks[i].cloneNode(true));
      label.append(name);
    }
    document.body.append(strip);
    await Promise.all(
      [...strip.querySelectorAll('video')].map(
        (video) =>
          new Promise((done, fail) => {
            video.oncanplaythrough = done;
            video.onerror = () => fail(new Error('Cannot play ' + video.src));
          }),
      ),
    );
  });
  await page.addStyleTag({
    content: `
      .members-strip { position: fixed; inset: 0; z-index: 99; display: grid; color: var(--ink);
        grid-template-columns: repeat(8, 1fr); align-items: center; padding: 0 14px;
        background: radial-gradient(ellipse 60% 130% at 8% 100%, #fa934d2e, transparent),
          radial-gradient(ellipse 60% 130% at 92% 0%, #a787dc33, transparent), var(--paper); }
      .members-strip div { display: grid; justify-items: center; gap: 12px; }
      .members-strip span { width: 110px; height: 110px; border-radius: 50%; overflow: hidden;
        display: grid; place-items: center; background: #fff; color: #111;
        box-shadow: 0 2px 10px #0000001f; }
      .members-strip video { width: 100%; height: 100%; object-fit: cover; }
      .members-strip span svg, .members-strip span img { width: 56px; height: 56px; }
      .members-strip b { display: flex; align-items: center; gap: 7px; font-size: 17px;
        font-weight: 600; line-height: 24px; }
      .members-strip b svg, .members-strip b img { width: 22px; height: 22px; }`,
  });
}

// One turn of the shortest portrait loop, at eight frames a second.
async function shootMembers(theme) {
  const page = await browser.newPage({
    viewport: { width: 1120, height: 190 },
    colorScheme: theme,
    reducedMotion: 'reduce',
  });
  await page.goto(start + '?lang=en');
  await page.waitForSelector('.desktop .session');
  await page.evaluate(() => document.fonts.ready);
  await membersStrip(page);
  const frames = await mkdtemp(join(temp, 'members-'));
  for (let i = 0; i < 41; i++) {
    await page.evaluate(
      (time) =>
        Promise.all(
          [...document.querySelectorAll('.members-strip video')].map(
            (video) =>
              new Promise((done) => {
                video.requestVideoFrameCallback(done);
                video.currentTime = time;
              }),
          ),
        ),
      i / 8 + 0.02,
    );
    const name = String(i).padStart(3, '0') + '.png';
    await writeFile(join(frames, name), await page.screenshot());
  }
  await page.close();
  ffmpeg(
    ...['-framerate', '8', '-i', join(frames, '%03d.png')],
    ...['-c:v', 'libwebp_anim', '-loop', '0', '-quality', '82', '-compression_level', '6'],
    join(target, 'members-' + theme + '.webp'),
  );
  console.log('members-' + theme);
}

// The link preview carries no version number, so a release does not date it.
async function shootCard() {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    colorScheme: 'light',
    reducedMotion: 'no-preference',
  });
  await page.goto(start + '?lang=en');
  await page.waitForSelector('.desktop');
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({
    content: '.fan-guide,.platform,.hub,.wires,.node-base{visibility:hidden}',
  });
  await page.waitForTimeout(1500);
  await writeFile(
    out ? join(target, 'og-card.png') : join(root, 'site/assets/og-card.png'),
    await page.screenshot(),
  );
  await page.close();
  console.log('og-card');
}

function ffmpeg(...args) {
  const run = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr || String(run.error));
}

const temp = await mkdtemp(join(tmpdir(), 'crossnode-shots-'));
const target = resolve(out ?? join(root, 'docs/assets'));
await mkdir(target, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : process.platform === 'win32'
      ? { channel: 'msedge' }
      : {}),
});
try {
  if (!only || only.includes('members')) for (const theme of themes) await shootMembers(theme);
  if (!only || only.includes('og')) await shootCard();
  for (const [name, { size, set, skip = 0 }] of Object.entries(scenes)) {
    if (only && !only.includes(name)) continue;
    for (const lang of langs)
      for (const theme of themes) {
        const page = await browser.newPage({
          viewport: { width: size[0], height: size[1] },
          colorScheme: theme,
          reducedMotion: 'no-preference',
        });
        await page.goto(start + '?lang=' + lang);
        await page.waitForSelector('.desktop');
        await page.evaluate(() => document.fonts.ready);
        await set(page);
        const file = [name, lang, theme].join('-');
        const image = await page.screenshot({
          clip: { x: 0, y: skip, width: size[0], height: size[1] - skip },
        });
        await page.close();
        if (out) {
          await writeFile(join(target, file + '.png'), image);
          continue;
        }
        await writeFile(join(temp, file + '.png'), image);
        ffmpeg(
          ...['-i', join(temp, file + '.png'), '-c:v', 'libwebp'],
          ...['-quality', '90', '-compression_level', '6'],
          join(target, file + '.webp'),
        );
        console.log(file);
      }
  }
} finally {
  await browser.close();
  await rm(temp, { recursive: true, force: true });
}
