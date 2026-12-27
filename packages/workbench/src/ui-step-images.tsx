import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
// Operation rows read in English regardless of the app language; see `opT`. The shared
// full-size viewer keeps the app language, so its subtitle uses `appT`.
import { t as appT, opT as t, useLocale } from './lib-i18n.ts';
import { stepImageIdentity, type StepImage } from './lib-media-tools.ts';
import { MAX_TILE_MOTION_BYTES, useStepImageMotion } from './lib-step-image-motion.ts';
import { Icon } from './ui-icons.tsx';
import { StepImageViewer } from './ui-step-image-viewer.tsx';
import './styles-step-images.css';

export function stepImageUrl(projectId: string, image: StepImage, full = false) {
  if (image.artifact) return '/api/v1/attachments/' + encodeURIComponent(image.artifact.id) + '?' +
    new URLSearchParams({ project_id: projectId });
  if (image.inline) return `data:${image.inline.mime_type};base64,${image.inline.base64}`;
  const params = new URLSearchParams({ project_id: projectId, path: image.path });
  if (image.crop) params.set('crop', JSON.stringify(image.crop));
  if (full) params.set('view', 'full');
  return '/api/v1/project-image-preview?' + params;
}

/** Loaded from a project file that may since have been deleted, unlike an artifact or inline bytes. */
const isFileUrl = (src: string) => src.startsWith('/api/v1/project-image-preview?');
const filename = (path: string) => path.replaceAll('\\', '/').split('/').at(-1) || path;
const imageIdentity = stepImageIdentity;

const MAX_FALLBACK_THUMBNAILS = 64;
const thumbnailFallbackCache = new Map<string, string>();
const MAX_MISSING_PREVIEWS = 512;
const MISSING_PREVIEW_TTL_MS = 60_000;
const missingPreviewCache = new Map<string, number>();

export function resetStepImageCachesForTest() {
  thumbnailFallbackCache.clear();
  missingPreviewCache.clear();
}

function isKnownMissingPreview(src: string) {
  if (!isFileUrl(src) || thumbnailFallbackCache.has(src)) return false;
  const timestamp = missingPreviewCache.get(src);
  if (timestamp === undefined) return false;
  if (Date.now() - timestamp >= MISSING_PREVIEW_TTL_MS) {
    missingPreviewCache.delete(src);
    return false;
  }
  return true;
}

function rememberMissingPreview(src: string) {
  if (!isFileUrl(src) || thumbnailFallbackCache.has(src)) return;
  missingPreviewCache.delete(src);
  missingPreviewCache.set(src, Date.now());
  while (missingPreviewCache.size > MAX_MISSING_PREVIEWS) {
    missingPreviewCache.delete(missingPreviewCache.keys().next().value!);
  }
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent('crossnode:step-image-missing', { detail: src }));
  }
}

function isBackedStepImage(projectId: string, image: StepImage) {
  return Boolean(image.artifact || image.inline || thumbnailFallbackCache.has(stepImageUrl(projectId, image)));
}

function rememberThumbnailFallback(src: string, image: HTMLImageElement) {
  if (!isFileUrl(src)) return;
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 480 || image.naturalHeight > 480) return;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(image, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    if (!dataUrl.startsWith('data:image/png;base64,')) return;
    thumbnailFallbackCache.delete(src);
    thumbnailFallbackCache.set(src, dataUrl);
    while (thumbnailFallbackCache.size > MAX_FALLBACK_THUMBNAILS) {
      thumbnailFallbackCache.delete(thumbnailFallbackCache.keys().next().value!);
    }
  } catch {
    /* Ignore unavailable/tainted canvas; live loads remain unaffected. */
  }
}

/** Same picture at another size, allowing for a thumbnail's sides being rounded to whole pixels. */
const sameShape = (a: HTMLImageElement, b: HTMLImageElement) =>
  Math.abs(a.naturalHeight - a.naturalWidth * b.naturalHeight / b.naturalWidth) <= 2 ||
  Math.abs(a.naturalWidth - a.naturalHeight * b.naturalWidth / b.naturalHeight) <= 2;

function ImageFrame({ src, name, large = false, motionSrc, onReady, onError }: {
  src: string;
  name: string;
  large?: boolean;
  /** The animated original; it takes the still's place once loaded. */
  motionSrc?: string;
  onReady?: () => void;
  onError?: () => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [playing, setPlaying] = useState<string | null>(null);
  const activeSrc = fallbackSrc ?? src;

  useLayoutEffect(() => {
    clearTimeout(retryTimer.current);
    setFallbackSrc(null);
    setRetryCount(0);
    setStatus('loading');
  }, [src]);

  useLayoutEffect(() => {
    const node = imgRef.current;
    if (node && node.complete && node.naturalWidth > 0) {
      if (isFileUrl(src)) missingPreviewCache.delete(src);
      setStatus('ready');
      onReadyRef.current?.();
    }
  }, [activeSrc, retryCount, src]);

  useEffect(() => () => clearTimeout(retryTimer.current), []);

  const handleLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    if (isFileUrl(src)) missingPreviewCache.delete(src);
    setStatus('ready');
    if (!large && !fallbackSrc) rememberThumbnailFallback(src, event.currentTarget);
    onReady?.();
  };

  const handleError = () => {
    if (!fallbackSrc && src.startsWith('/api/v1/attachments/') && retryCount < 1) {
      clearTimeout(retryTimer.current);
      retryTimer.current = setTimeout(() => {
        setRetryCount(count => count + 1);
      }, 250);
      return;
    }
    if (!fallbackSrc) {
      const cached = thumbnailFallbackCache.get(src);
      if (cached) {
        thumbnailFallbackCache.delete(src);
        thumbnailFallbackCache.set(src, cached);
        setFallbackSrc(cached);
        setStatus('loading');
        return;
      }
    }
    if (!large) rememberMissingPreview(src);
    setStatus('failed');
    onError?.();
  };

  return <span className={large ? 'step-image-stage' : 'step-image-mini'} data-image-state={status}
    data-playing={motionSrc && playing === motionSrc ? '1' : undefined}>
    {status !== 'ready' && <span className="step-image-placeholder">
      <Icon name="eye" size={large ? 22 : 13} />
      {large && <span>{status === 'failed' ? t('图片暂不可用', 'Image unavailable') : t('加载图片…', 'Loading image…')}</span>}
    </span>}
    {status !== 'failed' && <img ref={imgRef} key={`still:${activeSrc}:${retryCount}`} src={activeSrc} alt={name} loading="lazy" decoding="async"
      onLoad={handleLoad} onError={handleError} />}
    {/* A file overwritten since the read is a different picture: keep the still the agent saw. */}
    {motionSrc && status === 'ready' && <img key={`motion:${motionSrc}`} className="step-image-motion" src={motionSrc} alt="" decoding="async"
      onLoad={event => { if (imgRef.current && sameShape(imgRef.current, event.currentTarget)) setPlaying(motionSrc); }} />}
  </span>;
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A tile's picture. An animation is fetched only once the tile has been scrolled into view. */
function TileImage({ projectId, image, src, onReady, onError }: {
  projectId: string;
  image: StepImage;
  src: string;
  onReady: () => void;
  onError: () => void;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect(); setSeen(true);
    });
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);
  const motionSrc = useStepImageMotion(projectId, seen && !reducedMotion() ? image : undefined, MAX_TILE_MOTION_BYTES);
  return <span ref={root} className="step-image-tile">
    <ImageFrame src={src} name={filename(image.path)} motionSrc={motionSrc} onReady={onReady} onError={onError} />
  </span>;
}

/**
 * Bounded current-file previews or immutable Host-returned images, laid out as in Claude Code:
 * small square tiles at the end of the row, the newest last, with "+N" before them standing for
 * the earlier ones. Hidden images stay unmounted.
 */
export function StepImages({ projectId, images }: { projectId: string; images: StepImage[] }) {
  useLocale();
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const skipFocus = useRef(false);
  const [visibleCount, setVisibleCount] = useState(3);
  const [failedSrcs, setFailedSrcs] = useState<ReadonlySet<string>>(() => new Set());
  const [readySrcs, setReadySrcs] = useState<ReadonlySet<string>>(() => new Set());
  const availableImages = useMemo(
    () => [...new Map(images.map(image => [imageIdentity(image), image])).values()].filter(image => {
      const src = stepImageUrl(projectId, image);
      return !failedSrcs.has(src) && !isKnownMissingPreview(src);
    }),
    [images, failedSrcs, projectId],
  );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [viewerKey, setViewerKey] = useState<string | null>(null);
  const index = selectedKey === null ? null : availableImages.findIndex(image => imageIdentity(image) === selectedKey);
  const selected = index !== null && index >= 0 ? availableImages[index] : undefined;
  const viewerIndex = viewerKey === null ? null : availableImages.findIndex(image => imageIdentity(image) === viewerKey);
  const setViewerIndex = (next: number | null) => setViewerKey(next === null || !availableImages[next] ? null : imageIdentity(availableImages[next]));
  const [anchorVersion, setAnchorVersion] = useState(0);
  const [placement, setPlacement] = useState({ left: 8, top: 8, ready: false });
  // Glides only between tiles of an open card; opening and scrolling place it at once.
  const [gliding, setGliding] = useState(false);

  const cancelClose = useCallback(() => { clearTimeout(closeTimer.current); }, []);
  const dismiss = useCallback((restoreFocus = false) => {
    cancelClose(); setSelectedKey(null);
    if (restoreFocus) {
      skipFocus.current = true; anchor.current?.focus();
      queueMicrotask(() => { skipFocus.current = false; });
    }
  }, [cancelClose]);
  const markFailed = useCallback((src: string) => {
    setFailedSrcs(previous => {
      if (previous.has(src)) return previous;
      const next = new Set(previous);
      next.add(src);
      return next;
    });
  }, []);
  const markReady = (src: string) => {
    setReadySrcs(previous => {
      if (previous.has(src)) return previous;
      const next = new Set(previous);
      next.add(src);
      return next;
    });
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => dismiss(), 140);
  };
  const show = (next: number, element: HTMLElement) => {
    const item = availableImages[next];
    if (!item) return;
    cancelClose();
    document.dispatchEvent(new CustomEvent('crossnode:step-image-preview', { detail: id }));
    anchor.current = element;
    setAnchorVersion(value => value + 1);
    setGliding(!!selected);
    if (!selected) setPlacement(value => ({ ...value, ready: false }));
    setSelectedKey(imageIdentity(item));
  };
  const openViewer = (next: number, element?: HTMLElement) => {
    document.dispatchEvent(new CustomEvent('crossnode:step-image-preview', { detail: id }));
    if (element) anchor.current = element;
    dismiss(); setViewerIndex(next);
  };
  const closeViewer = () => {
    skipFocus.current = true;
    setViewerIndex(null); dismiss();
    requestAnimationFrame(() => { skipFocus.current = false; });
  };

  const hasAvailable = availableImages.length > 0;
  useEffect(() => {
    if (!hasAvailable) return;
    const root = group.current?.parentElement;
    if (!root) return;
    const update = () => setVisibleCount(root.clientWidth < 340 ? 1 : root.clientWidth < 520 ? 2 : 3);
    const observer = new ResizeObserver(update);
    observer.observe(root); update();
    return () => { observer.disconnect(); cancelClose(); };
  }, [hasAvailable, cancelClose]);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onMissing = (event: Event) => {
      const missingSrc = (event as CustomEvent<string>).detail;
      if (images.some(image => stepImageUrl(projectId, image) === missingSrc)) {
        markFailed(missingSrc);
      }
    };
    document.addEventListener('crossnode:step-image-missing', onMissing);
    return () => document.removeEventListener('crossnode:step-image-missing', onMissing);
  }, [images, projectId, markFailed]);
  useEffect(() => {
    const otherPreview = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) dismiss();
    };
    document.addEventListener('crossnode:step-image-preview', otherPreview);
    return () => document.removeEventListener('crossnode:step-image-preview', otherPreview);
  }, [id, dismiss]);
  useEffect(() => { if (selectedKey !== null && !selected) dismiss(); }, [selectedKey, selected, dismiss]);

  useLayoutEffect(() => {
    if (!selected) return;
    const position = () => {
      const target = (anchor.current?.isConnected ? anchor.current : group.current)?.getBoundingClientRect(), card = panel.current?.getBoundingClientRect();
      if (!target || !card) return;
      const margin = 8, gap = 8;
      const left = Math.min(Math.max(margin, target.right - card.width), Math.max(margin, window.innerWidth - card.width - margin));
      const below = target.bottom + gap;
      const top = below + card.height <= window.innerHeight - margin
        ? below : Math.max(margin, target.top - card.height - gap);
      setPlacement({ left, top: Math.min(top, Math.max(margin, window.innerHeight - card.height - margin)), ready: true });
    };
    position();
    const observer = new ResizeObserver(position);
    if (panel.current) observer.observe(panel.current);
    if (anchor.current) observer.observe(anchor.current);
    if (group.current?.parentElement) observer.observe(group.current.parentElement);
    const follow = () => { setGliding(false); position(); };
    window.addEventListener('resize', follow);
    document.addEventListener('scroll', follow, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', follow); document.removeEventListener('scroll', follow, true); };
  }, [selected, anchorVersion]);

  useEffect(() => {
    if (!selected) return;
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !group.current?.contains(target) && !panel.current?.contains(target)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss(true); }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('focusin', outside); document.removeEventListener('keydown', escape, true); };
  }, [selected, dismiss]);

  const viewerImage = viewerIndex !== null && viewerIndex >= 0 ? availableImages[viewerIndex] : undefined;
  const selectedMotion = useStepImageMotion(projectId, selected && !reducedMotion() ? selected : undefined);
  // Without stored bytes the viewer already opens the original file, which plays by itself.
  const viewerMotion = useStepImageMotion(projectId, viewerImage?.artifact || viewerImage?.inline ? viewerImage : undefined);

  if (!availableImages.length) return null;
  const count = Math.min(visibleCount, availableImages.length);
  const hidden = availableImages.length - count;
  const visible = availableImages.slice(hidden);
  const anyBacked = availableImages.some(image => isBackedStepImage(projectId, image));
  const anyVisibleReady = visible.some(image => readySrcs.has(stepImageUrl(projectId, image)));
  const groupProbing = !anyBacked && !anyVisibleReady;
  const selectedSrc = selected ? stepImageUrl(projectId, selected) : '';
  const preview = selected && typeof document !== 'undefined' ? createPortal(
    <div ref={panel} id={id} className="step-image-preview" role="dialog" tabIndex={-1}
      aria-label={t('图片预览', 'Image preview')}
      data-gliding={gliding ? '1' : undefined}
      style={{ left: placement.left, top: placement.top, visibility: placement.ready ? 'visible' : 'hidden' }}
      onPointerEnter={cancelClose} onPointerLeave={scheduleClose}>
      <button type="button" className="step-image-open-large" aria-label={t('查看大图', 'Open full image')}
        onClick={() => openViewer(index!)}>
        <ImageFrame key={imageIdentity(selected)} src={selectedSrc} name={filename(selected.path)} large motionSrc={selectedMotion} />
      </button>
      <div className="step-image-caption">
        <span className="step-image-name" title={selected.path}>{filename(selected.path)}</span>
        {selected.crop ? <span className="step-image-note">{t('裁剪区域', 'Cropped')}</span> : null}
        {availableImages.length > 1 ? <span className="step-image-count" aria-live="polite">
          {t('第 {index} 张，共 {total} 张', '{index} of {total}', { index: index! + 1, total: availableImages.length })}</span> : null}
      </div>
    </div>, document.body) : null;
  return <><div ref={group} className="step-images" role="group" aria-label={t('查看的图片', 'Viewed images')}
    data-probing={groupProbing ? '1' : undefined}
    onPointerEnter={cancelClose} onPointerLeave={scheduleClose}>
    {hidden > 0 && <button type="button" className="step-image-more"
      aria-label={t('查看另外 {count} 张图片', 'View {count} more images', { count: hidden })}
      aria-haspopup="dialog" aria-expanded={index !== null && index >= 0 && index < hidden || viewerIndex !== null && viewerIndex >= 0 && viewerIndex < hidden}
      aria-controls={viewerIndex !== null && viewerIndex >= 0 && viewerIndex < hidden ? id + '-viewer' : index !== null && index >= 0 && index < hidden ? id : undefined}
      onClick={event => openViewer(0, event.currentTarget)}
      onFocus={event => { if (!skipFocus.current && viewerIndex === null) show(0, event.currentTarget); }}
      onPointerEnter={event => { if (event.pointerType !== 'touch' && viewerIndex === null) show(0, event.currentTarget); }}>
      +{hidden}
    </button>}
    {visible.map((image, offset) => {
      const itemIndex = hidden + offset;
      const name = filename(image.path), src = stepImageUrl(projectId, image), key = imageIdentity(image);
      const itemProbing = !isBackedStepImage(projectId, image) && !readySrcs.has(src);
      return <button type="button" className="step-image-trigger" key={key}
        data-probing={itemProbing ? '1' : undefined}
        aria-label={t('预览 {name}，第 {index}/{total} 张', 'Preview {name}, image {index}/{total}', { name, index: itemIndex + 1, total: availableImages.length })}
        aria-haspopup="dialog" aria-expanded={index === itemIndex || viewerIndex === itemIndex}
        aria-controls={viewerIndex === itemIndex ? id + '-viewer' : index === itemIndex ? id : undefined}
        onPointerEnter={event => { if (event.pointerType !== 'touch' && viewerIndex === null) show(itemIndex, event.currentTarget); }}
        onFocus={event => { if (!skipFocus.current && viewerIndex === null) show(itemIndex, event.currentTarget); }}
        onClick={event => openViewer(itemIndex, event.currentTarget)}>
        <TileImage projectId={projectId} image={image} src={src} onReady={() => markReady(src)} onError={() => markFailed(src)} />
      </button>;
    })}
  </div>{preview}{viewerImage && <StepImageViewer
    id={id + '-viewer'} src={viewerMotion ?? stepImageUrl(projectId, viewerImage, true)} name={filename(viewerImage.path)}
    subtitle={!viewerMotion && (viewerImage.artifact || viewerImage.inline) ? appT('工具返回图片', 'Tool-returned image') : undefined}
    index={viewerIndex!} total={availableImages.length} onIndexChange={setViewerIndex} onClose={closeViewer} returnFocus={anchor.current} />}</>;
}
