import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

function chunk(kind: string, data: Buffer) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  result.write(kind, 4, 'ascii');
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, result.length - 4)), result.length - 4);
  return result;
}

/** Real, decodable 1x1 opaque red PNG, optionally padded by a valid ancillary chunk. */
export function testPng(totalBytes?: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  const chunks = [
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
  ];
  if (totalBytes) {
    const padding = totalBytes - chunks.reduce((sum, part) => sum + part.length, 0) - 24;
    if (padding < 0) throw new Error('PNG test fixture size is too small.');
    chunks.push(chunk('ruSt', Buffer.alloc(padding, 42)));
  }
  return Buffer.concat([...chunks, chunk('IEND', Buffer.alloc(0))]);
}

export function testPngFrame(bytes = testPng()) {
  return {
    offset_ms: 0,
    actual_offset_ms: 0,
    mime_type: 'image/png' as const,
    sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    image_base64: bytes.toString('base64'),
  };
}

export function testImageEnvelope(frames = [testPngFrame()]) {
  return {
    execution_node_id: 'windows-local-p0',
    workspace_id: 'fixture',
    data: { url: 'https://example.com/', viewport: { width: 1, height: 1 }, frames },
  };
}
