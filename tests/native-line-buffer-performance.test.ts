import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StringDecoder } from 'node:string_decoder';
import { NativeLineBuffer } from '../packages/agent-host/src/native-line-buffer.ts';
import { nativeImageLineLimit } from '../packages/agent-host/src/output-images.ts';

type Provider = 'codex' | 'claude' | 'dsh';
const headers: Record<Provider, string> = {
  codex: '{"method":"item/completed","type":"imageGeneration","data":"',
  claude: '{"type":"assistant","content":{"type":"image","data":"',
  dsh: '{"method":"session.event","type":"assistant/message","data":{"type":"image","data":"',
};
const split = (bytes: Buffer, size: number) => {
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < bytes.length; offset += size)
    chunks.push(bytes.subarray(offset, offset + size));
  return chunks;
};

function trace(chunks: Buffer[], provider: Provider, limits: number[], optimized: boolean) {
  const events: unknown[] = [];
  const decoder = new StringDecoder('utf8');
  const next = new NativeLineBuffer();
  let previous = '';
  for (const [index, chunk] of chunks.entries()) {
    const limit = limits[index % limits.length];
    let failed = false;
    if (optimized) {
      next.push(chunk);
      let frame;
      while ((frame = next.next()) !== undefined) {
        const exceeded = frame.exceedsLimit(provider, limit);
        events.push({ index, text: frame.text, bytes: frame.bytes, exceeded });
        if (exceeded) {
          failed = true;
          break;
        }
      }
      if (!failed) events.push({ index, tailExceeded: next.exceedsLimit(provider, limit) });
    } else {
      previous += decoder.write(chunk);
      let newline;
      while ((newline = previous.indexOf('\n')) >= 0) {
        const line = previous.slice(0, newline);
        previous = previous.slice(newline + 1);
        const bytes = Buffer.byteLength(line);
        const exceeded = bytes > nativeImageLineLimit(line, provider, limit);
        events.push({ index, text: line, bytes, exceeded });
        if (exceeded) {
          failed = true;
          break;
        }
      }
      if (!failed)
        events.push({
          index,
          tailExceeded:
            Buffer.byteLength(previous) > nativeImageLineLimit(previous, provider, limit),
        });
    }
  }
  return events;
}

function compare(chunks: Buffer[], provider: Provider, limits: number[]) {
  assert.deepEqual(trace(chunks, provider, limits, true), trace(chunks, provider, limits, false));
}

test('incremental framing matches StringDecoder across every UTF-8 split and invalid byte sequence', () => {
  const bytes = Buffer.concat([
    Buffer.from('\n{"text":"中文🙂𝄞"}\r\nnot-json\n'),
    Buffer.from([0xf0, 0x9f, 0xff, 0x80, 0x0a, 0xe4, 0xb8, 0x0a, 0xed, 0xa0, 0x80]),
    Buffer.from('\n{"ok":true}\n尾巴'),
    Buffer.from([0xf0, 0x9f]), // Incomplete final scalar is not flushed by either implementation.
  ]);
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    for (let boundary = 0; boundary <= bytes.length; boundary++)
      compare(
        [bytes.subarray(0, boundary), Buffer.alloc(0), bytes.subarray(boundary)],
        provider,
        [16],
      );
    for (const size of [1, 2, 3, 7, 31]) compare(split(bytes, size), provider, [16, 64, 8]);
  }
});

test('line and tail thresholds preserve strict greater-than behavior and earlier valid frames', () => {
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    for (const length of [127, 128, 129]) {
      const source = Buffer.from(
        '{}\n' + 'x'.repeat(length) + '\n{"later":true}\n' + '中'.repeat(43),
      );
      for (const size of [1, 17, source.length]) compare(split(source, size), provider, [128]);
    }
    // Early return leaves later complete lines in the same chunk for a later data callback.
    compare(
      [Buffer.from('{}\n' + 'x'.repeat(129) + '\n{"later":true}\n'), Buffer.from('\n')],
      provider,
      [128],
    );
  }
});

test('image recognition retains UTF-16 prefix semantics and invalidates changing-limit cache', () => {
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    const text = '🙂中'.repeat(8) + headers[provider] + 'a'.repeat(1200);
    for (const size of [1, 3, 31, 128, 300]) {
      compare(split(Buffer.from(text + '\n'), size), provider, [128]);
      compare(split(Buffer.from(text), size), provider, [32, 128, 64, 256]);
    }
    // A discriminator outside the ordinary prefix never increases the allowance.
    compare(split(Buffer.from('x'.repeat(128) + headers[provider] + '\n'), 64), provider, [128]);
    // A growing prefix must be rechecked until it reaches the current ordinary limit.
    compare(
      split(Buffer.from('中'.repeat(20) + headers[provider] + '中'.repeat(200)), 7),
      provider,
      [128],
    );
  }
});

test('random mixed frames and chunk boundaries have the same per-callback results', () => {
  let seed = 0x1248abcd;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    const pieces = ['\n', '{}\n', '🙂中', headers[provider], 'not-json\n', ' '.repeat(70)];
    for (let run = 0; run < 30; run++) {
      const bytes = Buffer.from(
        Array.from({ length: 25 }, () => pieces[random() % pieces.length]).join(''),
      );
      const chunks: Buffer[] = [];
      for (let offset = 0; offset < bytes.length;) {
        const size = 1 + (random() % 83);
        chunks.push(bytes.subarray(offset, offset + size));
        offset += size;
      }
      compare(chunks, provider, [64, 128, 256, 80]);
    }
  }
});

test('fragmented image frame counts each decoded byte once instead of rescanning its accumulated body', (t) => {
  const bytes = Buffer.from(headers.codex + 'a'.repeat(4 * 1024 * 1024) + '\n');
  const chunks = split(bytes, 1024);
  const buffer = new NativeLineBuffer();
  let countedCharacters = 0;
  const byteLength = Buffer.byteLength;
  t.mock.method(Buffer, 'byteLength', (value: string, encoding?: BufferEncoding) => {
    countedCharacters += value.length;
    return byteLength(value, encoding);
  });
  let frames = 0;
  for (const chunk of chunks) {
    buffer.push(chunk);
    let frame;
    while ((frame = buffer.next()) !== undefined) {
      assert.equal(frame.exceedsLimit('codex', 4096), false);
      assert.equal(frame.bytes, bytes.length - 1);
      assert.equal(frame.text, bytes.subarray(0, -1).toString());
      frames++;
    }
    assert.equal(buffer.exceedsLimit('codex', 4096), false);
  }
  assert.equal(frames, 1);
  assert.equal(countedCharacters, bytes.length - 1);
});
