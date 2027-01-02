import assert from 'node:assert/strict';
import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  invalidateProjectIndex,
  locateProjectFile,
  locateProjectFiles,
  PROJECT_INDEX_TTL_MS,
  projectIndexCacheStats,
} from '../packages/coordinator/src/file-preview-read.ts';
import type { Files } from '../packages/p0-host/src/files.ts';

type VirtualEntry = {
  name: string;
  kind: 'file' | 'directory' | 'other';
};

const SKIPPED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'target',
  'out',
  'coverage',
  'vendor',
  '__pycache__',
  'venv',
  'bower_components',
]);
const INDEX_LIMIT = 50_000;

function makeDirent(entry: VirtualEntry): Dirent {
  return {
    name: entry.name,
    isDirectory: () => entry.kind === 'directory',
    isFile: () => entry.kind === 'file',
    isSymbolicLink: () => entry.kind === 'other',
  } as Dirent;
}

function normalizeVirtualDir(root: string, fullPath: string): string | null {
  const rel = path.relative(root, fullPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.replaceAll('\\', '/');
}

function buildSerialReferenceIndex(tree: Map<string, VirtualEntry[]>) {
  const names = new Map<string, string[]>();
  let count = 0;
  let truncated = false;
  let level = [''];
  while (level.length && !truncated) {
    const next: string[] = [];
    for (const directory of level) {
      const rawEntries = tree.get(directory);
      if (!rawEntries) continue;
      const entries = rawEntries.map(makeDirent);
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const relative = directory ? `${directory}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!SKIPPED_DIRS.has(entry.name)) next.push(relative);
          continue;
        }
        if (!entry.isFile()) continue;
        if (count === INDEX_LIMIT) {
          truncated = true;
          break;
        }
        count += 1;
        const key = entry.name.toLowerCase();
        const list = names.get(key);
        if (list) list.push(relative);
        else names.set(key, [relative]);
      }
      if (truncated) break;
    }
    level = next;
  }
  return { names, pathCount: count, truncated };
}

function serialMatchesFor(
  refIndex: ReturnType<typeof buildSerialReferenceIndex>,
  queryName: string,
  limit = 10,
): string[] {
  const caseless = process.platform === 'win32' || process.platform === 'darwin';
  return (refIndex.names.get(queryName.toLowerCase()) ?? [])
    .filter((file) => caseless || path.posix.basename(file) === queryName)
    .slice(0, limit);
}

async function yieldTicks(ticks: number): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

test('projectIndex concurrent BFS matches serial BFS ordering, filtering, collation, and INDEX_LIMIT truncation under out-of-order readdir completion', async (t: TestContext) => {
  invalidateProjectIndex();
  const multiRoot = path.resolve('virtual-concurrent-bfs');
  const truncRoot = path.resolve('virtual-concurrent-trunc');

  // 1) Multi-level tree (> 16 dirs per level) with dotfiles, skipped folders, non-regular entries,
  // unreadable directories, mixed casing, and Unicode names.
  const multiTree = new Map<string, VirtualEntry[]>();
  const rootEntries: VirtualEntry[] = [
    { name: '.env', kind: 'file' },
    { name: '.git', kind: 'directory' },
    { name: 'node_modules', kind: 'directory' },
    { name: 'dist', kind: 'directory' },
    { name: '__pycache__', kind: 'directory' },
    { name: 'broken.sock', kind: 'other' },
    { name: 'README.md', kind: 'file' },
    { name: 'app.tsx', kind: 'file' },
    { name: '说明.md', kind: 'file' },
  ];
  // Add 24 top-level folders in reverse insertion order so filtering + Collator sorting must reorder them.
  for (let i = 23; i >= 0; i -= 1) {
    const folder = `pkg-${String(i).padStart(2, '0')}`;
    rootEntries.push({ name: folder, kind: 'directory' });
    if (i === 5) {
      // Simulate an unreadable directory (`readdir` throws EACCES) that serial BFS skips via catch.
      continue;
    }
    multiTree.set(folder, [
      { name: '.DS_Store', kind: 'file' },
      { name: 'build', kind: 'directory' },
      { name: 'pipe.fifo', kind: 'other' },
      { name: i % 2 === 0 ? 'app.tsx' : 'App.tsx', kind: 'file' },
      { name: 'Zeta.ts', kind: 'file' },
      { name: 'alpha.ts', kind: 'file' },
      { name: 'Alpha.ts', kind: 'file' },
      { name: '说明.md', kind: 'file' },
      { name: 'sub-b', kind: 'directory' },
      { name: 'sub-a', kind: 'directory' },
    ]);
    multiTree.set(`${folder}/sub-a`, [
      { name: 'app.tsx', kind: 'file' },
      { name: `leaf-${String(i).padStart(2, '0')}.ts`, kind: 'file' },
      { name: 'vendor', kind: 'directory' },
    ]);
    multiTree.set(`${folder}/sub-b`, [
      { name: 'app.tsx', kind: 'file' },
      { name: '说明.md', kind: 'file' },
    ]);
  }
  multiTree.set('', rootEntries);

  // 2) Truncation tree: 40 level-1 directories * 1,600 files = 64,000 files (> 50,000 INDEX_LIMIT).
  // Batch 0 (dirs 00..15) -> 25,600 files; Batch 1 (dirs 16..31) -> hits 50,000 inside dir-31 (at item 400);
  // Batch 2 (dirs 32..39) and all level-2 subdirectories must never be read once truncated.
  const truncTree = new Map<string, VirtualEntry[]>();
  const truncRootEntries: VirtualEntry[] = [];
  for (let d = 39; d >= 0; d -= 1) {
    const dirName = `dir-${String(d).padStart(2, '0')}`;
    truncRootEntries.push({ name: dirName, kind: 'directory' });
    const children: VirtualEntry[] = [
      { name: '.ignored', kind: 'file' },
      { name: 'node_modules', kind: 'directory' },
      { name: 'nested', kind: 'directory' },
      { name: 'shared.ts', kind: 'file' },
    ];
    // 1,599 numbered files + 1 'shared.ts' = 1,600 valid files per directory.
    for (let f = 1598; f >= 0; f -= 1) {
      children.push({
        name: `item-${String(d).padStart(2, '0')}-${String(f).padStart(4, '0')}.ts`,
        kind: 'file',
      });
    }
    truncTree.set(dirName, children);
    truncTree.set(`${dirName}/nested`, [{ name: 'too-deep.ts', kind: 'file' }]);
  }
  truncTree.set('', truncRootEntries);

  const serialMulti = buildSerialReferenceIndex(multiTree);
  const serialTrunc = buildSerialReferenceIndex(truncTree);
  assert.equal(serialMulti.truncated, false);
  assert.equal(serialTrunc.truncated, true);
  assert.equal(serialTrunc.pathCount, INDEX_LIMIT);

  let inFlightReaddir = 0;
  let maxInFlightMulti = 0;
  let maxInFlightTrunc = 0;
  const visitedMulti: string[] = [];
  const visitedTrunc: string[] = [];

  const readdirMock = t.mock.method(fs, 'readdir', async (target: string) => {
    const multiRel = normalizeVirtualDir(multiRoot, String(target));
    const truncRel = normalizeVirtualDir(truncRoot, String(target));
    if (multiRel !== null) {
      visitedMulti.push(multiRel);
      inFlightReaddir += 1;
      maxInFlightMulti = Math.max(maxInFlightMulti, inFlightReaddir);
      try {
        // Earlier lexicographic directories wait more microtasks so later siblings settle first.
        const match = /^pkg-(\d+)/.exec(multiRel);
        const delayTicks = match ? 24 - Number(match[1]) : 1;
        await yieldTicks(delayTicks);
        const list = multiTree.get(multiRel);
        if (!list) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return list.map(makeDirent);
      } finally {
        inFlightReaddir -= 1;
      }
    }
    if (truncRel !== null) {
      visitedTrunc.push(truncRel);
      inFlightReaddir += 1;
      maxInFlightTrunc = Math.max(maxInFlightTrunc, inFlightReaddir);
      try {
        // Reverse delay within each 16-directory batch so dir-15 settles before dir-00
        // and dir-31 settles before dir-16.
        const match = /^dir-(\d+)/.exec(truncRel);
        const delayTicks = match ? 16 - (Number(match[1]) % 16) : 1;
        await yieldTicks(delayTicks);
        const list = truncTree.get(truncRel);
        if (!list) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return list.map(makeDirent);
      } finally {
        inFlightReaddir -= 1;
      }
    }
    throw Object.assign(new Error(`Unexpected path: ${String(target)}`), { code: 'ENOENT' });
  });
  syncBuiltinESMExports();
  t.after(() => {
    readdirMock.mock.restore();
    syncBuiltinESMExports();
    invalidateProjectIndex();
  });

  const multiFiles = {
    root: multiRoot,
    resolve: async (file: string) => file,
  } as Files;
  const multiQueries = [
    'README.md',
    'app.tsx',
    'App.tsx',
    'alpha.ts',
    'Alpha.ts',
    'Zeta.ts',
    '说明.md',
    'leaf-00.ts',
    'leaf-05.ts',
    'leaf-23.ts',
    'broken.sock',
  ];
  const multiResult = await locateProjectFiles(multiFiles, multiQueries, { limit: 10 });
  assert.equal(multiResult.truncated, false);
  assert.ok(
    maxInFlightMulti > 1 && maxInFlightMulti <= 16,
    `expected bounded same-level readdir concurrency in (1, 16], got ${maxInFlightMulti}`,
  );
  assert.equal(maxInFlightMulti, 16);
  for (const skipped of ['.git', 'node_modules', 'dist', '__pycache__']) {
    assert.equal(
      visitedMulti.some((rel) => rel === skipped || rel.endsWith(`/${skipped}`)),
      false,
      `skipped/hidden folder ${skipped} must never be traversed`,
    );
  }
  for (const item of multiResult.items) {
    assert.deepEqual(
      item.matches,
      serialMatchesFor(serialMulti, item.name, 10),
      `mismatch vs serial BFS baseline for ${item.name}`,
    );
  }

  // Verify exact truncation boundary & early batch termination on truncRoot.
  const truncFiles = {
    root: truncRoot,
    resolve: async (file: string) => file,
  } as Files;
  // In dir-31: 'item-31-0000.ts' .. 'item-31-1598.ts' precede 'shared.ts' alphabetically ('i' < 's').
  // Prior 31 dirs (00..30) contribute 31 * 1,600 = 49,600 files.
  // So dir-31 accepts exactly 400 files: 'item-31-0000.ts' .. 'item-31-0399.ts' (#50,000),
  // and truncates right at 'item-31-0400.ts' (#50,001).
  const truncQueries = [
    'item-31-0399.ts',
    'item-31-0400.ts',
    'shared.ts',
    'item-32-0000.ts',
    'too-deep.ts',
  ];
  const truncResult = await locateProjectFiles(truncFiles, truncQueries, { limit: 10 });
  assert.equal(truncResult.truncated, true);
  assert.equal(maxInFlightTrunc, 16);
  for (const item of truncResult.items) {
    assert.deepEqual(
      item.matches,
      serialMatchesFor(serialTrunc, item.name, 10),
      `truncation boundary mismatch vs serial BFS baseline for ${item.name}`,
    );
  }
  assert.deepEqual(
    truncResult.items.find((i) => i.name === 'item-31-0399.ts')?.matches,
    ['dir-31/item-31-0399.ts'],
  );
  assert.deepEqual(
    truncResult.items.find((i) => i.name === 'item-31-0400.ts')?.matches,
    [],
  );
  // Batch 2 (dir-32..dir-39) and Level-2 nested subdirectories must never have been read.
  assert.equal(
    visitedTrunc.some((rel) => /^dir-3[2-9]$/.test(rel) || rel.includes('/nested')),
    false,
    'subsequent readdir batches and deeper levels must stop immediately once truncated',
  );
});

test('locateProjectFiles resolves candidate batches with bounded concurrency while preserving order, limit, and error tolerance', async (t: TestContext) => {
  invalidateProjectIndex();
  const root = path.resolve('virtual-locate-batch-concurrency');

  // Build a virtual tree with 20 distinct files + a multi-match file across 4 depths.
  const rootEntries: VirtualEntry[] = [];
  const subTrees = new Map<string, VirtualEntry[]>();
  for (let i = 0; i < 20; i += 1) {
    rootEntries.push({ name: `mod-${String(i).padStart(2, '0')}.ts`, kind: 'file' });
  }
  rootEntries.push(
    { name: 'denied.ts', kind: 'file' },
    { name: 'a', kind: 'directory' },
    { name: 'b', kind: 'directory' },
    { name: 'c', kind: 'directory' },
    { name: 'd', kind: 'directory' },
  );
  subTrees.set('', rootEntries);
  subTrees.set('a', [{ name: 'multi.ts', kind: 'file' }]);
  subTrees.set('b', [{ name: 'multi.ts', kind: 'file' }]);
  subTrees.set('c', [{ name: 'multi.ts', kind: 'file' }]);
  subTrees.set('d', [{ name: 'multi.ts', kind: 'file' }]);

  const readdirMock = t.mock.method(fs, 'readdir', async (target: string) => {
    const rel = normalizeVirtualDir(root, String(target));
    if (rel !== null && subTrees.has(rel)) {
      return subTrees.get(rel)!.map(makeDirent);
    }
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  });
  syncBuiltinESMExports();
  t.after(() => {
    readdirMock.mock.restore();
    syncBuiltinESMExports();
    invalidateProjectIndex();
  });

  let inFlightResolve = 0;
  let maxInFlightResolve = 0;
  const resolvedPaths: string[] = [];

  const files = {
    root,
    resolve: async (candidate: string) => {
      resolvedPaths.push(candidate);
      inFlightResolve += 1;
      maxInFlightResolve = Math.max(maxInFlightResolve, inFlightResolve);
      try {
        // Reverse delay so later names in the batch finish before earlier names.
        const modMatch = /^mod-(\d+)\.ts$/.exec(candidate);
        const ticks = modMatch ? 22 - Number(modMatch[1]) : 4;
        await yieldTicks(ticks);
        if (candidate === 'denied.ts' || candidate === 'b/multi.ts') {
          throw Object.assign(new Error('Sensitive file'), { code: 'SCOPE_DENIED' });
        }
        return path.join(root, candidate);
      } finally {
        inFlightResolve -= 1;
      }
    },
  } as Files;

  const requested: string[] = [
    '../invalid.ts',
    'mod-00.ts',
    'denied.ts',
    'multi.ts',
    ...Array.from({ length: 19 }, (_, idx) => `mod-${String(idx + 1).padStart(2, '0')}.ts`),
    ' mod-00.ts ',
    'mod-00.ts',
    'sub/bad.ts',
    'missing.ts',
  ];

  const response = await locateProjectFiles(files, requested, { limit: 2 });
  assert.equal(response.truncated, false);
  assert.equal(response.stale, false);
  assert.ok(
    maxInFlightResolve > 1 && maxInFlightResolve <= 8,
    `expected bounded resolve concurrency in (1, 8], got ${maxInFlightResolve}`,
  );
  assert.equal(maxInFlightResolve, 8);

  // Deduplicated raw names preserve exact input order despite out-of-order completion.
  const expectedOrder = [
    '../invalid.ts',
    'mod-00.ts',
    'denied.ts',
    'multi.ts',
    ...Array.from({ length: 19 }, (_, idx) => `mod-${String(idx + 1).padStart(2, '0')}.ts`),
    ' mod-00.ts ',
    'sub/bad.ts',
    'missing.ts',
  ];
  assert.deepEqual(
    response.items.map((item) => item.name),
    expectedOrder,
  );
  assert.deepEqual(response.items[0], { name: '../invalid.ts', matches: [] });
  assert.deepEqual(response.items[1], { name: 'mod-00.ts', matches: ['mod-00.ts'] });
  assert.deepEqual(response.items[2], { name: 'denied.ts', matches: [] });
  // 'a/multi.ts' succeeds (#1), 'b/multi.ts' rejects (tolerated), 'c/multi.ts' succeeds (#2 == limit),
  // and 'd/multi.ts' is skipped without calling files.resolve.
  assert.deepEqual(response.items[3], { name: 'multi.ts', matches: ['a/multi.ts', 'c/multi.ts'] });
  assert.equal(resolvedPaths.includes('d/multi.ts'), false, 'must stop resolving candidates at limit');
  assert.equal(
    resolvedPaths.filter((p) => p === 'mod-00.ts').length,
    1,
    'trimmed duplicates must share a single resolveLocateCandidates run',
  );
  assert.deepEqual(
    response.items.find((item) => item.name === ' mod-00.ts '),
    { name: ' mod-00.ts ', matches: ['mod-00.ts'] },
  );
});

test('trimTimer clears when single-root invalidateProjectIndex drops back to budget and reschedules when an earlier deadline arrives', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
  invalidateProjectIndex();

  const folders = Array.from({ length: 100 }, (_, i) =>
    makeDirent({ name: `dir-${i}`, kind: 'directory' }),
  );
  const frames = Array.from({ length: 500 }, (_, i) =>
    makeDirent({ name: `frame-${i}.png`, kind: 'file' }),
  );
  const roots = Array.from({ length: 7 }, (_, i) => ({
    root: path.resolve(`virtual-timer-${i}`),
    resolve: async (file: string) => file,
  } as Files));
  const blocked = new Map<string, Promise<void>>();

  const readdirMock = t.mock.method(fs, 'readdir', async (directory: string) => {
    const target = String(directory);
    if (path.basename(target).startsWith('dir-')) return frames.slice();
    if (blocked.has(target)) await blocked.get(target);
    return folders.slice();
  });
  syncBuiltinESMExports();

  const setSpy = t.mock.method(globalThis, 'setTimeout');
  const clearSpy = t.mock.method(globalThis, 'clearTimeout');

  t.after(() => {
    clearSpy.mock.restore();
    setSpy.mock.restore();
    readdirMock.mock.restore();
    syncBuiltinESMExports();
    invalidateProjectIndex();
  });

  // Part A: 6 large roots (300,000 paths > 200,000 budget) schedule one trimTimer;
  // invalidating 1 root keeps 250,000 paths (timer kept), invalidating a 2nd root drops to
  // 200,000 paths (timer cleared immediately and trimDeadline reset).
  for (let i = 0; i < 6; i += 1) {
    await locateProjectFile(roots[i]!, 'missing.ts');
  }
  assert.equal(projectIndexCacheStats().size, 6);
  assert.equal(setSpy.mock.callCount(), 1, 'only one trimTimer scheduled for matching deadline');
  const firstTimer = setSpy.mock.calls[0]!.result;
  assert.equal(setSpy.mock.calls[0]!.arguments[1], PROJECT_INDEX_TTL_MS + 1);
  assert.equal(clearSpy.mock.callCount(), 0);

  // Dropping from 300k -> 250k is still above 200k target: keep existing trimTimer.
  invalidateProjectIndex(roots[5]!.root);
  assert.equal(projectIndexCacheStats().size, 5);
  assert.equal(clearSpy.mock.callCount(), 0);

  // Dropping from 250k -> 200k reaches INDEX_TARGET_PATHS: clear trimTimer & reset trimDeadline.
  invalidateProjectIndex(roots[4]!.root);
  assert.equal(projectIndexCacheStats().size, 4);
  assert.equal(clearSpy.mock.callCount(), 1);
  assert.equal(clearSpy.mock.calls[0]!.arguments[0], firstTimer);

  // Remove the remaining 4 roots individually (testing single-root invalidation path, not global clear).
  for (let i = 0; i < 4; i += 1) {
    invalidateProjectIndex(roots[i]!.root);
  }
  assert.equal(projectIndexCacheStats().size, 0);

  // Part B: Advance clock to t = 2,000; start a slow scan on root 0 capturing now = 2,000.
  // At t = 10,000, settle 5 roots (1..5) -> schedules timer at deadline 40,001 (delay 30,001).
  // Then let root 0 settle with completedAt = 2,000 -> earlier deadline 32,001 (< 40,001) must
  // replace the timer with delay 22,001 and evict root 0 right at t = 32,001.
  setSpy.mock.resetCalls();
  clearSpy.mock.resetCalls();

  t.mock.timers.tick(1_000); // Date.now() === 2,000
  let releaseSlow!: () => void;
  blocked.set(
    roots[0]!.root,
    new Promise<void>((resolve) => {
      releaseSlow = resolve;
    }),
  );
  const slowScan = locateProjectFile(roots[0]!, 'missing.ts', { now: () => 2_000 });

  t.mock.timers.tick(8_000); // Date.now() === 10,000
  for (let i = 1; i <= 5; i += 1) {
    await locateProjectFile(roots[i]!, 'missing.ts');
  }
  assert.equal(setSpy.mock.callCount(), 1);
  const laterTimer = setSpy.mock.calls[0]!.result;
  assert.equal(setSpy.mock.calls[0]!.arguments[1], PROJECT_INDEX_TTL_MS + 1); // 30,001 -> deadline 40,001
  assert.equal(clearSpy.mock.callCount(), 0);

  // Release root 0 (completedAt = 2,000 -> expires at 32,001, 8,000ms earlier than 40,001).
  blocked.delete(roots[0]!.root);
  releaseSlow();
  await slowScan;

  assert.equal(projectIndexCacheStats().size, 6);
  assert.equal(clearSpy.mock.callCount(), 1, 'later timer must be cancelled for earlier deadline');
  assert.equal(clearSpy.mock.calls[0]!.arguments[0], laterTimer);
  assert.equal(setSpy.mock.callCount(), 2, 'earlier timer must be scheduled');
  assert.equal(
    setSpy.mock.calls[1]!.arguments[1],
    2_000 + PROJECT_INDEX_TTL_MS + 1 - 10_000,
    'rescheduled delay must target exact earlier deadline (22,001ms)',
  );

  // Inclusive freshness up to t = 32,000, then evict root 0 at t = 32,001 and re-arm for t = 40,001.
  t.mock.timers.tick(22_000); // Date.now() === 32,000
  assert.equal(projectIndexCacheStats().size, 6);

  t.mock.timers.tick(1); // Date.now() === 32,001
  assert.equal(projectIndexCacheStats().size, 5, 'earliest root evicted at 32,001');
  assert.equal(setSpy.mock.callCount(), 3, 'follow-up timer scheduled for remaining 250k paths');
  assert.equal(setSpy.mock.calls[2]!.arguments[1], 8_000);

  t.mock.timers.tick(7_999); // Date.now() === 40,000
  assert.equal(projectIndexCacheStats().size, 5);

  t.mock.timers.tick(1); // Date.now() === 40,001
  assert.equal(projectIndexCacheStats().size, 4, 'settled back to 200k path budget at 40,001');
  assert.equal(setSpy.mock.callCount(), 3, 'no extra timer armed once back within budget');
});
