import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  resolveChatScroll,
  resolveChatWheel,
} from '../packages/workbench/src/lib-chat-scroll.ts';

test('single upward wheel notch (< 80px) detaches auto-follow and does not re-attach on smooth scroll frames', () => {
  const clientHeight = 800;
  const scrollHeight = 2000;
  let scrollTop = 1200; // pinned at bottom (distance = 0)
  let lastScrollTop = scrollTop;
  let stayAtBottom = true;

  // 1. Wheel up immediately detaches before the first scroll frame commits.
  stayAtBottom = resolveChatWheel(
    { scrollTop, scrollHeight, clientHeight },
    { deltaY: -100, ctrlKey: false, metaKey: false },
    stayAtBottom,
  );
  assert.equal(stayAtBottom, false);

  // 2. Even if a queued scroll event fires before scrollTop moves, it must stay detached.
  let next = resolveChatScroll({
    scrollTop,
    scrollHeight,
    clientHeight,
    stayAtBottom,
    lastScrollTop,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, false);
  assert.equal(next.pinToBottom, false);

  // 3. Smooth wheel frames move upward by small amounts (1px, 15px, 38px, 60px) — all < 80px.
  for (const offset of [1, 15, 38, 60]) {
    scrollTop = 1200 - offset;
    next = resolveChatScroll({
      scrollTop,
      scrollHeight,
      clientHeight,
      stayAtBottom,
      lastScrollTop,
      restoring: false,
    });
    stayAtBottom = next.stayAtBottom;
    lastScrollTop = next.lastScrollTop;
    assert.equal(stayAtBottom, false, `must stay detached at distance ${offset}px`);
    assert.equal(next.pinToBottom, false);
  }

  // 4. Subsequent streaming content growth does not pull the reader back to the bottom.
  next = resolveChatScroll({
    scrollTop,
    scrollHeight: scrollHeight + 400,
    clientHeight,
    stayAtBottom,
    lastScrollTop,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, false);
  assert.equal(next.pinToBottom, false);
});

test('upward scroll without wheel event (scrollbar drag / keyboard) also detaches within 80px', () => {
  const next = resolveChatScroll({
    scrollTop: 1160, // moved up 40px from bottom
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1200,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, false);
  assert.equal(next.pinToBottom, false);
});

test('actively scrolling downward back to bottom re-attaches auto-follow', () => {
  // Scrolling down partway (still 40px from bottom) does not prematurely re-attach.
  let next = resolveChatScroll({
    scrollTop: 1160,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1100,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, false);

  // Reaching within 16px of bottom while moving downward re-attaches.
  next = resolveChatScroll({
    scrollTop: 1192,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1160,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, true);
  assert.equal(next.jumpVisible, false);
  assert.equal(next.clearFresh, true);
});

test('async content growth and content shrink while pinned keep auto-follow active', () => {
  // Content grows by 900px while scrollTop did not move upward.
  let next = resolveChatScroll({
    scrollTop: 1200,
    scrollHeight: 2900,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1200,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, true);
  assert.equal(next.pinToBottom, true);

  // Content shrinks by 40px and browser clamps scrollTop downward to new max (distance = 0).
  next = resolveChatScroll({
    scrollTop: 1160,
    scrollHeight: 1960,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1200,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, true);
  assert.equal(next.pinToBottom, false);
});

test('wheel guards ignore non-scrollable views, zoom modifiers, and horizontal swipes', () => {
  // Already at top of short view: wheel up does not detach.
  assert.equal(
    resolveChatWheel(
      { scrollTop: 0, scrollHeight: 600, clientHeight: 800 },
      { deltaY: -100, ctrlKey: false, metaKey: false },
      true,
    ),
    true,
  );
  // Ctrl+wheel zoom or Shift+wheel horizontal scroll does not detach.
  assert.equal(
    resolveChatWheel(
      { scrollTop: 500, scrollHeight: 2000, clientHeight: 800 },
      { deltaY: -100, ctrlKey: true, metaKey: false },
      true,
    ),
    true,
  );
  assert.equal(
    resolveChatWheel(
      { scrollTop: 500, scrollHeight: 2000, clientHeight: 800 },
      { deltaY: -20, deltaX: 80, ctrlKey: false, metaKey: false },
      true,
    ),
    true,
  );
  // Wheel down while already at bottom re-attaches.
  assert.equal(
    resolveChatWheel(
      { scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 },
      { deltaY: 100, ctrlKey: false, metaKey: false },
      false,
    ),
    true,
  );
});

test('an upward trackpad swipe that drifts sideways still detaches', () => {
  assert.equal(
    resolveChatWheel(
      { scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 },
      { deltaY: -3, deltaX: 4, ctrlKey: false, metaKey: false },
      true,
    ),
    false,
  );
});

test('a wheel frame without vertical movement detaches when the view already moved up', () => {
  const metrics = { scrollTop: 1180, scrollHeight: 2000, clientHeight: 800 };
  const still = { deltaY: 0, deltaX: 0, ctrlKey: false, metaKey: false };
  const sideways = { deltaY: -2, deltaX: 30, ctrlKey: false, metaKey: false };
  assert.equal(resolveChatWheel(metrics, still, true, 1200), false);
  assert.equal(resolveChatWheel(metrics, sideways, true, 1200), false);
  // The view has not moved.
  assert.equal(resolveChatWheel(metrics, sideways, true, 1180), true);
  // Content shrank and the browser clamped scrollTop: the reader is still at the bottom.
  const shrunk = { scrollTop: 1100, scrollHeight: 1900, clientHeight: 800 };
  assert.equal(resolveChatWheel(shrunk, sideways, true, 1200), true);
  assert.equal(resolveChatWheel(shrunk, still, true, 1200), true);
});

test('offscreen turns are skipped only where the browser supports scroll anchoring outside WebKit', () => {
  const css = fs.readFileSync(
    new URL('../packages/workbench/src/styles-chat.css', import.meta.url),
    'utf8',
  );
  const guarded =
    /@supports \(overflow-anchor: auto\) and \(not \(-webkit-hyphens: none\)\) \{\s*\.chat-turn:has\(~ \.chat-turn\) \{\s*content-visibility: auto;\s*\}\s*\}/;
  assert.match(css, guarded);
  assert.doesNotMatch(css.replace(guarded, ''), /\.chat-turn[^{}]*\{[^}]*content-visibility: auto/);
});

test('native scroll-anchor compensation above viewport does not falsely re-attach stayAtBottom', () => {
  // User scrolled up 10px from bottom (detached, distance = 10).
  // Above-viewport content grows by +140px; browser scroll anchoring adds +140px to scrollTop,
  // leaving distance unchanged at 10px. Must NOT re-attach.
  const anchored = resolveChatScroll({
    scrollTop: 1330,
    scrollHeight: 2140,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1190,
    lastDistance: 10,
    restoring: false,
  });
  assert.equal(anchored.stayAtBottom, false);
  assert.equal(anchored.lastDistance, 10);

  // Genuine downward scroll reduces distance from 10px to 0px -> re-attaches.
  const scrolledDown = resolveChatScroll({
    scrollTop: 1340,
    scrollHeight: 2140,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1330,
    lastDistance: 10,
    restoring: false,
  });
  assert.equal(scrolledDown.stayAtBottom, true);
});

test('programmatic bottom pin settling with content-visibility height drift stays pinned, while user-cleared pin detaches immediately', () => {
  // Simulates Issue #58: after pinLogToBottom wrote scrollTop=13200 (lastScrollTop=13199),
  // offscreen `content-visibility: auto` turns un-skip before the async scroll event arrives,
  // shifting scrollTop down by >2px while expanding scrollHeight below (distance > 2).
  const settling = resolveChatScroll({
    scrollTop: 13060,
    scrollHeight: 15200,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 13199,
    lastDistance: 0,
    restoring: false,
    programmaticPin: true,
  });
  assert.equal(settling.stayAtBottom, true);
  assert.equal(settling.pinToBottom, true);
  assert.equal(settling.jumpVisible, false);

  // Bidirectional check: once user input clears programmaticPin (false), the exact same
  // upward scrollTop movement immediately detaches auto-follow and surfaces the jump button.
  const userMovedUp = resolveChatScroll({
    scrollTop: 13060,
    scrollHeight: 15200,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 13199,
    lastDistance: 0,
    restoring: false,
    programmaticPin: false,
  });
  assert.equal(userMovedUp.stayAtBottom, false);
  assert.equal(userMovedUp.pinToBottom, false);
  assert.equal(userMovedUp.jumpVisible, true);
});
