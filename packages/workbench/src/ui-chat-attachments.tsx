import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { client, toApiError } from './lib-api.ts';
import { readChatDraft, writeChatDraft } from './lib-chat-storage.ts';
import { toast } from './lib-store.ts';
import { attachmentSize, attachmentUploadUrl, attachmentUrl, canAutoConvertImage, fileBase64, imageAsPng, isImageAttachment, normalizeAttachmentName, sanitizeMimeType, validateAttachmentSelection, type AttachmentLimits, type ChatAttachment } from './lib-chat-attachments.ts';
import { useMenu } from './ui-file-refs.tsx';
import { Icon } from './ui-icons.tsx';
import { copyImageToClipboard, StepImageViewer } from './ui-step-image-viewer.tsx';
import { directoryBaseName, directoryKey, isAbsoluteDirectoryPath, MAX_DIRECTORY_REFS } from './lib-directory-refs.ts';
import './styles-chat-attachments.css';

/** `directory` items are folder references: never uploaded, always ready, sent as their path. */
type Item = { key: string; requestId: string; file: File; preview?: string; state: 'queued' | 'uploading' | 'ready' | 'failed'; artifact?: ChatAttachment; directory?: string; error?: string };
type UploadedArtifact = { id: string; name?: string; path: string; bytes: number; mime_type?: string; kind?: ChatAttachment['kind'] };
type SavedAttachment = { key: string; artifact: ChatAttachment; name: string; mime_type?: string } | { key: string; directory: string; name: string };
const directoryItem = (key: string, directory: string): Item =>
  ({ key, requestId: key, file: new File([], directoryBaseName(directory), { type: 'inode/directory' }), state: 'ready', directory });
const MAX_UPLOADS_IN_FLIGHT = 2;
const STREAM_UPLOAD_THRESHOLD_BYTES = 16 * 1024 * 1024;
const IMAGE_NAME = /\.(png|jpe?g|jfif|pjpeg|gif|webp|bmp|avif|ico)$/i;
const drafts = new Map<string, AttachmentDraft>();

async function uploadAttachmentStream(projectId: string, file: File, name: string, mimeType: string, requestId: string, signal: AbortSignal): Promise<UploadedArtifact> {
  const response = await fetch(attachmentUploadUrl(projectId, name, mimeType, requestId), {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'X-Crossnode-Control': '1',
      'X-Crossnode-Request-Id': requestId,
      'Content-Type': mimeType,
    },
    body: file,
    signal,
  });
  let body: { ok?: boolean; data?: UploadedArtifact; error?: { code?: string; message?: string } } | null = null;
  try { body = await response.json(); } catch {}
  if (!response.ok || !body?.ok || !body.data) {
    throw {
      code: body?.error?.code ?? (response.status === 401 ? 'AUTH_REQUIRED' : response.status === 403 ? 'SCOPE_DENIED' : 'HTTP_ERROR'),
      message: body?.error?.message ?? 'The server did not return a successful upload response.',
    };
  }
  return body.data;
}

/** Keeps pending File objects and uploads in memory across conversation switches. */
class AttachmentDraft {
  readonly projectId: string;
  readonly storageKey: string | null;
  limits?: AttachmentLimits;
  items: Item[];
  error = '';
  private errorTimer?: ReturnType<typeof setTimeout>;
  listeners = new Set<() => void>();
  queue: string[] = [];
  running = new Map<string, AbortController>();
  constructor(projectId: string, storageKey: string | null) {
    this.projectId = projectId;
    this.storageKey = storageKey;
    this.items = this.restore();
  }
  private restore(): Item[] {
    if (!this.storageKey) return [];
    try {
      const parsed: unknown = JSON.parse(readChatDraft(this.storageKey) ?? '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((item: SavedAttachment) => {
        if (item && typeof item.key === 'string' && 'directory' in item)
          return typeof item.directory === 'string' && isAbsoluteDirectoryPath(item.directory) ? [directoryItem(item.key, item.directory)] : [];
        if (!item || typeof item.key !== 'string' || !('artifact' in item) || !item.artifact || typeof item.artifact.artifact_id !== 'string') return [];
        const name = item.name || item.artifact.name || item.artifact.path?.split('/').pop() || 'attachment';
        const mime = item.mime_type || item.artifact.mime_type || (IMAGE_NAME.test(name) ? 'image/' + (name.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg')) : 'application/octet-stream');
        return [{key:item.key,requestId:item.key,file:new File([], name, {type:mime}),state:'ready' as const,artifact:item.artifact,
          ...(item.artifact.kind === 'image' || (mime.startsWith('image/') && mime !== 'image/svg+xml') ? {preview:attachmentUrl(this.projectId,item.artifact.artifact_id)} : {})}];
      });
    } catch { return []; }
  }
  flushPersist() {
    if (this.storageKey) {
      const saved: SavedAttachment[] = this.items.flatMap((item): SavedAttachment[] => item.directory
        ? [{key:item.key,directory:item.directory,name:item.file.name}]
        : item.artifact ? [{key:item.key,artifact:item.artifact,name:item.file.name,mime_type:item.file.type || item.artifact.mime_type}] : []);
      writeChatDraft(this.storageKey, saved.length ? JSON.stringify(saved) : null);
    }
  }
  changed(persist = true) {
    if (persist) this.flushPersist();
    for (const listener of this.listeners) listener();
  }
  private patch(key: string, patch: Partial<Item>) {
    if (!this.items.some(item => item.key === key)) return;
    this.items = this.items.map(item => item.key === key ? {...item,...patch} : item);
    this.changed();
  }
  private async upload(item: Item, controller: AbortController) {
    this.patch(item.key, {state:'uploading',error:undefined});
    try {
      let uploadFile = item.file;
      if (canAutoConvertImage(uploadFile, this.limits?.mediaTypes)) {
        const pngBlob = await imageAsPng(uploadFile, this.limits?.imageBytes ?? null);
        const baseName = uploadFile.name.replace(/\.[^.]+$/, '') || 'image';
        uploadFile = new File([pngBlob], baseName + '.png', { type: 'image/png' });
      }
      const safeName = normalizeAttachmentName(uploadFile.name);
      const safeMime = sanitizeMimeType(uploadFile.type);
      const result = uploadFile.size > STREAM_UPLOAD_THRESHOLD_BYTES
        ? await uploadAttachmentStream(this.projectId, uploadFile, safeName, safeMime, item.requestId, controller.signal)
        : await client.call(
            'artifacts.import_file' as never,
            { project_id: this.projectId, name: safeName, mime_type: safeMime, data_base64: await fileBase64(uploadFile, controller.signal) } as never,
            { requestId: item.requestId, signal: controller.signal },
          ) as unknown as UploadedArtifact;
      const artifact: ChatAttachment = {
        artifact_id: result.id,
        name: result.name ?? safeName,
        path: result.path,
        bytes: result.bytes,
        mime_type: result.mime_type ?? safeMime,
        kind: result.kind ?? (isImageAttachment(uploadFile) ? 'image' : safeMime.startsWith('video/') ? 'video' : 'file'),
      };
      if (item.preview?.startsWith('blob:')) URL.revokeObjectURL(item.preview);
      this.patch(item.key,{state:'ready',artifact,file:new File([],artifact.name ?? safeName,{type:artifact.mime_type || 'application/octet-stream'}),preview:artifact.kind==='image' ? attachmentUrl(this.projectId,artifact.artifact_id) : undefined});
    } catch (failure) {
      if (!controller.signal.aborted) { const problem=toApiError(failure); this.patch(item.key,{state:'failed',error:problem.code + ' · ' + problem.message}); }
    } finally {
      if (this.running.get(item.key) === controller) this.running.delete(item.key);
      this.drain();
    }
  }
  drain() {
    while (this.running.size < MAX_UPLOADS_IN_FLIGHT && this.queue.length) {
      const key = this.queue.shift()!;
      const item = this.items.find(value => value.key === key);
      if (!item || this.running.has(key) || item.artifact) continue;
      const controller = new AbortController();
      this.running.set(key, controller);
      void this.upload(item, controller);
    }
  }
  reportError(value: string) {
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.error = value;
    this.errorTimer = value ? setTimeout(() => this.reportError(''), 6000) : undefined;
    for (const listener of this.listeners) listener();
  }
  add(files: File[], limits?: AttachmentLimits) {
    if (limits) this.limits = limits;
    if (!files.length) return;
    const problem = validateAttachmentSelection(this.items.map(item=>({name:item.file.name,type:item.file.type,size:item.artifact?.bytes ?? item.file.size})),files,limits ?? this.limits);
    if (problem) { this.reportError(problem); return; }
    this.reportError('');
    const created: Item[] = files.map(file=>({key:crypto.randomUUID(),requestId:crypto.randomUUID(),file,state:'queued',...(isImageAttachment(file)?{preview:URL.createObjectURL(file)}:{})}));
    this.items=[...this.items,...created];
    this.queue.push(...created.map(item=>item.key));
    this.changed(); this.drain();
  }
  /** Adds folder references by absolute path, skipping duplicates; returns how many were added. */
  addDirectories(paths: readonly string[]): number {
    const existing = new Set(this.items.flatMap(item => item.directory ? [directoryKey(item.directory)] : []));
    const fresh: Item[] = [];
    for (const value of paths) {
      if (!isAbsoluteDirectoryPath(value)) continue;
      const key = directoryKey(value);
      if (existing.has(key)) continue;
      existing.add(key);
      fresh.push(directoryItem(crypto.randomUUID(), value));
    }
    const room = MAX_DIRECTORY_REFS - this.items.filter(item => item.directory).length;
    if (fresh.length > room) this.reportError(tr(`每条消息最多引用 ${MAX_DIRECTORY_REFS} 个文件夹。`, `Each message can reference up to ${MAX_DIRECTORY_REFS} folders.`));
    const added = fresh.slice(0, Math.max(0, room));
    if (!added.length) return 0;
    if (fresh.length <= room) this.reportError('');
    this.items = [...this.items, ...added];
    this.changed();
    return added.length;
  }
  /** Puts folder references back ahead of anything added since, e.g. after a failed send. */
  restoreDirectories(paths: readonly string[]) {
    const existing = new Set(this.items.flatMap(item => item.directory ? [directoryKey(item.directory)] : []));
    const restored = paths.filter(value => isAbsoluteDirectoryPath(value) && !existing.has(directoryKey(value)))
      .map(value => directoryItem(crypto.randomUUID(), value));
    if (!restored.length) return;
    this.items = [...restored, ...this.items];
    this.changed();
  }
  /** Adds an already-captured Coordinator artifact directly to the draft, enforcing active limits. */
  addReady(artifact: ChatAttachment, limits?: AttachmentLimits): { ok: true } | { ok: false; reason: string } {
    if (limits) this.limits = limits;
    const name = normalizeAttachmentName(artifact.name || artifact.path?.split(/[\\/]/).pop() || 'element.png');
    const mime = sanitizeMimeType(artifact.mime_type || 'image/png');
    const bytes = artifact.bytes ?? 0;
    const candidate = { name, type: mime, size: bytes };
    const problem = validateAttachmentSelection(
      this.items.map(item => ({ name: item.file.name, type: item.file.type, size: item.artifact?.bytes ?? item.file.size })),
      [candidate],
      limits ?? this.limits,
    );
    if (problem) {
      this.reportError(problem);
      return { ok: false, reason: problem };
    }
    this.reportError('');
    const key = crypto.randomUUID();
    const isImage = artifact.kind === 'image' || (mime.startsWith('image/') && mime !== 'image/svg+xml');
    this.items = [
      ...this.items,
      {
        key,
        requestId: key,
        file: new File([], name, { type: mime }),
        state: 'ready',
        artifact: { ...artifact, name, mime_type: mime, kind: isImage ? 'image' : (artifact.kind ?? 'file') },
        ...(isImage ? { preview: attachmentUrl(this.projectId, artifact.artifact_id) } : {}),
      },
    ];
    this.changed();
    return { ok: true };
  }
  /** Restores already-uploaded attachments ahead of any newly added items if an optimistic send fails. */
  restoreReady(artifacts: ChatAttachment[]) {
    if (!artifacts.length) return;
    const existingIds = new Set(
      this.items.map((item) => item.artifact?.artifact_id).filter((id): id is string => Boolean(id)),
    );
    const restored: Item[] = [];
    for (const artifact of artifacts) {
      if (existingIds.has(artifact.artifact_id)) continue;
      existingIds.add(artifact.artifact_id);
      const name = normalizeAttachmentName(artifact.name || artifact.path?.split(/[\\/]/).pop() || 'attachment');
      const mime = sanitizeMimeType(artifact.mime_type || 'application/octet-stream');
      const isImage = artifact.kind === 'image' || (mime.startsWith('image/') && mime !== 'image/svg+xml');
      const key = crypto.randomUUID();
      restored.push({
        key,
        requestId: key,
        file: new File([], name, { type: mime }),
        state: 'ready',
        artifact: { ...artifact, name, mime_type: mime, kind: isImage ? 'image' : (artifact.kind ?? 'file') },
        ...(isImage ? { preview: attachmentUrl(this.projectId, artifact.artifact_id) } : {}),
      });
    }
    if (!restored.length) return;
    this.items = [...restored, ...this.items];
    this.changed();
  }
  remove(key: string) {
    this.removeMany([key]);
  }
  removeMany(keys: readonly string[], options?: { persist?: boolean }) {
    if (!keys.length) return;
    const keySet = new Set(keys);
    this.reportError('');
    for (const item of this.items) {
      if (keySet.has(item.key) && item.preview?.startsWith('blob:')) URL.revokeObjectURL(item.preview);
    }
    this.items = this.items.filter(item => !keySet.has(item.key));
    this.queue = this.queue.filter(item => !keySet.has(item));
    for (const key of keySet) {
      this.running.get(key)?.abort();
      this.running.delete(key);
    }
    this.changed(options?.persist ?? true);
    this.drain();
  }
  clear() {
    if (this.items.length) this.removeMany(this.items.map(item => item.key));
    else { this.reportError(''); this.changed(); }
  }
  /** Hands every item over to another draft; unfinished uploads restart there. */
  moveTo(target: AttachmentDraft) {
    if (target === this || !this.items.length) return;
    const moving = this.items.map(item => item.artifact ? item : {...item,state:'queued' as const,error:undefined});
    for (const controller of this.running.values()) controller.abort();
    this.running.clear(); this.queue = []; this.items = []; this.changed();
    target.items = [...target.items, ...moving];
    target.queue.push(...moving.filter(item => !item.artifact).map(item => item.key));
    target.changed(); target.drain();
  }
  retry(key: string) {
    const item=this.items.find(value=>value.key===key);
    if (!item || item.artifact || this.running.has(key) || this.queue.includes(key)) return;
    this.patch(key,{state:'queued',error:undefined}); this.queue.push(key); this.drain();
  }
}
function attachmentStoreId(projectId: string, draftKey: string) {
  return 'crossnode.chat-attachments.v1.' + encodeURIComponent(projectId) + '.' + encodeURIComponent(draftKey);
}
/** Forgets a draft whose owner is gone for good (a sent or removed Call capsule), saved copy included. */
export function discardAttachmentDraft(projectId: string, draftKey: string) {
  const id = attachmentStoreId(projectId, draftKey);
  const store = drafts.get(id) ?? new AttachmentDraft(projectId, id);
  store.clear();
  drafts.delete(id);
}
/**
 * Replaces a draft with already-uploaded artifacts, e.g. the original attachments of a
 * message being edited, so they show in the composer exactly like freshly added files.
 */
export function seedAttachmentDraft(projectId: string, draftKey: string, attachments: ChatAttachment[]) {
  discardAttachmentDraft(projectId, draftKey);
  if (!attachments.length) return;
  const saved: SavedAttachment[] = attachments.map(artifact => ({key: crypto.randomUUID(), artifact,
    name: artifact.name || artifact.path?.split(/[\\/]/).pop() || 'attachment',
    ...(artifact.mime_type ? {mime_type: artifact.mime_type} : {})}));
  writeChatDraft(attachmentStoreId(projectId, draftKey), JSON.stringify(saved));
}
/** Moves a draft's attachments into another draft, e.g. when a Call segment merges into the line above it. */
export function moveAttachmentDraft(projectId: string, fromDraftKey: string, toDraftKey: string) {
  attachmentStore(projectId, fromDraftKey).moveTo(attachmentStore(projectId, toDraftKey));
}
/** Whether a composer draft already holds attachments (in memory or saved). */
export function hasAttachmentDraft(projectId: string, draftKey: string) {
  const id = attachmentStoreId(projectId, draftKey);
  return (drafts.get(id)?.items.length ?? 0) > 0 || !!readChatDraft(id);
}
function attachmentStore(projectId?: string, draftKey?: string) {
  const id = projectId && draftKey ? attachmentStoreId(projectId, draftKey) : null;
  if (!id) return new AttachmentDraft(projectId ?? '', null);
  let store=drafts.get(id);
  if (!store) { store=new AttachmentDraft(projectId!,id); drafts.set(id,store); }
  return store;
}
export function useChatAttachments(projectId?: string, limits?: AttachmentLimits, draftKey?: string) {
  useChatLocale();
  const storeRef = useRef<AttachmentDraft | null>(null);
  if (!storeRef.current) storeRef.current=attachmentStore(projectId,draftKey);
  const store=storeRef.current;
  if (limits) store.limits = limits;
  const [,setVersion]=useState(0);
  useEffect(()=>{ const listener=()=>setVersion(value=>value+1); store.listeners.add(listener); listener(); return ()=>{store.listeners.delete(listener); if(!draftKey)store.clear(); else if(!store.listeners.size)store.reportError('');}; },[store,draftKey]);
  return { items:store.items,error:store.error,reportError:(value:string)=>store.reportError(value),dismissError:()=>store.reportError(''),add:(files:File[])=>store.add(files,limits),
    addDirectories:(paths:readonly string[])=>store.addDirectories(paths),restoreDirectories:(paths:readonly string[])=>store.restoreDirectories(paths),
    directories:store.items.flatMap(item=>item.directory?[item.directory]:[]),addReady:(artifact:ChatAttachment,overrideLimits?:AttachmentLimits)=>store.addReady(artifact,overrideLimits ?? limits),restoreReady:(artifacts:ChatAttachment[])=>store.restoreReady(artifacts),remove:(key:string)=>store.remove(key),removeMany:(keys:readonly string[],options?:{persist?:boolean})=>store.removeMany(keys,options),flushPersist:()=>store.flushPersist(),clear:()=>store.clear(),retry:(key:string)=>store.retry(key),ready:store.items.length>0 && store.items.every(item=>item.state==='ready'),ids:store.items.flatMap(item=>item.artifact?[item.artifact.artifact_id]:[]),artifacts:store.items.flatMap(item=>item.artifact?[item.artifact]:[]) };
}
function triggerDownload(url: string, name: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
}

export function PendingAttachments({ value, disabled }: { value: ReturnType<typeof useChatAttachments>; disabled?: boolean }) {
  useChatLocale();
  const viewerId = useId();
  const [viewerKey, setViewerKey] = useState<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const previewItems = value.items.filter((item): item is Item & { preview: string } => !!item.preview);
  const viewerIndex = viewerKey === null ? -1 : previewItems.findIndex(item => item.key === viewerKey);
  const activePreview = viewerIndex >= 0 ? previewItems[viewerIndex] : null;
  const activeDownloadUrl = activePreview
    ? (activePreview.preview.startsWith('/api/v1/attachments/') ? activePreview.preview + '&download=1' : activePreview.preview)
    : undefined;
  return <>{value.error && <p className="chat-attachment-error chat-attachment-notice" role="alert"><span>{value.error}</span><button type="button" className="chat-attachment-error-dismiss" aria-label={tr("关闭附件提示", "Dismiss attachment notice")} onClick={value.dismissError}>×</button></p>}
    {!!value.items.length && <ul className="chat-attachments" aria-label={tr("待发送附件", "Attachments to send")}>{value.items.map(item => item.directory
      ? <li key={item.key} className="chat-attachment" data-state="ready" data-kind="directory" title={item.directory}>
        <span className="chat-attachment-glyph" aria-hidden="true"><Icon name="folder" size={16} /></span>
        <span className="chat-attachment-info"><b>{item.file.name}</b><small className="chat-attachment-path"><span dir="ltr">{item.directory}</span></small></span>
        <button type="button" disabled={disabled} aria-label={tr("移除文件夹 ", "Remove folder ") + item.file.name} onClick={() => value.remove(item.key)}>×</button>
      </li>
      : <li key={item.key} className="chat-attachment" data-state={item.state}>
      {item.preview ? <button type="button" className="chat-attachment-thumb"
        aria-label={tr("预览图片：", "Preview image: ") + item.file.name} aria-haspopup="dialog"
        onClick={event => { openerRef.current = event.currentTarget; setViewerKey(item.key); }}>
        <img src={item.preview} alt="" draggable={false} />
      </button> : <span className="chat-attachment-glyph" aria-hidden="true">{item.file.type.startsWith('video/') ? '▶' : '▤'}</span>}
      <span className="chat-attachment-info"><b title={item.file.name}>{item.file.name}</b><small>{attachmentSize(item.artifact?.bytes ?? item.file.size)} · {item.state === 'queued' ? tr("等待上传…", "Waiting to upload…") : item.state === 'uploading' ? tr("正在上传…", "Uploading…") : item.state === 'ready' ? tr("已就绪", "Ready") : tr("上传失败", "Upload failed")}</small>{item.error && <small className="chat-attachment-error" title={item.error}>{item.error}</small>}</span>
      {item.state === 'failed' && <button type="button" disabled={disabled} onClick={() => value.retry(item.key)}>{tr("重试", "Retry")}</button>}
      <button type="button" disabled={disabled} aria-label={tr("移除 ", "Remove ") + item.file.name} onClick={() => value.remove(item.key)}>×</button>
    </li>)}</ul>}
    {value.items.some(item => item.file.type.startsWith('video/')) && <small className="chat-attachment-note">{tr("视频作为文件发送；是否能读取内容取决于 Agent 的工具。", "Video is sent as a file. Whether it can be read depends on the agent's tools.")}</small>}
    {activePreview ? <StepImageViewer id={viewerId} src={activePreview.preview} name={activePreview.file.name}
      subtitle={tr("待发送附件", "Pending attachment")} downloadUrl={activeDownloadUrl} downloadName={activePreview.file.name}
      index={viewerIndex} total={previewItems.length}
      onIndexChange={next => setViewerKey(previewItems[next]?.key ?? null)}
      onClose={() => setViewerKey(null)} returnFocus={openerRef.current} /> : null}
  </>;
}

type ImageEntry = { id: string; name: string; url: string; downloadUrl: string; bytes?: number };
/** Up to this many images sit side by side; more fold into one stack the pointer scrubs through. */
const FOLD_AFTER = 3;

/**
 * Small thumbnails for sent images. Past `FOLD_AFTER` they overlap like a fanned deck of
 * fixed width: moving the pointer across it lifts the image under the pointer, a click opens
 * that one in the viewer. Arrow keys do the same from the keyboard.
 */
function AttachmentImages({ images, compact, onOpen }: {
  images: ImageEntry[]; compact?: boolean; onOpen: (index: number, opener: HTMLElement) => void;
}) {
  useChatLocale();
  const [active, setActive] = useState<number | null>(null);
  const [menuIndex, setMenuIndex] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const pictures = useRef<(HTMLImageElement | null)[]>([]);
  const menu = useMenu();
  const count = images.length;
  const folded = count > FOLD_AFTER;
  const size = compact ? 28 : 60;
  // The deck never grows past a fixed width; more images just overlap more tightly.
  const step = folded ? Math.min(compact ? 11 : 20, (compact ? 66 : 150) / (count - 1)) : 0;
  const pick = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = box.width ? (event.clientX - box.left) / box.width : 0;
    setActive(Math.max(0, Math.min(count - 1, Math.floor(ratio * count))));
  };
  const indexOf = (event: ReactMouseEvent<HTMLElement>) => {
    if (folded) return active ?? 0;
    const hit = (event.target as Element).closest<HTMLElement>('[data-index]');
    return hit ? Number(hit.dataset.index) : null;
  };
  const keys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!folded) return;
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    const edge = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null;
    if (!delta && edge === null) return;
    event.preventDefault();
    const next = edge ?? Math.max(0, Math.min(count - 1, (active ?? 0) + delta));
    setActive(next);
    buttons.current[next]?.focus();
  };
  const current = images[menuIndex];
  return <>
    <div className="attachment-images" role="group" aria-label={tr("附件图片（{count} 张）", "Attached images ({count})", { count })}
      data-folded={folded ? '1' : undefined} data-size={compact ? 'compact' : undefined}
      data-scrubbing={folded && active !== null ? '1' : undefined} data-menu-open={menu.open ? '' : undefined}
      style={folded ? { width: size + step * (count - 1) } as CSSProperties : undefined}
      onPointerMove={folded ? pick : undefined}
      onPointerDown={folded ? pick : undefined}
      // A keyboard user's focused card stays lifted; a pointer leaving lowers everything else.
      onPointerLeave={folded ? event => { if (!event.currentTarget.querySelector(':focus-visible')) setActive(null); } : undefined}
      onBlur={folded ? event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setActive(null); } : undefined}
      onKeyDown={keys}
      onClick={event => {
        const index = indexOf(event);
        const opener = index === null ? null : buttons.current[index];
        if (index !== null && opener) onOpen(index, opener);
      }}
      onContextMenu={event => {
        const index = indexOf(event);
        if (index === null) return;
        setMenuIndex(index);
        menu.show(event);
      }}>
      {images.map((image, index) => {
        const distance = active === null ? null : Math.abs(index - active);
        return <button key={image.id + ':' + index} type="button" className="attachment-image" data-index={index}
          ref={element => { buttons.current[index] = element; }}
          data-lift={distance === 0 ? 'top' : distance === 1 ? 'near' : undefined}
          tabIndex={folded && index !== (active ?? 0) ? -1 : 0}
          title={folded ? undefined : image.name}
          aria-label={tr("查看大图：{name}（{index}/{count}）", "View image: {name} ({index}/{count})", { name: image.name, index: index + 1, count })}
          aria-haspopup="dialog"
          // The first card sits on top at rest; while scrubbing, cards stack by distance to the lifted one.
          style={folded ? { left: index * step, zIndex: distance === null ? count - index : count - distance } : undefined}
          onFocus={folded ? event => { if (event.currentTarget.matches(':focus-visible')) setActive(index); } : undefined}>
          <img ref={element => { pictures.current[index] = element; }} src={image.url} alt="" loading="lazy" decoding="async" draggable={false} />
        </button>;
      })}
      {folded ? <span className="attachment-images-count" aria-hidden="true">{count}</span> : null}
      {folded && !compact && active !== null ? <span className="attachment-images-label" aria-hidden="true"
        style={{ left: active * step + size / 2 }}>{images[active]!.name}<small>{active + 1}/{count}</small></span> : null}
    </div>
    {current ? menu.render(tr("图片", "Image"), [
      [
        { id: 'view', label: tr("查看大图", "View image"), icon: <Icon name="eye" size={14} />,
          onSelect: () => { const opener = buttons.current[menuIndex]; if (opener) onOpen(menuIndex, opener); } },
      ],
      [
        { id: 'copy-image', label: tr("复制图片", "Copy image"), icon: <Icon name="image" size={14} />,
          onSelect: () => {
            const picture = pictures.current[menuIndex];
            if (!picture) return;
            copyImageToClipboard(picture).then(
              () => toast(tr("已复制图片", "Image copied"), 'ok'),
              () => toast(tr("无法复制图片", "Could not copy the image"), 'bad'),
            );
          } },
        { id: 'download', label: tr("下载图片", "Download image"), icon: <Icon name="download" size={14} />,
          onSelect: () => triggerDownload(current.downloadUrl, current.name) },
      ],
    ]) : null}
  </>;
}

const isImageItem = (item: ChatAttachment) =>
  item.kind === 'image' || (Boolean(item.mime_type?.startsWith('image/')) && item.mime_type !== 'image/svg+xml');

/**
 * Attachments of a sent message. Images render as a thumbnail strip (folded past three);
 * other files keep their download rows. `compact` is the single-line size used by the
 * follow-up queue above the composer.
 */
export function MessageAttachments({ projectId, attachments, compact }: { projectId: string; attachments?: ChatAttachment[]; compact?: boolean }) {
  useChatLocale();
  const viewerId = useId();
  // By position: a message may carry the same artifact twice.
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  if (!attachments?.length) return null;
  const nameOf = (item: ChatAttachment) => item.name ?? item.path?.split('/').pop() ?? tr("附件", "Attachments");
  const imageItems: ImageEntry[] = attachments.filter(isImageItem).map(item => {
    const url = attachmentUrl(projectId, item.artifact_id);
    return { id: item.artifact_id, name: nameOf(item), url, downloadUrl: url + '&download=1', bytes: item.bytes };
  });
  const files = attachments.filter(item => !isImageItem(item));
  const activeImage = viewerIndex === null ? null : imageItems[viewerIndex] ?? null;
  return <>
    <div className="message-attachments" data-size={compact ? 'compact' : undefined}>
      {imageItems.length ? <AttachmentImages images={imageItems} compact={compact}
        onOpen={(index, opener) => { openerRef.current = opener; setViewerIndex(index); }} /> : null}
      {files.map(item => {
        const id = item.artifact_id;
        const name = nameOf(item);
        const url = attachmentUrl(projectId, id);
        const video = item.kind === 'video' || item.mime_type?.startsWith('video/');
        if (compact) return <a key={id} className="message-attachment-chip" href={url + '&download=1'} download={name} title={name}>
          <span aria-hidden="true">{video ? '▶' : '▤'}</span><b>{name}</b></a>;
        return <div className="message-attachment" key={id}>
          {video ? <video controls preload="metadata" src={url} aria-label={name} /> : null}
          <a href={url + '&download=1'} download={name}><span>{name}</span><small>{attachmentSize(item.bytes)}</small></a>
        </div>;
      })}
    </div>
    {activeImage ? <StepImageViewer id={viewerId} src={activeImage.url} name={activeImage.name}
      subtitle={tr("附件图片", "Attached image")} downloadUrl={activeImage.downloadUrl} downloadName={activeImage.name}
      index={viewerIndex!} total={imageItems.length}
      onIndexChange={next => setViewerIndex(imageItems[next] ? next : null)}
      onClose={() => setViewerIndex(null)} returnFocus={openerRef.current} /> : null}
  </>;
}
