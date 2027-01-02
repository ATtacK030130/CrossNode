import { buildStaticPreviewFragment } from '../shared/sanitizer.mjs';
import { escapeXml } from '../shared/mermaid-offline.mjs';
import { imageError } from '../shared/image-errors.mjs';

// The capability carries this opaque identity in process. It cannot be supplied
// by an RPC, persisted in a ledger or reconstructed from a string in Markdown.
const manifests = new WeakMap();
export function trustedImageTags(html, type, identity) {
  const record = type === 'markdown' && manifests.get(identity);
  return record && record.html === html ? record.tags : undefined;
}

const BUDGET = 3 * 1024 * 1024;
const slot = (index, block) => '\0slot:' + index + (block ? 'b' : 'i') + '\0';
const notice = text => '<span class="cn-md-error">' + escapeXml(text) + '</span>';

async function thumbnail(service, path, thumbnailSide) {
  const errors = [];
  try {
    const [image] = await service.preview([path], { errors, thumbnailSide });
    if (!image) return { error: imageError(errors[0]) };
    const { dataUrl, width, height } = image;
    if (typeof dataUrl !== 'string' || !/^data:image\/webp;base64,UklGR[A-Za-z0-9+/]+=*$/.test(dataUrl) ||
        ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= thumbnailSide)) {
      return { error: imageError('format') };
    }
    return { dataUrl, width, height };
  } catch {
    return { error: imageError('unavailable') };
  }
}

// One decoded resource per path and requested size. Charge each occurrence
// because each copy of its ASCII data URL consumes space in the response.
async function plan(attachments, service, side, budget) {
  const resources = new Map();
  const positions = [];
  let used = 0;
  for (const { path } of attachments) {
    if (!resources.has(path)) resources.set(path, await thumbnail(service, path, side));
    const item = resources.get(path);
    used += item.dataUrl?.length ?? 0;
    if (used > budget) break;
    positions.push(item);
  }
  return positions;
}

export async function buildHostPreview(options, getService, panel = false) {
  if (options.type !== 'markdown') return buildStaticPreviewFragment(options);
  const doc = buildStaticPreviewFragment({ ...options, imageSlot: slot });
  const { attachments } = doc;
  if (!attachments.length) return doc;
  const service = getService();
  let positions = await plan(attachments, service, panel ? 960 : 480, BUDGET);
  if (panel && positions.length < attachments.length) positions = await plan(attachments, service, 480, BUDGET);
  if (positions.length < attachments.length) positions = await plan(attachments, service, 320, BUDGET);
  const deferred = attachments.length - positions.length;
  const tags = [];
  const html = doc.html.replace(/\0slot:(\d+)[bi]\0/g, (_, id) => {
    const index = Number(id);
    const item = attachments[index];
    if (!item) return notice('缺少图片引用');
    const image = positions[index];
    if (!image) return notice('图 ' + (index + 1) + (panel ? ' · 请在上方图库查看' : ' · 请在下方图库查看'));
    if (image.error) return notice(image.error);
    // A visible caption already labels this picture. Avoid reading it twice.
    const alt = item.caption ? '' : '图片 ' + (index + 1);
    const tag = '<img src="' + image.dataUrl + '" width="' + image.width +
      '" height="' + image.height + '" alt="' + escapeXml(alt) + '">';
    tags.push(tag);
    return tag;
  });
  const imageManifest = Object.freeze({});
  manifests.set(imageManifest, { html, tags: Object.freeze(tags) });
  return { ...doc, html, imageManifest, deferred };
}
