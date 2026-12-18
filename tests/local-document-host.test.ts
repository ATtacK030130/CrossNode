import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';
import type { DocumentReadResult } from '../packages/p0-host/src/documents.ts';

function pdf(text: string) {
  const stream = 'BT /F1 14 Tf 30 160 Td (' + text.replace(/[()\\]/g, '\\$&') + ') Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let body = '%PDF-1.4\n'; const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(body)); body += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += String(offset).padStart(10, '0') + ' 00000 n \n';
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
}

function docx() {
  const entries = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Local DOCX body marker</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table cell marker</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  };
  const files: Buffer[] = [], directory: Buffer[] = []; let position = 0;
  for (const [filename, content] of Object.entries(entries)) {
    const name = Buffer.from(filename), bytes = Buffer.from(content), checksum = crc32(bytes);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(checksum, 14); local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(checksum, 16); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(position, 42);
    files.push(local, name, bytes); directory.push(central, name); position += local.length + name.length + bytes.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(position, 16);
  return Buffer.concat([...files, central, end]);
}

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-local-document-host-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].permission_mode = 'read_only';
  fixture.config.grants[0].modes = ['read']; fixture.config.grants[0].command_profiles = [];
  const host = await Host.open(fixture.config), endpoint = await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'no-connections'), allowQuotaReads: false });
  await backend.initialize();
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close())); await backend.close(); await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-local-document-host-'));
    await fs.rm(real, { recursive: true, force: true });
  });
  const call = (args: Record<string, unknown>) => host.invoke(fixture.token,
    { protocol_version: '0.1', tool: 'documents_read', arguments: args }) as Promise<{ data: DocumentReadResult; execution_node_id: string }>;
  const mcp = async () => {
    const config = path.join(fixture.base, 'document-bridge.json');
    await fs.writeFile(config, JSON.stringify({ endpoint, token_file: fixture.tokenFile }));
    const client = new Client({ name: 'local-document-acceptance', version: '1' });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [process.env.CROSSNODE_TEST_DOCUMENT_BRIDGE ?? fileURLToPath(new URL('../packages/mcp-bridge/src/main.ts', import.meta.url))],
      env: { ...commandEnvironment() as Record<string, string>, CROSSNODE_BRIDGE_CONFIG: config }, stderr: 'pipe' }));
    return client;
  };
  return { directory, fixture, host, backend, endpoint, call, mcp };
}

test('local PDF reads preserve project scope while existing full access can read a specified external file', async t => {
  const f = await setup(t), bytes = pdf('Local PDF text marker');
  await fs.writeFile(path.join(f.fixture.root, 'paper.pdf'), bytes);
  const outside = path.join(f.directory, 'external.pdf'); await fs.writeFile(outside, bytes);
  const read = await f.call({ path: 'paper.pdf', pages: '1' });
  assert.match(read.data.content, /Local PDF text marker/); assert.equal(read.data.total_pages, 1);
  assert.equal(read.execution_node_id, f.host.config.node_id);
  await assert.rejects(f.call({ path: outside }), { code: 'SCOPE_DENIED' });
  f.host.config.grants[0].permission_mode = 'full_access';
  const external = await f.call({ path: outside, mode: 'text' });
  assert.equal(external.data.hash, read.data.hash);
  assert.deepEqual(await fs.readFile(outside), bytes);
  assert.equal(f.host.store.db.prepare('SELECT COUNT(*) n FROM operations').get()!.n, 0, 'read-only decoding creates no command operation');
});

test('read-only documents_read follows live interjection owners even for a cached PDF', async t => {
  const f = await setup(t);
  const grant = f.host.config.grants[0];
  const attachment = await f.backend.artifacts.importFile(f.host, 'late.pdf', 'application/pdf', pdf('Late PDF marker').toString('base64'));
  const read = () => f.call({ artifact_id: attachment.id, mode: 'text', pages: '1' });
  f.host.startSessionAuthority(grant.id, grant.session_id);
  await assert.rejects(read(), { code: 'SCOPE_DENIED' });
  f.host.attachSessionArtifacts(grant.id, grant.session_id, 'first', [attachment.id]);
  f.host.attachSessionArtifacts(grant.id, grant.session_id, 'second', [attachment.id]);
  f.host.detachSessionArtifacts(grant.id, grant.session_id, 'first', [attachment.id]);
  assert.match((await read()).data.content, /Late PDF marker/);
  f.host.detachSessionArtifacts(grant.id, grant.session_id, 'second', [attachment.id]);
  await assert.rejects(read(), { code: 'SCOPE_DENIED' });
  f.host.attachSessionArtifacts(grant.id, grant.session_id, 'last', [attachment.id]);
  await f.host.revokeGrant(grant.id);
  assert.equal(f.host.hasArtifactAccess(grant, attachment.id), false);
  await assert.rejects(read(), { code: 'GRANT_REVOKED' });
});

test('attached DOCX is parsed locally only for its granted project and immutable content version', async t => {
  const f = await setup(t), bytes = docx();
  const attachment = await f.backend.artifacts.importFile(f.host, 'report.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes.toString('base64'));
  await assert.rejects(f.call({ artifact_id: attachment.id }), { code: 'SCOPE_DENIED' });
  f.host.config.grants[0].artifact_ids = [attachment.id];
  const result = await f.call({ artifact_id: attachment.id });
  assert.match(result.data.content, /Local DOCX body marker/); assert.match(result.data.content, /Table cell marker/);
  assert.equal(result.data.format, 'docx'); assert.equal(result.data.hash, attachment.hash);
  assert.equal(JSON.stringify(result).includes(bytes.toString('base64')), false, 'the source archive is not returned to the Agent');
  await assert.rejects(f.call({ artifact_id: attachment.id, expected_hash: 'sha256:' + '0'.repeat(64) }), { code: 'VERSION_CONFLICT' });
  f.backend.db.prepare('UPDATE artifacts SET project_id=? WHERE id=?').run('another-project', attachment.id);
  await assert.rejects(f.call({ artifact_id: attachment.id }), { code: 'NOT_FOUND' });
  f.backend.db.prepare('UPDATE artifacts SET project_id=? WHERE id=?').run(f.host.config.workspace.id, attachment.id);
  const corrupted = Buffer.from(bytes); corrupted[corrupted.length - 1] ^= 1;
  await fs.writeFile(path.join(f.host.config.state_dir, 'artifacts', attachment.id), corrupted);
  await assert.rejects(f.call({ artifact_id: attachment.id }), { code: 'VERSION_CONFLICT' });
});

test('actual MCP returns extracted PDF text and complete page images without uploading the source file', { timeout: 60000 }, async t => {
  const f = await setup(t), bytes = pdf('MCP document marker');
  await fs.writeFile(path.join(f.fixture.root, 'paper.pdf'), bytes);
  const client = await f.mcp();
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'documents_read'));
  const text = await client.callTool({ name: 'documents_read', arguments: { path: 'paper.pdf', mode: 'text', pages: '1' } });
  assert.equal(text.isError, false); assert.match(JSON.stringify(text.content), /MCP document marker/);
  const pages = await client.callTool({ name: 'documents_read', arguments: { path: 'paper.pdf', mode: 'pages', pages: '1' } });
  assert.equal(pages.isError, false, JSON.stringify(pages.content));
  const blocks = pages.content as Array<{ type: string; mimeType?: string; data?: string }>;
  const image = blocks.find(block => block.type === 'image'); assert.ok(image?.data);
  assert.deepEqual(Buffer.from(image.data, 'base64').subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(JSON.stringify(pages.structuredContent).includes(image.data), false);
  assert.equal(JSON.stringify(pages).includes(bytes.toString('base64')), false);
  assert.deepEqual(await fs.readFile(path.join(f.fixture.root, 'paper.pdf')), bytes);
  const bridge = new BridgeClient({ endpoint: f.endpoint, token_file: f.fixture.tokenFile }, { durable: true });
  assert.match(JSON.stringify(await bridge.call('documents_read', { path: 'paper.pdf', pages: '1' })), /MCP document marker/);
});

test('revocation during document processing suppresses the completed content instead of returning it', async t => {
  const f = await setup(t); await fs.writeFile(path.join(f.fixture.root, 'paper.pdf'), pdf('Revoked result must stay local'));
  const original = f.host.documents.read.bind(f.host.documents);
  t.mock.method(f.host.documents, 'read', async (...args: Parameters<typeof original>) => {
    const result = await original(...args); f.host.store.revoke('p0-developer', 'session_finished'); return result;
  });
  await assert.rejects(f.call({ path: 'paper.pdf' }), { code: 'GRANT_REVOKED' });
  const audit = f.host.store.db.prepare("SELECT payload_json FROM events WHERE kind='documents.read'").all();
  assert.equal(audit.length, 0);
});

test('a project directory replaced during parsing cannot change the authority of the pending read', async t => {
  const f = await setup(t), folder = path.join(f.fixture.root, 'docs'), outside = path.join(f.directory, 'outside');
  await fs.mkdir(folder); await fs.mkdir(outside);
  await fs.writeFile(path.join(folder, 'paper.pdf'), pdf('Project document'));
  await fs.writeFile(path.join(outside, 'paper.pdf'), pdf('Outside document'));
  const original = f.host.documents.read.bind(f.host.documents);
  t.mock.method(f.host.documents, 'read', async (...args: Parameters<typeof original>) => {
    const result = await original(...args);
    await fs.rename(folder, folder + '-original');
    await fs.symlink(outside, folder, process.platform === 'win32' ? 'junction' : 'dir');
    return result;
  });
  await assert.rejects(f.call({ path: 'docs/paper.pdf' }), error =>
    ['PATH_UNSUPPORTED', 'SCOPE_DENIED', 'VERSION_CONFLICT'].includes(String((error as { code?: string }).code)));
  assert.equal(f.host.store.db.prepare("SELECT COUNT(*) n FROM events WHERE kind='documents.read'").get()!.n, 0);
});

test('lost document acknowledgement reuses the original durable receipt without rereading or widening authority', async t => {
  const f = await setup(t), filename = path.join(f.fixture.root, 'paper.pdf');
  await fs.writeFile(filename, pdf('First version document'));
  const original = f.host.documents.read.bind(f.host.documents); let reads = 0;
  t.mock.method(f.host.documents, 'read', async (...args: Parameters<typeof original>) => { reads++; return original(...args); });
  const requestId = randomUUID(), body = JSON.stringify({ protocol_version: '0.1', tool: 'documents_read', arguments: { path: 'paper.pdf' } });
  const request = async (id: string, token = f.fixture.token) => {
    const response = await fetch(f.endpoint + '/v1/invoke', { method: 'POST', body,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Crossnode-Request-Id': id } });
    return response.json() as Promise<{ ok: boolean; result?: { data: DocumentReadResult } }>;
  };
  const first = await request(requestId); assert.equal(first.ok, true); assert.equal(reads, 1);
  await fs.writeFile(filename, pdf('Second version document'));
  const recovered = await request(requestId); assert.deepEqual(recovered, first); assert.equal(reads, 1);
  const fresh = await request(randomUUID()); assert.equal(fresh.ok, true); assert.match(fresh.result!.data.content, /Second version/); assert.equal(reads, 2);
  f.host.store.revoke('p0-developer', 'session_finished');
  assert.equal((await request(requestId)).ok, false, 'revoked grants cannot recover old document receipts');
});
