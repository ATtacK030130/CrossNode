import { t as tr } from './lib-i18n.ts';
export const DEFAULT_IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const BROWSER_CONVERTIBLE_IMAGE_TYPES = ['image/bmp', 'image/avif', 'image/x-icon', 'image/vnd.microsoft.icon'] as const;
const MIME_TOKEN_PATTERN = /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/;
const IMAGE_EXTENSION_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  pjpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
};
export type AttachmentLimits = {
  count: number | null;
  imageCount: number | null;
  fileBytes: number | null;
  totalBytes: number | null;
  imageBytes: number | null;
  imageTotalBytes?: number | null;
  mediaTypes?: readonly string[] | null;
};
export type AttachmentCapabilities = {
  agent?: {
    maxImages?: number | null;
    maxImageBytes?: number;
    maxMessageImageBytes?: number;
    mediaTypes?: readonly string[];
  };
  transport?: {
    count?: number;
    fileBytes?: number;
    totalBytes?: number;
    imageTotalBytes?: number;
  };
};
export const ATTACHMENT_LIMITS: AttachmentLimits = {
  count: 1500,
  imageCount: null,
  fileBytes: 2 * 1024 * 1024 * 1024,
  totalBytes: 4 * 1024 * 1024 * 1024,
  imageBytes: 128 * 1024 * 1024,
  imageTotalBytes: 256 * 1024 * 1024,
  mediaTypes: DEFAULT_IMAGE_MEDIA_TYPES,
};
export function attachmentLimitsForProvider(
  provider?: string,
  overrides?: Partial<AttachmentLimits>,
  capabilities?: AttachmentCapabilities | null,
): AttachmentLimits {
  void provider;
  const capabilityMediaTypes = capabilities?.agent?.mediaTypes?.length ? capabilities.agent.mediaTypes : undefined;
  const mediaTypes = overrides?.mediaTypes !== undefined ? overrides.mediaTypes : (capabilityMediaTypes ?? ATTACHMENT_LIMITS.mediaTypes);
  const imageTotalBytes =
    overrides?.imageTotalBytes !== undefined
      ? overrides.imageTotalBytes
      : capabilities?.agent?.maxMessageImageBytes !== undefined
        ? Math.min(capabilities.agent.maxMessageImageBytes, capabilities.transport?.imageTotalBytes ?? ATTACHMENT_LIMITS.imageTotalBytes!)
        : ATTACHMENT_LIMITS.imageTotalBytes;
  return {
    ...ATTACHMENT_LIMITS,
    ...overrides,
    imageTotalBytes,
    mediaTypes,
  };
}
export type ChatAttachment = {
  artifact_id: string;
  name?: string;
  path?: string;
  kind?: 'image' | 'video' | 'file';
  mime_type?: string;
  bytes?: number;
};
export const attachmentUrl = (project: string, id: string) =>
  '/api/v1/attachments/' + encodeURIComponent(id) + '?project_id=' + encodeURIComponent(project);
export const attachmentUploadUrl = (project: string, name: string, mimeType: string, requestId: string) =>
  '/api/v1/attachments/upload?project_id=' + encodeURIComponent(project) +
  '&name=' + encodeURIComponent(name) +
  '&mime_type=' + encodeURIComponent(mimeType) +
  '&request_id=' + encodeURIComponent(requestId);
export function attachmentSize(bytes = 0) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  return (bytes / 1024 / 1024 / 1024).toFixed(1) + ' GB';
}
export function sanitizeMimeType(type?: string) {
  const base = (type ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return MIME_TOKEN_PATTERN.test(base) ? base : 'application/octet-stream';
}
export function normalizeAttachmentName(name: string, maxLength = 255) {
  const cleaned = name.replace(/[\\/\x00-\x1f\x7f]+/g, '_').trim() || 'attachment';
  if (cleaned.length <= maxLength) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  if (dot > 0 && dot < cleaned.length - 1 && cleaned.length - dot <= 32) {
    const ext = cleaned.slice(dot);
    return cleaned.slice(0, Math.max(1, maxLength - ext.length)) + ext;
  }
  return cleaned.slice(0, maxLength);
}
export function inferImageMimeType(file: { type: string; name?: string }): string | null {
  const ext = (file.name ?? '').split('.').pop()?.toLowerCase() ?? '';
  const hasExt = Boolean(file.name && file.name.includes('.') && ext);
  if (hasExt && ext === 'svg') return null;
  if (hasExt && IMAGE_EXTENSION_MIME[ext]) return IMAGE_EXTENSION_MIME[ext];
  const type = sanitizeMimeType(file.type);
  if (type === 'image/svg+xml') return null;
  if (type.startsWith('image/')) return type;
  return null;
}
export function isImageAttachment(file: { type: string; name?: string }) {
  return inferImageMimeType(file) !== null;
}
export function canAutoConvertImage(file: { type: string; name?: string }, mediaTypes?: readonly string[] | null) {
  if (!mediaTypes || !mediaTypes.length) return false;
  const mime = inferImageMimeType(file);
  if (!mime || mediaTypes.includes(mime)) return false;
  return mediaTypes.includes('image/png') && (BROWSER_CONVERTIBLE_IMAGE_TYPES as readonly string[]).includes(mime);
}
function formatMediaTypeLabel(mime: string) {
  switch (mime) {
    case 'image/png': return 'PNG';
    case 'image/jpeg': return 'JPEG';
    case 'image/webp': return 'WebP';
    case 'image/gif': return 'GIF';
    case 'image/bmp': return 'BMP';
    case 'image/avif': return 'AVIF';
    case 'image/tiff': return 'TIFF';
    case 'image/heic': return 'HEIC';
    case 'image/heif': return 'HEIF';
    case 'image/x-icon':
    case 'image/vnd.microsoft.icon': return 'ICO';
    default: return mime.replace(/^image\//, '').toUpperCase();
  }
}
export function validateAttachmentSelection(existing: readonly (Pick<File, 'type' | 'size'> & { name?: string })[], added: readonly (Pick<File, 'type' | 'size'> & { name?: string })[], limits: AttachmentLimits = ATTACHMENT_LIMITS) {
  const all = [...existing, ...added];
  if (added.some(file => file.size === 0)) return tr("不能添加空文件。", "Cannot attach an empty file.");
  if (limits.count !== null && all.length > limits.count) return tr("每条消息最多 ", "Each message supports up to ") + limits.count + tr(" 个附件。", " attachments.");
  if (limits.fileBytes !== null && all.some(file => file.size > limits.fileBytes!)) return tr("单个附件不能超过 ", "Each attachment must be smaller than ") + attachmentSize(limits.fileBytes) + '。';
  if (limits.totalBytes !== null && all.reduce((sum, file) => sum + file.size, 0) > limits.totalBytes) return tr("附件合计不能超过 ", "Total attachments must be smaller than ") + attachmentSize(limits.totalBytes) + '。';
  if (limits.mediaTypes && limits.mediaTypes.length > 0) {
    for (const file of added) {
      const mime = inferImageMimeType(file);
      if (!mime) continue;
      if (!limits.mediaTypes.includes(mime) && !canAutoConvertImage(file, limits.mediaTypes)) {
        const supported = limits.mediaTypes.map(formatMediaTypeLabel).join(' / ');
        return tr(
          `当前 Agent 不支持 ${formatMediaTypeLabel(mime)} 格式图片（支持：${supported}）。`,
          `This Agent does not support ${formatMediaTypeLabel(mime)} images (supported: ${supported}).`,
        );
      }
    }
  }
  const images = all.filter(isImageAttachment);
  if (limits.imageBytes !== null && images.some(file => file.size > limits.imageBytes!)) return tr("单张图片不能超过 ", "Each image must be smaller than ") + attachmentSize(limits.imageBytes) + '。';
  if (limits.imageTotalBytes !== undefined && limits.imageTotalBytes !== null && images.reduce((sum, file) => sum + file.size, 0) > limits.imageTotalBytes)
    return tr("单条消息图片合计不能超过 ", "Total images per message must be smaller than ") + attachmentSize(limits.imageTotalBytes) + '。';
  if (limits.imageCount !== null && images.length > limits.imageCount) return tr("每条消息最多 ", "Each message supports up to ") + limits.imageCount + tr(" 张图片。", " images.");
  return null;
}
export async function fileBase64(file: Blob, signal?: AbortSignal) {
  // FileReader performs the binary-to-base64 conversion off the synchronous
  // JS path in WebView2. This avoids creating a second 20 MiB binary string
  // before btoa() and keeps typing/scrolling responsive during uploads.
  if (typeof FileReader !== 'undefined') {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      const abort = () => reader.abort();
      const cleanup = () => signal?.removeEventListener('abort', abort);
      reader.onerror = () => { cleanup(); reject(reader.error ?? new Error(tr("无法读取附件。", "Cannot read the attachment."))); };
      reader.onabort = () => { cleanup(); reject(new Error(tr("附件读取已取消。", "Attachment reading cancelled."))); };
      reader.onload = () => { cleanup(); resolve(String(reader.result ?? '')); };
      if (signal?.aborted) return reject(new Error(tr("附件读取已取消。", "Attachment reading cancelled.")));
      signal?.addEventListener('abort', abort, { once: true });
      reader.readAsDataURL(file);
    });
    const comma = dataUrl.indexOf(',');
    if (comma >= 0) return dataUrl.slice(comma + 1);
    return dataUrl;
  }
  const data = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < data.length; offset += 32768) {
    if (signal?.aborted) throw new Error(tr("附件读取已取消。", "Attachment reading cancelled."));
    binary += String.fromCharCode(...data.subarray(offset, offset + 32768));
    if ((offset / 32768) % 8 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return btoa(binary);
}
/** Decode locally and bound native-image input; no third-party image service. */
export async function imageAsPng(file: File, imageBytes: number | null = ATTACHMENT_LIMITS.imageBytes): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const value = new Image(); value.onload = () => resolve(value);
      value.onerror = () => reject(new Error(tr("无法读取这张图片，请改用 PNG、JPEG 或 WebP。", "Cannot read this image. Use PNG, JPEG, or WebP.")));
      value.src = url;
    });
    const canvas = document.createElement('canvas');
    if (image.naturalWidth * image.naturalHeight > 64 * 1024 * 1024) throw new Error(tr("图片像素过大，请先缩小后添加。", "Image dimensions are too large. Resize it before adding."));
    const context = canvas.getContext('2d');
    if (!context || !image.naturalWidth || !image.naturalHeight) throw new Error(tr("无法处理图片。", "Cannot process the image."));
    let scale = 1;
    for (let attempt = 0; attempt < 10; attempt++) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(tr("图片转换失败。", "Image conversion failed."))), 'image/png'));
      if (imageBytes === null || png.size <= imageBytes) return png;
      scale *= 0.72;
    }
    throw new Error(tr("图片压缩后仍过大，请选择较小的图片。", "The compressed image is still too large. Choose a smaller image."));
  } finally { URL.revokeObjectURL(url); }
}
