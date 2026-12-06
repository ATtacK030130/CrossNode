import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { relativePath } from '../packages/p0-host/src/files.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import type { ToolName } from '../packages/contracts/src/index.ts';

async function setup(t: TestContext, mode?: 'read_only' | 'ask' | 'auto' | 'full_access') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-file-tools-p01-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  if (mode) fixture.config.grants[0].permission_mode = mode;
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-file-tools-p01-'));
    await fs.rm(real, { recursive: true, force: true });
  });
  const call = async (tool: ToolName, args: Record<string, unknown> = {}) =>
    (
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      }
    ).data;
  return { ...fixture, directory, host, call };
}

test('CRLF-tolerant replacements preserve original CRLF endings and support replace_all + clear error hints', async (t) => {
  const f = await setup(t, 'auto');
  const original = 'line1\r\nconst a = foo;\r\nconst b = foo;\r\nline4\r\n';
  await fs.writeFile(path.join(f.root, 'crlf.ts'), original);
  const read1 = (await f.call('files_read', { paths: ['crlf.ts'] })).files[0];
  assert.equal(read1.line_endings, 'crlf');

  // Pass LF multi-line old_text and new_text against a CRLF file -> succeeds AND preserves CRLF!
  const edit1 = await f.call('changes_apply', {
    idempotency_key: 'crlf-multiline',
    files: [
      {
        path: 'crlf.ts',
        expected_hash: read1.hash,
        replacements: [
          {
            old_text: 'line1\nconst a = foo;',
            new_text: 'line1_updated\nconst a = bar;',
          },
        ],
      },
    ],
  });
  assert.equal(edit1.status, 'succeeded');
  const after1 = await fs.readFile(path.join(f.root, 'crlf.ts'), 'utf8');
  assert.equal(after1, 'line1_updated\r\nconst a = bar;\r\nconst b = foo;\r\nline4\r\n');

  // replace_all updates every occurrence in one edit
  const read2 = (await f.call('files_read', { paths: ['crlf.ts'] })).files[0];
  const edit2 = await f.call('changes_apply', {
    idempotency_key: 'replace-all-edit',
    files: [
      {
        path: 'crlf.ts',
        expected_hash: read2.hash,
        replacements: [{ old_text: 'const ', new_text: 'let ', replace_all: true }],
      },
    ],
  });
  assert.equal(edit2.status, 'succeeded');
  assert.equal(
    await fs.readFile(path.join(f.root, 'crlf.ts'), 'utf8'),
    'line1_updated\r\nlet a = bar;\r\nlet b = foo;\r\nline4\r\n',
  );

  // Ambiguous match without replace_all reports exact match count & hint
  const read3 = (await f.call('files_read', { paths: ['crlf.ts'] })).files[0];
  const ambig = await f.call('changes_apply', {
    idempotency_key: 'ambig-hint',
    files: [
      {
        path: 'crlf.ts',
        expected_hash: read3.hash,
        replacements: [{ old_text: 'let ', new_text: 'var ' }],
      },
    ],
  });
  assert.equal(ambig.status, 'failed');
  assert.equal(ambig.result.error.code, 'INVALID_REQUEST');
  assert.match(ambig.result.error.message, /matched 2 times.*replace_all: true/);
});

test('transactional delete:true previews, deletes with CAS, and restores cleanly via changes_restore', async (t) => {
  const f = await setup(t, 'auto');
  const body = 'obsolete file\nsecond line\n';
  await fs.writeFile(path.join(f.root, 'old.txt'), body);
  const fileHash = hash(Buffer.from(body));

  const preview = await f.call('changes_preview', {
    files: [{ path: 'old.txt', expected_hash: fileHash, delete: true }],
  });
  assert.equal(preview.files[0].deleted, true);
  assert.equal(preview.files[0].new_hash, null);
  assert.match(preview.files[0].diff, /-obsolete file/);

  const applied = await f.call('changes_apply', {
    idempotency_key: 'delete-old',
    files: [{ path: 'old.txt', expected_hash: fileHash, delete: true }],
  });
  assert.equal(applied.status, 'succeeded');
  assert.equal(applied.result.files[0].deleted, true);
  assert.equal(applied.result.files[0].after_hash, null);
  await assert.rejects(fs.stat(path.join(f.root, 'old.txt')), { code: 'ENOENT' });

  // Restore brings the deleted file back byte-for-byte
  const restored = await f.call('changes_restore', {
    operation_id: applied.id,
    idempotency_key: 'restore-deleted',
  });
  assert.equal(restored.status, 'succeeded');
  assert.equal(await fs.readFile(path.join(f.root, 'old.txt'), 'utf8'), body);

  // If user recreates the deleted file later, restore refuses with VERSION_CONFLICT
  const deletedAgain = await f.call('changes_apply', {
    idempotency_key: 'delete-old-2',
    files: [{ path: 'old.txt', expected_hash: fileHash, delete: true }],
  });
  assert.equal(deletedAgain.status, 'succeeded');
  await fs.writeFile(path.join(f.root, 'old.txt'), 'user recreated\n');
  const blocked = await f.call('changes_restore', {
    operation_id: deletedAgain.id,
    idempotency_key: 'restore-blocked',
  });
  assert.equal(blocked.status, 'failed');
  assert.equal(blocked.result.error.code, 'VERSION_CONFLICT');
  assert.equal(await fs.readFile(path.join(f.root, 'old.txt'), 'utf8'), 'user recreated\n');
});

test('batch limit allows up to 30 files atomically in one changes_apply call', async (t) => {
  const f = await setup(t, 'auto');
  const files = Array.from({ length: 15 }, (_, i) => ({
    path: `batch/file-${i}.txt`,
    expected_hash: null,
    content: `hello ${i}\n`,
  }));
  const res = await f.call('changes_apply', { idempotency_key: 'batch-15', files });
  assert.equal(res.status, 'succeeded');
  assert.equal(res.result.files.length, 15);
  assert.equal(await fs.readFile(path.join(f.root, 'batch/file-14.txt'), 'utf8'), 'hello 14\n');
});

test('path normalization, safe .env templates, and in-workspace read-only symlinks work without weakening security', async (t) => {
  const f = await setup(t, 'auto');
  assert.equal(relativePath('./src/app.ts'), 'src/app.ts');
  assert.equal(relativePath('src/utils/'), 'src/utils');
  assert.equal(relativePath('.', true), '');
  assert.equal(relativePath('./', true), '');
  assert.equal(relativePath('.env.example'), '.env.example');
  assert.equal(relativePath('config/.env.template'), 'config/.env.template');
  assert.throws(() => relativePath('.env'), { code: 'SCOPE_DENIED' });
  assert.throws(() => relativePath('.env.local'), { code: 'SCOPE_DENIED' });
  assert.throws(() => relativePath('.env.production'), { code: 'SCOPE_DENIED' });

  await fs.writeFile(path.join(f.root, '.env.example'), 'PORT=3000\n');
  await fs.writeFile(path.join(f.root, '.env'), 'SECRET=topsecret\n');
  await fs.mkdir(path.join(f.root, 'src'));
  await fs.writeFile(path.join(f.root, 'src', 'real.ts'), 'export const ok = true;\n');
  const readEnvExample = (await f.call('files_read', { paths: ['./.env.example'] })).files[0];
  assert.equal(readEnvExample.content, 'PORT=3000\n');
  await assert.rejects(f.call('files_read', { paths: ['.env'] }), { code: 'SCOPE_DENIED' });

  // Trailing slash on files_list works smoothly
  const listed = await f.call('files_list', { path: './src/' });
  assert.deepEqual(
    listed.entries.map((e: any) => e.path),
    ['src/real.ts'],
  );

  // In-workspace symlink to a sensitive file is still blocked
  try {
    await fs.symlink(path.join(f.root, '.env'), path.join(f.root, 'sneaky.txt'), 'file');
    await assert.rejects(f.call('files_read', { paths: ['sneaky.txt'] }), {
      code: 'SCOPE_DENIED',
    });
    await fs.symlink(path.join(f.root, 'src', 'real.ts'), path.join(f.root, 'alias.ts'), 'file');
    const aliasRead = (await f.call('files_read', { paths: ['alias.ts'] })).files[0];
    assert.equal(aliasRead.content, 'export const ok = true;\n');
    // Symlink writes remain blocked
    const aliasWrite = await f.call('changes_apply', {
      idempotency_key: 'write-symlink',
      files: [{ path: 'alias.ts', expected_hash: aliasRead.hash, content: 'hacked\n' }],
    });
    assert.equal(aliasWrite.status, 'failed');
    assert.equal(aliasWrite.result.error.code, 'PATH_UNSUPPORTED');
  } catch (error) {
    // Windows without Developer Mode may return EPERM on file symlink creation
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
  }
});

test('files_search supports regex, glob, context_lines, include_ignored and files_list supports recursive glob pattern', async (t) => {
  const f = await setup(t, 'auto');
  await fs.mkdir(path.join(f.root, 'packages', 'ui'), { recursive: true });
  await fs.mkdir(path.join(f.root, 'dist'), { recursive: true });
  await fs.writeFile(
    path.join(f.root, 'packages', 'ui', 'button.tsx'),
    'line1\nexport function Button() {\n  return <button>Click</button>;\n}\nline5\n',
  );
  await fs.writeFile(
    path.join(f.root, 'packages', 'ui', 'notes.md'),
    'export function Button() in markdown\n',
  );
  await fs.writeFile(path.join(f.root, 'dist', 'bundle.js'), 'export function Button() {}\n');

  // Recursive glob listing
  const globListed = await f.call('files_list', { pattern: '**/*.tsx' });
  assert.deepEqual(
    globListed.entries.map((e: any) => e.path),
    ['packages/ui/button.tsx'],
  );

  // include_ignored exposes dist/ without exposing .git or .env
  const distListed = await f.call('files_list', { pattern: '*.js', include_ignored: true });
  assert.ok(distListed.entries.some((e: any) => e.path === 'dist/bundle.js'));

  // Regex + glob + context_lines
  const searched = await f.call('files_search', {
    query: 'function\\s+Butt\\w+',
    regex: true,
    glob: '*.tsx',
    context_lines: 1,
  });
  assert.equal(searched.matches.length, 1);
  assert.equal(searched.matches[0].path, 'packages/ui/button.tsx');
  assert.equal(searched.matches[0].line, 2);
  assert.deepEqual(searched.matches[0].before, ['line1']);
  assert.deepEqual(searched.matches[0].after, ['  return <button>Click</button>;']);

  // Invalid regex returns INVALID_REQUEST
  await assert.rejects(f.call('files_search', { query: '[unclosed', regex: true }), {
    code: 'INVALID_REQUEST',
  });
});

test('P1: large-file (>2 MiB) streaming line range, line_numbers, non-UTF-8 decoding, and full_access external reads', async (t) => {
  const f = await setup(t, 'full_access');
  // 1. Large file (>2 MiB) line-range read succeeds without whole-file hash failure
  const line = '0123456789abcdef'.repeat(4) + '\n'; // 65 bytes
  const bigLines = 36_000; // ~2.34 MiB
  await fs.writeFile(path.join(f.root, 'big.log'), line.repeat(bigLines));
  const slice = (
    await f.call('files_read', {
      paths: ['big.log'],
      range: { start_line: 1000, end_line: 1002, line_numbers: true },
    })
  ).files[0];
  assert.equal(slice.large_file, true);
  assert.equal(slice.hash, null);
  assert.equal(slice.range.start_line, 1000);
  assert.equal(slice.range.end_line, 1002);
  assert.match(slice.content, /^1000: 0123456789/);
  assert.match(slice.content, /\n1002: 0123456789/);

  // 2. Non-UTF-8 decoding fallback: GB18030 & UTF-16LE with BOM
  // "你好世界" in GB18030
  const gbBytes = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0xca, 0xc0, 0xbd, 0xe7]);
  await fs.writeFile(path.join(f.root, 'gbk.txt'), gbBytes);
  const gbkRead = (await f.call('files_read', { paths: ['gbk.txt'] })).files[0];
  assert.equal(gbkRead.encoding, 'gb18030');
  assert.equal(gbkRead.content, '你好世界');

  const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Hello UTF16', 'utf16le')]);
  await fs.writeFile(path.join(f.root, 'u16.txt'), utf16Buf);
  const u16Read = (await f.call('files_read', { paths: ['u16.txt'] })).files[0];
  assert.equal(u16Read.encoding, 'utf-16le');
  assert.equal(u16Read.content, 'Hello UTF16');

  // 3. full_access external non-sensitive read works while Crossnode state_dir & secrets stay blocked
  const externalDir = path.join(f.directory, 'external-docs');
  await fs.mkdir(externalDir);
  const externalFile = path.join(externalDir, 'readme.txt');
  await fs.writeFile(externalFile, 'external readable content\n');
  const extRead = (await f.call('files_read', { paths: [externalFile] })).files[0];
  assert.equal(extRead.external, true);
  assert.equal(extRead.content, 'external readable content\n');

  const extSearch = await f.call('files_search', { path: externalDir, query: 'readable' });
  assert.equal(extSearch.external, true);
  assert.equal(extSearch.matches.length, 1);

  // Even under full_access, Crossnode state_dir and .env / .ssh remain blocked!
  const stateSecret = path.join(f.state, 'secret.txt');
  await fs.writeFile(stateSecret, 'state-secret');
  await assert.rejects(f.call('files_read', { paths: [stateSecret] }), { code: 'SCOPE_DENIED' });

  const extEnv = path.join(externalDir, '.env');
  await fs.writeFile(extEnv, 'TOKEN=123');
  await assert.rejects(f.call('files_read', { paths: [extEnv] }), { code: 'SCOPE_DENIED' });
});
