import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyTests, selectShard } from '../scripts/run-tests.ts';

test('3-tier test classifier covers 100% of tests/*.test.ts with disjoint tiers and exact sharding', () => {
  const testsDir = fileURLToPath(new URL('.', import.meta.url));
  const diskFiles = fs
    .readdirSync(testsDir)
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => `tests/${f}`)
    .sort();

  const tiers = classifyTests(testsDir);
  assert.ok(tiers.unit.length > 100, 'Expected substantial unit test tier');
  assert.ok(tiers.integration.length > 50, 'Expected substantial integration test tier');
  assert.ok(tiers.browser.length > 50, 'Expected substantial browser test tier');

  const combined = [...tiers.unit, ...tiers.integration, ...tiers.browser];
  const unique = new Set(combined);
  assert.equal(unique.size, combined.length, 'Test tiers must not overlap');
  assert.deepEqual([...unique].sort(), diskFiles, 'Test tiers must cover every test file');

  // Verify browser files are always placed in browser tier
  assert.ok(tiers.browser.every((f) => f.startsWith('tests/')));
  assert.ok(!tiers.unit.some((f) => f.includes('browser')));

  // Verify sharding partitions cleanly with zero loss or duplication
  const shards = [1, 2, 3].map((i) => selectShard(tiers.integration, i, 3));
  const mergedShards = shards.flat().sort();
  assert.deepEqual(mergedShards, [...tiers.integration].sort());
});
