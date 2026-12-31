import assert from 'node:assert/strict';
import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  invalidateProjectIndex, locateProjectFile, locateProjectFiles, projectIndexCacheStats, PROJECT_INDEX_TTL_MS,
} from '../packages/coordinator/src/file-preview-read.ts';
import type { Files } from '../packages/p0-host/src/files.ts';

// Simulate 50,000 paths using just 500 distinct basenames. Counting the keys
// in the filename map would severely underestimate these projects.
function fixture(t: TestContext) {
  invalidateProjectIndex();
  const entries = (count: number, directory: boolean) => Array.from({ length: count }, (_, i) => ({
    name: directory ? 'dir' + i : 'frame' + i + '.png',
    isDirectory: () => directory,
    isFile: () => !directory,
  } as Dirent));
  const folders = entries(100, true);
  const frames = entries(500, false);
  const roots = Array.from({ length: 6 }, (_, i) => ({
    root: path.resolve('virtual-' + i),
    resolve: async (file: string) => file,
  } as Files));
  const small = new Set([roots[4].root, roots[5].root]);
  const scans = new Map<string, number>();
  const blocked = new Map<string, Promise<void>>();
  const probe = t.mock.method(fs, 'readdir', async (directory: string) => {
    if (path.basename(directory).startsWith('dir')) return frames.slice();
    scans.set(directory, (scans.get(directory) ?? 0) + 1);
    if (blocked.has(directory)) await blocked.get(directory);
    return small.has(directory) ? frames.slice(0, 1) : folders.slice();
  });
  syncBuiltinESMExports();
  t.after(() => {
    probe.mock.restore();
    syncBuiltinESMExports();
    invalidateProjectIndex();
  });
  const scan = (i: number, now = 0) => locateProjectFile(roots[i], 'missing.ts', { now: () => now });
  return { roots, small, scans, scan, blocked };
}

test('the project path budget counts duplicate names, honors recency and releases invalidated weight', async t => {
  const { roots, scans, scan } = fixture(t);
  for (let i = 0; i < 4; i++) assert.equal((await scan(i)).truncated, false);
  assert.equal(projectIndexCacheStats().size, 4);
  await scan(0);
  await scan(4, PROJECT_INDEX_TTL_MS + 1); // Evict root 1, the least recently queried stale index.
  assert.equal(projectIndexCacheStats().size, 4);
  await scan(0);
  assert.equal(scans.get(roots[0].root), 1);
  invalidateProjectIndex(roots[2].root);
  await Promise.all([scan(1), scan(1)]);
  assert.equal(scans.get(roots[1].root), 2);
  assert.equal(projectIndexCacheStats().size, 4);
});

test('a shared refresh reweighs the index and only evicts once the new snapshot is ready', async t => {
  const { roots, small, scans, scan } = fixture(t);
  for (const i of [0, 1, 2, 4, 5]) await scan(i);
  assert.equal(projectIndexCacheStats().size, 5);
  small.delete(roots[4].root);
  const now = PROJECT_INDEX_TTL_MS + 1;
  const hit = locateProjectFiles(roots[4], ['frame0.png'], { now: () => now });
  const miss = scan(4, now);
  assert.equal(projectIndexCacheStats().size, 5);
  assert.deepEqual(await hit, {
    items: [{ name: 'frame0.png', matches: ['frame0.png'] }], truncated: false, stale: true,
  });
  await miss;
  assert.equal(scans.get(roots[4].root), 2);
  assert.equal(projectIndexCacheStats().size, 4);
  await scan(0);
  assert.equal(scans.get(roots[0].root), 2);
});

test('path pressure preserves in-flight refreshes and a late scan cannot undo invalidation', async t => {
  const { roots, scans, scan } = fixture(t);
  for (let i = 0; i < 4; i++) await scan(i);
  const later = PROJECT_INDEX_TTL_MS + 1;
  // Touch the other projects while root 0 is refreshing. The one-file scan
  // settles before the 100-directory refresh, with root 0 now oldest.
  await Promise.all([scan(0, later), scan(1), scan(2), scan(3), scan(4, later)]);
  await scan(0, later);
  assert.equal(scans.get(roots[0].root), 2);
  assert.equal(projectIndexCacheStats().size, 4);
  const pending = scan(1);
  invalidateProjectIndex(roots[1].root);
  await pending;
  assert.equal(projectIndexCacheStats().size, 4);
  assert.equal(scans.get(roots[1].root), 2);
});

test('five large projects stay hot through the inclusive TTL and settle to budget without another read', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const { small, scans, scan } = fixture(t);
  small.clear();
  for (let round = 0; round < 3; round++) {
    if (round) t.mock.timers.tick(PROJECT_INDEX_TTL_MS / 2);
    for (let i = 0; i < 5; i++) await scan(i, Date.now());
  }
  assert.deepEqual([...scans.values()], [1, 1, 1, 1, 1]);
  assert.equal(projectIndexCacheStats().size, 5);
  t.mock.timers.tick(1);
  assert.equal(projectIndexCacheStats().size, 4);
});

test('a new small project remains cached during four concurrent stale refreshes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const { roots, scans, scan, blocked } = fixture(t);
  for (let i = 0; i < 4; i++) await scan(i);
  t.mock.timers.tick(PROJECT_INDEX_TTL_MS + 1);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  for (const root of roots.slice(0, 4)) blocked.set(root.root, gate);
  const refreshing = Promise.all([0, 1, 2, 3].map(i => scan(i, Date.now())));
  try {
    for (let i = 0; i < 3; i++) await scan(4, Date.now());
    assert.deepEqual([...scans.values()], [2, 2, 2, 2, 1]);
    assert.equal(projectIndexCacheStats().size, 5);
  } finally {
    release();
    await refreshing;
  }
  await scan(4, Date.now());
  assert.equal(scans.get(roots[4].root), 1);
  t.mock.timers.tick(PROJECT_INDEX_TTL_MS + 1);
  assert.equal(projectIndexCacheStats().size, 4);
});
