import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { BrowserOpenTiming } from '../packages/coordinator/src/browser-open-timing.ts';

test('open timing attributes elapsed time to stages and freezes on finish', async () => {
  const timing = new BrowserOpenTiming();
  await delay(20);
  timing.mark('first');
  await delay(5);
  timing.mark('second');
  await delay(5);
  timing.mark('second');
  const report = timing.finish();
  assert.deepEqual(Object.keys(report.stages), ['first', 'second']);
  assert.ok(report.stages.first >= 15, 'first stage includes time since construction');
  assert.ok(report.stages.second >= 8, 'repeated stages accumulate');
  const accounted = report.stages.first + report.stages.second;
  assert.ok(report.total_ms >= accounted - 0.2 && report.total_ms - accounted < 5);
  timing.mark('after_finish');
  assert.equal(timing.finish(), report, 'finish is idempotent');
  assert.equal('after_finish' in report.stages, false, 'marks after finish are ignored');
  timing.dispose();
});

test('open timing keeps only well-formed native stages and reports event-loop delay', async () => {
  const timing = new BrowserOpenTiming();
  timing.setNative({ add_child_ms: 12.34, total_ms: 40, 'Bad Key': 1, negative_ms: -1, text_ms: 'C:\\path', nan_ms: Number.NaN });
  await delay(40);
  const report = timing.finish();
  assert.deepEqual(report.native, { add_child_ms: 12.3, total_ms: 40 });
  assert.ok(report.event_loop, 'event-loop delay is sampled while the open is in flight');
  assert.ok(report.event_loop.p99_ms >= report.event_loop.p50_ms);
  assert.doesNotMatch(JSON.stringify(report), /path|Bad Key/);
});

test('disposing an unfinished open releases its sampler', () => {
  const timing = new BrowserOpenTiming();
  timing.mark('only');
  timing.dispose();
  assert.ok(timing.finish().stages.only >= 0);
});
