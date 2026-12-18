import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { Backups } from '../packages/coordinator/src/backups.ts';
import { captureToolImageReceipt } from '../packages/coordinator/src/tool-image-receipts.ts';
import { Documents } from '../packages/p0-host/src/documents.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import { testPng, testPngFrame } from './fixtures/png.ts';

async function setup(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-disk-storage-'));
  const root = path.join(dir, 'project');
  await fs.mkdir(root);
  const cleanup: Array<() => void | Promise<void>> = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    const real = await fs.realpath(dir);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-disk-storage-'));
    await fs.rm(real, { recursive: true });
  });
  return { dir, root, cleanup };
}

function measureSearchReads(t: TestContext, root: string, beforeOpen?: (target: string) => Promise<void>) {
  const counts = new Map<string, number>();
  const open = fs.open;
  const probe = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const target = String(args[0]);
    await beforeOpen?.(target);
    const handle = await open(...args);
    if (path.dirname(target) === root) {
      const read = handle.read.bind(handle);
      handle.read = (async (buffer: Buffer, offset: number, length: number, position: number | null) => {
        const result = await read(buffer, offset, length, position);
        const name = path.basename(target);
        counts.set(name, (counts.get(name) ?? 0) + result.bytesRead);
        return result;
      }) as typeof handle.read;
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => { probe.mock.restore(); syncBuiltinESMExports(); });
  return counts;
}

const fileLimit = 2 * 1024 * 1024;

test('binary discovery pays for the header only and preserves UTF-16, ignore and path rules', async t => {
  const { root } = await setup(t);
  const files = await Files.open(root);
  const le = Buffer.from('\uFEFFmarker\n', 'utf16le');
  await fs.writeFile(path.join(root, '01.txt'), le);
  await fs.writeFile(path.join(root, '02.txt'), Buffer.from(le).swap16());
  await fs.writeFile(path.join(root, 'credentials.ts'), 'marker');
  await fs.writeFile(path.join(root, '.env'), 'marker');
  await fs.writeFile(path.join(root, 'skip.png'), 'marker');
  for (let i = 0; i < 20; i++) {
    const filename = path.join(root, 'binary-' + i);
    await fs.writeFile(filename, Buffer.alloc(1));
    await fs.truncate(filename, fileLimit);
  }
  const reads = measureSearchReads(t, root);
  const result = await files.search('marker', 10);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.matches.map(m => m.path), ['01.txt', '02.txt', 'credentials.ts']);
  assert.equal(result.files_scanned, 3);
  for (let i = 0; i < 20; i++) assert.equal(reads.get('binary-' + i), 8192);
  assert.equal(reads.has('skip.png'), false);
  assert.equal(reads.has('.env'), false);
  assert.equal((await files.search('marker', 1, { path: 'skip.png' })).matches.length, 1);
  await assert.rejects(files.search('marker', 1, { path: '.env' }), { code: 'SCOPE_DENIED' });
});

test('concurrent search charges undecodable files and resumes from the first unread candidate', async t => {
  const { root } = await setup(t);
  const files = await Files.open(root);
  const valid = Buffer.alloc(fileLimit, 0x61);
  valid.write('marker 1\nmarker 2\n');
  await fs.writeFile(path.join(root, '00-start'), valid);
  // Sparse tails start with NUL just beyond the sniff window. Decoding fails
  // only after the full 2 MiB has been read and must still count towards 64 MiB.
  for (let i = 1; i <= 31; i++) {
    const file = path.join(root, String(i).padStart(2, '0') + '-bad');
    await fs.writeFile(file, Buffer.alloc(8192, 0x61));
    await fs.truncate(file, fileLimit);
  }
  const tail = path.join(root, '32-tail');
  await fs.writeFile(tail, '');
  let appended = false;
  const reads = measureSearchReads(t, root, async target => {
    if (target === tail && !appended) {
      appended = true;
      await fs.appendFile(tail, 'marker 3\nmarker 4\n');
    }
  });
  const first = await files.search('marker', 5);
  assert.equal(first.truncated, true);
  assert.equal([...reads.values()].reduce((sum, n) => sum + n, 0), 64 * 1024 * 1024);
  assert.equal(reads.has('32-tail'), false);
  assert.deepEqual(first.matches.map(m => m.text), ['marker 1', 'marker 2']);
  assert.ok(first.next_cursor);
  reads.clear();
  const next = await files.search('marker', 1, { cursor: first.next_cursor });
  assert.deepEqual([...reads.keys()], ['32-tail']);
  assert.equal(next.matches[0].text, 'marker 3');
  assert.ok(next.next_cursor);
  const last = await files.search('marker', 1, { cursor: next.next_cursor });
  assert.deepEqual(last.matches.map(m => m.text), ['marker 4']);
  assert.equal(last.next_cursor, null);
  await assert.rejects(files.search('other', 5, { cursor: first.next_cursor }), { code: 'INVALID_REQUEST' });
  await fs.writeFile(path.join(root, '00-binary'), Buffer.alloc(8192));
  reads.clear();
  const empty = await files.search('marker 4', 5);
  assert.equal(reads.get('00-binary'), 8192);
  assert.equal(reads.has('31-bad'), false, 'the skipped binary header consumed part of the page');
  assert.equal(empty.matches.length, 0);
  assert.ok(empty.next_cursor);
  assert.equal((await files.search('marker 4', 5, { cursor: empty.next_cursor })).matches[0].line, 2);
});

test('a file growing after discovery remains searchable within the original page budget', async t => {
  const { root } = await setup(t);
  const files = await Files.open(root);
  const file = path.join(root, 'active.log');
  await fs.writeFile(file, 'first line\n');
  measureSearchReads(t, root, async target => {
    if (target === file) await fs.appendFile(file, 'new marker\n');
  });
  const page = await files.search('new marker', 2);
  assert.deepEqual(page.matches.map(m => m.line), [2]);
  assert.equal(page.next_cursor, null);
});

test('search pages keep distinct Unicode names and ordered lines across nested directories', async t => {
  const { root } = await setup(t);
  const files = await Files.open(root);
  const names = ['é.txt', 'e\u0301.txt', 'sibling.txt'];
  for (const name of names) await fs.writeFile(path.join(root, name), 'marker\nmarker\n');
  await fs.mkdir(path.join(root, 'sub'));
  await fs.writeFile(path.join(root, 'sub', 'a.txt'), 'marker\nmarker\n');
  const all = await files.search('marker', 20);
  // Filesystems with normalization may coalesce the two spellings on creation.
  assert.equal(all.matches.length, (await fs.readdir(root)).length * 2);
  const paged = [];
  let cursor: string | undefined;
  do {
    const page = await files.search('marker', 1, { cursor });
    paged.push(...page.matches);
    assert.ok(paged.length <= all.matches.length);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  assert.deepEqual(paged, all.matches);
});

test('identical writes keep operation identity, skip replacement and journal only real mutations', async t => {
  const { dir, root, cleanup } = await setup(t);
  const files = await Files.open(root), store = new Store(path.join(dir, 'ledger.sqlite'));
  cleanup.push(() => store.close());
  const stable = path.join(root, 'constant.txt'), original = 'same\r\n';
  await fs.writeFile(stable, original);
  await fs.utimes(stable, 1, 1);
  const before = await fs.stat(stable, { bigint: true });
  const expected_hash = hash(Buffer.from(original));
  const item = { path: 'constant.txt', expected_hash, content: original };
  const create = () => store.create('fixture', 'changes_apply', 'repeat', { files: [item] });
  const op = create().operation;
  const result = await files.apply(await files.prepare([item]), op.id, store);
  store.finish(op.id, 'succeeded', result);
  assert.equal(result.files[0].after_hash, expected_hash);
  assert.deepEqual(store.changes(op.id), []);
  assert.equal(create().fresh, false);
  assert.deepEqual(create().operation.result, result);
  assert.throws(() => store.create('fixture', 'changes_apply', 'repeat', {}), { code: 'IDEMPOTENCY_CONFLICT' });
  const mixed = await files.prepareReplacements([
    { path: item.path, expected_hash, replacements: [{ old_text: 'same', new_text: 'same' }] },
    { path: 'empty.txt', expected_hash: null, content: '' },
  ]);
  const mixedId = store.create('fixture', 'changes_apply', 'mixed', { mixed: true }).operation.id;
  await files.apply(mixed, mixedId, store);
  const journal = store.changes(mixedId);
  assert.deepEqual(journal.map(row => row.path), ['empty.txt']);
  assert.equal(journal[0].status, 'applied');
  await files.replace('empty.txt', String(journal[0].after_hash), null);
  assert.deepEqual(await fs.readdir(root), ['constant.txt']);
  const after = await fs.stat(stable, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  await assert.rejects(files.prepare([{ ...item, expected_hash: null }]), { code: 'VERSION_CONFLICT' });
  await assert.rejects(files.prepare([{ ...item, path: '.env' }]), { code: 'SCOPE_DENIED' });
  const edit = await files.prepare([{ ...item, content: 'real change' }]);
  await files.apply(edit, 'changed', store);
  const row = store.changes('changed')[0];
  const backup = Buffer.from(row.before_bytes as Uint8Array);
  assert.equal(backup.toString(), original);
  await files.replace(item.path, String(row.after_hash), backup);
  assert.equal(await fs.readFile(stable, 'utf8'), original);
  const prepared = await files.prepare([item]);
  await fs.writeFile(stable, 'user edit');
  await assert.rejects(files.apply(prepared, 'raced', store), { code: 'VERSION_CONFLICT' });
  await assert.rejects(files.replace(item.path, String(row.after_hash), backup), { code: 'VERSION_CONFLICT' });
  assert.equal(await fs.readFile(stable, 'utf8'), 'user edit');
  assert.deepEqual(store.changes('raced'), []);
});

function imageHost(dir: string, id = 'fixture') {
  return { config: { state_dir: dir, workspace: { id } } } as Host;
}

test('independent receipts and screenshots share verified project bytes across replay and backup', async t => {
  const { dir, cleanup } = await setup(t);
  const db = new DatabaseSync(':memory:');
  cleanup.push(() => db.close());
  const host = imageHost(dir);
  const artifacts = new Artifacts(db), bytes = testPng(65536);
  const receipt = (i: number) => captureToolImageReceipt(artifacts, host, {
    tool: 'images_read', grant_id: 'grant-' + i, request_id: randomUUID(),
    input: { paths: ['image-' + i + '.webp'] }, result: { data: { frames: [testPngFrame(bytes)] } },
  });
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) => receipt(i)));
  const shot = await artifacts.capture(host, 'browser/tab.png', bytes);
  assert.equal(new Set(results.map(r => r!.receipt_id)).size, 5);
  const ids = results.map(r => r!.images[0].artifact.id);
  assert.equal(new Set([...ids, shot.id]).size, 6);
  assert.equal(shot.path, 'browser/tab.png');
  assert.equal(artifacts.get(ids[4], 'fixture').name, 'image-4.webp');
  assert.equal(artifacts.get(ids[4], 'fixture').mime_type, 'image/png');
  assert.throws(() => artifacts.get(ids[4], 'other'), { code: 'NOT_FOUND' });
  const folder = path.join(dir, 'artifacts');
  assert.equal((await fs.readdir(folder)).length, 1);
  const disk = await artifacts.openVerifiedFile(host, shot.id);
  assert.equal((await fs.lstat(disk.filename)).nlink, 1);
  assert.equal(artifacts.verifiedFileStats.misses, 1);
  assert.equal(artifacts.verifiedFileStats.hits, 5);
  // Drop the original reference. The remaining grant IDs must independently
  // resolve to the backing file without dereferencing the deleted row.
  const owner = path.basename(disk.filename);
  assert.equal(db.prepare('DELETE FROM artifacts WHERE id=?').run(owner).changes, 1);
  assert.throws(() => artifacts.get(owner, 'fixture'), { code: 'NOT_FOUND' });
  assert.deepEqual((await new Artifacts(db).readBytes(host, shot.id)).bytes, bytes);
  const ledger = new Store(path.join(dir, 'ledger.sqlite'));
  cleanup.push(() => ledger.close());
  host.store = ledger;
  Object.assign(host, { commands: { running: new Map() } });
  const backups = new Backups(db, dir);
  const saved = await backups.create('fixture', [host]);
  const base = path.join(dir, 'backups', saved.id);
  const backupDb = new DatabaseSync(path.join(base, 'catalogue.sqlite'));
  cleanup.push(() => backupDb.close());
  const archived = new Artifacts(backupDb);
  const archivedHost = imageHost(path.join(base, 'projects', 'fixture'));
  for (const id of [...ids.filter(id => id !== owner), shot.id])
    assert.deepEqual((await archived.readBytes(archivedHost, id)).bytes, bytes);
  const markdown = await artifacts.captureImageSnapshot(host, 'reply.png', bytes, 'image/png');
  assert.equal(markdown.path, 'reply-image/reply.png');
  assert.equal((await artifacts.captureImageSnapshot(host, 'reply.png', bytes, 'image/png')).id, markdown.id);
  const other = imageHost(dir, 'other');
  const otherShot = await artifacts.capture(other, 'browser/tab.png', bytes);
  const ownerAttachment = await artifacts.importFile(host, 'owner.png', 'image/png', bytes.toString('base64'));
  assert.notEqual((await artifacts.openVerifiedFile(other, otherShot.id)).filename, disk.filename);
  assert.notEqual((await artifacts.openVerifiedFile(host, ownerAttachment.id)).filename, disk.filename);
  assert.equal((await fs.readdir(folder)).length, 4);
});

test('shared images recover from corrupt or missing bytes without unlinking another receipt', async t => {
  const { dir, cleanup } = await setup(t);
  const db = new DatabaseSync(':memory:');
  cleanup.push(() => db.close());
  db.exec('CREATE TABLE artifacts(id TEXT PRIMARY KEY,project_id TEXT,path TEXT,hash TEXT,bytes INTEGER,created_at TEXT)');
  const host = imageHost(dir), bytes = testPng();
  const folder = path.join(dir, 'artifacts');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'artifact_legacy'), bytes);
  db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?)').run(
    'artifact_legacy', 'fixture', 'legacy.png', hash(bytes), bytes.length, '2025-01-01',
  );
  const artifacts = new Artifacts(db);
  assert.deepEqual((await artifacts.readBytes(host, 'artifact_legacy')).bytes, bytes);
  const capture = () => artifacts.capture(host, 'browser/tab.png', bytes);
  const first = await capture(), alias = await capture();
  const file = (await artifacts.openVerifiedFile(host, first.id)).filename;
  db.exec("CREATE TRIGGER fail_image BEFORE INSERT ON artifacts BEGIN SELECT RAISE(FAIL, 'injected'); END;");
  await assert.rejects(capture(), /injected/);
  db.exec('DROP TRIGGER fail_image');
  assert.deepEqual((await artifacts.readBytes(host, alias.id)).bytes, bytes);
  await fs.writeFile(file, Buffer.alloc(bytes.length, 1));
  await fs.utimes(file, 1, 1);
  await assert.rejects(artifacts.openVerifiedFile(host, alias.id), { code: 'VERSION_CONFLICT' });
  const fresh = await capture();
  const replacement = (await artifacts.openVerifiedFile(host, fresh.id)).filename;
  assert.notEqual(file, replacement);
  assert.deepEqual((await artifacts.readBytes(host, fresh.id)).bytes, bytes);
  await fs.unlink(replacement);
  const recovered = await capture();
  assert.deepEqual((await artifacts.readBytes(host, recovered.id)).bytes, bytes);
  const linked = (await artifacts.openVerifiedFile(host, recovered.id)).filename;
  await fs.link(linked, path.join(dir, 'extra-hard-link'));
  await assert.rejects(artifacts.openVerifiedFile(host, recovered.id), { code: 'VERSION_CONFLICT' });
  await fs.unlink(path.join(dir, 'extra-hard-link'));
  assert.deepEqual((await artifacts.readBytes(host, recovered.id)).bytes, bytes);
  db.prepare("UPDATE artifacts SET storage_id='artifact_legacy' WHERE id=?").run(recovered.id);
  await assert.rejects(artifacts.openVerifiedFile(host, recovered.id), { code: 'VERSION_CONFLICT' });
});

test('cached document continuations still hash every byte even for an equal-size, restored-time edit', async t => {
  const { root, cleanup } = await setup(t);
  const documents = new Documents();
  cleanup.push(() => documents.close());
  const source = { filename: path.join(root, 'large.txt'), name: 'large.txt' };
  const content = 'x'.repeat(1024 * 1024) + '終';
  await fs.writeFile(source.filename, content);
  await fs.utimes(source.filename, 1, 1);
  const first = await documents.read(source, { max_chars: 3 });
  const options = { expected_hash: first.hash, offset: first.next_offset!, max_chars: 3 };
  const second = await documents.read(source, options);
  assert.equal(second.bytes, Buffer.byteLength(content));
  assert.equal(second.content, 'xxx');
  assert.equal(second.next_offset, 6);
  await fs.writeFile(source.filename, content.slice(0, -1) + '改');
  await fs.utimes(source.filename, 1, 1);
  await assert.rejects(documents.read(source, options), { code: 'VERSION_CONFLICT' });
  await fs.writeFile(source.filename, content);
  assert.equal((await documents.read(source, options)).hash, first.hash);
});
