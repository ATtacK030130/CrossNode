import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { t, useLocale } from './lib-i18n.ts';
import { toast } from './lib-store.ts';
import { selectionAt, useContextMenuState } from './ui-context-menu.tsx';
import { copyImageItem, menuIcon, saveImageItem, selectionMenu } from './ui-menu-items.tsx';
import { Icon } from './ui-icons.tsx';
import { Toasts } from './ui-kit.tsx';
import { isWebView2, saveViewerImage } from './lib-save-viewer-image.ts';
import './styles-step-image-viewer.css';

/** Copies a decoded picture (not its URL/path) as PNG, which desktop apps accept from the clipboard. */
export async function copyImageToClipboard(image: HTMLImageElement) {
  if ((!image.complete || !image.naturalWidth || !image.naturalHeight) && image.src) {
    await image.decode();
  }
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('empty');
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('encode');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

/** Copies a picture and says how it went. */
export function copyImageWithToast(image: HTMLImageElement | null | undefined) {
  if (!image) return;
  void copyImageToClipboard(image).then(
    () => toast(t('已复制图片', 'Image copied'), 'ok'),
    () => toast(t('无法复制图片', 'Could not copy the image'), 'bad'),
  );
}

export function StepImageViewer({ id, src, name, index, total, onIndexChange, onClose, returnFocus, downloadUrl, downloadName, pendingFile, subtitle }: {
  id: string;
  src: string; name: string; index: number; total: number; onIndexChange: (index: number) => void;
  onClose: () => void; returnFocus: HTMLElement | null;
  downloadUrl?: string; downloadName?: string; pendingFile?: File; subtitle?: string;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const dragging = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const moved = useRef(false);
  const backdropPress = useRef(false);
  const readyBounds = bounds.width > 32 && bounds.height > 32;
  const fitScale = natural.width && natural.height && readyBounds
    ? Math.min(1, (bounds.width - 32) / natural.width, (bounds.height - 32) / natural.height)
    : 1;
  const scale = zoom === 'fit' ? fitScale : zoom;
  const renderedWidth = Math.max(1, natural.width * scale), renderedHeight = Math.max(1, natural.height * scale);
  const changeZoom = (factor: number) => setZoom(Math.max(.1, Math.min(8, scale * factor)));
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const readyRef = useRef(false);
  readyRef.current = status === 'ready';

  const returnFocusRef = useRef(returnFocus);
  returnFocusRef.current = returnFocus;
  useLayoutEffect(() => {
    const current = dialog.current;
    if (!current) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    current.showModal();
    return () => {
      current.close();
      document.body.style.overflow = overflow;
      if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    // Fit against the full viewport, independent of scrollbars from manual zoom.
    const measure = () => setBounds({ width: node.offsetWidth, height: node.offsetHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(node, { box: 'border-box' });
    measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    setStatus('loading'); setNatural({ width: 0, height: 0 }); setZoom('fit');
    if (viewport.current) viewport.current.scrollTo(0, 0);
  }, [src]);
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      if (!readyRef.current) return;
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom(Math.max(.1, Math.min(8, scaleRef.current * factor)));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);

  const headerSubtitle = total > 1
    ? `${subtitle ?? t('当前文件', 'Current file')} · ${index + 1}/${total}`
    : subtitle ?? null;

  const saveAs = downloadUrl && isWebView2()
    ? () => void saveViewerImage(downloadUrl, downloadName ?? name, pendingFile)
    : undefined;
  const menu = useContextMenuState();
  const openMenu = (event: ReactMouseEvent<HTMLDialogElement>) => {
    // The viewer sits inside the message or step that opened it; their menus are not for it.
    event.stopPropagation();
    const hit = selectionAt(event.clientX, event.clientY, event.currentTarget);
    menu.show(event, hit ? selectionMenu(hit.text) : {
      label: t('图片', 'Image'),
      header: { title: t('图片', 'Image'), preview: name },
      groups: [
        [
          ...(status === 'ready' ? [copyImageItem(() => copyImageWithToast(imageRef.current))] : []),
          ...(downloadUrl ? [saveImageItem(downloadUrl, downloadName ?? name, saveAs)] : []),
        ],
        [{ id: 'close', label: t('关闭大图', 'Close image viewer'), icon: menuIcon('close'), onSelect: onClose }],
      ],
    }, { overSelection: true, origin: viewport.current });
  };

  return <dialog ref={dialog} id={id} className="step-image-viewer" aria-modal="true" aria-label={t('查看大图', 'Image viewer')}
    onContextMenu={openMenu}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      if (event.key === 'ArrowLeft' && index > 0) { event.preventDefault(); onIndexChange(index - 1); }
      else if (event.key === 'ArrowRight' && index < total - 1) { event.preventDefault(); onIndexChange(index + 1); }
      else if (event.key === '+' || event.key === '=') { event.preventDefault(); changeZoom(1.25); }
      else if (event.key === '-') { event.preventDefault(); changeZoom(.8); }
      else if (event.key === '0') { event.preventDefault(); setZoom('fit'); }
    }}>
    <header className="step-image-viewer-header">
      <div><strong title={name}>{name}</strong>{headerSubtitle ? <span>{headerSubtitle}</span> : null}</div>
      <div className="step-image-viewer-actions">
        <button type="button" disabled={status !== 'ready'} title={t('复制图片', 'Copy image')} aria-label={t('复制图片', 'Copy image')}
          onClick={() => copyImageWithToast(imageRef.current)}><Icon name="copy" size={17} /></button>
        {saveAs ? <button type="button" className="step-image-viewer-action" onClick={saveAs}
          title={t('图片另存为', 'Save image as')} aria-label={t('图片另存为', 'Save image as')}><Icon name="download" size={17} /></button>
          : downloadUrl ? <a className="step-image-viewer-action" href={downloadUrl} download={downloadName ?? name}
          onClick={() => toast(t('已请求下载图片', 'Image download requested'))}
          title={t('保存图片', 'Save image')} aria-label={t('保存图片', 'Save image')}><Icon name="download" size={17} /></a> : null}
        <button type="button" className="step-image-viewer-close" autoFocus aria-label={t('关闭大图', 'Close image viewer')}
          onClick={onClose}><Icon name="close" size={21} /></button>
      </div>
    </header>
    <div ref={viewport} className="step-image-viewer-viewport" data-zoom={zoom === 'fit' ? 'fit' : 'zoomed'}
      tabIndex={0} aria-label={t('图片画布，可滚动或拖动查看', 'Image canvas; scroll or drag to pan')}
      onPointerDown={event => {
        backdropPress.current = event.target === event.currentTarget || (event.target as HTMLElement).classList.contains('step-image-viewer-canvas');
        if (event.button !== 0 || status !== 'ready' || dragging.current) return;
        moved.current = false;
        const node = event.currentTarget;
        if (node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight) return;
        dragging.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop };
        node.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = dragging.current;
        if (!start || start.id !== event.pointerId) return;
        const dx = event.clientX - start.x, dy = event.clientY - start.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) moved.current = true;
        event.currentTarget.scrollLeft = start.left - dx; event.currentTarget.scrollTop = start.top - dy;
      }}
      onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); dragging.current = null; }}
      onPointerCancel={() => { dragging.current = null; }}
      onClick={event => {
        if (backdropPress.current && !moved.current && (event.target === event.currentTarget || (event.target as HTMLElement).classList.contains('step-image-viewer-canvas'))) onClose();
        moved.current = false;
      }}>
      {status !== 'ready' && <div className="step-image-viewer-message" role="status">
        <Icon name="eye" size={26} />
        <span>{status === 'failed' ? t('图片暂不可用', 'Image unavailable') : t('正在加载大图…', 'Loading full image…')}</span>
        {status === 'failed' && <button type="button" onClick={() => { setStatus('loading'); setAttempt(value => value + 1); }}>{t('重新加载', 'Reload image')}</button>}
      </div>}
      {status !== 'failed' && <div className="step-image-viewer-canvas" style={zoom === 'fit' ? undefined : { width: renderedWidth + 32, height: renderedHeight + 32 }}>
        <img ref={imageRef} key={src + attempt} src={src} alt={name} draggable={false} decoding="async"
          style={{ width: renderedWidth, height: renderedHeight, visibility: status === 'ready' ? 'visible' : 'hidden' }}
          onLoad={event => { setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }); setStatus('ready'); }}
          onError={() => setStatus('failed')}
          onDoubleClick={() => setZoom(value => value === 'fit' ? (fitScale < 1 ? 1 : 2) : 'fit')} />
      </div>}
    </div>
    <footer className="step-image-viewer-footer">
      <div className="step-image-viewer-pager" style={total <= 1 ? { visibility: 'hidden' } : undefined}>
        <button type="button" disabled={index === 0} aria-label={t('上一张图片', 'Previous image')} onClick={() => onIndexChange(index - 1)}><Icon name="back" size={18} /></button>
        <span aria-live="polite">{index + 1}/{total}</span>
        <button type="button" disabled={index === total - 1} aria-label={t('下一张图片', 'Next image')} onClick={() => onIndexChange(index + 1)}><Icon name="chev" size={18} /></button>
      </div>
      <div className="step-image-viewer-zoom">
        <button type="button" disabled={status !== 'ready' || scale <= .1} aria-label={t('缩小图片', 'Zoom out')} onClick={() => changeZoom(.8)}>−</button>
        <button type="button" disabled={status !== 'ready'} title={t('原始尺寸', 'Original size')} aria-label={t('按 100% 查看', 'View at 100%')} onClick={() => setZoom(1)}>{status === 'ready' ? Math.round(scale * 100) + '%' : '—'}</button>
        <button type="button" disabled={status !== 'ready' || scale >= 8} aria-label={t('放大图片', 'Zoom in')} onClick={() => changeZoom(1.25)}>+</button>
        <button type="button" disabled={status !== 'ready'} aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')}>{t('适应窗口', 'Fit')}</button>
      </div>
      <span className="step-image-viewer-size">{natural.width ? `${natural.width} × ${natural.height}` : ''}</span>
    </footer>
    {/* A modal dialog paints above the workbench's ordinary toast layer. */}
    <Toasts />
    {menu.element}
  </dialog>;
}
