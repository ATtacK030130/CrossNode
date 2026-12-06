import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { brotliCompressSync, constants as zconstants } from 'node:zlib';
import { Host } from '../packages/p0-host/src/host.ts';
import { BridgeClient, type BridgeTransportProgress } from '../packages/mcp-bridge/src/client.ts';
import { readToolHttpResponse } from '../packages/mcp-bridge/src/response-body.ts';
import { TOOL_RESULT_TRANSPORT, TOOL_RESULT_CHUNK_BYTES, type ToolReceiptManifest } from '../packages/contracts/src/tool-result-transport.ts';
import { encodeReceiptChunk, decodeReceiptChunk } from '../packages/contracts/src/tool-result-codec.ts';
import { PROTOCOL_VERSION } from '../packages/contracts/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';
import { testPng } from './fixtures/png.ts';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const disposers = new WeakMap<TestContext, Array<() => unknown>>();
async function directory(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-chunked-tools-'));
  disposers.set(t, []);
  t.after(async () => {
    for (const dispose of disposers.get(t)!.reverse()) await dispose();
    const real = await fs.realpath(root);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-chunked-tools-'));
    await fs.rm(real, {recursive: true});
  });
  return root;
}
async function listen(t: TestContext, server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  disposers.get(t)!.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return 'http://127.0.0.1:' + (server.address() as {port: number}).port;
}
async function fixture(t: TestContext) {
  const root = await directory(t), f = await createFixture(path.join(root, 'fixture'));
  const png = testPng(2 * 1024 * 1024 + 117);
  await fs.writeFile(path.join(f.root, 'large.png'), png);
  const host = await Host.open(f.config);
  disposers.get(t)!.push(() => host.close());
  const endpoint = await host.listen();
  let executions = 0;
  const invoke = host.invoke.bind(host);
  host.invoke = async (...args) => { executions++; return invoke(...args); };
  const input = {protocol_version: PROTOCOL_VERSION, tool: 'images_read', arguments: {paths: ['large.png']}};
  return {root, f, png, host, endpoint, input, executions: () => executions};
}
function forwardedHeaders(request: IncomingMessage) {
  return Object.fromEntries(Object.entries(request.headers)
    .filter(([name]) => name === 'authorization' || name === 'content-type' || name.startsWith('x-crossnode-'))
    .map(([name, value]) => [name, String(value)]));
}
async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
function relay(response: ServerResponse, upstream: Response, bytes: Buffer, overrides: Record<string, string> = {}) {
  const headers = Object.fromEntries(upstream.headers);
  delete headers['transfer-encoding'];
  const replacements = Object.fromEntries(Object.entries(overrides).map(([name, value]) => [name.toLowerCase(), value]));
  response.writeHead(upstream.status, {...headers, ...replacements}).end(bytes);
}
async function manifest(f: Awaited<ReturnType<typeof fixture>>, id = randomUUID()) {
  const headers = {'Content-Type': 'application/json', Authorization: 'Bearer ' + f.f.token,
    'X-Crossnode-Request-Id': id, 'X-Crossnode-Result-Transport': TOOL_RESULT_TRANSPORT};
  const response = await fetch(f.endpoint + '/v1/invoke', {method: 'POST', headers, body: JSON.stringify(f.input)});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-crossnode-result-transport'), TOOL_RESULT_TRANSPORT);
  return {headers, value: await response.json() as ToolReceiptManifest};
}

test('identity image receipt from an older peer resumes a dropped HTTP body without executing the tool again', async t => {
  const f = await fixture(t), progress: BridgeTransportProgress[] = [];
  const requests: Array<{id: string; token: string; offset: number | null; size: number}> = [];
  let dropped = false;
  const endpoint = await listen(t, createServer(async (req, res) => {
    const input = await body(req);
    const headers = forwardedHeaders(req);
    delete headers['x-crossnode-accept-receipt-encoding'];
    const upstream = await fetch(f.endpoint + '/v1/invoke', {method: 'POST', headers, body: input});
    const bytes = Buffer.from(await upstream.arrayBuffer());
    const offset = req.headers['x-crossnode-receipt-offset'] === undefined ? null : Number(req.headers['x-crossnode-receipt-offset']);
    requests.push({id: String(req.headers['x-crossnode-request-id']), token: String(req.headers.authorization), offset, size: bytes.length});
    if (offset === TOOL_RESULT_CHUNK_BYTES && !dropped) {
      dropped = true;
      res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
      res.write(bytes.subarray(0, 17000));
      setTimeout(() => res.destroy(), 15);
    } else relay(res, upstream, bytes);
  }));
  const result = await new BridgeClient({endpoint, token_file: f.f.tokenFile}, {durable: true, onProgress: value => progress.push(value)})
    .call('images_read', {paths: ['large.png']}) as {data: {frames: Array<{image_base64: string}>}};
  assert.equal(digest(Buffer.from(result.data.frames[0].image_base64, 'base64')), digest(f.png));
  assert.equal(f.executions(), 1);
  assert.equal(requests.filter(value => value.offset === null).length, 1, 'the invocation itself is not resubmitted');
  assert.equal(requests.filter(value => value.offset === TOOL_RESULT_CHUNK_BYTES).length, 2);
  assert.equal(new Set(requests.map(value => value.id)).size, 1);
  assert.deepEqual(new Set(requests.map(value => value.token)), new Set(['Bearer ' + f.f.token]));
  assert.ok(requests.filter(value => value.offset !== null).every(value => value.size <= TOOL_RESULT_CHUNK_BYTES));
  assert.equal(progress[0].received_bytes, 0);
  assert.ok(progress.some(value => value.state === 'waiting_connection'));
  assert.equal(progress.at(-1)?.state, 'complete');
  assert.equal(progress.at(-1)?.received_bytes, progress.at(-1)?.total_bytes);
  assert.ok(progress.every((value, index) => !index || value.received_bytes >= progress[index - 1].received_bytes));
  assert.ok(progress.every(value => Object.keys(value).every(key => ['request_id', 'tool', 'state', 'received_bytes', 'total_bytes'].includes(key))));
});

test('chunk reads bind the original grant, arguments, scope, hash and aligned offset and never admit missing work', async t => {
  const f = await fixture(t), first = await manifest(f);
  const read = async (extra: Record<string, string>, input = f.input) => {
    const response = await fetch(f.endpoint + '/v1/invoke', {method: 'POST', headers: {...first.headers,
      'X-Crossnode-Receipt-Offset': '0', 'X-Crossnode-Receipt-Sha256': first.value.receipt_sha256, ...extra}, body: JSON.stringify(input)});
    assert.notEqual(response.status, 200);
    return (await response.json() as {error: {code: string}}).error.code;
  };
  assert.equal(await read({'X-Crossnode-Receipt-Offset': '1'}), 'INVALID_REQUEST');
  assert.equal(await read({'X-Crossnode-Receipt-Offset': '-1'}), 'INVALID_REQUEST');
  assert.equal(await read({'X-Crossnode-Receipt-Offset': String(Math.ceil(first.value.total_bytes / TOOL_RESULT_CHUNK_BYTES) * TOOL_RESULT_CHUNK_BYTES)}), 'INVALID_REQUEST');
  assert.equal(await read({'X-Crossnode-Receipt-Sha256': '0'.repeat(64)}), 'RECEIPT_MISMATCH');
  assert.equal(await read({'X-Crossnode-Request-Id': randomUUID()}), 'NOT_FOUND');
  assert.equal(await read({}, {...f.input, arguments: {paths: ['changed.png']}}), 'IDEMPOTENCY_CONFLICT');
  f.host.config.grants[0].modes = ['read'];
  assert.equal(await read({}), 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.executions(), 1);
});

for (const change of ['revoke', 'expire', 'cancel'] as const) test(`${change} during a chunked transfer stops further delivery under the original authority`, async t => {
  const f = await fixture(t), abort = new AbortController(), progress: BridgeTransportProgress[] = [];
  let modified = false, readCount = 0, compressedReadCount = 0;
  const endpoint = await listen(t, createServer(async (req, res) => {
    const input = await body(req);
    if (req.headers['x-crossnode-receipt-offset'] !== undefined) readCount++;
    const upstream = await fetch(f.endpoint + '/v1/invoke', {method: 'POST', headers: forwardedHeaders(req), body: input});
    if (upstream.headers.get('x-crossnode-receipt-encoding') === 'br') compressedReadCount++;
    relay(res, upstream, Buffer.from(await upstream.arrayBuffer()));
  }));
  const client = new BridgeClient({endpoint, token_file: f.f.tokenFile}, {durable: true, onProgress: value => {
    progress.push(value);
    if (modified || value.received_bytes < TOOL_RESULT_CHUNK_BYTES) return;
    modified = true;
    if (change === 'revoke') f.host.store.revoke(f.f.config.grants[0].id, 'session_lost');
    else if (change === 'expire') f.host.config.grants[0].expires_at = new Date(0).toISOString();
    else abort.abort();
  }});
  await assert.rejects(client.call('images_read', {paths: ['large.png']}, {signal: abort.signal}),
    {code: change === 'revoke' ? 'GRANT_REVOKED' : change === 'expire' ? 'GRANT_EXPIRED' : 'CANCELLED'});
  assert.equal(f.executions(), 1);
  assert.ok(compressedReadCount > 0, 'revocation and cancellation also fence compressed receipt reads');
  assert.equal(readCount, change === 'cancel' ? 1 : 2);
  assert.equal(progress.at(-1)?.state, 'failed');
  assert.ok(!progress.some(value => value.state === 'complete'));
});

test('Host compresses only explicitly negotiated blocks and preserves original offsets and hashes', async t => {
  const f = await fixture(t), first = await manifest(f);
  const read = async (encoding?: string) => {
    const response = await fetch(f.endpoint + '/v1/invoke', {method: 'POST', headers: {...first.headers,
      'X-Crossnode-Receipt-Offset': '0', 'X-Crossnode-Receipt-Sha256': first.value.receipt_sha256,
      ...(encoding ? {'X-Crossnode-Accept-Receipt-Encoding': encoding} : {})}, body: JSON.stringify(f.input)});
    assert.equal(response.status, 200);
    return {response, bytes: Buffer.from(await response.arrayBuffer())};
  };
  const legacy = await read(), unknown = await read('unknown'), compressed = await read('br');
  assert.equal(legacy.response.headers.get('x-crossnode-receipt-encoding'), null);
  assert.equal(unknown.response.headers.get('x-crossnode-receipt-encoding'), null);
  assert.equal(compressed.response.headers.get('x-crossnode-receipt-encoding'), 'br');
  assert.equal(compressed.response.headers.get('content-encoding'), null, 'fetch must not auto-decode receipt blocks');
  assert.equal(compressed.response.headers.get('content-length'), String(compressed.bytes.length));
  assert.ok(compressed.bytes.length < legacy.bytes.length);
  assert.equal(digest(decodeReceiptChunk(compressed.bytes, 'br', TOOL_RESULT_CHUNK_BYTES)), digest(legacy.bytes));
  for (const header of ['x-crossnode-receipt-offset', 'x-crossnode-receipt-sha256', 'x-crossnode-chunk-sha256', 'x-crossnode-receipt-total-bytes'])
    assert.equal(compressed.response.headers.get(header), legacy.response.headers.get(header));
  assert.equal(f.executions(), 1);
});

test('unhelpful compression retains identity bytes and decoding cannot exceed its exact original block limit', () => {
  const input = randomBytes(TOOL_RESULT_CHUNK_BYTES);
  const identity = encodeReceiptChunk(input, true);
  assert.equal(identity.encoding, undefined);
  assert.equal(identity.bytes, input);
  assert.equal(encodeReceiptChunk(Buffer.alloc(TOOL_RESULT_CHUNK_BYTES, 5), false).encoding, undefined);
  const packed = encodeReceiptChunk(Buffer.alloc(TOOL_RESULT_CHUNK_BYTES, 5), true);
  assert.equal(packed.encoding, 'br');
  assert.equal(decodeReceiptChunk(packed.bytes, 'br', TOOL_RESULT_CHUNK_BYTES).length, TOOL_RESULT_CHUNK_BYTES);
  assert.throws(() => decodeReceiptChunk(packed.bytes, 'br', TOOL_RESULT_CHUNK_BYTES - 1), {code: 'INVALID_RESPONSE'});
});

test('a dropped compressed body resumes its original offset and reports only verified logical bytes', async t => {
  const f = await fixture(t), progress: BridgeTransportProgress[] = [];
  const requests: Array<{id: string; offset: number | null; encoding: string | null}> = [];
  let dropped = false;
  const endpoint = await listen(t, createServer(async (req, res) => {
    const input = await body(req);
    assert.equal(req.headers['x-crossnode-accept-receipt-encoding'], 'br');
    const upstream = await fetch(f.endpoint + '/v1/invoke', {method: 'POST', headers: forwardedHeaders(req), body: input});
    const bytes = Buffer.from(await upstream.arrayBuffer());
    const offset = req.headers['x-crossnode-receipt-offset'] === undefined ? null : Number(req.headers['x-crossnode-receipt-offset']);
    requests.push({id: String(req.headers['x-crossnode-request-id']), offset, encoding: upstream.headers.get('x-crossnode-receipt-encoding')});
    if (offset === TOOL_RESULT_CHUNK_BYTES && !dropped) {
      dropped = true;
      assert.equal(upstream.headers.get('x-crossnode-receipt-encoding'), 'br');
      res.writeHead(200, Object.fromEntries(upstream.headers));
      res.write(bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2))));
      setTimeout(() => res.destroy(), 25);
    } else relay(res, upstream, bytes);
  }));
  const result = await new BridgeClient({endpoint, token_file: f.f.tokenFile}, {durable: true, onProgress: value => progress.push(value)})
    .call('images_read', {paths: ['large.png']}) as {data: {frames: Array<{image_base64: string}>}};
  assert.equal(digest(Buffer.from(result.data.frames[0].image_base64, 'base64')), digest(f.png));
  assert.equal(f.executions(), 1);
  assert.equal(new Set(requests.map(value => value.id)).size, 1);
  assert.equal(requests.filter(value => value.offset === null).length, 1);
  assert.equal(requests.filter(value => value.offset === TOOL_RESULT_CHUNK_BYTES).length, 2);
  const waiting = progress.find(value => value.state === 'waiting_connection');
  assert.equal(waiting?.received_bytes, TOOL_RESULT_CHUNK_BYTES, 'partial compressed bytes are not logical receipt progress');
  assert.ok(progress.every((value, index) => !index || value.received_bytes >= progress[index - 1].received_bytes));
  assert.equal(progress.at(-1)?.received_bytes, progress.at(-1)?.total_bytes);
  assert.equal(progress.at(-1)?.state, 'complete');
});

for (const fault of ['unknown_codec', 'damaged', 'decoded_overflow', 'wrong_decoded_hash', 'trailing', 'wire_overflow', 'http_encoding'] as const)
test(`compressed receipt ${fault} is rejected once instead of entering reconnect retries`, async t => {
  const f = await fixture(t), progress: BridgeTransportProgress[] = [];
  let reads = 0;
  const compress = (value: Buffer) => brotliCompressSync(value, {params: {[zconstants.BROTLI_PARAM_QUALITY]: 1}});
  const endpoint = await listen(t, createServer(async (req, res) => {
    const input = await body(req);
    const upstream = await fetch(f.endpoint + '/v1/invoke', {method: 'POST', headers: forwardedHeaders(req), body: input});
    let bytes = Buffer.from(await upstream.arrayBuffer());
    if (req.headers['x-crossnode-receipt-offset'] === undefined) {relay(res, upstream, bytes); return;}
    reads++;
    const headers: Record<string, string> = {'X-Crossnode-Receipt-Encoding': 'br'};
    if (fault === 'unknown_codec') headers['X-Crossnode-Receipt-Encoding'] = 'unsupported';
    if (fault === 'damaged') bytes = Buffer.from([255, 255, 255]);
    if (fault === 'decoded_overflow') bytes = compress(Buffer.alloc(TOOL_RESULT_CHUNK_BYTES + 1, 5));
    if (fault === 'wrong_decoded_hash') bytes = compress(Buffer.alloc(TOOL_RESULT_CHUNK_BYTES, 5));
    if (fault === 'trailing') bytes = Buffer.concat([bytes, Buffer.from('extra')]);
    if (fault === 'wire_overflow') bytes = Buffer.alloc(TOOL_RESULT_CHUNK_BYTES + 1, 5);
    if (fault === 'http_encoding') headers['Content-Encoding'] = 'br';
    headers['Content-Length'] = String(bytes.length);
    relay(res, upstream, bytes, headers);
  }));
  await assert.rejects(new BridgeClient({endpoint, token_file: f.f.tokenFile}, {durable: true, onProgress: value => progress.push(value)})
    .call('images_read', {paths: ['large.png']}, {signal: AbortSignal.timeout(5000)}), {code: 'INVALID_RESPONSE'});
  assert.equal(f.executions(), 1);
  assert.equal(reads, 1);
  assert.equal(progress.at(-1)?.state, 'failed');
  assert.equal(progress.at(-1)?.received_bytes, 0, 'unverified compressed bytes are not reported as delivered');
});

for (const fault of ['offset', 'chunk_hash', 'full_hash'] as const) test(`a wrong ${fault} is terminal and never silently retries the tool`, async t => {
  const root = await directory(t), tokenFile = path.join(root, 'token');
  await fs.writeFile(tokenFile, 'x'.repeat(48));
  const bytes = Buffer.from(JSON.stringify({status: 200, body: {ok: true, result: {text: '界'.repeat(100000)}}}));
  const hash = fault === 'full_hash' ? '0'.repeat(64) : digest(bytes);
  let invokes = 0, reads = 0;
  const endpoint = await listen(t, createServer(async (req, res) => {
    await body(req);
    const raw = req.headers['x-crossnode-receipt-offset'];
    if (raw === undefined) {
      invokes++;
      res.setHeader('X-Crossnode-Result-Transport', TOOL_RESULT_TRANSPORT);
      res.end(JSON.stringify({version: 1, request_id: req.headers['x-crossnode-request-id'], receipt_sha256: hash,
        total_bytes: bytes.length, chunk_bytes: TOOL_RESULT_CHUNK_BYTES}));
    } else {
      reads++;
      const offset = Number(raw), chunk = bytes.subarray(offset, offset + TOOL_RESULT_CHUNK_BYTES);
      res.writeHead(200, {'Content-Length': chunk.length, 'X-Crossnode-Result-Transport': TOOL_RESULT_TRANSPORT,
        'X-Crossnode-Receipt-Offset': fault === 'offset' ? offset + 1 : offset,
        'X-Crossnode-Receipt-Sha256': hash, 'X-Crossnode-Receipt-Total-Bytes': bytes.length,
        'X-Crossnode-Chunk-Sha256': fault === 'chunk_hash' ? 'f'.repeat(64) : digest(chunk)}).end(chunk);
    }
  }));
  const progress: BridgeTransportProgress[] = [];
  await assert.rejects(new BridgeClient({endpoint, token_file: tokenFile}, {durable: true, onProgress: value => progress.push(value)})
    .call('images_read', {paths: ['synthetic.png']}), {code: 'INVALID_RESPONSE'});
  assert.equal(invokes, 1);
  assert.equal(reads, fault === 'full_hash' ? Math.ceil(bytes.length / TOOL_RESULT_CHUNK_BYTES) : 1);
  assert.equal(progress.at(-1)?.state, 'failed');
});

test('new Host serves old clients unchanged and new client accepts an old Host response', async t => {
  const f = await fixture(t);
  const oldClient = new BridgeClient({endpoint: f.endpoint, token_file: f.f.tokenFile});
  const result = await oldClient.call('images_read', {paths: ['large.png']}) as {data: {frames: Array<{image_base64: string}>}};
  assert.equal(digest(Buffer.from(result.data.frames[0].image_base64, 'base64')), digest(f.png));
  let requests = 0;
  const oldHost = await listen(t, createServer(async (req, res) => {
    await body(req); requests++;
    res.end(JSON.stringify({ok: true, result}));
  }));
  const value = await new BridgeClient({endpoint: oldHost, token_file: f.f.tokenFile}, {durable: true}).call('images_read', {paths: ['large.png']});
  assert.equal(digest(Buffer.from(JSON.stringify(value))), digest(Buffer.from(JSON.stringify(result))));
  assert.equal(requests, 1);
});

test('a restarted Host reads the same persisted receipt without invoking a tool', async t => {
  const f = await fixture(t), first = await manifest(f);
  await f.host.close();
  const restarted = await Host.open(f.f.config);
  disposers.get(t)!.push(() => restarted.close());
  const endpoint = await restarted.listen();
  let replayed = false;
  restarted.invoke = async () => { replayed = true; throw new Error('Receipt read must not execute a tool.'); };
  const offset = TOOL_RESULT_CHUNK_BYTES;
  const response = await fetch(endpoint + '/v1/invoke', {method: 'POST', headers: {...first.headers,
    'X-Crossnode-Receipt-Offset': String(offset), 'X-Crossnode-Receipt-Sha256': first.value.receipt_sha256}, body: JSON.stringify(f.input)});
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, TOOL_RESULT_CHUNK_BYTES);
  assert.equal(response.headers.get('x-crossnode-receipt-offset'), String(offset));
  assert.equal(response.headers.get('x-crossnode-chunk-sha256'), digest(bytes));
  assert.equal(replayed, false);
});

test('two concurrent image results independently acknowledge one bounded block at a time', async t => {
  const f = await fixture(t);
  const active = new Map<string, number>(), maxActive = new Map<string, number>();
  let currentBytes = 0, peakBytes = 0;
  const endpoint = await listen(t, createServer(async (req, res) => {
    const input = await body(req), id = String(req.headers['x-crossnode-request-id']);
    const upstream = await fetch(f.endpoint + '/v1/invoke', {method: 'POST', headers: forwardedHeaders(req), body: input});
    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (req.headers['x-crossnode-receipt-offset'] === undefined) {relay(res, upstream, bytes); return;}
    active.set(id, (active.get(id) ?? 0) + 1);
    maxActive.set(id, Math.max(active.get(id)!, maxActive.get(id) ?? 0));
    currentBytes += bytes.length;
    peakBytes = Math.max(peakBytes, currentBytes);
    setTimeout(() => {
      active.set(id, active.get(id)! - 1);
      currentBytes -= bytes.length;
      relay(res, upstream, bytes);
    }, 8);
  }));
  const bridge = new BridgeClient({endpoint, token_file: f.f.tokenFile}, {durable: true});
  const results = await Promise.all([bridge.call('images_read', {paths: ['large.png']}), bridge.call('images_read', {paths: ['large.png']})]);
  assert.equal(f.executions(), 2);
  assert.equal(maxActive.size, 2);
  assert.ok([...maxActive.values()].every(value => value === 1));
  assert.ok(peakBytes <= 2 * TOOL_RESULT_CHUNK_BYTES);
  for (const value of results) {
    const result = value as {data: {frames: Array<{image_base64: string}>}};
    assert.equal(digest(Buffer.from(result.data.frames[0].image_base64, 'base64')), digest(f.png));
  }
});

test('streaming body reads renew an idle deadline on actual bytes and end promptly when cancelled or stalled', async t => {
  await directory(t);
  const timers = new Set<ReturnType<typeof setInterval>>();
  disposers.get(t)!.push(() => {for (const timer of timers) clearInterval(timer);});
  const endpoint = await listen(t, createServer(async (req, res) => {
    await body(req);
    res.writeHead(200);
    res.write('[');
    if (req.url === '/stall') return;
    let count = 0;
    const timer = setInterval(() => {
      if (res.destroyed || ++count === 7) {
        clearInterval(timer); timers.delete(timer);
        if (!res.destroyed) res.end('0]');
      } else res.write('0,');
    }, 90);
    timers.add(timer);
  }));
  const start = performance.now(), bytes: number[] = [];
  const result = await readToolHttpResponse(endpoint + '/slow', {body: '{}', headers: {}, idleTimeoutMs: 350,
    onBytes: value => bytes.push(value)});
  assert.ok(performance.now() - start > 500, 'total transfer exceeds its idle deadline');
  assert.equal(JSON.parse(result.bytes.toString()).length, 7);
  assert.ok(bytes.length > 3);
  await assert.rejects(readToolHttpResponse(endpoint + '/stall', {body: '{}', headers: {}, idleTimeoutMs: 70}));
  const abort = new AbortController();
  const pending = readToolHttpResponse(endpoint + '/stall', {body: '{}', headers: {}, signal: abort.signal,
    onBytes: () => abort.abort()});
  await assert.rejects(pending, {name: 'AbortError'});
});
