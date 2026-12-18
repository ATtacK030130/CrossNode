import * as fs from 'node:fs/promises';
import { createWriteStream, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Host } from '../../p0-host/src/host.ts';
import { hash } from '../../p0-host/src/hash.ts';
import { fail } from '../../contracts/src/index.ts';
import {
  agentImageLimits,
  attachmentTransportLimits,
  audioMediaTypes,
  embeddedBlobMediaTypes,
  isCanonicalBase64,
  MAX_EMBEDDED_BLOB_BYTES,
  MAX_EMBEDDED_CONTEXT_FILE_BYTES,
  MAX_NATIVE_AUDIO_BYTES,
  validateImageInputs,
  validateNativeAudioInputs,
  validateNativeEmbeddedContexts,
  validateNativeImageInputs,
} from '../../agent-host/src/image-input.ts';
import type { AgentAudioInput, AgentEmbeddedContextInput, AgentImageLimits } from '../../agent-host/src/image-input.ts';
export const maxAttachmentBytes = attachmentTransportLimits.fileBytes;
export const maxRpcAttachmentBytes = attachmentTransportLimits.rpcFileBytes;
const MIME_TOKEN_PATTERN = /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/;
const filenameMime: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.pjpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.heic': 'image/heic', '.heif': 'image/heif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.aac': 'audio/aac',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip', '.gz': 'application/gzip', '.tar': 'application/x-tar', '.7z': 'application/x-7z-compressed',
  '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values',
  '.json': 'application/json', '.jsonl': 'application/x-ndjson', '.ndjson': 'application/x-ndjson',
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.cjs': 'text/javascript', '.jsx': 'text/javascript',
  '.ts': 'text/plain', '.mts': 'text/plain', '.cts': 'text/plain', '.tsx': 'text/plain',
  '.py': 'text/plain', '.java': 'text/plain', '.rs': 'text/plain', '.go': 'text/plain',
  '.c': 'text/plain', '.h': 'text/plain', '.cc': 'text/plain', '.cpp': 'text/plain', '.hpp': 'text/plain', '.cs': 'text/plain',
  '.rb': 'text/plain', '.php': 'text/plain', '.swift': 'text/plain', '.kt': 'text/plain', '.kts': 'text/plain', '.scala': 'text/plain', '.lua': 'text/plain',
  '.sh': 'text/plain', '.bash': 'text/plain', '.zsh': 'text/plain', '.ps1': 'text/plain', '.bat': 'text/plain', '.cmd': 'text/plain',
  '.css': 'text/css', '.scss': 'text/plain', '.sass': 'text/plain', '.less': 'text/plain',
  '.html': 'text/html', '.htm': 'text/html', '.xml': 'application/xml', '.vue': 'text/plain', '.svelte': 'text/plain',
  '.sql': 'text/plain', '.graphql': 'text/plain', '.proto': 'text/plain',
  '.yml': 'text/plain', '.yaml': 'text/plain', '.toml': 'text/plain', '.ini': 'text/plain', '.cfg': 'text/plain', '.conf': 'text/plain', '.env': 'text/plain',
  '.log': 'text/plain', '.tex': 'text/plain', '.diff': 'text/plain', '.patch': 'text/plain', '.rtf': 'text/plain',
};
export function sanitizeAttachmentMime(claimed?: string) {
  if (!claimed) return undefined;
  const base = claimed.split(';')[0]?.trim().toLowerCase() ?? '';
  return MIME_TOKEN_PATTERN.test(base) ? base : undefined;
}
export function isUtf8ReadableMime(mime: string) {
  return (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'image/svg+xml' ||
    mime === 'application/javascript' ||
    mime === 'application/typescript' ||
    mime.endsWith('+json') ||
    mime.endsWith('+xml') ||
    mime === 'application/x-ndjson'
  );
}
export function attachmentMetadata(name: string, claimed?: string) {
  const mime = filenameMime[path.extname(name).toLowerCase()] ?? sanitizeAttachmentMime(claimed) ?? 'application/octet-stream';
  return {
    name: path.posix.basename(name.replaceAll('\\', '/')),
    mime_type: mime,
    kind: mime.startsWith('image/') && mime !== 'image/svg+xml' ? 'image' as const : mime.startsWith('video/') ? 'video' as const : 'file' as const,
  };
}
const MAX_VERIFIED_FILE_CACHE_ENTRIES = 512;
const TOOL_IMAGE_ID = /^artifact_tool_[a-zA-Z0-9_-]+$/;
type VerifiedFileFingerprint = {
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  birthtimeNs: bigint;
  ino: bigint;
  dev: bigint;
  header: Buffer;
};
export class Artifacts {
  db: DatabaseSync;
  private verifiedFiles = new Map<string, VerifiedFileFingerprint>();
  private pendingImages = new Map<string, Promise<void>>();
  readonly verifiedFileStats = { hits: 0, misses: 0 };
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,path TEXT NOT NULL,hash TEXT NOT NULL,bytes INTEGER NOT NULL,created_at TEXT NOT NULL)',
    );
    const columns = new Set(db.prepare('PRAGMA table_info(artifacts)').all().map(row => row.name));
    if (!columns.has('metadata_json')) db.exec('ALTER TABLE artifacts ADD COLUMN metadata_json TEXT');
    if (!columns.has('storage_id')) db.exec('ALTER TABLE artifacts ADD COLUMN storage_id TEXT');
    db.exec(`CREATE INDEX IF NOT EXISTS artifacts_tool_images
      ON artifacts(project_id,hash,bytes) WHERE storage_id IS NOT NULL`);
  }
  async register(host: Host, filename: string, checkoutId?: string) {
    let file: Awaited<ReturnType<Host['files']['read']>>;
    let metadataJson: string | null = null;
    if (checkoutId && checkoutId !== 'primary') {
      const ctx = await host.checkouts.resolveContext(undefined, checkoutId);
      file = await ctx.files.read(filename);
      metadataJson = JSON.stringify({
        checkout_id: ctx.checkout_id,
        checkout_generation: ctx.checkout_generation,
      });
    } else {
      file = await host.files.read(filename);
    }
    const id = 'artifact_' + randomUUID(),
      directory = path.join(host.config.state_dir, 'artifacts');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(directory, id), file.content, { mode: 0o600, flag: 'wx' });
    this.db
      .prepare(
        'INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at,metadata_json) VALUES(?,?,?,?,?,?,?)',
      )
      .run(
        id,
        host.config.workspace.id,
        file.path,
        file.hash,
        file.bytes,
        new Date().toISOString(),
        metadataJson,
      );
    return this.get(id, host.config.workspace.id);
  }
  // Only verified tool projections and browser screenshots opt in. Keep separate
  // grants, labels and receipts. A storage ID names immutable bytes directly, so
  // losing a different artifact row cannot strand any surviving references.
  private async storeToolImage(
    host: Host,
    label: string,
    bytes: Buffer,
    metadata: ReturnType<typeof attachmentMetadata>,
  ) {
    const project = host.config.workspace.id;
    const directory = path.join(host.config.state_dir, 'artifacts');
    const digest = hash(bytes);
    const key = JSON.stringify([directory, project, digest, bytes.length, metadata.mime_type]);
    const id = 'artifact_tool_' + randomUUID();
    const previous = this.pendingImages.get(key);
    const write = async () => {
      // Serialize only concurrent captures of the exact same image. If the
      // preceding capture failed, this one can still store its own bytes.
      if (previous) await previous.catch(() => {});
      const record = (storageId: string) => {
        this.db.prepare(`INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at,metadata_json,storage_id)
          VALUES(?,?,?,?,?,?,?,?)`).run(id, project, label, digest, bytes.length,
          new Date().toISOString(), JSON.stringify(metadata), storageId);
      };
      const existing = this.db.prepare(`SELECT id FROM artifacts
        WHERE project_id=? AND hash=? AND bytes=? AND storage_id IS NOT NULL
        ORDER BY rowid DESC LIMIT 1`).get(project, digest, bytes.length);
      if (existing) {
        const verified = await this.openVerifiedFile(host, String(existing.id)).catch(() => undefined);
        if (verified && verified.info.mime_type === metadata.mime_type &&
            verified.info.hash === digest && verified.info.bytes === bytes.length) {
          record(path.basename(verified.filename));
          return;
        }
      }
      // Preserve older references on missing/corrupt bytes and on insert errors.
      // Never unlink a reused file or overwrite the original.
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const filename = path.join(directory, id);
      await fs.writeFile(filename, bytes, { mode: 0o600, flag: 'wx' });
      try {
        record(id);
      } catch (error) {
        await fs.unlink(filename).catch(() => {});
        throw error;
      }
    };
    const pending = write();
    this.pendingImages.set(key, pending);
    try {
      await pending;
    } finally {
      if (this.pendingImages.get(key) === pending) this.pendingImages.delete(key);
    }
    return this.get(id, project);
  }
  async capture(host: Host, label: string, bytes: Buffer) {
    if (bytes.length > 8 * 1024 * 1024) fail('OUTPUT_LIMIT', 'Captured artifact exceeds 8 MiB.');
    if (label.startsWith('browser/')) {
      const metadata = attachmentMetadata(label);
      if (metadata.mime_type === 'image/png' || metadata.mime_type === 'image/jpeg')
        return this.storeToolImage(host, label, bytes, metadata);
    }
    const id = 'artifact_' + randomUUID(),
      directory = path.join(host.config.state_dir, 'artifacts');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(directory, id), bytes, { mode: 0o600, flag: 'wx' });
    this.db
      .prepare('INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at) VALUES(?,?,?,?,?,?)')
      .run(
        id,
        host.config.workspace.id,
        label,
        hash(bytes),
        bytes.length,
        new Date().toISOString(),
      );
    return this.get(id, host.config.workspace.id);
  }
  /** Immutable per-turn snapshot of a local Markdown reply image, deduplicated by content within the project. */
  async captureImageSnapshot(
    host: Pick<Host, 'config'>,
    displayPath: string,
    bytes: Buffer,
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
  ) {
    if (bytes.length <= 0) fail('INVALID_REQUEST', 'Image snapshot cannot be empty.');
    if (bytes.length > 10 * 1024 * 1024) fail('OUTPUT_LIMIT', 'Image snapshot exceeds 10 MiB.');
    const digest = hash(bytes);
    // A Markdown snapshot must not inherit a tool grant ID or browser label.
    const existing = this.db
      .prepare('SELECT id FROM artifacts WHERE project_id=? AND hash=? AND bytes=? AND storage_id IS NULL ORDER BY created_at DESC LIMIT 1')
      .get(host.config.workspace.id, digest, bytes.length);
    if (existing?.id) {
      const existingId = String(existing.id);
      try {
        await this.openVerifiedFile(host, existingId);
        return this.get(existingId, host.config.workspace.id);
      } catch {
        // Stored file missing or corrupted on disk; fall through to write a fresh immutable copy.
      }
    }
    const id = 'artifact_' + randomUUID();
    const directory = path.join(host.config.state_dir, 'artifacts');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const filename = path.join(directory, id);
    await fs.writeFile(filename, bytes, { mode: 0o600, flag: 'wx' });
    const baseName = path.posix.basename(displayPath.replaceAll('\\', '/').replace(/\/+$/, '')) || 'image';
    try {
      this.db
        .prepare('INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at,metadata_json) VALUES(?,?,?,?,?,?,?)')
        .run(
          id,
          host.config.workspace.id,
          'reply-image/' + baseName,
          digest,
          bytes.length,
          new Date().toISOString(),
          JSON.stringify({ name: baseName, mime_type: mimeType, kind: 'image', source: 'reply_image_snapshot' }),
        );
    } catch (error) {
      await fs.unlink(filename).catch(() => {});
      throw error;
    }
    return this.get(id, host.config.workspace.id);
  }
  /** Owner imports an explicit PNG; project file tools do not gain arbitrary binary read access. */
  async importImage(host: Host, label: string, encoded: string) {
    const bytes = Buffer.from(encoded, 'base64');
    validateImageInputs([
      { mime_type: 'image/png', image_base64: encoded, bytes: bytes.length, sha256: hash(bytes) },
    ]);
    const result = await this.capture(host, 'attachment/' + label, bytes);
    this.db.prepare('UPDATE artifacts SET metadata_json=? WHERE id=?').run(JSON.stringify({ name: label, mime_type: 'image/png', kind: 'image' }), result.id);
    return this.get(result.id, host.config.workspace.id);
  }
  /** Owner-only immutable import via base64 JSON RPC. The label never becomes a filesystem path. */
  async importFile(host: Host, name: string, mime: string, encoded: string, source?: 'tool_image') {
    if (encoded.length > Math.ceil(maxRpcAttachmentBytes / 3) * 4 || !isCanonicalBase64(encoded))
      fail('INVALID_REQUEST', 'Attachment must use canonical base64.');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > maxRpcAttachmentBytes) fail('OUTPUT_LIMIT', `An RPC attachment cannot exceed ${Math.round(maxRpcAttachmentBytes / (1024 * 1024))} MiB.`);
    if (!bytes.length) fail('INVALID_REQUEST', 'Attachment cannot be empty.');
    if (source === 'tool_image' && (mime === 'image/png' || mime === 'image/jpeg')) {
      // Returned frames may be transcoded, regardless of the source extension.
      return this.storeToolImage(host, 'attachment/' + name, bytes, {
        ...attachmentMetadata(name), kind: 'image', mime_type: mime,
      });
    }
    const id = 'artifact_' + randomUUID(), directory = path.join(host.config.state_dir, 'artifacts');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const filename = path.join(directory, id);
    await fs.writeFile(filename, bytes, { mode: 0o600, flag: 'wx' });
    try {
      this.db.prepare('INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at,metadata_json) VALUES(?,?,?,?,?,?,?)')
        .run(id, host.config.workspace.id, 'attachment/' + name, hash(bytes), bytes.length, new Date().toISOString(), JSON.stringify(attachmentMetadata(name, mime)));
    } catch (error) { await fs.unlink(filename).catch(() => {}); throw error; }
    return this.get(id, host.config.workspace.id);
  }
  /** Owner-only immutable streaming import for arbitrarily large attachments (up to maxAttachmentBytes). */
  async importStream(
    host: Host,
    name: string,
    mime: string,
    stream: AsyncIterable<Buffer | Uint8Array>,
    options: {
      beforeCommit?: (meta: { hash: string; bytes: number; metadata: ReturnType<typeof attachmentMetadata> }) => ReturnType<Artifacts['get']> | void;
    } = {},
  ) {
    const id = 'artifact_' + randomUUID(), directory = path.join(host.config.state_dir, 'artifacts');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const filename = path.join(directory, id);
    const out = createWriteStream(filename, { mode: 0o600, flags: 'wx' });
    const digest = createHash('sha256');
    let totalBytes = 0;
    let streamError: unknown;
    out.on('error', err => { streamError = err; });
    try {
      for await (const raw of stream) {
        if (streamError) throw streamError;
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (!chunk.length) continue;
        totalBytes += chunk.length;
        if (totalBytes > maxAttachmentBytes)
          fail('OUTPUT_LIMIT', `An attachment cannot exceed ${Math.round(maxAttachmentBytes / (1024 * 1024 * 1024))} GiB.`);
        digest.update(chunk);
        if (!out.write(chunk)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => { out.off('error', onError); resolve(); };
            const onError = (err: Error) => { out.off('drain', onDrain); reject(err); };
            out.once('drain', onDrain);
            out.once('error', onError);
          });
        }
      }
      if (streamError) throw streamError;
      await new Promise<void>((resolve, reject) => {
        out.once('error', reject);
        out.end(() => resolve());
      });
      if (!totalBytes) fail('INVALID_REQUEST', 'Attachment cannot be empty.');
      const sha256 = 'sha256:' + digest.digest('hex');
      const metadata = attachmentMetadata(name, mime);
      const existing = options.beforeCommit?.({ hash: sha256, bytes: totalBytes, metadata });
      if (existing) {
        await fs.unlink(filename).catch(() => {});
        return existing;
      }
      this.db.prepare('INSERT INTO artifacts(id,project_id,path,hash,bytes,created_at,metadata_json) VALUES(?,?,?,?,?,?,?)')
        .run(id, host.config.workspace.id, 'attachment/' + name, sha256, totalBytes, new Date().toISOString(), JSON.stringify(metadata));
      return this.get(id, host.config.workspace.id);
    } catch (error) {
      out.destroy();
      await fs.unlink(filename).catch(() => {});
      throw error;
    }
  }
  /** Internal caller must have checked the session's explicit artifact scope. */
  async readImage(host: Host, id: string, limits: AgentImageLimits = agentImageLimits.claude) {
    const info = this.get(id, host.config.workspace.id);
    if (!info.mime_type || !limits.mediaTypes.includes(info.mime_type))
      fail('UNSUPPORTED_MEDIA_TYPE', `Image format "${info.mime_type ?? 'unknown'}" is not supported by the selected Agent (supported: ${limits.mediaTypes.join(', ')}).`);
    if (info.bytes > limits.maxImageBytes) fail('OUTPUT_LIMIT', 'Session image exceeds the selected Agent image limit.');
    const value = await this.read(host, id, 0, limits.maxImageBytes);
    return validateNativeImageInputs([
      { mime_type: info.mime_type, image_base64: value.content, bytes: info.bytes, sha256: info.hash },
    ], limits)[0];
  }
  /** Internal caller must have checked the session's explicit artifact scope. */
  async readAudio(host: Host, id: string): Promise<AgentAudioInput> {
    const info = this.get(id, host.config.workspace.id);
    if (!info.mime_type || !(audioMediaTypes as readonly string[]).includes(info.mime_type))
      fail('UNSUPPORTED_MEDIA_TYPE', `Audio format "${info.mime_type ?? 'unknown'}" is not supported.`);
    if (info.bytes <= 0 || info.bytes > MAX_NATIVE_AUDIO_BYTES)
      fail('OUTPUT_LIMIT', 'Session audio exceeds the native audio limit.');
    const value = await this.read(host, id, 0, MAX_NATIVE_AUDIO_BYTES);
    return validateNativeAudioInputs([
      { mime_type: info.mime_type as AgentAudioInput['mime_type'], audio_base64: value.content, bytes: info.bytes, sha256: info.hash },
    ])[0];
  }
  /** Reads a UTF-8 text attachment for ACP embeddedContext (never embeds binary blobs). */
  async readEmbeddedText(host: Host, id: string): Promise<AgentEmbeddedContextInput> {
    const info = this.get(id, host.config.workspace.id);
    if (!info.mime_type || !isUtf8ReadableMime(info.mime_type))
      fail('UNSUPPORTED_MEDIA_TYPE', `Attachment "${info.mime_type ?? 'unknown'}" is not an embeddable UTF-8 text resource.`);
    if (info.bytes > MAX_EMBEDDED_CONTEXT_FILE_BYTES)
      fail('OUTPUT_LIMIT', 'Text attachment exceeds the embeddedContext size limit.');
    const { bytes } = await this.readBytes(host, id);
    if (bytes.length > MAX_EMBEDDED_CONTEXT_FILE_BYTES)
      fail('OUTPUT_LIMIT', 'Text attachment exceeds the embeddedContext size limit.');
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      fail('UNSUPPORTED_MEDIA_TYPE', 'Attachment is not valid UTF-8 text.');
    }
    if (text.includes('\0')) fail('UNSUPPORTED_MEDIA_TYPE', 'Attachment contains NUL bytes and cannot be embedded as text.');
    const displayName = info.name ?? info.path.split(/[\\/]/).pop() ?? id;
    const uri = 'crossnode://attachment/' + encodeURIComponent(displayName);
    return validateNativeEmbeddedContexts([
      { uri, mime_type: info.mime_type, text, bytes: bytes.length, sha256: info.hash },
    ])[0];
  }
  /** Reads a Gemini/Antigravity-native PDF or video attachment for ACP embeddedContext resource.blob. */
  async readEmbeddedBlob(host: Host, id: string): Promise<AgentEmbeddedContextInput> {
    const info = this.get(id, host.config.workspace.id);
    if (!info.mime_type || !(embeddedBlobMediaTypes as readonly string[]).includes(info.mime_type))
      fail('UNSUPPORTED_MEDIA_TYPE', `Attachment "${info.mime_type ?? 'unknown'}" is not a supported embedded media blob.`);
    if (info.bytes <= 0 || info.bytes > MAX_EMBEDDED_BLOB_BYTES)
      fail('OUTPUT_LIMIT', 'Media attachment exceeds the 20 MiB native embedded media limit.');
    const value = await this.read(host, id, 0, MAX_EMBEDDED_BLOB_BYTES);
    const displayName = info.name ?? info.path.split(/[\\/]/).pop() ?? id;
    const uri = 'crossnode://attachment/' + encodeURIComponent(displayName);
    return validateNativeEmbeddedContexts([
      {
        uri,
        mime_type: info.mime_type as (typeof embeddedBlobMediaTypes)[number],
        blob_base64: value.content,
        bytes: info.bytes,
        sha256: info.hash,
      },
    ])[0];
  }
  /** Legacy capture compatibility only; callers still require the explicit artifact grant. */
  async readLegacyPng(host: Host, id: string, limits: AgentImageLimits = agentImageLimits.claude) {
    const info = this.get(id, host.config.workspace.id);
    const row = this.db.prepare('SELECT metadata_json FROM artifacts WHERE id=? AND project_id=?')
      .get(id, host.config.workspace.id)!;
    if (row.metadata_json || path.extname(info.path) || info.mime_type !== 'application/octet-stream')
      fail('UNSUPPORTED_MEDIA_TYPE', 'Only extensionless legacy captures can be checked as PNG images.');
    if (!limits.mediaTypes.includes('image/png') || info.bytes > limits.maxImageBytes)
      fail('OUTPUT_LIMIT', 'Legacy PNG exceeds the selected Agent image limit.');
    const { bytes } = await this.readBytes(host, id);
    // Preserve the legacy complete-PNG input contract (including CRC/end checks),
    // rather than treating a PNG signature as evidence of a usable image.
    return validateImageInputs([{ mime_type: 'image/png', image_base64: bytes.toString('base64'),
      bytes: bytes.length, sha256: info.hash }])[0];
  }
  private lookup(id: string, projectId: string) {
    const row = this.db
      .prepare('SELECT * FROM artifacts WHERE id=? AND project_id=?')
      .get(id, projectId);
    if (!row) fail('NOT_FOUND', 'Artifact does not belong to this project.');
    const info = {
      id: String(row.id),
      project_id: String(row.project_id),
      path: String(row.path),
      hash: String(row.hash),
      bytes: Number(row.bytes),
      created_at: String(row.created_at),
      ...(row.metadata_json ? JSON.parse(String(row.metadata_json)) as ReturnType<typeof attachmentMetadata> : attachmentMetadata(String(row.path))),
    };
    return { info, storageId: row.storage_id == null ? null : String(row.storage_id) };
  }
  get(id: string, projectId: string) {
    return this.lookup(id, projectId).info;
  }
  list(projectId: string) {
    return this.db
      .prepare('SELECT id FROM artifacts WHERE project_id=? ORDER BY created_at DESC LIMIT 200')
      .all(projectId)
      .map((r) => this.get(String(r.id), projectId));
  }
  private async documentSourceStat(host: Pick<Host, 'config'>, id: string) {
    const { info, storageId } = this.lookup(id, host.config.workspace.id);
    const artifactsRoot = path.resolve(host.config.state_dir, 'artifacts');
    const filename = path.resolve(artifactsRoot, storageId ?? id);
    if (path.dirname(filename) !== artifactsRoot ||
        (storageId !== null && (!TOOL_IMAGE_ID.test(id) || !TOOL_IMAGE_ID.test(storageId))))
      fail('VERSION_CONFLICT', 'Stored artifact integrity check failed.');
    const stat = await fs.lstat(filename, { bigint: true });
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1n ||
      stat.size !== BigInt(info.bytes) ||
      stat.size > BigInt(maxAttachmentBytes)
    )
      fail('VERSION_CONFLICT', 'Stored artifact integrity check failed.');
    return { info, filename, stat };
  }
  private async verifyFileCached(
    filename: string,
    expectedHash: string,
    expectedBytes: number,
    stat: BigIntStats,
  ): Promise<Buffer> {
    const cacheKey = `${filename}\0${expectedHash}`;
    const cached = this.verifiedFiles.get(cacheKey);
    if (
      cached &&
      cached.size === stat.size &&
      cached.mtimeNs === stat.mtimeNs &&
      cached.ctimeNs === stat.ctimeNs &&
      cached.birthtimeNs === stat.birthtimeNs &&
      cached.ino === stat.ino &&
      cached.dev === stat.dev
    ) {
      this.verifiedFiles.delete(cacheKey);
      this.verifiedFiles.set(cacheKey, cached);
      this.verifiedFileStats.hits += 1;
      return Buffer.from(cached.header);
    }
    if (cached) this.verifiedFiles.delete(cacheKey);
    this.verifiedFileStats.misses += 1;

    const handle = await fs.open(filename, 'r');
    try {
      const fstat = await handle.stat({ bigint: true });
      if (
        !fstat.isFile() ||
        fstat.nlink !== 1n ||
        fstat.size !== BigInt(expectedBytes) ||
        fstat.ino !== stat.ino ||
        fstat.dev !== stat.dev
      ) {
        fail('VERSION_CONFLICT', 'Stored artifact integrity check failed.');
      }
      const headerLength = Math.min(32, expectedBytes);
      const header = Buffer.alloc(headerLength);
      let headerCopied = 0;
      const digest = createHash('sha256');
      const chunk = Buffer.allocUnsafe(64 * 1024);
      let totalRead = 0;
      while (true) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
        if (bytesRead <= 0) break;
        const slice = chunk.subarray(0, bytesRead);
        digest.update(slice);
        if (headerCopied < headerLength) {
          const take = Math.min(headerLength - headerCopied, bytesRead);
          slice.copy(header, headerCopied, 0, take);
          headerCopied += take;
        }
        totalRead += bytesRead;
      }
      if (totalRead !== expectedBytes || 'sha256:' + digest.digest('hex') !== expectedHash) {
        fail('VERSION_CONFLICT', 'Stored artifact integrity check failed.');
      }
      const afterStat = await handle.stat({ bigint: true });
      if (
        afterStat.size === fstat.size &&
        afterStat.mtimeNs === fstat.mtimeNs &&
        afterStat.ctimeNs === fstat.ctimeNs &&
        afterStat.birthtimeNs === fstat.birthtimeNs &&
        afterStat.ino === fstat.ino &&
        afterStat.dev === fstat.dev
      ) {
        if (this.verifiedFiles.size >= MAX_VERIFIED_FILE_CACHE_ENTRIES) {
          const oldest = this.verifiedFiles.keys().next().value;
          if (oldest !== undefined) this.verifiedFiles.delete(oldest);
        }
        this.verifiedFiles.set(cacheKey, {
          size: afterStat.size,
          mtimeNs: afterStat.mtimeNs,
          ctimeNs: afterStat.ctimeNs,
          birthtimeNs: afterStat.birthtimeNs,
          ino: afterStat.ino,
          dev: afterStat.dev,
          header: Buffer.from(header),
        });
      }
      return header;
    } finally {
      await handle.close();
    }
  }
  /** Trusted local document decoder only; callers retain the current artifact grant. */
  async documentSource(host: Host, id: string) {
    const { info, filename } = await this.documentSourceStat(host, id);
    return { info, filename };
  }
  async readBytes(host: Host, id: string) {
    const { info, filename } = await this.documentSource(host, id);
    const bytes = await fs.readFile(filename);
    if (hash(bytes) !== info.hash)
      fail('VERSION_CONFLICT', 'Stored artifact integrity check failed.');
    return { info, bytes };
  }
  /** Verify integrity in O(1) memory and return path + leading bytes for streaming HTTP delivery. */
  async openVerifiedFile(host: Pick<Host, 'config'>, id: string) {
    const { info, filename, stat } = await this.documentSourceStat(host, id);
    const header = await this.verifyFileCached(filename, info.hash, info.bytes, stat);
    return { info, filename, header };
  }
  async read(host: Host, id: string, offset: number, limit: number, encoding: 'base64' | 'utf8' = 'base64') {
    const { info, filename, stat } = await this.documentSourceStat(host, id);
    if (offset > info.bytes) fail('INVALID_REQUEST', 'Attachment offset is outside this file.');
    await this.verifyFileCached(filename, info.hash, info.bytes, stat);
    let end = Math.min(info.bytes, offset + limit);
    const readExtra = encoding === 'utf8' && end < info.bytes ? 1 : 0;
    const rawSlice = Buffer.alloc(Math.max(0, end - offset + readExtra));
    if (rawSlice.length > 0) {
      const handle = await fs.open(filename, 'r');
      try {
        let filled = 0;
        while (filled < rawSlice.length) {
          const { bytesRead } = await handle.read(rawSlice, filled, rawSlice.length - filled, offset + filled);
          if (!bytesRead) break;
          filled += bytesRead;
        }
      } finally {
        await handle.close();
      }
    }
    let content: string;
    if (encoding === 'utf8') {
      const textMime = isUtf8ReadableMime(info.mime_type);
      const unknownMime = info.mime_type === 'application/octet-stream';
      if (!textMime && !unknownMime)
        fail('UNSUPPORTED_MEDIA_TYPE', 'This binary attachment cannot be read as UTF-8 text.');
      while (end < info.bytes && end > offset && (rawSlice[end - offset] & 0xc0) === 0x80) end--;
      if (end === offset && offset < info.bytes) fail('INVALID_REQUEST', 'Text limit is too small for a complete character.');
      const slice = rawSlice.subarray(0, end - offset);
      if (unknownMime && slice.includes(0))
        fail('UNSUPPORTED_MEDIA_TYPE', 'This binary attachment cannot be read as UTF-8 text.');
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(slice); }
      catch { fail('UNSUPPORTED_MEDIA_TYPE', 'Attachment is not valid UTF-8 text; read its original bytes instead.'); }
    } else content = rawSlice.subarray(0, end - offset).toString('base64');
    return {
      ...info,
      encoding,
      offset,
      content,
      next_offset: end < info.bytes ? end : null,
    };
  }
}
