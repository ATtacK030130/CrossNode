import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useNow } from './lib-hooks.ts';
import { toast } from './lib-store.ts';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import type { AssistantImageAsset, AssistantOutputImage } from '../../contracts/src/assistant-output.ts';
import { responseDuration } from './lib-conversation-timing.ts';
import { useMenu } from './ui-file-refs.tsx';
import { Button } from './ui-kit.tsx';
import { Icon } from './ui-icons.tsx';
import { copyImageToClipboard, StepImageViewer } from './ui-step-image-viewer.tsx';
import './styles-assistant-images.css';

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** Only the owner's attachment endpoint can supply pixels. Never load prose URLs or paths. */
export function assistantImageAssetUrl(asset?: AssistantImageAsset): string | null {
  if (!asset || typeof asset.asset_url !== 'string' || !imageTypes.has(asset.mime_type) || !/^artifact_[a-zA-Z0-9_-]+$/.test(asset.artifact_id)
    || !asset.asset_url.startsWith('/api/v1/attachments/') || /[\\\s#]/.test(asset.asset_url)) return null;
  try {
    const url = new URL(asset.asset_url, 'https://crossnode.invalid');
    const projects = url.searchParams.getAll('project_id');
    if (url.origin !== 'https://crossnode.invalid'
      || url.pathname !== '/api/v1/attachments/' + asset.artifact_id
      || projects.length !== 1 || !projects[0] || projects[0].length > 100
      || [...url.searchParams.keys()].some(key => key !== 'project_id')) return null;
    return url.pathname + '?' + url.searchParams.toString();
  } catch { return null; }
}

/** Terminal cards freeze at the recorded end time; missing timing is never estimated. */
export function assistantImageElapsed(image: AssistantOutputImage, now = Date.now()): number | null {
  const start = Date.parse(image.started_at);
  const end = image.status === 'generating' ? now : Date.parse(image.updated_at);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
}

/** Staged reassurance copy during long image generation without inventing fake percentages. */
export function assistantImageGeneratingCopy(elapsedMs: number | null): { zh: string; en: string } {
  if (elapsedMs !== null && elapsedMs >= 40_000) return { zh: '即将完成', en: 'Almost ready' };
  if (elapsedMs !== null && elapsedMs >= 15_000) return { zh: '细节绘制中', en: 'Refining details' };
  return { zh: '图片生成中', en: 'Generating image' };
}

/** Smoothly tighten developing aura blur from 38px toward 22px as generation progresses. */
export function assistantImageDevelopingBlur(elapsedMs: number | null): string {
  const progress = elapsedMs !== null && elapsedMs > 0 ? Math.min(1, elapsedMs / 45_000) : 0;
  return `${Math.round(38 - progress * 16)}px`;
}

/** Deterministic negative phase offset so concurrent generating cards never pulse in lockstep. */
function assistantImageStagger(id: string, index: number): string {
  let hash = (index + 1) * 2654435761;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  const offset = ((hash >>> 0) % 40) * 0.15;
  return `-${offset.toFixed(2)}s`;
}

function useImageVisibility() {
  useChatLocale();
  const ref = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [activated, setActivated] = useState(false);
  useEffect(() => {
    let inView = typeof IntersectionObserver === 'undefined';
    const update = () => {
      const next = inView && document.visibilityState === 'visible';
      setVisible(next);
      if (next) setActivated(true);
    };
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      inView = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0);
      update();
    });
    if (ref.current) observer?.observe(ref.current);
    document.addEventListener('visibilitychange', update);
    update();
    return () => { observer?.disconnect(); document.removeEventListener('visibilitychange', update); };
  }, []);
  return { ref, visible, activated };
}

type DecodedImage = { url: string; asset: AssistantImageAsset; width: number; height: number };

function useDecodedAsset(asset: AssistantImageAsset | undefined, retry: number, visible: boolean) {
  useChatLocale();
  const url = assistantImageAssetUrl(asset);
  const [result, setResult] = useState<{ image?: DecodedImage; errorUrl?: string }>({});
  const [request, setRequest] = useState<{ url: string; asset: AssistantImageAsset; retry: number }>();
  const assetRef = useRef(asset);
  assetRef.current = asset;
  const loadedUrlRef = useRef<string | undefined>(undefined);
  loadedUrlRef.current = result.image?.url;
  useEffect(() => {
    const currentAsset = assetRef.current;
    if (!url || !currentAsset) { setRequest(undefined); return; }
    if (visible) setRequest(previous => previous?.url === url && previous.retry === retry ? previous : { url, asset: currentAsset, retry });
  }, [visible, url, retry]);
  useEffect(() => {
    if (!request || loadedUrlRef.current === request.url) return;
    const { url, asset } = request;
    let active = true;
    let decoded = false;
    const element = new Image();
    element.decoding = 'async';
    setResult(previous => ({ ...previous, errorUrl: undefined }));
    const failed = () => { if (active) setResult(previous => ({ ...previous, errorUrl: url })); };
    element.onload = () => {
      void (async () => {
        try {
          await element.decode();
          if (!element.naturalWidth || !element.naturalHeight) throw new Error('Empty image');
          if (active) {
            decoded = true;
            setResult({ image: { url, asset, width: element.naturalWidth, height: element.naturalHeight } });
          }
        } catch { failed(); }
      })();
    };
    element.onerror = failed;
    element.src = url;
    return () => {
      active = false;
      element.onload = null;
      element.onerror = null;
      if (!decoded) element.src = '';
    };
    // Scrolling away does not interrupt an activated request or discard decoded pixels.
  }, [request]);
  return { url, image: result.image, failed: !!url && result.errorUrl === url };
}

function aspectRatio(asset?: Pick<AssistantImageAsset, 'width' | 'height'>) {
  return asset?.width && asset.height && Number.isFinite(asset.width) && Number.isFinite(asset.height)
    && asset.width > 0 && asset.height > 0 ? asset.width / asset.height : null;
}

function imageDownloadName(asset: AssistantImageAsset, index: number) {
  const extension = asset.mime_type === 'image/jpeg' ? 'jpg' : asset.mime_type.slice('image/'.length);
  return 'image-' + (index + 1) + '.' + extension;
}

function triggerImageDownload(url: string, name: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
}

function SaveImage({ url, asset, index }: { url: string; asset: AssistantImageAsset; index: number }) {
  useChatLocale();
  return <a className="btn quiet sm assistant-image-save" href={url + '&download=1'} download={imageDownloadName(asset, index)}>
    <Icon name="download" size={15} />
    {tr("保存图片", "Save image")}</a>;
}

function AssistantImageCard({ image, index, onExpand }: { image: AssistantOutputImage; index: number; onExpand: (opener: HTMLElement) => void }) {
  useChatLocale();
  const { ref, visible, activated } = useImageVisibility();
  const originalImgRef = useRef<HTMLImageElement | null>(null);
  const previewImgRef = useRef<HTMLImageElement | null>(null);
  const openButtonRef = useRef<HTMLButtonElement | null>(null);
  const menu = useMenu();
  const [retry, setRetry] = useState(0);
  const generating = image.status === 'generating';
  const [sawGenerating, setSawGenerating] = useState(generating);
  if (generating && !sawGenerating) setSawGenerating(true);
  const now = useNow(1000, generating && visible);
  const preview = useDecodedAsset(image.preview, retry, visible && activated);
  const original = useDecodedAsset(image.status === 'completed' ? image.asset : undefined, retry, visible && activated);
  const completed = original.image?.url === original.url ? original.image : undefined;
  const shown = completed ?? preview.image;
  const elapsed = assistantImageElapsed(image, now);
  const ratio = aspectRatio(shown) ?? aspectRatio(image.asset) ?? aspectRatio(image.preview) ?? 4 / 3;
  const fetching = image.status === 'completed' && !completed && !!original.url && !original.failed;
  const loading = !shown && (generating || fetching);
  const unavailable = image.status === 'unavailable' || (image.status === 'completed' && !original.url);
  const placeholderPhase = shown ? 'ready'
    : generating ? 'generating'
      : fetching ? 'fetching'
        : image.status === 'cancelled' ? 'cancelled'
          : image.status === 'failed' || original.failed ? 'failed'
            : 'unavailable';
  const barPhase = generating ? 'generating' : fetching ? 'fetching' : 'idle';
  const freshlyGenerated = sawGenerating && !!completed;
  const generatingCopy = assistantImageGeneratingCopy(elapsed);
  const placeholderText = placeholderPhase === 'generating'
    ? tr(generatingCopy.zh, generatingCopy.en)
    : placeholderPhase === 'fetching'
      ? tr("正在载入图片", "Loading image")
      : image.status === 'cancelled'
        ? tr("已取消", "Cancelled")
        : tr("暂无图片", "No image yet");
  const label = generating ? tr("正在生成图片", "Generating image") : image.status === 'cancelled' ? tr("图片生成已取消", "Image generation cancelled")
    : image.status === 'failed' ? tr("图片生成失败", "Image generation failed") : unavailable ? tr("图片暂不可用", "Image unavailable")
    : original.failed ? tr("图片加载失败", "Image failed to load") : completed ? tr("图片已生成", "Image generated") : tr("正在载入图片", "Loading image");
  const detail = image.status === 'failed' || unavailable ? image.error?.message : original.failed ? tr("暂时无法读取图片，可以重新加载。", "Cannot load the image right now. Try reloading.") : null;
  const statusIcon = generating ? 'auto' : image.status === 'cancelled' ? 'stop'
    : image.status === 'failed' || unavailable || original.failed ? 'alert' : completed ? 'check' : 'auto';
  const cardStyle = {
    '--assistant-image-ratio': ratio,
    '--assistant-image-blur': assistantImageDevelopingBlur(generating ? elapsed : null),
    '--assistant-image-stagger': assistantImageStagger(image.id, index),
  } as CSSProperties;
  const copyCurrentImage = () => {
    const target = originalImgRef.current ?? previewImgRef.current;
    if (!target) return;
    void copyImageToClipboard(target).then(
      () => toast(tr('已复制图片', 'Image copied'), 'ok'),
      () => toast(tr('无法复制图片', 'Could not copy the image'), 'bad'),
    );
  };
  const canSave = image.status === 'completed' && !!original.url && !!image.asset;
  return <><figure ref={ref} className="assistant-image-card" data-status={image.status} data-phase={placeholderPhase}
    data-visible={visible} data-load-error={original.failed || unavailable} data-freshly-generated={freshlyGenerated}
    data-agent-source={image.agent_source?.native_id} style={cardStyle}>
    <div className="assistant-image-stage" data-ready={!!shown} data-phase={placeholderPhase} aria-busy={loading || generating}
      data-menu-open={menu.open ? '' : undefined}
      onContextMenu={event => {
        if (event.shiftKey || !shown) return;
        event.stopPropagation();
        menu.show(event);
      }}>
      <div className="assistant-image-placeholder" data-loading={loading} data-phase={placeholderPhase} aria-hidden="true">
        <div className="assistant-image-aura">
          <span className="assistant-image-blob is-a" />
          <span className="assistant-image-blob is-b" />
          <span className="assistant-image-blob is-c" />
        </div>
        <div className="assistant-image-sheen" />
        <div className="assistant-image-placeholder-content">
          <svg className="assistant-image-outline" width="44" height="44" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path className="assistant-image-frame" d="M34 10H12a3 3 0 0 0-3 3v22a3 3 0 0 0 3 3h24a3 3 0 0 0 3-3V23M10 31l9-9 9 9 5-5 6 6" />
            <path className="assistant-image-sparkle" d="m37 6 1.8 5.2L44 13l-5.2 1.8L37 20l-1.8-5.2L30 13l5.2-1.8L37 6Z" />
          </svg>
          <span className="assistant-image-placeholder-text">
            {placeholderText}
            {placeholderPhase === 'generating' ? <span className="assistant-image-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span> : null}
          </span>
        </div>
      </div>
      {preview.image ? <img ref={previewImgRef} key={preview.image.url} className="assistant-image-layer assistant-image-preview" src={preview.image.url}
        width={preview.image.width} height={preview.image.height} alt={completed ? '' : tr("生成中的图片预览 ", "Image generation preview ") + (index + 1)} aria-hidden={!!completed} /> : null}
      {completed ? <img ref={originalImgRef} key={completed.url} className="assistant-image-layer assistant-image-original" src={completed.url}
        width={completed.width} height={completed.height} alt={tr("生成的图片 ", "Generated image ") + (index + 1)} /> : null}
      {freshlyGenerated ? <div className="assistant-image-reveal-flash" aria-hidden="true" /> : null}
      {shown && !completed ? <span className="assistant-image-preview-label">{tr("预览", "Preview")}</span> : null}
      {completed ? <button ref={openButtonRef} type="button" className="assistant-image-open" aria-label={tr("放大图片 ", "Enlarge image ") + (index + 1)} aria-haspopup="dialog" onClick={event => onExpand(event.currentTarget)}>
        <span><Icon name="eye" size={17} />{tr("放大", "Enlarge")}</span>
      </button> : null}
    </div>
    <figcaption className="assistant-image-caption">
      <div className="assistant-image-progress" data-phase={barPhase} aria-hidden="true" />
      {image.agent_source ? <div className="assistant-image-agent-source">
        {tr('子任务', 'Subagent')} · {image.agent_source.title?.trim() || image.agent_source.native_id}
      </div> : null}
      <div className="assistant-image-meta">
        <span className="assistant-image-status" role="status">
          <span className="assistant-image-status-icon" data-spinning={barPhase !== 'idle'} data-pop={freshlyGenerated}>
            <Icon name={statusIcon} size={15} />
          </span>
          {label}
        </span>
        {elapsed !== null ? <span className="assistant-image-elapsed" aria-live="off">{generating ? tr("已用 ", "Elapsed ") : tr("用时 ", "Duration ")}{responseDuration(elapsed)}</span> : null}
      </div>
      {detail ? <p className="assistant-image-error">{detail}</p> : null}
      {original.failed || preview.failed ? <Button small variant="quiet" onClick={() => setRetry(value => value + 1)}>{tr("重新加载", "Reload")}</Button> : null}
      {canSave && original.url && image.asset ? <div className="assistant-image-actions">
        {completed ? <Button small variant="quiet" icon="eye" onClick={event => onExpand(event.currentTarget)}>{tr("放大", "Enlarge")}</Button> : null}
        {completed ? <Button small variant="quiet" icon="copy" onClick={copyCurrentImage}>{tr("复制图片", "Copy image")}</Button> : null}
        <SaveImage url={original.url} asset={image.asset} index={index} />
      </div> : null}
    </figcaption>
  </figure>
  {shown ? menu.render(tr('图片', 'Image'), [
    ...(completed ? [[
      {
        id: 'view',
        label: tr('查看大图', 'View image'),
        icon: <Icon name="eye" size={14} />,
        onSelect: () => {
          const opener = openButtonRef.current ?? ref.current;
          if (opener) onExpand(opener);
        },
      },
    ]] : []),
    [
      {
        id: 'copy-image',
        label: tr('复制图片', 'Copy image'),
        icon: <Icon name="image" size={14} />,
        onSelect: copyCurrentImage,
      },
      ...(canSave && original.url && image.asset ? [{
        id: 'save-image',
        label: tr('保存图片', 'Save image'),
        icon: <Icon name="download" size={14} />,
        onSelect: () => triggerImageDownload(original.url! + '&download=1', imageDownloadName(image.asset!, index)),
      }] : []),
    ],
  ]) : null}</>;
}

export function AssistantImages({ images }: { images: AssistantOutputImage[] }) {
  useChatLocale();
  const viewerId = useId();
  const [viewerImageId, setViewerImageId] = useState<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const viewable = images.flatMap((image, index) => {
    if (image.status !== 'completed' || !image.asset) return [];
    const url = assistantImageAssetUrl(image.asset);
    if (!url) return [];
    return [{
      id: image.id,
      url,
      downloadUrl: url + '&download=1',
      downloadName: imageDownloadName(image.asset, index),
      name: tr("图片 ", "Image ") + (index + 1),
    }];
  });
  const viewerIndex = viewerImageId === null ? -1 : viewable.findIndex(item => item.id === viewerImageId);
  const active = viewerIndex >= 0 ? viewable[viewerIndex] : null;
  return <>
    <div className="assistant-images" data-multiple={images.length > 1} aria-label={tr("回复中的图片", "Images in reply")}>
      {images.map((image, index) => <AssistantImageCard key={image.id} image={image} index={index}
        onExpand={opener => { openerRef.current = opener; setViewerImageId(image.id); }} />)}
    </div>
    {active ? <StepImageViewer id={viewerId} src={active.url} name={active.name}
      subtitle={tr("回复中的图片", "Images in reply")} downloadUrl={active.downloadUrl} downloadName={active.downloadName}
      index={viewerIndex} total={viewable.length}
      onIndexChange={next => setViewerImageId(viewable[next]?.id ?? null)}
      onClose={() => setViewerImageId(null)} returnFocus={openerRef.current} /> : null}
  </>;
}
