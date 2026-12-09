import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { t, useLocale } from './lib-i18n.ts';
import { Button } from './ui-kit.tsx';
import {
  clampUnit,
  dispatchStageHandoff,
  formatTimecode,
  loadStageAnnotationDraft,
  renderAnnotatedMediaToBlob,
  saveStageAnnotationDraft,
  serializeAnnotationsBlock,
  type AnnotationTool,
  type MediaAnnotation,
} from './lib-document-stage.ts';

/**
 * Image / video annotator. Loaded on demand.
 *
 * Every shape lives in a normalized 0-1 space, so the overlay never drifts when the stage
 * resizes. A video is annotated on a captured still: pause, snapshot, then draw on the same
 * canvas. Nothing is ever written into the repository: the annotated PNG is composited in
 * memory and handed to the composer through the stage handoff event.
 */

export interface MediaAnnotatorBridge {
  /** Composite the annotated PNG and hand it to the next turn. */
  attach: () => Promise<boolean>;
  /** Attach only when unattached annotations are pending (used by the Done button). */
  attachIfPending: () => Promise<boolean>;
}

export interface MediaAnnotatorProps {
  conversationId: string;
  filePath: string;
  kind: 'image' | 'video';
  sourceUrl: string;
  readOnly?: boolean;
  /** Stable holder the stage uses to trigger the handoff from its own header button. */
  bridge?: { current: MediaAnnotatorBridge | null };
  onAttached?: () => void;
}

type Point = { x: number; y: number };

const TOOLS: Array<{ id: AnnotationTool; label: () => string }> = [
  { id: 'rect', label: () => t('框选', 'Box') },
  { id: 'arrow', label: () => t('箭头', 'Arrow') },
  { id: 'pen', label: () => t('画笔', 'Pen') },
  { id: 'pin', label: () => t('编号钉', 'Pin') },
];

function frameBucket(seconds: number): number {
  return Math.round(seconds * 20);
}

function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode captured video frame.'));
    img.src = dataUrl;
  });
}

function annotationId() {
  return 'ann-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function baseName(filePath: string) {
  return filePath.replaceAll('\\', '/').split('/').pop() || filePath;
}

function patchAnnotation(item: MediaAnnotation, patch: { number: number; note: string }): MediaAnnotation {
  if (item.kind === 'rect') return { ...item, number: patch.number, note: patch.note };
  if (item.kind === 'arrow') return { ...item, number: patch.number, note: patch.note };
  if (item.kind === 'pen') return { ...item, number: patch.number, note: patch.note };
  return { ...item, number: patch.number, note: patch.note };
}

function pinAnchor(item: MediaAnnotation): Point {
  if (item.kind === 'rect') return { x: item.x, y: item.y };
  if (item.kind === 'arrow') return { x: item.x1, y: item.y1 };
  if (item.kind === 'pen') return item.points[0] ?? { x: 0, y: 0 };
  return { x: item.x, y: item.y };
}

function isDegenerate(item: MediaAnnotation): boolean {
  if (item.kind === 'rect') return item.w < 0.004 && item.h < 0.004;
  if (item.kind === 'arrow') {
    return Math.abs(item.x2 - item.x1) < 0.004 && Math.abs(item.y2 - item.y1) < 0.004;
  }
  return false;
}

function kindLabel(kind: AnnotationTool): string {
  if (kind === 'rect') return t('框选', 'Box');
  if (kind === 'arrow') return t('箭头', 'Arrow');
  if (kind === 'pen') return t('画笔', 'Pen');
  return t('标注点', 'Pin');
}

function shapeNode(item: MediaAnnotation, size: { w: number; h: number }, key: string) {
  if (item.kind === 'rect') {
    return (
      <rect
        key={key}
        className='doc-stage-media-shape'
        x={item.x * size.w}
        y={item.y * size.h}
        width={item.w * size.w}
        height={item.h * size.h}
      />
    );
  }
  if (item.kind === 'arrow') {
    const x1 = item.x1 * size.w;
    const y1 = item.y1 * size.h;
    const x2 = item.x2 * size.w;
    const y2 = item.y2 * size.h;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(10, size.w * 0.02);
    return (
      <g key={key}>
        <line className='doc-stage-media-line' x1={x1} y1={y1} x2={x2} y2={y2} />
        <line
          className='doc-stage-media-line'
          x1={x2}
          y1={y2}
          x2={x2 - head * Math.cos(angle - Math.PI / 6)}
          y2={y2 - head * Math.sin(angle - Math.PI / 6)}
        />
        <line
          className='doc-stage-media-line'
          x1={x2}
          y1={y2}
          x2={x2 - head * Math.cos(angle + Math.PI / 6)}
          y2={y2 - head * Math.sin(angle + Math.PI / 6)}
        />
      </g>
    );
  }
  if (item.kind === 'pen') {
    const points = item.points.map((point) => `${point.x * size.w},${point.y * size.h}`).join(' ');
    return <polyline key={key} className='doc-stage-media-line' points={points} />;
  }
  return null;
}

export function MediaAnnotator({
  conversationId,
  filePath,
  kind,
  sourceUrl,
  readOnly = false,
  bridge,
  onAttached,
}: MediaAnnotatorProps) {
  useLocale();
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const startRef = useRef<Point>({ x: 0, y: 0 });
  const frameCacheRef = useRef<Map<number, string>>(new Map());
  const versionRef = useRef(0);
  const attachedVersionRef = useRef(0);
  const [annotations, setAnnotations] = useState<MediaAnnotation[]>([]);
  const [draft, setDraft] = useState<MediaAnnotation | null>(null);
  const [tool, setTool] = useState<AnnotationTool>('rect');
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [frameTime, setFrameTime] = useState<number | null>(null);
  const [surface, setSurface] = useState({ w: 1000, h: 1000 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canDraw = !readOnly && (kind === 'image' || frameUrl !== null);

  useEffect(() => {
    const initial = loadStageAnnotationDraft(conversationId, filePath);
    setAnnotations(initial);
    setDraft(null);
    setFrameUrl(null);
    setFrameTime(null);
    setError(null);
    frameCacheRef.current.clear();
    versionRef.current = initial.length > 0 ? 1 : 0;
    attachedVersionRef.current = 0;
  }, [conversationId, filePath]);

  // Drafts are persisted at the point of change so a file switch can never write the
  // previous file's annotations under the new path.
  const commit = (next: MediaAnnotation[]) => {
    versionRef.current += 1;
    setAnnotations(next);
    saveStageAnnotationDraft(conversationId, filePath, next);
  };

  const pointOf = (event: ReactPointerEvent<HTMLDivElement>): Point | null => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    return {
      x: clampUnit((event.clientX - rect.left) / rect.width),
      y: clampUnit((event.clientY - rect.top) / rect.height),
    };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!canDraw) return;
    const point = pointOf(event);
    if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    startRef.current = point;
    const base = {
      id: annotationId(),
      number: annotations.length + 1,
      note: '',
      ...(frameTime !== null ? { timeSeconds: frameTime } : {}),
    };
    if (tool === 'pin') {
      commit([...annotations, { ...base, kind: 'pin', x: point.x, y: point.y }]);
      return;
    }
    if (tool === 'rect') setDraft({ ...base, kind: 'rect', x: point.x, y: point.y, w: 0, h: 0 });
    else if (tool === 'arrow') {
      setDraft({ ...base, kind: 'arrow', x1: point.x, y1: point.y, x2: point.x, y2: point.y });
    } else setDraft({ ...base, kind: 'pen', points: [point] });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draft) return;
    const point = pointOf(event);
    if (!point) return;
    if (draft.kind === 'rect') {
      const start = startRef.current;
      setDraft({
        ...draft,
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        w: Math.abs(point.x - start.x),
        h: Math.abs(point.y - start.y),
      });
      return;
    }
    if (draft.kind === 'arrow') {
      setDraft({ ...draft, x2: point.x, y2: point.y });
      return;
    }
    if (draft.kind === 'pen') setDraft({ ...draft, points: [...draft.points, point] });
  };

  const finishDraft = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!draft) return;
    setDraft(null);
    if (isDegenerate(draft)) return;
    commit([...annotations, draft]);
  };

  const captureFrame = () => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) {
      setError(t('视频画面尚未就绪，请稍候再试。', 'The video frame is not ready yet. Try again in a moment.'));
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setError(t('无法读取视频画面。', 'The video frame could not be read.'));
      return;
    }
    ctx.drawImage(video, 0, 0, width, height);
    const capturedAt = video.currentTime;
    const dataUrl = canvas.toDataURL('image/png');
    frameCacheRef.current.set(frameBucket(capturedAt), dataUrl);
    setFrameTime(capturedAt);
    setFrameUrl(dataUrl);
    setError(null);
  };

  const seekTo = (seconds: number) => {
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.currentTime = seconds;
    }
    const cached = frameCacheRef.current.get(frameBucket(seconds));
    if (cached) {
      setFrameTime(seconds);
      setFrameUrl(cached);
    } else {
      setFrameTime(null);
      setFrameUrl(null);
    }
  };

  const updateNote = (id: string, note: string) => {
    commit(
      annotations.map((item) => (item.id === id ? patchAnnotation(item, { number: item.number, note }) : item)),
    );
  };

  const remove = (id: string) => {
    commit(
      annotations
        .filter((item) => item.id !== id)
        .map((item, index) => patchAnnotation(item, { number: index + 1, note: item.note })),
    );
  };

  const attach = async (): Promise<boolean> => {
    if (!annotations.length) return false;
    let source: HTMLImageElement | null = imgRef.current;
    let targetTime = frameTime;
    let frameAnnotations = annotations;
    if (kind === 'video') {
      if (targetTime !== null) {
        frameAnnotations = annotations.filter(
          (item) => typeof item.timeSeconds === 'number' && Math.abs(item.timeSeconds - targetTime!) < 0.06,
        );
      }
      if (!source || frameAnnotations.length === 0) {
        // Fall back to the most recent annotated frame cached in this session so clicking
        // "Attach" after seeking back to the video still composites the matching frame cleanly.
        const fallbackItem = [...annotations]
          .reverse()
          .find(
            (item) =>
              typeof item.timeSeconds === 'number' &&
              frameCacheRef.current.has(frameBucket(item.timeSeconds)),
          );
        if (fallbackItem && typeof fallbackItem.timeSeconds === 'number') {
          targetTime = fallbackItem.timeSeconds;
          frameAnnotations = annotations.filter(
            (item) => typeof item.timeSeconds === 'number' && Math.abs(item.timeSeconds - targetTime!) < 0.06,
          );
          const cachedUrl = frameCacheRef.current.get(frameBucket(targetTime));
          if (cachedUrl) source = await loadImageFromDataUrl(cachedUrl);
        }
      }
      if (!source) {
        setError(t('请先截取一帧再批注。', 'Capture a frame before annotating.'));
        return false;
      }
    } else if (!source) {
      setError(t('图片尚未加载完成。', 'The image is still loading.'));
      return false;
    }
    setBusy(true);
    setError(null);
    try {
      const blob = await renderAnnotatedMediaToBlob(source, frameAnnotations);
      const name = baseName(filePath);
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const stamp = targetTime !== null ? '-' + formatTimecode(targetTime).replaceAll(':', '-') : '';
      const file = new File([blob], stem + stamp + '-annotated.png', { type: 'image/png' });
      dispatchStageHandoff({
        conversationId,
        filePath,
        promptText: serializeAnnotationsBlock(filePath, annotations),
        attachmentFile: file,
      });
      attachedVersionRef.current = versionRef.current;
      onAttached?.();
      return true;
    } catch {
      setError(t('合成批注图片失败，请重试。', 'The annotated image could not be composited. Try again.'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const attachRef = useRef(attach);
  attachRef.current = attach;

  useEffect(() => {
    if (!bridge) return;
    bridge.current = {
      attach: () => attachRef.current(),
      attachIfPending: async () => {
        if (!annotations.length || attachedVersionRef.current === versionRef.current) return false;
        return await attachRef.current();
      },
    };
    return () => {
      bridge.current = null;
    };
  }, [bridge, annotations.length]);

  const frameAnnotations =
    kind === 'video'
      ? frameTime === null
        ? []
        : annotations.filter(
            (item) => typeof item.timeSeconds === 'number' && Math.abs(item.timeSeconds - frameTime) < 0.06,
          )
      : annotations;
  const shapes = draft ? [...frameAnnotations, draft] : frameAnnotations;
  const activeUrl = kind === 'image' ? sourceUrl : frameUrl;

  return (
    <div className='doc-stage-media'>
      <div className='doc-stage-media-main'>
        <div className='doc-stage-media-toolbar'>
          {TOOLS.map((item) => (
            <button
              key={item.id}
              type='button'
              className='doc-stage-tool'
              aria-pressed={tool === item.id}
              disabled={!canDraw}
              onClick={() => setTool(item.id)}
            >
              {item.label()}
            </button>
          ))}
          <span className='doc-stage-md-sep' aria-hidden='true' />
          {kind === 'video' ? (
            frameUrl ? (
              <Button small variant='quiet' icon='rewind' onClick={() => setFrameUrl(null)}>
                {t('返回视频', 'Back to video')}
              </Button>
            ) : (
              <Button small variant='quiet' icon='image' onClick={captureFrame}>
                {t('截取当前帧批注', 'Capture frame to annotate')}
              </Button>
            )
          ) : null}
          <Button small variant='quiet' icon='trash' disabled={!annotations.length} onClick={() => commit([])}>
            {t('清空', 'Clear')}
          </Button>
        </div>
        <div className='doc-stage-media-stage'>
          {kind === 'video' ? (
            <div className='doc-stage-media-frame' data-readonly='true' data-hidden={frameUrl ? 'true' : undefined}>
              <video
                ref={videoRef}
                className='doc-stage-media-video'
                controls
                preload='metadata'
                crossOrigin={sourceUrl.startsWith('data:') ? undefined : 'anonymous'}
                src={sourceUrl}
              />
            </div>
          ) : null}
          {kind === 'image' || frameUrl ? (
            <div
              className='doc-stage-media-frame'
              data-readonly={canDraw ? undefined : 'true'}
              ref={frameRef}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={finishDraft}
              onPointerCancel={finishDraft}
            >
              <img
                ref={imgRef}
                className='doc-stage-media-surface'
                src={activeUrl ?? sourceUrl}
                crossOrigin={(activeUrl ?? sourceUrl).startsWith('data:') ? undefined : 'anonymous'}
                alt={baseName(filePath)}
                draggable={false}
                onLoad={(event) =>
                  setSurface({
                    w: event.currentTarget.naturalWidth || 1000,
                    h: event.currentTarget.naturalHeight || 1000,
                  })
                }
              />
              <svg
                className='doc-stage-media-overlay'
                viewBox={`0 0 ${surface.w} ${surface.h}`}
                preserveAspectRatio='none'
                aria-hidden='true'
              >
                {shapes.map((item) => shapeNode(item, surface, item.id))}
              </svg>
              {frameAnnotations.map((item) => {
                const anchor = pinAnchor(item);
                return (
                  <span
                    key={item.id}
                    className='doc-stage-pin'
                    style={{ left: `${anchor.x * 100}%`, top: `${anchor.y * 100}%` }}
                  >
                    {item.number}
                  </span>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
      <aside className='doc-stage-media-side' aria-label={t('批注清单', 'Annotation list')}>
        <div className='doc-stage-media-side-head'>
          <span>{t('批注', 'Annotations')}</span>
          <span>{annotations.length}</span>
        </div>
        <div className='doc-stage-media-list'>
          {annotations.length === 0 ? (
            <div className='doc-stage-media-empty'>
              {kind === 'video' && !frameUrl
                ? t('先截取当前帧，再在画面上拖动批注。', 'Capture the current frame, then drag on it to annotate.')
                : t('在画面上拖动即可添加批注。', 'Drag on the media to add an annotation.')}
            </div>
          ) : (
            annotations.map((item) => (
              <div className='doc-stage-media-item' key={item.id}>
                <div className='doc-stage-media-item-head'>
                  <span className='doc-stage-media-num'>{item.number}</span>
                  {typeof item.timeSeconds === 'number' ? (
                    <button
                      type='button'
                      className='doc-stage-media-time'
                      onClick={() => seekTo(item.timeSeconds as number)}
                    >
                      {formatTimecode(item.timeSeconds)}
                    </button>
                  ) : null}
                  <span className='doc-stage-media-kind'>{kindLabel(item.kind)}</span>
                  <Button small variant='quiet' icon='trash' iconOnly onClick={() => remove(item.id)}>
                    {t('删除批注', 'Delete annotation')}
                  </Button>
                </div>
                <textarea
                  className='doc-stage-media-note'
                  value={item.note}
                  placeholder={t('写下这一处要改什么…', 'Describe what should change here…')}
                  aria-label={t('批注 {n} 的说明', 'Note for annotation {n}', { n: item.number })}
                  onChange={(event) => updateNote(item.id, event.target.value)}
                />
              </div>
            ))
          )}
        </div>
        <div className='doc-stage-media-foot'>
          {error ? <div className='doc-stage-media-error'>{error}</div> : null}
          <Button
            small
            variant='primary'
            icon='send'
            busy={busy}
            disabled={!annotations.length}
            onClick={() => void attach()}
          >
            {t('附到下一轮', 'Attach to next turn')}
          </Button>
        </div>
      </aside>
    </div>
  );
}
