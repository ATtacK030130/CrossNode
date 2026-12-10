import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';

export async function readBoundedRegularText(
  filename: string,
  limit: number,
  { rejectSymlinks = false, requireExecutable = false } = {},
): Promise<string | null> {
  const noFollow = rejectSymlinks ? constants.O_NOFOLLOW : 0;
  if (rejectSymlinks && !noFollow && (await fs.lstat(filename)).isSymbolicLink()) return null;
  const handle = await fs.open(
    filename,
    constants.O_RDONLY | (noFollow ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit || (requireExecutable && !(stat.mode & 0o111)))
      return null;
    const bytes = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    return size <= limit ? bytes.subarray(0, size).toString('utf8') : null;
  } finally {
    await handle.close();
  }
}
