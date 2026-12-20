import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';

const DEFAULT_CHUNK_BYTES = 1024 * 1024; // 1 MiB

function bufferSize(chunkSize: number, fileSize: number) {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) throw new RangeError('Expected a positive chunk size.');
  return Math.min(chunkSize, Math.max(1, fileSize));
}

export interface StreamHashOptions {
  chunkSize?: number;
  verifyRegular?: boolean;
  checkCancelled?: () => void;
  onProgress?: (bytesDone: number, bytesTotal: number) => void;
  progressIntervalMs?: number;
}

export async function hashFileStreaming(
  filePath: string,
  options: StreamHashOptions = {},
): Promise<{ sha256: string; bytes: number }> {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_BYTES;
  const progressIntervalMs = options.progressIntervalMs ?? 200;
  options.checkCancelled?.();
  if (options.verifyRegular) {
    const lstat = await fs.lstat(filePath);
    if (!lstat.isFile() || lstat.isSymbolicLink() || lstat.nlink !== 1) {
      const error = new Error('File is linked or not a regular file.') as NodeJS.ErrnoException;
      error.code = 'EPERM';
      throw error;
    }
  }
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size < 0) {
      const error = new Error('File size is invalid or not a regular file.') as NodeJS.ErrnoException;
      error.code = 'EINVAL';
      throw error;
    }
    const totalBytes = stat.size;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(bufferSize(chunkSize, totalBytes));
    let bytes = 0;
    let lastProgressAt = 0;
    options.onProgress?.(0, totalBytes);
    while (true) {
      options.checkCancelled?.();
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      bytes += bytesRead;
      if (options.onProgress) {
        const now = Date.now();
        if (bytes === totalBytes || now - lastProgressAt >= progressIntervalMs) {
          lastProgressAt = now;
          options.onProgress(bytes, totalBytes);
        }
      }
    }
    options.checkCancelled?.();
    if (bytes !== totalBytes) throw Object.assign(new Error('File size changed while hashing.'), { code: 'EIO' });
    return { sha256: hash.digest('hex'), bytes };
  } finally {
    await handle.close();
  }
}

export async function filesEqualStreaming(
  leftPath: string,
  rightPath: string,
  chunkSize = DEFAULT_CHUNK_BYTES,
): Promise<{ equal: boolean; sha256?: string; bytes?: number }> {
  const left = await fs.open(leftPath, 'r');
  let right: fs.FileHandle | undefined;
  try {
    right = await fs.open(rightPath, 'r');
    const [leftStat, rightStat] = await Promise.all([left.stat(), right.stat()]);
    if (!leftStat.isFile() || !rightStat.isFile() || leftStat.size !== rightStat.size) {
      return { equal: false };
    }
    const size = bufferSize(chunkSize, leftStat.size);
    const leftBuf = Buffer.allocUnsafe(size);
    const rightBuf = Buffer.allocUnsafe(size);
    const hash = createHash('sha256');
    let bytes = 0;
    while (true) {
      const [a, b] = await Promise.all([
        left.read(leftBuf, 0, leftBuf.length, null),
        right.read(rightBuf, 0, rightBuf.length, null),
      ]);
      if (a.bytesRead !== b.bytesRead) return { equal: false };
      if (a.bytesRead === 0) break;
      const sliceA = leftBuf.subarray(0, a.bytesRead);
      const sliceB = rightBuf.subarray(0, b.bytesRead);
      if (!sliceA.equals(sliceB)) return { equal: false };
      hash.update(sliceA);
      bytes += a.bytesRead;
    }
    if (bytes !== leftStat.size) return { equal: false };
    return { equal: true, sha256: hash.digest('hex'), bytes };
  } finally {
    await Promise.all([left.close(), right?.close()]);
  }
}
