import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { hash } from '../packages/p0-host/src/hash.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-batch-range-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-batch-range-'));
    await fs.rm(real, { recursive: true });
  });
  const read = async (paths: string[], range?: Record<string, unknown>) => {
    const result = await host.invoke(fixture.token, {
      protocol_version: '0.1', tool: 'files_read', arguments: { paths, range },
    }) as { data: { files: Array<{ path: string; content: string; hash: string; next_offset: number | null }> } };
    return result.data.files;
  };
  return { ...fixture, read };
}

test('batch line ranges apply independently in path order and preserve per-file versions', async t => {
  const f = await setup(t);
  const first = 'first\r\nalpha\r\nlast';
  const second = 'second\nbeta\nlast';
  await fs.writeFile(path.join(f.root, 'first.txt'), first);
  await fs.writeFile(path.join(f.root, 'second.txt'), second);
  const files = await f.read(['first.txt', 'second.txt'], { start_line: 2, end_line: 2, max_chars: 3 });
  assert.deepEqual(files.map(file => [file.path, file.content, file.hash, file.next_offset]), [
    ['first.txt', 'alp', hash(Buffer.from(first)), 10],
    ['second.txt', 'bet', hash(Buffer.from(second)), 10],
  ]);
  const continued = await f.read(['first.txt'], {
    start_line: 2, end_line: 2, start_offset: files[0].next_offset, expected_hash: files[0].hash,
  });
  assert.equal(continued[0].content, 'ha\r\n');
  await fs.appendFile(path.join(f.root, 'first.txt'), 'changed');
  await assert.rejects(f.read(['first.txt'], { expected_hash: files[0].hash }), { code: 'VERSION_CONFLICT' });
});

test('batch reads reject ambiguous per-file continuation and version inputs with actionable errors', async t => {
  const f = await setup(t);
  for (const range of [{ start_offset: 0 }, { expected_hash: hash(Buffer.from('x')) }]) {
    await assert.rejects(f.read(['arithmetic.mjs', 'AGENTS.md'], range), {
      code: 'INVALID_REQUEST', message: /Read each file separately with its own next_offset and hash/,
    });
  }
});

test('batch line ranges preserve per-path scope enforcement', async t => {
  const f = await setup(t);
  for (const denied of ['.env', '../outside.txt']) {
    await assert.rejects(f.read(['arithmetic.mjs', denied], { start_line: 1, end_line: 2 }), {
      code: 'SCOPE_DENIED',
    });
  }
});

test('batch line ranges keep the aggregate UTF-8 byte budget', async t => {
  const f = await setup(t);
  const names = ['large-a.txt', 'large-b.txt', 'large-c.txt'];
  for (const name of names) await fs.writeFile(path.join(f.root, name), '中'.repeat(65536));
  // Three ordinary pages are 576 KiB, inside the current 2 MiB aggregate budget.
  assert.equal((await f.read(names, { max_chars: 65536 })).length, 3);
  const numbered = Array.from({length: 7}, (_, i) => 'numbered-' + i + '.txt');
  for (const name of numbered) await fs.writeFile(path.join(f.root, name), '中\n'.repeat(32768));
  const range = { max_chars: 65536, line_numbers: true };
  const pages = await f.read(numbered.slice(0, 6), range);
  const bytes = pages.reduce((n, p) => n + Buffer.byteLength(p.content), 0);
  assert.ok(bytes <= 2 * 1024 ** 2 && bytes + Buffer.byteLength(pages[0].content) > 2 * 1024 ** 2);
  await assert.rejects(f.read(numbered, range), { code: 'OUTPUT_LIMIT' });
});
