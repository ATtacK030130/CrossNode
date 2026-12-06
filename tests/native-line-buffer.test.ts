import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NativeLineBuffer } from '../packages/agent-host/src/native-line-buffer.ts';
import { MAX_NATIVE_IMAGE_LINE_BYTES, nativeImageLineLimit } from '../packages/agent-host/src/output-images.ts';

const ordinary = 8 * 1024 * 1024;
const toolImageLimit = 16 * 1024 * 1024;
function imageResult(encoded: string) {
  return {
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'media', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: encoded } },
    ] }] },
    tool_use_result: { content: [{ type: 'image', mimeType: 'image/jpeg', data: encoded }] },
  };
}

test('Claude accepts fragmented MCP image results repeated in the full tool output', () => {
  const encoded = Buffer.alloc(5 * 1024 * 1024, 42).toString('base64');
  const expected = JSON.stringify(imageResult(encoded));
  const bytes = Buffer.from(expected + '\n');
  assert.ok(bytes.length > ordinary && bytes.length < toolImageLimit);
  const buffer = new NativeLineBuffer();
  let seen = 0;
  for (let offset = 0; offset < bytes.length; offset += 65521) {
    buffer.push(bytes.subarray(offset, offset + 65521));
    let frame;
    while ((frame = buffer.next()) !== undefined) {
      assert.equal(frame.exceedsLimit('claude', ordinary), false);
      assert.equal(frame.text, expected);
      assert.equal(frame.bytes, bytes.length - 1);
      seen++;
    }
    assert.equal(buffer.exceedsLimit('claude', ordinary), false);
  }
  assert.equal(seen, 1);
});

test('Claude image tool results retain a dedicated 16 MiB line ceiling', () => {
  const prefix = JSON.stringify(imageResult('AAAA'));
  const line = prefix.slice(0, -1) + ',"extra":"' + 'x'.repeat(toolImageLimit) + '"}';
  assert.equal(nativeImageLineLimit(line, 'claude', ordinary), toolImageLimit);
  const buffer = new NativeLineBuffer();
  buffer.push(Buffer.from(line + '\n'));
  assert.equal(buffer.next()!.exceedsLimit('claude', ordinary), true);
});

test('plain Claude user text and misplaced image discriminators do not increase the budget', () => {
  const fake = JSON.stringify(imageResult('AAAA'));
  for (const value of [
    { type: 'user', message: { role: 'user', content: fake } },
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: fake }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: fake }] }] } },
    { type: 'user', message: { role: 'user', content: [] }, decoy: { type: 'tool_result', content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', media_type: 'text/plain', data: 'AAAA' } }] }] } },
  ]) assert.equal(nativeImageLineLimit(JSON.stringify(value), 'claude', ordinary), ordinary);
  const buffer = new NativeLineBuffer();
  buffer.push(Buffer.from(JSON.stringify({ type: 'user', message: { role: 'user', content: 'x'.repeat(ordinary) } }) + '\n'));
  assert.equal(buffer.next()!.exceedsLimit('claude', ordinary), true);
});

test('Claude assistant image allowance and other providers stay unchanged', () => {
  assert.equal(nativeImageLineLimit(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'image', source: { data: 'AAAA' } }] } }), 'claude', ordinary), MAX_NATIVE_IMAGE_LINE_BYTES);
  const result = JSON.stringify(imageResult('AAAA'));
  assert.equal(nativeImageLineLimit(result, 'codex', ordinary), ordinary);
  assert.equal(nativeImageLineLimit(result, 'dsh', ordinary), ordinary);
});
