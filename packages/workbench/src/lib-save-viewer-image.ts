import { t } from './lib-i18n.ts';
import { toast } from './lib-store.ts';

type PickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
};

export function isWebView2() {
  return !!(globalThis as { chrome?: { webview?: unknown } }).chrome?.webview;
}

// Preserve the original bytes. The workbench CSP allows data/blob images in
// <img>, but not in fetch(), so use the embedded bytes or pending File directly.
async function imageStream(url: string, pending?: File) {
  if (url.startsWith('blob:') && pending) return pending.stream();
  const embedded = /^data:image\/[\w.+-]+;base64,/i.exec(url);
  if (embedded) {
    const bytes = Uint8Array.from(atob(url.slice(embedded[0].length)), c => c.charCodeAt(0));
    return new Blob([bytes]).stream();
  }
  const response = await fetch(url, { mode: 'same-origin', redirect: 'error' });
  if (!response.ok || !response.body || !/^(image\/|application\/octet-stream\b)/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error('Image unavailable');
  }
  return response.body;
}

export async function saveViewerImage(url: string, name: string, pending?: File) {
  const host = window as PickerWindow;
  if (!host.showSaveFilePicker) {
    toast(t('当前版本不支持另存为，请更新 WebView2', 'Update WebView2 to use Save As'), 'bad');
    return;
  }
  // The picker needs the original click gesture. Never retry as a silent
  // download, including when the picker is dismissed or denied.
  const leaf = name.split(/[\\/]/).pop() || 'image';
  const suggestedName = leaf.replace(/[<>:"|?*]/g, '_');
  let handle: FileSystemFileHandle;
  try {
    handle = await host.showSaveFilePicker({ suggestedName });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      toast(t('已取消保存', 'Save canceled'));
    } else {
      toast(t('无法打开另存为窗口', 'Could not open Save As'), 'bad');
    }
    return;
  }
  try {
    const stream = await imageStream(url, pending);
    // pipeTo closes the writable on success and aborts it on a read failure.
    await stream.pipeTo(await handle.createWritable());
    toast(t('图片已保存', 'Image saved'), 'ok');
  } catch {
    toast(t('图片保存失败，请重试', 'Could not save the image. Try again.'), 'bad');
  }
}
