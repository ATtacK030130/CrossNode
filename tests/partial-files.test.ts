import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Files } from '../packages/p0-host/src/files.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import { hash } from '../packages/p0-host/src/hash.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-partial-files-'));
  const root = path.join(directory, 'project');
  await fs.mkdir(root);
  const files = await Files.open(root);
  const store = new Store(path.join(directory, 'operations.sqlite'));
  t.after(async () => {
    store.close();
    const real = await fs.realpath(directory);
    assert.equal(real, path.resolve(directory));
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-partial-files-'));
    await fs.rm(real, { recursive: true });
  });
  return { files, root, store };
}

test('Range reads preserve original line endings, BOM, full-file hashes and stable UTF-16 continuation', async (t) => {
  const f = await setup(t);
  const content = '\uFEFF第一行\r\nvery-long-😀-line-' + 'x'.repeat(1000) + '\r\n最后一行\r\n';
  const bytes = Buffer.from(content);
  await fs.writeFile(path.join(f.root, '中文.txt'), bytes);
  const firstLine = await f.files.readRange('中文.txt', { start_line: 1, end_line: 1 });
  assert.equal(firstLine.content, '\uFEFF第一行\r\n');
  assert.equal(firstLine.hash, hash(bytes));
  assert.equal(firstLine.bytes, bytes.length);
  assert.equal(firstLine.bom, true);
  assert.equal(firstLine.line_endings, 'crlf');
  assert.equal(firstLine.total_lines, 4);
  assert.equal(firstLine.total_chars, content.length);
  assert.equal(firstLine.truncated, false);
  assert.equal(firstLine.next_offset, null);
  const expectedLine = content.slice(content.indexOf('\n') + 1, content.lastIndexOf('最后一行'));
  let combined = '';
  let offset: number | undefined;
  let pages = 0;
  do {
    const page = await f.files.readRange('中文.txt', {
      start_line: 2,
      end_line: 2,
      start_offset: offset,
      max_chars: 7,
      expected_hash: hash(bytes),
    });
    combined += page.content;
    assert.equal(page.range.offset_unit, 'utf16_code_units');
    if (offset !== undefined) assert.equal(page.range.start_offset, offset);
    if (page.next_offset !== null) assert.ok(page.next_offset > page.range.start_offset);
    offset = page.next_offset ?? undefined;
    pages++;
    assert.ok(pages < 300, 'continuation cannot loop on a long line');
  } while (offset !== undefined);
  assert.equal(combined, expectedLine);
  await assert.rejects(f.files.readRange('中文.txt', { start_offset: 0 }), {
    code: 'INVALID_REQUEST',
  });
  await fs.appendFile(path.join(f.root, '中文.txt'), 'drift');
  await assert.rejects(
    f.files.readRange('中文.txt', { start_offset: 10, expected_hash: hash(bytes) }),
    { code: 'VERSION_CONFLICT' },
  );
});

test('Range validation and text/path protections also apply to partial reads', async (t) => {
  const f = await setup(t);
  await fs.writeFile(path.join(f.root, 'empty.txt'), '');
  assert.equal((await f.files.readRange('empty.txt')).content, '');
  assert.equal((await f.files.readRange('empty.txt')).total_lines, 1);
  await fs.writeFile(path.join(f.root, '.env'), 'private');
  await fs.writeFile(path.join(f.root, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
  await fs.writeFile(path.join(f.root, 'binary.txt'), Buffer.from([65, 0, 66]));
  for (const target of ['.env', '../outside.txt', 'C:/outside.txt', 'file.txt:stream'])
    await assert.rejects(f.files.readRange(target), { code: 'SCOPE_DENIED' });
  for (const target of ['invalid.txt', 'binary.txt'])
    await assert.rejects(f.files.readRange(target), { code: 'PATH_UNSUPPORTED' });
  for (const options of [
    { start_line: 0 },
    { start_line: 2 },
    { start_line: 2, end_line: 1 },
    { max_chars: 0 },
    { max_chars: 65537 },
    { start_offset: -1 },
    { start_offset: 1, expected_hash: hash(Buffer.alloc(0)) },
  ])
    await assert.rejects(f.files.readRange('empty.txt', options), { code: 'INVALID_REQUEST' });
});

test('Literal replacements preserve bytes, apply sequentially and reuse conditional writes and restoration evidence', async (t) => {
  const f = await setup(t);
  const original = '\uFEFFalpha\r\nbeta 😀\r\n';
  const before = Buffer.from(original);
  await fs.writeFile(path.join(f.root, 'original.txt'), before);
  const prepared = await f.files.prepareReplacements([
    {
      path: 'original.txt',
      expected_hash: hash(before),
      replacements: [
        { old_text: 'alpha', new_text: 'temporary' },
        { old_text: 'temporary', new_text: 'changed' },
        { old_text: 'beta 😀', new_text: 'gamma 🐟' },
      ],
    },
    { path: 'new.txt', expected_hash: null, content: 'A full-file creation in the same batch\n' },
  ]);
  assert.equal(await fs.readFile(path.join(f.root, 'original.txt'), 'utf8'), original);
  assert.equal(prepared[0].after!.toString('utf8'), '\uFEFFchanged\r\ngamma 🐟\r\n');
  const operation = f.store.create('fixture', 'changes_apply', 'literal-edit', {});
  await f.files.apply(prepared, operation.operation.id, f.store);
  const after = await fs.readFile(path.join(f.root, 'original.txt'));
  assert.equal(after.toString('utf8'), '\uFEFFchanged\r\ngamma 🐟\r\n');
  const evidence = f.store.changes(operation.operation.id);
  const record = evidence.find((row) => row.path === 'original.txt')!;
  assert.equal(Buffer.from(record.before_bytes as Uint8Array).compare(before), 0);
  assert.equal(record.after_hash, hash(after));
  assert.equal(record.status, 'applied');
  await f.files.replace('original.txt', hash(after), before);
  assert.equal((await fs.readFile(path.join(f.root, 'original.txt'))).compare(before), 0);
});

test('Literal replacements reject missing, repeated and overlapping matches before changing any batch file', async (t) => {
  const f = await setup(t);
  const originals = { 'a.txt': 'alpha unique\n', 'b.txt': 'aaa\n' };
  for (const [name, content] of Object.entries(originals))
    await fs.writeFile(path.join(f.root, name), content);
  const request = (path: string, old_text: string) => ({
    path,
    expected_hash: hash(Buffer.from(originals[path as keyof typeof originals])),
    replacements: [{ old_text, new_text: 'changed' }],
  });
  await assert.rejects(f.files.prepareReplacements([request('a.txt', 'absent')]), {
    code: 'VERSION_CONFLICT',
  });
  await assert.rejects(f.files.prepareReplacements([request('b.txt', 'a')]), {
    code: 'INVALID_REQUEST',
  });
  await assert.rejects(f.files.prepareReplacements([request('b.txt', 'aa')]), {
    code: 'INVALID_REQUEST',
  });
  await assert.rejects(
    f.files.prepareReplacements([request('a.txt', 'unique'), request('b.txt', 'aa')]),
    { code: 'INVALID_REQUEST' },
  );
  await assert.rejects(
    f.files.prepareReplacements([request('a.txt', 'unique'), request('a.txt', 'alpha')]),
    { code: 'INVALID_REQUEST' },
  );
  await assert.rejects(
    f.files.prepareReplacements([
      { ...request('a.txt', 'unique'), expected_hash: hash(Buffer.from('old version')) },
    ]),
    { code: 'VERSION_CONFLICT' },
  );
  for (const [name, content] of Object.entries(originals))
    assert.equal(await fs.readFile(path.join(f.root, name), 'utf8'), content);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM file_changes').get()!.n, 0);
});

test('Replacement bounds, missing files and protected paths cannot bypass existing preparation rules', async (t) => {
  const f = await setup(t);
  await fs.writeFile(path.join(f.root, 'small.txt'), 'small');
  const base = {
    path: 'small.txt',
    expected_hash: hash(Buffer.from('small')),
    replacements: [{ old_text: 'small', new_text: 'new' }],
  };
  for (const replacements of [
    [],
    Array(51).fill(base.replacements[0]),
    [{ old_text: '', new_text: 'x' }],
  ])
    await assert.rejects(f.files.prepareReplacements([{ ...base, replacements }]), {
      code: 'INVALID_REQUEST',
    });
  await assert.rejects(f.files.prepareReplacements([{ ...base, path: 'absent.txt' }]), {
    code: 'NOT_FOUND',
  });
  await assert.rejects(f.files.prepareReplacements([{ ...base, path: '.env' }]), {
    code: 'SCOPE_DENIED',
  });
  await assert.rejects(
    f.files.prepareReplacements([
      { ...base, replacements: [{ old_text: 'small', new_text: 'x'.repeat(2 * 1024 * 1024 + 1) }] },
    ]),
    { code: 'OUTPUT_LIMIT' },
  );
  assert.equal(await fs.readFile(path.join(f.root, 'small.txt'), 'utf8'), 'small');
});
