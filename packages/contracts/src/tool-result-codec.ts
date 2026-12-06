import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { CrossnodeError } from './index.ts';
import { TOOL_RESULT_CHUNK_BYTES, TOOL_RESULT_ENCODING } from './tool-result-transport.ts';

/** Only negotiated, independently decodable blocks are compressed. */
export function encodeReceiptChunk(bytes: Buffer, acceptsBrotli: boolean): { bytes: Buffer; encoding?: 'br' } {
  if (!acceptsBrotli) return { bytes };
  const encoded = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } });
  return encoded.length < bytes.length ? { bytes: encoded, encoding: TOOL_RESULT_ENCODING } : { bytes };
}

/** The HTTP reader bounds wire bytes first. Decompression is separately bounded
 * by this exact block's original size; malformed data is a definitive response
 * error, never a reconnect/retry condition. */
export function decodeReceiptChunk(bytes: Buffer, encoding: string | null, expectedLength: number): Buffer {
  try {
    if (!Number.isSafeInteger(expectedLength) || expectedLength < 1 || expectedLength > TOOL_RESULT_CHUNK_BYTES ||
        bytes.length < 1 || bytes.length > TOOL_RESULT_CHUNK_BYTES)
      throw new Error('Invalid block bounds.');
    if (encoding === null || encoding === 'identity') {
      if (bytes.length !== expectedLength) throw new Error('Incomplete original block.');
      return bytes;
    }
    if (encoding !== TOOL_RESULT_ENCODING || bytes.length >= expectedLength)
      throw new Error('Unsupported or unbounded block encoding.');
    // Node's info:true result exposes how much encoded input was consumed. A
    // valid stream followed by extra data must not be accepted as one block.
    const decoded = brotliDecompressSync(bytes, { maxOutputLength: expectedLength, info: true }) as unknown as {
      buffer: Buffer; engine: { bytesWritten: number };
    };
    if (decoded.buffer.length !== expectedLength || decoded.engine.bytesWritten !== bytes.length)
      throw new Error('Incomplete decoded block or trailing encoded data.');
    return decoded.buffer;
  } catch {
    throw new CrossnodeError('INVALID_RESPONSE', 'The Host receipt block encoding or decoded size is invalid.');
  }
}
