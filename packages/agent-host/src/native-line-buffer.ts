import { StringDecoder } from 'node:string_decoder';
import { MAX_NATIVE_IMAGE_LINE_BYTES, nativeImageLineLimit } from './output-images.ts';

type Provider = 'codex' | 'claude' | 'dsh';

class NativeLine {
  private parts: string[] = [];
  private fragments: string[] = [];
  private fragmentCharacters = 0;
  private characters = 0;
  bytes = 0;
  private checked?: { provider: Provider; ordinaryLimit: number; length: number; limit: number };

  append(value: string) {
    if (!value) return;
    if (value.length >= 4096) {
      this.flushFragments();
      this.parts.push(value);
    } else {
      this.fragments.push(value);
      this.fragmentCharacters += value.length;
      // Coalesce tiny transport chunks without rebuilding the accumulated line.
      if (this.fragmentCharacters >= 4096) this.flushFragments();
    }
    this.characters += value.length;
    // StringDecoder never splits a decoded Unicode scalar between writes.
    // Newlines also cannot split surrogate pairs, so these counts are additive.
    this.bytes += Buffer.byteLength(value);
  }

  get text(): string {
    this.flushFragments();
    if (this.parts.length > 1) this.parts = [this.parts.join('')];
    return this.parts[0] ?? '';
  }

  exceedsLimit(provider: Provider, ordinaryLimit: number): boolean {
    if (this.bytes <= Math.min(ordinaryLimit, MAX_NATIVE_IMAGE_LINE_BYTES)) return false;
    // The existing discriminator slices UTF-16 code units, not UTF-8 bytes.
    const length = Math.min(this.characters, ordinaryLimit);
    const checked = this.checked;
    if (
      !checked ||
      checked.provider !== provider ||
      checked.ordinaryLimit !== ordinaryLimit ||
      checked.length !== length
    ) {
      const prefix: string[] = [];
      let remaining = length;
      for (const parts of [this.parts, this.fragments]) {
        for (const part of parts) {
          if (remaining <= 0) break;
          prefix.push(part.slice(0, remaining));
          remaining -= part.length;
        }
      }
      this.checked = {
        provider,
        ordinaryLimit,
        length,
        limit: nativeImageLineLimit(prefix.join(''), provider, ordinaryLimit),
      };
    }
    return this.bytes > this.checked!.limit;
  }

  private flushFragments() {
    if (!this.fragments.length) return;
    this.parts.push(this.fragments.length === 1 ? this.fragments[0] : this.fragments.join(''));
    this.fragments = [];
    this.fragmentCharacters = 0;
  }
}

/** Incremental JSONL framing. Limits and JSON error policy stay with the caller.
 * No decoder.end(): the existing runtimes ignore an incomplete final UTF-8 tail.
 */
export class NativeLineBuffer {
  private decoder = new StringDecoder('utf8');
  private chunks: string[] = [];
  private index = 0;
  private offset = 0;
  private pending = new NativeLine();

  push(chunk: Buffer) {
    const text = this.decoder.write(chunk);
    if (text) this.chunks.push(text);
  }

  next(): NativeLine | undefined {
    while (this.index < this.chunks.length) {
      const chunk = this.chunks[this.index];
      const newline = chunk.indexOf('\n', this.offset);
      if (newline < 0) {
        this.pending.append(chunk.slice(this.offset));
        this.index++;
        this.offset = 0;
        continue;
      }
      this.pending.append(chunk.slice(this.offset, newline));
      this.offset = newline + 1;
      if (this.offset === chunk.length) {
        this.index++;
        this.offset = 0;
      }
      const line = this.pending;
      this.pending = new NativeLine();
      this.compact();
      return line;
    }
    this.compact();
    return undefined;
  }

  /** Call after next() has drained complete lines, as the old tail check did. */
  exceedsLimit(provider: Provider, ordinaryLimit: number): boolean {
    return this.pending.exceedsLimit(provider, ordinaryLimit);
  }

  private compact() {
    if (!this.index) return;
    this.chunks = this.chunks.slice(this.index);
    this.index = 0;
  }
}
