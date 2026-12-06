import assert from 'node:assert/strict';
import test from 'node:test';
import { formatAxis, formatCompact } from '../packages/workbench/src/lib-usage-format.ts';

test('formatCompact keeps small values exact', () => {
  assert.equal(formatCompact(0), '0');
  assert.equal(formatCompact(135), '135');
  assert.equal(formatCompact(8685), '8,685');
});

test('formatCompact caps width at 4 significant digits plus a unit', () => {
  assert.equal(formatCompact(284_700), '284.7K');
  assert.equal(formatCompact(474_790_000), '474.8M');
  assert.equal(formatCompact(72_110_000), '72.11M');
  assert.equal(formatCompact(9_250_000), '9.25M');
  assert.equal(formatCompact(1_000_000), '1M');
  // 10,183,739M from the bug report would previously render as "10,183.74B".
  assert.equal(formatCompact(10_183_739_000_000), '10.18T');
  assert.equal(formatCompact(3.2e15), '3.2P');
});

test('formatCompact promotes the unit when rounding reaches 1000', () => {
  assert.equal(formatCompact(999_960), '1M');
  assert.equal(formatCompact(999_960_000), '1B');
  assert.equal(formatCompact(999_999_999_999), '1T');
});

test('formatCompact output never exceeds 7 characters across magnitudes', () => {
  // Up to 1e20 (100E) — far beyond any realistic token count.
  for (let exp = 0; exp <= 19; exp++) {
    for (const mantissa of [1, 1.2345, 5.5555, 9.99949, 9.99951]) {
      const label = formatCompact(mantissa * 10 ** exp);
      assert.ok(label.length <= 7, `${mantissa}e${exp} -> ${label}`);
    }
  }
});

test('formatCompact handles non-finite and negative input', () => {
  assert.equal(formatCompact(Number.NaN), '—');
  assert.equal(formatCompact(Number.POSITIVE_INFINITY), '—');
  assert.equal(formatCompact(-2_500_000), '-2.5M');
});

test('formatAxis covers T and above', () => {
  assert.equal(formatAxis(0), '0');
  assert.equal(formatAxis(50_000_000), '50M');
  assert.equal(formatAxis(2.5e12), '2.5T');
  assert.equal(formatAxis(999_990_000), '1B');
});
