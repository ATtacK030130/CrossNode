// Original Crossnode vector mark rasterized into a Windows DIB icon for resource compilation.
import * as fs from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
const size = 64,
  pixels = Buffer.alloc(size * size * 4),
  mask = Buffer.alloc((size * size) / 8);
for (let y = 0; y < size; y++)
  for (let x = 0; x < size; x++) {
    const background = [213, 255, 123],
      ink = [23, 34, 28];
    const isInk =
      (x >= 17 && x < 30 && y >= 19 && y < 29) ||
      (x >= 34 && x < 47 && y >= 35 && y < 45) ||
      (x >= 22 && x < 26 && y >= 29 && y < 42) ||
      (x >= 24 && x < 34 && y >= 38 && y < 42) ||
      (x >= 38 && x < 42 && y >= 22 && y < 35) ||
      (x >= 30 && x < 40 && y >= 22 && y < 26);
    const c = isInk ? ink : background,
      p = ((size - 1 - y) * size + x) * 4;
    pixels[p] = c[2];
    pixels[p + 1] = c[1];
    pixels[p + 2] = c[0];
    pixels[p + 3] = 255;
  }
const header = Buffer.alloc(22),
  dib = Buffer.alloc(40);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
header[6] = size;
header[7] = size;
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(40 + pixels.length + mask.length, 14);
header.writeUInt32LE(22, 18);
dib.writeUInt32LE(40, 0);
dib.writeInt32LE(size, 4);
dib.writeInt32LE(size * 2, 8);
dib.writeUInt16LE(1, 12);
dib.writeUInt16LE(32, 14);
dib.writeUInt32LE(pixels.length + mask.length, 20);
const directory = new URL('../native/desktop/icons/', import.meta.url);
await fs.mkdir(directory, { recursive: true });
await fs.writeFile(new URL('icon.ico', directory), Buffer.concat([header, dib, pixels, mask]));

// Tauri's macOS context and app bundler require an RGBA PNG, independently of
// the Windows DIB resource. Render the same original mark at Retina icon size.
const pngSize = 512, rows = Buffer.alloc(pngSize * (1 + pngSize * 4));
for (let y = 0; y < pngSize; y++) for (let x = 0; x < pngSize; x++) {
  const source = ((size - 1 - Math.floor(y * size / pngSize)) * size + Math.floor(x * size / pngSize)) * 4;
  const target = y * (1 + pngSize * 4) + 1 + x * 4;
  rows[target] = pixels[source + 2]; rows[target + 1] = pixels[source + 1];
  rows[target + 2] = pixels[source]; rows[target + 3] = pixels[source + 3];
}
function pngChunk(type: string, bytes: Buffer) {
  const kind = Buffer.from(type), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  let crc = 0xffffffff;
  for (const byte of Buffer.concat([kind, bytes])) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, kind, bytes, checksum]);
}
const dimensions = Buffer.alloc(13);
dimensions.writeUInt32BE(pngSize); dimensions.writeUInt32BE(pngSize, 4);
dimensions[8] = 8; dimensions[9] = 6;
await fs.writeFile(new URL('icon.png', directory), Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', dimensions),
  pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0)),
]));
