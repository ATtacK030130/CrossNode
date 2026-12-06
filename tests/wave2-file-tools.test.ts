import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { agentToolSchemas, toolNames, type ToolName } from '../packages/contracts/src/index.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { createFixture } from '../scripts/fixture.ts';

const disposers = new WeakMap<TestContext, Array<() => unknown>>();
const dispose = (t: TestContext, fn: () => unknown) => disposers.get(t)!.push(fn);

async function setup(t: TestContext, mode: 'read_only' | 'ask' | 'auto' | 'full_access' = 'auto') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-wave2-files-'));
  disposers.set(t, []);
  t.after(async () => {
    for (const close of disposers.get(t)!.reverse()) await close();
    const real = await fs.realpath(dir);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-wave2-files-'));
    await fs.rm(real, { recursive: true, force: true });
  });
  const fixture = await createFixture(path.join(dir, 'fixture'));
  fixture.config.grants[0].permission_mode = mode;
  const host = await Host.open(fixture.config);
  dispose(t, () => host.close());
  const call = async (tool: ToolName, args: Record<string, unknown> = {}) =>
    (
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      }
    ).data;
  return { ...fixture, dir, host, call };
}

test('MCP JSON schema generation succeeds for enhanced files_read, files_stat and files_search', () => {
  assert.ok(toolNames.includes('files_stat'));
  for (const name of ['files_read', 'files_stat', 'files_search'] as const) {
    const schema = toJsonSchemaCompat(agentToolSchemas[name], {
      strictUnions: true,
      pipeStrategy: 'input',
    }) as { type?: string; properties?: Record<string, unknown> };
    assert.equal(schema.type, 'object');
    assert.ok(schema.properties);
  }
  assert.throws(() =>
    agentToolSchemas.files_read.parse({ paths: ['a.ts'], items: [{ path: 'a.ts' }] }),
  );
  assert.throws(() =>
    agentToolSchemas.files_read.parse({ items: [{ path: 'a.ts' }], range: { start_line: 1 } }),
  );
  assert.throws(() =>
    agentToolSchemas.files_read.parse({ paths: ['a.ts'], continue_on_error: true }),
  );
});

test('files_read items[] supports per-file ranges, if_none_match not_modified, and continue_on_error isolation', async (t) => {
  const f = await setup(t, 'auto');
  const aBody = 'a1\na2\na3\na4\n';
  const bBody = 'b1\nb2\nb3\nb4\n';
  await fs.writeFile(path.join(f.root, 'a.txt'), aBody);
  await fs.writeFile(path.join(f.root, 'b.txt'), bBody);
  await fs.writeFile(path.join(f.root, '.env'), 'SECRET=nope\n');
  const aHash = hash(Buffer.from(aBody));
  const bHash = hash(Buffer.from(bBody));

  // Independent per-file ranges in a single round trip
  const ranged = await f.call('files_read', {
    items: [
      { path: 'a.txt', range: { start_line: 2, end_line: 3, line_numbers: true } },
      { path: 'b.txt', range: { start_line: 4, end_line: 4 } },
    ],
  });
  assert.equal(ranged.files.length, 2);
  assert.equal(ranged.files[0].status, 'ok');
  assert.equal(ranged.files[0].content, '2: a2\n3: a3\n');
  assert.equal(ranged.files[0].hash, aHash);
  assert.equal(ranged.files[1].status, 'ok');
  assert.equal(ranged.files[1].content, 'b4\n');
  assert.equal(ranged.files[1].hash, bHash);

  // Conditional read: unchanged file returns not_modified without body; modified file returns content
  await fs.writeFile(path.join(f.root, 'b.txt'), 'b1-updated\nb2\n');
  const conditional = await f.call('files_read', {
    items: [
      { path: 'a.txt', if_none_match: aHash },
      { path: 'b.txt', if_none_match: bHash },
    ],
  });
  assert.equal(conditional.files[0].status, 'not_modified');
  assert.equal(conditional.files[0].not_modified, true);
  assert.equal(conditional.files[0].hash, aHash);
  assert.equal(conditional.files[0].content, undefined);
  assert.equal(conditional.files[1].status, 'ok');
  assert.equal(conditional.files[1].content, 'b1-updated\nb2\n');

  // continue_on_error: true preserves authorized items while returning per-item errors for missing/denied
  const partial = await f.call('files_read', {
    continue_on_error: true,
    items: [
      { path: 'a.txt' },
      { path: 'does-not-exist.txt' },
      { path: '.env' },
      { path: '../escape.txt' },
    ],
  });
  assert.equal(partial.files.length, 4);
  assert.equal(partial.files[0].status, 'ok');
  assert.equal(partial.files[0].content, aBody);
  assert.equal(partial.files[1].status, 'error');
  assert.equal(partial.files[1].error.code, 'NOT_FOUND');
  assert.equal(partial.files[2].status, 'error');
  assert.equal(partial.files[2].error.code, 'SCOPE_DENIED');
  assert.equal(partial.files[3].status, 'error');
  assert.equal(partial.files[3].error.code, 'SCOPE_DENIED');

  // Without continue_on_error, denied path still rejects the whole request
  await assert.rejects(
    f.call('files_read', { items: [{ path: 'a.txt' }, { path: '.env' }] }),
    { code: 'SCOPE_DENIED' },
  );
});

test('files_stat batches metadata + sha256 hashes without transferring bodies and respects security boundaries', async (t) => {
  const f = await setup(t, 'full_access');
  const smallBody = 'export const answer = 42;\n';
  await fs.mkdir(path.join(f.root, 'dir'), { recursive: true });
  await fs.writeFile(path.join(f.root, 'small.ts'), smallBody);
  await fs.writeFile(path.join(f.root, 'huge.bin'), Buffer.alloc(2 * 1024 * 1024 + 64, 0x61));
  await fs.writeFile(path.join(f.root, '.env'), 'TOP_SECRET=1\n');
  const externalFile = path.join(f.dir, 'external-note.txt');
  await fs.writeFile(externalFile, 'outside workspace\n');

  const res = await f.call('files_stat', {
    paths: ['small.ts', 'dir', 'missing.ts', 'huge.bin', '.env', '../nope.txt', externalFile],
    include_hash: true,
  });
  assert.equal(res.entries.length, 7);
  assert.equal(res.entries[0].exists, true);
  assert.equal(res.entries[0].kind, 'file');
  assert.equal(res.entries[0].size, Buffer.byteLength(smallBody));
  assert.equal(res.entries[0].hash, hash(Buffer.from(smallBody)));
  assert.equal(res.entries[0].content, undefined);

  assert.equal(res.entries[1].exists, true);
  assert.equal(res.entries[1].kind, 'directory');
  assert.equal(res.entries[1].hash, null);

  assert.equal(res.entries[2].exists, false);
  assert.equal(res.entries[2].kind, 'missing');
  assert.equal(res.entries[2].hash, null);

  assert.equal(res.entries[3].exists, true);
  assert.equal(res.entries[3].kind, 'file');
  assert.equal(res.entries[3].hash, null);
  assert.equal(res.entries[3].hash_omitted_reason, 'exceeds_max_file_bytes');

  assert.equal(res.entries[4].kind, 'error');
  assert.equal(res.entries[4].exists, null);
  assert.equal(res.entries[4].error.code, 'SCOPE_DENIED');

  assert.equal(res.entries[5].kind, 'error');
  assert.equal(res.entries[5].error.code, 'SCOPE_DENIED');

  assert.equal(res.entries[6].exists, true);
  assert.equal(res.entries[6].kind, 'file');
  assert.equal(res.entries[6].external, true);
  assert.equal(res.entries[6].hash, hash(Buffer.from('outside workspace\n')));

  // Hash from files_stat works directly with changes_apply CAS
  const edit = await f.call('changes_apply', {
    idempotency_key: 'stat-hash-cas',
    files: [
      {
        path: 'small.ts',
        expected_hash: res.entries[0].hash,
        replacements: [{ old_text: '42', new_text: '43' }],
      },
    ],
  });
  assert.equal(edit.status, 'succeeded');

  // include_hash: false skips hashing
  const metaOnly = await f.call('files_stat', { paths: ['small.ts'], include_hash: false });
  assert.equal(metaOnly.entries[0].hash, null);
  assert.equal(metaOnly.entries[0].hash_omitted_reason, 'disabled');
});

test('files_search cursor paginates contiguously across nested trees and single files while pruning earlier subtrees', async (t) => {
  const f = await setup(t, 'auto');
  const tree = path.join(f.root, 'tree');
  await fs.mkdir(path.join(tree, 'a'), { recursive: true });
  await fs.mkdir(path.join(tree, 'b'), { recursive: true });
  await fs.mkdir(path.join(tree, 'c'), { recursive: true });
  await fs.writeFile(path.join(tree, 'a', '01.ts'), 'HIT_a1_1\nnoop\nHIT_a1_2\n');
  await fs.writeFile(path.join(tree, 'a', '02.ts'), 'HIT_a2_1\n');
  // Sibling with hyphen tests segment ordering ("tree/a/..." vs "tree/a-sibling.ts")
  await fs.writeFile(path.join(tree, 'a-sibling.ts'), 'HIT_sibling\n');
  await fs.writeFile(path.join(tree, 'b', '01.ts'), 'HIT_b1_1\nHIT_b1_2\n');
  await fs.writeFile(
    path.join(tree, 'c', 'multi.ts'),
    Array.from({ length: 7 }, (_, i) => `HIT_c_${i + 1}`).join('\n') + '\n',
  );
  await fs.writeFile(path.join(tree, '.env'), 'HIT_SECRET\n');

  const full = await f.call('files_search', { path: 'tree', query: 'HIT_', limit: 100 });
  assert.equal(full.truncated, false);
  assert.equal(full.next_cursor, null);
  assert.equal(full.matches.length, 13);

  // Paginate with limit: 3 and verify exact union with zero duplicates or gaps
  const collected: Array<{ path: string; line: number; text: string }> = [];
  const scannedPerPage: number[] = [];
  let cursor: string | undefined;
  let guard = 0;
  do {
    assert.ok(++guard <= 10, 'cursor pagination did not terminate');
    const page = await f.call('files_search', {
      path: 'tree',
      query: 'HIT_',
      limit: 3,
      ...(cursor ? { cursor } : {}),
    });
    collected.push(...page.matches);
    scannedPerPage.push(page.files_scanned);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);

  assert.deepEqual(collected, full.matches);
  // Final page only needs to scan tree/c/multi.ts (pruning tree/a/ and tree/b/)
  assert.equal(scannedPerPage.at(-1), 1);

  // Cursor bound to query signature rejects mismatched query
  const firstPage = await f.call('files_search', { path: 'tree', query: 'HIT_', limit: 2 });
  assert.ok(firstPage.next_cursor);
  await assert.rejects(
    f.call('files_search', { path: 'tree', query: 'OTHER_', limit: 2, cursor: firstPage.next_cursor }),
    { code: 'INVALID_REQUEST' },
  );

  // Single-file cursor pagination
  const singleCollected: Array<{ path: string; line: number; text: string }> = [];
  let singleCursor: string | undefined;
  do {
    const page = await f.call('files_search', {
      path: 'tree/c/multi.ts',
      query: 'HIT_c_',
      limit: 3,
      ...(singleCursor ? { cursor: singleCursor } : {}),
    });
    singleCollected.push(...page.matches);
    singleCursor = page.next_cursor ?? undefined;
  } while (singleCursor);
  assert.equal(singleCollected.length, 7);
  assert.deepEqual(
    singleCollected.map((m) => m.line),
    [1, 2, 3, 4, 5, 6, 7],
  );
});

test('changes_preview and changes_apply preflight replacement batches without reading each file twice', async (t) => {
  const f = await setup(t, 'auto');
  const edits: Array<{ path: string; expected_hash: string; replacements: Array<{ old_text: string; new_text: string }> }> = [];
  for (let i = 0; i < 8; i++) {
    const rel = `mod-${i}.ts`;
    const body = `export const n = ${i};\n`;
    await fs.writeFile(path.join(f.root, rel), body);
    edits.push({
      path: rel,
      expected_hash: hash(Buffer.from(body)),
      replacements: [{ old_text: `= ${i};`, new_text: `= ${i + 100};` }],
    });
  }

  let readBytesCalls = 0;
  const origReadBytes = f.host.files.readBytes.bind(f.host.files);
  f.host.files.readBytes = async (...args) => {
    readBytesCalls++;
    return origReadBytes(...args);
  };

  const preview = await f.call('changes_preview', { files: edits });
  assert.equal(preview.files.length, 8);
  assert.equal(readBytesCalls, 8, 'each replacement file should be read once during preview preflight');

  const applied = await f.call('changes_apply', { idempotency_key: 'wave2-parallel-preflight', files: edits });
  assert.equal(applied.status, 'succeeded');
  assert.equal(await fs.readFile(path.join(f.root, 'mod-7.ts'), 'utf8'), 'export const n = 107;\n');
});

test('BridgeClient -> P0 Host supports parallel in-flight read/stat/search calls concurrently', async (t) => {
  const f = await setup(t, 'auto');
  for (let i = 0; i < 6; i++) {
    await fs.writeFile(path.join(f.root, `p-${i}.txt`), `parallel payload ${i}\n`);
  }
  const endpoint = await f.host.listen();
  const client = new BridgeClient({ endpoint, token_file: f.tokenFile }, { durable: true });

  const results = await Promise.all([
    client.call('files_stat', { paths: ['p-0.txt', 'p-1.txt', 'p-2.txt'] }),
    client.call('files_read', { items: [{ path: 'p-0.txt' }, { path: 'p-1.txt' }] }),
    client.call('files_read', { items: [{ path: 'p-2.txt' }, { path: 'p-3.txt' }] }),
    client.call('files_read', { items: [{ path: 'p-4.txt' }, { path: 'p-5.txt' }] }),
    client.call('files_search', { query: 'parallel payload', limit: 10 }),
    client.call('files_list', { path: '', limit: 20 }),
  ]);

  assert.equal((results[0] as any).data.entries.length, 3);
  assert.equal((results[1] as any).data.files.length, 2);
  assert.equal((results[2] as any).data.files.length, 2);
  assert.equal((results[3] as any).data.files.length, 2);
  assert.equal((results[4] as any).data.matches.length, 6);
  assert.ok((results[5] as any).data.entries.length >= 6);
});
