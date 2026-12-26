// After node scripts/build-site.mjs, run node scripts/test-site.mjs.
// Use the portable file entry so a dependency on the dev server breaks this test.
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright-core';

const start = new URL('../site/index.html', import.meta.url).href;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : process.platform === 'win32'
      ? { channel: 'msedge' }
      : {}),
});
const errors = new Set();

async function open(width, height, mobile = false, motion = 'reduce') {
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: 'light',
    reducedMotion: motion,
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.add(msg.text());
  });
  page.on('pageerror', (err) => errors.add(err.message));
  page.on('requestfailed', (req) => {
    // Turning to the next card cancels a portrait that is still loading. A missing file
    // fails with another error and is still reported.
    if (req.resourceType() === 'media' && req.failure()?.errorText === 'net::ERR_ABORTED') return;
    errors.add(req.url());
  });
  page.on('request', (req) => {
    if (/^https?:/.test(req.url())) errors.add(req.url());
  });
  page.setDefaultTimeout(5000);
  await page.goto(start);
  await page.waitForSelector('.desktop');
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function layout(page) {
  const sizes = [320, 390, 540, 720, 721, 768, 940, 981, 1024, 1081, 1280, 1440, 1920];
  for (const width of sizes) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    const issues = await page.evaluate(() => {
      const nodes = document.querySelectorAll(
        'body,.mast,.titlebar,.agent-line,.lower,.desktop,.scene-nav,.receipt,.try-addon,.routes,.faces',
      );
      const warnings = [...nodes]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.className || e.tagName);
      // Check all six transformed corners against both text and actions in
      // either composition, including the narrow title / fan / CTA layout.
      const cards = Array.from(document.querySelectorAll('.fan .print'));
      if (cards.length !== 6) warnings.push('Card count');
      const title = document.querySelector('.headline').getBoundingClientRect();
      const cluster = document.querySelector('.download-cluster').getBoundingClientRect();
      for (const card of cards) {
        const bounds = card.getBoundingClientRect();
        if (
          bounds.top < title.bottom ||
          (bounds.bottom > cluster.top && bounds.top < cluster.bottom) ||
          bounds.left < 0 ||
          bounds.right > innerWidth
        )
          warnings.push('hero ' + card.dataset.art);
      }
      return warnings;
    });
    assert.deepEqual(issues, [], 'Unexpected overlap at ' + width + 'px: ' + issues);
  }
}

// Exercise real motion in addition to the static/reduced-motion paths above.
// Scrubbing uses the same native range input a visitor sees. No clock override.
async function checkTour() {
  const page = await open(1440, 900, false, 'no-preference');
  const desktop = page.locator('.desktop');
  const slider = page.locator('.film input');
  const field = page.locator('.desktop > .sheet input');
  const position = () => slider.evaluate((el) => Number(el.value));
  const waitAfter = async (time) =>
    page.waitForFunction(
      (value) => Number(document.querySelector('.film input').value) > value,
      time,
    );
  const seek = async (time) => {
    await slider.evaluate((el, seconds) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, seconds);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, time);
    await page.waitForSelector('.desktop[data-playback="paused"]');
  };
  const image = () =>
    page.locator('.landscape').evaluate((el) => {
      const data = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
      return data.reduce((n, v) => Math.imul(n ^ v, 16777619) >>> 0, 2166136261);
    });
  const scrollIn = () =>
    page.locator('#tour').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await scrollIn();
  await waitAfter(0.25);
  const first = await image();
  await waitAfter((await position()) + 0.22);
  assert.notEqual(await image(), first);
  await page.locator('.play').click();
  await page.waitForSelector('.desktop[data-playback="paused"]');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.desktop video')].every((v) => v.paused),
  );
  const stopped = await position();
  const still = await image();
  await page.waitForTimeout(220);
  assert.equal(await image(), still);
  assert.equal(await position(), stopped);
  await seek(4.7);
  await page.waitForSelector('.pick-ref');
  await page.waitForSelector('.demo-pointer');
  await seek(6.8);
  assert.match(await page.locator('.entry .ink-trail').textContent(), /@e4/);
  assert.equal(await field.inputValue(), '');
  await seek(9.7);
  await page.waitForSelector('.steered-note');
  const day = await image();
  await seek(13.8);
  await page.waitForSelector('.journal.dusk');
  assert.notEqual(await image(), day);
  for (const [time, target] of [
    [20, '.peer .telemetry'],
    [24, '.worker-2[aria-pressed=true]'],
    [31.9, '.console .beam'],
    [36, '.console button'],
    [39, '.browser'],
  ]) {
    await seek(time);
    await page.waitForSelector(target);
    assert.equal(await page.locator('.aux').evaluate((el) => getComputedStyle(el).opacity), '1');
  }
  assert.match(await page.locator('.forward-note').textContent(), /linux-us.*SSH/);
  await seek(9.7);
  assert.equal(await image(), day);
  await page.locator('.play').click();
  await waitAfter(10);
  await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  await page.waitForSelector('.desktop.paused', { state: 'attached' });
  const away = await position();
  await page.waitForTimeout(210);
  assert.equal(await position(), away);
  await scrollIn();
  await waitAfter(away + 0.1);
  assert.ok((await position()) < away + 1);
  await seek(14.6);
  await page.locator('.play').click();
  await field.fill('Keep my note');
  await page.waitForTimeout(560);
  assert.equal(await desktop.getAttribute('data-playback'), 'manual');
  assert.equal(await desktop.getAttribute('data-scene'), '0');
  assert.equal(await field.inputValue(), 'Keep my note');
  await page.locator('.again').click();
  await waitAfter(0.1);
  await page.locator('.cover').click();
  assert.match(await field.inputValue(), /^@e4.*Keep my note/);
  await page.locator('.again').click();
  await seek(2);
  for (const width of [390, 720, 721, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    await seek(6.6);
    await page.waitForSelector('.desktop > .sheet .entry .ink-trail');
    await seek(13.7);
    await page.waitForSelector('.journal.dusk');
    await page.waitForFunction(() => {
      const el = document.querySelector('.landscape');
      return el?.getContext('2d').getImageData(2, 2, 1, 1).data[2] > 0;
    });
    assert.equal(await page.locator('.aux').evaluate((el) => getComputedStyle(el).opacity), '1');
    await seek(20);
    await page.waitForSelector('.peer .telemetry');
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
  }
  await page.close();

  const phone = await open(390, 844, true, 'no-preference');
  await phone.locator('#tour').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await phone.waitForSelector('.desktop[data-chat=true] .composer');
  await phone.locator('.composer input').tap();
  await phone.locator('.composer input').fill('My draft');
  await phone.locator('.mobile-toggle button').nth(1).tap();
  await phone.locator('.cover').tap();
  assert.match(await phone.locator('.composer input').inputValue(), /^@e4.*My draft/);
  await phone.locator('.again').tap();
  await phone.waitForSelector('.desktop[data-playback=playing]');
  await phone.emulateMedia({ reducedMotion: 'reduce' });
  await phone.waitForSelector('.desktop[data-playback=paused]');
  await phone.close();
}

// Measured from the Windows workbench with a simulated project using 100% zoom.
// The 480px dock includes 8px of outer space. The chat reserves 12px for scrolling.
async function checkNativeSize() {
  const page = await open(1366, 768);
  await page.locator('.scene-nav button').last().click();
  await page.waitForSelector('.xterm-screen');
  const desktop = page.locator('.desktop'),
    draft = page.locator('.desktop>.sheet input');
  await draft.fill('Keep my SSH notes');
  await page.locator('.expand-desktop').click();
  await page.waitForSelector('.tour[data-view=full]');
  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
    [1920, 1080],
    [1190, 586],
  ]) {
    await page.setViewportSize({ width, height });
    const sheet = width - 248 - 480 - 8;
    // The 40px title bar, then the site's own 50px route strip.
    const top = 90;
    const column = Math.min(760, sheet - 2 - 48 - 12);
    const sizes = await page.evaluate(() => {
      const box = (selector) => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        return [x, y, width, height].map(Math.round);
      };
      return {
        stage: box('.desktop'),
        rail: box('.rail'),
        bar: box('.titlebar'),
        sheet: box('.sheet'),
        tool: box('.terminal-pane'),
        composer: box('.composer'),
        terminal: box('.terminal-canvas'),
        avatar: box('.ts-avatar'),
        overflow: document.body.scrollWidth - innerWidth,
      };
    });
    assert.deepEqual(sizes.stage, [0, 0, width, height]);
    assert.deepEqual(sizes.bar, [0, 0, width, 40]);
    assert.deepEqual(sizes.rail, [0, top, 248, height - top]);
    assert.deepEqual(sizes.sheet, [248, top, sheet, height - top - 8]);
    assert.deepEqual(sizes.tool, [width - 480, top, 472, height - top - 8]);
    assert.deepEqual(sizes.composer, [248 + (sheet - 12 - column) / 2, height - 99, column, 48]);
    assert.deepEqual(sizes.terminal, [width - 479, top + 79, 470, height - top - 117]);
    assert.equal(sizes.avatar[2], column <= 559 ? 64 : 74);
    assert.equal(sizes.overflow, 0);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  const slider = page.locator('.dock-divider');
  await slider.press('ArrowLeft');
  assert.equal((await page.locator('.aux').boundingBox()).width, 488);
  await slider.press('Home');
  assert.equal((await page.locator('.aux').boundingBox()).width, 472);
  await page.locator('.player-toggle').click();
  await page.waitForSelector('.player .film');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.tour[data-view=full][data-controls=false]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.tour[data-view=page]');
  assert.equal(await draft.inputValue(), 'Keep my SSH notes');
  await page.locator('.win-ctrl[data-action=minimize]').click();
  assert.equal(await desktop.isVisible(), false);
  await page.locator('.restore-desk').click();
  assert.equal(await draft.inputValue(), 'Keep my SSH notes');
  await page.goto(start + '#workbench');
  await page.waitForSelector('.tour[data-view=full]');
  await page.close();
}

// Use real native wheel and touch input. Dispatching synthetic 'wheel' events
// doesn't exercise the browser's choice of scroll container.
async function checkScrollExperience() {
  const page = await open(1440, 900, false, 'no-preference');
  const turn = page.locator('#tour');
  const entry = page.locator('.scroll-switch');
  const clock = () => page.locator('.film input').evaluate((el) => +el.value);
  const frame = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  const align = async () => {
    await turn.evaluate((e) => e.scrollIntoView({ behavior: 'instant' }));
    await frame();
  };
  const pos = () => page.evaluate(() => scrollY);
  const jump = async (y) => {
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), y);
    await frame();
  };
  const seek = async (seconds) =>
    page.locator('.film input').evaluate((el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, seconds);
  const wheel = async (selector, dy) => {
    const rect = await page.locator(selector).first().boundingBox();
    await page.mouse.move(rect.x + rect.width * 0.4, rect.y + rect.height * 0.5);
    await page.mouse.wheel(0, dy);
  };
  const travels = async (sel, dy) => {
    const before = await pos();
    await wheel(sel, dy);
    await page.waitForFunction(({ before, dy }) => (scrollY - before) * Math.sign(dy) > 20, {
      before,
      dy,
    });
    await frame();
  };
  const fan = () =>
    page.locator('.print').evaluateAll((prints) =>
      prints.map((el) => {
        const r = el.getBoundingClientRect();
        const center = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return [el.style.transform, Math.round(r.x), center?.closest('.print')?.dataset.art];
      }),
    );
  const { startY, arc } = await page.evaluate(() => {
    const deck = document.querySelector('.hero');
    const stage = deck.querySelector('.hero-stage');
    return {
      startY: Math.round(deck.getBoundingClientRect().top + scrollY - parseFloat(getComputedStyle(stage).top)),
      arc: deck.offsetHeight - stage.offsetHeight,
    };
  });
  await jump(startY + arc * 0.25);
  const near = await fan();
  await jump(startY + arc);
  const far = await fan();
  assert.equal(new Set(far.map((r) => r[2])).size, 6);
  assert.ok(far[0][1] < near[0][1] - 60);
  await jump(startY + arc * 0.25);
  assert.deepEqual(await fan(), near);
  await jump(startY + arc);
  const card = page.locator('.print[data-art=claude]');
  await card.click();
  await page.waitForSelector('dialog [data-member=claude]');
  // The viewer follows the fan from left to right.
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('dialog [data-member=antigravity]');
  await page.keyboard.press('Escape');
  assert.equal(await pos(), startY + arc);
  await align();
  await page.waitForFunction(
    () => document.querySelector('.desktop .member-portrait video')?.readyState >= 3,
  );
  await seek(4.7);
  await travels('.transcript', 125);
  await align();
  await travels('.journal-window', -135);
  await align();
  await seek(35);
  await page.waitForSelector('.xterm-screen');
  await travels('.tty-wrap', 130);
  await align();
  await seek(5);
  await entry.click();
  await page.waitForSelector('.tour[data-following=true]');
  const origin = await pos();
  const start = await clock();
  await wheel('.transcript', 850);
  await page.waitForSelector('.desktop[data-scene="1"] .peer');
  await wheel('.transcript', -850);
  await page.waitForFunction(
    (start) => Math.abs(+document.querySelector('.film input').value - start) < 0.1,
    start,
  );
  assert.ok(Math.abs((await pos()) - origin) < 2);
  await page.keyboard.press('Escape');
  await frame();
  assert.equal(await turn.getAttribute('data-following'), 'false');
  assert.ok(Math.abs((await turn.boundingBox()).y) < 2);

  await page.locator('.task-browser-viewport-presets button').nth(1).click();
  assert.equal(await turn.getAttribute('data-engaged'), 'true');
  const y = await pos();
  await wheel('.journal-window', 130);
  await page.waitForFunction(() => document.querySelector('.journal-window').scrollTop > 0);
  assert.equal(await pos(), y);
  await page.keyboard.press('Escape');
  await travels('.journal-window', 150);
  await align();
  await seek(41);
  await entry.click();
  await wheel('.transcript', 300);
  await page.waitForSelector('.tour[data-following=false]');
  await frame();
  assert.ok((await turn.boundingBox()).y < -60, 'last wheel continues down the page');
  await align();
  await seek(1);
  await entry.click();
  await wheel('.journal-window', -240);
  await page.waitForSelector('.tour[data-following=false]');
  await frame();
  assert.ok((await turn.boundingBox()).y > 60, 'first wheel continues up the page');
  await page.close();

  const phone = await open(390, 844, true, 'no-preference');
  const touch = await phone.context().newCDPSession(phone);
  const swipe = async () => {
    const y = (await phone.locator('.journal-window').boundingBox()).y + 163;
    const move = (type, dy) =>
      touch.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: 160, y: y - dy }],
      });
    await move('touchStart', 0);
    for (let i = 1; i <= 7; i++) {
      await move('touchMove', i * 18);
      await phone.waitForTimeout(28);
    }
    await phone.waitForTimeout(110);
    await move('touchEnd', 126);
  };
  await phone.locator('#tour').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await phone.locator('.film input').evaluate((el) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 11.4);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await phone.waitForSelector('.journal-window');
  const top = await phone.evaluate(() => scrollY);
  await swipe();
  await phone.waitForFunction((y) => scrollY > y + 40, top);
  assert.equal(await phone.locator('#tour').getAttribute('data-engaged'), 'false');
  await phone.locator('#tour').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await phone.locator('.scroll-switch').tap();
  await phone.waitForSelector('.tour[data-following=true]');
  await swipe();
  await phone.waitForFunction(() => +document.querySelector('.film input').value > 12);
  await phone.locator('.scroll-switch').tap();
  await phone.waitForSelector('.tour[data-following=false]');
  await phone.close();
}

async function checkReadmeLinks() {
  const page = await open(1280, 800, false, 'no-preference');
  for (const [scene, target] of [
    ['split', '.peer .telemetry'],
    ['swarm', '.swarm .worker-2[aria-pressed=true]'],
    ['ssh', '.terminal .tty-link'],
  ]) {
    await page.goto(start + '?lang=en&scene=' + scene + '#tour');
    await page.waitForSelector(target);
    assert.equal(await page.locator('.desktop').getAttribute('data-playback'), 'paused');
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  }
  await page.locator('.terminal .tty-link').click();
  await page.waitForSelector('.browser .landscape');
  assert.match(await page.locator('.forward-note').textContent(), /linux-us.*SSH/);
  await page.goto(start + '?scene=swarm#tour');
  await page.locator('.swarm .worker-1').click();
  assert.match(await page.locator('.report').textContent(), /Codex/);
  await page.close();

  const phone = await open(390, 844, true);
  for (const name of ['grok', 'claude', 'codex', 'deepseek', 'antigravity', 'minimax']) {
    await phone.goto(start + '#card-' + name);
    const id = name === 'deepseek' ? 'dsh' : name;
    const card = phone.locator('#cards[data-art=' + id + '] .mcard-box');
    await card.waitFor();
    const bounds = await card.boundingBox();
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 844, name + ' card in view');
  }
  await phone.locator('#cards .mcard-box').tap();
  await phone.waitForSelector('#cards[data-art=minimax] .mcard-box[data-side=back]');
  await phone.close();
}

// Each member owns one interval of ordinary page scroll. Verify both directions,
// a high-velocity pass, explicit selection, and release into the next section.
async function checkCollection() {
  const page = await open(1440, 900, false, 'no-preference');
  const members = ['claude', 'codex', 'dsh', 'antigravity', 'minimax', 'grok'];
  const section = page.locator('#cards');
  const slot = '#cards .card-layer:not([inert])';
  const select = async (i) => {
    await page.waitForSelector('#cards[data-art="' + members[i] + '"]');
    await page.waitForSelector('#cards .departing', { state: 'detached' });
    assert.equal(
      await section.locator('.roster button').nth(i).getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(
      await section.locator('.member-count strong').textContent(),
      String(i + 1).padStart(2, '0'),
    );
    assert.equal(
      await page.locator(slot + ' .showcase').getAttribute('data-member'),
      members[i] === 'dsh' ? 'deepseek' : members[i],
    );
    assert.equal(await section.locator('.mcard-box').count(), 1);
  };
  await section.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  const step = await section.evaluate(
    (el) => (el.offsetHeight - el.querySelector('.collection-stage').offsetHeight) / 6,
  );
  await select(0);
  const box = await section.locator('.mcard-box').boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.wheel(0, step * 0.5);
  const turn = async (delta, i) => {
    await page.mouse.wheel(0, delta);
    await select(i);
  };
  for (let i = 1; i < members.length; i++) await turn(step, i);
  await page.mouse.wheel(0, step);
  await page.waitForFunction(
    () => document.querySelector('#install').getBoundingClientRect().top < innerHeight,
  );
  await turn(-step, 5);
  for (let i = 4; i >= 0; i--) await turn(-step, i);
  await section.evaluate((el) => {
    window.seenCards = [el.dataset.art];
    new MutationObserver(() => window.seenCards.push(el.dataset.art)).observe(el, {
      attributeFilter: ['data-art'],
    });
  });
  await turn(step * 5, 5);
  assert.deepEqual(await page.evaluate(() => window.seenCards), members);
  await section.locator('.roster button').nth(1).click();
  await select(1);
  await section.locator('.mcard-box').click();
  await page.waitForSelector('#cards [data-side="back"]');
  await section.locator('.state-row .textlink').click();
  await page.waitForSelector('dialog [data-member="codex"]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog', { state: 'detached' });
  await turn(step, 2);
  await page.waitForSelector('#cards [data-side="front"]');
  await page.close();

  const phone = await open(390, 844, true, 'no-preference');
  const touch = await phone.context().newCDPSession(phone);
  await phone.locator('#cards .roster button').first().tap();
  await phone.waitForSelector('#cards[data-art="claude"]');
  const finger = (type, y) =>
    touch.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: 175, y }],
    });
  await finger('touchStart', 625);
  for (let n = 1; n <= 10; n++) {
    await finger('touchMove', 625 - 32 * n);
    await phone.waitForTimeout(20);
  }
  await phone.waitForTimeout(150);
  await finger('touchEnd', 305);
  await phone.waitForSelector('#cards[data-art="codex"]');
  await phone.waitForSelector('#cards .departing', { state: 'detached' });
  for (const [width, height] of [
    [390, 844],
    [375, 667],
    [320, 568],
    [844, 390],
    [568, 320],
  ]) {
    await phone.setViewportSize({ width, height });
    await phone.locator('#cards .roster button').nth(3).tap();
    await phone.waitForSelector('#cards[data-art="antigravity"]');
    await phone.waitForSelector('#cards .departing', { state: 'detached' });
    const clipped = await phone.evaluate(() => {
      const edge = document.querySelector('.top').getBoundingClientRect().bottom;
      return ['h2', '.roster', '.mcard-box', '.mcard-caption', '.state-row'].filter((selector) => {
        const r = document.querySelector('#cards ' + selector).getBoundingClientRect();
        return (
          !r.height ||
          r.top < edge - 1 ||
          r.bottom > innerHeight + 1 ||
          r.left < 0 ||
          r.right > innerWidth
        );
      });
    });
    assert.deepEqual(clipped, [], 'Clipped gallery at ' + width + ': ' + clipped);
  }
  await phone.close();
}

try {
  const page = await open(1440, 900);
  const click = (selector, index = 0) => page.locator(selector).nth(index).click();
  const message = page.locator('.desktop>.sheet input');
  await click('.sunset');
  await page.waitForSelector('.journal.dusk');
  await click('.cover');
  assert.match(await message.inputValue(), /^@e4/);
  // Claude takes a follow-up in the running turn, so it goes straight into the transcript.
  await message.press('Enter');
  assert.equal(await message.inputValue(), '');
  assert.match(await page.locator('.transcript .steered-note').textContent(), /^@e4/);
  assert.equal(await page.locator('.messages div').count(), 0);
  await click('.usage button');
  await page.waitForSelector('.telemetry');
  await page.keyboard.press('Escape');
  for (const [i, pane] of ['.browser', '.peer', '.swarm', '.terminal'].entries()) {
    await click('.scene-nav button', i);
    await page.waitForSelector(pane);
  }
  await click('.terminal .seg button');
  // xterm paints rows asynchronously after the host tab changes.
  await page.waitForFunction(() =>
    document.querySelector('.console .xterm-rows')?.textContent.includes('PowerShell'),
  );
  assert.match(await page.locator('.console').textContent(), /PowerShell/);
  await click('.terminal .seg button', 1);
  await click('.console button');
  assert.match(await page.locator('.forward-note').textContent(), /linux-us.*SSH/);

  // The tool index and the conversation index can coincide. Check for stale sheets.
  const names = [
    'Claude Code',
    'Codex',
    'DeepSeek Harness',
    'Antigravity',
    'MiniMax Code',
    'Grok',
    'ZCode',
    'Pi',
  ];
  for (const [i, name] of names.entries()) {
    await click('.session', i);
    assert.equal(await page.locator('.sheet').count(), 1);
    assert.ok((await page.locator('.identity').innerText()).startsWith(name));
  }
  // Grok cannot take one mid-turn: it queues, comes back for editing, and can be sent at once.
  await click('.session', 5);
  for (const text of ['One', 'Two']) {
    await message.fill(text);
    await message.press('Enter');
  }
  assert.equal(await page.locator('.messages div').count(), 2);
  await message.press('ArrowUp');
  assert.equal(await message.inputValue(), 'One Two');
  assert.equal(await page.locator('.messages div').count(), 0);
  await message.press('Enter');
  await message.press('Control+Enter');
  assert.equal(await page.locator('.messages div').count(), 0);
  assert.equal(await page.locator('.transcript .steered-note').textContent(), 'One Two');
  await click('.send-group .stop');
  await page.waitForSelector('.halted');
  await click('.session');
  assert.match(await page.locator('.transcript').textContent(), /@e4/);
  await click('.files');
  await page.waitForSelector('.review');
  for (let i = 0; i < 6; i++) {
    await click('.roster button', i);
    const box = page.locator('#cards .mcard-box');
    await box.click();
    assert.equal(await box.getAttribute('aria-pressed'), 'true');
    await box.press('Enter');
    assert.equal(await box.getAttribute('aria-pressed'), 'false');
  }
  await click('.receipt .seg button');
  await click('.receipt .primary');
  assert.match(await page.locator('.receipt-id').textContent(), /changes_preview/);
  for (const op of ['changes_apply', 'changes_restore', 'changes_preview']) {
    await click('.receipt .primary');
    assert.ok((await page.locator('.receipt-id').textContent()).includes(op));
  }
  await click('.try-addon button');
  assert.notEqual(await page.locator('.try-addon input').inputValue(), '');
  await click('#plugins [role=switch]');
  assert.equal(await page.locator('.try-addon button').count(), 0);
  await click('#plugins [role=switch]');
  await click('.network .seg button', 2);
  await click('#compare summary');
  await page.waitForSelector('#compare table');
  await click('.faq summary');
  await page.waitForSelector('.faq details[open]');
  await layout(page);
  await click('.controls .icon');
  await click('.lang');
  await page.reload();
  await page.waitForSelector('.desktop');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await layout(page);

  // A link from the English README opens the tour in English. A visitor's
  // subsequent choice takes precedence, including on a fresh navigation.
  const visitor = await open(1280, 800);
  const tourLink = start + '?lang=en#tour';
  await visitor.goto(tourLink);
  await visitor.waitForSelector('#tour');
  assert.equal(await visitor.locator('html').getAttribute('lang'), 'en');
  assert.ok(await visitor.locator('#tour').evaluate((el) => el.getBoundingClientRect().top < 120));
  await visitor.locator('.lang').click();
  assert.equal(visitor.url(), start + '?lang=zh#tour');
  await visitor.reload();
  await visitor.waitForSelector('#tour');
  assert.equal(await visitor.locator('html').getAttribute('lang'), 'zh-CN');
  await visitor.close();

  const phone = await open(390, 844, true);
  await phone.locator('.menu').tap();
  await phone.locator('#nav a').first().tap();
  await phone.locator('.app-name button').tap();
  await phone.locator('.session').nth(3).tap();
  await phone.locator('.identity').tap();
  await phone.waitForSelector('dialog [data-member=antigravity]');
  await phone.locator('dialog .mcard-box').tap();
  await phone.waitForSelector('dialog [data-side=back]');
  await phone.keyboard.press('Escape');
  await phone.locator('.mobile-toggle button').last().tap();
  await phone.locator('.cover').tap();
  assert.match(await phone.locator('.composer input').inputValue(), /^@e4/);
  assert.ok(
    await phone.evaluate(() => [...document.querySelectorAll('video')].every((v) => v.paused)),
  );
  await page.close();
  await phone.close();
  await checkTour();
  await checkNativeSize();
  await checkScrollExperience();
  await checkCollection();
  await checkReadmeLinks();
  assert.deepEqual([...errors], []);
  console.log(
    'Crossnode site passed offline desktop, bilingual layout, theme, interaction, touch and renderer checks.',
  );
} finally {
  await browser.close();
}
