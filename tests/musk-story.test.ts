import assert from 'node:assert/strict';
import test from 'node:test';
import { FONT_3X5, FONT_5X7, fitGrid, mixHex, Pix, textWidth } from '../packages/workbench/src/lib-pixel-art.ts';
import { CARD_HEAD_ROWS, NARROW_COLS, STORY_ROWS, storyLayout } from '../packages/workbench/src/lib-musk-story.ts';
import { STORY_CHAPTERS } from '../packages/workbench/src/lib-musk-story-chapters.ts';
import { ZIP2_TIMELINE } from '../packages/workbench/src/lib-musk-story-zip2.ts';

/** Records what a scene paints and complains about anything that is not a whole pixel of a real colour or that
 *  lands outside the strip. */
class RecordingContext {
  fillStyle = '';
  fills = 0;
  problems: string[] = [];
  cols: number;
  rows: number;

  constructor(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
  }

  private check(kind: string, x: number, y: number, w: number, h: number) {
    for (const value of [x, y, w, h]) if (!Number.isInteger(value)) this.problems.push(`${kind} ${[x, y, w, h]}`);
    if (w <= 0 || h <= 0) this.problems.push(`${kind} empty ${[x, y, w, h]}`);
    if (x < 0 || y < 0 || x + w > this.cols || y + h > this.rows) this.problems.push(`${kind} outside ${[x, y, w, h]}`);
  }

  fillRect(x: number, y: number, w: number, h: number) {
    this.fills++;
    this.check('fillRect', x, y, w, h);
    if (!/^#[0-9a-f]{6}$/i.test(this.fillStyle)) this.problems.push(`colour ${this.fillStyle}`);
  }

  clearRect(x: number, y: number, w: number, h: number) {
    this.check('clearRect', x, y, w, h);
  }
}

test('every glyph of the pixel fonts is a full rectangle of # and .', () => {
  for (const [name, font, rows, cols] of [
    ['5x7', FONT_5X7, 7, 5],
    ['3x5', FONT_3X5, 5, 3],
  ] as const) {
    for (const [ch, glyph] of Object.entries(font)) {
      assert.equal(glyph.length, rows, `${name} '${ch}' has ${rows} rows`);
      for (const row of glyph) assert.match(row, new RegExp(`^[#.]{${cols}}$`), `${name} '${ch}'`);
    }
  }
  for (const ch of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ') assert.ok(FONT_5X7[ch], `5x7 has ${ch}`);
  assert.equal(textWidth('1995'), 23);
  assert.equal(textWidth('ZIP2'), 23);
  assert.equal(textWidth('ZIP2', 'small'), 15);
});

test('fitGrid gives equal whole-device-pixel art pixels and a strip about 96 CSS px tall at any scale', () => {
  for (let dpr = 1; dpr <= 3.001; dpr += 0.01) {
    const grid = fitGrid(772, STORY_ROWS, dpr);
    assert.ok(Number.isInteger(grid.scale) && grid.scale >= 1, `scale at ${dpr}`);
    assert.equal(grid.rows, STORY_ROWS);
    assert.equal(grid.height, STORY_ROWS * grid.scale);
    assert.ok(grid.cols * grid.scale <= grid.width, `fits at ${dpr}`);
    assert.ok(grid.width - grid.cols * grid.scale < grid.scale, `no spare art pixel across at ${dpr}`);
    assert.ok(grid.offsetX >= 0 && grid.offsetX + grid.cols * grid.scale <= grid.width, `centred at ${dpr}`);
    const cssHeight = grid.height / dpr;
    assert.ok(cssHeight >= 80 && cssHeight <= 112, `height ${cssHeight} CSS px at ${dpr}`);
  }
  assert.deepEqual(fitGrid(300, 32, 1), {
    scale: 3,
    cols: 100,
    rows: 32,
    width: 300,
    height: 96,
    offsetX: 0,
    offsetY: 0,
  });
});

test('mixHex blends colours', () => {
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(mixHex('#102030', '#102030', 0.7), '#102030');
  assert.equal(mixHex('#ff0000', '#0000ff', 2), '#0000ff');
});

test('the story layout keeps the card and the stage inside the strip', () => {
  for (let cols = NARROW_COLS; cols <= 420; cols += 5) {
    for (const rows of [STORY_ROWS]) {
      const layout = storyLayout(cols, rows);
      const { card, stage } = layout;
      assert.equal(layout.ground, rows - 3);
      assert.ok(card.x >= 0 && card.x + card.w <= cols && card.y >= 0 && card.y + card.h <= rows, `card in ${cols}x${rows}`);
      assert.ok(card.h >= CARD_HEAD_ROWS + 3 * 5, 'the card has room for its heading and three lines of 5 art rows');
      assert.ok(stage.w > 0 && stage.x + stage.w <= card.x, `stage left of the card in ${cols}x${rows}`);
    }
  }
});

test('a strip too narrow for the card gives the whole width to the picture', () => {
  for (let cols = 100; cols < NARROW_COLS; cols += 7) {
    const { card, stage } = storyLayout(cols, STORY_ROWS);
    assert.equal(card.w, 0, `no card at ${cols}`);
    assert.ok(stage.w >= cols - 6 && stage.x + stage.w <= cols, `the picture has the strip at ${cols}`);
  }
  assert.ok(storyLayout(NARROW_COLS, STORY_ROWS).card.w > 0, 'the card comes back at the threshold');
});

test('chapters have well-formed captions and timelines', () => {
  assert.ok(STORY_CHAPTERS.length >= 1);
  for (const chapter of STORY_CHAPTERS) {
    assert.ok(chapter.settledAt > 0 && chapter.settledAt < chapter.loopMs);
    assert.equal(chapter.veiled(chapter.settledAt), false, 'the settled picture is not under the curtain');
    assert.equal(chapter.veiled(0), true, 'the loop starts under the curtain');
    let previous = 0;
    for (const caption of chapter.captions) {
      assert.ok(caption.zh && caption.en);
      assert.ok(caption.from >= previous && caption.from < caption.to, 'captions are in order');
      assert.ok(caption.to <= chapter.settledAt, 'every caption is complete when the picture has settled');
      previous = caption.from;
    }
  }
  const t = ZIP2_TIMELINE;
  assert.ok(t.typeFrom < t.typeTo && t.typeTo < t.buildTo && t.buildTo < t.logoTo);
  assert.ok(t.cheerFrom <= t.logoTo && t.settled < t.wipeFrom && t.wipeFrom < t.loop);
});

test('the Zip2 scene paints only whole pixels of real colours at every moment and size', () => {
  const [chapter] = STORY_CHAPTERS;
  for (const cols of [260, 234, 243, 200, 165, 420, 149, 130]) {
    const rows = STORY_ROWS;
    const context = new RecordingContext(cols, rows);
    const pix = new Pix(context as unknown as CanvasRenderingContext2D);
    const layout = storyLayout(cols, rows);
    for (let t = 0; t < chapter.loopMs; t += 150) chapter.draw(pix, layout, t);
    chapter.draw(pix, layout, chapter.settledAt);
    assert.deepEqual(context.problems.slice(0, 5), [], `${cols}x${rows}`);
    assert.ok(context.fills > 1000, 'something was painted');
  }
});
