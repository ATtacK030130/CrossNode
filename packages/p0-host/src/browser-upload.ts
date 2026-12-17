import path from 'node:path';
import { lstat } from 'node:fs/promises';
import { attachmentTransportLimits } from '../../agent-host/src/image-input.ts';
import { fail } from '../../contracts/src/index.ts';
import { inside, Files } from './files.ts';
import type { BrowserUploadPreviewFile } from './store.ts';

export const SECRET_UPLOAD_BASENAME_RE = /^(?:\.env.*|\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa|dsa))$|\.(?:pem|key|p12|pfx)$/i;

export const uploadMimeTypes: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', svg: 'image/svg+xml', heic: 'image/heic', pdf: 'application/pdf',
  md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', json: 'application/json',
  ts: 'text/plain', tsx: 'text/plain', mts: 'text/plain', cts: 'text/plain',
  js: 'text/plain', jsx: 'text/plain', mjs: 'text/plain', cjs: 'text/plain',
  py: 'text/plain', rs: 'text/plain', go: 'text/plain', java: 'text/plain',
  css: 'text/css', html: 'text/html', xml: 'application/xml',
  yaml: 'text/plain', yml: 'text/plain', toml: 'text/plain', sh: 'text/plain', sql: 'text/plain',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg',
  wav: 'audio/wav', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function inferUploadMimeType(filePath: string): string {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return Object.hasOwn(uploadMimeTypes, ext) ? uploadMimeTypes[ext] : 'application/octet-stream';
}

export async function inspectUploadFile(files: Files, raw: string, protectedDirs: string[] = [],
  externalAccess?: 'preview' | ReadonlySet<string>): Promise<BrowserUploadPreviewFile> {
  const absolute = path.resolve(files.root, raw);
  const external = !inside(files.root, absolute);
  const check = (file: string) => {
    if (SECRET_UPLOAD_BASENAME_RE.test(path.basename(file.replaceAll('\\', '/')).replace(/[ .]+$/, '')) ||
        protectedDirs.some(dir => inside(dir, file)))
      fail('SCOPE_DENIED', 'Credential files and protected state cannot be uploaded.');
  };
  check(absolute);
  if (external && !externalAccess) fail('SCOPE_DENIED', 'External upload requires explicit approval.');
  const filename = await (external
    ? files.resolveExternalForMutation(raw, false, { protectedDirs })
    : files.resolve(path.isAbsolute(raw) ? path.relative(files.root, raw) : raw)
  );
  if (external && path.relative(absolute, filename) !== '')
    fail('SCOPE_DENIED', 'Linked upload paths are not supported.');
  check(filename);
  if (external && externalAccess !== 'preview' && !externalAccess?.has(filename))
    fail('SCOPE_DENIED', 'The external file does not match the approved upload.');
  const stats = await lstat(filename);
  if (!stats.isFile() || stats.nlink !== 1) fail('INVALID_REQUEST', 'Uploads require regular files.');
  if (stats.size > attachmentTransportLimits.fileBytes) fail('OUTPUT_LIMIT', 'File exceeds the attachment size limit.');
  return { path: filename, name: path.basename(filename), bytes: stats.size, mime_type: inferUploadMimeType(filename), external };
}

export interface UploadContext {
  files?: Files;
  uploadRoot?: string;
  approvedUploadPaths?: ReadonlySet<string>;
  approvedUploadSizes?: ReadonlyMap<string, number>;
  protectedDirs?: string[];
}

export async function resolveUploadPaths(ctx: UploadContext, paths: string[] = []): Promise<string[]> {
  if (!paths.length) return [];
  const files = ctx.files ?? (ctx.uploadRoot && await Files.open(ctx.uploadRoot));
  if (!files) fail('SCOPE_DENIED', 'Uploads require a workspace.');
  return Promise.all(paths.map(async raw => {
    const file = await inspectUploadFile(files, raw, ctx.protectedDirs, ctx.approvedUploadPaths);
    if (ctx.approvedUploadSizes && ctx.approvedUploadSizes.get(file.path) !== file.bytes)
      fail('SCOPE_DENIED', 'Upload files changed since review. Request a new upload.');
    return file.path;
  }));
}
