import { useCallback, useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import { t, useLocale } from './lib-i18n.ts';
import { Button } from './ui-kit.tsx';
import { Icon } from './ui-icons.tsx';

GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;
const MAX_CANVAS_PIXELS = 16_777_216;
const PAGE_WINDOW_SIZE = 200;

function isCancelledError(cause: unknown): boolean {
  return Boolean(cause && typeof cause === 'object' && (cause as { name?: string }).name === 'RenderingCancelledException');
}

interface PdfPageCanvasProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  onVisible: (pageNumber: number) => void;
  onRenderError: (pageNumber: number) => void;
}

function PdfPageCanvas({ doc, pageNumber, width, onVisible, onRenderError }: PdfPageCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [inView, setInView] = useState(pageNumber <= 2);
  const [aspect, setAspect] = useState<number>(1.414);
  const [pageFailed, setPageFailed] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            if (entry.intersectionRatio >= 0.35) onVisible(pageNumber);
          } else {
            setInView(false);
            const canvas = canvasRef.current;
            if (canvas) {
              canvas.width = 0;
              canvas.height = 0;
            }
          }
        }
      },
      { rootMargin: '600px 0px', threshold: [0, 0.35] },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNumber, onVisible]);

  useEffect(() => {
    if (!inView || width <= 0) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    setPageFailed(false);
    void doc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const baseViewport = page.getViewport({ scale: 1 });
      const ratio = baseViewport.height / Math.max(1, baseViewport.width);
      setAspect(ratio);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const cssWidth = Math.max(1, Math.floor(width));
      const cssHeight = Math.max(1, Math.floor(width * ratio));
      const rawScale = width / Math.max(1, baseViewport.width);
      let dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
      // Cap per-page backing store to prevent OOM at high zoom on Retina displays.
      const maxDprForArea = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssWidth * cssHeight));
      if (dpr > maxDprForArea) dpr = Math.max(0.5, maxDprForArea);
      const viewport = page.getViewport({ scale: rawScale * dpr });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setPageFailed(true);
        onRenderError(pageNumber);
        return;
      }
      renderTask = page.render({ canvas, canvasContext: ctx, viewport });
      return renderTask.promise.catch((cause) => {
        if (cancelled || isCancelledError(cause)) return;
        setPageFailed(true);
        onRenderError(pageNumber);
      });
    }).catch((cause) => {
      if (cancelled || isCancelledError(cause)) return;
      setPageFailed(true);
      onRenderError(pageNumber);
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, width, inView, onRenderError]);

  return (
    <div
      ref={wrapRef}
      className="pdf-page"
      data-pdf-page={pageNumber}
      style={{ width: `${Math.max(1, Math.floor(width))}px`, minHeight: `${Math.max(1, Math.floor(width * aspect))}px` }}
    >
      {pageFailed ? (
        <div className="pdf-page-error">{t(`第 ${pageNumber} 页渲染失败`, `Failed to render page ${pageNumber}`)}</div>
      ) : (
        <canvas ref={canvasRef} />
      )}
    </div>
  );
}

export function PdfViewer({
  url,
  name,
  onOpenDefault,
}: {
  url: string;
  name: string;
  onOpenDefault?: () => void;
}) {
  useLocale();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [fitWidth, setFitWidth] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [containerWidth, setContainerWidth] = useState(640);
  const [error, setError] = useState<'password' | 'failed' | null>(null);
  const [renderFailedCount, setRenderFailedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [windowIndex, setWindowIndex] = useState(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const sync = () => {
      const next = Math.max(240, el.clientWidth - 36);
      setContainerWidth((prev) => (Math.abs(prev - next) < 2 ? prev : next));
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setError(null);
    setRenderFailedCount(0);
    setDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setWindowIndex(0);
    const task = getDocument({
      url,
      withCredentials: true,
      disableRange: false,
      disableStream: false,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
      canvasMaxAreaInBytes: MAX_CANVAS_PIXELS * 4,
    });
    void task.promise.then(
      (loaded) => {
        if (disposed) {
          void task.destroy().catch(() => {});
          return;
        }
        setDoc(loaded);
        setNumPages(loaded.numPages);
        setLoading(false);
      },
      (cause: { name?: string }) => {
        if (disposed) return;
        setError(cause?.name === 'PasswordException' ? 'password' : 'failed');
        setLoading(false);
      },
    );
    return () => {
      disposed = true;
      void task.destroy().catch(() => {});
    };
  }, [url]);

  const jumpToPage = useCallback((page: number) => {
    const clamped = Math.max(1, Math.min(numPages || 1, page));
    const targetWindow = Math.floor((clamped - 1) / PAGE_WINDOW_SIZE);
    setCurrentPage(clamped);
    setWindowIndex(targetWindow);
    requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${clamped}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [numPages]);

  const handleVisible = useCallback((pageNumber: number) => {
    setCurrentPage(pageNumber);
  }, []);

  const handleRenderError = useCallback((_pageNumber: number) => {
    setRenderFailedCount((count) => count + 1);
  }, []);

  const pageWidth = fitWidth ? containerWidth : Math.max(240, containerWidth * zoom);
  const windowStart = windowIndex * PAGE_WINDOW_SIZE + 1;
  const windowEnd = Math.min(numPages, windowStart + PAGE_WINDOW_SIZE - 1);
  const hasWindows = numPages > PAGE_WINDOW_SIZE;

  return (
    <div className="file-pane-pdf" aria-label={t(`PDF 预览：${name}`, `PDF preview: ${name}`)}>
      <div className="pdf-toolbar" role="toolbar" aria-label={t('PDF 控制栏', 'PDF controls')}>
        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="btn quiet sm icon"
            title={t('上一页', 'Previous page')}
            aria-label={t('上一页', 'Previous page')}
            disabled={!doc || currentPage <= 1}
            onClick={() => jumpToPage(currentPage - 1)}
          >
            <Icon name="back" size={14} />
          </button>
          <span className="pdf-toolbar-label" aria-live="polite">
            {numPages > 0 ? `${currentPage} / ${numPages}` : '—'}
          </span>
          <button
            type="button"
            className="btn quiet sm icon"
            title={t('下一页', 'Next page')}
            aria-label={t('下一页', 'Next page')}
            disabled={!doc || currentPage >= numPages}
            onClick={() => jumpToPage(currentPage + 1)}
          >
            <Icon name="chev" size={14} />
          </button>
        </div>
        <div className="pdf-toolbar-group">
          <button
            type="button"
            className="btn quiet sm icon"
            title={t('缩小', 'Zoom out')}
            aria-label={t('缩小', 'Zoom out')}
            disabled={!doc || (!fitWidth && zoom <= MIN_ZOOM)}
            onClick={() => {
              setFitWidth(false);
              setZoom((value) => Math.max(MIN_ZOOM, Math.round((value - ZOOM_STEP) * 100) / 100));
            }}
          >
            −
          </button>
          <button
            type="button"
            className="btn quiet sm pdf-zoom-btn"
            title={t('适应宽度', 'Fit width')}
            aria-pressed={fitWidth}
            disabled={!doc}
            onClick={() => {
              setFitWidth(true);
              setZoom(1);
            }}
          >
            {fitWidth ? t('适应宽度', 'Fit') : `${Math.round(zoom * 100)}%`}
          </button>
          <button
            type="button"
            className="btn quiet sm icon"
            title={t('放大', 'Zoom in')}
            aria-label={t('放大', 'Zoom in')}
            disabled={!doc || (!fitWidth && zoom >= MAX_ZOOM)}
            onClick={() => {
              setFitWidth(false);
              setZoom((value) => Math.min(MAX_ZOOM, Math.round((value + ZOOM_STEP) * 100) / 100));
            }}
          >
            +
          </button>
        </div>
      </div>
      <div className="pdf-scroll" ref={scrollRef}>
        {loading ? (
          <div className="file-pane-note" aria-live="polite">{t('正在加载 PDF…', 'Loading PDF…')}</div>
        ) : error ? (
          <div className="file-pane-note">
            <p>
              {error === 'password'
                ? t('此 PDF 受密码保护，无法直接预览。', 'This PDF is password-protected and cannot be previewed inline.')
                : t('PDF 预览加载失败，文件可能已损坏。', 'Failed to render this PDF. The file may be damaged.')}
            </p>
            {onOpenDefault ? (
              <Button small icon="external" onClick={onOpenDefault}>
                {t('用默认应用打开', 'Open with default app')}
              </Button>
            ) : null}
          </div>
        ) : doc ? (
          <>
            {renderFailedCount > 0 ? (
              <div className="file-pane-truncated" role="alert">
                <span>{t(`有 ${renderFailedCount} 页渲染失败，可尝试用默认应用打开查看完整文档。`, `${renderFailedCount} page(s) failed to render. Open in the default app to inspect the full document.`)}</span>
                {onOpenDefault ? (
                  <Button small variant="quiet" icon="external" onClick={onOpenDefault}>
                    {t('用默认应用打开', 'Open with default app')}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {hasWindows ? (
              <div className="file-pane-truncated" role="status">
                <span>{t(`当前显示第 ${windowStart}–${windowEnd} 页（共 ${numPages} 页）。`, `Showing pages ${windowStart}–${windowEnd} of ${numPages}.`)}</span>
                <span className="file-pane-truncated-actions">
                  <Button small variant="quiet" disabled={windowStart <= 1} onClick={() => jumpToPage(windowStart - 1)}>
                    {t('上一批', 'Previous batch')}
                  </Button>
                  <Button small variant="quiet" disabled={windowEnd >= numPages} onClick={() => jumpToPage(windowEnd + 1)}>
                    {t('下一批', 'Next batch')}
                  </Button>
                </span>
              </div>
            ) : null}
            <div className="pdf-pages">
              {Array.from({ length: Math.max(0, windowEnd - windowStart + 1) }, (_, index) => {
                const pageNumber = windowStart + index;
                return (
                  <PdfPageCanvas
                    key={pageNumber}
                    doc={doc}
                    pageNumber={pageNumber}
                    width={pageWidth}
                    onVisible={handleVisible}
                    onRenderError={handleRenderError}
                  />
                );
              })}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
