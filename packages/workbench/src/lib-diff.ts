export type DiffLine = { op: ' ' | '+' | '-'; text: string };

/**
 * Small line diff (common prefix/suffix trim + LCS on the middle). Bounded so a huge
 * file never freezes the page; callers show the raw content when it returns null.
 */
export function diffLines(before: string, after: string, limit = 2500): DiffLine[] | null {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length > limit || midB.length > limit || midA.length * midB.length > 4_000_000) return null;
  const rows = midA.length + 1;
  const cols = midB.length + 1;
  const table = new Uint32Array(rows * cols);
  for (let i = midA.length - 1; i >= 0; i--)
    for (let j = midB.length - 1; j >= 0; j--)
      table[i * cols + j] =
        midA[i] === midB[j]
          ? table[(i + 1) * cols + j + 1] + 1
          : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ op: ' ', text }));
  let i = 0;
  let j = 0;
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      out.push({ op: ' ', text: midA[i] });
      i++;
      j++;
    } else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) out.push({ op: '-', text: midA[i++] });
    else out.push({ op: '+', text: midB[j++] });
  }
  while (i < midA.length) out.push({ op: '-', text: midA[i++] });
  while (j < midB.length) out.push({ op: '+', text: midB[j++] });
  for (const text of a.slice(endA)) out.push({ op: ' ', text });
  return out;
}
