import test from 'node:test';
import assert from 'node:assert/strict';
import { catFrames, catPaths, type CatFrame, type CatInk } from '../packages/workbench/src/lib-cat-sprite.ts';

const count = (frame: CatFrame, ink: CatInk) => frame.cells.filter(cell => cell === ink).length;

test('the prism cat keeps whole eyes in every frame, however the head bobs or tilts', () => {
  const frames = catFrames();
  const open = [...frames.walk, ...frames.gallop, frames.idle.upright, frames.idle.tilting, frames.idle.tilted];
  // Two 2x3 eyes, each with one highlight pixel.
  for (const frame of open) {
    assert.equal(count(frame, 'eye'), 10);
    assert.equal(count(frame, 'hl'), 2);
  }
  for (const frame of [frames.idle.blink, frames.idle.tiltedBlink]) {
    assert.equal(count(frame, 'eye'), 4);
    assert.equal(count(frame, 'hl'), 0);
  }
  // Asleep: two flat 3-pixel lines.
  for (const frame of frames.sleep) assert.equal(count(frame, 'eye'), 6);
});

test('the prism cat has whiskers on both cheeks in every pose', () => {
  const frames = catFrames();
  for (const frame of [...frames.walk, ...frames.gallop, frames.idle.upright, ...frames.sleep]) {
    const columns = frame.cells.flatMap((cell, index) => (cell === 'whisker' ? [frame.i0 + (index % frame.w)] : []));
    const eyes = frame.cells.flatMap((cell, index) => (cell === 'eye' ? [frame.i0 + (index % frame.w)] : []));
    const middle = (Math.min(...eyes) + Math.max(...eyes)) / 2;
    assert.ok(columns.some(column => column < middle) && columns.some(column => column > middle));
  }
});

test('gait frames rest on the ground and stay a constant size', () => {
  const frames = catFrames();
  for (const gait of [frames.walk, frames.gallop]) {
    assert.equal(new Set(gait.map(frame => `${frame.i0},${frame.j0},${frame.w},${frame.h}`)).size, 1);
  }
  const paths = catPaths(frames.idle.upright, 100, 50);
  assert.ok(paths.length > 5);
  assert.ok(paths.every(([, d]) => /^M\d/.test(d)));
});
