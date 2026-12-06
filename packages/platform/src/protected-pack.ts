import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createSecretKey,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

export const CNPK_MAGIC = Buffer.from([0x43, 0x4e, 0x50, 0x4b, 0x00, 0x01, 0x00, 0x00]); // "CNPK\0\x01\0\0"
export const CNPK_HEADER_SIZE = 64;
export const CNPK_TAG_SIZE = 16;
export const CNPK_DEFAULT_CHUNK_SIZE = 65_536;
export const CNPK_MIN_CHUNK_SIZE = 4_096;
export const CNPK_MAX_CHUNK_SIZE = 1_048_576;

export const CNPK_FLAG_HAS_BYTECODE = 1 << 0;
export const CNPK_FLAG_HAS_BETA_POLICY = 1 << 1;

export type PackDomain = 'index' | 'assets' | 'host' | 'workers' | 'runners';
export type EntryDomain = Exclude<PackDomain, 'index'>;

export const PACK_DOMAIN_INFO: Record<PackDomain, string> = {
  index: 'crossnode:cnpk:index:v1',
  assets: 'crossnode:cnpk:assets:v1',
  host: 'crossnode:cnpk:host:v1',
  workers: 'crossnode:cnpk:workers:v1',
  runners: 'crossnode:cnpk:runners:v1',
};

export interface BetaPackPolicy {
  channel: string;
  build_id: string;
  expires_at?: string;
  watermark?: string;
  license_pubkey?: string;
  require_license?: boolean;
  activation_url?: string;
}

export interface PackEntryMeta {
  id: number;
  path: string;
  domain: EntryDomain;
  offset: number;
  size: number;
  stored_size: number;
  sha256: string;
  etag?: string;
  source_len?: number;
}

export interface PackIndex {
  v: 1;
  version: string;
  node_version: string;
  platform: string;
  build_id: string;
  beta?: BetaPackPolicy;
  entries: PackEntryMeta[];
}

export interface PackInputEntry {
  path: string;
  domain: EntryDomain;
  bytes: Buffer;
  etag?: string;
  source_len?: number;
}

export interface DerivedPackKeys {
  index: Buffer;
  assets: Buffer;
  host: Buffer;
  workers: Buffer;
  runners: Buffer;
}

export interface PackHeaderInfo {
  flags: number;
  chunkSize: number;
  salt: Buffer;
  indexOffset: number;
  indexCipherLen: number;
  rawHeader: Buffer;
}

function u32be(value: number): Buffer {
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt32BE(value >>> 0, 0);
  return buf;
}

function u64be(value: number): Buffer {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigUInt64BE(BigInt(value), 0);
  return buf;
}

export function normalizePackPath(raw: string): string {
  const normalized = raw.replaceAll('\\', '/').replace(/^\/+/, '');
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.split('/').some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    throw new Error('Invalid protected pack entry path: ' + raw);
  }
  return normalized;
}

export function deriveDomainKeys(masterKey: Buffer, salt: Buffer): DerivedPackKeys {
  if (masterKey.length !== 32) throw new Error('Master key must be 32 bytes.');
  if (salt.length !== 32) throw new Error('Archive salt must be 32 bytes.');
  const derive = (domain: PackDomain) =>
    Buffer.from(hkdfSync('sha256', masterKey, salt, PACK_DOMAIN_INFO[domain], 32));
  return {
    index: derive('index'),
    assets: derive('assets'),
    host: derive('host'),
    workers: derive('workers'),
    runners: derive('runners'),
  };
}

function chunkNonce(key: KeyObject | Buffer, entryId: number, chunkIndex: number): Buffer {
  return createHmac('sha256', key)
    .update(Buffer.concat([Buffer.from('nonce:'), u32be(entryId), u32be(chunkIndex)]))
    .digest()
    .subarray(0, 12);
}

function chunkAad(entryPath: string, chunkIndex: number, plainSize: number): Buffer {
  return Buffer.concat([
    Buffer.from(entryPath, 'utf8'),
    Buffer.from([0]),
    u32be(chunkIndex),
    u64be(plainSize),
  ]);
}

function indexNonce(indexKey: KeyObject | Buffer): Buffer {
  return createHmac('sha256', indexKey).update('index:v1').digest().subarray(0, 12);
}

export function parsePackHeader(rawHeader: Buffer): PackHeaderInfo {
  if (rawHeader.length !== CNPK_HEADER_SIZE) {
    throw new Error('Protected archive header is truncated.');
  }
  if (!rawHeader.subarray(0, 8).equals(CNPK_MAGIC)) {
    throw new Error('Invalid protected archive magic.');
  }
  const flags = rawHeader.readUInt32LE(8);
  const chunkSize = rawHeader.readUInt32LE(12);
  if (chunkSize < CNPK_MIN_CHUNK_SIZE || chunkSize > CNPK_MAX_CHUNK_SIZE) {
    throw new Error('Invalid protected archive chunk size.');
  }
  const salt = Buffer.from(rawHeader.subarray(16, 48));
  const indexOffsetBig = rawHeader.readBigUInt64LE(48);
  const indexOffset = Number(indexOffsetBig);
  if (!Number.isSafeInteger(indexOffset) || indexOffset < CNPK_HEADER_SIZE) {
    throw new Error('Invalid protected archive index offset.');
  }
  const indexCipherLen = rawHeader.readUInt32LE(56);
  if (indexCipherLen <= CNPK_TAG_SIZE || indexCipherLen > 64 * 1024 * 1024) {
    throw new Error('Invalid protected archive index length.');
  }
  const reserved = rawHeader.readUInt32LE(60);
  if (reserved !== 0) {
    throw new Error('Unsupported protected archive header flags.');
  }
  return {
    flags,
    chunkSize,
    salt,
    indexOffset,
    indexCipherLen,
    rawHeader: Buffer.from(rawHeader),
  };
}

export async function buildProtectedPack(
  outputPath: string,
  options: {
    masterKey: Buffer;
    salt?: Buffer;
    chunkSize?: number;
    version: string;
    nodeVersion: string;
    platform: string;
    buildId: string;
    beta?: BetaPackPolicy;
    entries: PackInputEntry[];
  },
): Promise<{
  outputPath: string;
  salt: Buffer;
  keys: DerivedPackKeys;
  entryCount: number;
  totalBytes: number;
  sha256: string;
}> {
  const chunkSize = options.chunkSize ?? CNPK_DEFAULT_CHUNK_SIZE;
  if (chunkSize < CNPK_MIN_CHUNK_SIZE || chunkSize > CNPK_MAX_CHUNK_SIZE) {
    throw new Error('Chunk size out of allowed bounds.');
  }
  const salt = options.salt ? Buffer.from(options.salt) : randomBytes(32);
  const keys = deriveDomainKeys(options.masterKey, salt);
  const keyObjects: Record<PackDomain, KeyObject> = {
    index: createSecretKey(keys.index),
    assets: createSecretKey(keys.assets),
    host: createSecretKey(keys.host),
    workers: createSecretKey(keys.workers),
    runners: createSecretKey(keys.runners),
  };

  const seenPaths = new Set<string>();
  const sortedEntries = [...options.entries]
    .map((entry) => ({ ...entry, path: normalizePackPath(entry.path) }))
    .sort((a, b) => a.path.localeCompare(b.path));
  for (const entry of sortedEntries) {
    if (seenPaths.has(entry.path)) {
      throw new Error('Duplicate protected pack entry: ' + entry.path);
    }
    seenPaths.add(entry.path);
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const tempPath = `${outputPath}.${randomBytes(8).toString('hex')}.tmp`;
  const handle = await fs.open(tempPath, 'w', 0o600);
  try {
    let offset = CNPK_HEADER_SIZE;
    // Reserve header bytes at start of file.
    await handle.write(Buffer.alloc(CNPK_HEADER_SIZE), 0, CNPK_HEADER_SIZE, 0);

    const indexEntries: PackEntryMeta[] = [];
    let hasBytecode = false;
    let nextId = 1;

    for (const entry of sortedEntries) {
      const id = nextId++;
      const entryOffset = offset;
      const plainSize = entry.bytes.length;
      const digest = createHash('sha256').update(entry.bytes).digest('hex');
      const domainKey = keyObjects[entry.domain];
      if (entry.source_len && entry.source_len > 0) hasBytecode = true;

      let storedSize = 0;
      const totalChunks = plainSize === 0 ? 0 : Math.ceil(plainSize / chunkSize);
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const start = chunkIndex * chunkSize;
        const end = Math.min(start + chunkSize, plainSize);
        const plainChunk = entry.bytes.subarray(start, end);
        const cipher = createCipheriv(
          'aes-256-gcm',
          domainKey,
          chunkNonce(domainKey, id, chunkIndex),
        );
        cipher.setAAD(chunkAad(entry.path, chunkIndex, plainSize));
        const enc = Buffer.concat([cipher.update(plainChunk), cipher.final()]);
        const tag = cipher.getAuthTag();
        const block = Buffer.concat([enc, tag]);
        await handle.write(block, 0, block.length, offset);
        offset += block.length;
        storedSize += block.length;
      }

      indexEntries.push({
        id,
        path: entry.path,
        domain: entry.domain,
        offset: entryOffset,
        size: plainSize,
        stored_size: storedSize,
        sha256: digest,
        ...(entry.etag ? { etag: entry.etag } : {}),
        ...(entry.source_len !== undefined ? { source_len: entry.source_len } : {}),
      });
    }

    const indexDoc: PackIndex = {
      v: 1,
      version: options.version,
      node_version: options.nodeVersion,
      platform: options.platform,
      build_id: options.buildId,
      ...(options.beta ? { beta: options.beta } : {}),
      entries: indexEntries,
    };
    const indexPlain = deflateRawSync(Buffer.from(JSON.stringify(indexDoc), 'utf8'));
    const indexOffset = offset;
    const indexCipherLen = indexPlain.length + CNPK_TAG_SIZE;

    let flags = 0;
    if (hasBytecode) flags |= CNPK_FLAG_HAS_BYTECODE;
    if (options.beta) flags |= CNPK_FLAG_HAS_BETA_POLICY;

    const header = Buffer.alloc(CNPK_HEADER_SIZE);
    CNPK_MAGIC.copy(header, 0);
    header.writeUInt32LE(flags, 8);
    header.writeUInt32LE(chunkSize, 12);
    salt.copy(header, 16);
    header.writeBigUInt64LE(BigInt(indexOffset), 48);
    header.writeUInt32LE(indexCipherLen, 56);
    header.writeUInt32LE(0, 60);

    const indexCipher = createCipheriv(
      'aes-256-gcm',
      keyObjects.index,
      indexNonce(keyObjects.index),
    );
    indexCipher.setAAD(header);
    const indexBlock = Buffer.concat([
      indexCipher.update(indexPlain),
      indexCipher.final(),
      indexCipher.getAuthTag(),
    ]);
    if (indexBlock.length !== indexCipherLen) {
      throw new Error('Encrypted index length mismatch.');
    }

    await handle.write(indexBlock, 0, indexBlock.length, indexOffset);
    await handle.write(header, 0, header.length, 0);
    await handle.sync();
    await handle.close();

    await fs.rename(tempPath, outputPath);
    const stat = await fs.stat(outputPath);
    const archiveHash = createHash('sha256');
    const readHandle = await fs.open(outputPath, 'r');
    try {
      const buf = Buffer.allocUnsafe(256 * 1024);
      let pos = 0;
      while (pos < stat.size) {
        const { bytesRead } = await readHandle.read(buf, 0, buf.length, pos);
        if (bytesRead <= 0) break;
        archiveHash.update(buf.subarray(0, bytesRead));
        pos += bytesRead;
      }
    } finally {
      await readHandle.close();
    }

    return {
      outputPath,
      salt,
      keys,
      entryCount: indexEntries.length,
      totalBytes: stat.size,
      sha256: archiveHash.digest('hex'),
    };
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

export class ProtectedArchive {
  private readonly handle: fs.FileHandle;
  private readonly header: PackHeaderInfo;
  private readonly index: PackIndex;
  private readonly entries = new Map<string, PackEntryMeta>();
  private readonly keys: Partial<Record<PackDomain, KeyObject>>;
  private closed = false;

  private constructor(
    handle: fs.FileHandle,
    header: PackHeaderInfo,
    index: PackIndex,
    keys: Partial<Record<PackDomain, KeyObject>>,
  ) {
    this.handle = handle;
    this.header = header;
    this.index = index;
    this.keys = keys;
    for (const entry of index.entries) {
      this.entries.set(entry.path, entry);
    }
  }

  static async open(
    filePath: string,
    keys: Partial<Record<PackDomain, KeyObject | Buffer>>,
  ): Promise<ProtectedArchive> {
    const keyObjects: Partial<Record<PackDomain, KeyObject>> = {};
    for (const domain of ['index', 'assets', 'host', 'workers', 'runners'] as const) {
      const raw = keys[domain];
      if (!raw) continue;
      if (Buffer.isBuffer(raw)) {
        keyObjects[domain] = createSecretKey(raw);
      } else {
        keyObjects[domain] = raw;
      }
    }
    const indexKey = keyObjects.index;
    if (!indexKey) throw new Error('Protected archive requires an index key.');

    const handle = await fs.open(filePath, 'r');
    try {
      const headerBuf = Buffer.allocUnsafe(CNPK_HEADER_SIZE);
      const headerRead = await handle.read(headerBuf, 0, CNPK_HEADER_SIZE, 0);
      if (headerRead.bytesRead !== CNPK_HEADER_SIZE) {
        throw new Error('Protected archive header could not be read.');
      }
      const header = parsePackHeader(headerBuf);
      const stat = await handle.stat();
      if (header.indexOffset + header.indexCipherLen > stat.size) {
        throw new Error('Protected archive index extends past end of file.');
      }

      const indexBlock = Buffer.allocUnsafe(header.indexCipherLen);
      let readTotal = 0;
      while (readTotal < header.indexCipherLen) {
        const chunk = await handle.read(
          indexBlock,
          readTotal,
          header.indexCipherLen - readTotal,
          header.indexOffset + readTotal,
        );
        if (chunk.bytesRead <= 0) throw new Error('Truncated protected archive index.');
        readTotal += chunk.bytesRead;
      }

      const ciphertext = indexBlock.subarray(0, indexBlock.length - CNPK_TAG_SIZE);
      const tag = indexBlock.subarray(indexBlock.length - CNPK_TAG_SIZE);
      const decipher = createDecipheriv('aes-256-gcm', indexKey, indexNonce(indexKey));
      decipher.setAAD(header.rawHeader);
      decipher.setAuthTag(tag);
      const inflated = inflateRawSync(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
      const parsed = JSON.parse(inflated.toString('utf8')) as PackIndex;
      if (parsed.v !== 1 || !Array.isArray(parsed.entries)) {
        throw new Error('Invalid protected archive index format.');
      }
      return new ProtectedArchive(handle, header, parsed, keyObjects);
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
  }

  get version(): string {
    return this.index.version;
  }

  get nodeVersion(): string {
    return this.index.node_version;
  }

  get platform(): string {
    return this.index.platform;
  }

  get buildId(): string {
    return this.index.build_id;
  }

  get chunkSize(): number {
    return this.header.chunkSize;
  }

  betaPolicy(): BetaPackPolicy | undefined {
    return this.index.beta ? { ...this.index.beta } : undefined;
  }

  has(entryPath: string): boolean {
    try {
      return this.entries.has(normalizePackPath(entryPath));
    } catch {
      return false;
    }
  }

  stat(entryPath: string): PackEntryMeta | undefined {
    try {
      const entry = this.entries.get(normalizePackPath(entryPath));
      return entry ? { ...entry } : undefined;
    } catch {
      return undefined;
    }
  }

  list(prefix = ''): PackEntryMeta[] {
    const clean = prefix ? prefix.replaceAll('\\', '/').replace(/^\/+/, '') : '';
    const out: PackEntryMeta[] = [];
    for (const entry of this.index.entries) {
      if (!clean || entry.path.startsWith(clean)) out.push({ ...entry });
    }
    return out;
  }

  async readRange(entryPath: string, start: number, end: number): Promise<Buffer> {
    if (this.closed) throw new Error('Protected archive is closed.');
    const entry = this.entries.get(normalizePackPath(entryPath));
    if (!entry) throw Object.assign(new Error('Archive entry not found: ' + entryPath), { code: 'ENOENT' });
    if (entry.size === 0) {
      if (start === 0 && end < 0) return Buffer.alloc(0);
      return Buffer.alloc(0);
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= entry.size) {
      throw new RangeError(`Invalid byte range ${start}-${end} for ${entry.path} (${entry.size} bytes)`);
    }
    const domainKey = this.keys[entry.domain];
    if (!domainKey) {
      throw Object.assign(new Error(`Missing key for protected domain: ${entry.domain}`), {
        code: 'EACCES',
      });
    }

    const chunkSize = this.header.chunkSize;
    const storedChunkStride = chunkSize + CNPK_TAG_SIZE;
    const firstChunk = Math.floor(start / chunkSize);
    const lastChunk = Math.floor(end / chunkSize);
    const totalChunks = Math.ceil(entry.size / chunkSize);
    const output = Buffer.allocUnsafe(end - start + 1);
    let writeOffset = 0;

    for (let chunkIndex = firstChunk; chunkIndex <= lastChunk; chunkIndex++) {
      const plainChunkLen =
        chunkIndex === totalChunks - 1 ? entry.size - chunkIndex * chunkSize : chunkSize;
      const storedLen = plainChunkLen + CNPK_TAG_SIZE;
      const filePos = entry.offset + chunkIndex * storedChunkStride;
      const block = Buffer.allocUnsafe(storedLen);
      let readTotal = 0;
      while (readTotal < storedLen) {
        const res = await this.handle.read(block, readTotal, storedLen - readTotal, filePos + readTotal);
        if (res.bytesRead <= 0) {
          throw new Error(`Truncated chunk ${chunkIndex} in ${entry.path}`);
        }
        readTotal += res.bytesRead;
      }

      const ciphertext = block.subarray(0, plainChunkLen);
      const tag = block.subarray(plainChunkLen);
      const decipher = createDecipheriv(
        'aes-256-gcm',
        domainKey,
        chunkNonce(domainKey, entry.id, chunkIndex),
      );
      decipher.setAAD(chunkAad(entry.path, chunkIndex, entry.size));
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

      const chunkStartByte = chunkIndex * chunkSize;
      const sliceStart = Math.max(0, start - chunkStartByte);
      const sliceEnd = Math.min(plain.length, end - chunkStartByte + 1);
      plain.copy(output, writeOffset, sliceStart, sliceEnd);
      writeOffset += sliceEnd - sliceStart;
    }

    return output;
  }

  async readEntry(entryPath: string): Promise<Buffer> {
    const entry = this.entries.get(normalizePackPath(entryPath));
    if (!entry) throw Object.assign(new Error('Archive entry not found: ' + entryPath), { code: 'ENOENT' });
    if (entry.size === 0) return Buffer.alloc(0);
    return this.readRange(entry.path, 0, entry.size - 1);
  }

  async readText(entryPath: string): Promise<string> {
    return (await this.readEntry(entryPath)).toString('utf8');
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.handle.close().catch(() => {});
  }
}
