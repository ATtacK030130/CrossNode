import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { ReplyImageSnapshot } from '../../contracts/src/assistant-output.ts';
import { t, useLocale } from './lib-i18n.ts';
import { embeddedImage, safeHref } from './lib-markdown.ts';
import { fileName, fileRefFromHref } from './lib-file-refs.ts';
import { findReplyImageSnapshotUrl } from './lib-reply-image.ts';
import { assistantImageAssetUrl } from './ui-assistant-images.tsx';
import { useContextMenuState } from './ui-context-menu.tsx';
import { FileChip, useReplyActions } from './ui-file-refs.tsx';
import { attachItem, copyImageItem, copyPathItem, openFileItem, saveImageItem, viewImageItem } from './ui-menu-items.tsx';
import { copyImageWithToast, StepImageViewer } from './ui-step-image-viewer.tsx';
import { Icon } from './ui-icons.tsx';

export { findReplyImageSnapshotUrl, replyPreviewCacheKey } from './lib-reply-image.ts';

export interface ReplyImageContextValue {
  /** Scopes live `files.preview` cache per turn/message so later turns overwriting a file never reuse an earlier turn's cached bytes. */
  scopeKey?: string;
  /** Immutable per-turn snapshots of local Markdown images (`![alt](src)`). */
  snapshots?: ReadonlyArray<ReplyImageSnapshot>;
  /** Optional same-origin URL resolver for non-chat Markdown documents (e.g. plugin marketplace PREVIEW.md). */
  resolveUrl?: (src: string) => string | null;
}
export const ReplyImageContext = createContext<ReplyImageContextValue | null>(null);

type State = { status: 'delegated' } | { status: 'loading' } | { status: 'ready'; url: string } | { status: 'failed' };

const EXTENSIONS: Record<string, string> = { jpeg: 'jpg', 'svg+xml': 'svg' };
function embeddedName(url: string) {
  const type = /^data:image\/([\w+.-]+)/i.exec(url)?.[1]?.toLowerCase() ?? 'png';
  return 'image.' + (EXTENSIONS[type] ?? type);
}

/**
 * An image in a reply, shown like CCD's: a bounded thumbnail that opens a full-size viewer,
 * with download on hover and a context menu. Embedded data, immutable per-turn snapshots, and
 * project files (read through files.preview) display inline. Web images stay a card: the page's
 * CSP only allows its own origin and data URLs, and fetching them would tell the remote host
 * the reply was read.
 */
export function ReplyImage({ src, alt }: { src: string; alt: string }) {
  useLocale();
  const actions = useReplyActions();
  const imageContext = useContext(ReplyImageContext);
  const scopeKey = imageContext?.scopeKey;
  const readPreview = actions?.readPreview;
  const embedded = embeddedImage(src);
  const fileRef = embedded ? null : fileRefFromHref(src);
  const path = fileRef?.path;
  const snapshotUrl = useMemo(
    () => (embedded ? null : findReplyImageSnapshotUrl(imageContext?.snapshots, src, path, assistantImageAssetUrl)),
    [embedded, imageContext?.snapshots, src, path],
  );
  const resolvedUrl = useMemo(
    () => (embedded || snapshotUrl ? null : imageContext?.resolveUrl?.(src) ?? null),
    [embedded, snapshotUrl, imageContext, src],
  );
  const [failedSnapshotUrl, setFailedSnapshotUrl] = useState<string | null>(null);
  const [failedEmbeddedUrl, setFailedEmbeddedUrl] = useState<string | null>(null);
  const [failedResolvedUrl, setFailedResolvedUrl] = useState<string | null>(null);
  const activeEmbedded = embedded && failedEmbeddedUrl !== embedded ? embedded : null;
  const activeSnapshotUrl = !embedded && snapshotUrl && failedSnapshotUrl !== snapshotUrl ? snapshotUrl : null;
  const activeResolvedUrl = !embedded && !activeSnapshotUrl && resolvedUrl && failedResolvedUrl !== resolvedUrl ? resolvedUrl : null;
  const direct = activeEmbedded
    ? { url: activeEmbedded, downloadUrl: activeEmbedded, isSnapshot: false, isEmbedded: true, isResolved: false }
    : activeSnapshotUrl
      ? { url: activeSnapshotUrl, downloadUrl: activeSnapshotUrl + '&download=1', isSnapshot: true, isEmbedded: false, isResolved: false }
      : activeResolvedUrl
        ? { url: activeResolvedUrl, downloadUrl: activeResolvedUrl, isSnapshot: false, isEmbedded: false, isResolved: true }
        : null;

  const [state, setState] = useState<State>(() => (path && readPreview ? { status: 'loading' } : { status: 'failed' }));
  const [viewing, setViewing] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const menu = useContextMenuState();
  const viewerId = useId();
  const slot = useRef<HTMLSpanElement>(null);
  const [providerVersion, refreshProvider] = useState(0);
  const bitmap = !!path && /\.(?:png|jpe?g|gif|webp)$/i.test(path);
  const canDelegate = bitmap && !direct;
  useEffect(() => {
    if (!canDelegate) return;
    const refresh = () => refreshProvider((v) => v + 1);
    document.addEventListener('crossnode:reply-image-provider-change', refresh);
    return () => document.removeEventListener('crossnode:reply-image-provider-change', refresh);
  }, [canDelegate]);

  useEffect(() => {
    if (embedded) {
      if (failedEmbeddedUrl === embedded) setState({ status: 'failed' });
      return;
    }
    if (activeSnapshotUrl || activeResolvedUrl) return;
    // Allow a local preview provider to claim only its own reply slots before
    // files.preview reads the original. Never delegate snapshots or embedded media.
    if (bitmap && slot.current && !slot.current.dispatchEvent(new Event('crossnode:reply-image-request', {
      bubbles: true, cancelable: true,
    }))) {
      setState({ status: 'delegated' });
      return;
    }
    if (!path || !readPreview) { setState({ status: 'failed' }); return; }
    const controller = new AbortController();
    setState({ status: 'loading' });
    readPreview(path, controller.signal, scopeKey).then((preview) => {
      if (!controller.signal.aborted)
        setState(preview.kind === 'image' ? { status: 'ready', url: preview.data_url } : { status: 'failed' });
    }, () => { if (!controller.signal.aborted) setState({ status: 'failed' }); });
    return () => controller.abort();
  }, [embedded, failedEmbeddedUrl, activeSnapshotUrl, activeResolvedUrl, path, readPreview, scopeKey, bitmap, providerVersion]);

  const name = path ? fileName(path) : embedded ? embeddedName(embedded) : alt || t('图片', 'Image');
  const label = alt || name;

  if (!direct && state.status === 'delegated')
    return <span ref={slot} data-image-path={src} data-image-caption={alt}>{src}</span>;

  if (!direct && state.status === 'loading')
    return <span ref={slot} className="md-image-placeholder" role="img" aria-label={t('正在加载图片：', 'Loading image: ') + label} />;

  if (!direct && state.status === 'failed') {
    const card = <ImageCard src={src} alt={alt} />;
    // A project path that cannot be shown inline still opens in the Files pane.
    return fileRef ? <span ref={slot}><FileChip fileRef={fileRef} fallback={card} /></span> : card;
  }

  const url = direct ? direct.url : state.status === 'ready' ? state.url : '';
  const downloadUrl = direct ? direct.downloadUrl : url;
  const isSnapshot = direct?.isSnapshot ?? false;
  const isEmbedded = direct?.isEmbedded ?? false;
  const isResolved = direct?.isResolved ?? false;
  const attach = actions?.attach;
  const openMenu = (event: ReactMouseEvent<HTMLElement>) => {
    menu.show(event, {
      label: t('图片', 'Image'),
      header: { title: t('图片', 'Image'), preview: name },
      groups: [
        [viewImageItem(() => setViewing(true)), ...(fileRef && actions ? [openFileItem(() => actions.openFile(fileRef))] : [])],
        [
          ...(fileRef && attach ? [attachItem(() => attach(fileRef))] : []),
          copyImageItem(() => copyImageWithToast(image.current)),
          saveImageItem(downloadUrl, name),
          ...(path ? [copyPathItem(path)] : []),
        ],
      ],
    }, { highlight: event.currentTarget, origin: opener.current });
  };
  return <>
    <span ref={slot} className="md-image" data-image-static={direct ? '1' : undefined} onContextMenu={openMenu}>
      <button ref={opener} type="button" className="md-image-thumb" title={name}
        aria-label={t('查看大图：', 'View image: ') + label} onClick={() => setViewing(true)}>
        <img ref={image} src={url} alt={label} data-image-file-name={name} decoding="async" draggable={false}
          onError={() => {
            if (isSnapshot) setFailedSnapshotUrl(url);
            else if (isEmbedded) setFailedEmbeddedUrl(url);
            else if (isResolved) setFailedResolvedUrl(url);
            else setState({ status: 'failed' });
          }} />
      </button>
      <a className="md-image-download" href={downloadUrl} download={name} title={t('保存图片：', 'Save image: ') + name}
        aria-label={t('保存图片：', 'Save image: ') + name}><Icon name="download" size={14} /></a>
    </span>
    {menu.element}
    {viewing ? <StepImageViewer id={viewerId} src={url} name={name} downloadUrl={downloadUrl} downloadName={name} index={0} total={1} onIndexChange={() => {}}
      onClose={() => setViewing(false)} returnFocus={opener.current} /> : null}
  </>;
}

function ImageCard({ src, alt }: { src: string; alt: string }) {
  const href = safeHref(src);
  return <span className="md-img-card">
    <Icon name="image" size={16} />
    <span className="md-img-card-text">
      <b>{alt || t('图片', 'Image')}</b>
      <span className="mono">{src.length > 80 ? src.slice(0, 77) + '…' : src}</span>
    </span>
    {href ? <a className="btn quiet sm" href={href} target="_blank" rel="noopener noreferrer">{t('打开', 'Open')}</a> : null}
  </span>;
}
