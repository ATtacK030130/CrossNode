import { t as tr } from './lib-i18n.ts';
/** Read only bytes explicitly supplied by the drag/clipboard; never fetch a URL or open a local path. */
type Transfer = Pick<DataTransfer, 'types' | 'items' | 'files' | 'getData'>;
export type AttachmentTransfer = { handled: boolean; files: File[]; error?: string };

export function hasFileTransfer(transfer: Transfer): boolean {
  return Array.from(transfer.types).includes('Files') || transfer.files.length > 0
    || Array.from(transfer.items).some(item => item.kind === 'file');
}

export function acceptsAttachmentDrag(transfer: Transfer): boolean {
  // During dragover, Chromium protects file contents and HTML. Read them only in drop/paste.
  return hasFileTransfer(transfer)
    || Array.from(transfer.types).some(type => type === 'text/html' || type === 'text/uri-list');
}

export function readAttachmentTransfer(transfer: Transfer): AttachmentTransfer {
  const fileItems = Array.from(transfer.items).filter(item => item.kind === 'file');
  for (const item of fileItems) {
    try {
      if (item.webkitGetAsEntry?.()?.isDirectory)
        return { handled: true, files: [], error: tr("请拖入图片或文件，暂不支持整个文件夹。", "Drop images or files. Folders are not supported yet.") };
    } catch { /* Some applications provide file bytes without a filesystem entry. */ }
  }
  // FileList is authoritative when present. Reading both representations adds each image twice.
  let files = Array.from(transfer.files);
  if (!files.length && fileItems.length) {
    try {
      const values = fileItems.map(item => item.getAsFile());
      if (values.some(file => !file))
        return { handled: true, files: [], error: tr("来源应用没有提供可读取的图片文件，请复制图片后粘贴，或先保存再拖入。", "The source app did not provide a readable image. Copy and paste the image, or save it before dragging.") };
      files = [...new Set(values as File[])];
    } catch {
      return { handled: true, files: [], error: tr("无法读取拖入的文件，请复制后粘贴，或先保存再添加。", "Cannot read the dropped file. Copy and paste it, or save it before adding.") };
    }
  }
  if (files.length) return { handled: true, files };
  if (hasFileTransfer(transfer))
    return { handled: true, files: [], error: tr("没有读到文件内容，请复制图片后粘贴，或先保存再拖入。", "No file content was received. Copy and paste the image, or save it before dragging.") };
  const html = transfer.getData('text/html');
  const uri = transfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#')) ?? '';
  if (/<img(?:\s|\/?>)/i.test(html) || /^(?:file:|data:image\/)/i.test(uri)
    || /\.(?:png|jpe?g|webp|gif|bmp|avif)(?:[?#]|$)/i.test(uri))
    return { handled: true, files: [], error: tr("拖入的是图片链接，未包含图片文件。请复制图片后粘贴，或先保存再拖入。", "This is an image link, not an image file. Copy and paste the image, or save it before dragging.") };
  return { handled: false, files: [] };
}
