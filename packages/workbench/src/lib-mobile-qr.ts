// QR Model 2, byte mode, EC level L. Each row gives version, data bytes,
// Reed–Solomon block count, check bytes per block and alignment centres.
const formats: Array<[number, number, number, number, number[]]> = [
  [5, 108, 1, 26, [6, 30]],
  [6, 136, 2, 18, [6, 34]],
  [8, 194, 2, 24, [6, 24, 42]],
  [10, 274, 4, 18, [6, 28, 50]],
  [12, 370, 4, 24, [6, 32, 58]],
  [15, 523, 6, 22, [6, 26, 48, 70]],
  [20, 861, 8, 28, [6, 34, 62, 90]],
  [30, 1735, 15, 30, [6, 26, 52, 78, 104, 130]],
  [40, 2956, 25, 30, [6, 30, 58, 86, 114, 142, 170]],
];

function multiply(a: number, b: number) {
  let result = 0;
  for (; b; b >>= 1) {
    if (b & 1) result ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
  }
  return result;
}
function interleave(bytes: number[], count: number, checks: number) {
  let generator = [1],
    root = 1;
  for (let i = 0; i < checks; i++) {
    const next = [...generator, 0];
    generator.forEach((v, j) => (next[j + 1] ^= multiply(v, root)));
    generator = next;
    root = multiply(root, 2);
  }
  let start = 0;
  const blocks: number[][] = [],
    parity: number[][] = [];
  for (let i = 0; i < count; i++) {
    const length = Math.floor(bytes.length / count) + Number(i >= count - (bytes.length % count));
    const data = bytes.slice(start, (start += length));
    const tail = Array<number>(checks).fill(0);
    for (const byte of data) {
      const factor = byte ^ tail.shift()!;
      tail.push(0);
      for (let k = 0; k < checks; k++) tail[k] ^= multiply(generator[k + 1], factor);
    }
    blocks.push(data);
    parity.push(tail);
  }
  const result: number[] = [];
  for (const group of [blocks, parity]) {
    for (let j = 0; j < group.at(-1)!.length; j++)
      for (const block of group) if (j < block.length) result.push(block[j]);
  }
  return result;
}

export function mobileQr(text: string) {
  const data = new TextEncoder().encode(text);
  const format = formats.find(([v, size]) => data.length + (v < 10 ? 2 : 3) <= size);
  if (!format) return null;
  const [version, size, count, checks, centres] = format;
  const bytes: number[] = [0x40];
  if (version >= 10) bytes.push(0);
  let bits = 4;
  const append = (word: number, n: number) => {
    for (let i = n - 1; i >= 0; i--, bits++) {
      const index = bits >> 3;
      bytes[index] = (bytes[index] ?? 0) | (((word >> i) & 1) << (7 - (bits & 7)));
    }
  };
  append(data.length, version < 10 ? 8 : 16);
  for (const byte of data) append(byte, 8);
  append(0, 4);
  for (let i = 0; bytes.length < size; i++) bytes.push(i % 2 ? 0x11 : 0xec);
  const words = interleave(bytes, count, checks);
  const n = version * 4 + 17;
  const grid = Array.from({ length: n }, () => Array<number>(n).fill(-1));
  function marker(cx: number, cy: number, finder: boolean) {
    const r = finder ? 4 : 2;
    for (let y = -r; y <= r; y++)
      for (let x = -r; x <= r; x++) {
        const d = Math.max(Math.abs(x), Math.abs(y));
        if (grid[cy + y]?.[cx + x] !== undefined)
          grid[cy + y][cx + x] = Number(finder ? d === 3 || d <= 1 : d !== 1);
      }
  }
  marker(3, 3, true);
  marker(n - 4, 3, true);
  marker(3, n - 4, true);
  for (const x of centres) for (const y of centres) if (grid[y][x] < 0) marker(x, y, false);
  for (let i = 8; i < n - 8; i++) {
    if (grid[6][i] < 0) grid[6][i] = 1 - (i % 2);
    if (grid[i][6] < 0) grid[i][6] = 1 - (i % 2);
  }
  // Format bits for level L, mask 0.
  for (let i = 0; i < 15; i++) {
    const bit = (0x77c4 >> i) & 1;
    grid[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] = bit;
    grid[8][i < 8 ? n - 1 - i : i === 8 ? 7 : 14 - i] = bit;
  }
  grid[n - 8][8] = 1;
  if (version >= 7) {
    let remainder = version << 12;
    for (let i = 17; i >= 12; i--) if ((remainder >> i) & 1) remainder ^= 0x1f25 << (i - 12);
    for (let i = 0; i < 18; i++) {
      const a = n - 11 + (i % 3),
        b = Math.floor(i / 3);
      grid[a][b] = grid[b][a] = (((version << 12) | remainder) >> i) & 1;
    }
  }
  let cursor = 0,
    up = true;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let k = 0; k < n; k++) {
      const y = up ? n - 1 - k : k;
      for (let x = right; x >= right - 1; x--)
        if (grid[y][x] < 0) {
          grid[y][x] = ((words[cursor >> 3] >> (7 - (cursor & 7))) & 1) ^ Number((x + y) % 2 === 0);
          cursor++;
        }
    }
    up = !up;
  }
  let path = '';
  grid.forEach((row, y) =>
    row.forEach((bit, x) => {
      if (bit) path += `M${x + 4} ${y + 4}h1v1h-1z`;
    }),
  );
  return { size: n + 8, path };
}
