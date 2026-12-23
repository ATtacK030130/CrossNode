import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';
import {
  FileLocateCache,
  type FileLocateBatchResponse,
  type FileLocateScope,
} from '../packages/workbench/src/lib-file-locate-cache.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('peek returns undefined on cold miss, returns cached paths immediately after resolution, and does not mutate LRU state', async () => {
  let now = 1_000;
  const calls: Array<{ scope: FileLocateScope; names: string[] }> = [];
  const cache = new FileLocateCache(
    {
      locateBatch: async (scope, names) => {
        calls.push({ scope, names });
        return {
          items: names.map((name) => ({ name, matches: [`src/${name}`] })),
        };
      },
    },
    { maxScopes: 2, maxEntriesPerScope: 2, now: () => now },
  );

  const scopeA: FileLocateScope = { projectId: 'proj-a' };
  const scopeB: FileLocateScope = { projectId: 'proj-b' };
  const scopeC: FileLocateScope = { projectId: 'proj-c' };

  assert.equal(cache.peek(scopeA, 'a.ts'), undefined);
  assert.equal(calls.length, 0, 'peek must never trigger a transport call');

  assert.deepEqual(await cache.locate(scopeA, 'a.ts'), ['src/a.ts']);
  assert.deepEqual(cache.peek(scopeA, 'a.ts'), ['src/a.ts']);

  assert.deepEqual(await cache.locate(scopeA, 'b.ts'), ['src/b.ts']);
  // Peek a.ts; because peek is pure, a.ts stays the oldest entry in scopeA.
  assert.deepEqual(cache.peek(scopeA, 'a.ts'), ['src/a.ts']);
  assert.deepEqual(await cache.locate(scopeA, 'c.ts'), ['src/c.ts']);
  assert.equal(cache.peek(scopeA, 'a.ts'), undefined, 'peek must not refresh entry LRU recency');
  assert.deepEqual(cache.peek(scopeA, 'b.ts'), ['src/b.ts']);
  assert.deepEqual(cache.peek(scopeA, 'c.ts'), ['src/c.ts']);

  // Peek scopeA after adding scopeB; scopeA remains the oldest scope and is evicted by scopeC.
  assert.deepEqual(await cache.locate(scopeB, 'b.ts'), ['src/b.ts']);
  assert.deepEqual(cache.peek(scopeA, 'b.ts'), ['src/b.ts']);
  assert.deepEqual(await cache.locate(scopeC, 'c.ts'), ['src/c.ts']);
  assert.equal(cache.peek(scopeA, 'b.ts'), undefined, 'peek must not refresh scope LRU recency');
  assert.deepEqual(cache.peek(scopeB, 'b.ts'), ['src/b.ts']);
  assert.deepEqual(cache.peek(scopeC, 'c.ts'), ['src/c.ts']);

  now += 120_000;
  assert.equal(cache.peek(scopeC, 'c.ts'), undefined, 'expired entries peek as undefined');
});

test('simultaneous locate calls batch in a single microtask with deduplication and promise coalescing', async () => {
  const batches: string[][] = [];
  const cache = new FileLocateCache({
    locateBatch: async (_scope, names) => {
      batches.push([...names]);
      return {
        items: names.map((name) => ({
          name,
          matches: name === 'missing.ts' ? [] : [`pkg/${name}`],
        })),
      };
    },
  });

  const scope: FileLocateScope = { projectId: 'proj-1' };
  const p1 = cache.locate(scope, 'a.ts');
  const p2 = cache.locate(scope, 'b.ts');
  const p3 = cache.locate(scope, 'a.ts');
  const p4 = cache.locate(scope, 'missing.ts');
  const p5 = cache.locate(scope, 'b.ts');

  assert.equal(p1, p3, 'duplicate in-flight names coalesce to the same promise');
  assert.equal(p2, p5, 'duplicate in-flight names coalesce to the same promise');

  const results = await Promise.all([p1, p2, p3, p4, p5]);
  assert.deepEqual(results, [
    ['pkg/a.ts'],
    ['pkg/b.ts'],
    ['pkg/a.ts'],
    [],
    ['pkg/b.ts'],
  ]);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0], ['a.ts', 'b.ts', 'missing.ts']);

  // Subsequent locates hit cache with zero additional RPCs.
  assert.deepEqual(await cache.locate(scope, 'a.ts'), ['pkg/a.ts']);
  assert.deepEqual(await cache.locate(scope, 'missing.ts'), []);
  assert.equal(batches.length, 1);
});

test('batches larger than maxBatchSize are split into bounded chunks', async () => {
  const batchSizes: number[] = [];
  const cache = new FileLocateCache({
    locateBatch: async (_scope, names) => {
      batchSizes.push(names.length);
      return {
        items: names.map((name) => ({ name, matches: [`dir/${name}`] })),
      };
    },
  });

  const scope: FileLocateScope = { projectId: 'proj-big' };
  const names = Array.from({ length: 105 }, (_, i) => `file-${i}.ts`);
  const results = await Promise.all(names.map((name) => cache.locate(scope, name)));

  assert.deepEqual(batchSizes, [100, 5]);
  assert.equal(results.length, 105);
  assert.deepEqual(results[0], ['dir/file-0.ts']);
  assert.deepEqual(results[104], ['dir/file-104.ts']);
});

test('positive hits use positiveTtlMs while misses expire quickly after negativeTtlMs', async () => {
  let now = 10_000;
  let calls = 0;
  let created = false;
  const cache = new FileLocateCache(
    {
      locateBatch: async (_scope, names) => {
        calls += 1;
        return {
          items: names.map((name) => {
            if (name === 'found.ts') return { name, matches: ['src/found.ts'] };
            return { name, matches: created ? ['src/missing.ts'] : [] };
          }),
        };
      },
    },
    { now: () => now },
  );

  const scope: FileLocateScope = { projectId: 'proj-ttl' };
  const [found, missing] = await Promise.all([
    cache.locate(scope, 'found.ts'),
    cache.locate(scope, 'missing.ts'),
  ]);
  assert.deepEqual(found, ['src/found.ts']);
  assert.deepEqual(missing, []);
  assert.equal(calls, 1);

  now += 4_999;
  assert.deepEqual(cache.peek(scope, 'found.ts'), ['src/found.ts']);
  assert.deepEqual(cache.peek(scope, 'missing.ts'), []);

  now += 1; // +5_000ms: default negative TTL elapsed
  assert.deepEqual(cache.peek(scope, 'found.ts'), ['src/found.ts']);
  assert.equal(cache.peek(scope, 'missing.ts'), undefined);

  created = true;
  assert.deepEqual(await cache.locate(scope, 'found.ts'), ['src/found.ts']);
  assert.equal(calls, 1, 'positive entry stays cached before positiveTtlMs');
  assert.deepEqual(await cache.locate(scope, 'missing.ts'), ['src/missing.ts']);
  assert.equal(calls, 2, 'expired negative entry re-fetches and sees newly created file');

  now = 10_000 + 120_000; // default positive TTL elapsed for found.ts
  assert.equal(cache.peek(scope, 'found.ts'), undefined);
});

test('stale batch responses cache positive hits but never negative-cache misses', async () => {
  let calls = 0;
  const cache = new FileLocateCache({
    locateBatch: async (_scope, names) => {
      calls += 1;
      return {
        stale: true,
        items: names.map((name) => ({
          name,
          matches: name === 'found.ts' ? ['src/found.ts'] : [],
        })),
      };
    },
  });

  const scope: FileLocateScope = { projectId: 'proj-stale' };
  const [found, missing] = await Promise.all([
    cache.locate(scope, 'found.ts'),
    cache.locate(scope, 'missing.ts'),
  ]);
  assert.deepEqual(found, ['src/found.ts']);
  assert.deepEqual(missing, []);
  assert.deepEqual(cache.peek(scope, 'found.ts'), ['src/found.ts']);
  assert.equal(cache.peek(scope, 'missing.ts'), undefined);

  await cache.locate(scope, 'missing.ts');
  assert.equal(calls, 2, 'stale miss is re-queried on next locate');
});

test('scopes isolate projectId and workspaceId (primary vs worktree) across concurrent batches', async () => {
  const seen: Array<{ projectId: string; workspaceId: string | null | undefined; names: string[] }> = [];
  const cache = new FileLocateCache({
    locateBatch: async (scope, names) => {
      seen.push({ projectId: scope.projectId, workspaceId: scope.workspaceId, names: [...names] });
      const prefix = `${scope.projectId}/${scope.workspaceId ?? 'primary'}`;
      return {
        items: names.map((name) => ({ name, matches: [`${prefix}/${name}`] })),
      };
    },
  });

  const p1Implicit: FileLocateScope = { projectId: 'p1' };
  const p1Null: FileLocateScope = { projectId: 'p1', workspaceId: null };
  const p1Worktree: FileLocateScope = { projectId: 'p1', workspaceId: 'wt-1' };
  const p2Primary: FileLocateScope = { projectId: 'p2' };

  const [r1, r2, r3, r4] = await Promise.all([
    cache.locate(p1Implicit, 'app.ts'),
    cache.locate(p1Null, 'app.ts'),
    cache.locate(p1Worktree, 'app.ts'),
    cache.locate(p2Primary, 'app.ts'),
  ]);

  assert.deepEqual(r1, ['p1/primary/app.ts']);
  assert.deepEqual(r2, ['p1/primary/app.ts']);
  assert.deepEqual(r3, ['p1/wt-1/app.ts']);
  assert.deepEqual(r4, ['p2/primary/app.ts']);
  assert.equal(seen.length, 3, 'undefined and null workspaceId share the primary scope bucket');
  assert.deepEqual(cache.peek(p1Implicit, 'app.ts'), ['p1/primary/app.ts']);
  assert.deepEqual(cache.peek(p1Worktree, 'app.ts'), ['p1/wt-1/app.ts']);
  assert.deepEqual(cache.peek(p2Primary, 'app.ts'), ['p2/primary/app.ts']);
});

test('invalidateMisses clears negative entries, preserves positive hits, and prevents stale in-flight misses from poisoning cache', async () => {
  const inflight = deferred<FileLocateBatchResponse>();
  const raceStarted = deferred<void>();
  let batchCount = 0;
  const cache = new FileLocateCache({
    locateBatch: async (_scope, names) => {
      batchCount += 1;
      if (names.includes('race-miss.ts')) {
        raceStarted.resolve();
        return inflight.promise;
      }
      return {
        items: names.map((name) => ({
          name,
          matches: name.startsWith('kept') ? [`src/${name}`] : [],
        })),
      };
    },
  });

  const p1Primary: FileLocateScope = { projectId: 'p1' };
  const p1Worktree: FileLocateScope = { projectId: 'p1', workspaceId: 'wt-1' };
  const p2Primary: FileLocateScope = { projectId: 'p2' };

  await Promise.all([
    cache.locate(p1Primary, 'kept.ts'),
    cache.locate(p1Primary, 'absent.ts'),
    cache.locate(p1Worktree, 'kept-wt.ts'),
    cache.locate(p1Worktree, 'absent-wt.ts'),
    cache.locate(p2Primary, 'absent-p2.ts'),
  ]);

  assert.deepEqual(cache.peek(p1Primary, 'absent.ts'), []);
  assert.deepEqual(cache.peek(p1Worktree, 'absent-wt.ts'), []);
  assert.deepEqual(cache.peek(p2Primary, 'absent-p2.ts'), []);

  // Launch an in-flight batch for p1Primary and wait until locateBatch starts.
  const raceMissPromise = cache.locate(p1Primary, 'race-miss.ts');
  const raceFoundPromise = cache.locate(p1Primary, 'race-found.ts');
  await raceStarted.promise;
  assert.equal(batchCount, 4);

  // Scoped workspace invalidation only clears that workspace's misses.
  cache.invalidateMisses('p1', 'wt-1');
  assert.equal(cache.peek(p1Worktree, 'absent-wt.ts'), undefined);
  assert.deepEqual(cache.peek(p1Worktree, 'kept-wt.ts'), ['src/kept-wt.ts']);
  assert.deepEqual(cache.peek(p1Primary, 'absent.ts'), []);

  // Project-wide invalidation clears all p1 misses and bumps missEpoch while race batch is in-flight.
  cache.invalidateMisses('p1');
  assert.equal(cache.peek(p1Primary, 'absent.ts'), undefined);
  assert.deepEqual(cache.peek(p1Primary, 'kept.ts'), ['src/kept.ts']);
  assert.deepEqual(cache.peek(p2Primary, 'absent-p2.ts'), [], 'other projects stay untouched');

  inflight.resolve({
    items: [
      { name: 'race-miss.ts', matches: [] },
      { name: 'race-found.ts', matches: ['src/race-found.ts'] },
    ],
  });

  assert.deepEqual(await raceMissPromise, []);
  assert.deepEqual(await raceFoundPromise, ['src/race-found.ts']);
  assert.equal(
    cache.peek(p1Primary, 'race-miss.ts'),
    undefined,
    'in-flight miss started before invalidateMisses must not be negative-cached',
  );
  assert.deepEqual(
    cache.peek(p1Primary, 'race-found.ts'),
    ['src/race-found.ts'],
    'positive hit from the same in-flight batch is still cached',
  );
});

test('invalidateFile removes entries by case-insensitive basename or full/normalized path', async () => {
  const cache = new FileLocateCache({
    locateBatch: async (_scope, names) => ({
      items: names.map((name) => {
        if (name === 'App.tsx') return { name, matches: ['src/ui/App.tsx'] };
        if (name === 'util.ts') return { name, matches: ['src/lib/util.ts'] };
        if (name === 'dup.ts') return { name, matches: ['src/nested/dup.ts'] };
        if (name === 'alias') return { name, matches: ['src/real-target.ts'] };
        return { name, matches: [`src/${name}`] };
      }),
    }),
  });

  const scope: FileLocateScope = { projectId: 'proj-del' };
  await Promise.all([
    cache.locate(scope, 'App.tsx'),
    cache.locate(scope, 'util.ts'),
    cache.locate(scope, 'dup.ts'),
    cache.locate(scope, 'alias'),
    cache.locate(scope, 'keep.ts'),
  ]);

  cache.invalidateFile(scope, 'app.tsx');
  assert.equal(cache.peek(scope, 'App.tsx'), undefined);

  cache.invalidateFile(scope, './src/lib/util.ts');
  assert.equal(cache.peek(scope, 'util.ts'), undefined);

  cache.invalidateFile(scope, 'src\\nested\\dup.ts');
  assert.equal(cache.peek(scope, 'dup.ts'), undefined);

  cache.invalidateFile(scope, 'src/real-target.ts');
  assert.equal(cache.peek(scope, 'alias'), undefined);

  assert.deepEqual(cache.peek(scope, 'keep.ts'), ['src/keep.ts']);
});

test('falls back to locateSingle on NOT_FOUND/INVALID_REQUEST and does not poison cache on transient errors', async () => {
  for (const code of ['NOT_FOUND', 'INVALID_REQUEST'] as const) {
    let batchCalls = 0;
    const singleCalls: string[] = [];
    const cache = new FileLocateCache({
      locateBatch: async () => {
        batchCalls += 1;
        throw Object.assign(new Error(`Unsupported: ${code}`), { code });
      },
      locateSingle: async (_scope, name) => {
        singleCalls.push(name);
        if (name === 'boom.ts') throw new Error('single failure');
        return [`fallback/${name}`];
      },
    });

    const scope: FileLocateScope = { projectId: `proj-${code}` };
    const [okResult, boomResult] = await Promise.allSettled([
      cache.locate(scope, 'ok.ts'),
      cache.locate(scope, 'boom.ts'),
    ]);
    assert.equal(okResult.status, 'fulfilled');
    if (okResult.status === 'fulfilled') {
      assert.deepEqual(okResult.value, ['fallback/ok.ts']);
    }
    assert.equal(boomResult.status, 'rejected');
    assert.equal(batchCalls, 1);
    assert.deepEqual(singleCalls, ['ok.ts', 'boom.ts']);
    assert.deepEqual(cache.peek(scope, 'ok.ts'), ['fallback/ok.ts']);
    assert.equal(cache.peek(scope, 'boom.ts'), undefined, 'failed single lookup must not poison cache');

    // Subsequent requests bypass locateBatch once batchUnsupported is detected.
    assert.deepEqual(await cache.locate(scope, 'next.ts'), ['fallback/next.ts']);
    assert.equal(batchCalls, 1);

    // clear() resets batchUnsupported so batching is retried on fresh sessions.
    cache.clear();
    assert.deepEqual(await cache.locate(scope, 'after-clear.ts'), ['fallback/after-clear.ts']);
    assert.equal(batchCalls, 2);
  }

  // Transient network errors reject callers without poisoning cache or sticking inFlight.
  let attempts = 0;
  const flaky = new FileLocateCache({
    locateBatch: async (_scope, names) => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('network down'), { code: 'TRANSPORT_UNKNOWN' });
      return { items: names.map((name) => ({ name, matches: [`ok/${name}`] })) };
    },
    locateSingle: async () => {
      throw new Error('should not fall back on transient network errors');
    },
  });
  const scope: FileLocateScope = { projectId: 'proj-flaky' };
  await assert.rejects(flaky.locate(scope, 'retry.ts'), /network down/);
  assert.equal(flaky.peek(scope, 'retry.ts'), undefined);
  assert.deepEqual(await flaky.locate(scope, 'retry.ts'), ['ok/retry.ts']);
  assert.equal(attempts, 2);

  // Deleted workspace returning NOT_FOUND from BOTH batch and single must NOT permanently disable batching.
  let validBatchCalls = 0;
  const deletedWs = new FileLocateCache({
    locateBatch: async (s, names) => {
      if (s.workspaceId === 'deleted-wt') {
        throw Object.assign(new Error('Workspace not found.'), { code: 'NOT_FOUND' });
      }
      validBatchCalls += 1;
      return { items: names.map((name) => ({ name, matches: [`valid/${name}`] })) };
    },
    locateSingle: async (s, name) => {
      if (s.workspaceId === 'deleted-wt') {
        throw Object.assign(new Error('Workspace not found.'), { code: 'NOT_FOUND' });
      }
      return [`single/${name}`];
    },
  });
  await assert.rejects(
    deletedWs.locate({ projectId: 'p-live', workspaceId: 'deleted-wt' }, 'a.ts'),
    /Workspace not found/,
  );
  assert.deepEqual(
    await deletedWs.locate({ projectId: 'p-live' }, 'b.ts'),
    ['valid/b.ts'],
    'valid scope must continue using locateBatch',
  );
  assert.equal(validBatchCalls, 1);
});

test('LRU eviction enforces maxEntriesPerScope and maxScopes while refreshing recency on locate hits', async () => {
  const cache = new FileLocateCache(
    {
      locateBatch: async (scope, names) => ({
        items: names.map((name) => ({ name, matches: [`${scope.projectId}/${name}`] })),
      }),
    },
    { maxScopes: 2, maxEntriesPerScope: 2 },
  );

  const s1: FileLocateScope = { projectId: 's1' };
  const s2: FileLocateScope = { projectId: 's2' };
  const s3: FileLocateScope = { projectId: 's3' };

  await cache.locate(s1, 'a.ts');
  await cache.locate(s1, 'b.ts');
  // Async cache hit on a.ts promotes it ahead of b.ts.
  assert.deepEqual(await cache.locate(s1, 'a.ts'), ['s1/a.ts']);
  await cache.locate(s1, 'c.ts');
  assert.equal(cache.peek(s1, 'b.ts'), undefined, 'least recently used entry is evicted');
  assert.deepEqual(cache.peek(s1, 'a.ts'), ['s1/a.ts']);
  assert.deepEqual(cache.peek(s1, 'c.ts'), ['s1/c.ts']);

  await cache.locate(s2, 'x.ts');
  // Async cache hit on s1 promotes s1 ahead of s2.
  assert.deepEqual(await cache.locate(s1, 'a.ts'), ['s1/a.ts']);
  await cache.locate(s3, 'z.ts');
  assert.equal(cache.peek(s2, 'x.ts'), undefined, 'least recently used scope is evicted');
  assert.deepEqual(cache.peek(s1, 'a.ts'), ['s1/a.ts']);
  assert.deepEqual(cache.peek(s3, 'z.ts'), ['s3/z.ts']);
});

test('previewRpcGuard allowlists files.locate_batch as a safe read', () => {
  assert.doesNotThrow(() =>
    previewRpcGuard('demo-project', 'files.locate_batch', {
      project_id: 'demo-project',
      names: ['app.tsx'],
      limit: 1,
    }),
  );
  assert.throws(
    () =>
      previewRpcGuard('demo-project', 'files.locate_batch', {
        project_id: 'other-project',
        names: ['app.tsx'],
      }),
    { code: 'SCOPE_DENIED' },
  );
});

test('Markdown shows chips for file names written as plain text once the project has them', async () => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundled = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { renderToStaticMarkup } from 'react-dom/server';
        import { Markdown } from '${src}/ui-markdown.tsx';
        import { ReplyActionsContext } from '${src}/ui-file-refs.tsx';
        export function render(text: string, files?: string[]) {
          const actions = files && {
            openFile: () => {},
            locate: async () => [],
            peekLocate: (name: string) => files.filter((file) => file.split('/').pop() === name),
          };
          return renderToStaticMarkup(
            <ReplyActionsContext.Provider value={actions ?? null}><Markdown text={text} /></ReplyActionsContext.Provider>);
        }
      `,
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom'],
    loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty' },
  });
  const mod = { exports: {} as Record<string, unknown> };
  new Function('require', 'module', 'exports', bundled.outputFiles[0]!.text)(createRequire(import.meta.url), mod, mod.exports);
  const { render } = mod.exports as { render: (text: string, files?: string[]) => string };
  const chips = (html: string) => [...html.matchAll(/<button[^>]*class="md-file".*?<bdi>(.*?)<\/bdi>/g)].map((m) => m[1]);

  const covers = ['16x9', '4x3', '3x4'].map((ratio) => `Claude-Opus-5.6-前端展示-封面-${ratio}.jpg`);
  const reply = '文件在 `D:\\PythonCode\\Agent\\测试`：\n' + covers.map((name) => `- ${name}`).join('\n');
  assert.deepEqual(chips(render(reply, covers)), covers);
  assert.deepEqual(chips(render(reply, [])), [], 'names the project lacks stay text');
  assert.match(render(reply, []), new RegExp(`<li>${covers[0]}</li>`));
  assert.match(render(reply), new RegExp(`<li>${covers[0]}</li>`), 'no provider keeps plain text');

  const files = ['src/cover.js', 'src/a.ts', 'b.ts'];
  assert.deepEqual(chips(render('改cover.js开头，**a.ts和b.ts**也要改', files)), ['cover.js', 'a.ts', 'b.ts']);
  // Link text is already a control of its own.
  assert.deepEqual(chips(render('[cover.js](https://example.com/)', files)), []);
  assert.equal(render('[cover.js](src/cover.js)', files).match(/<button/g)?.length, 1);
});

test('BareFileChip renders FileChip synchronously on initial paint when peekLocate hits', async () => {
  const uiFileRefsPath = path.resolve('packages/workbench/src/ui-file-refs.tsx').replaceAll('\\', '/');
  const bundled = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { BareFileChip, ReplyActionsContext } from '${uiFileRefsPath}';

        export function renderCase(kind: 'hit' | 'miss' | 'cold' | 'no-peek') {
          let locateCalls = 0;
          const actions = {
            openFile: () => {},
            locate: async () => { locateCalls += 1; return ['src/should-not-run-on-ssr.ts']; },
            ...(kind === 'no-peek' ? {} : {
              peekLocate: (name: string) =>
                kind === 'hit' && name === 'app.tsx' ? ['packages/workbench/src/app.tsx']
                : kind === 'miss' ? []
                : undefined,
            }),
          };
          const html = renderToStaticMarkup(
            <ReplyActionsContext.Provider value={actions}>
              <BareFileChip
                bare={{ name: 'app.tsx', line: 42 }}
                fallback={<code className="md-code">app.tsx:42</code>}
              />
            </ReplyActionsContext.Provider>
          );
          return { html, locateCalls };
        }
      `,
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    packages: 'external',
    loader: { '.css': 'empty' },
  });
  const code = bundled.outputFiles[0]!.text;
  const mod = { exports: {} as Record<string, unknown> };
  const req = createRequire(import.meta.url);
  new Function('require', 'module', 'exports', code)(req, mod, mod.exports);
  const { renderCase } = mod.exports as {
    renderCase: (kind: 'hit' | 'miss' | 'cold' | 'no-peek') => { html: string; locateCalls: number };
  };

  const hit = renderCase('hit');
  assert.match(hit.html, /class="md-file"/, 'cache hit renders FileChip on initial paint');
  assert.match(hit.html, /app\.tsx:42/);
  assert.match(hit.html, /packages\/workbench\/src\/app\.tsx:42/);
  assert.equal(hit.locateCalls, 0);

  const miss = renderCase('miss');
  assert.match(miss.html, /<code class="md-code">app\.tsx:42<\/code>/);
  assert.doesNotMatch(miss.html, /class="md-file"/);

  const cold = renderCase('cold');
  assert.match(cold.html, /<code class="md-code">app\.tsx:42<\/code>/);
  assert.doesNotMatch(cold.html, /class="md-file"/);

  const noPeek = renderCase('no-peek');
  assert.match(noPeek.html, /<code class="md-code">app\.tsx:42<\/code>/);
  assert.doesNotMatch(noPeek.html, /class="md-file"/);
});
