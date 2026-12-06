import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { Documents } from '../packages/p0-host/src/documents.ts';
import { normalizeToolResult } from '../packages/mcp-bridge/src/content.ts';

function pdf(texts: string[], padding = 0) {
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${texts.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${texts.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let i = 0; i < texts.length; i++) {
    const content = `BT /F1 16 Tf 40 240 Td (${texts[i].replace(/[\\()]/g, '\\$&')}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  }
  if (padding) objects.push(`<< /Length ${padding} >>\nstream\n${' '.repeat(padding)}\nendstream`);
  let result = '%PDF-1.4\n'; const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(result)); result += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const start = Buffer.byteLength(result);
  result += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(result + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

function zip(entries: Record<string, string>) {
  const files: Buffer[] = [], records: Buffer[] = []; let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const filename = Buffer.from(name), data = Buffer.from(value), header = Buffer.alloc(30), central = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    files.push(header, filename, data); records.push(central, filename); offset += header.length + filename.length + data.length;
  }
  const directory = Buffer.concat(records), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-documents-'));
  const documents = new Documents();
  t.after(async () => { await documents.close(); await fs.rm(directory, { recursive: true, force: true }); });
  return { directory, documents, source: (name: string) => ({ name, filename: path.join(directory, name) }) };
}

test('local PDF text, page ranges, search and stable continuation return actual content', async t => {
  const { source, documents } = await fixture(t), item = source('test.pdf');
  await fs.writeFile(item.filename, pdf(['Page one science', 'Page two recognition']));
  const info = await documents.read(item, { mode: 'info' });
  assert.equal(info.total_pages, 2); assert.equal(info.format, 'pdf');
  const second = await documents.read(item, { pages: '2' });
  assert.match(second.content, /Page two recognition/); assert.doesNotMatch(second.content, /Page one science/);
  const full = await documents.read(item, {});
  let read = await documents.read(item, { max_chars: 12 }), collected = read.content;
  while (read.next_offset !== null) {
    read = await documents.read(item, { offset: read.next_offset, expected_hash: read.hash, max_chars: 12 });
    collected += read.content;
  }
  assert.equal(collected, full.content);
  const search = await documents.read(item, { query: 'recognition' });
  assert.match(search.content, /\[Page 2\][\s\S]*Match at character/);
  assert.doesNotMatch(search.content, /\[Page 1\]/);
  await assert.rejects(documents.read(item, { pages: '3' }), { code: 'INVALID_REQUEST' });
  await assert.rejects(documents.read(item, { offset: 2 }), { code: 'INVALID_REQUEST' });
});

test('PDF pages become complete image blocks while the original local file remains unchanged', async t => {
  const { source, documents, directory } = await fixture(t), item = source('pages.pdf'), bytes = pdf(['Visible paragraph', 'Second page']);
  await fs.writeFile(item.filename, bytes);
  const rendered = await documents.read(item, { mode: 'pages', pages: '1-2' });
  assert.equal(rendered.frames?.length, 2);
  const content = normalizeToolResult('documents_read', { data: rendered });
  assert.equal(content.images.length, 2); assert.equal(content.isError, false);
  assert.ok(content.images.every(image => image.width > 400 && image.height > 300));
  assert.deepEqual(await fs.readFile(item.filename), bytes);
  assert.deepEqual(await fs.readdir(directory), ['pages.pdf'], 'the parser creates no source or render files');
});

test('DOCX extraction preserves Chinese headings and tables', async t => {
  const { source, documents } = await fixture(t), item = source('report.docx');
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  await fs.writeFile(item.filename, zip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/styles.xml': `<w:styles xmlns:w="${word}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
    'word/document.xml': `<w:document xmlns:w="${word}"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>研究背景</w:t></w:r></w:p><w:p><w:r><w:t>这是真实的文档正文。</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>模型</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>准确率</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`,
  }));
  const result = await documents.read(item, {});
  assert.equal(result.content_format, 'html'); assert.match(result.content, /<h1>研究背景<\/h1>/);
  assert.match(result.content, /<table>.*模型.*准确率.*<\/table>/); assert.match(result.content, /这是真实的文档正文/);
  await assert.rejects(documents.read(item, { mode: 'pages' }), { code: 'UNSUPPORTED_MEDIA_TYPE' });
});

test('a PDF beyond the former 20 MiB attachment cap is read locally without blocking Host timers', async t => {
  const { source, documents } = await fixture(t), item = source('large.pdf');
  await fs.writeFile(item.filename, pdf(['The large local source is readable'], 21 * 1024 * 1024));
  let ticks = 0; const timer = setInterval(() => ticks++, 5);
  try {
    const result = await documents.read(item, { pages: '1' });
    assert.ok(result.bytes > 20 * 1024 * 1024); assert.match(result.content, /large local source is readable/);
    assert.ok(ticks > 0, 'parsing must occur outside the Host event loop');
  } finally { clearInterval(timer); }
});

test('changed source, malformed files and revoked authority never return stale or unauthorized content', async t => {
  const { source, documents } = await fixture(t), item = source('mutable.pdf');
  await fs.writeFile(item.filename, pdf(['Original value']));
  const first = await documents.read(item, {});
  await fs.writeFile(item.filename, pdf(['Changed value']));
  await assert.rejects(documents.read(item, { expected_hash: first.hash }), { code: 'VERSION_CONFLICT' });
  let checked = 0;
  await assert.rejects(documents.read(item, {}, () => { if (++checked === 2) throw Object.assign(new Error('revoked'), { code: 'GRANT_REVOKED' }); }), { code: 'GRANT_REVOKED' });
  assert.equal(checked, 2, 'authority is checked again before returning parsed content');
  const broken = source('broken.pdf'); await fs.writeFile(broken.filename, '%PDF-1.4\ninvalid');
  await assert.rejects(documents.read(broken, {}), { code: 'DOCUMENT_PARSE_FAILED' });
  const absent = source('missing.docx');
  await assert.rejects(documents.read(absent, {}, () => { throw Object.assign(new Error('no permission'), { code: 'SCOPE_DENIED' }); }), { code: 'SCOPE_DENIED' });
});

test('closing the local reader cancels in-flight work and rejects queued reads', async t => {
  const { source, documents } = await fixture(t), item = source('closing.pdf');
  await fs.writeFile(item.filename, pdf(['Closing fixture'], 21 * 1024 * 1024));
  const first = assert.rejects(documents.read(item, {}), { code: 'CANCELLED' });
  const queued = assert.rejects(documents.read(item, {}), { code: 'CANCELLED' });
  await new Promise(resolve => setImmediate(resolve));
  await documents.close(); await first; await queued;
  await assert.rejects(documents.read(item, {}), { code: 'CANCELLED' });
});
