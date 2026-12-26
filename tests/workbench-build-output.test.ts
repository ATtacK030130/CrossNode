import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { build } from 'esbuild';
import {
  publishWorkbench,
  copyWorkbenchBuild,
  pruneWorkbenchOutput,
} from '../scripts/workbench-output.ts';

async function removeFixture(root: string) {
  const resolved = await fs.realpath(root);
  assert.equal(path.dirname(resolved).toLowerCase(), (await fs.realpath(os.tmpdir())).toLowerCase());
  assert.match(path.basename(resolved), /^workbench-(?:output|old-build)-/);
  await fs.rm(resolved, { recursive: true, force: true });
}

test('two split builds preserve live chunks but package only current graph and one complete CSS', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-output-'));
  t.after(() => removeFixture(root));
  const src = path.join(root, 'src'),
    output = path.join(root, 'workbench');
  await fs.mkdir(src);
  await fs.writeFile(
    path.join(src, 'app.ts'),
    "import './shell.css';export const load=()=>import('./feature.ts');",
  );
  await fs.writeFile(path.join(src, 'shell.css'), '.shell{color:red}');
  await fs.writeFile(path.join(src, 'feature.css'), '.feature{color:green}');
  const compile = () =>
    build({
      entryPoints: [path.join(src, 'app.ts')],
      outdir: output,
      splitting: true,
      bundle: true,
      write: false,
      metafile: true,
      format: 'esm',
      chunkNames: 'chunks/[name]-[hash]',
    });
  await fs.writeFile(
    path.join(src, 'feature.ts'),
    "import './feature.css';export const value='first';",
  );
  const first = await publishWorkbench(
    await compile(),
    output,
    Buffer.from('<link href="app.css"><script src="app.js"></script>'),
  );
  const oldChunk = first.files.find(
    (f) => f.path.startsWith('chunks/') && f.path.endsWith('.js'),
  )!.path;
  await fs.writeFile(path.join(output, 'chunks/stale.css'), 'unused');
  await fs.mkdir(path.join(output, 'assets'), { recursive: true });
  await fs.writeFile(path.join(output, 'assets/stale.png'), 'unused');
  await fs.writeFile(
    path.join(src, 'feature.ts'),
    "import './feature.css';export const value='second';",
  );
  const second = await publishWorkbench(
    await compile(),
    output,
    Buffer.from('<link href="app.css"><script src="app.js"></script>'),
  );
  assert.ok(
    await fs.stat(path.join(output, oldChunk)),
    'already-open windows retain their imported version',
  );
  assert.equal(
    (await fs.readdir(path.join(output, 'chunks'))).some((f) => f.endsWith('.css')),
    false,
  );
  assert.match(await fs.readFile(path.join(output, 'app.css'), 'utf8'), /\.feature/);
  const release = path.join(root, 'release');
  await copyWorkbenchBuild(output, release);
  assert.equal(
    await fs.access(path.join(release, oldChunk)).then(
      () => true,
      () => false,
    ),
    false,
  );
  assert.equal(
    await fs.access(path.join(release, 'assets/stale.png')).then(
      () => true,
      () => false,
    ),
    false,
  );
  const emitted = (await fs.readdir(release, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile())
    .map((f) => path.relative(release, path.join(f.parentPath, f.name)).replaceAll('\\', '/'))
    .sort();
  assert.deepEqual(emitted, second.files.map((f) => f.path).sort());
  const before = await fs.readFile(path.join(output, 'app.js'));
  await fs.writeFile(path.join(src, 'feature.ts'), 'export const broken = ;');
  await assert.rejects(compile());
  assert.deepEqual(await fs.readFile(path.join(output, 'app.js')), before);
  const current = second.files.find((f) => f.path.endsWith('.js') && f.path.startsWith('chunks/'))!;
  await fs.appendFile(path.join(output, current.path), 'tampered');
  await assert.rejects(
    copyWorkbenchBuild(output, path.join(root, 'tampered')),
    /changed during packaging/,
  );
});

test('package rejects pre-manifest outputs instead of copying stale files', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-old-build-'));
  t.after(() => removeFixture(root));
  await assert.rejects(
    copyWorkbenchBuild(root, path.join(root, 'release')),
    /Rebuild workbench before packaging/,
  );
});

test('publish skips unchanged hashed assets, heals corrupted files, bounds retained generations and prunes orphans', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-output-'));
  t.after(() => removeFixture(root));
  const src = path.join(root, 'src'),
    output = path.join(root, 'workbench');
  await fs.mkdir(src);
  await fs.writeFile(path.join(src, 'hero.png'), Buffer.from('static-image-payload'));
  await fs.writeFile(path.join(src, 'shell.css'), '.shell{color:red}');
  await fs.writeFile(
    path.join(src, 'app.ts'),
    "import './shell.css';import img from './hero.png';export const asset=img;export const load=()=>import('./feature.ts');",
  );
  const compile = (sourcemap = false) =>
    build({
      entryPoints: [path.join(src, 'app.ts')],
      outdir: output,
      splitting: true,
      bundle: true,
      write: false,
      metafile: true,
      sourcemap,
      format: 'esm',
      chunkNames: 'chunks/[name]-[hash]',
      assetNames: 'assets/[name]-[hash]',
      loader: { '.png': 'file' },
    });

  await fs.writeFile(path.join(src, 'feature.ts'), "export const v='gen1';");
  const gen1 = await publishWorkbench(await compile(true), output, Buffer.from('<html/>'));
  const assetRel = gen1.files.find((f) => f.path.startsWith('assets/'))!.path;
  const chunk1 = gen1.files.find((f) => f.path.startsWith('chunks/') && f.path.endsWith('.js'))!.path;
  assert.ok(gen1.files.some((f) => f.path.endsWith('.map')));

  // Backdate mtime on the unchanged asset to prove rebuild does not rewrite it.
  const fixedTime = new Date('2025-01-01T00:00:00Z');
  await fs.utimes(path.join(output, assetRel), fixedTime, fixedTime);

  await fs.writeFile(path.join(src, 'feature.ts'), "export const v='gen2';");
  const gen2 = await publishWorkbench(await compile(false), output, Buffer.from('<html/>'));
  const chunk2 = gen2.files.find((f) => f.path.startsWith('chunks/') && f.path.endsWith('.js'))!.path;
  assert.equal((await fs.stat(path.join(output, assetRel))).mtime.toISOString(), fixedTime.toISOString());
  // Sourcemaps from gen1 were pruned automatically once sourcemap was turned off.
  assert.equal((await fs.readdir(output)).some((f) => f.endsWith('.map')), false);
  assert.equal((await fs.readdir(path.join(output, 'chunks'))).some((f) => f.endsWith('.map')), false);

  // Corrupting an existing asset with same-length bytes is detected via SHA-256 and healed.
  await fs.writeFile(path.join(output, assetRel), Buffer.from('tampered-same-length'));
  await publishWorkbench(await compile(false), output, Buffer.from('<html/>'));
  assert.deepEqual(await fs.readFile(path.join(output, assetRel)), Buffer.from('static-image-payload'));

  await fs.writeFile(path.join(src, 'feature.ts'), "export const v='gen3';");
  const gen3 = await publishWorkbench(await compile(false), output, Buffer.from('<html/>'));
  const chunk3 = gen3.files.find((f) => f.path.startsWith('chunks/') && f.path.endsWith('.js'))!.path;
  assert.ok(await fs.stat(path.join(output, chunk1)), '2 prior generations remain available');
  assert.ok(await fs.stat(path.join(output, chunk2)));

  await fs.writeFile(path.join(src, 'feature.ts'), "export const v='gen4';");
  await publishWorkbench(await compile(false), output, Buffer.from('<html/>'));
  assert.equal(
    await fs.access(path.join(output, chunk1)).then(() => true, () => false),
    false,
    'oldest generation beyond retention window is evicted',
  );
  assert.ok(await fs.stat(path.join(output, chunk2)));
  assert.ok(await fs.stat(path.join(output, chunk3)));

  await fs.writeFile(path.join(output, 'chunks/orphan-legacy.js'), 'orphan');
  await fs.writeFile(path.join(output, 'assets/orphan-legacy.mp4'), 'orphan');
  const pruned = await pruneWorkbenchOutput(output);
  assert.equal(pruned.removedFiles, 2);
  assert.ok(await fs.stat(path.join(output, chunk2)), 'retained generation survives prune');

  // When index.html has a </head>, publishWorkbench embeds a deterministic crossnode-build meta
  // that changes whenever the bundle graph (including a lazy chunk) changes.
  await fs.writeFile(path.join(src, 'feature.ts'), "export const v='meta1';");
  await publishWorkbench(
    await compile(false),
    output,
    Buffer.from('<!doctype html><html><head></head><body></body></html>'),
  );
  const html1 = await fs.readFile(path.join(output, 'index.html'), 'utf8');
  const build1 = html1.match(/<meta name="crossnode-build" content="([a-f0-9]{16})">/)?.[1];
  assert.ok(build1, 'crossnode-build meta injected into index.html');

  await fs.writeFile(path.join(src, 'feature.ts'), "export const v='meta2';");
  await publishWorkbench(
    await compile(false),
    output,
    Buffer.from('<!doctype html><html><head></head><body></body></html>'),
  );
  const html2 = await fs.readFile(path.join(output, 'index.html'), 'utf8');
  const build2 = html2.match(/<meta name="crossnode-build" content="([a-f0-9]{16})">/)?.[1];
  assert.ok(build2 && build2 !== build1, 'crossnode-build meta updates when a lazy chunk changes');
});
