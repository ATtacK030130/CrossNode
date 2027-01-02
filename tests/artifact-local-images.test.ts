import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { testPng } from './fixtures/png.ts';

// Exercise the JS module shipped in the plugin, without installing it.
const source = new URL('../plugins/crossnode-artifact/src/host/local-images.mjs', import.meta.url);
const { createImageService, findImageDecoder } = await import(source.href);
const MiB = 1024 * 1024;

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'artifact-images-'));
  const projectRoot = path.join(dir, 'project');
  const tempDir = path.join(dir, 'decoder');
  const service = createImageService({ projectRoot, tempDir });
  t.after(async () => {
    try { await service.dispose(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  await mkdir(projectRoot);
  await mkdir(tempDir);
  const file = path.join(projectRoot, 'over.png');
  await writeFile(file, '');
  await truncate(file, 32 * MiB + 1);
  return { projectRoot, service };
}

test('Artifact reports size, path and format errors only in the affected slots', async t => {
  const { projectRoot, service } = await fixture(t);
  await writeFile(path.join(projectRoot, 'fake.jpg'), testPng());
  const errors: unknown[] = [];
  const images = await service.preview(['./over.png', './missing.png', '../outside.png', './fake.jpg'], { errors });
  assert.deepEqual(images, [null, null, null, null]);
  assert.deepEqual(errors, ['too_large', 'not_found', 'denied', 'format']);
});

test('Artifact loads more than 12 images and 24 MiB even with a failed item in the middle', async t => {
  const { projectRoot, service } = await fixture(t);
  if (!await findImageDecoder(projectRoot)) return t.skip('No local image decoder');
  const paths = Array.from({ length: 13 }, (_, i) => './' + i + '.png');
  const png = testPng(2 * MiB);
  for (const name of paths) await writeFile(path.join(projectRoot, name), png);
  paths.splice(6, 0, './over.png');
  const errors: unknown[] = [];
  const images = await service.preview(paths, { errors });
  assert.deepEqual(errors, paths.map(name => name === './over.png' ? 'too_large' : null));
  assert.equal(images.length, paths.length);
  for (const [i, name] of paths.entries()) {
    if (name === './over.png') assert.equal(images[i], null);
    else assert.match(images[i]?.dataUrl, /^data:image\/webp;base64,/);
  }
  const selected = await service.preview(paths, { fullIndex: 13, errors });
  assert.deepEqual(errors, paths.map(() => null));
  assert.match(selected[13]?.dataUrl, /^data:image\/webp;base64,/);
});
