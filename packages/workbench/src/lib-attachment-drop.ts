import { t as tr } from './lib-i18n.ts';
import type { DroppedDirectory } from './lib-directory-refs.ts';
/** Read only bytes explicitly supplied by the drag/clipboard; never fetch a URL or open a local path. */
type Transfer = Pick<DataTransfer, 'types' | 'items' | 'files' | 'getData'>;
export type AttachmentTransfer = { handled: boolean; files: File[]; directories?: DroppedDirectory[]; error?: string };
type DirectoryItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };

/** A conversation or pane being dragged into the split view, never something to attach. */
export function isSplitDragTransfer(transfer: Pick<DataTransfer, 'types'> | null | undefined): boolean {
  const types = Array.from(transfer?.types ?? []);
  return types.includes('application/x-crossnode-conversation') || types.includes('application/x-crossnode-split-pane');
}

export function hasFileTransfer(transfer: Transfer): boolean {
  return Array.from(transfer.types).includes('Files') || transfer.files.length > 0
    || Array.from(transfer.items).some(item => item.kind === 'file');
}

export function acceptsAttachmentDrag(transfer: Transfer): boolean {
  // During dragover, Chromium protects file contents and HTML. Read them only in drop/paste.
  return hasFileTransfer(transfer)
    || Array.from(transfer.types).some(type => type === 'text/html' || type === 'text/uri-list');
}

/**
 * With `directories: true` dropped folders are captured (synchronously, while the DataTransfer is
 * still readable) as references for the caller to resolve to paths; files beside them still upload.
 * Without it a folder is refused as before.
 */
export function readAttachmentTransfer(transfer: Transfer, options?: { directories?: boolean }): AttachmentTransfer {
  const fileItems = Array.from(transfer.items).filter(item => item.kind === 'file');
  const directoryItems: DataTransferItem[] = [];
  for (const item of fileItems) {
    try {
      const entry = item.webkitGetAsEntry?.();
      if (entry?.isDirectory) {
        if (!options?.directories)
          return { handled: true, files: [], error: tr("请拖入图片或文件，暂不支持整个文件夹。", "Drop images or files. Folders are not supported yet.") };
        directoryItems.push(item);
      }
    } catch { /* Some applications provide file bytes without a filesystem entry. */ }
  }
  if (directoryItems.length) {
    const directories: DroppedDirectory[] = directoryItems.map(item => {
      let file: File | null = null;
      let handle: Promise<FileSystemHandle | null> | null = null;
      try { file = item.getAsFile(); } catch { /* not every source offers one */ }
      try { handle = (item as DirectoryItem).getAsFileSystemHandle?.() ?? null; } catch { /* idem */ }
      let name = file?.name ?? '';
      try { name = item.webkitGetAsEntry?.()?.name || name; } catch { /* keep the file name */ }
      return { name, file, handle };
    });
    // FileList also lists each folder as a pseudo-file, so take the plain files from their items.
    const files: File[] = [];
    for (const item of fileItems) {
      if (directoryItems.includes(item)) continue;
      try { const value = item.getAsFile(); if (value && !files.includes(value)) files.push(value); } catch { /* skip */ }
    }
    return { handled: true, files, directories };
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
