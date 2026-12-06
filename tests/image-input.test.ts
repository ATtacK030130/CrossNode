import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  imageInputSchema,
  imageInputsSchema,
  validateImageInputs,
  claudeImageMessage,
} from '../packages/agent-host/src/image-input.ts';
import { MAX_IMAGE_BYTES, sanitizeToolEvent } from '../packages/mcp-bridge/src/content.ts';
import { testPng, testPngFrame } from './fixtures/png.ts';

function image(bytes = testPng()) {
  const { offset_ms: _offset, actual_offset_ms: _actual, ...value } = testPngFrame(bytes);
  return value;
}

test('session image input validates complete PNGs, metadata and independent per-frame bounds', () => {
  const frame = image();
  assert.deepEqual(validateImageInputs(undefined), []);
  assert.deepEqual(validateImageInputs([frame]), [frame]);
  assert.equal(validateImageInputs([frame, frame, frame]).length, 3);
  assert.equal(imageInputsSchema.safeParse([frame, frame, frame, frame]).success, false);
  assert.equal(imageInputSchema.safeParse(image(testPng(MAX_IMAGE_BYTES))).success, true);
  assert.equal(imageInputSchema.safeParse(image(testPng(MAX_IMAGE_BYTES + 1))).success, false);
  for (const invalid of [
    { ...frame, mime_type: 'image/jpeg' },
    { ...frame, bytes: frame.bytes + 1 },
    { ...frame, sha256: 'sha256:' + '0'.repeat(64) },
    { ...frame, image_base64: frame.image_base64 + '\n' },
    { ...frame, extra: true },
    image(testPng().subarray(0, -12)),
    image(Buffer.from('PNG!')),
  ])
    assert.equal(imageInputSchema.safeParse(invalid).success, false);
});

test('Claude streaming image input carries a native image block and event copies exclude the binary', () => {
  const frame = image();
  const encoded = claudeImageMessage('Inspect this screenshot', [frame]);
  const message = JSON.parse(encoded);
  assert.equal(message.type, 'user');
  assert.equal(message.parent_tool_use_id, null);
  assert.equal(message.message.role, 'user');
  assert.deepEqual(message.message.content[0], { type: 'text', text: 'Inspect this screenshot' });
  assert.deepEqual(message.message.content[1], {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: frame.image_base64 },
  });
  assert.equal(JSON.stringify(sanitizeToolEvent(message)).includes(frame.image_base64), false);
  assert.equal(JSON.stringify(message).includes(frame.image_base64), true);
  assert.equal(encoded.includes('\n'), false);
});
